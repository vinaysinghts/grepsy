// Records the short demo GIF used in the README and on the landing page.
// Run after `npm run build` (needs ffmpeg on PATH):
//   npm run demo:gif
// Output: store/demo.gif (committed).
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { demoLog } from './demo-log.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = join(root, 'dist');
const work = mkdtempSync(join(tmpdir(), 'grepsy-demo-'));
const logPath = join(work, 'orders-service.log');
writeFileSync(logPath, demoLog());

const size = { width: 1280, height: 720 };
const ctx = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  headless: true,
  viewport: size,
  recordVideo: { dir: work, size },
  args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
});
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
const extId = new URL(sw.url()).host;
const page = ctx.pages()[0] ?? (await ctx.newPage());
await page.emulateMedia({ colorScheme: 'dark' });
await page.goto(`chrome-extension://${extId}/viewer.html`);
await page.setInputFiles('#file', logPath);
await page.waitForSelector('#viewer:not([hidden]) .row .gutter');
const pause = (ms) => page.waitForTimeout(ms);
await pause(1200);

// 1. Search as you type, filtered to matches, then add context lines.
await page.click('#q');
await page.keyboard.type('timeout', { delay: 120 });
await pause(1200);
await page.click('[data-ctx="2"]');
await pause(1600);

// 2. Clear the search and jump between errors with N.
await page.fill('#q', '');
await page.click('[data-ctx="0"]');
await page.locator('#log').focus();
await pause(600);
for (let i = 0; i < 3; i++) {
  await page.keyboard.press('n');
  await pause(800);
}

// 3. Pretty print a JSON payload inside a log line.
await page.locator('.row .pv').first().click();
await page.waitForSelector('#json-dialog[open]');
await pause(2000);
await page.keyboard.press('Escape');
await pause(800);

const video = page.video();
await ctx.close();
const webm = await video.path();

// Two-pass palette keeps the GIF small and the text crisp.
const palette = join(work, 'palette.png');
const filters = 'fps=8,scale=800:-1:flags=lanczos';
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', webm, '-vf', `${filters},palettegen=max_colors=64:stats_mode=diff`, palette]);
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', webm, '-i', palette, '-lavfi',
  `${filters}[x];[x][1:v]paletteuse=dither=none:diff_mode=rectangle`, join(root, 'store/demo.gif')]);
rmSync(work, { recursive: true, force: true });
console.log('demo GIF written to store/demo.gif', readdirSync(join(root, 'store')).includes('demo.gif') ? '' : '(missing!)');
