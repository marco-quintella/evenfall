import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createPool, enqueue, migrate, resetDb } from '../../../packages/db/src/index.ts';
import { containerFingerprint, encryptSecret, finalizeDraft, type FindingInput } from '../../../packages/core/src/index.ts';
import { createWorker, enqueueScheduledScans, prune, runScheduledMaintenance } from '../src/worker.ts';

// Tests use temp-directory repos and loopback webhook targets; both are guarded in production.
process.env.EVENFALL_WEBHOOK_ALLOW_PRIVATE = '1';
process.env.EVENFALL_LOCAL_REPOS_ROOT = os.tmpdir();

const execFileP = promisify(execFile);
const url = process.env.DATABASE_URL ?? 'postgres://evenfall:evenfall@127.0.0.1:55432/evenfall';
const pool = createPool(url);
const FIXTURE = path.resolve(import.meta.dirname, '..', '..', '..', 'tests', 'fixtures', 'seed-repo');
const tempDirs: string[] = [];

after(async () => {
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true }).catch(() => {});
  await pool.end();
});

beforeEach(async () => {
  await migrate(pool);
  await resetDb(pool);
});

const TEST_PRIVATE_KEY = ['-----BEGIN ' + 'RSA PRIVATE KEY-----', 'EVENFALLTESTFIXTUREKEYNOTAREALSECRETEVENFALLTESTFIXTUREKEYNOTAREALSECRET', '-----END ' + 'RSA PRIVATE KEY-----'].join('\n') + '\n';
const TEST_AWS_KEY_LINE = `export const awsAccessKey = '${'AKIA' + 'Q3' + '7X2L9M4N6P8R1S5T'}';`;

async function makeRepo(mutate?: (dir: string) => Promise<void>): Promise<{ dir: string; commit: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'evenfall-repo-'));
  tempDirs.push(dir);
  await cp(FIXTURE, dir, { recursive: true });
  await writeFile(path.join(dir, 'src', 'deploy_key.pem'), TEST_PRIVATE_KEY);
  await writeFile(path.join(dir, 'src', 'config.ts'), `${TEST_AWS_KEY_LINE}\n\nexport const serviceName = 'checkout-api';\n`);
  if (mutate) await mutate(dir);
  const git = (args: string[]) => execFileP('git', args, { cwd: dir });
  await git(['init', '-q']);
  await git(['add', '-A']);
  await git(['-c', 'user.email=test@evenfall.io', '-c', 'user.name=evenfall', 'commit', '-qm', 'seed']);
  const { stdout } = await git(['rev-parse', 'HEAD']);
  return { dir, commit: stdout.trim() };
}

async function seedProjectWithScan(repoDir: string) {
  const projectRes = await pool.query(
    `insert into projects (name, slug) values ('store-api', 'store-api') returning *`,
  );
  const project = projectRes.rows[0];
  const targetRes = await pool.query(
    `insert into scan_targets (project_id, kind, name, repo_url, branch, is_default)
     values ($1, 'git', 'repository', $2, 'main', true) returning id`,
    [project.id, `local://${repoDir}`],
  );
  project.target_id = targetRes.rows[0].id;
  await pool.query(`insert into project_keys (project_id, public_key) values ($1, $2)`, [project.id, 'a'.repeat(32)]);
  return project;
}

async function queueScan(projectId: string): Promise<string> {
  const target = await pool.query(`select id from scan_targets where project_id = $1 and kind = 'git' and is_default`, [projectId]);
  const scan = await pool.query(`insert into scans (project_id, target_id, trigger) values ($1, $2, 'manual') returning id`, [projectId, target.rows[0].id]);
  await enqueue(pool, 'scan.run', { scanId: scan.rows[0].id });
  return scan.rows[0].id as string;
}

function makeEvent(id: string, message: string, release?: string) {
  return {
    event_id: id.replace(/-/g, ''),
    timestamp: 1734000000,
    release: release ?? 'store-api@1.4.0+6a1f2c9',
    environment: 'production',
    level: 'error',
    exception: {
      values: [
        {
          type: 'TypeError',
          value: message,
          stacktrace: {
            frames: [
              { filename: 'node_modules/express/lib/router.js', function: 'route', lineno: 8, in_app: false },
              { filename: `/home/ci/work/store-api/src/checkout.ts`, function: 'checkout', lineno: 42, in_app: true },
            ],
          },
        },
      ],
    },
    user: { id: 'u_1' },
  };
}

