/// <reference lib="webworker" />
import { fileNameFromUrl } from '../core/autoOpen';
import { detectLevel } from '../core/level';
import { LineStore } from '../core/lineStore';
import { compileQuery } from '../core/query';
import { isGzip, readLines } from '../core/readLines';
import { HEAD_BYTES, cursorAtEnd, readAppended, sameBytes, type TailCursor } from '../core/tail';
import { BASE_POLL_MS, LookFailed, MAX_FAILED_LOOKS, fetchWhole, lookAtUrl, pollDelay, type UrlTailState } from '../core/urlTail';
import { buildRows, buildView, firstRowFrom, gapRange, isGap, mergeRange } from '../core/view';
import { visualLines, wrapStarts } from '../core/wrap';
import type { Request, Response, Row, TailSource, ViewQuery } from './protocol';

// All file data lives here, off the main thread. The page only ever asks for
// the rows on screen, so a multi-GB log never blocks scrolling or typing.

declare const self: DedicatedWorkerGlobalScope;

let store = new LineStore();
let rows: Int32Array = new Int32Array(0);
let query: ViewQuery | null = null;
let matcher: RegExp | null = null;
const bookmarks = new Set<number>();
let expanded = new Uint8Array(0);
/** The gaps the user opened, as [start, end) line ranges, so each can be closed again. */
let opened: Array<[number, number]> = [];
/** Which lines match the search (one byte per line), kept so live tail tests only new lines. */
let mask: Uint8Array | null = null;
let levelsOn = new Uint8Array(8);
let matches = 0;
/** The view id the rows belong to. */
let viewId = 0;

/** A followed file: where its complete lines end, and how it looked last time. */
interface Tail {
  source: TailSource;
  cursor: TailCursor;
  /** The store's last line is still being written and will be replaced. */
  partial: boolean;
  size: number;
  modified: number;
  /** The file's first bytes, to notice it was replaced by a new file (rotation). */
  head: Uint8Array;
  /** The bytes just before `cursor.committed`: a replacement that starts the same still differs here. */
  edge: Uint8Array;
  /** For a link: whether the server sends just the new bytes, and its last ETag. */
  link: UrlTailState | null;
  /** The wait before the next look, and looks that failed in a row. */
  delay: number;
  failures: number;
}
let tail: Tail | null = null;
let following = false;
let pollTimer: ReturnType<typeof setTimeout> | undefined;
let polling = false;

/** Follow gave up: the reason is shown in the status bar. */
class StopFollow extends Error {}

function post(msg: Response): void {
  self.postMessage(msg);
}

let loadGeneration = 0;
const READ_ATTEMPTS = 5;

/** The error Chrome gives when a file changed on disk after it was picked. */
function isChangedWhileReading(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'NotReadableError';
}

async function readAll(file: File, generation: number): Promise<LineStore> {
  const next = new LineStore();
  let bytes = 0;
  let lastReport = 0;
  for await (const batch of readLines(file)) {
    if (generation !== loadGeneration) return next;
    next.append(batch);
    for (const l of batch) bytes += l.length + 1;
    const now = performance.now();
    if (now - lastReport > 100) {
      lastReport = now;
      post({ type: 'progress', lines: next.length, bytes, totalBytes: file.size });
    }
  }
  return next;
}

