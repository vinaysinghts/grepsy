import { describe, expect, it } from 'vitest';
import { cursorAtEnd, readAppended, sameBytes } from '../src/core/tail';

const bytes = (s: string) => new TextEncoder().encode(s);

describe('cursorAtEnd', () => {
  it('points just past the last line break', () => {
    expect(cursorAtEnd(bytes('a\nb\n'), 0)).toEqual({ committed: 4, endsCR: false });
    expect(cursorAtEnd(bytes('a\nbc'), 0)).toEqual({ committed: 2, endsCR: false });
    expect(cursorAtEnd(bytes('a\r'), 10)).toEqual({ committed: 12, endsCR: true });
  });

  it('treats a file with no line break as one unfinished line', () => {
    expect(cursorAtEnd(bytes('abc'), 0)).toEqual({ committed: 0, endsCR: false });
  });

  it('gives up on a last line longer than the scan and calls it complete', () => {
    expect(cursorAtEnd(bytes('abc'), 100)).toEqual({ committed: 103, endsCR: false });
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
