#!/usr/bin/env node
// Drives the Evenfall 0.1 acceptance path against a running stack.
//
//   EVENFALL_URL=http://127.0.0.1:8080 node scripts/demo.mjs [repoUrl]
//
// Steps: admin setup (or login) -> project -> scan -> findings -> Sentry
// envelope with a release carrying the scanned commit -> issue -> correlation.

const BASE = (process.env.EVENFALL_URL ?? 'http://127.0.0.1:8080').replace(/\/+$/, '');
const EMAIL = process.env.EVENFALL_EMAIL ?? 'admin@evenfall.local';
const PASSWORD = process.env.EVENFALL_PASSWORD ?? 'evenfall-demo-password';
const REPO_URL = process.argv[2] ?? process.env.EVENFALL_REPO_URL ?? `local://${process.cwd().replace(/\\/g, '/')}/tests/fixtures/seed-repo`;
const PROJECT_NAME = process.env.EVENFALL_PROJECT ?? 'demo-store';

let cookie = '';
async function api(path, { method = 'GET', body, headers = {} } = {}) {
  const h = { ...headers };
  let payload;
  if (body !== undefined) {
    h['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  if (cookie) h.cookie = cookie;
  const res = await fetch(BASE + path, { method: method ?? (payload ? 'POST' : 'GET'), headers: h, body: payload });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) {
    const m = setCookie.match(/ev_session=([^;]*)/);
    if (m) cookie = m[1] ? `ev_session=${m[1]}` : '';
  }
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 300)}`);
  return json;
}

async function waitFor(fn, ok, label, timeoutMs = 180_000) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeoutMs) {
    last = await fn();
    if (ok(last)) return last;
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`timeout waiting for ${label}`);
}

const log = (step, detail = '') => console.log(`[demo] ${step}${detail ? ' · ' + detail : ''}`);

const authStatus = await api('/api/auth/status');
if (authStatus.needsSetup) {
  await api('/api/auth/setup', { method: 'POST', body: { email: EMAIL, password: PASSWORD } });
  log('admin created', EMAIL);
} else if (!authStatus.user) {
  await api('/api/auth/login', { method: 'POST', body: { email: EMAIL, password: PASSWORD } });
  log('signed in', EMAIL);
} else {
  log('already signed in', EMAIL);
}

const projects = (await api('/api/projects')).projects;
let project = projects.find((p) => p.slug === PROJECT_NAME) ?? projects[0];
if (!project) {
  project = await api('/api/projects', { method: 'POST', body: { name: PROJECT_NAME, repoUrl: REPO_URL, branch: 'main' } });
  log('project created', `${project.slug} (#${project.publicId})`);
} else {
  project = await api(`/api/projects/${project.id}`);
  log('project reused', `${project.slug} (#${project.publicId})`);
}
const full = await api(`/api/projects/${project.id}`);
log('dsn', full.dsn);

const token = (await api('/api/tokens', { method: 'POST', body: { name: `demo-${Date.now()}`, projectId: project.id } })).token;
const scan = await api(`/api/projects/${project.id}/scans`, { method: 'POST', headers: { authorization: `Bearer ${token}` } });
log('scan queued', scan.id);
const finished = await waitFor(() => api(`/api/scans/${scan.id}`), (s) => s.status === 'done' || s.status === 'failed', 'scan');
if (finished.status === 'failed') throw new Error(`scan failed: ${finished.error}`);
log('scan done', `commit ${String(finished.commitSha).slice(0, 7)}, new=${finished.summary.new}, fixed=${finished.summary.fixed}`);

const findings = (await api(`/api/projects/${project.id}/findings`)).findings;
const byCategory = findings.reduce((acc, f) => ((acc[f.category] = (acc[f.category] ?? 0) + 1), acc), {});
log('findings', `${findings.length} total · ${JSON.stringify(byCategory)}`);
const sql = findings.find((f) => f.ruleId === 'evenfall.js-sql-concat');
log('finding example', sql ? `${sql.severity} ${sql.ruleId} at ${sql.filePath}:${sql.line}` : 'none');

const release = `store-api@1.4.0+${String(finished.commitSha).slice(0, 7)}`;
const event = {
  event_id: 'd3e00000000040008000000000000001',
  timestamp: Math.floor(Date.now() / 1000),
  release,
  environment: 'production',
  level: 'error',
  exception: {
    values: [
      {
        type: 'TypeError',
        value: 'Cannot read properties of undefined (reading "total")',
        stacktrace: {
          frames: [
            { filename: 'node_modules/express/lib/router.js', function: 'route', lineno: 8, in_app: false },
            { filename: '/srv/store-api/src/checkout.ts', function: 'checkout', lineno: 4, in_app: true },
          ],
        },
      },
    ],
  },
  user: { id: 'demo-user' },
};
const envelope = [
  JSON.stringify({ sent_at: new Date().toISOString() }),
  JSON.stringify({ type: 'event', length: JSON.stringify(event).length }),
  JSON.stringify(event),
].join('\n');
const { gzipSync } = await import('node:zlib');
const ingest = await fetch(`${BASE}/api/${full.publicId}/envelope/`, {
  method: 'POST',
  headers: {
    'content-type': 'application/x-sentry-envelope',
    'content-encoding': 'gzip',
    'x-sentry-auth': `Sentry sentry_version=7, sentry_client=evenfall-demo/0.1, sentry_key=${full.publicKey}`,
  },
  body: gzipSync(Buffer.from(envelope)),
});
if (!ingest.ok) throw new Error(`ingest failed: ${ingest.status} ${await ingest.text()}`);
log('error event sent', release);

const issues = await waitFor(() => api(`/api/projects/${project.id}/issues`), (r) => r.issues.length > 0, 'issue');
const issue = issues.issues[0];
const detail = await api(`/api/issues/${issue.id}`);
log('issue grouped', `${issue.title} · events=${issue.eventCount}`);
log('release correlation', detail.releaseScan ? `commit ${String(detail.releaseScan.commitSha).slice(0, 7)} → scan ${detail.releaseScan.id}` : 'none');
log('file correlation', detail.relatedFindings.map((f) => `${f.ruleId} (${f.filePath})`).join(', ') || 'none');

console.log('');
console.log(`Open ${BASE}/#/projects/${project.id}`);
console.log(`Overview: ${BASE}/#/projects/${project.id}`);
console.log(`Findings: ${BASE}/#/projects/${project.id}/findings`);
console.log(`Errors:   ${BASE}/#/projects/${project.id}/errors`);
console.log(`Scan:     ${BASE}/#/projects/${project.id}/scans`);