async function ingestEvent(projectId: string, event: ReturnType<typeof makeEvent>): Promise<string> {
  const uuid = `${event.event_id.slice(0, 8)}-${event.event_id.slice(8, 12)}-${event.event_id.slice(12, 16)}-${event.event_id.slice(16, 20)}-${event.event_id.slice(20)}`;
  const res = await pool.query(
    `insert into error_events (project_id, event_id, release, environment, payload) values ($1, $2, $3, $4, $5) returning id`,
    [projectId, uuid, event.release, event.environment, JSON.stringify(event)],
  );
  await enqueue(pool, 'event.group', { eventRowId: String(res.rows[0].id) });
  return String(res.rows[0].id);
}

async function startWebhook(handler: (req: any, body: string, res: http.ServerResponse) => void) {
  const received: Array<{ headers: http.IncomingHttpHeaders; body: string }> = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      received.push({ headers: req.headers, body });
      handler(req, body, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as net.AddressInfo;
  return {
    port: address.port,
    url: `http://127.0.0.1:${address.port}/hook`,
    received,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function startSmtpSink(): Promise<{ port: number; messages: string[]; close: () => Promise<void> }> {
  const messages: string[] = [];
  const server = net.createServer((socket) => {
    let buffer = '';
    let inData = false;
    let data = '';
    socket.write('220 evenfall-test ESMTP\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      while (true) {
        if (inData) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end === -1) return;
          data += buffer.slice(0, end);
          buffer = buffer.slice(end + 5);
          messages.push(data);
          data = '';
          inData = false;
          socket.write('250 OK queued\r\n');
          continue;
        }
        const idx = buffer.indexOf('\r\n');
        if (idx === -1) return;
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const upper = line.toUpperCase();
        if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
          socket.write('250-evenfall-test\r\n250 SIZE 1048576\r\n');
        } else if (upper.startsWith('MAIL FROM') || upper.startsWith('RCPT TO')) {
          socket.write('250 OK\r\n');
        } else if (upper.startsWith('DATA')) {
          inData = true;
          socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
        } else if (upper.startsWith('QUIT')) {
          socket.write('221 Bye\r\n');
          socket.end();
        } else {
          socket.write('250 OK\r\n');
        }
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as net.AddressInfo;
      resolve({ port: address.port, messages, close: () => new Promise((res) => server.close(() => res())) });
    });
  });
}

test('grouping collapses five equal crashes into one issue and never double counts a redelivery', async () => {
  const project = await seedProjectWithScan(FIXTURE);
  const log: string[] = [];
  const worker = createWorker({ pool, log: (l) => log.push(l) });
  const ids: string[] = [];
  for (let i = 0; i < 5; i++) {
    ids.push(await ingestEvent(project.id, makeEvent(`10000000000040008000${String(i).padStart(12, '0')}`, `Cannot read total for order ${1000 + i}`)));
  }
  assert.equal(await worker.drain(), 5);

  const issues = await pool.query(`select * from error_issues`);
  assert.equal(issues.rows.length, 1);
  const issue = issues.rows[0];
  assert.equal(issue.event_count, 5);
  assert.equal(issue.title, 'TypeError: Cannot read total for order 1004');
  assert.equal(issue.culprit, 'checkout (src/checkout.ts)');
  assert.deepEqual(issue.files, ['src/checkout.ts']);
  assert.equal(issue.release_last, 'store-api@1.4.0+6a1f2c9');

  // Reprocessing the same event row is a no-op for the counter.
  const { processEventGroup } = await import('../src/worker.ts');
  const dup = await processEventGroup(pool, ids[0]);
  assert.equal((dup as any).duplicate, true);
  assert.equal((await pool.query(`select event_count from error_issues`)).rows[0].event_count, 5);

  // A different crash site becomes its own issue.
  const other = makeEvent('20000000000040008000000000000001', 'Cannot read total for order 9');
  other.exception.values[0].stacktrace.frames[1].filename = '/home/ci/work/store-api/src/cart.ts';
  other.exception.values[0].stacktrace.frames[1].function = 'loadCart';
  await ingestEvent(project.id, other);
  assert.equal(await worker.drain(), 1);
  assert.equal((await pool.query(`select count(*)::int as n from error_issues`)).rows[0].n, 2);
  assert.equal(log.length, 0);
});

