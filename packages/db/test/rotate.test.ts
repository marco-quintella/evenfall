import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { createPool, migrate, resetDb } from '../src/index.ts';
import { encryptStoredSecrets } from '../src/secrets.ts';
import { rotateStoredSecrets } from '../src/rotate.ts';
import { decryptSecret, encryptSecret, encryptedSecretKeyId } from '../../core/src/index.ts';

const url = process.env.DATABASE_URL ?? 'postgres://evenfall:evenfall@127.0.0.1:55432/evenfall';

function legacyV1(value: string, secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', createHash('sha256').update(secret).digest(), iv);
  const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return `enc:v1:${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${data.toString('hex')}`;
}

test('keyring rotation rewrites v1 and old v2 secrets in bounded batches and is idempotent', async () => {
  const oldEnv = { EVENFALL_SECRET_KEY: 'old-key-secret', EVENFALL_ACTIVE_KEY_ID: 'k1' } as NodeJS.ProcessEnv;
  const newEnv = {
    EVENFALL_SECRET_KEY: 'new-key-secret',
    EVENFALL_ACTIVE_KEY_ID: 'k2',
    EVENFALL_OLD_SECRET_KEYS: JSON.stringify({ k1: 'old-key-secret' }),
  } as NodeJS.ProcessEnv;
  const pool = createPool(url);
  try {
    await migrate(pool);
    await resetDb(pool);
    const project = await pool.query(`insert into projects (name, slug) values ('rotate', 'rotate') returning id`);
    const target = await pool.query(
      `insert into scan_targets (project_id, kind, name, repo_url, repo_token, registry_token, is_default)
       values ($1, 'git', 'repo', 'https://example.com/repo.git', $2, $3, true) returning id`,
      [project.rows[0].id, legacyV1('rotate-repo-token', 'old-key-secret'), encryptSecret('rotate-registry-token', oldEnv)],
    );
    await pool.query(
      `insert into settings (key, value) values ('smtp', $1::jsonb)`,
      [JSON.stringify({ host: 'smtp.example.com', port: 587, pass: legacyV1('rotate-smtp-pass', 'old-key-secret') })],
    );
    const alert = await pool.query(
      `insert into alerts (name, type, target, events, secret)
       values ('rotate-hook', 'webhook', 'https://alerts.example.com/hook', '["issue.new"]'::jsonb, $1) returning id`,
      [encryptSecret('rotate-alert-secret', oldEnv)],
    );

    // Mixed v1/v2 rows validate at boot when the old key is still in the keyring.
    assert.equal((await encryptStoredSecrets(pool, newEnv)).rewritten, 0);

    const progress: Array<{ table: string; rewritten: number }> = [];
    const first = await rotateStoredSecrets(pool, { env: newEnv, batchSize: 1, onProgress: (p) => progress.push(p) });
    assert.deepEqual({ scanned: first.scanned, rewritten: first.rewritten, batches: first.batches, activeKeyId: first.activeKeyId }, {
      scanned: 4, rewritten: 4, batches: 3, activeKeyId: 'k2',
    });
    assert.equal(progress.length, 3);
    assert.deepEqual(progress.map((p) => p.table), ['settings', 'scan_targets', 'alerts']);

    const targetRow = (await pool.query(`select repo_token, registry_token from scan_targets where id = $1`, [target.rows[0].id])).rows[0];
    const smtpPass = (await pool.query(`select value->>'pass' as pass from settings where key = 'smtp'`)).rows[0].pass;
    const alertSecret = (await pool.query(`select secret from alerts where id = $1`, [alert.rows[0].id])).rows[0].secret;
    for (const value of [targetRow.repo_token, targetRow.registry_token, smtpPass, alertSecret]) {
      assert.match(value, /^enc:v2:k2:/);
      assert.equal(encryptedSecretKeyId(value), 'k2');
    }
    assert.equal(decryptSecret(targetRow.repo_token, newEnv), 'rotate-repo-token');
    assert.equal(decryptSecret(targetRow.registry_token, newEnv), 'rotate-registry-token');
    assert.equal(decryptSecret(smtpPass, newEnv), 'rotate-smtp-pass');
    assert.equal(decryptSecret(alertSecret, newEnv), 'rotate-alert-secret');

    const second = await rotateStoredSecrets(pool, { env: newEnv, batchSize: 1 });
    assert.equal(second.scanned, 4);
    assert.equal(second.rewritten, 0);
    assert.equal((await encryptStoredSecrets(pool, newEnv)).rewritten, 0);
    // The retired key is no longer needed once rotation is complete.
    assert.throws(
      () => decryptSecret(targetRow.repo_token, { EVENFALL_SECRET_KEY: 'old-key-secret', EVENFALL_ACTIVE_KEY_ID: 'k1' } as NodeJS.ProcessEnv),
      /unknown secret key id/,
    );
  } finally {
    await pool.end();
  }
});

test('rotation rejects a missing old key and concurrent rotation', async () => {
  const oldEnv = { EVENFALL_SECRET_KEY: 'old-key-secret', EVENFALL_ACTIVE_KEY_ID: 'k1' } as NodeJS.ProcessEnv;
  const pool = createPool(url);
  try {
    await migrate(pool);
    await resetDb(pool);
    const project = await pool.query(`insert into projects (name, slug) values ('rotate-fail', 'rotate-fail') returning id`);
    await pool.query(
      `insert into scan_targets (project_id, kind, name, repo_url, repo_token, is_default)
       values ($1, 'git', 'repo', 'https://example.com/repo.git', $2, true)`,
      [project.rows[0].id, encryptSecret('needs-old-key', oldEnv)],
    );
    await assert.rejects(
      () => rotateStoredSecrets(pool, { env: { EVENFALL_SECRET_KEY: 'new-key-secret', EVENFALL_ACTIVE_KEY_ID: 'k2' } as NodeJS.ProcessEnv }),
      /unknown secret key id: k1/,
    );
    const holder = await pool.connect();
    try {
      await holder.query(`select pg_advisory_lock(hashtext($1))`, ['evenfall_secret_rotation']);
      await assert.rejects(
        () => rotateStoredSecrets(pool, { env: newEnv() }),
        /another secret rotation is running/,
      );
    } finally {
      await holder.query(`select pg_advisory_unlock(hashtext($1))`, ['evenfall_secret_rotation']).catch(() => {});
      holder.release();
    }
  } finally {
    await pool.end();
  }
});

function newEnv(): NodeJS.ProcessEnv {
  return {
    EVENFALL_SECRET_KEY: 'new-key-secret',
    EVENFALL_ACTIVE_KEY_ID: 'k2',
    EVENFALL_OLD_SECRET_KEYS: JSON.stringify({ k1: 'old-key-secret' }),
  } as NodeJS.ProcessEnv;
}
