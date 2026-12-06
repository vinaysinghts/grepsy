# Store listing copy

Text for the Chrome Web Store and Microsoft Edge Add-ons listings. Images are in `store/` (regenerate with `npm run store:screenshots`).

## Name

Grepsy: Log Viewer (read from the manifest `name`, set by `storeName` in package.json; the dashboard does not let you edit it)

## Short description (132 characters max, read from the manifest `description`)

Open huge log files in your browser. Filter, highlight and jump between errors instantly. Nothing is uploaded.

## Category

Developer Tools

## Detailed description

Grepsy opens log files with millions of lines and lets you find what matters in seconds, without leaving your browser and without uploading anything.

ONE-TIME SETUP: To open .log files from your computer in Grepsy, Chrome needs your OK once. After installing, go to chrome://extensions, click Details under Grepsy, and turn on "Allow access to file URLs". Until then, the Grepsy icon shows a "!". Dropping or picking a file works without this step.

Drop in a .log, .txt, .jsonl or .gz file, paste text, or open a URL. Then:

• Search as you type, with match-case and regular expressions
• Filter to matching lines, with ±2 or ±5 lines of context, and click to reveal hidden lines
• Show or hide Errors, Warnings, Info and Debug lines; stack traces stay with their error
• Press N to jump to the next error, Enter for the next match
• Save quick filters and mark any of them as highlights
• Bookmark lines and jump between them with F2
• Pretty-print JSON and XML found inside a log line
• Word wrap for long lines
• Live tail: turn on Follow to watch a growing log, like tail -f (off by default)
• Light, dark, or follow your system theme
• Viewing a plain text log in a tab? Click the Grepsy icon and open it right there
• Local .log files open straight in Grepsy (turn off any time in the popup)
• Copy or save just the lines you filtered
• Save searches and reuse them in one click

Built for speed: a 1 million line, 76 MB log is ready in under a second. Lines are parsed in a background worker and drawn with virtual scrolling, so the page stays responsive.

Private by design: your files never leave your computer. No analytics, no accounts, no remote code. Nothing is asked at install beyond storage for your quick filters and a one-tab look when you click the Grepsy icon.

Open source: https://github.com/vinaysinghts/grepsy

## Single purpose (for the review form)

View, search and filter log files locally in the browser.

## Permission justifications (for the review form)

- **storage:** saves the user's quick filters between sessions.
- **activeTab:** when the user clicks the Grepsy icon, lets the popup read the current tab's URL so it can offer to open a plain text log from that tab in the viewer.
- **scripting:** with activeTab only, runs a one-line check (`document.contentType`) in the current tab after the icon is clicked, so the offer appears only for plain text files and never on web pages. No other code is injected and nothing is read from the page.
- **Host permission file:///*:** sends local .log files the user opens in Chrome to the viewer (on by default, can be turned off in the popup) and lets the viewer read them. It only takes effect once the user turns on "Allow access to file URLs".
- **Optional host permissions http://*/*, https://*/*:** requested only when the user opens a log from a URL (for that one site), or for all sites when the user clicks "Allow websites" under the auto-open switch, so plain text .log links on websites open in the viewer. Pages are only taken over when Chrome reports them as plain text.
- **Remote code:** none.

## Data usage disclosures

Grepsy does not collect or transmit any user data. Privacy policy: https://vinaysinghts.github.io/grepsy/privacy
