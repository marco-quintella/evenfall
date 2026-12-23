import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { createPool, enqueue, migrate, resetDb } from '../../../packages/db/src/index.ts';
import { encryptStoredSecrets } from '../../../packages/db/src/secrets.ts';
import { decryptSecret, sha256Hex } from '../../../packages/core/src/index.ts';
import { createApp } from '../src/app.ts';

const url = process.env.DATABASE_URL ?? 'postgres://evenfall:evenfall@127.0.0.1:55432/evenfall';
// API tests add a loopback webhook target; the production default blocks private addresses.
process.env.EVENFALL_WEBHOOK_ALLOW_PRIVATE = '1';
const pool = createPool(url);
const app = createApp({ pool, publicUrl: 'http://localhost:8080' });

after(async () => {
  await pool.end();
});

beforeEach(async () => {
  await migrate(pool);
  await resetDb(pool);
});

class Client {
  cookie = '';
  async req(path: string, opts: { method?: string; body?: unknown; headers?: Record<string, string>; rawBody?: Uint8Array } = {}) {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    let body: string | Uint8Array | undefined;
    if (opts.rawBody) body = Buffer.from(opts.rawBody);
    else if (opts.body !== undefined) {
      headers['content-type'] = headers['content-type'] ?? 'application/json';
      body = JSON.stringify(opts.body);
    }
    if (this.cookie) headers.cookie = this.cookie;
    const res = await app.request(`http://localhost:8080${path}`, {
      method: opts.method ?? (body !== undefined ? 'POST' : 'GET'),
      headers,
      body: body as any,
    });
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
    return { status: res.status, json, text, headers: res.headers };
  }
}

async function setupAdmin(client: Client) {
  const res = await client.req('/api/auth/setup', { body: { email: 'admin@example.com', password: 'password123' } });
  assert.equal(res.status, 201);
  assert.match(client.cookie, /^ev_session=/);
  return res.json.user;
}

async function createProject(client: Client, name = 'store-api', extra: Record<string, unknown> = {}) {
  const res = await client.req('/api/projects', {
    body: { name, repoUrl: 'local:///tmp/does-not-matter', ...extra },
  });
  assert.equal(res.status, 201, res.text);
  return res.json;
}

