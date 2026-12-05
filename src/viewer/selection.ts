/**
 * Keeps a text selection in the log alive across redraws.
 *
 * Only the rows on screen exist in the DOM, and each draw replaces them
 * (virtual scrolling). A selection points at DOM nodes, so a redraw, from
 * scrolling or from live tail adding lines, would silently drop it. Before a
 * redraw, the selection is saved as log positions (line number + character
 * offset in the line's text); afterwards it is put back on the new nodes.
 * Rows scrolled out of view keep their part of the selection: it comes back
 * when they are drawn again.
 */

export interface Point {
  line: number;
  offset: number;
}
export interface SavedSelection {
  anchor: Point;
  focus: Point;
}

/** The text of a row, the part a selection offset counts characters in. */
const textOf = (row: Element) => row.querySelector('.text');

/** The log position of a DOM point inside a line row, or null if it isn't in one. */
function pointAt(rows: HTMLElement, node: Node, offset: number): Point | null {
  const el = node instanceof Element ? node : node.parentElement;
  const row = el?.closest<HTMLElement>('.row[data-line]');
  if (!row || !rows.contains(row)) return null;
  const line = Number(row.dataset.line);
  const text = textOf(row);
  if (!text) return { line, offset: 0 };
  // In the gutter (before the text): the start of the line.
  if (!text.contains(node) && text.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING) return { line, offset: 0 };
  if (!text.contains(node)) return { line, offset: text.textContent?.length ?? 0 };
  const r = document.createRange();
  r.setStart(text, 0);
  r.setEnd(node, offset);
  return { line, offset: r.toString().length };
}

/** The DOM point for a log position, if that line is on screen. */
function domPoint(rows: HTMLElement, p: Point): [Node, number] | null {
  const row = rows.querySelector(`.row[data-line="${p.line}"]`);
  const text = row && textOf(row);
  if (!text) return null;
  const walk = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
  let left = p.offset;
  let last: Text | null = null;
  for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
    if (left <= n.length) return [n, left];
    left -= n.length;
    last = n;
  }
  return last ? [last, last.length] : [text, 0];
}

const samePoint = (a: Point, b: Point) => a.line === b.line && a.offset === b.offset;
const before = (a: Point, b: Point) => a.line < b.line || (a.line === b.line && a.offset < b.offset);

export class SelectionKeeper {
  private saved: SavedSelection | null = null;
  /** What `restore` last put on screen, so it isn't mistaken for a new selection by the user. */
  private shown: SavedSelection | null = null;

  constructor(private readonly rows: HTMLElement) {
    // A click or drag in the log starts a new selection (or clears it).
    rows.addEventListener('mousedown', () => this.clear());
  }

  /** There is a selection in the log, on screen or not. */
  get active(): boolean {
    this.capture();
    return this.saved !== null;
  }

  clear(): void {
    this.saved = null;
    this.shown = null;
  }

  /** Call before the rows are replaced. */
  capture(): void {
    const sel = document.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
      // A collapsed selection inside the log is what's left once its rows were removed: keep what was saved.
      if (sel && sel.rangeCount > 0 && !this.rows.contains(sel.anchorNode)) this.clear();
      return;
    }
    const anchor = sel.anchorNode && pointAt(this.rows, sel.anchorNode, sel.anchorOffset);
    const focus = sel.focusNode && pointAt(this.rows, sel.focusNode, sel.focusOffset);
    if (!anchor || !focus) {
      // Selected something else on the page.
      if (!this.rows.contains(sel.anchorNode) && !this.rows.contains(sel.focusNode)) this.clear();
      return;
    }
    const now = { anchor, focus };
    // Unchanged from what was restored (perhaps cut short to the screen): keep the whole saved one.
    if (this.shown && samePoint(this.shown.anchor, anchor) && samePoint(this.shown.focus, focus)) return;
    this.saved = now;
    this.shown = now;
  }

  /** Call after the rows are replaced: puts the saved selection back on whatever part of it is on screen. */
  restore(): void {
    const s = this.saved;
    if (!s) return;
    const lines = [...this.rows.querySelectorAll<HTMLElement>('.row[data-line]')].map((r) => Number(r.dataset.line));
    const sel = document.getSelection();
    if (!sel) return;
    if (lines.length === 0) return;
    const [start, end] = before(s.focus, s.anchor) ? [s.focus, s.anchor] : [s.anchor, s.focus];
    const first = Math.min(...lines);
    const last = Math.max(...lines);
    if (end.line < first || start.line > last) {
      // Entirely off screen: nothing to show, but keep it for when it scrolls back.
      if (sel.rangeCount > 0 && this.rows.contains(sel.anchorNode)) sel.removeAllRanges();
      this.shown = null;
      return;
    }
    const lastLen = textOf(this.rows.querySelector(`.row[data-line="${last}"]`)!)?.textContent?.length ?? 0;
    const from = start.line < first ? { line: first, offset: 0 } : start;
    const to = end.line > last ? { line: last, offset: lastLen } : end;
    const a = domPoint(this.rows, from);
    const b = domPoint(this.rows, to);
    if (!a || !b) return;
    const forward = !before(s.focus, s.anchor);
    if (forward) sel.setBaseAndExtent(a[0], a[1], b[0], b[1]);
    else sel.setBaseAndExtent(b[0], b[1], a[0], a[1]);
    this.shown = forward ? { anchor: from, focus: to } : { anchor: to, focus: from };
  }
}
