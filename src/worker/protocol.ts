// Messages between the viewer page and the parsing worker.

export interface ViewQuery {
  text: string;
  caseSensitive: boolean;
  regex: boolean;
  filter: boolean;
  context: number;
  /** Level codes that are switched on (see LEVEL_CODES; 0 = no level). */
  levels: number[];
}

/**
 * Where an opened file can be read again for live tail: a handle from the file
 * picker or a drop, or the link it was downloaded from (http(s), or a file://
 * tab sent to the viewer). Pasted text has neither.
 */
export type TailSource = { kind: 'handle'; handle: FileSystemFileHandle } | { kind: 'url'; url: string };

export type Request =
  /** `source` is set when the file can be read again later, so it can be followed. */
  | { type: 'open'; file: File; source?: TailSource }
  /** Live tail on or off: look for new lines every second or few (and once right away). */
  | { type: 'follow'; on: boolean }
  | { type: 'view'; id: number; query: ViewQuery }
  | { type: 'expand'; id: number; start: number; end: number }
  | { type: 'collapse'; id: number; start: number; end: number }
  | { type: 'export'; id: number }
  /** Screen lines per row when wrapped at `cols` characters, for the view `id`. */
  | { type: 'wrap'; id: number; cols: number }
  | { type: 'bookmark'; id: number; line: number }
  | { type: 'rows'; id: number; start: number; count: number }
  | { type: 'find'; id: number; fromRow: number; direction: 1 | -1; target: 'match' | 'error' | 'bookmark' };

export type Row =
  | {
      kind: 'line';
      line: number;
      text: string;
      level: number;
      bookmarked: boolean;
      /**
       * Set on the first line of a run the user revealed from a gap: the
       * lines that run covers, so it can be hidden again.
       */
      revealed?: { start: number; end: number; count: number };
      /** Shown only because the user revealed it from a gap. */
      extra?: boolean;
    }
  | {
      kind: 'gap';
      start: number;
      end: number;
      /** The line just above the gap was revealed by the user (so "show more" continues down from it). */
      afterRevealed?: boolean;
      /** The line just below the gap was revealed by the user (so "show more" continues up from it). */
      beforeRevealed?: boolean;
    };

export type Response =
  | { type: 'progress'; lines: number; bytes: number; totalBytes: number }
  /**
   * `followable`: the file can be live-tailed, looking every `pollMs`.
   * `reload`: the followed file was truncated or replaced and read again.
   */
  | { type: 'loaded'; lines: number; counts: number[]; ms: number; followable: boolean; reload: boolean; pollMs: number }
  /** Live tail now looks every `ms` (a link that must be downloaded whole is looked at less often as it grows). */
  | { type: 'pace'; ms: number }
  /**
   * Live tail added lines. When `id` is the current view, rows from
   * `firstRow` on changed (the rest are new) and `rowCount`/`matches` are
   * the view's new totals.
   */
  | { type: 'appended'; id: number; lines: number; added: number; counts: number[]; firstRow: number; rowCount: number; matches: number }
  /** The file couldn't be read. */
  | { type: 'failed'; message: string }
  /** Live tail stopped on its own, e.g. the file was deleted. */
  | { type: 'follow-stopped'; reason: string }
  | { type: 'view'; id: number; rowCount: number; matches: number; bookmarks: number; error: string | null }
  | { type: 'rows'; id: number; start: number; rows: Row[] }
  | { type: 'found'; id: number; row: number | null }
  /** Every line the view shows (no gap rows), joined with newlines. */
  | { type: 'export'; id: number; blob: Blob; lines: number }
  | { type: 'wrap'; id: number; cols: number; starts: Uint32Array };