test('resolving an issue then receiving a new event reopens it and raises issue.regression', async () => {
  const project = await seedProjectWithScan(FIXTURE);
  const hook = await startWebhook((_req, _body, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  });
  try {
    await pool.query(
      `insert into alerts (project_id, name, type, target, events, secret) values ($1, 'hook', 'webhook', $2, $3, 's3cret')`,
      [project.id, hook.url, JSON.stringify(['issue.new', 'issue.regression'])],
    );
    const worker = createWorker({ pool, retryDelaysMs: [10] });
    await ingestEvent(project.id, makeEvent('30000000000040008000000000000001', 'first crash'));
    assert.equal(await worker.drain(), 2, 'event.group + alert.send');
    assert.equal(hook.received.length, 1);
    const first = hook.received[0];
    assert.equal(first.headers['x-evenfall-signature'], 'sha256=' + createHmac('sha256', 's3cret').update(first.body).digest('hex'));
    const firstBody = JSON.parse(first.body);
    assert.equal(firstBody.type, 'issue.new');
    assert.equal(firstBody.project.slug, 'store-api');
    assert.equal(firstBody.title, 'TypeError: first crash');

    const issue = (await pool.query(`select * from error_issues`)).rows[0];
    await pool.query(`update error_issues set status = 'resolved' where id = $1`, [issue.id]);
    await ingestEvent(project.id, makeEvent('30000000000040008000000000000002', 'first crash'));
    assert.equal(await worker.drain(), 2);
    assert.equal(hook.received.length, 2);
    assert.equal(JSON.parse(hook.received[1].body).type, 'issue.regression');
    const updated = (await pool.query(`select * from error_issues`)).rows[0];
    assert.equal(updated.status, 'unresolved');
    assert.equal(updated.event_count, 2);

    const deliveries = await pool.query(`select * from alert_deliveries order by id`);
    assert.equal(deliveries.rows.length, 2);
    assert.equal(deliveries.rows[0].status, 200);
    assert.ok(deliveries.rows[0].sent_at);
  } finally {
    await hook.close();
  }
});

test('slack and discord channels encrypt targets, format channel payloads and retry 429', async () => {
  const project = await seedProjectWithScan(FIXTURE);
  let slackCalls = 0;
  const slack = await startWebhook((_req, _body, res) => {
    slackCalls += 1;
    if (slackCalls === 1) {
      res.writeHead(429, { 'content-type': 'text/plain' });
      res.end('rate limited');
    } else {
      res.writeHead(204);
      res.end();
    }
  });
  const discord = await startWebhook((_req, _body, res) => {
    res.writeHead(204);
    res.end();
  });
  try {
    const slackUrl = `${slack.url}/services/secret-slack-token`;
    const discordUrl = `${discord.url}/api/webhooks/123/secret-discord-token`;
    await pool.query(
      `insert into alerts (project_id, name, type, target, events) values ($1, 'slack', 'slack', $2, '["issue.new"]'::jsonb)`,
      [project.id, encryptSecret(slackUrl)],
    );
    await pool.query(
      `insert into alerts (project_id, name, type, target, events) values ($1, 'discord', 'discord', $2, '["issue.new"]'::jsonb)`,
      [project.id, encryptSecret(discordUrl)],
    );
    const stored = (await pool.query(`select type, target from alerts order by name`)).rows;
    for (const row of stored) {
      assert.match(row.target, /^enc:v2:/);
      assert.equal(row.target.includes('secret-slack-token') || row.target.includes('secret-discord-token'), false);
    }
    const worker = createWorker({ pool, maxAttempts: 2, retryDelaysMs: [0, 0] });
    await ingestEvent(project.id, makeEvent('30000000000040008000000000000099', 'channel retry crash'));
    await worker.drain();
    assert.equal(slackCalls, 2, 'slack 429 is retried once');
    assert.equal(slack.received.length, 2);
    assert.equal(discord.received.length, 1);
    const slackBody = JSON.parse(slack.received[1].body);
    assert.match(slackBody.text, /channel retry crash/);
    assert.match(slackBody.text, /Project: store-api/);
    const discordBody = JSON.parse(discord.received[0].body);
    assert.match(discordBody.content, /channel retry crash/);
    assert.equal('text' in discordBody, false);
    const deliveries = (await pool.query(`select status, event_id from alert_deliveries order by id`)).rows;
    assert.deepEqual(deliveries.map((d) => d.status), [429, 204, 204]);
    assert.ok(deliveries.every((d) => d.event_id));
    const event = (await pool.query(`select count(*)::int as n from outbound_events`)).rows[0].n;
    assert.equal(event, 1);
  } finally {
    await slack.close();
    await discord.close();
  }
});

