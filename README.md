# Grepsy: a fast, private log viewer for Chromium browsers

Open huge log files in your browser, then filter, highlight and jump between errors. Files never leave your computer, and the extension asks for no access to your sites or tabs unless you turn on a feature that needs it.

[![Available in the Chrome Web Store](https://img.shields.io/chrome-web-store/v/fgabdkabgfoihaegiiijponhdddglgbo?label=Chrome%20Web%20Store&logo=googlechrome&logoColor=white)](https://chromewebstore.google.com/detail/grepsy/fgabdkabgfoihaegiiijponhdddglgbo?utm_source=github)
[![Users](https://img.shields.io/chrome-web-store/users/fgabdkabgfoihaegiiijponhdddglgbo?label=users)](https://chromewebstore.google.com/detail/grepsy/fgabdkabgfoihaegiiijponhdddglgbo?utm_source=github)
[![Rating](https://img.shields.io/chrome-web-store/rating/fgabdkabgfoihaegiiijponhdddglgbo)](https://chromewebstore.google.com/detail/grepsy/fgabdkabgfoihaegiiijponhdddglgbo/reviews?utm_source=github)

**[Add Grepsy to Chrome](https://chromewebstore.google.com/detail/grepsy/fgabdkabgfoihaegiiijponhdddglgbo?utm_source=github)**. Free and open source. Works in Chrome, Edge, Brave, Vivaldi and Opera.

![Grepsy filtering a log to "timeout" with context lines, jumping between errors, and pretty-printing JSON from a log line](store/demo.gif)

- Opens a 1 million line, 76 MB log in under a second
- Search as you type, filter to matching lines with context, hide or show log levels
- Press `N` to jump to the next error; stack traces stay with their error
- Live tail: follow a file as it grows, like `tail -f`
- Pretty-print JSON, XML and Python dicts found inside log lines
- Quick filters, highlight rules, bookmarks, word wrap, light and dark themes
- Opens `.log`, `.txt`, `.jsonl` and `.gz` files, pasted text, or a URL

## Using it

- **Open:** click the toolbar icon (or press `Ctrl+Shift+L`) for a small popup. If the tab shows a plain text log, **Open this file in Grepsy** turns that tab into the viewer. You can also open a file, paste text, reopen a recent log, or turn on "Always open .log files in Grepsy". The viewer also takes dropped files and log URLs. Gzipped logs (`.gz`) are decompressed automatically.
- **Open .log files automatically:** on by default. Chrome needs you to turn on "Allow access to file URLs" for Grepsy once (the popup links there); then `.log` files you open in the browser go straight to Grepsy. Turn it off in the popup.
- **Search:** type in the search box. `Aa` matches case and `.*` switches to a regular expression.
- **Filter:** turn on **Filter** to hide lines that don't match. Pick **context ±2/±5** to keep lines around each match, and click a "lines hidden" row to reveal it.
- **Levels:** click Errors, Warnings, Info or Debug to hide or show them. Stack trace lines follow the level of the line they belong to.
- **Bookmarks:** click a line number. Use `F2` / `Shift+F2` to jump between bookmarks.
- **Pretty print:** JSON and XML inside a line get a faint dotted underline; click one to see it laid out.
- **Quick filters:** save a search with ☆ or add one in **Quick filters**. Click it to filter; click its dot to also highlight it in every log. Saved across sessions.
- **Word wrap:** **Wrap** in the status bar or Alt+Z.
- **Live tail:** turn on **Follow** in the status bar (Shift+F) to watch new lines arrive, like `tail -f`. Off by default. Works for files you choose or drop, `.log` files opened in a tab, and web links (checked every few seconds). Scroll up to read and new lines wait behind a "↓ N new lines" button. See [ADR 9](docs/adr/0009-live-tail.md). Pasted text and .gz files can't be followed; Follow is greyed out there and hovering it explains why.
- **Jumps** (next match, error or bookmark) flash the line they land on.
- **Theme:** the half-circle button switches between auto (follows your system), light and dark.
- **Help and feedback:** the **?** menu has keyboard shortcuts, known issues, and links to report a bug or suggest a feature. See [docs/issue-workflow.md](docs/issue-workflow.md).
- **Jump:** `Enter` / `Shift+Enter` for the next or previous match, `N` / `Shift+N` for the next or previous error, `/` or `Ctrl+F` to search.

## Develop

```sh
npm install
npm run dev      # rebuild into dist/ on every change
npm run check    # lint, typecheck, tests and production build
npm run e2e      # load dist/ in Chromium and click through the viewer
```

To run your build, open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose the `dist/` folder. The same steps work in Edge, Brave, Vivaldi and Opera.

## Layout

| Path | What lives there |
| --- | --- |
| `src/core/` | Pure TypeScript: streaming line reader, level detection, line store, search, view model, virtual scrolling maths. No DOM or `chrome.*`, so it is unit tested. |
| `src/worker/` | The parsing worker and its message protocol. Holds the file's lines off the main thread. |
| `src/viewer/` | The viewer page UI. |
| `src/popup/` | Toolbar popup (`Ctrl+Shift+L`): quick ways to open a log, plus recently opened links. |
| `src/background/` | Service worker: sends auto-opened local `.log` tabs to the viewer. |
| `manifest.config.ts` | Generates `manifest.json` from `package.json` (name, version, description). |
| `test/` | Vitest unit tests, plus `test/e2e/` for the browser test. |
| `docs/adr/` | Architecture decision records. |

## Release

1. Bump `version` in `package.json` and merge to `main`.
2. Start the release in either of two ways:
   - On GitHub: **Actions → Release → Run workflow** on `main`. The workflow creates the `v<version>` tag itself.
   - From a clone: `git tag v0.1.0 && git push origin v0.1.0`.
3. The [release workflow](.github/workflows/release.yml) checks that the tag matches the version (and, when run by hand, that the tag doesn't exist yet), runs every test, builds `grepsy-<version>.zip` and attaches it to a GitHub release with generated notes.
4. If the `CWS_*` secrets are set, it also uploads the zip to the Chrome Web Store as a draft. Submitting for review stays a manual step in the developer dashboard. Edge Add-ons takes the same zip, uploaded by hand.

`npm run package` builds the zip locally. `npm run store:screenshots` regenerates the icons, promo tile and store screenshots, and `npm run demo:gif` re-records `store/demo.gif` (needs ffmpeg). Listing copy is in [docs/store-listing.md](docs/store-listing.md) and the privacy policy in [docs/privacy.md](docs/privacy.md).

## Renaming

The product name is `displayName` in `package.json`. The manifest and UI read it from there.

## How this was built

Grepsy was built with AI assistance. Most of the code, tests and docs were written by [Claude](https://claude.ai) (Anthropic) working from my direction. I set the product scope and UX, made the architecture calls (recorded in [`docs/adr/`](docs/adr/)), reviewed every pull request before merging, and tested each release by hand.

## License

MIT
