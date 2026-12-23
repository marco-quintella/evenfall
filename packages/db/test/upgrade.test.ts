import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import { createPool, migrate } from '../src/index.ts';
import { encryptStoredSecrets } from '../src/secrets.ts';
import { decryptSecret } from '../../core/src/index.ts';

const BASE_URL = process.env.DATABASE_URL ?? 'postgres://evenfall:evenfall@127.0.0.1:55432/evenfall';
const MIGRATIONS = path.resolve(import.meta.dirname, '..', 'migrations');
const FIXTURES = path.resolve(import.meta.dirname, '..', '..', '..', 'tests', 'fixtures');
const FIXTURE = path.join(FIXTURES, 'v0.1-upgrade.sql');
const V04_FIXTURE = path.join(FIXTURES, 'v0.4-upgrade.sql');
const V05_FIXTURE = path.join(FIXTURES, 'v0.5-upgrade.sql');

test('a v0.1 database upgrades in place: targets backfilled, data preserved, findings target scoped', async () => {
  const adminUrl = new URL(BASE_URL);
  adminUrl.pathname = '/postgres';
  const dbName = `evenfall_upgrade_${process.pid}_${Date.now()}`;
  const testUrl = new URL(BASE_URL);
  testUrl.pathname = `/${dbName}`;

  const admin = new pg.Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  await admin.query(`create database ${dbName}`);
  let pool: pg.Pool | null = null;
  try {
    const old = new pg.Client({ connectionString: testUrl.toString() });
    await old.connect();
    try {
      await old.query(`create table schema_migrations (name text primary key, applied_at timestamptz not null default now())`);
      for (const name of ['001_init.sql', '002_indexes.sql']) {
        await old.query(await readFile(path.join(MIGRATIONS, name), 'utf8'));
        await old.query(`insert into schema_migrations (name) values ($1)`, [name]);
      }
      await old.query(await readFile(FIXTURE, 'utf8'));

      const before = await old.query(`select
        (select count(*)::int from projects) as projects,
        (select count(*)::int from scans) as scans,
        (select count(*)::int from findings) as findings,
        (select count(*)::int from error_issues) as issues,
        (select count(*)::int from error_events) as events,
        (select count(*)::int from alerts) as alerts,
        (select count(*)::int from alert_deliveries) as deliveries,
        (select count(*)::int from finding_ignores) as ignores,
        (select count(*)::int from api_tokens) as tokens,
        (select count(*)::int from settings) as settings`);
      assert.deepEqual(before.rows[0], {
        projects: 1, scans: 1, findings: 2, issues: 1, events: 1,
        alerts: 1, deliveries: 1, ignores: 1, tokens: 1, settings: 1,
      });
    } finally {
      await old.end();
    }

    pool = createPool(testUrl.toString());
    const applied = await migrate(pool);
    assert.deepEqual(applied, ['003_scan_targets.sql', '004_team_and_policy.sql', '005_project_access.sql', '006_github_app.sql', '007_automation_contract.sql'], 'the v0.2 through v0.6 migrations apply');

    const target = (await pool.query(`select * from scan_targets`)).rows;
    assert.equal(target.length, 1);
    const git = target[0];
    assert.equal(git.project_id, '11111111-1111-4111-8111-111111111111');
    assert.equal(git.kind, 'git');
    assert.equal(git.name, 'repository');
    assert.equal(git.is_default, true);
    assert.equal(git.repo_url, 'https://github.com/example/legacy-app.git');
    assert.equal(git.repo_token, 'legacy-repo-token-not-real');
    assert.equal(git.branch, 'main');

    const scan = (await pool.query(`select target_id from scans where id = '22222222-2222-4222-8222-222222222222'`)).rows[0];
    assert.equal(scan.target_id, git.id);
    const findings = (await pool.query(`select id, target_id from findings order by id`)).rows;
    assert.equal(findings.length, 2);
    assert.ok(findings.every((f) => f.target_id === git.id), 'all old findings point at the default git target');

    const after = (await pool.query(`select
      (select count(*)::int from projects) as projects,
      (select count(*)::int from scans) as scans,
      (select count(*)::int from findings) as findings,
      (select count(*)::int from error_issues) as issues,
      (select count(*)::int from error_events) as events,
      (select count(*)::int from alerts) as alerts,
      (select count(*)::int from alert_deliveries) as deliveries,
      (select count(*)::int from finding_ignores) as ignores,
      (select count(*)::int from api_tokens) as tokens,
      (select count(*)::int from settings) as settings`)).rows[0];
    assert.deepEqual(after, {
      projects: 1, scans: 1, findings: 2, issues: 1, events: 1,
      alerts: 1, deliveries: 1, ignores: 1, tokens: 1, settings: 1,
    });
    const legacyColumns = await pool.query(
      `select column_name from information_schema.columns
       where table_name = 'projects' and column_name in ('repo_url', 'repo_token', 'branch')`,
    );
    assert.equal(legacyColumns.rows.length, 0, 'old project repository columns are removed');

    // A second target can hold the same vulnerability fingerprint without colliding.
    const image = (await pool.query(
      `insert into scan_targets (project_id, kind, name, image_ref, selector_kind, selector_value)
       values ('11111111-1111-4111-8111-111111111111', 'image', 'legacy-image', 'registry.example.com/legacy', 'tag', '1.0')
       returning id`,
    )).rows[0];
    await pool.query(
      `insert into findings (project_id, target_id, fingerprint, category, scanner, rule_id, severity, title, status)
       values ('11111111-1111-4111-8111-111111111111', $1, 'fp-legacy-secret', 'container', 'trivy', 'CVE-2024-0001', 'high', 'Same fingerprint other target', 'open')`,
      [image.id],
    );
    assert.equal((await pool.query(`select count(*)::int as n from findings`)).rows[0].n, 3);

    const user = (await pool.query(`select role from users where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'`)).rows[0];
    assert.equal(user.role, 'owner', 'the legacy admin becomes owner');
    const project = (await pool.query(`select gate_fail_on, access_mode from projects where id = '11111111-1111-4111-8111-111111111111'`)).rows[0];
    assert.equal(project.gate_fail_on, 'new:high', 'existing projects get the default gate policy');
    assert.equal(project.access_mode, 'workspace', 'existing projects stay open to workspace members');
    assert.equal((await pool.query(`select count(*)::int as n from project_members`)).rows[0].n, 0, 'upgrade adds no project grants');
    const ignore = (await pool.query(`select owner_user_id, created_by from finding_ignores where id = '55555555-5555-4555-8555-555555555555'`)).rows[0];
    assert.equal(ignore.owner_user_id, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'existing ignores get the owner as owner');
    assert.equal(ignore.created_by, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');

    const encrypted = await encryptStoredSecrets(pool);
    assert.equal(encrypted.rewritten, 2, 'legacy repository token and legacy alert secret are rewritten');
    const migrated = (await pool.query(`select repo_token from scan_targets where id = $1`, [git.id])).rows[0];
    assert.match(migrated.repo_token, /^enc:v2:default:/);
    assert.equal(decryptSecret(migrated.repo_token), 'legacy-repo-token-not-real');
    const migratedAlert = (await pool.query(`select secret from alerts where id = '88888888-8888-4888-8888-888888888888'`)).rows[0];
    assert.match(migratedAlert.secret, /^enc:v2:default:/);
    assert.equal(decryptSecret(migratedAlert.secret), 'legacy-webhook-secret-not-real');
  } finally {
    if (pool) await pool.end().catch(() => {});
    await admin.query(`drop database if exists ${dbName} with (force)`).catch(() => {});
    await admin.end().catch(() => {});
  }
});

test('a v0.5 fixture keeps GitHub checks, project access and secrets across the 0.6 upgrade', async () => {
  const adminUrl = new URL(BASE_URL);
  adminUrl.pathname = '/postgres';
  const dbName = `evenfall_v04_${process.pid}_${Date.now()}`;
  const testUrl = new URL(BASE_URL);
  testUrl.pathname = `/${dbName}`;
  const admin = new pg.Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  await admin.query(`create database ${dbName}`);
  let pool: pg.Pool | null = null;
  try {
    const names = ['001_init.sql', '002_indexes.sql', '003_scan_targets.sql', '004_team_and_policy.sql', '005_project_access.sql', '006_github_app.sql'];
    const old = new pg.Client({ connectionString: testUrl.toString() });
    await old.connect();
    try {
      await old.query(`create table schema_migrations (name text primary key, applied_at timestamptz not null default now())`);
      for (const name of names) {
        await old.query(await readFile(path.join(MIGRATIONS, name), 'utf8'));
        await old.query(`insert into schema_migrations (name) values ($1)`, [name]);
      }
      await old.query(await readFile(V05_FIXTURE, 'utf8'));
    } finally {
      await old.end();
    }

    pool = createPool(testUrl.toString());
    assert.deepEqual(await migrate(pool), ['007_automation_contract.sql'], '0.6 adds the additive automation contract migration');
    const project = (await pool.query(`select gate_fail_on, access_mode from projects where id = '99999999-9999-4999-8999-999999999999'`)).rows[0];
    assert.deepEqual(project, { gate_fail_on: 'new:high', access_mode: 'restricted' });
    const check = (await pool.query(`select repo_full_name, head_sha, status, conclusion, annotations_count from github_check_runs where id = 'abababab-abab-4bab-8bab-abababababab'`)).rows[0];
    assert.deepEqual(check, {
      repo_full_name: 'example-org/v04-app',
      head_sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      status: 'completed', conclusion: 'failure', annotations_count: 1,
    });
    const mapping = (await pool.query(`select repo_full_name, default_branch from github_repositories`)).rows[0];
    assert.deepEqual(mapping, { repo_full_name: 'example-org/v04-app', default_branch: 'main' });
    assert.equal((await pool.query(`select count(*)::int as n from github_webhook_deliveries`)).rows[0].n, 1);
    const encrypted = await encryptStoredSecrets(pool);
    assert.equal(encrypted.rewritten, 2, 'v0.4 legacy repository token and alert secret are rewritten once');
    const target = (await pool.query(`select repo_token from scan_targets where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'`)).rows[0];
    assert.match(target.repo_token, /^enc:v2:default:/);
    assert.equal(decryptSecret(target.repo_token), 'legacy-v04-repo-token-not-real');
    const alert = (await pool.query(`select secret from alerts where id = 'f0f0f0f0-f0f0-4f0f-8f0f-f0f0f0f0f0f0'`)).rows[0];
    assert.equal(decryptSecret(alert.secret), 'legacy-v04-webhook-secret-not-real');
    assert.equal((await encryptStoredSecrets(pool)).rewritten, 0);
  } finally {
    if (pool) await pool.end().catch(() => {});
    await admin.query(`drop database if exists ${dbName} with (force)`).catch(() => {});
    await admin.end().catch(() => {});
  }
});
