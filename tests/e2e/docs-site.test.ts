import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import { chromium, type Browser } from 'playwright-core';

const execFileP = promisify(execFile);
const ROOT = path.resolve(import.meta.dirname, '..', '..');
const OUT = path.join(ROOT, '_site');
const PAGES = ['index.html', 'quickstart/index.html', 'how-it-works/index.html', 'configuration/index.html', 'verification/index.html', 'contributing/index.html'];
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

let server: http.Server;
let baseUrl = '';
let browser: Browser;

function findChrome(): string {
  if (process.env.CHROMIUM_PATH && existsSync(process.env.CHROMIUM_PATH)) return process.env.CHROMIUM_PATH;
  const bases = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'ms-playwright') : '',
    process.env.HOME ? path.join(process.env.HOME, '.cache', 'ms-playwright') : '',
  ].filter((base): base is string => Boolean(base));
  const candidates: string[] = [];
  for (const base of bases) {
    if (!existsSync(base)) continue;
    for (const entry of readdirSync(base)) {
      if (!entry.startsWith('chromium-')) continue;
      for (const rel of ['chrome-win/chrome.exe', 'chrome-win64/chrome.exe', 'chrome-linux/chrome', 'chrome-linux64/chrome', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium']) {
        const candidate = path.join(base, entry, ...rel.split('/'));
        if (existsSync(candidate)) candidates.push(candidate);
      }
    }
  }
  candidates.sort().reverse();
  for (const candidate of candidates) return candidate;
  throw new Error('no cached Chromium found; set CHROMIUM_PATH or run npx playwright install chromium');
}

