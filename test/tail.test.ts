import { describe, expect, it } from 'vitest';
import { TAIL_SCAN_BYTES, cursorAtEnd, readAppended, sameBytes } from '../src/core/tail';

const bytes = (s: string) => new TextEncoder().encode(s);

describe('cursorAtEnd', () => {
  const blob = (s: string) => new Blob([s]);

  it('points just past the last line break', async () => {
    expect(await cursorAtEnd(blob('a\nb\n'))).toEqual({ committed: 4, endsCR: false });
    expect(await cursorAtEnd(blob('a\nbc'))).toEqual({ committed: 2, endsCR: false });
    expect(await cursorAtEnd(blob('ab\r'))).toEqual({ committed: 3, endsCR: true });
  });

  it('treats a file with no line break as one unfinished line', async () => {
    expect(await cursorAtEnd(blob('abc'))).toEqual({ committed: 0, endsCR: false });
    expect(await cursorAtEnd(blob(''))).toEqual({ committed: 0, endsCR: false });
  });

  it('finds the start of an unfinished line longer than one scan step', async () => {
    const long = 'x'.repeat(TAIL_SCAN_BYTES * 2 + 10);
    expect(await cursorAtEnd(blob(`first\n${long}`))).toEqual({ committed: 6, endsCR: false });
  });
});

describe('readAppended', () => {
  it('splits complete lines and keeps the unfinished one apart', () => {
    const got = readAppended(bytes('one\ntwo\r\nthr'), { committed: 5, endsCR: false });
    expect(got.lines).toEqual(['one', 'two']);
    expect(got.partial).toBe('thr');
    expect(got.cursor).toEqual({ committed: 5 + 9, endsCR: false });
  });

  it('reads an unfinished line again until it ends', () => {
    let got = readAppended(bytes('hel'), { committed: 0, endsCR: false });
    expect(got).toMatchObject({ lines: [], partial: 'hel', cursor: { committed: 0 } });
    got = readAppended(bytes('hello\n'), got.cursor);
    expect(got).toMatchObject({ lines: ['hello'], partial: '', cursor: { committed: 6 } });
  });

  it('joins a \\r\\n split across two looks', () => {
    const first = readAppended(bytes('a\r'), { committed: 0, endsCR: false });
    expect(first).toMatchObject({ lines: ['a'], cursor: { committed: 2, endsCR: true } });
    const second = readAppended(bytes('\nb\n'), first.cursor);
    expect(second.lines).toEqual(['b']);
    expect(second.cursor).toEqual({ committed: 5, endsCR: false });
  });

  it('never splits a multi-byte character at the end of a look', () => {
    const all = bytes('café\n');
    const cut = all.subarray(0, 4); // "caf" + the first byte of "é"
    const first = readAppended(cut, { committed: 0, endsCR: false });
    expect(first.cursor.committed).toBe(0);
    expect(readAppended(all, first.cursor).lines).toEqual(['café']);
  });

  it('changes nothing when there are no new bytes', () => {
    expect(readAppended(new Uint8Array(0), { committed: 7, endsCR: true })).toEqual({
      lines: [],
      partial: '',
      cursor: { committed: 7, endsCR: true },
    });
  });
});

describe('sameBytes', () => {
  it('compares contents', () => {
    expect(sameBytes(bytes('ab'), bytes('ab'))).toBe(true);
    expect(sameBytes(bytes('ab'), bytes('ac'))).toBe(false);
    expect(sameBytes(bytes('ab'), bytes('a'))).toBe(false);
  });
});
