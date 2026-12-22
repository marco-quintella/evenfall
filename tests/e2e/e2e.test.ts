import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHmac, generateKeyPairSync } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { serve } from '@hono/node-server';
import { chromium, type Browser, type Page } from 'playwright-core';
import { createPool, migrate, resetDb } from '../../packages/db/src/index.ts';
import { createApp } from '../../apps/api/src/app.ts';
import { createWorker } from '../../apps/worker/src/worker.ts';

// Tests use loopback webhook targets; the production default blocks private addresses.
process.env.EVENFALL_WEBHOOK_ALLOW_PRIVATE = '1';
process.env.EVENFALL_LOCAL_REPOS_ROOT = os.tmpdir();

const execFileP = promisify(execFile);
const ROOT = path.resolve(import.meta.dirname, '..', '..');
const FIXTURE = path.join(ROOT, 'tests', 'fixtures', 'seed-repo');
const ARTIFACTS = path.join(ROOT, 'tests', 'e2e', 'artifacts');
const DB_URL = process.env.DATABASE_URL ?? 'postgres://evenfall:evenfall@127.0.0.1:55432/evenfall';

const pool = createPool(DB_URL);
const worker = createWorker({ pool, log: (line) => console.error('[e2e-worker]', line) });
let server: ReturnType<typeof serve>;
let baseUrl = '';
let controller: AbortController;
let loop: Promise<void>;
let repoDir = '';
let repoCommit = '';
let tempRoot = '';
let browser: Browser | null = null;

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

async function waitFor<T>(fn: () => Promise<T>, ok: (value: T) => boolean, label: string, timeoutMs = 120_000, intervalMs = 300): Promise<T> {
  const start = Date.now();
  let last: T;
  while (Date.now() - start < timeoutMs) {
    last = await fn();
    if (ok(last)) return last;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`timeout waiting for ${label}`);
}

class ApiClient {
  cookie = '';
  base: string;
  constructor(base: string) {
    this.base = base;
  }
  async req(pathname: string, opts: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    let body: string | undefined;
    if (opts.body !== undefined) {
      headers['content-type'] = headers['content-type'] ?? 'application/json';
      body = JSON.stringify(opts.body);
    }
    if (this.cookie) headers.cookie = this.cookie;
    const res = await fetch(this.base + pathname, { method: opts.method ?? (body ? 'POST' : 'GET'), headers, body });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      const m = setCookie.match(/ev_session=([^;]*)/);
      if (m) this.cookie = m[1] ? `ev_session=${m[1]}` : '';
    }
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, json, text };
  }
}

async function createTempRepo(): Promise<{ dir: string; commit: string }> {
  const dir = await mkdtemp(path.join(tempRoot, 'seed-repo-'));
  await cp(FIXTURE, dir, { recursive: true });
  const privateKey = ['-----BEGIN ' + 'RSA PRIVATE KEY-----', 'EVENFALLTESTFIXTUREKEYNOTAREALSECRETEVENFALLTESTFIXTUREKEYNOTAREALSECRET', '-----END ' + 'RSA PRIVATE KEY-----'].join('\n') + '\n';
  await writeFile(path.join(dir, 'src', 'deploy_key.pem'), privateKey);
  const awsKey = `export const awsAccessKey = '${'AKIA' + 'Q3' + '7X2L9M4N6P8R1S5T'}';\n\nexport const serviceName = 'checkout-api';\n`;
  await writeFile(path.join(dir, 'src', 'config.ts'), awsKey);
  const git = (args: string[]) => execFileP('git', args, { cwd: dir });
  await git(['init', '-q']);
  await git(['add', '-A']);
  await git(['-c', 'user.email=e2e@evenfall.io', '-c', 'user.name=evenfall', 'commit', '-qm', 'seed']);
  const { stdout } = await git(['rev-parse', 'HEAD']);
  return { dir, commit: stdout.trim() };
}

function crashEvent(n: number, release: string) {
  return {
    event_id: `e2e0000000004000800000000000${String(n).padStart(4, '0')}`,
    timestamp: Math.floor(Date.now() / 1000),
    release,
    environment: 'production',
    level: 'error',
    exception: {
      values: [
        {
          type: 'TypeError',
          value: `Cannot read properties of undefined (reading "total") for cart ${500 + n}`,
          stacktrace: {
            frames: [
              { filename: 'node_modules/express/lib/router.js', function: 'route', lineno: 8, in_app: false },
              { filename: '/home/runner/work/store-api/src/checkout.ts', function: 'checkout', lineno: 4, in_app: true },
            ],
          },
        },
      ],
    },
    user: { id: 'u_1' },
  };
}

async function sendEnvelopes(publicId: number, key: string, events: ReturnType<typeof crashEvent>[]) {
  const payload = [
    JSON.stringify({ sent_at: new Date().toISOString() }),
    ...events.flatMap((event) => [JSON.stringify({ type: 'event', length: JSON.stringify(event).length }), JSON.stringify(event)]),
  ].join('\n');
  const res = await fetch(`${baseUrl}/api/${publicId}/envelope/`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-sentry-envelope',
      'content-encoding': 'gzip',
      'x-sentry-auth': `Sentry sentry_version=7, sentry_client=evenfall-e2e/0.1, sentry_key=${key}`,
    },
    body: gzipSync(Buffer.from(payload)),
  });
  assert.equal(res.status, 200, await res.clone().text());
}

before(async () => {
  tempRoot = await mkdtemp(path.join(os.tmpdir(), 'evenfall-e2e-'));
  await mkdir(ARTIFACTS, { recursive: true });
  await migrate(pool);
  const repo = await createTempRepo();
  repoDir = repo.dir;
  repoCommit = repo.commit;
  const app = createApp({ pool });
  server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no server address');
  baseUrl = `http://127.0.0.1:${address.port}`;
  controller = new AbortController();
  loop = worker.runLoop(controller.signal, 120);
});

after(async () => {
  controller.abort();
  await loop.catch(() => {});
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.end();
  if (browser) await browser.close();
  await rm(tempRoot, { recursive: true, force: true });
});

beforeEach(async () => {
  await resetDb(pool);
});

