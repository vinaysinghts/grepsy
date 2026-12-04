/**
 * Live tail for logs opened from a link: an http(s) URL, or a file:// tab
 * that was sent to the viewer. There is no handle to ask for a fresh copy,
 * so each look downloads again, but only the new end of the file where the
 * server allows it (ADR 0009, phases 2 and 3).
 *
 * Each look asks for `Range: bytes=F-`, where F is the start of the "edge":
 * the last kilobyte of complete lines already read. The edge comes back
 * first, so the same request both checks that the file is still the one
 * being followed and returns the new bytes after it.
 *
 * - A server that supports ranges answers 206 with just those bytes.
 * - Chrome's file:// loader honours the range too, but answers 200, sends no
 *   Content-Range, and fails outright when F is at or past the end of the
 *   file. So for file:// a 200 is taken as ranged when it starts with the
 *   edge, and a failure is followed by one plain download to tell a file
 *   that shrank (reload it) from one that is gone.
 * - A server that ignores ranges answers 200 with the whole file. Then every
 *   look costs the whole file, so looks get further apart as it grows
 *   (`pollDelay`). An ETag lets an unchanged file cost a 304 instead.
 */
import { HTML_PAGE_MESSAGE, httpFailureMessage, isHtmlResponse, networkFailureMessage } from './download';
import { HEAD_BYTES, sameBytes } from './tail';

/** What a link poller remembers between looks. Updated in place by `lookAtUrl`. */
export interface UrlTailState {
  url: string;
  /** Byte offset just past the last complete line already read. */
  committed: number;
  /** Up to HEAD_BYTES bytes just before `committed`. */
  edge: Uint8Array;
  /** The first HEAD_BYTES bytes of the file. */
  head: Uint8Array;
  /** File size at the last look. */
  size: number;
  /** The bytes after `committed` at the last look: an unfinished last line ('' if none). */
  rest: Uint8Array;
  /** Keep asking for ranges. Cleared once a server shows it ignores them. */
  ranges: boolean;
  /** The server's ETag at the last look, for a cheap "not changed" answer. */
  etag: string | null;
}

export type UrlLook =
  /** Nothing new. */
  | { kind: 'same' }
  /** The file grew: `bytes` are everything from `committed` to the end, and `size` the new size. */
  | { kind: 'grew'; bytes: Uint8Array; size: number; head: Uint8Array }
  /** Truncated or replaced: read it again from the start. `whole` is the new file if it was already downloaded. */
  | { kind: 'reset'; whole: Blob | null };