test('webhook failures record a delivery, retry, and succeed on the next attempt', async () => {
  const project = await seedProjectWithScan(FIXTURE);
  let fail = true;
  const hook = await startWebhook((_req, _body, res) => {
    res.writeHead(fail ? 500 : 200, { 'content-type': 'application/json' });
    res.end('{}');
  });
  try {
    await pool.query(`insert into alerts (project_id, name, type, target, events) values ($1, 'hook', 'webhook', $2, '["issue.new"]')`, [project.id, hook.url]);
    const worker = createWorker({ pool, maxAttempts: 3, retryDelaysMs: [30, 30, 30] });
    await ingestEvent(project.id, makeEvent('40000000000040008000000000000001', 'retry me'));
    // 1: event.group, 2: alert.send fails
    assert.equal(await worker.runOnce(), true);
    assert.equal(await worker.runOnce(), true);
    let rows = (await pool.query(`select * from alert_deliveries order by id`)).rows;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 500);
    assert.match(rows[0].error, /webhook responded 500/);
    assert.equal(rows[0].attempts, 1);
    let pending = await pool.query(`select status, attempts from jobs where queue = 'alert.send'`);
    assert.equal(pending.rows[0].status, 'pending');
    assert.equal(pending.rows[0].attempts, 1);

    fail = false;
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(await worker.runOnce(), true);
    rows = (await pool.query(`select * from alert_deliveries order by id`)).rows;
    assert.equal(rows.length, 2);
    assert.equal(rows[1].status, 200);
    assert.equal(rows[1].attempts, 2);
    pending = await pool.query(`select status from jobs where queue = 'alert.send'`);
    assert.equal(pending.rows[0].status, 'done');
  } finally {
    await hook.close();
  }
});

test('email alerts deliver through SMTP settings', async () => {
  const project = await seedProjectWithScan(FIXTURE);
  const sink = await startSmtpSink();
  try {
    await pool.query(`insert into settings (key, value) values ('smtp', $1)`, [JSON.stringify({ host: '127.0.0.1', port: sink.port, secure: false, user: '', pass: '', from: 'evenfall@example.com' })]);
    await pool.query(`insert into alerts (project_id, name, type, target, events) values ($1, 'mail', 'email', 'oncall@example.com', '["issue.new"]')`, [project.id]);
    const worker = createWorker({ pool });
    await ingestEvent(project.id, makeEvent('50000000000040008000000000000001', 'email me'));
    assert.equal(await worker.drain(), 2);
    assert.equal(sink.messages.length, 1);
    assert.match(sink.messages[0], /To: oncall@example.com/);
    assert.match(sink.messages[0], /Subject: \[Evenfall\] store-api new error issue TypeError: email me/);
    const delivery = (await pool.query(`select * from alert_deliveries`)).rows[0];
    assert.equal(delivery.status, 250);
    assert.equal(delivery.attempts, 1);
  } finally {
    await sink.close();
  }
});

