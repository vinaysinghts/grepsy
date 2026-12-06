# 9. Live tail by polling a file handle or a link

Date: 2026-12-01 · Status: accepted · Updated 2026-12-04 (phases 2 and 3: links and file:// tabs)

## Context

People open a log while the app is still writing it and want to watch new lines arrive, like `tail -f` or `less +F`. A browser can't watch a file: there is no change event for local files, and a `File` from `<input type="file">` or a drop is a snapshot that Chrome refuses to read (`NotReadableError`) once the file on disk changes.

Options looked at:

| Source | Can it be followed? |
| --- | --- |
| File chosen with Chrome's picker or dropped | Yes. `showOpenFilePicker()` and `DataTransferItem.getAsFileSystemHandle()` return a `FileSystemFileHandle`; each `getFile()` is a fresh snapshot, so new bytes can be read with `file.slice(offset)`. |
| http(s) link | Yes, by asking for `Range: bytes=N-`, if the server supports ranges; otherwise by downloading it whole. |
| `file://` tab (auto-open) | Yes. There is no handle, but Chrome's file loader honours `Range: bytes=N-` (it answers 200 with just those bytes). |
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
- **Links follow by downloading again (added for 0.1.4).** A log opened from an http(s) link or a `file://` tab has no handle, so the worker keeps the URL and fetches it again (`src/core/urlTail.ts`). Each look asks for `Range: bytes=F-`, where F is the start of the last kilobyte of complete lines already read. That kilobyte comes back first, so one request both checks that the file is still the one being followed (a mismatch reloads it) and returns the new bytes. When the file grew, a second request for its first kilobyte (`Range: bytes=0-1023`) checks the head too, as the handle path does, so a replacement that happens to share that last kilobyte is reloaded rather than appended.
  - A web server with ranges answers 206 with only those bytes; 416 means the file got shorter, so it is reloaded.
  - Chrome's `file://` loader also honours the range, but answers 200 with no Content-Range, and fails the request outright when F is at or past the end. So for `file://` a 200 that starts with the expected kilobyte is taken as the range, and a failed range is followed by one plain read to tell a file that shrank (reload) from one that is gone (stop).
  - A server that ignores ranges sends the whole file; the worker stops asking for ranges and compares the head, the edge and the size itself. Its ETag, when it has one, is sent back as `If-None-Match`, so an unchanged file costs a 304. `Last-Modified` is not used, because its one-second resolution would hide a second write within the same second.
- **How often.** Picked and dropped files and `file://` tabs are looked at every second, web links every 3 seconds. A look that downloads the whole file waits 1 second per 2 MB (up to 30 seconds), and every look waits at least 4 times as long as the last one took (`pollDelay`). The status bar shows the pace when it is slower than once a second ("following, every 3 s"). Polling still pauses while the tab is hidden.
- **Failures.** A dropped connection, a 5xx or a 429 is tried again; three in a row stop Follow with the reason. A 404, a 401/403 or a web page (a sign-in redirect) stops it at once.
- **What still can't follow.** Pasted text and `.gz` files. Follow stays greyed out, and its hint says which of the two it is (or, for a file from the plain file input fallback, to choose or drop it from the home screen).

## Consequences

- Following a busy log costs one `getFile()` a second plus the new bytes, however big the file is. A link costs one request per look, about 1 KB plus the new bytes when ranges work, and the whole file when they don't. Rebuilding the end of the view is proportional to the new lines, not the file.
- Lines are only added, never dropped, so a log followed for days keeps growing in memory (ADR 4's 2x file size still applies). A line cap can come later if it's needed.
- With word wrap on, each append asks the worker for a new wrap layout of the whole view, which is proportional to the rows shown.
- The picker remembers its last folder (`id: 'grepsy-open'`). Handles are not saved across reloads yet; storing them in IndexedDB would let Follow resume after a reload with one permission prompt.
- The e2e test can't drive Chrome's picker, so it hands the page a handle to a file in the origin private file system and appends to it with `createWritable`.