test('e2e api: setup, real scan, sentry ingest, correlation, alerts and ignore', async () => {
  const api = new ApiClient(baseUrl);
  const status = await api.req('/api/auth/status');
  assert.equal(status.json.needsSetup, true);
  const setup = await api.req('/api/auth/setup', { body: { email: 'e2e@evenfall.io', password: 'password123' } });
  assert.equal(setup.status, 201);

  const project = (await api.req('/api/projects', { body: { name: 'Store API', repoUrl: `local://${repoDir}`, branch: 'main' } })).json;
  assert.match(project.dsn, /^http:\/\/[0-9a-f]{32}@127\.0\.0\.1:\d+\/\d+$/);

  // 1. trigger a scan through the API with a project scoped token (the CI path)
  const token = (await api.req('/api/tokens', { body: { name: 'ci', projectId: project.id } })).json.token;
  const trigger = await api.req(`/api/projects/${project.id}/scans`, { method: 'POST', headers: { authorization: `Bearer ${token}` } });
  assert.equal(trigger.status, 201);
  const scan = await waitFor(() => api.req(`/api/scans/${trigger.json.id}`), (r) => r.json.status === 'done' || r.json.status === 'failed', 'scan finish');
  assert.equal(scan.json.status, 'done', scan.json.error ?? '');
  assert.equal(scan.json.commitSha, repoCommit);
  assert.ok(scan.json.summary.new >= 6);
  assert.ok(scan.json.scannerVersions.gitleaks && scan.json.scannerVersions.trivy && scan.json.scannerVersions.semgrep);

  const findings = (await api.req(`/api/projects/${project.id}/findings`)).json.findings;
  const categories = new Set(findings.map((f: any) => f.category));
  assert.deepEqual([...categories].sort(), ['dependency', 'iac', 'sast', 'secret']);
  const critical = findings.find((f: any) => f.severity === 'critical' && f.category === 'secret');
  assert.ok(critical, 'a critical secret finding exists');
  const sqlFinding = findings.find((f: any) => f.ruleId === 'evenfall.js-sql-concat');
  assert.ok(sqlFinding);

  // 2. a second scan of the same commit adds nothing
  const trigger2 = await api.req(`/api/projects/${project.id}/scans`, { method: 'POST', body: {} });
  const scan2 = await waitFor(() => api.req(`/api/scans/${trigger2.json.id}`), (r) => r.json.status === 'done' || r.json.status === 'failed', 'second scan');
  assert.equal(scan2.json.status, 'done', scan2.json.error ?? '');
  assert.equal(scan2.json.summary.new, 0);
  assert.equal((await api.req(`/api/projects/${project.id}/findings`)).json.findings.length, findings.length);

  // 3. ingest five envelopes from a sentry style client with a release carrying the commit
  const release = `store-api@1.4.0+${repoCommit.slice(0, 7)}`;
  await sendEnvelopes(project.publicId, project.publicKey, [1, 2, 3, 4, 5].map((n) => crashEvent(n, release)));
  const issues = await waitFor(
    () => api.req(`/api/projects/${project.id}/issues`),
    (r) => r.json.issues.length === 1 && r.json.issues[0].eventCount === 5,
    'five events grouped',
  );
  const issueId = issues.json.issues[0].id;
  const detail = (await api.req(`/api/issues/${issueId}`)).json;
  assert.equal(detail.issue.eventCount, 5);
  assert.equal(detail.issue.culprit, 'checkout (src/checkout.ts)');
  assert.equal(detail.events.length, 5);
  assert.equal(detail.events[0].parsed.frames[0].fn, 'checkout');
  assert.ok(detail.releaseScan, 'release correlates to the scan');
  assert.equal(detail.releaseScan.commitSha, repoCommit);
  assert.ok([trigger.json.id, trigger2.json.id].includes(detail.releaseScan.id));
  assert.ok(detail.releaseScan.summary.new >= 0);
  assert.ok(detail.relatedFindings.some((f: any) => f.id === sqlFinding.id), 'issue correlates to the finding in the same file');

  // a finding detail links back to the issue in the same file
  const findingDetail = (await api.req(`/api/findings/${sqlFinding.id}`)).json;
  assert.ok(findingDetail.relatedIssues.some((i: any) => i.id === issueId));

  // 4. ignore the sql finding via the api and reopen it
  const ignored = await api.req(`/api/findings/${sqlFinding.id}/ignore`, { body: { reason: 'e2e accepted risk' } });
  assert.equal(ignored.json.status, 'ignored');
  const reopened = await api.req(`/api/findings/${sqlFinding.id}/unignore`, { body: {} });
  assert.equal(reopened.json.status, 'open');

  // 5. webhook alert for issue.new fires with a valid signature
  const received: Array<{ headers: http.IncomingHttpHeaders; body: string }> = [];
  const hook = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      received.push({ headers: req.headers, body });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise<void>((resolve) => hook.listen(0, '127.0.0.1', () => resolve()));
  const hookPort = (hook.address() as net.AddressInfo).port;
  try {
    const alert = await api.req('/api/alerts', {
      body: { name: 'e2e webhook', type: 'webhook', target: `http://127.0.0.1:${hookPort}/hook`, secret: 'topsecret', events: ['issue.new', 'finding.new_critical', 'finding.regression'] },
    });
    assert.equal(alert.status, 201);
    await sendEnvelopes(project.publicId, project.publicKey, [crashEvent(9, release)].map((e, i) => ({ ...e, event_id: `f2e0000000004000800000000000${String(i).padStart(4, '0')}`, exception: { values: [{ type: 'RangeError', value: 'cart is out of range', stacktrace: { frames: [{ filename: 'src/cart.ts', function: 'loadCart', lineno: 12, in_app: true }] } }] } })));
    await waitFor(() => api.req('/api/alert-deliveries'), (r) => r.json.deliveries.some((d: any) => d.status === 200), 'webhook delivery', 30_000);
    assert.equal(received.length, 1);
    assert.equal(JSON.parse(received[0].body).type, 'issue.new');
    assert.equal(received[0].headers['x-evenfall-signature'], 'sha256=' + (await import('node:crypto')).createHmac('sha256', 'topsecret').update(received[0].body).digest('hex'));

    // finding.regression alert: mark the critical finding fixed, then rescan to bring it back.
    await pool.query(`update findings set status = 'fixed', fixed_at = now() where id = $1`, [critical.id]);
    const trigger3 = await api.req(`/api/projects/${project.id}/scans`, { method: 'POST', body: {} });
    await waitFor(() => api.req(`/api/scans/${trigger3.json.id}`), (r) => r.json.status === 'done' || r.json.status === 'failed', 'third scan');
    await waitFor(() => api.req('/api/alert-deliveries'), (r) => r.json.deliveries.some((d: any) => d.eventType === 'finding.regression' && d.status === 200), 'regression finding alert', 30_000);
    const findingAfter = (await api.req(`/api/findings/${critical.id}`)).json.finding;
    assert.equal(findingAfter.status, 'open');
  } finally {
    await new Promise<void>((resolve) => hook.close(() => resolve()));
  }
});