test('scan lifecycle with the real scanners: find, dedupe, fix, ignore and reopen', async () => {
  const repo = await makeRepo();
  const project = await seedProjectWithScan(repo.dir);
  const worker = createWorker({ pool, log: (line) => console.error('[worker-test]', line) });

  // First scan finds all four categories.
  const firstScan = await queueScan(project.id);
  assert.equal(await worker.runOnce(), true);
  const scan1 = (await pool.query(`select * from scans where id = $1`, [firstScan])).rows[0];
  assert.equal(scan1.status, 'done', scan1.error ?? '');
  assert.equal(scan1.commit_sha, repo.commit);
  assert.ok(scan1.scanner_versions.gitleaks && scan1.scanner_versions.trivy && scan1.scanner_versions.semgrep);
  const findings = (await pool.query(`select * from findings order by category, rule_id`)).rows;
  const categories = new Set(findings.map((f) => f.category));
  assert.deepEqual([...categories].sort(), ['dependency', 'iac', 'sast', 'secret']);
  const secrets = findings.filter((f) => f.category === 'secret');
  assert.ok(secrets.some((s) => s.rule_id === 'private-key' && s.severity === 'critical' && s.file_path === 'src/deploy_key.pem'), 'private key is critical');
  assert.ok(secrets.some((s) => s.file_path === 'src/config.ts'), 'aws key in config');
  const deps = findings.filter((f) => f.category === 'dependency');
  assert.ok(deps.some((d) => d.rule_id === 'CVE-2020-8203' && d.package_name === 'lodash' && d.package_version === '4.17.15' && d.fixed_version === '4.17.19'));
  const iacRoot = findings.find((f) => f.category === 'iac' && f.rule_id === 'DS-0002');
  assert.ok(iacRoot, 'Dockerfile root user finding');
  const iacNoHealthcheck = findings.find((f) => f.category === 'iac' && f.rule_id === 'DS-0026');
  assert.ok(iacNoHealthcheck);
  const sastSql = findings.find((f) => f.category === 'sast' && f.rule_id === 'evenfall.js-sql-concat');
  assert.ok(sastSql);
  assert.equal(sastSql.file_path, 'src/checkout.ts');
  assert.equal(sastSql.severity, 'high');
  assert.equal(sastSql.cwe, 'CWE-89');
  const sastXss = findings.find((f) => f.category === 'sast' && f.rule_id === 'evenfall.js-innerhtml');
  assert.ok(sastXss);
  assert.equal(scan1.summary.new, findings.length);
  assert.equal(scan1.summary.openBySeverity.critical >= 1, true);

  // Second scan of the same commit changes nothing.
  const secondScan = await queueScan(project.id);
  assert.equal(await worker.runOnce(), true);
  const scan2 = (await pool.query(`select * from scans where id = $1`, [secondScan])).rows[0];
  assert.equal(scan2.status, 'done', scan2.error ?? '');
  assert.equal(scan2.summary.new, 0);
  assert.equal(scan2.summary.fixed, 0);
  assert.equal((await pool.query(`select count(*)::int as n from findings`)).rows[0].n, findings.length);

  // Ignore a rule and rescan: the sql finding turns ignored.
  await pool.query(
    `insert into finding_ignores (project_id, rule_id, reason, expires_at) values ($1, 'evenfall.js-sql-concat', 'reviewed', now() + interval '1 hour')`,
    [project.id],
  );
  const thirdScan = await queueScan(project.id);
  assert.equal(await worker.runOnce(), true);
  let sqlRow = (await pool.query(`select * from findings where rule_id = 'evenfall.js-sql-concat'`)).rows[0];
  assert.equal(sqlRow.status, 'ignored');
  assert.equal(sqlRow.ignore_reason, 'reviewed');

  // Fix the Dockerfile (USER and HEALTHCHECK) and rescan: both iac findings become fixed.
  await writeFile(path.join(repo.dir, 'Dockerfile'), 'FROM node:24-slim\nWORKDIR /app\nCOPY . .\nRUN npm ci --omit=dev\nUSER node\nHEALTHCHECK CMD node -e "process.exit(0)"\nCMD ["node", "server.js"]\n');
  await execFileP('git', ['add', '-A'], { cwd: repo.dir });
  await execFileP('git', ['-c', 'user.email=test@evenfall.io', '-c', 'user.name=evenfall', 'commit', '-qm', 'fix dockerfile'], { cwd: repo.dir });
  const fourthScan = await queueScan(project.id);
  assert.equal(await worker.runOnce(), true);
  const scan4 = (await pool.query(`select * from scans where id = $1`, [fourthScan])).rows[0];
  assert.equal(scan4.status, 'done', scan4.error ?? '');
  assert.equal(scan4.commit_sha !== repo.commit, true);
  assert.ok(scan4.summary.fixed >= 2);
  assert.equal((await pool.query(`select status from findings where rule_id = 'DS-0002'`)).rows[0].status, 'fixed');
  assert.equal((await pool.query(`select status from findings where rule_id = 'DS-0026'`)).rows[0].status, 'fixed');
  assert.equal((await pool.query(`select status from findings where rule_id = 'CVE-2020-8203'`)).rows[0].status, 'open');

  // Expire the ignore rule, rescan: the finding reopens and counts as a regression.
  await pool.query(`update finding_ignores set expires_at = now() - interval '1 minute' where rule_id = 'evenfall.js-sql-concat'`);
  const fifthScan = await queueScan(project.id);
  assert.equal(await worker.runOnce(), true);
  const scan5 = (await pool.query(`select * from scans where id = $1`, [fifthScan])).rows[0];
  assert.equal(scan5.status, 'done', scan5.error ?? '');
  sqlRow = (await pool.query(`select * from findings where rule_id = 'evenfall.js-sql-concat'`)).rows[0];
  assert.equal(sqlRow.status, 'open');
  assert.equal(sqlRow.ignore_reason, null);
  assert.equal(scan5.summary.regressed, 1);
});

test('prune removes old events, keeps recent ones and respects retention days', async () => {
  const project = await seedProjectWithScan(FIXTURE);
  const old = await pool.query(
    `insert into error_events (project_id, event_id, payload, received_at) values ($1, gen_random_uuid(), '{}'::jsonb, now() - interval '40 days') returning id`,
    [project.id],
  );
  const fresh = await pool.query(
    `insert into error_events (project_id, event_id, payload, received_at) values ($1, gen_random_uuid(), '{}'::jsonb, now()) returning id`,
    [project.id],
  );
  assert.ok(old.rows.length && fresh.rows.length);
  const result = await prune(pool);
  assert.equal(result.events, 1);
  assert.equal((await pool.query(`select count(*)::int as n from error_events`)).rows[0].n, 1);
  const kept = await prune(pool, 999);
  assert.equal(kept.events, 0);
});