async function open(file: File, source?: TailSource, reload = false): Promise<void> {
  const handle = source?.kind === 'handle' ? source.handle : undefined;
  // A newer open (another file picked or dropped mid-load) supersedes this
  // one: each load fills its own store and only the latest one is published.
  const generation = ++loadGeneration;
  if (!reload) {
    tail = null;
    setFollow(false);
  }
  const started = performance.now();
  let next: LineStore;
  // Chrome refuses to read a File once the file on disk changed after it was
  // taken, which happens all the time with a log that is being written. With
  // a handle, take a fresh copy and start over a few times before giving up.
  for (let attempt = 1; ; attempt++) {
    try {
      next = await readAll(file, generation);
      break;
    } catch (err) {
      if (generation !== loadGeneration) return;
      let failure = err;
      if (handle && attempt < READ_ATTEMPTS && isChangedWhileReading(err)) {
        try {
          file = await handle.getFile();
          continue;
        } catch (again) {
          // Gone or unreadable now: report that instead of hanging on the loading screen.
          failure = again;
        }
      }
      post({ type: 'failed', message: `Couldn't read ${file.name}: ${(failure as Error).message}` });
      return;
    }
  }
  if (generation !== loadGeneration) return;
  let followed: Tail | null = null;
  try {
    followed = source && !(await isGzip(file)) ? await startTail(source, file) : null;
  } catch {
    // Changed again in the meantime: open it, just without live tail.
  }
  if (generation !== loadGeneration) return;
  store = next;
  tail = followed;
  if (reload && !tail && following) {
    // Replaced by something that can't be followed (a .gz, say): say so rather than look at nothing.
    setFollow(false);
    post({ type: 'follow-stopped', reason: "The file was replaced with one that can't be followed." });
  }
  // The page sends a fresh query for the new lines.
  query = null;
  viewId = -1;
  bookmarks.clear();
  expanded = new Uint8Array(store.length);
  opened = [];
  rows = new Int32Array(0);
  mask = null;
  post({
    type: 'loaded',
    lines: store.length,
    counts: [...store.counts],
    ms: Math.round(performance.now() - started),
    followable: tail !== null,
    reload,
    pollMs: tail?.delay ?? 0,
  });
}

// ---- Live tail ------------------------------------------------------------

async function startTail(source: TailSource, file: File): Promise<Tail> {
  const cursor = await cursorAtEnd(file);
  const head = new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer());
  const edge = await edgeBytes(file, cursor.committed);
  const link: UrlTailState | null =
    source.kind === 'url'
      ? {
          url: source.url,
          committed: cursor.committed,
          edge,
          head,
          size: file.size,
          rest: new Uint8Array(await file.slice(cursor.committed).arrayBuffer()),
          ranges: true,
          etag: null,
        }
      : null;
  return {
    source,
    cursor,
    partial: cursor.committed < file.size,
    size: file.size,
    modified: file.lastModified,
    head,
    edge,
    link,
    delay: baseDelay(source),
    failures: 0,
  };
}

function baseDelay(source: TailSource): number {
  if (source.kind === 'handle') return BASE_POLL_MS.handle;
  return source.url.startsWith('file:') ? BASE_POLL_MS.file : BASE_POLL_MS.web;
}

function edgeBytes(file: Blob, committed: number): Promise<Uint8Array> {
  return file
    .slice(Math.max(0, committed - HEAD_BYTES), committed)
    .arrayBuffer()
    .then((b) => new Uint8Array(b));
}

function setFollow(on: boolean): void {
  following = on;
  clearTimeout(pollTimer);
  pollTimer = undefined;
  if (on) void tick();
}

async function tick(): Promise<void> {
  try {
    await poll();
  } catch (err) {
    setFollow(false);
    const reason = err instanceof StopFollow ? err.message : `Can't read the file any more (${(err as Error).message}).`;
    post({ type: 'follow-stopped', reason });
  }
  if (following) pollTimer = setTimeout(() => void tick(), tail?.delay ?? BASE_POLL_MS.handle);
}

/** What one look found: nothing, new bytes after the cursor, or a file to read again from the start. */
type Look =
  | { kind: 'same' }
  | { kind: 'grew'; bytes: Uint8Array; size: number; modified: number; head: Uint8Array }
  | { kind: 'reset'; file: File };