function startServer(): Promise<http.Server> {
  return new Promise((resolve, reject) => {
    const srv = http.createServer((req, res) => {
      try {
        const pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
        let target = path.resolve(OUT, `.${pathname}`);
        if (target !== OUT && !target.startsWith(OUT + path.sep)) {
          res.writeHead(403).end('forbidden');
          return;
        }
        if (existsSync(target) && statSync(target).isDirectory()) target = path.join(target, 'index.html');
        if (!existsSync(target)) {
          res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
          return;
        }
        res.writeHead(200, { 'content-type': TYPES[path.extname(target)] ?? 'application/octet-stream' });
        res.end(readFileSync(target));
      } catch {
        res.writeHead(500).end('error');
      }
    });
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

before(async () => {
  await execFileP(process.execPath, ['scripts/build-site.mjs'], { cwd: ROOT });
  server = await startServer();
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no server address');
  baseUrl = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch({ executablePath: findChrome(), headless: true });
});

after(async () => {
  await browser?.close();
  await new Promise<void>((resolve) => server?.close(() => resolve()));
});

test('docs site build emits every page with valid relative links and assets', () => {
  for (const page of PAGES) {
    const file = path.join(OUT, page);
    assert.ok(existsSync(file), `missing ${page}`);
    const html = readFileSync(file, 'utf8');
    assert.equal(html.includes('data-nav='), false, `${page} still contains prototype data-nav`);
    const refs = [...html.matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1]);
    for (const ref of refs) {
      if (ref.startsWith('http://') || ref.startsWith('https://') || ref.startsWith('#') || ref.startsWith('mailto:')) continue;
      const withoutHash = ref.split('#')[0];
      if (!withoutHash) continue;
      const target = path.resolve(path.dirname(file), withoutHash);
      assert.ok(existsSync(target), `${page} points at missing ${ref}`);
    }
  }
  assert.ok(existsSync(path.join(OUT, '.nojekyll')));
  const search = readFileSync(path.join(OUT, 'assets/search-data.js'), 'utf8');
  assert.match(search, /window\.EVENFALL_DOCS_SEARCH = \[/);
  assert.match(search, /finding-lifecycle/);
});

test('docs site browser flow: navigation, search, TOC, copy and images', async () => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror ${err.message}`));
  page.on('console', (msg) => { if (msg.type() === 'error') errors.push(`console ${msg.text()}`); });

  await page.goto(`${baseUrl}/index.html`, { waitUntil: 'load' });
  assert.match((await page.title()), /Evenfall docs/);
  assert.match((await page.textContent('h1')) ?? '', /One watch over code and runtime/);
  const loadedImages = await page.evaluate(() => [...document.images].map((img) => ({ src: img.getAttribute('src'), width: img.naturalWidth })));
  assert.ok(loadedImages.every((img) => img.width > 0), `broken image ${JSON.stringify(loadedImages)}`);

  // Sidebar navigation goes to the Quickstart page and marks it current.
  await page.locator('.docs-nav a', { hasText: 'Quickstart' }).click();
  await page.waitForURL('**/quickstart/index.html');
  assert.equal((await page.textContent('h1'))?.trim(), 'Quickstart');
  assert.equal((await page.locator('.docs-nav a[aria-current="page"]').textContent())?.trim(), 'Quickstart');
  assert.equal(await page.locator('.docs-toc > a').count(), 11);

  // Copy button writes the first command block.
  await page.locator('.code-copy').first().click();
  await page.waitForFunction(() => document.querySelector('.code-copy')?.textContent === 'Copied');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(copied, /cp \.env\.example \.env/);

  // Search indexes section text and navigates to the matching section.
  await page.fill('#docs-search', 'Lean 4');
  await page.waitForSelector('.search-results:not([hidden]) .search-result');
  const titles = await page.locator('.search-result .sr-title').allTextContents();
  assert.ok(titles.some((t) => t.includes('Finding lifecycle')), `search titles: ${titles.join(', ')}`);
  await page.locator('.search-result', { hasText: 'Finding lifecycle' }).first().click();
  await page.waitForURL('**/verification/index.html#finding-lifecycle');
  assert.equal((await page.textContent('h1'))?.trim(), 'Verification');
  assert.equal((await page.locator('.docs-nav a[aria-current="page"]').textContent())?.trim(), 'Verification');
  await page.evaluate(() => document.getElementById('finding-lifecycle')?.scrollIntoView());
  await page.waitForFunction(() => document.querySelector('.docs-toc a.active')?.textContent === 'Finding lifecycle, proved in Lean 4');

  // Slash focuses the search box.
  await page.keyboard.press('/');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'docs-search');
  assert.deepEqual(errors, []);
  await context.close();
});

test('docs site mobile: drawer navigation, no horizontal overflow and search focus', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror ${err.message}`));
  page.on('console', (msg) => { if (msg.type() === 'error') errors.push(`console ${msg.text()}`); });

  const overflow = async () => page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
  await page.goto(`${baseUrl}/index.html`, { waitUntil: 'load' });
  let size = await overflow();
  assert.ok(size.sw <= size.cw + 1, `home overflows at 390px: ${size.sw} > ${size.cw}`);
  assert.equal(await page.locator('.docs-sidebar').evaluate((el) => getComputedStyle(el).display), 'none');

  await page.click('#menu-toggle');
  assert.equal(await page.locator('#menu-toggle').getAttribute('aria-expanded'), 'true');
  assert.equal(await page.locator('.docs-sidebar').evaluate((el) => getComputedStyle(el).display), 'flex');
  await page.locator('.docs-nav a', { hasText: 'Configuration' }).click();
  await page.waitForURL('**/configuration/index.html');
  size = await overflow();
  assert.ok(size.sw <= size.cw + 1, `configuration overflows at 390px: ${size.sw} > ${size.cw}`);
  assert.equal(await page.locator('.docs-nav a[aria-current="page"]').textContent(), 'Configuration');

  await page.goto(`${baseUrl}/quickstart/index.html`, { waitUntil: 'load' });
  size = await overflow();
  assert.ok(size.sw <= size.cw + 1, `quickstart overflows at 390px: ${size.sw} > ${size.cw}`);
  await page.keyboard.press('/');
  assert.equal(await page.locator('.docs-sidebar').evaluate((el) => getComputedStyle(el).display), 'flex');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'docs-search');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#menu-toggle').getAttribute('aria-expanded'), 'false');
  assert.deepEqual(errors, []);
  await context.close();
});