test('prune removes expired sessions, invitations, webhook deliveries and old check runs', async () => {
  const project = await seedProjectWithScan(FIXTURE);
  const user = await pool.query(
    `insert into users (email, password_hash) values ('prune@example.com', 'hash') returning id`,
  );
  await pool.query(
    `insert into sessions (user_id, token_hash, expires_at) values
       ($1, 'expired-session', now() - interval '1 hour'),
       ($1, 'fresh-session', now() + interval '1 hour')`,
    [user.rows[0].id],
  );
  await pool.query(
    `insert into invitations (token_hash, role, expires_at) values
       ('expired-invite', 'viewer', now() - interval '1 hour'),
       ('fresh-invite', 'viewer', now() + interval '1 hour')`,
  );
  await pool.query(
    `insert into invitations (token_hash, role, expires_at, accepted_at) values
       ('old-accepted-invite', 'viewer', now() + interval '1 hour', now() - interval '40 days')`,
  );
  await pool.query(
    `insert into github_webhook_deliveries (delivery_id, event, received_at) values
       ('old-delivery', 'pull_request', now() - interval '40 days'),
       ('fresh-delivery', 'pull_request', now())`,
  );
  await pool.query(
    `insert into github_check_runs (project_id, repo_full_name, pr_number, head_sha, status, conclusion, created_at) values
       ($1, 'example/repo', 1, 'oldsha', 'completed', 'success', now() - interval '100 days'),
       ($1, 'example/repo', 2, 'freshsha', 'completed', 'success', now())`,
    [project.id],
  );
  const result = await prune(pool);
  assert.equal(result.sessions, 1, 'only expired sessions are deleted');
  assert.equal(result.invitations, 2, 'expired and old accepted invitations are deleted');
  assert.equal(result.webhookDeliveries, 1);
  assert.equal(result.checkRuns, 1);
  assert.equal((await pool.query(`select count(*)::int as n from sessions`)).rows[0].n, 1);
  assert.equal((await pool.query(`select count(*)::int as n from invitations`)).rows[0].n, 1);
  assert.equal((await pool.query(`select count(*)::int as n from github_webhook_deliveries`)).rows[0].n, 1);
  assert.equal((await pool.query(`select count(*)::int as n from github_check_runs`)).rows[0].n, 1);
});

test('two workers drain a shared queue without duplicate completions', async () => {
  for (let i = 0; i < 20; i++) await enqueue(pool, 'prune.run', {});
  const [a, b] = await Promise.all([
    createWorker({ pool }).drain(100),
    createWorker({ pool }).drain(100),
  ]);
  assert.equal(a + b, 20);
  const rows = (await pool.query(`select status, count(*)::int as n from jobs where queue = 'prune.run' group by status`)).rows;
  assert.deepEqual(rows, [{ status: 'done', n: 20 }]);
});

test('scheduled scans enqueue once per interval and respect running scans', async () => {
  const repo = await makeRepo();
  const project = await seedProjectWithScan(repo.dir);
  await pool.query(`update projects set scan_schedule_seconds = 300 where id = $1`, [project.id]);
  // Force the "last scan was long ago" condition by using a tiny interval is not allowed by the API, so age the project scan history.
  assert.equal(await enqueueScheduledScans(pool), 1);
  assert.equal(await enqueueScheduledScans(pool), 0, 'a queued scan blocks another one');
  await pool.query(`update scans set created_at = now() - interval '1 hour' where project_id = $1`, [project.id]);
  assert.equal(await enqueueScheduledScans(pool), 0, 'still blocked while queued');
  await pool.query(`update scans set status = 'done', created_at = now() - interval '1 hour' where project_id = $1`, [project.id]);
  assert.equal(await enqueueScheduledScans(pool), 1);
  const triggers = (await pool.query(`select trigger from scans order by created_at`)).rows.map((r) => r.trigger);
  assert.deepEqual(triggers, ['schedule', 'schedule']);
});

test('concurrent worker maintenance ticks create one scheduled scan per project', async () => {
  const repo = await makeRepo();
  const project = await seedProjectWithScan(repo.dir);
  await pool.query(`update projects set scan_schedule_seconds = 300 where id = $1`, [project.id]);
  await pool.query(`update scans set status = 'done', created_at = now() - interval '1 hour' where project_id = $1`, [project.id]);
  const results = await Promise.all([0, 1, 2].map(() => runScheduledMaintenance(pool)));
  assert.ok(results.some((r) => r.owned), 'at least one maintenance tick acquired the lock');
  const scans = (await pool.query(`select id, trigger, status from scans where project_id = $1 and status in ('queued', 'running')`, [project.id])).rows;
  assert.equal(scans.length, 1, 'one maintenance owner enqueues one scan for a due project');
  assert.equal(scans[0].trigger, 'schedule');
});

test('keep the fixture file readable for future scan tests', async () => {
  const content = await readFile(path.join(FIXTURE, 'src', 'config.ts'), 'utf8');
  assert.match(content, /serviceName/);
});

function testFinding(ruleId: string, severity: 'critical' | 'high' | 'medium' = 'high', targetId = 'fixture'): FindingInput {
  return finalizeDraft({
    category: 'container',
    scanner: 'trivy',
    ruleId,
    severity,
    title: `${ruleId} in openssl`,
    filePath: 'debian 12',
    packageName: 'openssl',
    packageVersion: '3.0.1',
    fingerprint: containerFingerprint(targetId, 'debian', 'openssl', '3.0.1', ruleId),
  });
}