/** One look at the followed file: read what it gained, or reload it if it shrank or was replaced. */
async function poll(): Promise<void> {
  const t = tail;
  if (!t || polling) return;
  polling = true;
  const started = performance.now();
  let wholeBytes = 0;
  try {
    let look: Look;
    if (t.source.kind === 'url' && t.link) {
      look = await lookAtLink(t.link, t);
      // Without ranges each look downloads the whole file: look less often as it grows.
      if (!t.link.ranges) wholeBytes = t.link.size;
    } else if (t.source.kind === 'handle') {
      look = await lookAtHandle(t, t.source.handle);
    } else return;
    if (tail !== t || look.kind === 'same') return;
    if (look.kind === 'reset') {
      await open(look.file, t.source, true);
      return;
    }
    const { bytes } = look;
    const got = readAppended(bytes, t.cursor);
    const before = t.cursor.committed;
    t.size = look.size;
    t.modified = look.modified;
    t.head = look.head;
    if (got.cursor.committed !== t.cursor.committed) {
      // The new edge is already in hand: the last bytes read, plus earlier edge bytes if few were read.
      const end = got.cursor.committed - t.cursor.committed;
      const joined = new Uint8Array(t.edge.length + end);
      joined.set(t.edge);
      joined.set(bytes.subarray(0, end), t.edge.length);
      t.edge = joined.slice(Math.max(0, joined.length - HEAD_BYTES));
    }
    t.cursor = got.cursor;
    if (t.link) {
      t.link.committed = got.cursor.committed;
      t.link.edge = t.edge;
      t.link.head = t.head;
      t.link.size = t.size;
      t.link.rest = bytes.slice(got.cursor.committed - before);
    }
    const replace = t.partial;
    t.partial = got.partial !== '';
    appendLines(got.lines, got.partial, replace);
  } finally {
    polling = false;
    if (tail === t) {
      const delay = pollDelay(baseDelay(t.source), wholeBytes, performance.now() - started);
      if (delay !== t.delay) {
        t.delay = delay;
        post({ type: 'pace', ms: delay });
      }
    }
  }
}

async function lookAtHandle(t: Tail, handle: FileSystemFileHandle): Promise<Look> {
  let file: File;
  try {
    file = await handle.getFile();
  } catch (err) {
    const gone = err instanceof DOMException && err.name === 'NotFoundError';
    throw new StopFollow(gone ? 'The file was moved or deleted.' : `Can't read the file any more (${(err as Error).message}).`);
  }
  if (file.size === t.size && file.lastModified === t.modified) return { kind: 'same' };
  try {
    const head = new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer());
    const n = Math.min(head.length, t.head.length);
    if (
      file.size < t.cursor.committed ||
      !sameBytes(head.subarray(0, n), t.head.subarray(0, n)) ||
      !sameBytes(await edgeBytes(file, t.cursor.committed), t.edge)
    ) {
      // Truncated, or rotated to a new file under the same name: start over.
      return { kind: 'reset', file };
    }
    const bytes = new Uint8Array(await file.slice(t.cursor.committed, file.size).arrayBuffer());
    return { kind: 'grew', bytes, size: file.size, modified: file.lastModified, head };
  } catch (err) {
    // Written to again while we read: the next look gets a fresh copy.
    if (isChangedWhileReading(err)) return { kind: 'same' };
    throw err;
  }
}

/**
 * A link has no handle: download again, just the new end where the server
 * allows it (core/urlTail.ts). A dropped connection or a 5xx is tried again
 * a couple of times before Follow gives up.
 */
async function lookAtLink(link: UrlTailState, t: Tail): Promise<Look> {
  try {
    const look = await lookAtUrl(link);
    t.failures = 0;
    if (look.kind === 'same') return look;
    if (look.kind === 'grew') return { kind: 'grew', bytes: look.bytes, size: look.size, modified: 0, head: look.head };
    const whole = look.whole ?? (await fetchWhole(link.url));
    return { kind: 'reset', file: new File([whole], fileNameFromUrl(link.url)) };
  } catch (err) {
    if (!(err instanceof LookFailed)) throw err;
    if (err.transient && ++t.failures < MAX_FAILED_LOOKS) return { kind: 'same' };
    throw new StopFollow(err.message);
  }
}

