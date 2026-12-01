/**
 * Builds the list of rows the viewer shows: line indexes (>= 0) and "gap"
 * rows standing for a run of hidden lines. A gap row is stored as
 * `-(start + 1)`, where `start` is the first hidden line; it runs up to the
 * next visible line (or the end of the file).
 */
export interface ViewInput {
  lineCount: number;
  /** Whether a line passes the level toggles. */
  levelOn: (i: number) => boolean;
  /** Whether a line matches the search; null when there is no search. */
  isMatch: ((i: number) => boolean) | null;
  /** Hide non-matching lines (true) or only highlight matches (false). */
  filter: boolean;
  /** Lines of context to keep around each match when filtering. */
  context: number;
  /** Lines always shown: bookmarks and gaps the user expanded. */
  forced: (i: number) => boolean;
}

export function buildView(v: ViewInput): Int32Array {
  return Int32Array.from(buildRows(v, 0, false));
}

/**
 * The rows for lines `from` up to the end. Matches up to `context` lines
 * before `from` still count, so a live-tail append can rebuild only the end
 * of the view. `inGap` says the row just before `from` is a gap, which the
 * first hidden lines then continue instead of starting a second one.
 */
export function buildRows(v: ViewInput, from: number, inGap: boolean): number[] {
  const n = v.lineCount;
  const useMatches = v.filter && v.isMatch !== null;
  let near: Uint8Array | null = null;
  if (useMatches) {
    near = new Uint8Array(Math.max(0, n - from));
    for (let i = Math.max(0, from - v.context); i < n; i++) {
      if (v.levelOn(i) && v.isMatch!(i)) {
        const a = Math.max(from, i - v.context);
        const b = Math.min(n - 1, i + v.context);
        for (let j = a; j <= b; j++) near[j - from] = 1;
      }
    }
  }
  const rows: number[] = [];
  for (let i = from; i < n; i++) {
    const visible = v.forced(i) || (v.levelOn(i) && (near === null || near[i - from] === 1));
    if (visible) {
      rows.push(i);
      inGap = false;
    } else if (!inGap) {
      rows.push(-(i + 1));
      inGap = true;
    }
  }
  return rows;
}

/** Index of the first row at or after line `line` (rows are in line order). */
export function firstRowFrom(rows: Int32Array, line: number): number {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const v = rows[mid]!;
    if ((v < 0 ? -v - 1 : v) < line) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function isGap(row: number): boolean {
  return row < 0;
}

export function gapStart(row: number): number {
  return -row - 1;
}

/** First hidden line and the line after the last, for the gap at `rows[index]`. */
export function gapRange(rows: Int32Array, index: number, lineCount: number): [number, number] {
  const start = gapStart(rows[index]!);
  const next = rows[index + 1];
  return [start, next === undefined ? lineCount : next];
}

/**
 * Adds [start, end) to a list of opened line ranges, joining it with any
 * range it overlaps or touches, so a run of revealed lines is always one
 * range (and gets one "hide again" control). Returns a new list.
 */
export function mergeRange(ranges: ReadonlyArray<readonly [number, number]>, add: readonly [number, number]): Array<[number, number]> {
  let [s, e] = add;
  if (e <= s) return ranges.map(([a, b]) => [a, b]);
  const out: Array<[number, number]> = [];
  for (const [a, b] of ranges) {
    if (b < s || a > e) out.push([a, b]);
    else {
      s = Math.min(s, a);
      e = Math.max(e, b);
    }
  }
  out.push([s, e]);
  return out.sort((x, y) => x[0] - y[0]);
}

/** Lines one "show more" click reveals from a gap. */
export const GAP_STEP = 5;

/** Gaps this small open fully in one click: "show more" would only cost clicks. */
export const GAP_SMALL = 10;