test('image targets scan through Trivy, decrypt registry credentials and track fixed and regressed images', async () => {
  const project = await seedProjectWithScan(FIXTURE);
  const token = encryptSecret('registry-secret-value');
  const imageRes = await pool.query(
    `insert into scan_targets (project_id, kind, name, image_ref, selector_kind, selector_value, registry_username, registry_token)
     values ($1, 'image', 'app-image', 'registry.example.com/app', 'tag', '1.0', 'robot', $2) returning *`,
    [project.id, token],
  );
  const image = imageRes.rows[0];
  let present = true;
  const seenCredentials: Array<{ username?: string | null; password?: string | null }> = [];
  const worker = createWorker({
    pool,
    imageScanner: async (_ref, targetId, credentials) => {
      seenCredentials.push(credentials);
      return { findings: present ? [testFinding('CVE-2024-0001', 'high', targetId)] : [], errors: [], digest: 'sha256:' + 'c'.repeat(64) };
    },
  });
  const queueImage = async () => {
    const scan = await pool.query(`insert into scans (project_id, target_id, trigger) values ($1, $2, 'manual') returning id`, [project.id, image.id]);
    await enqueue(pool, 'scan.run', { scanId: scan.rows[0].id });
    return scan.rows[0].id as string;
  };

  const first = await queueImage();
  assert.equal(await worker.runOnce(), true);
  const scan1 = (await pool.query(`select * from scans where id = $1`, [first])).rows[0];
  assert.equal(scan1.status, 'done', scan1.error ?? '');
  assert.equal(scan1.image_digest, 'sha256:' + 'c'.repeat(64));
  const findings = (await pool.query(`select * from findings where target_id = $1`, [image.id])).rows;
  assert.equal(findings.length, 1);
  assert.equal(findings[0].category, 'container');
  assert.equal(findings[0].status, 'open');
  assert.equal(seenCredentials[0].username, 'robot');
  assert.equal(seenCredentials[0].password, 'registry-secret-value');
  const stored = (await pool.query(`select registry_token from scan_targets where id = $1`, [image.id])).rows[0].registry_token;
  assert.match(stored, /^enc:v2:default:/);
  assert.equal(stored.includes('registry-secret-value'), false);

  present = false;
  const second = await queueImage();
  assert.equal(await worker.runOnce(), true);
  const scan2 = (await pool.query(`select * from scans where id = $1`, [second])).rows[0];
  assert.equal(scan2.status, 'done', scan2.error ?? '');
  assert.equal((await pool.query(`select status from findings where target_id = $1`, [image.id])).rows[0].status, 'fixed');

  present = true;
  const third = await queueImage();
  assert.equal(await worker.runOnce(), true);
  const scan3 = (await pool.query(`select * from scans where id = $1`, [third])).rows[0];
  assert.equal(scan3.summary.regressed, 1);
  assert.equal((await pool.query(`select status from findings where target_id = $1`, [image.id])).rows[0].status, 'open');
});

test('CI gate compares against the baseline without mutating findings', async () => {
  const repo = await makeRepo();
  const project = await seedProjectWithScan(repo.dir);
  const target = (await pool.query(`select id from scan_targets where project_id = $1 and is_default`, [project.id])).rows[0];
  const legacy = finalizeDraft({
    category: 'sast', scanner: 'semgrep', ruleId: 'legacy-rule', severity: 'high',
    title: 'Legacy issue', filePath: 'src/checkout.ts', fingerprint: 'legacy-fp',
  });
  const fresh = finalizeDraft({
    category: 'sast', scanner: 'semgrep', ruleId: 'new-rule', severity: 'critical',
    title: 'New issue', filePath: 'src/checkout.ts', fingerprint: 'new-fp',
  });
  let findings = [legacy];
  const worker = createWorker({ pool, scanner: async () => ({ findings, errors: [] }) });

  const base = await queueScan(project.id);
  assert.equal(await worker.runOnce(), true);
  assert.equal((await pool.query(`select status from scans where id = $1`, [base])).rows[0].status, 'done');
  findings = [legacy, fresh];
  const ciId = (await pool.query(
    `insert into scans (project_id, target_id, trigger, status, commit_sha, fail_on)
     values ($1, $2, 'ci', 'queued', $3, 'new:high') returning id`,
    [project.id, target.id, repo.commit],
  )).rows[0].id;
  await enqueue(pool, 'scan.run', { scanId: ciId });
  assert.equal(await worker.runOnce(), true);
  const ci = (await pool.query(`select * from scans where id = $1`, [ciId])).rows[0];
  assert.equal(ci.status, 'done', ci.error ?? '');
  assert.equal(ci.gate.passed, false);
  assert.equal(ci.gate.counts.new, 1);
  assert.equal(ci.gate.counts.blocking, 1);
  assert.equal(ci.gate.findings[0].ruleId, 'new-rule');
  assert.equal(ci.gate.findings[0].transition, 'new');
  const rows = (await pool.query(`select rule_id, status from findings where target_id = $1 order by rule_id`, [target.id])).rows;
  assert.deepEqual(rows, [{ rule_id: 'legacy-rule', status: 'open' }], 'gate scan did not persist PR findings');
});

