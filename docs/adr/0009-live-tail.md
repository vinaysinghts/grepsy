# 9. Live tail by polling a file handle

Date: 2026-12-01 · Status: accepted

## Context

People open a log while the app is still writing it and want to watch new lines arrive, like `tail -f` or `less +F`. A browser can't watch a file: there is no change event for local files, and a `File` from `<input type="file">` or a drop is a snapshot that Chrome refuses to read (`NotReadableError`) once the file on disk changes.

Options looked at:

| Source | Can it be followed? |
| --- | --- |
| File chosen with Chrome's picker or dropped | Yes. `showOpenFilePicker()` and `DataTransferItem.getAsFileSystemHandle()` return a `FileSystemFileHandle`; each `getFile()` is a fresh snapshot, so new bytes can be read with `file.slice(offset)`. |
| http(s) link | Yes, by asking for `Range: bytes=N-`, if the server supports ranges. Later. |
| `file://` tab (auto-open) | Only by downloading the whole file again on each look: there is no handle and no range support. Later, or by offering "pick this file to follow it". |
| Pasted text, `.gz` | No. |

## Decision

- **Start with picked and dropped files.** The start screen's file box calls `showOpenFilePicker()` (the plain input stays as the fallback). A drop asks for the handle during the drop event, since the drop data is gone afterwards. The handle goes to the worker with the file (ADR 4: the worker owns the file).
- **Off by default, turned on per file.** The status bar has a **Follow** button (Shift+F), greyed out when the file can't be followed, with a hint (on hover, focus, click or Shift+F) to open the file from the home screen. Follow ends when another file is opened.
- **The worker polls.** While Follow is on and the tab is visible, the worker calls `getFile()` about once a second. Unchanged size and modified time means nothing to do. Otherwise it reads only the bytes after the last complete line (`src/core/tail.ts`).
- **An unfinished last line is shown, then replaced.** Bytes after the last line break are a line still being written. It is shown as it stands, and on the next look the worker drops it (`LineStore.popLast`) and reads it again from its first byte. To find where that line starts, the worker looks back from the end of the file 64 KB at a time, so an unfinished line of any length is replaced whole. Re-reading from a line boundary also means a UTF-8 character or a `\r\n` split across two looks is never broken.
- **Only new lines are searched.** The worker keeps the match mask from the last search and tests only the new lines. A match can show `context` lines above it, so the view is rebuilt from `context` lines before the first new line (`buildRows`, `firstRowFrom` in `src/core/view.ts`); rows above that are kept. The page drops only the cached rows from the first changed row.
- **The view sticks to the end only while you are at the end.** Scrolling up stops sticking; new lines then wait behind a "↓ N new lines" pill, and clicking it (or scrolling back to the end) sticks again.
- **Truncation and rotation reload.** If the file got smaller than what was read, or its first 1 KB or the 1 KB just before the read position changed (a new file under the same name, even one that starts with the same banner), the worker reads it again from the start, keeps Follow and the level choice, and the status bar says so. If the file is gone, Follow stops and says why.
- **A file that changes while it loads is read again.** With a handle, a `NotReadableError` during the first read takes a fresh `getFile()` and starts over, up to five times. A read error now shows on the start screen instead of leaving the loading screen up.

## Consequences

- Following a busy log costs one `getFile()` a second plus the new bytes, however big the file is. Rebuilding the end of the view is proportional to the new lines, not the file.
- Lines are only added, never dropped, so a log followed for days keeps growing in memory (ADR 4's 2x file size still applies). A line cap can come later if it's needed.
- With word wrap on, each append asks the worker for a new wrap layout of the whole view, which is proportional to the rows shown.
- The picker remembers its last folder (`id: 'grepsy-open'`). Handles are not saved across reloads yet; storing them in IndexedDB would let Follow resume after a reload with one permission prompt.
- The e2e test can't drive Chrome's picker, so it hands the page a handle to a file in the origin private file system and appends to it with `createWritable`.
