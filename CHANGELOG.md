# Changelog

User-facing changes in each Chrome Web Store release. The GitHub Release for each tag also lists every merged pull request.

## 0.1.3

- **Live tail.** Open a log with the file box or by dropping it, then turn on **Follow** in the status bar (Shift+F) to watch new lines arrive, like `tail -f`. Off by default. Filters, highlights and level toggles apply to new lines as they come in. Scroll up to read and new lines wait behind a "↓ N new lines" button. If the file is truncated or replaced (log rotation), Grepsy reloads it.
- When a file can't be followed (opened from a link, a file tab, pasted text or .gz), **Follow** stays greyed out and hovering or clicking it explains how to open the file so it can be followed.
- **Rate Grepsy** link in the ? menu and the toolbar popup. Grepsy never asks on its own.
- No new permissions.

## 0.1.2

- Pretty-print JSON, XML and Python-style dicts found inside a log line.
- Quick filters you can save and mark as highlights.
- Word wrap for long lines.
- Toolbar popup: "Open this file in Grepsy" for plain text tabs, and an "Always open .log files" switch.

## 0.1.1

- Fixes for opening local files and URLs, and links updated for the rename to Grepsy.

## 0.1.0

- First release on the Chrome Web Store.
