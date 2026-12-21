#!/usr/bin/env node
// Browser driver for the verify-evenfall skill.
// Usage: node .cursor/skills/verify-evenfall/scripts/drive.mjs
// Requires a running instance from launch.sh (default http://127.0.0.1:3847).

import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { cp, mkdtemp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';

const execFileP = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..', '..');
const EVIDENCE = path.join(ROOT, 'docs', 'verification', 'evidence');
const SCRATCH = path.join(ROOT, '.tmp', 'verify-evenfall-scratch');
const FIXTURE = path.join(ROOT, 'tests', 'fixtures', 'seed-repo');
const BASE = (process.env.EVENFALL_VERIFY_BASE_URL ?? process.env.EV_BASE_URL ?? 'http://127.0.0.1:3847').replace(/\/+$/, '');
const EMAIL = process.env.EVENFALL_VERIFY_EMAIL ?? 'verify@evenfall.local';
const PASSWORD = process.env.EVENFALL_VERIFY_PASSWORD ?? 'verify-password-123';

const transcript = [];
function log(line) {
  const stamped = `[drive] ${line}`;
  transcript.push(stamped);
  console.log(stamped);
}
function flushTranscript() {
  try {
    mkdirSync(EVIDENCE, { recursive: true });
    writeFileSync(path.join(EVIDENCE, 'drive.log'), transcript.join('\n') + '\n');
  } catch {}
}

function findChromium() {
  const bases = [
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'ms-playwright') : '',
    process.env.HOME ? path.join(process.env.HOME, '.cache', 'ms-playwright') : '',
  ].filter(Boolean);
  const candidates = [];
  for (const base of bases) {
    if (!existsSync(base)) continue;
    for (const entry of readdirSync(base)) {
      if (!entry.startsWith('chromium-')) continue;
      candidates.push(path.join(base, entry, 'chrome-win', 'chrome.exe'));
      candidates.push(path.join(base, entry, 'chrome-win64', 'chrome.exe'));
      candidates.push(path.join(base, entry, 'chrome-linux', 'chrome'));
    }
  }
  candidates.sort().reverse();
  for (const c of candidates) if (existsSync(c)) return c;
  throw new Error('no cached Chromium found under ms-playwright; run: npx playwright install chromium');
}

async function makeSeedRepo() {
  await rm(SCRATCH, { recursive: true, force: true });
  await mkdir(SCRATCH, { recursive: true });
  const dir = await mkdtemp(path.join(SCRATCH, 'seed-'));
  await cp(FIXTURE, dir, { recursive: true });
  const privateKey = ['-----BEGIN ' + 'RSA PRIVATE KEY-----', 'EVENFALLTESTFIXTUREKEYNOTAREALSECRETEVENFALLTESTFIXTUREKEYNOTAREALSECRET', '-----END ' + 'RSA PRIVATE KEY-----'].join('\n') + '\n';
  writeFileSync(path.join(dir, 'src', 'deploy_key.pem'), privateKey);
  const awsKey = `export const awsAccessKey = '${'AKIA' + 'Q3' + '7X2L9M4N6P8R1S5T'}';\n\nexport const serviceName = 'checkout-api';\n`;
  writeFileSync(path.join(dir, 'src', 'config.ts'), awsKey);
  const git = (args) => execFileP('git', args, { cwd: dir });
  await git(['init', '-q']);
  await git(['add', '-A']);
  await git(['-c', 'user.email=verify@evenfall.local', '-c', 'user.name=verify', 'commit', '-qm', 'seed']);
  const { stdout } = await git(['rev-parse', 'HEAD']);
  return { dir, commit: stdout.trim() };
}

function crashEvent(n, release) {
  return {
    event_id: `9e000000000040008000000000000${String(n).padStart(3, '0')}`,
    timestamp: Math.floor(Date.now() / 1000),
    release,
    environment: 'production',
    level: 'error',
    exception: {
      values: [
        {
          type: 'TypeError',
          value: `Cannot read properties of undefined (reading "total") for cart ${900 + n}`,
          stacktrace: {
            frames: [
              { filename: 'node_modules/express/lib/router.js', function: 'route', lineno: 8, in_app: false },
              { filename: '/srv/store-api/src/checkout.ts', function: 'checkout', lineno: 4, in_app: true },
            ],
          },
        },
      ],
    },
  };
}

async function sendEnvelopes(dsn, events) {
  const m = dsn.match(/^http:\/\/([0-9a-f]+)@(.+)\/(\d+)$/);
  if (!m) throw new Error(`unexpected DSN shape: ${dsn}`);
  const [, key, host, projectId] = m;
  const body = [
    JSON.stringify({ sent_at: new Date().toISOString() }),
    ...events.flatMap((event) => [JSON.stringify({ type: 'event', length: JSON.stringify(event).length }), JSON.stringify(event)]),
  ].join('\n');
  const res = await fetch(`http://${host}/api/${projectId}/envelope/`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-sentry-envelope',
      'content-encoding': 'gzip',
      'x-sentry-auth': `Sentry sentry_version=7, sentry_client=verify-evenfall/0.1, sentry_key=${key}`,
    },
    body: gzipSync(Buffer.from(body)),
  });
  if (!res.ok) throw new Error(`ingest failed: ${res.status} ${await res.text()}`);
}