test('e2e gate: missing baseline bootstraps, new secret blocks and CI findings are not persisted', async () => {
  const dir = await mkdtemp(path.join(tempRoot, 'gate-repo-'));
  await mkdir(path.join(dir, 'src'), { recursive: true });
  await writeFile(path.join(dir, 'src', 'app.ts'), 'export const ready = true;\n');
  const git = (args: string[]) => execFileP('git', args, { cwd: dir });
  await git(['init', '-q', '-b', 'main']);
  await git(['add', '-A']);
  await git(['-c', 'user.email=e2e@evenfall.io', '-c', 'user.name=evenfall', 'commit', '-qm', 'base']);
  await git(['checkout', '-qb', 'pr']);
  const awsKey = `export const wsKey = '${'AKIA' + 'Q3' + '7X2L9M4N6P8R1S5T'}';\n`;
  await writeFile(path.join(dir, 'src', 'config.ts'), awsKey);
  await git(['add', '-A']);
  await git(['-c', 'user.email=e2e@evenfall.io', '-c', 'user.name=evenfall', 'commit', '-qm', 'add secret']);
  const prCommit = (await git(['rev-parse', 'HEAD'])).stdout.trim();
  await git(['checkout', '-q', 'main']);
  await git(['branch', '-D', 'pr']);

  const api = new ApiClient(baseUrl);
  await setupAdminFromApi(api);
  const project = (await api.req('/api/projects', { body: { name: 'Gate API', repoUrl: `local://${dir}`, branch: 'main' } })).json;
  const token = (await api.req('/api/tokens', { body: { name: 'ci gate', projectId: project.id } })).json.token;
  const policy = await api.req(`/api/projects/${project.id}/gate-policy`, { method: 'PATCH', body: { failOn: 'new:medium' } });
  assert.equal(policy.status, 200);
  const gate = await api.req(`/api/projects/${project.id}/gate`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: { commit: prCommit },
  });
  assert.equal(gate.status, 200, gate.text);
  assert.equal(gate.json.gate.passed, false);
  assert.equal(gate.json.gate.failOn, 'new:medium', 'the project policy applies when fail-on is omitted');
  assert.ok(gate.json.gate.counts.blocking >= 1);
  assert.equal(gate.json.scan.trigger, 'ci');
  const blocking = gate.json.gate.findings.filter((f: any) => f.blocking);
  assert.ok(blocking.some((f: any) => String(f.filePath ?? '').includes('src/config.ts')), JSON.stringify(blocking));
  const baseline = (await pool.query(`select trigger, status from scans where project_id = $1 and trigger = 'bootstrap'`, [project.id])).rows;
  assert.equal(baseline.length, 1);
  assert.equal(baseline[0].status, 'done');
  const persisted = (await pool.query(`select count(*)::int as n from findings where file_path = 'src/config.ts'`)).rows[0].n;
  assert.equal(persisted, 0, 'gate scan did not persist the pull request finding');
});

async function setupAdminFromApi(api: ApiClient) {
  const setup = await api.req('/api/auth/setup', { body: { email: 'gate@evenfall.io', password: 'password123' } });
  assert.equal(setup.status, 201, setup.text);
}