test('health, setup, login and logout flow', async () => {
  const client = new Client();
  const health = await client.req('/healthz');
  assert.equal(health.status, 200);
  assert.equal(health.json.ok, true);
  const ready = await client.req('/readyz');
  assert.equal(ready.status, 200);
  assert.equal(ready.json.ok, true);
  assert.equal(ready.json.migrations, 7);

  const savedMetricsToken = process.env.EVENFALL_METRICS_TOKEN;
  delete process.env.EVENFALL_METRICS_TOKEN;
  await enqueue(pool, 'prune.run', {});
  assert.equal((await client.req('/metrics')).status, 404, 'metrics are disabled without a token');
  process.env.EVENFALL_METRICS_TOKEN = 'metrics-secret-token';
  try {
    assert.equal((await client.req('/metrics')).status, 401);
    const metrics = await client.req('/metrics', { headers: { authorization: 'Bearer metrics-secret-token' } });
    assert.equal(metrics.status, 200);
    assert.match(metrics.headers.get('content-type') ?? '', /text\/plain/);
    assert.match(metrics.text, /evenfall_build_info\{version="0\.6\.0"\} 1/);
    assert.match(metrics.text, /evenfall_queue_jobs\{queue="prune\.run",status="pending"\} 1/);
    assert.match(metrics.text, /evenfall_queue_oldest_pending_seconds\{queue="prune\.run"\}/);
  } finally {
    if (savedMetricsToken === undefined) delete process.env.EVENFALL_METRICS_TOKEN;
    else process.env.EVENFALL_METRICS_TOKEN = savedMetricsToken;
  }

  const status = await client.req('/api/auth/status');
  assert.equal(status.json.needsSetup, true);
  assert.equal(status.json.user, null);

  const weak = await client.req('/api/auth/setup', { body: { email: 'admin@example.com', password: 'short' } });
  assert.equal(weak.status, 400);

  const badEmail = await client.req('/api/auth/setup', { body: { email: 'nope', password: 'password123' } });
  assert.equal(badEmail.status, 400);

  const created = await client.req('/api/auth/setup', { body: { email: 'admin@example.com', password: 'password123' } });
  assert.equal(created.status, 201);
  assert.equal(created.json.user.email, 'admin@example.com');

  const again = await new Client().req('/api/auth/setup', { body: { email: 'other@example.com', password: 'password123' } });
  assert.equal(again.status, 409);

  const me = await client.req('/api/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.json.user.email, 'admin@example.com');

  const anonymous = await new Client().req('/api/projects');
  assert.equal(anonymous.status, 401);

  const wrongLogin = await new Client().req('/api/auth/login', { body: { email: 'admin@example.com', password: 'wrong-password' } });
  assert.equal(wrongLogin.status, 401);

  const login = new Client();
  const ok = await login.req('/api/auth/login', { body: { email: 'admin@example.com', password: 'password123' } });
  assert.equal(ok.status, 200);

  await client.req('/api/auth/logout', { body: {} });
  const afterLogout = await client.req('/api/auth/me');
  assert.equal(afterLogout.status, 401);

  // the second session is still valid after the first one logs out
  assert.equal((await login.req('/api/auth/me')).status, 200);

  const statusAfter = await new Client().req('/api/auth/status');
  assert.equal(statusAfter.json.needsSetup, false);
});

test('project creates a DSN, rotates its key and keeps scoped tokens', async () => {
  const client = new Client();
  await setupAdmin(client);
  const project = await createProject(client, 'Store API', { branch: 'main' });
  assert.equal(project.slug, 'store-api');
  assert.match(project.dsn, /^http:\/\/[0-9a-f]{32}@localhost:8080\/\d+$/);
  assert.equal(project.publicKey.length, 32);
  assert.equal(project.hasRepoToken, false);

  const firstKey = project.publicKey;
  const rotated = await client.req(`/api/projects/${project.id}/rotate-key`, { body: {} });
  assert.equal(rotated.status, 200);
  assert.notEqual(rotated.json.publicKey, firstKey);
  const keys = await pool.query(`select public_key, active from project_keys where project_id = $1 order by created_at`, [project.id]);
  assert.equal(keys.rows.filter((k) => k.active).length, 1);
  assert.equal(keys.rows.filter((k) => k.active)[0].public_key, rotated.json.publicKey);

  const named = await client.req('/api/projects', { body: { name: '123 !!!' } });
  assert.equal(named.status, 201);
  assert.equal(named.json.slug, '123');

  const other = await createProject(client, 'other-app');

  const tokenRes = await client.req('/api/tokens', { body: { name: 'ci', projectId: project.id } });
  assert.equal(tokenRes.status, 201);
  assert.match(tokenRes.json.token, /^evt_/);
  const tokens = await client.req('/api/tokens');
  assert.equal(tokens.json.tokens.length, 1);
  assert.equal(tokens.json.tokens[0].projectId, project.id);

  // token scoped to the project can trigger that project's scan
  const scan = await client.req(`/api/projects/${project.id}/scans`, {
    method: 'POST',
    headers: { authorization: `Bearer ${tokenRes.json.token}` },
  });
  assert.equal(scan.status, 201);
  assert.equal(scan.json.status, 'queued');
  const job = await pool.query(`select queue, payload from jobs`);
  assert.equal(job.rows.length, 1);
  assert.equal(job.rows[0].queue, 'scan.run');
  assert.equal(job.rows[0].payload.scanId, scan.json.id);

  // and it cannot trigger another project's scan
  const forbidden = await client.req(`/api/projects/${other.id}/scans`, {
    method: 'POST',
    headers: { authorization: `Bearer ${tokenRes.json.token}` },
  });
  assert.equal(forbidden.status, 403);

  // a bad bearer token is rejected
  const bad = await client.req(`/api/projects/${project.id}/scans`, {
    method: 'POST',
    headers: { authorization: 'Bearer evt_nope' },
  });
  assert.equal(bad.status, 401);

  const patched = await client.req(`/api/projects/${project.id}`, { method: 'PATCH', body: { name: 'Store API v2', branch: 'develop' } });
  assert.equal(patched.json.name, 'Store API v2');
  assert.equal(patched.json.branch, 'develop');

  const overview = await client.req(`/api/projects/${project.id}/overview`);
  assert.equal(overview.status, 200);
  assert.equal(overview.json.findings.open, 0);
  assert.equal(overview.json.errors.unresolved, 0);
  assert.equal(overview.json.project.id, project.id);

  const del = await client.req(`/api/projects/${other.id}`, { method: 'DELETE' });
  assert.equal(del.status, 200);
  assert.equal((await client.req(`/api/projects/${other.id}`)).status, 404);
});

test('sentry store and envelope ingest authenticate, queue and deduplicate events', async () => {
  const client = new Client();
  await setupAdmin(client);
  const project = await createProject(client);
  const key = project.publicKey;
  const pid = project.publicId;
  const eventId = '9f2c1ab4e7b04d0fa5c3a1b2c3d4e5f6';

  const event = (id: string, value: string) => ({
    event_id: id,
    timestamp: 1734000000,
    release: 'store-api@1.4.0+6a1f2c9',
    environment: 'production',
    level: 'error',
    exception: { values: [{ type: 'TypeError', value, stacktrace: { frames: [{ filename: 'src/checkout.ts', function: 'checkout', lineno: 42, in_app: true }] } }] },
    user: { id: 'u1' },
  });

  // store endpoint with query key
  const stored = await client.req(`/api/${pid}/store/?sentry_key=${key}`, { body: event(eventId, 'boom') });
  assert.equal(stored.status, 200);
  assert.equal(stored.json.id, '9f2c1ab4-e7b0-4d0f-a5c3-a1b2c3d4e5f6');

  // duplicate delivery does not add a second event row or job
  const duplicate = await client.req(`/api/${pid}/store/?sentry_key=${key}`, { body: event(eventId, 'boom') });
  assert.equal(duplicate.status, 200);
  assert.equal((await pool.query(`select count(*)::int as n from error_events`)).rows[0].n, 1);
  assert.equal((await pool.query(`select count(*)::int as n from jobs where queue = 'event.group'`)).rows[0].n, 1);

  // wrong key
  const wrongKey = await client.req(`/api/${pid}/store/?sentry_key=deadbeef`, { body: event(eventId, 'boom') });
  assert.equal(wrongKey.status, 401);
  assert.ok(wrongKey.headers.get('x-sentry-error'));

  // missing auth
  const noAuth = await client.req(`/api/${pid}/store/`, { body: event(eventId, 'boom') });
  assert.equal(noAuth.status, 401);

  // unknown project
  const unknown = await client.req(`/api/9999/store/?sentry_key=${key}`, { body: event(eventId, 'boom') });
  assert.equal(unknown.status, 404);

  // envelope with gzip and X-Sentry-Auth header, containing an event and a session item
  const secondId = '11112222333344445555666677778888';
  const envelope = [
    JSON.stringify({ event_id: secondId, sent_at: new Date().toISOString() }),
    JSON.stringify({ type: 'session' }),
    JSON.stringify({ sid: 'abc' }),
    JSON.stringify({ type: 'event', length: JSON.stringify(event(secondId, 'second')).length }),
    JSON.stringify(event(secondId, 'second')),
  ].join('\n');
  const compressed = gzipSync(Buffer.from(envelope));
  const enveloped = await client.req(`/api/${pid}/envelope/`, {
    rawBody: compressed,
    headers: {
      'content-type': 'application/x-sentry-envelope',
      'content-encoding': 'gzip',
      'x-sentry-auth': `Sentry sentry_version=7, sentry_client=evenfall-test/1.0, sentry_key=${key}`,
    },
  });
  assert.equal(enveloped.status, 200, enveloped.text);
  assert.equal(enveloped.json.id, '11112222-3333-4444-5555-666677778888');
  assert.equal((await pool.query(`select count(*)::int as n from error_events`)).rows[0].n, 2);
  const row = (await pool.query(`select release, environment from error_events where event_id = $1`, ['11112222-3333-4444-5555-666677778888'])).rows[0];
  assert.equal(row.release, 'store-api@1.4.0+6a1f2c9');
  assert.equal(row.environment, 'production');

  // preflight cors
  const preflight = await client.req(`/api/${pid}/envelope/`, { method: 'OPTIONS' });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*');

  // invalid gzip
  const badGzip = await client.req(`/api/${pid}/envelope/`, {
    rawBody: new Uint8Array([1, 2, 3]),
    headers: { 'x-sentry-auth': `Sentry sentry_key=${key}`, 'content-encoding': 'gzip' },
  });
  assert.equal(badGzip.status, 400);

  // payload limit
  const small = createApp({ pool, maxCompressedBytes: 10 });
  const big = await small.request(`http://localhost:8080/api/${pid}/store/?sentry_key=${key}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(event('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'x'.repeat(200))),
  });
  assert.equal(big.status, 413);
});

test('findings, ignores, issue correlation and settings endpoints', async () => {
  const client = new Client();
  await setupAdmin(client);
  const project = await createProject(client);
  const gitTarget = (await pool.query(`select id from scan_targets where project_id = $1 and kind = 'git' and is_default`, [project.id])).rows[0];
  const findingRes = await pool.query(
    `insert into findings (project_id, target_id, fingerprint, category, scanner, rule_id, severity, title, file_path, line, status)
     values ($1, $2, 'fp-secret', 'secret', 'gitleaks', 'aws-access-token', 'critical', 'AWS key', 'src/config.ts', 3, 'open'),
            ($1, $2, 'fp-sast', 'sast', 'semgrep', 'evenfall.js-sql-concat', 'high', 'SQL concat', 'src/checkout.ts', 7, 'open')
     returning id`,
    [project.id, gitTarget.id],
  );
  const secretId = findingRes.rows[0].id;
  const sastId = findingRes.rows[1].id;

  const list = await client.req(`/api/projects/${project.id}/findings`);
  assert.equal(list.json.findings.length, 2);
  assert.equal(list.json.findings[0].severity, 'critical', 'ordered by severity');
  const filtered = await client.req(`/api/projects/${project.id}/findings?severity=high&category=sast`);
  assert.equal(filtered.json.findings.length, 1);
  assert.equal(filtered.json.findings[0].id, sastId);
  const search = await client.req(`/api/projects/${project.id}/findings?q=checkout`);
  assert.equal(search.json.findings.length, 1);

  // ignore by rule and path, then remove the rule
  const rule = await client.req(`/api/projects/${project.id}/finding-ignores`, {
    body: { ruleId: 'evenfall.js-sql-concat', pathGlob: 'src/*.ts', reason: 'reviewed, generated query', expiresAt: new Date(Date.now() + 86400000).toISOString() },
  });
  assert.equal(rule.status, 201);
  const afterIgnore = await client.req(`/api/findings/${sastId}`);
  assert.equal(afterIgnore.json.finding.status, 'ignored');
  assert.equal(afterIgnore.json.finding.ignoreReason, 'reviewed, generated query');
  assert.equal(afterIgnore.json.ignores.length, 1);

  const unignore = await client.req(`/api/findings/${sastId}/unignore`, { body: {} });
  assert.equal(unignore.json.status, 'open');
  const ignoreManual = await client.req(`/api/findings/${secretId}/ignore`, { body: { reason: 'test key, rotating', until: new Date(Date.now() + 3600000).toISOString() } });
  assert.equal(ignoreManual.json.status, 'ignored');
  assert.equal((await client.req(`/api/findings/${secretId}`)).json.finding.ignoreReason, 'test key, rotating');
  await client.req(`/api/finding-ignores/${rule.json.id}`, { method: 'DELETE' });

  // an error issue whose frames mention checkout.ts correlates with the sast finding
  const proj = await pool.query(`update projects set slug = $2 where id = $1 returning slug`, [project.id, 'store-api']);
  assert.equal(proj.rows[0].slug, 'store-api');
  const issue = await pool.query(
    `insert into error_issues (project_id, fingerprint, title, culprit, status, event_count, release_last, files)
     values ($1, 'fp-issue', 'TypeError: boom', 'checkout (src/checkout.ts)', 'unresolved', 3, 'store-api@1.4.0+aaaaaaa', '["src/checkout.ts"]'::jsonb) returning id`,
    [project.id],
  );
  const detail = await client.req(`/api/findings/${sastId}`);
  assert.equal(detail.json.relatedIssues.length, 1);
  assert.equal(detail.json.relatedIssues[0].id, issue.rows[0].id);

  const issueList = await client.req(`/api/projects/${project.id}/issues?status=unresolved`);
  assert.equal(issueList.json.issues.length, 1);
  const patched = await client.req(`/api/issues/${issue.rows[0].id}`, { method: 'PATCH', body: { status: 'resolved' } });
  assert.equal(patched.json.status, 'resolved');

  // settings, alerts and tokens validation
  const settings = await client.req('/api/settings');
  assert.equal(settings.json.retentionDays, 30);
  const putSettings = await client.req('/api/settings', { method: 'PUT', body: { smtp: { host: 'smtp.example.com', port: 587, from: 'evenfall@example.com', user: 'u', pass: 'secret' }, retentionDays: 14 } });
  assert.equal(putSettings.status, 200);
  assert.equal(putSettings.json.smtp.passSet, true);
  assert.equal(putSettings.json.retentionDays, 14);
  const settingsAgain = await client.req('/api/settings');
  assert.equal(settingsAgain.json.smtp.host, 'smtp.example.com');
  assert.equal('pass' in settingsAgain.json.smtp, false, 'smtp password is never returned');

  const badAlert = await client.req('/api/alerts', { body: { name: 'hook', type: 'webhook', target: 'ftp://nope' } });
  assert.equal(badAlert.status, 400);
  const alert = await client.req('/api/alerts', { body: { name: 'hook', type: 'webhook', target: 'http://127.0.0.1:9999/hook', secret: 's3cret', events: ['issue.new'] } });
  assert.equal(alert.status, 201);
  assert.equal(alert.json.hasSecret, true);
  assert.equal(alert.json.events[0], 'issue.new');
  const alerts = await client.req('/api/alerts');
  assert.equal(alerts.json.alerts.length, 1);
  const testAlert = await client.req(`/api/alerts/${alert.json.id}/test`, { body: {} });
  assert.equal(testAlert.json.queued, true);
  const deliveries = await client.req('/api/alert-deliveries');
  assert.equal(deliveries.json.deliveries.length, 0);
  await client.req(`/api/alerts/${alert.json.id}`, { method: 'DELETE' });
  assert.equal((await client.req('/api/alerts')).json.alerts.length, 0);
});

test('image targets keep registry credentials write-only and enqueue target scans', async () => {
  const client = new Client();
  await setupAdmin(client);
  const project = await createProject(client);

  const targets = await client.req(`/api/projects/${project.id}/targets`);
  assert.equal(targets.status, 200);
  assert.equal(targets.json.targets.length, 1);
  assert.equal(targets.json.targets[0].kind, 'git');
  assert.equal(targets.json.targets[0].isDefault, true);

  const invalid = await client.req(`/api/projects/${project.id}/targets`, { body: { imageRef: 'nginx@sha256:not-a-digest' } });
  assert.equal(invalid.status, 400);

  const created = await client.req(`/api/projects/${project.id}/targets`, {
    body: { imageRef: 'ghcr.io/acme/app:1.2', name: 'app', registryUsername: 'robot', registryToken: 'registry-secret-value' },
  });
  assert.equal(created.status, 201, created.text);
  assert.equal(created.json.kind, 'image');
  assert.equal(created.json.imageRef, 'ghcr.io/acme/app');
  assert.equal(created.json.selectorKind, 'tag');
  assert.equal(created.json.selectorValue, '1.2');
  assert.equal(created.json.hasRegistryToken, true);
  assert.equal(created.json.registryUsername, 'robot');
  assert.equal(created.text.includes('registry-secret-value'), false);
  assert.equal('registryToken' in created.json, false);
  const stored = (await pool.query(`select registry_token from scan_targets where id = $1`, [created.json.id])).rows[0].registry_token;
  assert.match(stored, /^enc:v2:default:/);
  assert.equal(stored.includes('registry-secret-value'), false);

  const duplicate = await client.req(`/api/projects/${project.id}/targets`, { body: { imageRef: 'ghcr.io/acme/app:1.2', name: 'app' } });
  assert.equal(duplicate.status, 409);

  const patched = await client.req(`/api/targets/${created.json.id}`, { method: 'PATCH', body: { imageRef: 'ghcr.io/acme/app:1.3' } });
  assert.equal(patched.status, 200);
  assert.equal(patched.json.selectorValue, '1.3');
  assert.equal(patched.json.hasRegistryToken, true);

  const scan = await client.req(`/api/projects/${project.id}/scans`, { body: { targetId: created.json.id } });
  assert.equal(scan.status, 201);
  assert.equal(scan.json.targetId, created.json.id);
  assert.equal((await pool.query(`select target_id from scans where id = $1`, [scan.json.id])).rows[0].target_id, created.json.id);

  const gitTarget = targets.json.targets.find((t: any) => t.kind === 'git');
  const noDelete = await client.req(`/api/targets/${gitTarget.id}`, { method: 'DELETE' });
  assert.equal(noDelete.status, 400);

  const deleted = await client.req(`/api/targets/${created.json.id}`, { method: 'DELETE' });
  assert.equal(deleted.status, 200);
  assert.equal((await pool.query(`select count(*)::int as n from findings where target_id = $1`, [created.json.id])).rows[0].n, 0);
  assert.equal((await pool.query(`select count(*)::int as n from scans where target_id = $1`, [created.json.id])).rows[0].n, 0);
});

test('project DSN and ingest base follow an HTTPS public URL', async () => {
  const client = new Client();
  await setupAdmin(client);
  const httpsApp = createApp({ pool, publicUrl: 'https://evenfall.example.com' });
  const res = await httpsApp.request('http://localhost:8080/api/projects', {
    method: 'POST',
    headers: { cookie: client.cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'TLS App', repoUrl: 'local:///tmp/evenfall-tls' }),
  });
  assert.equal(res.status, 201);
  const body = (await res.json()) as any;
  assert.match(body.dsn, /^https:\/\/[0-9a-f]{32}@evenfall\.example\.com\/\d+$/);
  assert.equal(body.ingestBase, `https://evenfall.example.com/api/${body.publicId}`);
});

test('gate endpoint validates commit, fail-on and target configuration', async () => {
  const client = new Client();
  await setupAdmin(client);
  const project = await createProject(client, 'gate-api');
  assert.equal((await client.req(`/api/projects/${project.id}/gate`, { body: { commit: 'nope' } })).status, 400);
  assert.equal((await client.req(`/api/projects/${project.id}/gate`, { body: { commit: 'a'.repeat(40), failOn: 'new:urgent' } })).status, 400);
  assert.equal((await client.req('/api/projects/missing/gate', { body: { commit: 'a'.repeat(40) } })).status, 404);
});

test('team roles, single-use invites, last owner protection and audit', async () => {
  const owner = new Client();
  const ownerUser = await setupAdmin(owner);
  const project = await createProject(owner, 'team-api');
  const team = await owner.req('/api/team');
  assert.equal(team.status, 200);
  assert.equal(team.json.members[0].role, 'owner');
  assert.ok(team.json.audit.some((a: any) => a.action === 'auth.setup'));

  assert.equal((await owner.req(`/api/team/members/${ownerUser.id}/role`, { method: 'PATCH', body: { role: 'viewer' } })).status, 409);
  assert.equal((await owner.req(`/api/team/members/${ownerUser.id}`, { method: 'DELETE' })).status, 409);
  assert.equal((await owner.req('/api/team/invitations', { body: { role: 'owner' } })).status, 400);

  const viewerInvite = await owner.req('/api/team/invitations', { body: { role: 'viewer', emailLabel: 'viewer@example.com', expiresInHours: 24 } });
  assert.equal(viewerInvite.status, 201);
  assert.match(viewerInvite.json.token, /^evi_/);
  assert.match(viewerInvite.json.inviteUrl, /#\/invite\/evi_/);
  const lookup = await new Client().req(`/api/invitations/${viewerInvite.json.token}`);
  assert.equal(lookup.status, 200);
  assert.equal(lookup.json.role, 'viewer');
  assert.equal(lookup.json.emailLabel, 'viewer@example.com');

  const viewer = new Client();
  assert.equal((await viewer.req(`/api/invitations/${viewerInvite.json.token}/accept`, { body: { name: 'Viewer', email: 'wrong@example.com', password: 'password123' } })).status, 400);
  const accepted = await viewer.req(`/api/invitations/${viewerInvite.json.token}/accept`, { body: { name: 'Viewer', email: 'viewer@example.com', password: 'password123' } });
  assert.equal(accepted.status, 201);
  assert.equal(accepted.json.user.role, 'viewer');
  assert.equal(accepted.json.user.name, 'Viewer');
  assert.equal((await viewer.req(`/api/invitations/${viewerInvite.json.token}/accept`, { body: { name: 'Again', email: 'viewer2@example.com', password: 'password123' } })).status, 410);
  assert.equal((await viewer.req('/api/projects')).status, 200);
  assert.equal((await viewer.req('/api/team')).status, 200);
  assert.equal((await viewer.req('/api/projects', { body: { name: 'Nope' } })).status, 403);
  assert.equal((await viewer.req(`/api/projects/${project.id}/scans`, { body: {} })).status, 403);
  assert.equal((await viewer.req(`/api/projects/${project.id}/targets`, { body: { imageRef: 'nginx:1.25' } })).status, 403);
  assert.equal((await viewer.req(`/api/projects/${project.id}/gate-policy`, { method: 'PATCH', body: { failOn: 'none' } })).status, 403);
  assert.equal((await viewer.req('/api/settings', { method: 'PUT', body: { retentionDays: 10 } })).status, 403);
  assert.equal((await viewer.req('/api/tokens')).status, 403);
  assert.equal((await viewer.req('/api/team/invitations', { body: { role: 'viewer' } })).status, 403);

  const maintainerInvite = await owner.req('/api/team/invitations', { body: { role: 'maintainer', expiresInHours: 24 } });
  const maintainer = new Client();
  const acceptedMaint = await maintainer.req(`/api/invitations/${maintainerInvite.json.token}/accept`, { body: { name: 'Maint', email: 'maint@example.com', password: 'password123' } });
  assert.equal(acceptedMaint.status, 201);
  assert.equal(acceptedMaint.json.user.role, 'maintainer');
  assert.equal((await maintainer.req('/api/projects', { body: { name: 'Maint Project', repoUrl: 'local:///tmp/maint' } })).status, 201);
  assert.equal((await maintainer.req(`/api/projects/${project.id}/targets`, { body: { imageRef: 'nginx:1.25' } })).status, 201);
  assert.equal((await maintainer.req(`/api/projects/${project.id}/gate-policy`, { method: 'PATCH', body: { failOn: 'none' } })).status, 403);
  assert.equal((await maintainer.req('/api/settings', { method: 'PUT', body: { retentionDays: 10 } })).status, 403);
  assert.equal((await maintainer.req('/api/tokens', { body: { name: 'nope' } })).status, 403);
  assert.equal((await maintainer.req(`/api/projects/${project.id}`, { method: 'DELETE' })).status, 403);
  assert.equal((await maintainer.req('/api/team/invitations', { body: { role: 'viewer' } })).status, 403);

  const promote = await owner.req(`/api/team/members/${acceptedMaint.json.user.id}/role`, { method: 'PATCH', body: { role: 'owner' } });
  assert.equal(promote.status, 200);
  assert.equal((await maintainer.req('/api/auth/me')).json.user.role, 'owner');
  const demoteSelf = await owner.req(`/api/team/members/${ownerUser.id}/role`, { method: 'PATCH', body: { role: 'viewer' } });
  assert.equal(demoteSelf.status, 200);
  assert.equal((await owner.req('/api/auth/me')).json.user.role, 'viewer');
  assert.equal((await owner.req('/api/team/invitations', { body: { role: 'viewer' } })).status, 403);

  const revokedInvite = await maintainer.req('/api/team/invitations', { body: { role: 'viewer', expiresInHours: 24 } });
  assert.equal((await maintainer.req(`/api/team/invitations/${revokedInvite.json.id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await new Client().req(`/api/invitations/${revokedInvite.json.token}`)).status, 410);

  const expiredInvite = await maintainer.req('/api/team/invitations', { body: { role: 'viewer', expiresInHours: 24 } });
  await pool.query(`update invitations set expires_at = now() - interval '1 minute' where id = $1`, [expiredInvite.json.id]);
  assert.equal((await new Client().req(`/api/invitations/${expiredInvite.json.token}`)).status, 410);

  const removeViewer = await maintainer.req(`/api/team/members/${accepted.json.user.id}`, { method: 'DELETE' });
  assert.equal(removeViewer.status, 200);
  const finalTeam = await maintainer.req('/api/team');
  assert.ok(finalTeam.json.audit.some((a: any) => a.action === 'invite.accepted'));
  assert.ok(finalTeam.json.audit.some((a: any) => a.action === 'member.role_changed'));
  assert.ok(finalTeam.json.audit.some((a: any) => a.action === 'member.removed'));
  assert.ok(!JSON.stringify(finalTeam.json).includes('password'));
});

test('repository tokens and SMTP passwords encrypt at rest, stay write-only and migrate legacy rows', async () => {
  const client = new Client();
  await setupAdmin(client);
  const project = await client.req('/api/projects', {
    body: { name: 'Secrets', repoUrl: 'local:///tmp/secrets', repoToken: 'repo-token-secret-value' },
  });
  assert.equal(project.status, 201);
  assert.equal(project.json.hasRepoToken, true);
  assert.ok(!project.text.includes('repo-token-secret-value'));
  const stored = await pool.query(`select t.repo_token from scan_targets t join projects p on p.id = t.project_id where p.id = $1 and t.is_default`, [project.json.id]);
  assert.match(stored.rows[0].repo_token, /^enc:v2:default:/);
  assert.ok(!stored.rows[0].repo_token.includes('repo-token-secret-value'));
  assert.equal(decryptSecret(stored.rows[0].repo_token), 'repo-token-secret-value');

  const keep = await client.req(`/api/projects/${project.json.id}`, { method: 'PATCH', body: { repoToken: '' } });
  assert.equal(keep.status, 200);
  assert.equal((await pool.query(`select repo_token from scan_targets where id = (select id from scan_targets where project_id = $1 and is_default)`, [project.json.id])).rows[0].repo_token, stored.rows[0].repo_token);

  const rotate = await client.req(`/api/projects/${project.json.id}`, { method: 'PATCH', body: { repoToken: 'rotated-repo-token' } });
  assert.equal(rotate.status, 200);
  const rotated = (await pool.query(`select repo_token from scan_targets where id = (select id from scan_targets where project_id = $1 and is_default)`, [project.json.id])).rows[0].repo_token;
  assert.notEqual(rotated, stored.rows[0].repo_token);
  assert.equal(decryptSecret(rotated), 'rotated-repo-token');

  const settings = await client.req('/api/settings', { method: 'PUT', body: { smtp: { host: 'smtp.example.com', port: 587, from: 'evenfall@example.com', user: 'u', pass: 'smtp-secret-value' } } });
  assert.equal(settings.status, 200);
  assert.equal(settings.json.smtp.passSet, true);
  assert.ok(!settings.text.includes('smtp-secret-value'));
  const smtpRow = await pool.query(`select value from settings where key = 'smtp'`);
  assert.match(smtpRow.rows[0].value.pass, /^enc:v2:default:/);
  assert.ok(!JSON.stringify(smtpRow.rows[0].value).includes('smtp-secret-value'));
  assert.equal(decryptSecret(smtpRow.rows[0].value.pass), 'smtp-secret-value');

  // A legacy plaintext value in both places is rewritten on boot, idempotently.
  await pool.query(`update scan_targets set repo_token = $2 where id = (select id from scan_targets where project_id = $1 and is_default)`, [project.json.id, 'legacy-plain-repo-token']);
  await pool.query(`update settings set value = jsonb_set(value, '{pass}', '"legacy-plain-smtp-pass"') where key = 'smtp'`);
  const first = await encryptStoredSecrets(pool);
  assert.ok(first.rewritten >= 2);
  const migratedRepo = (await pool.query(`select repo_token from scan_targets where id = (select id from scan_targets where project_id = $1 and is_default)`, [project.json.id])).rows[0].repo_token;
  const migratedSmtp = (await pool.query(`select value from settings where key = 'smtp'`)).rows[0].value.pass;
  assert.match(migratedRepo, /^enc:v2:default:/);
  assert.match(migratedSmtp, /^enc:v2:default:/);
  assert.equal(decryptSecret(migratedRepo), 'legacy-plain-repo-token');
  assert.equal(decryptSecret(migratedSmtp), 'legacy-plain-smtp-pass');
  assert.equal((await encryptStoredSecrets(pool)).rewritten, 0);
  await assert.rejects(() => encryptStoredSecrets(pool, { ...process.env, EVENFALL_SECRET_KEY: 'wrong-key' }), /secret migration failed/);
});

test('alert routes are owner-only and alert signing secrets encrypt at rest with legacy rewrite', async () => {
  const owner = new Client();
  await setupAdmin(owner);
  const inv = await owner.req('/api/team/invitations', { body: { role: 'viewer', emailLabel: 'alerts-viewer@example.com', expiresInHours: 24 } });
  const viewer = new Client();
  const accepted = await viewer.req(`/api/invitations/${inv.json.token}/accept`, { body: { name: 'Alerts Viewer', email: 'alerts-viewer@example.com', password: 'password123' } });
  assert.equal(accepted.status, 201);

  const created = await owner.req('/api/alerts', { body: { name: 'hook', type: 'webhook', target: 'https://example.com/hook', secret: 'alert-secret-value', events: ['issue.new'] } });
  assert.equal(created.status, 201, created.text);
  assert.equal(created.json.hasSecret, true);
  assert.ok(!created.text.includes('alert-secret-value'));
  const stored = (await pool.query(`select secret from alerts where id = $1`, [created.json.id])).rows[0].secret;
  assert.match(stored, /^enc:v2:default:/);
  assert.ok(!stored.includes('alert-secret-value'));
  assert.equal(decryptSecret(stored), 'alert-secret-value');

  assert.equal((await viewer.req('/api/alerts')).status, 403);
  assert.equal((await viewer.req('/api/alert-deliveries')).status, 403);
  assert.equal((await viewer.req(`/api/alerts/${created.json.id}/test`, { body: {} })).status, 403);
  assert.equal((await viewer.req(`/api/alerts/${created.json.id}`, { method: 'DELETE' })).status, 403);
  assert.equal((await owner.req('/api/alerts')).status, 200);
  assert.equal((await owner.req('/api/alert-deliveries')).status, 200);

  // Legacy plaintext secrets are rewritten on boot and a second run is a no-op.
  await pool.query(`update alerts set secret = 'legacy-alert-secret' where id = $1`, [created.json.id]);
  const first = await encryptStoredSecrets(pool);
  assert.equal(first.rewritten, 1);
  const rewritten = (await pool.query(`select secret from alerts where id = $1`, [created.json.id])).rows[0].secret;
  assert.match(rewritten, /^enc:v2:default:/);
  assert.equal(decryptSecret(rewritten), 'legacy-alert-secret');
  assert.equal((await encryptStoredSecrets(pool)).rewritten, 0);
});

test('gate policy, accountable exceptions and gate run detail', async () => {
  const client = new Client();
  const admin = await setupAdmin(client);
  const project = await createProject(client, 'gate-policy-api');
  assert.equal((await client.req(`/api/projects/${project.id}/gate-policy`)).json.failOn, 'new:high');
  const changed = await client.req(`/api/projects/${project.id}/gate-policy`, { method: 'PATCH', body: { failOn: 'new:medium' } });
  assert.equal(changed.status, 200);
  assert.equal(changed.json.failOn, 'new:medium');
  assert.equal((await client.req(`/api/projects/${project.id}/gate-policy`)).json.failOn, 'new:medium');
  assert.equal((await client.req(`/api/projects/${project.id}/gate-policy`, { method: 'PATCH', body: { failOn: 'new:urgent' } })).status, 400);
  assert.equal((await client.req(`/api/projects/${project.id}`)).json.gateFailOn, 'new:medium');

  const future = new Date(Date.now() + 10 * 86400000).toISOString();
  const created = await client.req(`/api/projects/${project.id}/finding-ignores`, {
    body: { ruleId: 'evenfall.js-sql-concat', pathGlob: 'src/legacy/*', reason: 'approved legacy query', expiresAt: future, ownerUserId: admin.id },
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.ownerUserId, admin.id);
  assert.equal(created.json.status, 'active');
  assert.equal(created.json.pathGlob, 'src/legacy/*');
  assert.equal((await client.req(`/api/projects/${project.id}/finding-ignores`, { body: { ruleId: 'r', reason: 'no expiry' } })).status, 400);
  assert.equal((await client.req(`/api/projects/${project.id}/finding-ignores`, { body: { ruleId: 'r', reason: 'past', expiresAt: new Date(Date.now() - 1000).toISOString() } })).status, 400);
  assert.equal((await client.req(`/api/projects/${project.id}/finding-ignores`, { body: { ruleId: 'r', reason: 'too long', expiresAt: new Date(Date.now() + 200 * 86400000).toISOString() } })).status, 400);
  assert.equal((await client.req(`/api/projects/${project.id}/finding-ignores`, { body: { ruleId: 'r', reason: 'bad owner', expiresAt: future, ownerUserId: '00000000-0000-4000-8000-000000000000' } })).status, 400);
  await pool.query(`update finding_ignores set expires_at = now() - interval '1 minute' where id = $1`, [created.json.id]);
  const list = await client.req(`/api/projects/${project.id}/finding-ignores`);
  assert.equal(list.json.ignores[0].status, 'expired');

  const targetId = (await pool.query(`select id from scan_targets where project_id = $1 and is_default`, [project.id])).rows[0].id;
  const gateJson = { passed: false, failOn: 'new:medium', threshold: 'medium', counts: { new: 1, regressed: 0, blocking: 1 }, findings: [{ fingerprint: 'f', transition: 'new', severity: 'high', ruleId: 'R1', title: 'Blocked thing', category: 'sast', filePath: 'src/a.ts', blocking: true }] };
  const scanRow = await pool.query(
    `insert into scans (project_id, target_id, trigger, status, commit_sha, fail_on, gate, summary, started_at, finished_at)
     values ($1, $2, 'ci', 'done', 'abcdef1234567890abcdef1234567890abcdef12', 'new:medium', $3, $4, now() - interval '30 seconds', now()) returning id`,
    [project.id, targetId, JSON.stringify(gateJson), JSON.stringify({ total: 1, new: 1, fixed: 0, regressed: 0, ignored: 0 })],
  );
  const detail = await client.req(`/api/scans/${scanRow.rows[0].id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.json.gate.passed, false);
  assert.equal(detail.json.gate.findings[0].ruleId, 'R1');
  assert.equal(detail.json.exceptions[0].status, 'expired');
  assert.equal(detail.json.exceptions[0].ownerUserId, admin.id);
});

test('project-scoped access restricts visibility, enforces effective roles and keeps grants dormant in workspace mode', async () => {
  const owner = new Client();
  const ownerUser = await setupAdmin(owner);
  const projectA = await createProject(owner, 'alpha-api');
  const projectB = await createProject(owner, 'beta-api');

  async function inviteUser(role: 'viewer' | 'maintainer', email: string, name: string) {
    const inv = await owner.req('/api/team/invitations', { body: { role, emailLabel: email, expiresInHours: 24 } });
    assert.equal(inv.status, 201, inv.text);
    const client = new Client();
    const accepted = await client.req(`/api/invitations/${inv.json.token}/accept`, { body: { name, email, password: 'password123' } });
    assert.equal(accepted.status, 201, accepted.text);
    return { client, user: accepted.json.user };
  }

  const grantedMaint = await inviteUser('viewer', 'granted-maint@example.com', 'Granted Maint');
  const grantedViewer = await inviteUser('viewer', 'granted-viewer@example.com', 'Granted Viewer');
  const ungrantedMaint = await inviteUser('maintainer', 'ungranted-maint@example.com', 'Ungranted Maint');

  // Workspace mode is the 0.3 default and keeps every project visible.
  const before = await ungrantedMaint.client.req('/api/projects');
  assert.ok(before.json.projects.some((p: any) => p.id === projectA.id));
  assert.equal((await owner.req(`/api/projects/${projectA.id}/members`)).json.mode, 'workspace');

  const restricted = await owner.req(`/api/projects/${projectA.id}/access`, { method: 'PATCH', body: { mode: 'restricted' } });
  assert.equal(restricted.status, 200);
  assert.equal(restricted.json.mode, 'restricted');
  assert.equal(restricted.json.owners[0].id, ownerUser.id);

  assert.equal((await owner.req(`/api/projects/${projectA.id}/members`, { body: { email: 'granted-maint@example.com', role: 'maintainer' } })).status, 201);
  assert.equal((await owner.req(`/api/projects/${projectA.id}/members`, { body: { email: 'granted-viewer@example.com', role: 'viewer' } })).status, 201);
  assert.equal((await owner.req(`/api/projects/${projectA.id}/members`, { body: { email: 'missing@example.com', role: 'viewer' } })).status, 404);
  assert.equal((await owner.req(`/api/projects/${projectA.id}/members`, { body: { email: 'admin@example.com', role: 'viewer' } })).status, 409);
  assert.equal((await owner.req(`/api/projects/${projectA.id}/members`, { body: { email: 'granted-viewer@example.com', role: 'owner' } })).status, 400);

  // Ungranted workspace maintainer loses the restricted project entirely, including direct resources.
  const ungrantedList = await ungrantedMaint.client.req('/api/projects');
  assert.ok(!ungrantedList.json.projects.some((p: any) => p.id === projectA.id));
  assert.ok(ungrantedList.json.projects.some((p: any) => p.id === projectB.id));
  for (const path of ['', '/overview', '/findings', '/targets', '/scans', '/issues', '/gate-policy', '/members', '/finding-ignores']) {
    assert.equal((await ungrantedMaint.client.req(`/api/projects/${projectA.id}${path}`)).status, 404, `404 for hidden ${path || 'project'}`);
  }
  assert.equal((await ungrantedMaint.client.req(`/api/projects/${projectA.id}/scans`, { body: {} })).status, 404);
  assert.equal((await ungrantedMaint.client.req(`/api/projects/${projectA.id}/targets`, { body: { imageRef: 'nginx:1.25' } })).status, 404);

  // Granted viewer sees the project read-only.
  const viewerProjects = await grantedViewer.client.req('/api/projects');
  assert.equal(viewerProjects.json.projects.find((p: any) => p.id === projectA.id).effectiveRole, 'viewer');
  const viewerProject = await grantedViewer.client.req(`/api/projects/${projectA.id}`);
  assert.equal(viewerProject.status, 200);
  assert.equal(viewerProject.json.effectiveRole, 'viewer');
  assert.equal((await grantedViewer.client.req(`/api/projects/${projectA.id}/members`)).status, 200);
  assert.equal((await grantedViewer.client.req(`/api/projects/${projectA.id}/members`, { body: { email: 'granted-viewer@example.com', role: 'maintainer' } })).status, 403);
  assert.equal((await grantedViewer.client.req(`/api/projects/${projectA.id}/access`, { method: 'PATCH', body: { mode: 'workspace' } })).status, 403);
  assert.equal((await grantedViewer.client.req(`/api/projects/${projectA.id}/scans`, { body: {} })).status, 403);
  assert.equal((await grantedViewer.client.req(`/api/projects/${projectA.id}/gate-policy`, { method: 'PATCH', body: { failOn: 'none' } })).status, 403);

  // A workspace viewer granted maintainer operates this project only, not access or gate policy.
  const grantedProject = await grantedMaint.client.req(`/api/projects/${projectA.id}`);
  assert.equal(grantedProject.json.effectiveRole, 'maintainer');
  assert.equal((await grantedMaint.client.req(`/api/projects/${projectA.id}/targets`, { body: { imageRef: 'nginx:1.25', name: 'web' } })).status, 201);
  assert.equal((await grantedMaint.client.req(`/api/projects/${projectA.id}/scans`, { body: {} })).status, 201);
  assert.equal((await grantedMaint.client.req(`/api/projects/${projectA.id}/members`, { body: { email: 'granted-viewer@example.com', role: 'maintainer' } })).status, 403);
  assert.equal((await grantedMaint.client.req(`/api/projects/${projectA.id}/access`, { method: 'PATCH', body: { mode: 'workspace' } })).status, 403);
  assert.equal((await grantedMaint.client.req(`/api/projects/${projectA.id}/gate-policy`, { method: 'PATCH', body: { failOn: 'none' } })).status, 403);
  assert.equal((await grantedMaint.client.req(`/api/projects/${projectA.id}`, { method: 'DELETE' })).status, 403);

  // Hidden finding detail returns 404, not a 403 leak.
  const targetId = (await pool.query(`select id from scan_targets where project_id = $1 and is_default`, [projectA.id])).rows[0].id;
  const finding = await pool.query(
    `insert into findings (project_id, target_id, fingerprint, category, scanner, rule_id, severity, title, status)
     values ($1, $2, 'fp-access', 'sast', 'semgrep', 'R1', 'high', 'Hidden finding', 'open') returning id`,
    [projectA.id, targetId],
  );
  assert.equal((await ungrantedMaint.client.req(`/api/findings/${finding.rows[0].id}`)).status, 404);
  assert.equal((await ungrantedMaint.client.req(`/api/findings/${finding.rows[0].id}/ignore`, { body: { reason: 'nope' } })).status, 404);
  assert.equal((await grantedViewer.client.req(`/api/findings/${finding.rows[0].id}`)).status, 200);
  assert.equal((await grantedViewer.client.req(`/api/findings/${finding.rows[0].id}/ignore`, { body: { reason: 'nope' } })).status, 403);

  // Project-scoped API tokens keep service access even when sessions are restricted.
  const token = await owner.req('/api/tokens', { body: { name: 'ci', projectId: projectA.id } });
  const tokenScan = await ungrantedMaint.client.req(`/api/projects/${projectA.id}/scans`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token.json.token}` },
    body: {},
  });
  assert.equal(tokenScan.status, 201);

  // Workspace mode restores global access; grants stay dormant and do not grant anything.
  const back = await owner.req(`/api/projects/${projectA.id}/access`, { method: 'PATCH', body: { mode: 'workspace' } });
  assert.equal(back.json.mode, 'workspace');
  assert.equal(back.json.grants.length, 2);
  assert.equal((await ungrantedMaint.client.req(`/api/projects/${projectA.id}`)).status, 200);
  assert.equal((await grantedViewer.client.req(`/api/projects/${projectA.id}/scans`, { body: {} })).status, 403, 'workspace viewer stays viewer while grants are dormant');

  // Restricting again activates the stored grants, then revocation removes one and is idempotent.
  await owner.req(`/api/projects/${projectA.id}/access`, { method: 'PATCH', body: { mode: 'restricted' } });
  assert.equal((await grantedViewer.client.req(`/api/projects/${projectA.id}`)).status, 200);
  assert.equal((await owner.req(`/api/projects/${projectA.id}/members/${grantedViewer.user.id}`, { method: 'DELETE' })).status, 204);
  assert.equal((await owner.req(`/api/projects/${projectA.id}/members/${grantedViewer.user.id}`, { method: 'DELETE' })).status, 204);
  assert.equal((await grantedViewer.client.req(`/api/projects/${projectA.id}`)).status, 404);
  assert.equal((await owner.req(`/api/projects/${projectA.id}/members/${ownerUser.id}`, { method: 'DELETE' })).status, 409);
  assert.equal((await owner.req(`/api/projects/${projectA.id}/members/${ownerUser.id}`, { method: 'PATCH', body: { role: 'viewer' } })).status, 409);
  const promote = await owner.req(`/api/projects/${projectA.id}/members/${grantedMaint.user.id}`, { method: 'PATCH', body: { role: 'viewer' } });
  assert.equal(promote.status, 200);
  assert.equal(promote.json.grants.find((g: any) => g.email === 'granted-maint@example.com').role, 'viewer');
  const team = await owner.req('/api/team');
  assert.ok(team.json.audit.some((a: any) => a.action === 'project.access_mode_changed'));
  assert.ok(team.json.audit.some((a: any) => a.action === 'project.member_granted'));
  assert.ok(team.json.audit.some((a: any) => a.action === 'project.member_changed'));
  assert.ok(team.json.audit.some((a: any) => a.action === 'project.member_revoked'));
});

test('image gate API validates digest, image target and missing baseline without starting a scan', async () => {
  const owner = new Client();
  await setupAdmin(owner);
  const project = await createProject(owner, 'image-gate-api');
  const target = await owner.req(`/api/projects/${project.id}/targets`, { body: { imageRef: 'nginx:1.25', name: 'web' } });
  assert.equal(target.status, 201);
  const digest = 'sha256:' + 'a'.repeat(64);
  assert.equal((await owner.req(`/api/projects/${project.id}/gate`, { body: { targetId: target.json.id, digest: 'sha256:short' } })).status, 400);
  assert.equal((await owner.req(`/api/projects/${project.id}/gate`, { body: { targetId: target.json.id, digest: 'sha256:' + 'A'.repeat(64) } })).status, 400);
  assert.equal((await owner.req(`/api/projects/${project.id}/gate`, { body: { targetId: target.json.id } })).status, 400);
  assert.equal((await owner.req(`/api/projects/${project.id}/gate`, { body: { targetId: '00000000-0000-4000-8000-000000000000', digest } })).status, 404);
  const noBaseline = await owner.req(`/api/projects/${project.id}/gate`, { body: { targetId: target.json.id, digest } });
  assert.equal(noBaseline.status, 409);
  assert.equal(noBaseline.json.error, 'image target has no baseline scan');
  assert.equal((await pool.query(`select count(*)::int as n from scans where project_id = $1`, [project.id])).rows[0].n, 0);
  assert.equal((await pool.query(`select count(*)::int as n from findings where project_id = $1`, [project.id])).rows[0].n, 0);
});

test('v1 API alias, OpenAPI, Slack/Discord channel secrets, event replay idempotency and token expiry', async () => {
  const owner = new Client();
  await setupAdmin(owner);
  const project = await createProject(owner, 'automation-api');

  // v1 is the contract surface and /api remains working.
  const v1Info = await owner.req('/api/v1');
  assert.equal(v1Info.status, 200);
  assert.equal(v1Info.json.version, 'v1');
  const spec = await owner.req('/api/v1/openapi.json');
  assert.equal(spec.status, 200);
  assert.equal(spec.json.openapi, '3.1.0');
  assert.ok(spec.json.paths['/api/v1/events/{id}/replay']);
  const meLegacy = await owner.req('/api/auth/me');
  const meV1 = await owner.req('/api/v1/auth/me');
  assert.equal(meV1.status, 200);
  assert.deepEqual(meV1.json, meLegacy.json);

  const slackUrl = 'http://127.0.0.1:9999/services/slack-secret-token';
  const discordUrl = 'http://127.0.0.1:9999/api/webhooks/discord-secret-token';
  const slack = await owner.req('/api/v1/alerts', { body: { name: 'slack', type: 'slack', target: slackUrl, events: ['issue.new'] } });
  assert.equal(slack.status, 201, slack.text);
  assert.equal(slack.json.target, '');
  assert.equal(slack.json.hasTarget, true);
  assert.equal(slack.text.includes('slack-secret-token'), false);
  const slackStored = (await pool.query(`select target from alerts where id = $1`, [slack.json.id])).rows[0].target;
  assert.match(slackStored, /^enc:v2:/);
  assert.equal(decryptSecret(slackStored), slackUrl);
  const discord = await owner.req('/api/v1/alerts', { body: { name: 'discord', type: 'discord', target: discordUrl, events: ['issue.new'] } });
  assert.equal(discord.status, 201);
  assert.equal(discord.text.includes('discord-secret-token'), false);
  const discordStored = (await pool.query(`select target from alerts where id = $1`, [discord.json.id])).rows[0].target;
  assert.match(discordStored, /^enc:v2:/);
  const webhook = await owner.req('/api/alerts', { body: { name: 'hook', type: 'webhook', target: 'https://example.com/hook', events: ['issue.new'] } });
  assert.equal(webhook.status, 201);

  const inserted = await pool.query(
    `insert into outbound_events (project_id, event_type, subject, body) values ($1, 'issue.new', 'Replay me', '{"type":"issue.new","title":"Crash"}'::jsonb) returning id`,
    [project.id],
  );
  const eventId = inserted.rows[0].id;
  const events = await owner.req('/api/v1/events');
  assert.equal(events.status, 200);
  assert.equal(events.json.events[0].id, eventId);
  assert.equal(events.json.events[0].version, 1);
  assert.equal((await owner.req(`/api/v1/events/${eventId}/replay`, { method: 'POST', body: {} })).status, 400);
  const replay = await owner.req(`/api/v1/events/${eventId}/replay`, { method: 'POST', headers: { 'idempotency-key': 'replay-1' }, body: {} });
  assert.equal(replay.status, 202, replay.text);
  assert.equal(replay.json.queued, 3);
  const duplicate = await owner.req(`/api/v1/events/${eventId}/replay`, { method: 'POST', headers: { 'idempotency-key': 'replay-1' }, body: {} });
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.json.duplicate, true);
  assert.equal(duplicate.json.queued, 3);
  const alertJobs = await pool.query(`select count(*)::int as n from jobs where queue = 'alert.send' and payload->>'eventId' = $1`, [eventId]);
  assert.equal(alertJobs.rows[0].n, 3, 'duplicate idempotency key enqueues no additional jobs');

  const { rows: [tokenRow] } = await pool.query(
    `insert into api_tokens (name, token_hash, project_id, expires_at) values ('expired', $1, $2, now() - interval '1 minute') returning id`,
    [(await pool.query(`select token_hash from api_tokens limit 1`)).rows[0]?.token_hash ?? 'unused', project.id],
  );
  assert.ok(tokenRow.id);
  const createdToken = await owner.req('/api/v1/tokens', { body: { name: 'expiring', projectId: project.id, expiresInDays: 1 } });
  assert.equal(createdToken.status, 201);
  assert.ok(createdToken.json.expiresAt);
  const badToken = await owner.req('/api/tokens', { body: { name: 'bad', expiresInDays: 0 } });
  assert.equal(badToken.status, 400);
  const expiredPlain = 'evt_expired-fixture-token-not-real';
  await pool.query(`update api_tokens set token_hash = $1 where id = $2`, [sha256Hex(expiredPlain), tokenRow.id]);
  assert.equal((await owner.req(`/api/projects/${project.id}/scans`, { method: 'POST', headers: { authorization: `Bearer ${expiredPlain}` } })).status, 401);
  assert.equal((await owner.req(`/api/projects/${project.id}/scans`, { method: 'POST', headers: { authorization: `Bearer ${createdToken.json.token}` } })).status, 201);
  const listed = await owner.req('/api/tokens');
  assert.ok(listed.json.tokens.some((t: any) => t.id === createdToken.json.id && t.expiresAt));
});

test('github routes return 503 with github app not configured when env is absent', async () => {
  const saved = { ...process.env };
  for (const key of ['GITHUB_APP_ID', 'GITHUB_APP_PRIVATE_KEY', 'GITHUB_APP_SLUG', 'GITHUB_WEBHOOK_SECRET', 'GITHUB_API_BASE']) delete process.env[key];
  try {
    const owner = new Client();
    await setupAdmin(owner);
    const get = await owner.req('/api/github');
    assert.equal(get.status, 503);
    assert.equal(get.json.error, 'github app not configured');
    assert.equal((await owner.req('/api/github/installations/claim', { body: { installationId: '1', state: 'x' } })).status, 503);
    assert.equal((await owner.req('/api/webhooks/github', { method: 'POST', body: {} })).status, 503);
  } finally {
    for (const key of Object.keys(saved)) if (!(key in process.env)) process.env[key] = saved[key] as string;
  }
});
