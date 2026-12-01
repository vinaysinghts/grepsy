/**
 * Live tail: turning the bytes a growing log gained since the last look into
 * lines. Chrome can't watch a file, so the worker polls it (see ADR 0009) and
 * reads only the bytes after `committed`, the end of the last complete line.
 * Bytes after the last line break are a line still being written: shown as
 * it stands, and read again on the next look.
 */

const LF = 0x0a;
const CR = 0x0d;

/** How far back from the end of a file to look for the last line break. */
export const TAIL_SCAN_BYTES = 64 * 1024;

/** Bytes compared at the start of the file to notice it was replaced (log rotation). */
export const HEAD_BYTES = 1024;

export interface TailCursor {
  /** Byte offset just past the last complete line. */
  committed: number;
  /** The last complete line ended in a bare \r, so a \n arriving next belongs to it. */
  endsCR: boolean;
}

/**
 * Where the complete lines end in the last bytes of a file (`bytes` holds
 * the file from byte `offset` on). With no line break in the scanned bytes
 * the whole file is one unfinished line, unless the scan didn't reach the
 * start of the file: then the last line is taken as complete.
 */
export function cursorAtEnd(bytes: Uint8Array, offset: number): TailCursor {
  for (let i = bytes.length - 1; i >= 0; i--) {
    const b = bytes[i]!;
    if (b === LF || b === CR) return { committed: offset + i + 1, endsCR: b === CR };
  }
  return offset === 0 ? { committed: 0, endsCR: false } : { committed: offset + bytes.length, endsCR: false };
}

export interface Appended {
  /** Lines completed by the new bytes. */
  lines: string[];
  /** Text after the last line break: a line still being written ('' if none). */
  partial: string;
  cursor: TailCursor;
}

/** Splits the bytes from `cursor.committed` to the end of the file into lines. */
export function readAppended(bytes: Uint8Array, cursor: TailCursor): Appended {
  let start = 0;
  // The \n of a \r\n split across two looks: the line already ended.
  if (cursor.endsCR && bytes[0] === LF) start = 1;
  let last = -1;
  for (let i = bytes.length - 1; i >= start; i--) {
    if (bytes[i] === LF || bytes[i] === CR) {
      last = i;
      break;
    }
  }
  const decoder = new TextDecoder();
  const lines: string[] = [];
  if (last >= start) {
    const text = decoder.decode(bytes.subarray(start, last + 1));
    let from = 0;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (c === LF || c === CR) {
        lines.push(text.slice(from, i));
        if (c === CR && text.charCodeAt(i + 1) === LF) i++;
        from = i + 1;
      }
    }
  }
  const partial = decoder.decode(bytes.subarray(last + 1 > start ? last + 1 : start));
  const committed = cursor.committed + (last >= start ? last + 1 : start);
  const endsCR = last >= start ? bytes[last] === CR : cursor.endsCR && bytes.length === 0;
  return { lines, partial, cursor: { committed, endsCR } };
}

/** Whether two byte arrays hold the same bytes. */
export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