let page;
let chromium;

async function step(name, fn) {
  log(`START ${name}`);
  const started = Date.now();
  try {
    const out = await fn();
    log(`OK ${name} (${Date.now() - started}ms)`);
    return out;
  } catch (err) {
    log(`FAIL ${name}: ${err.message}`);
    try {
      if (page) await page.screenshot({ path: path.join(EVIDENCE, `drive-fail-${name}.png`), fullPage: true }).catch(() => {});
    } catch {}
    flushTranscript();
    throw err;
  }
}

let browser;
try {
  await mkdir(EVIDENCE, { recursive: true });
  ({ chromium } = await import('playwright-core'));
  const seed = await makeSeedRepo();
  const repoUrl = `local://${seed.dir.replace(/\\/g, '/')}`;

  browser = await chromium.launch({ executablePath: findChromium(), headless: true, args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await step('reach-setup-screen', async () => {
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="setup-form"], [data-testid="login-form"]', { timeout: 15_000 });
  });

  await step('sign-in-or-create-admin', async () => {
    const isSetup = (await page.locator('[data-testid="setup-form"]').count()) > 0;
    await page.fill('#email', EMAIL);
    await page.fill('#password', PASSWORD);
    await page.click('[data-testid="auth-submit"]');
    await page.waitForSelector('[data-testid="projects-page"]', { timeout: 15_000 });
    log(isSetup ? 'created admin account' : 'signed in with existing account');
  });

  let dsn = '';
  let projectId = '';
  await step('create-project', async () => {
    await page.click('[data-testid="toggle-new-project"]');
    await page.fill('#project-name', 'verify-store');
    await page.fill('#project-repo-url', repoUrl);
    await page.fill('#project-branch', 'main');
    await page.click('[data-testid="create-project"]');
    await page.waitForSelector('[data-testid="project-page"]', { timeout: 15_000 });
    await page.waitForSelector('[data-testid="open-findings"]', { timeout: 15_000 });
    await page.screenshot({ path: path.join(EVIDENCE, 'drive-overview.png'), fullPage: true });
    dsn = ((await page.textContent('[data-testid="dsn"]')) ?? '').trim();
    projectId = page.url().match(/#\/projects\/([0-9a-f-]+)/)?.[1] ?? '';
    if (!/^http:\/\/[0-9a-f]+@.+\/\d+$/.test(dsn)) throw new Error(`bad DSN on project page: ${dsn}`);
    if (!projectId) throw new Error(`could not read project id from url ${page.url()}`);
    log(`project ${projectId} dsn=${dsn}`);
  });

  await step('team-invite-viewer', async () => {
    const teamUrl = `${BASE}/#/team`;
    await page.goto(teamUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="team-page"]', { timeout: 15_000 });
    if (!(await page.locator('[data-testid="member-role"]').first().isDisabled())) {
      throw new Error('last owner role select is not protected');
    }
    await page.screenshot({ path: path.join(EVIDENCE, 'drive-team.png'), fullPage: true });
    const viewerEmail = `verify-viewer-${Date.now()}@evenfall.local`;
    await page.fill('#invite-email', viewerEmail);
    await page.selectOption('#invite-role', 'viewer');
    await page.click('[data-testid="invite-create"]');
    await page.waitForSelector('[data-testid="invite-link"]', { timeout: 15_000 });
    const inviteUrl = ((await page.textContent('[data-testid="invite-link"]')) ?? '').trim();
    if (!/#\/invite\/evi_/.test(inviteUrl)) throw new Error(`bad invite link: ${inviteUrl}`);
    const viewerContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const viewerPage = await viewerContext.newPage();
    viewerPage.on('pageerror', (err) => pageErrors.push(`viewer: ${err.message}`));
    try {
      await viewerPage.goto(inviteUrl, { waitUntil: 'domcontentloaded' });
      await viewerPage.waitForSelector('[data-testid="invite-accept-form"]', { timeout: 15_000 });
      await viewerPage.fill('#invite-name', 'Verify Viewer');
      await viewerPage.fill('#invite-password', PASSWORD);
      await viewerPage.click('[data-testid="invite-accept"]');
      await viewerPage.waitForSelector('[data-testid="projects-page"]', { timeout: 15_000 });
      if (((await viewerPage.textContent('[data-testid="role-badge"]')) ?? '').trim().toLowerCase() !== 'viewer') {
        throw new Error('viewer role badge missing after accepting invite');
      }
      await viewerPage.goto(`${BASE}/#/projects/${projectId}`, { waitUntil: 'domcontentloaded' });
      await viewerPage.waitForSelector('[data-testid="project-page"]', { timeout: 15_000 });
      if ((await viewerPage.locator('[data-testid="scan-now"]').count()) !== 0) throw new Error('viewer can see Scan now');
      log('owner invited a viewer; viewer is read-only and the last owner is protected');
    } finally {
      await viewerContext.close();
    }
    await page.goto(`${BASE}/#/projects/${projectId}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="project-page"]', { timeout: 15_000 });
  });

  await step('scan-real-repository', async () => {
    await page.click('[data-testid="scan-now"]');
    await page.waitForSelector('[data-testid="scans-page"]', { timeout: 15_000 });
    await page.waitForSelector('[data-testid="scan-row"][data-status="done"]', { timeout: 180_000 });
    const row = await page.locator('[data-testid="scan-row"][data-status="done"]').first().innerText();
    log(`scan row: ${row.replace(/\s+/g, ' ')}`);
    await page.screenshot({ path: path.join(EVIDENCE, 'drive-scan-done.png'), fullPage: true });
  });

  await step('triage-finding', async () => {
    await page.click('[data-testid="nav-findings"]');
    await page.waitForSelector('[data-testid="finding-row"]', { timeout: 15_000 });
    const rows = await page.locator('[data-testid="finding-row"]').count();
    if (rows < 6) throw new Error(`expected at least 6 findings, saw ${rows}`);
    await page.selectOption('[data-testid="filter-severity"]', 'critical');
    await page.waitForFunction(() => {
      const chips = [...document.querySelectorAll('[data-testid="finding-row"] .chip')].map((c) => c.textContent?.trim());
      return chips.length > 0 && chips.every((t) => t === 'critical');
    });
    await page.selectOption('[data-testid="filter-severity"]', '');
    await page.waitForFunction((count) => document.querySelectorAll('[data-testid="finding-row"]').length === count, rows);
    await page.screenshot({ path: path.join(EVIDENCE, 'drive-findings.png'), fullPage: true });
    log(`findings list: ${rows} rows`);

    await page.click('[data-testid="finding-row"][data-rule="evenfall.js-sql-concat"]');
    await page.waitForSelector('[data-testid="finding-page"]', { timeout: 15_000 });
    const title = (await page.textContent('h1')) ?? '';
    if (!/SQL built by string concatenation/.test(title)) throw new Error(`unexpected finding title: ${title}`);
    await page.fill('#ignore-reason', 'verify-evenfall driver run');
    await page.click('[data-testid="ignore-finding"]');
    await page.waitForFunction(() => document.querySelector('[data-testid="finding-status"]')?.textContent === 'ignored');
    await page.screenshot({ path: path.join(EVIDENCE, 'drive-finding-ignored.png'), fullPage: true });
    await page.click('[data-testid="unignore-finding"]');
    await page.waitForFunction(() => document.querySelector('[data-testid="finding-status"]')?.textContent === 'open');
    log('finding ignored and reopened');
  });

  await step('error-correlation', async () => {
    const release = `store-api@1.4.0+${seed.commit.slice(0, 7)}`;
    await sendEnvelopes(dsn, [1, 2, 3].map((n) => crashEvent(n, release)));
    log(`sent 3 events with release ${release}`);
    const errorsUrl = `${BASE}/#/projects/${projectId}/errors`;
    const deadline = Date.now() + 60_000;
    let visible = false;
    while (Date.now() < deadline) {
      // A hash-only goto does not reload the SPA, so reload explicitly to read fresh data from the API.
      await page.goto(errorsUrl, { waitUntil: 'domcontentloaded' });
      await page.reload({ waitUntil: 'domcontentloaded' });
      try {
        await page.waitForSelector('[data-testid="issue-row"]', { timeout: 2_500 });
        visible = true;
        break;
      } catch {
        await page.waitForTimeout(400);
      }
    }
    if (!visible) throw new Error('issue row did not appear on the Errors page within 60s');
    await page.click('[data-testid="issue-row"]');
    await page.waitForSelector('[data-testid="issue-page"]', { timeout: 15_000 });
    await page.waitForSelector('[data-testid="release-correlation"]', { timeout: 15_000 });
    const correlation = (await page.textContent('[data-testid="release-correlation"]')) ?? '';
    if (!correlation.includes(seed.commit.slice(0, 7))) throw new Error(`release correlation missing commit ${seed.commit.slice(0, 7)}: ${correlation}`);
    const related = (await page.textContent('[data-testid="related-findings"]')) ?? '';
    if (!/SQL built by string concatenation/.test(related)) throw new Error(`related findings missing the SQL finding: ${related}`);
    await page.screenshot({ path: path.join(EVIDENCE, 'drive-issue-correlated.png'), fullPage: true });
    const aria = await page.locator('body').ariaSnapshot();
    writeFileSync(path.join(EVIDENCE, 'drive-issue-aria.txt'), aria);
    log('issue page shows release correlation and related finding');
  });

  await step('no-page-errors', async () => {
    if (pageErrors.length > 0) throw new Error(`page errors: ${pageErrors.join(' | ')}`);
  });

  log(`DRIVE OK base=${BASE}`);
  log('evidence: drive-findings.png, drive-finding-ignored.png, drive-issue-correlated.png, drive-issue-aria.txt, drive.log');
  flushTranscript();
  await browser.close();
  process.exit(0);
} catch (err) {
  flushTranscript();
  if (browser) await browser.close().catch(() => {});
  console.error(`[drive] ERROR ${err.message}`);
  process.exit(1);
}
