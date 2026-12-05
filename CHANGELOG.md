# Changelog

User-facing changes in each Chrome Web Store release. The GitHub Release for each tag also lists every merged pull request.

## 0.1.4

- **Follow local log files opened in a tab.** A `.log` file you open in Chrome (a `file://` tab that Grepsy takes over) can now be followed too. Grepsy re-reads only the end of the file while Follow is on.
- **Follow links.** For a log opened from a web link, turn on **Follow** to download new lines every few seconds. Off by default. Grepsy asks the server for just the new bytes; if the server can't do that, it downloads the whole file and checks less often as the file gets bigger. A few failed checks in a row stop Follow and say why.
- Selected text stays selected while Follow adds lines: the view stops scrolling to the end until you clear the selection or scroll back down, and new lines wait behind the "↓ N new lines" button. A selection also survives scrolling away and back.
- Follow still pauses while the tab is in the background, and the status bar says how often it checks when that is less than every second.
- The greyed-out Follow hint now names the reason: pasted text and .gz files can't be followed.
- No new permissions.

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