test('image digest gate scans the exact digest, diffs against the image baseline and persists nothing', async () => {
  const project = await seedProjectWithScan(FIXTURE);
  const image = (await pool.query(
    `insert into scan_targets (project_id, kind, name, image_ref, selector_kind, selector_value)
     values ($1, 'image', 'store', 'registry.example.com/store', 'tag', '1.0') returning *`,
    [project.id],
  )).rows[0];
  const legacy = testFinding('CVE-2024-0001', 'high', image.id);
  const freshHigh = testFinding('CVE-2024-0002', 'high', image.id);
  const freshMedium = testFinding('CVE-2024-0003', 'medium', image.id);
  const refs: string[] = [];
  let candidate = [legacy];
  const worker = createWorker({
    pool,
    imageScanner: async (ref) => {
      refs.push(ref);
      return { findings: candidate, errors: [], digest: ref.includes('@') ? ref.split('@')[1] : 'sha256:' + 'e'.repeat(64) };
    },
  });
  const queueImage = async (trigger: string, digest: string | null, failOn: string | null) => {
    const scan = await pool.query(
      `insert into scans (project_id, target_id, trigger, status, image_digest, fail_on)
       values ($1, $2, $3, 'queued', $4, $5) returning id`,
      [project.id, image.id, trigger, digest, failOn],
    );
    await enqueue(pool, 'scan.run', { scanId: scan.rows[0].id });
    return scan.rows[0].id as string;
  };

  const baselineId = await queueImage('manual', null, null);
  assert.equal(await worker.runOnce(), true);
  assert.equal((await pool.query(`select status from scans where id = $1`, [baselineId])).rows[0].status, 'done');
  assert.equal(refs[0], 'registry.example.com/store:1.0');
  assert.equal((await pool.query(`select count(*)::int as n from findings where target_id = $1`, [image.id])).rows[0].n, 1);

  const digest = 'sha256:' + 'd'.repeat(64);
  candidate = [legacy, freshHigh];
  const gateFail = await queueImage('ci', digest, 'new:high');
  assert.equal(await worker.runOnce(), true);
  const failed = (await pool.query(`select * from scans where id = $1`, [gateFail])).rows[0];
  assert.equal(failed.status, 'done', failed.error ?? '');
  assert.equal(refs[1], `registry.example.com/store@${digest}`);
  assert.equal(failed.image_digest, digest);
  assert.equal(failed.gate.passed, false);
  assert.equal(failed.gate.findings.length, 1);
  assert.equal(failed.gate.findings[0].ruleId, 'CVE-2024-0002');
  assert.equal(failed.gate.findings[0].transition, 'new');
  assert.equal((await pool.query(`select count(*)::int as n from findings where target_id = $1`, [image.id])).rows[0].n, 1, 'CI gate did not persist findings');

  candidate = [legacy, freshMedium];
  const gatePass = await queueImage('ci', digest, 'new:high');
  assert.equal(await worker.runOnce(), true);
  const passed = (await pool.query(`select * from scans where id = $1`, [gatePass])).rows[0];
  assert.equal(passed.gate.passed, true, 'new medium passes under new:high');
  assert.equal((await pool.query(`select count(*)::int as n from findings where target_id = $1`, [image.id])).rows[0].n, 1);

  candidate = [legacy, freshHigh];
  const gateMedium = await queueImage('ci', digest, 'new:medium');
  assert.equal(await worker.runOnce(), true);
  assert.equal((await pool.query(`select gate from scans where id = $1`, [gateMedium])).rows[0].gate.passed, false);

  await pool.query(
    `insert into finding_ignores (project_id, rule_id, reason, expires_at)
     values ($1, 'CVE-2024-0002', 'accepted image CVE', now() + interval '1 day') returning id`,
    [project.id],
  );
  const gateExcepted = await queueImage('ci', digest, 'new:high');
  assert.equal(await worker.runOnce(), true);
  const excepted = (await pool.query(`select * from scans where id = $1`, [gateExcepted])).rows[0];
  assert.equal(excepted.gate.passed, true, 'active project exception suppresses the blocking image finding');
  assert.equal((await pool.query(`select count(*)::int as n from findings where target_id = $1`, [image.id])).rows[0].n, 1);
});