const levelOn = (i: number) => levelsOn[store.level(i)] === 1;

/**
 * Adds lines from the followed file and extends the view to cover them,
 * testing only the new lines. `replaceLast` drops the previous unfinished
 * last line first: it comes back complete in `lines` or as `partial`.
 */
function appendLines(lines: string[], partial: string, replaceLast: boolean): void {
  const before = store.length;
  if (replaceLast && store.length > 0) {
    const last = store.length - 1;
    if (mask && mask[last] === 1) {
      if (levelOn(last)) matches--;
      mask[last] = 0;
    }
    store.popLast();
  }
  const first = store.length;
  store.append(lines);
  if (partial) store.append([partial]);
  if (store.length === before && !replaceLast) return;

  if (expanded.length < store.length) {
    const grown = new Uint8Array(Math.max(store.length, expanded.length * 2));
    grown.set(expanded);
    expanded = grown;
  }
  let firstRow = rows.length;
  if (query) {
    if (mask) {
      if (mask.length < store.length) {
        const grown = new Uint8Array(Math.max(store.length, mask.length * 2));
        grown.set(mask);
        mask = grown;
      }
      for (let i = first; i < store.length; i++) {
        mask[i] = matcher!.test(store.text(i)) ? 1 : 0;
        if (mask[i] === 1 && levelOn(i)) matches++;
      }
    }
    // A new match can show up to `context` lines above it, so redo the view from there.
    const from = Math.max(0, first - query.context);
    firstRow = firstRowFrom(rows, from);
    const m = mask;
    const tailRows = buildRows(viewInput(m), from, firstRow > 0 && isGap(rows[firstRow - 1]!));
    const next = new Int32Array(firstRow + tailRows.length);
    next.set(rows.subarray(0, firstRow));
    next.set(tailRows, firstRow);
    rows = next;
  }
  post({
    type: 'appended',
    id: viewId,
    lines: store.length,
    added: store.length - before,
    counts: [...store.counts],
    firstRow,
    rowCount: rows.length,
    matches,
  });
}

function viewInput(m: Uint8Array | null) {
  return {
    lineCount: store.length,
    levelOn,
    isMatch: m ? (i: number) => m[i] === 1 : null,
    filter: query!.filter,
    context: query!.context,
    forced: (i: number) => bookmarks.has(i) || expanded[i] === 1,
  };
}

function rebuild(id: number): void {
  if (!query) return;
  viewId = id;
  const q = compileQuery(query);
  matcher = q.kind === 'ok' ? q.test : null;
  levelsOn = new Uint8Array(8);
  for (const code of query.levels) levelsOn[code] = 1;
  // Test every line once; the view and the match count both read this mask.
  matches = 0;
  mask = null;
  if (matcher) {
    mask = new Uint8Array(store.length);
    for (let i = 0; i < store.length; i++) {
      if (matcher.test(store.text(i))) {
        mask[i] = 1;
        if (levelOn(i)) matches++;
      }
    }
  }
  rows = buildView(viewInput(mask));
  post({
    type: 'view',
    id,
    rowCount: rows.length,
    matches,
    bookmarks: bookmarks.size,
    error: q.kind === 'error' ? q.message : null,
  });
}

/** The opened range holding `line`, if it was revealed from a gap. */
function openedRange(line: number): [number, number] | undefined {
  if (expanded[line] !== 1) return undefined;
  return opened.find(([s, e]) => line >= s && line < e);
}

