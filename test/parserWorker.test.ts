import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response } from '../src/worker/protocol';

// Runs the worker module in-process with a fake `self`, so its message
// handling can be tested without a browser.
async function loadWorker() {
  const posted: Response[] = [];
  const fakeSelf = {
    postMessage: (m: Response) => posted.push(m),
    onmessage: null as ((e: MessageEvent<Request>) => void) | null,
  };
  vi.stubGlobal('self', fakeSelf);
  vi.resetModules();
  await import('../src/worker/parser.worker');
  const send = (m: Request) => fakeSelf.onmessage!({ data: m } as MessageEvent<Request>);
  return { posted, send };
}

/** A file that yields its text in small chunks, so loads interleave. */
function slowFile(text: string): File {
  const enc = new TextEncoder();
  const chunks = text.match(/[\s\S]{1,8}/g) ?? [];
  const stream = () =>
    new ReadableStream<Uint8Array>({
      async pull(c) {
        await new Promise((r) => setTimeout(r, 1));
        const next = chunks.shift();
        if (next === undefined) c.close();
        else c.enqueue(enc.encode(next));
      },
    });
  const slice = (a?: number, b?: number) => new Blob([text.slice(a, b)]);
  return { size: text.length, stream, slice } as unknown as File;
}

const until = async (cond: () => boolean) => {
  for (let i = 0; i < 500 && !cond(); i++) await new Promise((r) => setTimeout(r, 2));
};

afterEach(() => vi.unstubAllGlobals());

