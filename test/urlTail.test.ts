import { describe, expect, it } from 'vitest';
import { HEAD_BYTES } from '../src/core/tail';
import { LookFailed, MAX_POLL_MS, WHOLE_BYTES_PER_SECOND, lookAtUrl, pollDelay, type UrlTailState } from '../src/core/urlTail';

const enc = new TextEncoder();
const text = (b: Uint8Array) => new TextDecoder().decode(b);

/** A poller state for `content`, as if it had just been opened and its last line were complete. */
function stateFor(url: string, content: string): UrlTailState {
  const bytes = enc.encode(content);
  const committed = bytes.lastIndexOf(0x0a) + 1;
  return {
    url,
    committed,
    edge: bytes.slice(Math.max(0, committed - HEAD_BYTES), committed),
    head: bytes.slice(0, HEAD_BYTES),
    size: bytes.length,
    rest: bytes.slice(committed),
    ranges: true,
    etag: null,
  };
}

interface Seen {
  range: string | null;
  ifNoneMatch: string | null;
}

/**
 * A fake server holding `file()`. `mode` says how it treats ranges: a web
 * server that supports them (206), one that ignores them (200, whole file),
 * or Chrome's file:// loader (200 with just the range, and a network error
 * for a range at or past the end or a missing file).
 */
function server(file: () => string | null, mode: 'ranges' | 'no-ranges' | 'file', opts: { etag?: () => string; type?: string } = {}) {
  const seen: Seen[] = [];
  const fetchFn = async (_url: string, init?: RequestInit) => {
    const h = new Headers(init?.headers);
    seen.push({ range: h.get('range'), ifNoneMatch: h.get('if-none-match') });
    const body = file();
    if (body === null) {
      if (mode === 'file') throw new TypeError('Failed to fetch');
      return new Response('nope', { status: 404, statusText: 'Not Found' });
    }
    const bytes = enc.encode(body);
    const headers: Record<string, string> = { 'content-type': opts.type ?? 'text/plain' };
    const etag = opts.etag?.();
    if (etag) {
      headers.etag = etag;
      if (h.get('if-none-match') === etag) return new Response(null, { status: 304, headers });
    }
    const range = /^bytes=(\d+)-(\d*)$/.exec(h.get('range') ?? '');
    if (range && mode !== 'no-ranges') {
      const from = Number(range[1]);
      if (from >= bytes.length) {
        if (mode === 'file') throw new TypeError('Failed to fetch');
        return new Response(null, { status: 416, headers });
      }
      const end = range[2] ? Number(range[2]) + 1 : undefined;
      return new Response(bytes.slice(from, end), { status: mode === 'file' ? 200 : 206, headers });
    }
    return new Response(bytes, { status: 200, headers });
  };
  return { fetchFn, seen };
}