/** The look itself failed (network or HTTP error). The caller decides whether to try again. */
export class LookFailed extends Error {
  /** Whether trying again later can help (a dropped connection, a 5xx), as opposed to a 404 or a web page. */
  constructor(
    message: string,
    readonly transient: boolean,
  ) {
    super(message);
  }
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

const isFileUrl = (url: string) => url.startsWith('file:');

/** One look at a followed link. */
export async function lookAtUrl(s: UrlTailState, fetchFn: Fetch = fetch): Promise<UrlLook> {
  const from = Math.max(0, s.committed - s.edge.length);
  // Chrome's file:// loader fails a range that starts at the end, so an
  // empty file is always read whole.
  const ranged = s.ranges && from < s.size;
  const headers: Record<string, string> = {};
  if (ranged) headers.Range = `bytes=${from}-`;
  if (s.etag) headers['If-None-Match'] = s.etag;

  let res: Response;
  try {
    res = await fetchFn(s.url, { headers, cache: 'no-store' });
  } catch {
    if (!ranged || !isFileUrl(s.url)) throw new LookFailed(networkFailureMessage(s.url), true);
    // file:// fails a range past the end: the file shrank, or is gone. A plain read tells which.
    try {
      res = await fetchFn(s.url, { cache: 'no-store' });
    } catch {
      throw new LookFailed('The file was moved or deleted.', false);
    }
    const whole = await readBody(res, s.url);
    return { kind: 'reset', whole: new Blob([whole]) };
  }
  if (res.status === 304) return { kind: 'same' };
  // The range starts past the end: the file got shorter.
  if (res.status === 416) return { kind: 'reset', whole: null };
  const body = await readBody(res, s.url);
  s.etag = res.headers.get('etag');

  if (ranged && (res.status === 206 || isFileUrl(s.url))) {
    const fullBody = res.status !== 206 && from > 0 && looksWhole(body, s, from);
    if (!fullBody) {
      if (body.length < s.edge.length || !sameBytes(body.subarray(0, s.edge.length), s.edge)) return { kind: 'reset', whole: null };
      const size = from + body.length;
      // Compare the unfinished line too, so it is redrawn even if it changed without growing.
      if (sameBytes(body.subarray(s.committed - from), s.rest)) return { kind: 'same' };
      // The edge matched, but a replacement can share it (a log rewritten
      // from the same template). Before appending, check the first kilobyte
      // too, as the handle path does: one small extra request, only on growth.
      if (from > 0 && !(await sameHead(s, fetchFn))) return { kind: 'reset', whole: null };
      return { kind: 'grew', bytes: body.subarray(s.committed - from), size, head: s.head };
    }
    // file:// sent the whole file after all: stop asking for ranges.
    s.ranges = false;
  } else if (ranged) {
    // The server ignored the range and sent the whole file.
    s.ranges = false;
  }

  const head = body.subarray(0, HEAD_BYTES);
  const n = Math.min(head.length, s.head.length);
  const sameStart = sameBytes(head.subarray(0, n), s.head.subarray(0, n));
  const sameEdge = body.length >= s.committed && sameBytes(body.subarray(from, s.committed), s.edge);
  if (sameStart && sameEdge && sameBytes(body.subarray(s.committed), s.rest)) return { kind: 'same' };
  if (
    body.length < s.committed ||
    !sameBytes(head.subarray(0, n), s.head.subarray(0, n)) ||
    !sameBytes(body.subarray(from, s.committed), s.edge)
  ) {
    return { kind: 'reset', whole: new Blob([body]) };
  }
  return { kind: 'grew', bytes: body.subarray(s.committed), size: body.length, head: head.slice() };
}

/** Whether the file still starts with the bytes it started with. Any failure counts as "no", which reloads it. */
async function sameHead(s: UrlTailState, fetchFn: Fetch): Promise<boolean> {
  try {
    const res = await fetchFn(s.url, { headers: { Range: `bytes=0-${HEAD_BYTES - 1}` }, cache: 'no-store' });
    if (!res.ok) return false;
    const head = new Uint8Array(await res.arrayBuffer()).subarray(0, s.head.length);
    return sameBytes(head, s.head);
  } catch {
    return false;
  }
}

/** A 200 for a ranged file:// request that holds the whole file rather than the range. */
function looksWhole(body: Uint8Array, s: UrlTailState, from: number): boolean {
  return body.length >= s.committed && sameBytes(body.subarray(from, s.committed), s.edge) && !sameBytes(body.subarray(0, s.edge.length), s.edge);
}

async function readBody(res: Response, url: string): Promise<Uint8Array<ArrayBuffer>> {
  if (!res.ok) {
    const host = isFileUrl(url) ? 'The file' : new URL(url).host;
    throw new LookFailed(httpFailureMessage(host, res.status, res.statusText), res.status >= 500 || res.status === 429);
  }
  if (isHtmlResponse(res.headers.get('content-type'))) throw new LookFailed(HTML_PAGE_MESSAGE, false);
  return new Uint8Array(await res.arrayBuffer());
}

/** Downloads a followed link again from the start, after it was truncated or replaced. */
export async function fetchWhole(url: string, fetchFn: Fetch = fetch): Promise<Blob> {
  let res: Response;
  try {
    res = await fetchFn(url, { cache: 'no-store' });
  } catch {
    throw new LookFailed(networkFailureMessage(url), true);
  }
  return new Blob([await readBody(res, url)]);
}

/** How often to look, in ms, by where the file comes from. */
export const BASE_POLL_MS = { handle: 1000, file: 1000, web: 3000 } as const;
/** The longest wait between looks. */
export const MAX_POLL_MS = 30_000;
/** For a whole-file download each look, wait 1 s for every this many bytes. */
export const WHOLE_BYTES_PER_SECOND = 2 * 1024 * 1024;
/** Looks that fail in a row before Follow gives up. */
export const MAX_FAILED_LOOKS = 3;

/**
 * The wait before the next look. A look that downloads the whole file waits
 * longer the bigger the file is, and every look waits at least a few times as
 * long as the last one took, so a slow disk or server is never kept busy.
 */
export function pollDelay(base: number, wholeBytes: number, tookMs: number): number {
  const bySize = (wholeBytes / WHOLE_BYTES_PER_SECOND) * 1000;
  return Math.round(Math.min(MAX_POLL_MS, Math.max(base, bySize, tookMs * 4)));
}