test('e2e v0.3: owner invites viewer, viewer reads a gate run and owner manages policy and exceptions in the UI', async () => {
  const api = new ApiClient(baseUrl);
  await api.req('/api/auth/setup', { body: { email: 'owner@evenfall.io', password: 'password123' } });
  const project = (await api.req('/api/projects', { body: { name: 'Gate UI', repoUrl: `local://${repoDir}`, branch: 'main' } })).json;
  const targetId = (await pool.query(`select id from scan_targets where project_id = $1 and is_default`, [project.id])).rows[0].id;
  const gateJson = {
    passed: false, failOn: 'new:high', threshold: 'high', counts: { new: 1, regressed: 0, blocking: 1 },
    findings: [{ fingerprint: 'ui-f1', transition: 'new', severity: 'high', ruleId: 'R1', title: 'Blocked thing', category: 'sast', filePath: 'src/a.ts', blocking: true }],
  };
  const scanId = (await pool.query(
    `insert into scans (project_id, target_id, trigger, status, commit_sha, fail_on, gate, summary, started_at, finished_at)
     values ($1, $2, 'ci', 'done', 'abcdef1234567890abcdef1234567890abcdef12', 'new:high', $3, $4, now() - interval '20 seconds', now()) returning id`,
    [project.id, targetId, JSON.stringify(gateJson), JSON.stringify({ total: 1, new: 1, fixed: 0, regressed: 0, ignored: 0 })],
  )).rows[0].id;

  const b = await chromium.launch({ executablePath: findChrome(), headless: true, args: ['--no-sandbox'] });
  const adminCtx = await b.newContext({ viewport: { width: 1280, height: 900 } });
  const ownerPage = await adminCtx.newPage();
  const pageErrors: string[] = [];
  ownerPage.on('pageerror', (err) => pageErrors.push(`owner: ${err.message}`));
  try {
    const login = async (page: Page, email: string, password: string) => {
      await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid="login-form"]');
      await page.fill('#email', email);
      await page.fill('#password', password);
      await page.click('[data-testid="auth-submit"]');
      await page.waitForSelector('[data-testid="projects-page"]');
    };
    await login(ownerPage, 'owner@evenfall.io', 'password123');

    await ownerPage.goto(`${baseUrl}/#/team`, { waitUntil: 'domcontentloaded' });
    await ownerPage.waitForSelector('[data-testid="team-page"]');
    assert.equal(await ownerPage.locator('[data-testid="member-row"]').count(), 1);
    assert.equal(await ownerPage.locator('[data-testid="member-role"]').isDisabled(), true, 'last owner role select is protected');
    await ownerPage.fill('#invite-email', 'viewer@example.com');
    await ownerPage.selectOption('#invite-role', 'viewer');
    await ownerPage.click('[data-testid="invite-create"]');
    await ownerPage.waitForSelector('[data-testid="invite-link"]');
    const inviteUrl = ((await ownerPage.textContent('[data-testid="invite-link"]')) ?? '').trim();
    assert.match(inviteUrl, /\/#\/invite\/evi_/);
    await ownerPage.reload({ waitUntil: 'domcontentloaded' });
    await ownerPage.waitForSelector('[data-testid="invite-row"]');
    assert.match((await ownerPage.textContent('[data-testid="audit-list"]')) ?? '', /created an invitation/);

    await ownerPage.goto(`${baseUrl}/#/projects/${project.id}/gate`, { waitUntil: 'domcontentloaded' });
    await ownerPage.waitForSelector('[data-testid="gate-page"]');
    await ownerPage.selectOption('[data-testid="gate-policy-select"]', 'new:medium');
    await ownerPage.click('[data-testid="gate-policy-save"]');
    await ownerPage.waitForFunction(() => document.querySelector('.toast')?.textContent?.includes('Policy set to new:medium'));
    await ownerPage.waitForSelector('#exception-rule');
    await ownerPage.fill('#exception-rule', 'R1');
    await ownerPage.fill('#exception-path', 'tests/**');
    await ownerPage.fill('#exception-reason', 'test fixture only');
    await ownerPage.click('[data-testid="exception-add"]');
    await ownerPage.waitForSelector('[data-testid="exception-row"]');
    const exceptionRow = (await ownerPage.textContent('[data-testid="exception-row"]')) ?? '';
    assert.match(exceptionRow, /R1/);
    assert.match(exceptionRow, /tests\/\*\*/);
    assert.equal((await pool.query(`select gate_fail_on from projects where id = $1`, [project.id])).rows[0].gate_fail_on, 'new:medium');

    const viewerCtx = await b.newContext({ viewport: { width: 1280, height: 900 } });
    const viewerPage = await viewerCtx.newPage();
    viewerPage.on('pageerror', (err) => pageErrors.push(`viewer: ${err.message}`));
    await viewerPage.goto(inviteUrl, { waitUntil: 'domcontentloaded' });
    await viewerPage.waitForSelector('[data-testid="invite-accept-form"]');
    assert.equal(await viewerPage.inputValue('#invite-email'), 'viewer@example.com');
    await viewerPage.fill('#invite-name', 'Viewer One');
    await viewerPage.fill('#invite-password', 'password123');
    await viewerPage.click('[data-testid="invite-accept"]');
    await viewerPage.waitForSelector('[data-testid="projects-page"]');
    assert.equal((await viewerPage.textContent('[data-testid="role-badge"]'))?.trim().toLowerCase(), 'viewer');
    assert.equal(await viewerPage.locator('[data-testid="nav-settings"]').count(), 0, 'viewer has no Settings nav');

    await viewerPage.goto(`${baseUrl}/#/team`, { waitUntil: 'domcontentloaded' });
    await viewerPage.waitForSelector('[data-testid="team-page"]');
    assert.equal(await viewerPage.locator('[data-testid="member-row"]').count(), 2);
    assert.equal(await viewerPage.locator('[data-testid="invite-form"]').count(), 0, 'viewer cannot invite');

    await viewerPage.goto(`${baseUrl}/#/projects/${project.id}`, { waitUntil: 'domcontentloaded' });
    await viewerPage.waitForSelector('[data-testid="project-page"]');
    assert.equal(await viewerPage.locator('[data-testid="scan-now"]').count(), 0, 'viewer cannot start a scan');
    assert.equal(await viewerPage.locator('[data-testid="read-only-badge"]').count(), 1);

    await viewerPage.goto(`${baseUrl}/#/projects/${project.id}/gate`, { waitUntil: 'domcontentloaded' });
    await viewerPage.waitForSelector('[data-testid="gate-page"]');
    assert.equal(await viewerPage.locator('[data-testid="gate-policy-select"]').isDisabled(), true);
    assert.equal(await viewerPage.locator('[data-testid="exception-form"]').count(), 0);
    await viewerPage.click('[data-testid="latest-gate-link"]');
    await viewerPage.waitForSelector('[data-testid="gate-run-page"]');
    assert.equal((await viewerPage.textContent('[data-testid="gate-verdict"]'))?.trim().toLowerCase(), 'failed');
    const runRow = (await viewerPage.textContent('[data-testid="gate-finding-row"]')) ?? '';
    assert.match(runRow, /Blocked thing/);
    assert.match(runRow, /blocking/);
    assert.match((await viewerPage.textContent('[data-testid="gate-run-page"]')) ?? '', /tests\/\*\*/);
    assert.equal(scanId.length, 36);
    assert.deepEqual(pageErrors, []);
    await viewerCtx.close();
  } finally {
    await b.close();
  }
});