describe('parser worker', () => {
  it('shows only the newest file when a second one is opened mid-load', async () => {
    const { posted, send } = await loadWorker();
    const first = Array.from({ length: 50 }, (_, i) => `09:00 INFO first ${i}`).join('\n');
    send({ type: 'open', file: slowFile(first) });
    await new Promise((r) => setTimeout(r, 10));
    send({ type: 'open', file: slowFile('09:00 ERROR second a\n09:01 WARN second b\n') });

    await until(() => posted.some((m) => m.type === 'loaded'));
    await new Promise((r) => setTimeout(r, 300));

    const loaded = posted.filter((m) => m.type === 'loaded');
    expect(loaded).toHaveLength(1);
    expect(loaded[0]).toMatchObject({ lines: 2 });

    send({ type: 'view', id: 1, query: { text: '', caseSensitive: false, regex: false, filter: false, context: 0, levels: [0, 1, 2, 3, 4, 5] } });
    send({ type: 'rows', id: 1, start: 0, count: 10 });
    const rows = posted.find((m) => m.type === 'rows');
    expect(rows && rows.type === 'rows' && rows.rows.map((r) => r.kind === 'line' && r.text)).toEqual([
      '09:00 ERROR second a',
      '09:01 WARN second b',
    ]);
  });

  it('jumps between errors without stopping on their stack frames', async () => {
    const { posted, send } = await loadWorker();
    const text = ['09:00 INFO a', '09:01 ERROR first', '    at f (a.js:1)', '    at g (b.js:2)', '09:02 ERROR second'].join('\n');
    send({ type: 'open', file: slowFile(text) });
    await until(() => posted.some((m) => m.type === 'loaded'));
    send({ type: 'view', id: 1, query: { text: '', caseSensitive: false, regex: false, filter: false, context: 0, levels: [0, 1, 2, 3, 4, 5] } });
    const rowsFound: (number | null)[] = [];
    let from = -1;
    for (let i = 0; i < 3; i++) {
      send({ type: 'find', id: 1, fromRow: from, direction: 1, target: 'error' });
      const found = posted.filter((m) => m.type === 'found').at(-1);
      const row = found && found.type === 'found' ? found.row : null;
      rowsFound.push(row);
      from = row ?? from;
    }
    expect(rowsFound).toEqual([1, 4, 1]);
  });

  describe('live tail', () => {
    /** A file on disk that the test can grow, cut or delete, behind a handle like the file picker's. */
    function growingFile(initial: string) {
      let text = initial;
      let modified = 1;
      let gone = false;
      const handle = {
        kind: 'file',
        name: 'app.log',
        getFile: async () => {
          if (gone) throw new DOMException('gone', 'NotFoundError');
          return new File([text], 'app.log', { lastModified: modified });
        },
      } as unknown as FileSystemFileHandle;
      return {
        handle,
        write: (next: string) => {
          text = next;
          modified++;
        },
        append: (more: string) => {
          text += more;
          modified++;
        },
        remove: () => (gone = true),
        file: () => new File([text], 'app.log', { lastModified: modified }),
      };
    }
    const errorsOnly = { text: 'ERROR', caseSensitive: false, regex: false, filter: true, context: 0, levels: [0, 1, 2, 3, 4, 5] };
    const lineTexts = (posted: Response[]) => {
      const rows = posted.filter((m) => m.type === 'rows').at(-1);
      return rows && rows.type === 'rows' ? rows.rows.map((r) => (r.kind === 'line' ? r.text : `[gap ${r.start}-${r.end}]`)) : [];
    };

    it('adds new lines, finishes the unfinished last line and filters only what is new', async () => {
      const { posted, send } = await loadWorker();
      const disk = growingFile('09:00 INFO one\n09:01 ERROR two\n09:02 ERROR thr');
      send({ type: 'open', file: disk.file(), source: { kind: 'handle', handle: disk.handle } });
      await until(() => posted.some((m) => m.type === 'loaded'));
      expect(posted.find((m) => m.type === 'loaded')).toMatchObject({ lines: 3, followable: true });
      send({ type: 'view', id: 1, query: errorsOnly });
      expect(posted.at(-1)).toMatchObject({ type: 'view', rowCount: 3, matches: 2 });

      disk.append('ee\n09:03 INFO four\n09:04 ERROR five\n');
      send({ type: 'follow', on: true });
      await until(() => posted.some((m) => m.type === 'appended'));
      send({ type: 'follow', on: false });

      const appended = posted.find((m) => m.type === 'appended');
      expect(appended).toMatchObject({ id: 1, lines: 5, added: 2, matches: 3, rowCount: 5 });
      send({ type: 'rows', id: 1, start: 0, count: 10 });
      expect(lineTexts(posted)).toEqual(['[gap 0-1]', '09:01 ERROR two', '09:02 ERROR three', '[gap 3-4]', '09:04 ERROR five']);
    });

    it('reads the file again from the start when it is truncated', async () => {
      const { posted, send } = await loadWorker();
      const disk = growingFile('09:00 INFO one\n09:01 INFO two\n');
      send({ type: 'open', file: disk.file(), source: { kind: 'handle', handle: disk.handle } });
      await until(() => posted.some((m) => m.type === 'loaded'));
      disk.write('09:05 ERROR fresh\n');
      send({ type: 'follow', on: true });
      await until(() => posted.filter((m) => m.type === 'loaded').length === 2);
      send({ type: 'follow', on: false });
      expect(posted.filter((m) => m.type === 'loaded').at(-1)).toMatchObject({ lines: 1, reload: true, followable: true });
    });

    it('reads a replaced file again even when its first kilobyte is the same', async () => {
      const { posted, send } = await loadWorker();
      const banner = `# ${'='.repeat(1100)}\n`;
      const disk = growingFile(`${banner}09:00 INFO old one\n`);
      send({ type: 'open', file: disk.file(), source: { kind: 'handle', handle: disk.handle } });
      await until(() => posted.some((m) => m.type === 'loaded'));
      disk.write(`${banner}09:05 INFO new one\n09:06 INFO new two\n`);
      send({ type: 'follow', on: true });
      await until(() => posted.filter((m) => m.type === 'loaded').length === 2 || posted.some((m) => m.type === 'appended'));
      send({ type: 'follow', on: false });
      expect(posted.some((m) => m.type === 'appended')).toBe(false);
      expect(posted.filter((m) => m.type === 'loaded').at(-1)).toMatchObject({ lines: 3, reload: true });
    });

    it('reports a file that changed while loading and then disappeared', async () => {
      const { posted, send } = await loadWorker();
      const changed = new DOMException('changed', 'NotReadableError');
      const file = {
        name: 'app.log',
        size: 10,
        lastModified: 1,
        slice: () => new Blob(['ab']),
        stream: () => new ReadableStream({ pull: (c) => c.error(changed) }),
      } as unknown as File;
      const handle = {
        kind: 'file',
        getFile: async () => {
          throw new DOMException('gone', 'NotFoundError');
        },
      } as unknown as FileSystemFileHandle;
      send({ type: 'open', file, source: { kind: 'handle', handle } });
      await until(() => posted.some((m) => m.type === 'failed'));
      expect(posted.find((m) => m.type === 'failed')).toMatchObject({ message: expect.stringContaining('app.log') });
    });

    it('stops following when the file is deleted', async () => {
      const { posted, send } = await loadWorker();
      const disk = growingFile('09:00 INFO one\n');
      send({ type: 'open', file: disk.file(), source: { kind: 'handle', handle: disk.handle } });
      await until(() => posted.some((m) => m.type === 'loaded'));
      disk.remove();
      send({ type: 'follow', on: true });
      await until(() => posted.some((m) => m.type === 'follow-stopped'));
      expect(posted.find((m) => m.type === 'follow-stopped')).toMatchObject({ reason: 'The file was moved or deleted.' });
    });

    it('follows a link by downloading only what follows the last kilobyte read', async () => {
      let disk = '09:00 INFO one\n09:01 ERROR two\n';
      const ranges: Array<string | null> = [];
      vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
        const range = new Headers(init?.headers).get('range');
        ranges.push(range);
        const from = Number(/bytes=(\d+)-/.exec(range ?? '')?.[1] ?? 0);
        return new Response(disk.slice(from), { status: range ? 206 : 200, headers: { 'content-type': 'text/plain' } });
      });
      const { posted, send } = await loadWorker();
      send({ type: 'open', file: new File([disk], 'app.log'), source: { kind: 'url', url: 'https://logs.example/app.log' } });
      await until(() => posted.some((m) => m.type === 'loaded'));
      expect(posted.find((m) => m.type === 'loaded')).toMatchObject({ followable: true, pollMs: 3000 });
      send({ type: 'view', id: 1, query: errorsOnly });
      disk += '09:02 ERROR three\n';
      send({ type: 'follow', on: true });
      await until(() => posted.some((m) => m.type === 'appended'));
      send({ type: 'follow', on: false });
      expect(ranges).toEqual(['bytes=0-']);
      expect(posted.find((m) => m.type === 'appended')).toMatchObject({ lines: 3, added: 1, matches: 2 });
    });

    it('stops following a link that starts answering 404', async () => {
      vi.stubGlobal('fetch', async () => new Response('gone', { status: 404, statusText: 'Not Found' }));
      const { posted, send } = await loadWorker();
      send({ type: 'open', file: new File(['a\n'], 'app.log'), source: { kind: 'url', url: 'https://logs.example/app.log' } });
      await until(() => posted.some((m) => m.type === 'loaded'));
      send({ type: 'follow', on: true });
      await until(() => posted.some((m) => m.type === 'follow-stopped'));
      expect(posted.find((m) => m.type === 'follow-stopped')).toMatchObject({ reason: 'logs.example answered 404 Not Found: the file was not found.' });
    });

    it('stops following when the file is replaced with a .gz', async () => {
      const { gzipSync } = await import('node:zlib');
      const { posted, send } = await loadWorker();
      const disk = growingFile('09:00 INFO one\n');
      send({ type: 'open', file: disk.file(), source: { kind: 'handle', handle: disk.handle } });
      await until(() => posted.some((m) => m.type === 'loaded'));
      const gz = gzipSync('09:05 INFO packed\n');
      (disk.handle as unknown as { getFile: () => Promise<File> }).getFile = async () => new File([gz], 'app.log', { lastModified: 99 });
      send({ type: 'follow', on: true });
      await until(() => posted.some((m) => m.type === 'follow-stopped'));
      expect(posted.filter((m) => m.type === 'loaded').at(-1)).toMatchObject({ reload: true, followable: false });
      expect(posted.find((m) => m.type === 'follow-stopped')).toMatchObject({ reason: expect.stringContaining("can't be followed") });
    });

    it('offers no live tail for a .gz link', async () => {
      const { posted, send } = await loadWorker();
      const { gzipSync } = await import('node:zlib');
      send({ type: 'open', file: new File([gzipSync('a\n')], 'app.log.gz'), source: { kind: 'url', url: 'https://logs.example/app.log.gz' } });
      await until(() => posted.some((m) => m.type === 'loaded'));
      expect(posted.find((m) => m.type === 'loaded')).toMatchObject({ followable: false });
    });

    it('offers no live tail without a handle', async () => {
      const { posted, send } = await loadWorker();
      send({ type: 'open', file: new File(['a\n'], 'pasted.log') });
      await until(() => posted.some((m) => m.type === 'loaded'));
      expect(posted.find((m) => m.type === 'loaded')).toMatchObject({ followable: false });
    });
  });
});