describe('lookAtUrl', () => {
  const start = '09:00 INFO one\n09:01 INFO two\n';

  it.each(['ranges', 'file'] as const)('asks only for the edge and what follows it (%s)', async (mode) => {
    let disk = start;
    const { fetchFn, seen } = server(() => disk, mode);
    const s = stateFor(mode === 'file' ? 'file:///var/log/app.log' : 'https://logs.example/app.log', disk);
    disk += '09:02 ERROR three\n';
    const look = await lookAtUrl(s, fetchFn);
    expect(seen[0]!.range).toBe('bytes=0-');
    expect(look.kind).toBe('grew');
    if (look.kind === 'grew') {
      expect(text(look.bytes)).toBe('09:02 ERROR three\n');
      expect(look.size).toBe(enc.encode(disk).length);
    }
    expect(s.ranges).toBe(true);
  });

  it('starts the range a kilobyte before the end of what was read', async () => {
    let disk = `${'x'.repeat(5000)}\n`;
    const { fetchFn, seen } = server(() => disk, 'ranges');
    const s = stateFor('https://logs.example/app.log', disk);
    disk += 'new\n';
    const look = await lookAtUrl(s, fetchFn);
    expect(seen[0]!.range).toBe(`bytes=${5001 - HEAD_BYTES}-`);
    expect(look.kind === 'grew' && text(look.bytes)).toBe('new\n');
  });

  it('sees nothing new when the size is the same', async () => {
    const { fetchFn } = server(() => start, 'ranges');
    expect(await lookAtUrl(stateFor('https://logs.example/app.log', start), fetchFn)).toEqual({ kind: 'same' });
  });

  it('reloads a file that was replaced with a longer one', async () => {
    let disk = `${'a'.repeat(2000)}\n`;
    const { fetchFn } = server(() => disk, 'ranges');
    const s = stateFor('https://logs.example/app.log', disk);
    disk = `${'b'.repeat(3000)}\n`;
    expect(await lookAtUrl(s, fetchFn)).toEqual({ kind: 'reset', whole: null });
  });

  it.each(['ranges', 'file'] as const)('reloads a longer replacement that shares the last kilobyte read (%s)', async (mode) => {
    const tailPart = `${'z'.repeat(1500)}\n`;
    let disk = `old start\n${tailPart}`;
    const { fetchFn, seen } = server(() => disk, mode);
    const s = stateFor(mode === 'file' ? 'file:///var/log/app.log' : 'https://logs.example/app.log', disk);
    disk = `new start\n${tailPart}more\n`;
    expect(await lookAtUrl(s, fetchFn)).toEqual({ kind: 'reset', whole: null });
    expect(seen.at(-1)!.range).toBe(`bytes=0-${HEAD_BYTES - 1}`);
  });

  it.each(['ranges', 'file'] as const)('redraws an unfinished last line that changed without growing (%s)', async (mode) => {
    let disk = `${start}09:02 INFO step 1/3`;
    const { fetchFn } = server(() => disk, mode);
    const s = stateFor(mode === 'file' ? 'file:///var/log/app.log' : 'https://logs.example/app.log', disk);
    disk = `${start}09:02 INFO step 2/3`;
    const look = await lookAtUrl(s, fetchFn);
    expect(look.kind === 'grew' && text(look.bytes)).toBe('09:02 INFO step 2/3');
  });

  it('reloads a same-size rewrite with the same first kilobyte from a server without ranges', async () => {
    const banner = `# ${'='.repeat(1100)}\n`;
    let disk = `${banner}09:00 INFO old one\n`;
    const { fetchFn } = server(() => disk, 'no-ranges');
    const s = stateFor('https://logs.example/app.log', disk);
    s.ranges = false;
    disk = `${banner}09:00 INFO new one\n`;
    const look = await lookAtUrl(s, fetchFn);
    expect(look.kind).toBe('reset');
  });

  it('reloads a truncated file (416 from a web server)', async () => {
    let disk = `${'a'.repeat(3000)}\n`;
    const { fetchFn } = server(() => disk, 'ranges');
    const s = stateFor('https://logs.example/app.log', disk);
    disk = 'fresh\n';
    expect(await lookAtUrl(s, fetchFn)).toEqual({ kind: 'reset', whole: null });
  });

  it('reloads a truncated file:// file, which fails the range, from one plain read', async () => {
    let disk = `${'a'.repeat(3000)}\n`;
    const { fetchFn, seen } = server(() => disk, 'file');
    const s = stateFor('file:///var/log/app.log', disk);
    disk = 'fresh\n';
    const look = await lookAtUrl(s, fetchFn);
    expect(seen.map((x) => x.range)).toEqual([`bytes=${3001 - HEAD_BYTES}-`, null]);
    expect(look.kind).toBe('reset');
    if (look.kind === 'reset') expect(await look.whole!.text()).toBe('fresh\n');
  });

  it('says a deleted file:// file is gone', async () => {
    let disk: string | null = start;
    const { fetchFn } = server(() => disk, 'file');
    const s = stateFor('file:///var/log/app.log', start);
    disk = null;
    await expect(lookAtUrl(s, fetchFn)).rejects.toMatchObject({ message: 'The file was moved or deleted.', transient: false });
  });

  it('works with a server that ignores ranges, and stops asking for them', async () => {
    let disk = start;
    const { fetchFn, seen } = server(() => disk, 'no-ranges');
    const s = stateFor('https://logs.example/app.log', disk);
    disk += '09:02 INFO three\n';
    let look = await lookAtUrl(s, fetchFn);
    expect(look.kind === 'grew' && text(look.bytes)).toBe('09:02 INFO three\n');
    expect(s.ranges).toBe(false);
    // Not changed: still a whole download, but nothing to add. (The worker moves the cursor like this after each look.)
    Object.assign(s, { ...stateFor(s.url, disk), ranges: false });
    look = await lookAtUrl(s, fetchFn);
    expect(look).toEqual({ kind: 'same' });
    expect(seen[1]!.range).toBeNull();
    // Replaced: the download already holds the new file.
    disk = '10:00 INFO other\n10:01 INFO file\n10:02 INFO here\n';
    look = await lookAtUrl(s, fetchFn);
    expect(look.kind).toBe('reset');
    if (look.kind === 'reset') expect(await look.whole!.text()).toBe(disk);
  });

  it('sends the ETag back so an unchanged file costs a 304', async () => {
    let disk = start;
    let version = 1;
    const { fetchFn, seen } = server(() => disk, 'no-ranges', { etag: () => `"v${version}"` });
    const s = stateFor('https://logs.example/app.log', disk);
    disk += 'more\n';
    version++;
    await lookAtUrl(s, fetchFn);
    expect(s.etag).toBe('"v2"');
    expect(await lookAtUrl(s, fetchFn)).toEqual({ kind: 'same' });
    expect(seen[1]!.ifNoneMatch).toBe('"v2"');
  });

  it('fails on an error status or a web page, and says whether to try again', async () => {
    const { fetchFn } = server(() => null, 'ranges');
    const s = stateFor('https://logs.example/app.log', start);
    await expect(lookAtUrl(s, fetchFn)).rejects.toMatchObject({ transient: false, message: expect.stringContaining('404') });
    const html = server(() => '<html>', 'ranges', { type: 'text/html' });
    await expect(lookAtUrl(stateFor('https://logs.example/app.log', start), html.fetchFn)).rejects.toBeInstanceOf(LookFailed);
    const down = async () => new Response('', { status: 503 });
    await expect(lookAtUrl(stateFor('https://logs.example/app.log', start), down)).rejects.toMatchObject({ transient: true });
  });

  it('takes a whole file:// body for the whole file, not the range', async () => {
    // In case Chrome ever stops honouring ranges for file:// URLs.
    let disk = `${'a'.repeat(2000)}\n`;
    const whole = server(() => disk, 'no-ranges');
    const s = stateFor('file:///var/log/app.log', disk);
    disk += 'next\n';
    const look = await lookAtUrl(s, whole.fetchFn);
    expect(look.kind === 'grew' && text(look.bytes)).toBe('next\n');
    expect(s.ranges).toBe(false);
  });
});

describe('pollDelay', () => {
  it('keeps the base pace when only new bytes are read', () => {
    expect(pollDelay(1000, 0, 5)).toBe(1000);
    expect(pollDelay(3000, 0, 5)).toBe(3000);
  });

  it('looks less often at big files that must be downloaded whole', () => {
    expect(pollDelay(1000, 10 * WHOLE_BYTES_PER_SECOND, 5)).toBe(10_000);
    expect(pollDelay(1000, 1e12, 5)).toBe(MAX_POLL_MS);
  });

  it('waits at least four times as long as the last look took', () => {
    expect(pollDelay(1000, 0, 800)).toBe(3200);
  });
});