test('e2e browser: an operator follows setup, scan, finding triage and error correlation in the UI', async () => {
  browser = await chromium.launch({ executablePath: findChrome(), headless: true, args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page: Page = await context.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });

  // first run reaches the setup screen
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="setup-form"]');
  await page.fill('#email', 'operator@evenfall.io');
  await page.fill('#password', 'password123');
  await page.click('[data-testid="auth-submit"]');
  await page.waitForSelector('[data-testid="projects-page"]');

  // create a project for the local seed repository
  await page.click('[data-testid="toggle-new-project"]');
  await page.fill('#project-name', 'store-api');
  await page.fill('#project-repo-url', `local://${repoDir}`);
  await page.click('[data-testid="create-project"]');
  await page.waitForSelector('[data-testid="project-page"]');
  const dsn = await page.textContent('[data-testid="dsn"]');
  assert.match(dsn ?? '', /^http:\/\/[0-9a-f]{32}@127\.0\.0\.1:\d+\/\d+$/);

  // Images tab: add a remote registry target and see it listed.
  await page.click('[data-testid="nav-images"]');
  await page.waitForSelector('[data-testid="images-page"]');
  await page.fill('[data-testid="image-ref"]', 'ghcr.io/example/app:1.2');
  await page.fill('#image-name', 'app-image');
  await page.click('[data-testid="image-add"]');
  await page.waitForSelector('[data-testid="image-row"][data-image="ghcr.io/example/app"]');
  const imageRow = (await page.textContent('[data-testid="image-row"]')) ?? '';
  assert.match(imageRow, /app-image/);
  assert.match(imageRow, /tag 1\.2/);
  await page.click('[data-testid="nav-overview"]');
  await page.waitForSelector('[data-testid="project-page"]');

  // scan now and wait for the worker to finish the real scanners
  await page.click('[data-testid="scan-now"]');
  await page.waitForSelector('[data-testid="scans-page"]');
  await page.waitForSelector('[data-testid="scan-row"][data-status="done"]', { timeout: 150_000 });
  await page.screenshot({ path: path.join(ARTIFACTS, 'scans.png'), fullPage: true });

  // overview after the scan: two halves, severity bars, latest scan and the new links
  await page.click('[data-testid="nav-overview"]');
  await page.waitForSelector('[data-testid="open-findings"]');
  const overviewText = (await page.textContent('[data-testid="project-page"]')) ?? '';
  assert.ok(Number((await page.textContent('[data-testid="open-findings"]'))?.trim()) >= 6, 'overview shows open findings');
  assert.equal(await page.locator('.sev-bar').count(), 4, 'four severity bars');
  assert.match(overviewText, /Latest scan/, 'latest scan card');
  assert.match(overviewText, /open issues/, 'errors half');
  assert.equal(await page.locator('[data-testid="scan-history-link"]').count(), 1, 'scan history link');
  assert.equal(await page.locator('[data-testid="open-findings-link"]').count(), 1, 'findings link');

  // findings list shows the four categories and ignores a finding
  await page.click('[data-testid="nav-findings"]');
  await page.waitForSelector('[data-testid="finding-row"]');
  const rowCount = await page.locator('[data-testid="finding-row"]').count();
  assert.ok(rowCount >= 6, `expected at least 6 findings, saw ${rowCount}`);
  await page.selectOption('[data-testid="filter-severity"]', 'critical');
  await page.waitForFunction(() => {
    const chips = [...document.querySelectorAll('[data-testid="finding-row"] .chip')].map((c) => c.textContent?.trim());
    return chips.length > 0 && chips.every((t) => t === 'critical');
  });
  for (const sev of await page.locator('[data-testid="finding-row"] .chip').allTextContents()) assert.equal(sev.trim(), 'critical');
  await page.selectOption('[data-testid="filter-severity"]', '');
  await page.waitForFunction((count) => document.querySelectorAll('[data-testid="finding-row"]').length === count, rowCount);
  await page.screenshot({ path: path.join(ARTIFACTS, 'findings.png'), fullPage: true });

  await page.click('[data-testid="finding-row"][data-rule="evenfall.js-sql-concat"]');
  await page.waitForSelector('[data-testid="finding-page"]');
  assert.match((await page.textContent('h1')) ?? '', /SQL built by string concatenation/);
  await page.fill('#ignore-reason', 'reviewed by the browser e2e');
  await page.click('[data-testid="ignore-finding"]');
  await page.waitForFunction(() => document.querySelector('[data-testid="finding-status"]')?.textContent === 'ignored');
  await page.screenshot({ path: path.join(ARTIFACTS, 'finding-ignored.png'), fullPage: true });
  await page.click('[data-testid="unignore-finding"]');
  await page.waitForFunction(() => document.querySelector('[data-testid="finding-status"]')?.textContent === 'open');

  // an error event arrives over the DSN; the issue shows up and correlates with the scan and the finding
  const api = new ApiClient(baseUrl);
  await api.req('/api/auth/login', { body: { email: 'operator@evenfall.io', password: 'password123' } });
  const listed = (await api.req('/api/projects')).json.projects[0];
  const project = (await api.req(`/api/projects/${listed.id}`)).json;
  const release = `store-api@1.4.0+${repoCommit.slice(0, 7)}`;
  await sendEnvelopes(project.publicId, project.publicKey, [1, 2, 3].map((n) => crashEvent(n, release)));
  await waitFor(() => api.req(`/api/projects/${project.id}/issues`), (r) => r.json.issues.length >= 1 && r.json.issues[0].eventCount === 3, 'browser issue grouped');

  await page.goto(`${baseUrl}/#/projects/${project.id}/errors`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="issue-row"]');
  await page.click('[data-testid="issue-row"]');
  await page.waitForSelector('[data-testid="issue-page"]');
  await page.waitForSelector('[data-testid="release-correlation"]');
  const correlation = (await page.textContent('[data-testid="release-correlation"]')) ?? '';
  assert.match(correlation, new RegExp(repoCommit.slice(0, 7)));
  assert.match((await page.textContent('[data-testid="related-findings"]')) ?? '', /SQL built by string concatenation/);
  await page.screenshot({ path: path.join(ARTIFACTS, 'issue-correlated.png'), fullPage: true });
  await page.click('[data-testid="resolve-issue"]');
  await page.waitForFunction(() => document.querySelector('[data-testid="issue-status"]')?.textContent === 'resolved');

  // untrusted project names are escaped in cards, nav and toast output
  const xssName = '<img src=x onerror="window.__xss=1">';
  const dirty = await api.req('/api/projects', { body: { name: xssName, repoUrl: `local://${repoDir}`, branch: 'main' } });
  assert.equal(dirty.status, 201);
  await page.goto(`${baseUrl}/#/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="projects-page"]');
  const xssCheck = await page.evaluate((expected) => {
    const cards = [...document.querySelectorAll('[data-testid="project-card"]')];
    return {
      xss: Boolean((window as unknown as { __xss?: boolean }).__xss),
      injectedImages: cards.reduce((sum, card) => sum + card.querySelectorAll('img').length, 0),
      text: (document.querySelector('[data-testid="projects-page"]')?.textContent ?? '').includes(expected),
    };
  }, xssName);
  assert.equal(xssCheck.xss, false, 'project name cannot execute script');
  assert.equal(xssCheck.injectedImages, 0, 'project name cannot inject markup');
  assert.equal(xssCheck.text, true, 'project name is shown as text');

  // settings page renders and creates an API token
  await page.goto(`${baseUrl}/#/settings`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="settings-page"]');
  await page.fill('#token-name', 'browser token');
  await page.click('[data-testid="create-token"]');
  await page.waitForSelector('[data-testid="token-value"]');
  assert.match((await page.textContent('[data-testid="token-value"]')) ?? '', /^evt_/);

  assert.deepEqual(pageErrors, []);

  // narrow viewport keeps the project nav visible and does not overflow horizontally
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto(`${baseUrl}/#/projects/${project.id}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="project-page"]');
  const narrow = await page.evaluate(() => {
    const nav = document.querySelector('.nav');
    const offenders = [...document.querySelectorAll('body *')]
      .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1)
      .slice(0, 8)
      .map((el) => `${el.tagName.toLowerCase()}.${String(el.className).split(' ').join('.')}#${el.id}:${Math.round(el.getBoundingClientRect().right)}`);
    return {
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      navDisplay: nav ? getComputedStyle(nav).display : 'missing',
      offenders,
    };
  });
  assert.notEqual(narrow.navDisplay, 'none', 'project nav stays visible under 840px');
  assert.ok(
    narrow.scrollWidth <= narrow.innerWidth + 1,
    `no horizontal overflow at 375px (${narrow.scrollWidth} > ${narrow.innerWidth}; offenders: ${narrow.offenders.join(', ')})`,
  );
  await page.setViewportSize({ width: 1280, height: 900 });
  await context.close();

  // signing in at an already-hashed '#/' URL must leave the login screen without a reload
  const second = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const loginPage = await second.newPage();
  await loginPage.goto(`${baseUrl}/#/`, { waitUntil: 'domcontentloaded' });
  await loginPage.waitForSelector('[data-testid="login-form"]');
  await loginPage.fill('#email', 'operator@evenfall.io');
  await loginPage.fill('#password', 'password123');
  await loginPage.click('[data-testid="auth-submit"]');
  await loginPage.waitForSelector('[data-testid="projects-page"]');
  await second.close();
});