function getRows(id: number, start: number, count: number): void {
  const out: Row[] = [];
  const end = Math.min(rows.length, start + count);
  for (let r = start; r < end; r++) {
    const v = rows[r]!;
    if (isGap(v)) {
      const [s, e] = gapRange(rows, r, store.length);
      const gap: Row = { kind: 'gap', start: s, end: e };
      if (s > 0 && expanded[s - 1] === 1) gap.afterRevealed = true;
      if (e < store.length && expanded[e] === 1) gap.beforeRevealed = true;
      out.push(gap);
    } else {
      const row: Row = { kind: 'line', line: v, text: store.text(v), level: store.level(v), bookmarked: bookmarks.has(v) };
      const range = openedRange(v);
      if (range) {
        row.extra = true;
        // The first row of the run carries the "hide again" control.
        const prev = r > 0 ? rows[r - 1]! : -1;
        if (prev < range[0]) {
          let n = 0;
          for (let i = range[0]; i < range[1]; i++) if (expanded[i] === 1) n++;
          row.revealed = { start: range[0], end: range[1], count: n };
        }
      }
      out.push(row);
    }
  }
  post({ type: 'rows', id, start, rows: out });
}

/** The lines on show, as a text file. Built in chunks so a huge view never needs one giant string. */
function exportShown(id: number): void {
  const parts: string[] = [];
  let chunk: string[] = [];
  let lines = 0;
  for (let r = 0; r < rows.length; r++) {
    const v = rows[r]!;
    if (isGap(v)) continue;
    chunk.push(store.text(v));
    lines++;
    if (chunk.length === 10_000) {
      parts.push(chunk.join('\n') + '\n');
      chunk = [];
    }
  }
  if (chunk.length) parts.push(chunk.join('\n') + '\n');
  post({ type: 'export', id, blob: new Blob(parts, { type: 'text/plain' }), lines });
}

/** An error line that starts an entry, not a stack frame continuing the one above. */
function isErrorStart(line: number): boolean {
  if (store.level(line) !== 1) return false;
  return line === 0 || store.level(line - 1) !== 1 || detectLevel(store.text(line)) !== null;
}

function find(id: number, fromRow: number, direction: 1 | -1, target: 'match' | 'error' | 'bookmark'): void {
  const hit = (line: number) =>
    target === 'bookmark' ? bookmarks.has(line)
    : target === 'error' ? isErrorStart(line)
    : matcher !== null && matcher.test(store.text(line));
  const n = rows.length;
  for (let step = 1; step <= n; step++) {
    const r = (((fromRow + step * direction) % n) + n) % n;
    const v = rows[r]!;
    if (!isGap(v) && hit(v)) {
      post({ type: 'found', id, row: r });
      return;
    }
  }
  post({ type: 'found', id, row: null });
}

self.onmessage = (e: MessageEvent<Request>) => {
  const m = e.data;
  switch (m.type) {
    case 'open':
      void open(m.file, m.source);
      break;
    case 'follow':
      setFollow(m.on && tail !== null);
      break;
    case 'view':
      query = m.query;
      expanded.fill(0);
      opened = [];
      rebuild(m.id);
      break;
    case 'expand':
      // Ranges that touch or overlap become one block with one ⌄.
      opened = mergeRange(opened, [m.start, m.end]);
      for (const [s, e] of opened) expanded.fill(1, s, e);
      rebuild(m.id);
      break;
    case 'collapse':
      opened = opened.filter(([s, e]) => !(s === m.start && e === m.end));
      expanded.fill(0, m.start, m.end);
      for (const [s, e] of opened) expanded.fill(1, s, e);
      rebuild(m.id);
      break;
    case 'bookmark':
      if (bookmarks.has(m.line)) bookmarks.delete(m.line);
      else bookmarks.add(m.line);
      rebuild(m.id);
      break;
    case 'rows':
      getRows(m.id, m.start, m.count);
      break;
    case 'wrap': {
      // Gap rows are always one screen line; text rows wrap at `cols`.
      const starts = wrapStarts(rows.length, (r) => {
        const v = rows[r]!;
        return isGap(v) ? 1 : visualLines(store.text(v), m.cols);
      });
      post({ type: 'wrap', id: m.id, cols: m.cols, starts });
      break;
    }
    case 'export':
      exportShown(m.id);
      break;
    case 'find':
      find(m.id, m.fromRow, m.direction, m.target);
      break;
  }
};
