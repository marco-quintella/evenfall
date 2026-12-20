import { chromium } from 'playwright-core';
import { existsSync, readdirSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const DIR = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const SHOTS = path.join(DIR, 'shots');
mkdirSync(SHOTS, { recursive: true });

function findChromium() {
  const bases = [
    process.env.CHROMIUM_PATH ? path.dirname(path.dirname(process.env.CHROMIUM_PATH)) : null,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'ms-playwright') : null,
    process.env.HOME ? path.join(process.env.HOME, '.cache', 'ms-playwright') : null,
  ].filter(Boolean);
  for (const base of bases) {
    if (!existsSync(base)) continue;
    for (const entry of readdirSync(base)) {
      if (!entry.startsWith('chromium-')) continue;
      for (const rel of ['chrome-win/chrome.exe', 'chrome-win64/chrome.exe', 'chrome-linux/chrome', 'chrome-linux64/chrome']) {
        const p = path.join(base, entry, ...rel.split('/'));
        if (existsSync(p)) return p;
      }
    }
  }
  throw new Error('chromium not found');
}

const screens = [
  { file: '01-team-access.html', variants: ['team', 'settings'] },
  { file: '02-gate-policy.html', variants: ['tab', 'settings'] },
  { file: '03-gate-run.html', variants: ['default'] },
  { file: '04-pr-feedback.html', variants: ['check', 'comment'] },
];

const browser = await chromium.launch({ executablePath: findChromium(), headless: true, args: ['--no-sandbox'] });
const errors = [];
for (const screen of screens) {
  for (const variant of screen.variants) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(`${screen.file}/${variant}: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`${screen.file}/${variant} console: ${m.text()}`); });
    await page.addInitScript(([key, val]) => {
      try {
        if (val !== 'default') sessionStorage.setItem(key, val);
        else sessionStorage.removeItem(key);
      } catch {}
    }, [`ev03-variant-${screen.file === '01-team-access.html' ? 'Team access' : screen.file === '02-gate-policy.html' ? 'Gate policy' : screen.file === '04-pr-feedback.html' ? 'PR feedback' : 'Gate run'}`, variant]);
    await page.goto(pathToFileURL(path.join(DIR, screen.file)).href, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(500);
    if (screen.file === '01-team-access.html' && variant === 'team') {
      await page.click('#create-invite');
      await page.waitForTimeout(200);
    }
    const overflow = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
    if (overflow.sw > overflow.iw + 1) errors.push(`${screen.file}/${variant} overflow ${overflow.sw} > ${overflow.iw}`);
    const base = screen.file.replace('.html', '');
    await page.screenshot({ path: path.join(SHOTS, `${base}-${variant}.png`), fullPage: true });
    console.log('shot', base, variant);
    await ctx.close();
  }
}
await browser.close();
console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'no page errors');