test('e2e github app: claim, map, signed PR webhook creates one failing check with an annotation', async () => {
  const requests: Array<{ method: string; url: string; authorization: string; body: any }> = [];
  const fake = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') : null;
      const method = req.method ?? 'GET';
      const url = req.url ?? '/';
      requests.push({ method, url, authorization: String(req.headers.authorization ?? ''), body });
      const json = (status: number, data: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      if (method === 'GET' && url === '/app/installations/54821903') return json(200, { id: 54821903, account: { login: 'marco-quintella', type: 'Organization' } });
      if (method === 'POST' && url === '/app/installations/54821903/access_tokens') return json(201, { token: 'ghs_e2e_token', expires_at: new Date(Date.now() + 3600_000).toISOString() });
      if (method === 'GET' && url === '/repos/marco-quintella/demo-store/installation') return json(200, { id: 54821903 });
      if (method === 'GET' && url === '/repos/marco-quintella/demo-store') return json(200, { full_name: 'marco-quintella/demo-store', default_branch: 'main' });
      if (method === 'POST' && url === '/repos/marco-quintella/demo-store/check-runs') return json(201, { id: 7001 });
      if (method === 'PATCH' && url === '/repos/marco-quintella/demo-store/check-runs/7001') return json(200, { id: 7001 });
      json(404, { message: `unexpected ${method} ${url}` });
    });
  });
  await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', resolve));
  const fakePort = (fake.address() as net.AddressInfo).port;
  const base = `http://127.0.0.1:${fakePort}`;
  const privateKey = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey;
  const webhookSecret = 'e2e-github-webhook-secret';
  const savedEnv = { ...process.env };
  process.env.GITHUB_APP_ID = '123456';
  process.env.GITHUB_APP_PRIVATE_KEY = privateKey;
  process.env.GITHUB_APP_SLUG = 'evenfall-test';
  process.env.GITHUB_WEBHOOK_SECRET = webhookSecret;
  process.env.GITHUB_API_BASE = base;
  process.env.EVENFALL_PUBLIC_URL = baseUrl;
  try {
    const api = new ApiClient(baseUrl);
    await api.req('/api/auth/setup', { body: { email: 'owner@evenfall.io', password: 'password123' } });
    const repo = await createTempRepo();
    const created = await api.req('/api/projects', { body: { name: 'GitHub store', repoUrl: 'https://github.com/marco-quintella/demo-store', branch: 'main' } });
    assert.equal(created.status, 201, created.text);
    const project = created.json;

    const github = await api.req('/api/github');
    assert.equal(github.status, 200, github.text);
    assert.equal(github.json.configured, true);
    assert.ok(github.json.installUrl.includes('state='));
    const state = new URL(github.json.installUrl).searchParams.get('state');
    assert.ok(state);
    assert.equal((await api.req('/api/github/installations/claim', { body: { installationId: '54821903', state: 'bad' } })).status, 400);
    const claimed = await api.req('/api/github/installations/claim', { body: { installationId: '54821903', state } });
    assert.equal(claimed.status, 201, claimed.text);
    assert.equal(claimed.json.installation.accountLogin, 'marco-quintella');
    const wrongRepo = await api.req(`/api/projects/${project.id}/github`, { body: { repoFullName: 'marco-quintella/other' } });
    assert.equal(wrongRepo.status, 400);
    const mapped = await api.req(`/api/projects/${project.id}/github`, { body: { repoFullName: 'marco-quintella/demo-store' } });
    assert.equal(mapped.status, 201, mapped.text);
    assert.equal(mapped.json.mapping.defaultBranch, 'main');

    const patched = await api.req(`/api/projects/${project.id}`, { method: 'PATCH', body: { repoUrl: `local://${repo.dir}`, branch: 'main' } });
    assert.equal(patched.status, 200);
    const baselineScan = await api.req(`/api/projects/${project.id}/scans`, { method: 'POST', body: {} });
    assert.equal(baselineScan.status, 201, baselineScan.text);
    const baselineDone = await waitFor(() => api.req(`/api/scans/${baselineScan.json.id}`), (r) => r.json.status === 'done' || r.json.status === 'failed', 'github baseline scan');
    assert.equal(baselineDone.json.status, 'done', baselineDone.json.error ?? '');
    const git = (args: string[]) => execFileP('git', args, { cwd: repo.dir });
    await writeFile(path.join(repo.dir, 'src', 'new_secret.ts'), `export const awsAccessKey = '${'AKIA' + 'Q3' + '7X2L9M4N6P8R1S5T'}';\n`);
    await git(['add', '-A']);
    await git(['-c', 'user.email=e2e@evenfall.io', '-c', 'user.name=evenfall', 'commit', '-qm', 'new secret']);
    const headSha = (await git(['rev-parse', 'HEAD'])).stdout.trim();

    const payload = JSON.stringify({
      action: 'opened',
      number: 42,
      installation: { id: 54821903 },
      repository: { full_name: 'marco-quintella/demo-store' },
      pull_request: { number: 42, draft: false, head: { sha: headSha, repo: { full_name: 'marco-quintella/demo-store' } }, base: { ref: 'main' } },
    });
    const sign = (body: string) => `sha256=${createHmac('sha256', webhookSecret).update(body).digest('hex')}`;
    const deliver = (delivery: string, body: string, signature = sign(body)) => fetch(`${baseUrl}/api/webhooks/github`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-github-event': 'pull_request', 'x-github-delivery': delivery, 'x-hub-signature-256': signature },
      body,
    });
    assert.equal((await deliver('e2e-delivery-bad', payload, 'sha256=bad')).status, 401);
    const first = await deliver('e2e-delivery-1', payload);
    assert.equal(first.status, 202, await first.clone().text());
    assert.equal((await first.json()).queued, true);
    const duplicate = await deliver('e2e-delivery-1', payload);
    assert.equal(duplicate.status, 202);
    assert.equal((await duplicate.json()).duplicate, true);

    let check: any = null;
    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline) {
      const data = (await api.req('/api/github')).json;
      check = data.checks[0] ?? null;
      if (check && (check.status === 'completed' || check.status === 'failed')) break;
      await new Promise((r) => setTimeout(r, 600));
    }
    assert.ok(check, 'check row appeared in /api/github');
    assert.equal(check.status, 'completed');
    assert.equal(check.conclusion, 'failure');
    assert.ok(check.annotationsCount >= 1, 'blocking finding has an inline annotation');
    assert.ok(check.scanId, 'check links to a gate run');
    const createdChecks = requests.filter((r) => r.method === 'POST' && r.url.endsWith('/check-runs'));
    assert.equal(createdChecks.length, 1, 'one check run created for the head SHA');
    assert.equal(createdChecks[0].body.status, 'in_progress');
    assert.equal(createdChecks[0].authorization, 'Bearer ghs_e2e_token');
    const completed = requests.find((r) => r.method === 'PATCH' && r.url.endsWith('/check-runs/7001'));
    assert.ok(completed, 'check run completed');
    assert.equal(completed!.body.status, 'completed');
    assert.equal(completed!.body.conclusion, 'failure');
    assert.ok(completed!.body.output.annotations.some((a: any) => a.path === 'src/new_secret.ts' && a.annotation_level === 'failure' && a.start_line >= 1));
    assert.match(completed!.body.output.summary, new RegExp(`/gates/${check.scanId}`));
    assert.equal((await pool.query(`select count(*)::int as n from findings where project_id = $1 and file_path = 'src/new_secret.ts'`, [project.id])).rows[0].n, 0, 'CI GitHub check does not persist findings');
    assert.equal((await pool.query(`select count(*)::int as n from github_webhook_deliveries`)).rows[0].n, 1);
  } finally {
    for (const key of ['GITHUB_APP_ID', 'GITHUB_APP_PRIVATE_KEY', 'GITHUB_APP_SLUG', 'GITHUB_WEBHOOK_SECRET', 'GITHUB_API_BASE', 'EVENFALL_PUBLIC_URL']) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    await new Promise<void>((resolve) => fake.close(() => resolve()));
  }
});

test('e2e browser project access: owner restricts and grants, granted viewer is read-only, outsider cannot see it', async () => {
  const ownerApi = new ApiClient(baseUrl);
  await ownerApi.req('/api/auth/setup', { body: { email: 'owner-ui@evenfall.io', password: 'password123' } });
  const repo = await createTempRepo();
  const projectRes = await ownerApi.req('/api/projects', { body: { name: 'Scoped UI store', repoUrl: `local://${repo.dir}`, branch: 'main' } });
  assert.equal(projectRes.status, 201, projectRes.text);
  const project = projectRes.json;

  const invite = async (email: string, name: string) => {
    const inv = await ownerApi.req('/api/team/invitations', { body: { role: 'viewer', emailLabel: email, expiresInHours: 24 } });
    assert.equal(inv.status, 201, inv.text);
    const client = new ApiClient(baseUrl);
    const accepted = await client.req(`/api/invitations/${inv.json.token}/accept`, { body: { name, email, password: 'password123' } });
    assert.equal(accepted.status, 201, accepted.text);
    return client;
  };
  const grantedClient = await invite('viewer-ui@example.com', 'Viewer UI');
  const outsiderClient = await invite('outsider-ui@example.com', 'Outsider UI');

  const browser = await chromium.launch({ executablePath: findChrome(), headless: true, args: ['--no-sandbox'] });
  try {
    const ownerContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const ownerPage = await ownerContext.newPage();
    await ownerPage.goto(`${baseUrl}/#/`, { waitUntil: 'domcontentloaded' });
    await ownerPage.waitForSelector('[data-testid="login-form"]');
    await ownerPage.fill('#email', 'owner-ui@evenfall.io');
    await ownerPage.fill('#password', 'password123');
    await ownerPage.click('[data-testid="auth-submit"]');
    await ownerPage.waitForSelector('[data-testid="projects-page"]');
    await ownerPage.goto(`${baseUrl}/#/projects/${project.id}/access`, { waitUntil: 'domcontentloaded' });
    await ownerPage.waitForSelector('[data-testid="access-page"]');
    await ownerPage.click('[data-testid="access-mode-restricted"]');
    await ownerPage.waitForFunction(() => document.querySelector('[data-testid="access-warning"]')?.textContent?.includes('This project is restricted.'));
    await ownerPage.waitForSelector('#grant-form');
    await ownerPage.fill('#grant-email', 'viewer-ui@example.com');
    await ownerPage.selectOption('#grant-role', 'viewer');
    await ownerPage.click('[data-testid="grant-add"]');
    await ownerPage.waitForSelector('[data-testid="grant-row"][data-email="viewer-ui@example.com"]', { timeout: 15000 });
    assert.match((await ownerPage.textContent('[data-testid="access-warning"]')) ?? '', /This project is restricted/);
    await ownerContext.close();

    assert.equal((await outsiderClient.req(`/api/projects/${project.id}`)).status, 404);
    const outsiderContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const outsiderPage = await outsiderContext.newPage();
    await outsiderPage.goto(`${baseUrl}/#/`, { waitUntil: 'domcontentloaded' });
    await outsiderPage.waitForSelector('[data-testid="login-form"]');
    await outsiderPage.fill('#email', 'outsider-ui@example.com');
    await outsiderPage.fill('#password', 'password123');
    await outsiderPage.click('[data-testid="auth-submit"]');
    await outsiderPage.waitForSelector('[data-testid="projects-page"]');
    await outsiderPage.waitForFunction(() => !document.querySelector('[data-testid="projects-grid"]')?.textContent?.includes('Scoped UI store') || !document.querySelector('[data-testid="projects-page"]')?.textContent?.includes('Scoped UI store'));
    await outsiderContext.close();

    const viewerContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const viewerPage = await viewerContext.newPage();
    await viewerPage.goto(`${baseUrl}/#/`, { waitUntil: 'domcontentloaded' });
    await viewerPage.waitForSelector('[data-testid="login-form"]');
    await viewerPage.fill('#email', 'viewer-ui@example.com');
    await viewerPage.fill('#password', 'password123');
    await viewerPage.click('[data-testid="auth-submit"]');
    await viewerPage.waitForSelector('[data-testid="projects-page"]');
    await viewerPage.waitForFunction(() => document.querySelector('[data-testid="projects-page"]')?.textContent?.includes('Scoped UI store'));
    await viewerPage.goto(`${baseUrl}/#/projects/${project.id}`, { waitUntil: 'domcontentloaded' });
    await viewerPage.waitForSelector('[data-testid="project-page"]');
    assert.equal(await viewerPage.isVisible('[data-testid="read-only-badge"]'), true, 'granted viewer project page is read-only');
    assert.equal(await viewerPage.locator('[data-testid="scan-now"]').count(), 0);
    await viewerPage.goto(`${baseUrl}/#/projects/${project.id}/access`, { waitUntil: 'domcontentloaded' });
    await viewerPage.waitForSelector('[data-testid="access-page"]');
    await viewerPage.waitForFunction(() => document.querySelector('[data-testid="access-warning"]')?.textContent?.includes('This project is restricted.'));
    assert.equal(await viewerPage.locator('#grant-form').count(), 0, 'granted viewer cannot add members');
    assert.equal(await viewerPage.isDisabled('[data-testid="access-mode-workspace"]'), true);
    assert.ok((await grantedClient.req(`/api/projects/${project.id}`)).status === 200);
    await viewerContext.close();
  } finally {
    await browser.close();
  }
});

test('e2e browser integrations: claim from setup callback, map and unmap a repository', async () => {
  const fake = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const method = req.method ?? 'GET';
      const url = req.url ?? '/';
      const json = (status: number, data: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      if (method === 'GET' && url === '/app/installations/54821903') return json(200, { id: 54821903, account: { login: 'marco-quintella', type: 'Organization' } });
      if (method === 'POST' && url === '/app/installations/54821903/access_tokens') return json(201, { token: 'ghs_ui_token', expires_at: new Date(Date.now() + 3600_000).toISOString() });
      if (method === 'GET' && url === '/repos/marco-quintella/ui-store/installation') return json(200, { id: 54821903 });
      if (method === 'GET' && url === '/repos/marco-quintella/ui-store') return json(200, { full_name: 'marco-quintella/ui-store', default_branch: 'main' });
      json(404, { message: `unexpected ${method} ${url}` });
    });
  });
  await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', resolve));
  const fakePort = (fake.address() as net.AddressInfo).port;
  const savedEnv = { ...process.env };
  process.env.GITHUB_APP_ID = '123456';
  process.env.GITHUB_APP_PRIVATE_KEY = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey;
  process.env.GITHUB_APP_SLUG = 'evenfall-test';
  process.env.GITHUB_WEBHOOK_SECRET = 'ui-webhook-secret';
  process.env.GITHUB_API_BASE = `http://127.0.0.1:${fakePort}`;
  const browser = await chromium.launch({ executablePath: findChrome(), headless: true, args: ['--no-sandbox'] });
  try {
    const api = new ApiClient(baseUrl);
    await api.req('/api/auth/setup', { body: { email: 'owner-int@evenfall.io', password: 'password123' } });
    const created = await api.req('/api/projects', { body: { name: 'UI Integrations store', repoUrl: 'https://github.com/marco-quintella/ui-store', branch: 'main' } });
    assert.equal(created.status, 201, created.text);
    const project = created.json;
    const github = await api.req('/api/github');
    assert.equal(github.status, 200, github.text);
    assert.ok(github.json.installUrl.startsWith('https://github.com/apps/evenfall-test/installations/new?state='));
    const state = new URL(github.json.installUrl).searchParams.get('state') ?? '';

    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    await page.goto(`${baseUrl}/#/`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="login-form"]');
    await page.fill('#email', 'owner-int@evenfall.io');
    await page.fill('#password', 'password123');
    await page.click('[data-testid="auth-submit"]');
    await page.waitForSelector('[data-testid="projects-page"]');
    await page.goto(`${baseUrl}/#/integrations?installation_id=54821903&state=${encodeURIComponent(state)}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="integrations-page"]');
    await page.waitForSelector('[data-testid="github-claim"]');
    assert.ok((await page.getAttribute('[data-testid="github-install-link"]', 'href'))?.includes('github.com/apps/evenfall-test/installations/new'));
    await page.click('[data-testid="github-claim"]');
    await page.waitForFunction(() => document.querySelector('[data-testid="github-connection"]')?.textContent?.includes('marco-quintella'));
    await page.waitForSelector('#github-map-form');
    await page.selectOption('[data-testid="github-map-project"]', project.id);
    await page.fill('[data-testid="github-map-repo"]', 'marco-quintella/ui-store');
    await page.click('[data-testid="github-map-submit"]');
    await page.waitForSelector('[data-testid="github-mapping-row"][data-repo="marco-quintella/ui-store"]', { timeout: 15000 });
    assert.ok((await page.textContent('[data-testid="github-mappings"]'))?.includes('UI Integrations store'));
    assert.ok((await page.textContent('[data-testid="github-mappings"]'))?.includes('main'));
    await page.click('[data-testid="github-unmap"]');
    await page.waitForFunction(() => !document.querySelector('[data-testid="github-mapping-row"]'));
    await context.close();
  } finally {
    await browser.close();
    for (const key of ['GITHUB_APP_ID', 'GITHUB_APP_PRIVATE_KEY', 'GITHUB_APP_SLUG', 'GITHUB_WEBHOOK_SECRET', 'GITHUB_API_BASE']) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    await new Promise<void>((resolve) => fake.close(() => resolve()));
  }
});
