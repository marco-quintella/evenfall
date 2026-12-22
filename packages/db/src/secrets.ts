import type pg from 'pg';
import { decryptSecret, encryptSecret, isEncryptedSecret } from '../../core/src/index.ts';

/**
 * Rewrites legacy plaintext repository tokens and SMTP passwords to enc:v1 values
 * and validates every encrypted secret with the current key. Safe to call on
 * every API and worker boot and safe to call concurrently.
 */
export async function encryptStoredSecrets(pool: pg.Pool, env: NodeJS.ProcessEnv = process.env): Promise<{ rewritten: number }> {
  const client = await pool.connect();
  let rewritten = 0;
  try {
    await client.query('begin');
    await client.query(`select pg_advisory_xact_lock(hashtext($1))`, ['evenfall_secrets']);

    const smtpRes = await client.query(`select value from settings where key = 'smtp' for update`);
    if (smtpRes.rows[0]) {
      const smtp = { ...(smtpRes.rows[0].value as Record<string, unknown>) };
      if (typeof smtp.pass === 'string' && smtp.pass.length > 0) {
        if (isEncryptedSecret(smtp.pass)) decryptSecret(smtp.pass, env);
        else {
          smtp.pass = encryptSecret(smtp.pass, env);
          rewritten += 1;
        }
        await client.query(`update settings set value = $1, updated_at = now() where key = 'smtp'`, [JSON.stringify(smtp)]);
      }
    }

    const targets = await client.query(
      `select id, repo_token, registry_token from scan_targets
       where (repo_token is not null and repo_token <> '')
          or (registry_token is not null and registry_token <> '')
       for update`,
    );
    for (const row of targets.rows) {
      const sets: string[] = [];
      const values: unknown[] = [];
      for (const col of ['repo_token', 'registry_token'] as const) {
        const value = row[col] as string | null;
        if (!value) continue;
        if (isEncryptedSecret(value)) {
          decryptSecret(value, env);
          continue;
        }
        values.push(encryptSecret(value, env));
        sets.push(`${col} = $${values.length}`);
        rewritten += 1;
      }
      if (sets.length > 0) {
        values.push(row.id);
        await client.query(`update scan_targets set ${sets.join(', ')} where id = $${values.length}`, values);
      }
    }

    const alertRes = await client.query(
      `select id, secret from alerts where secret is not null and secret <> '' for update`,
    );
    for (const row of alertRes.rows) {
      const value = String(row.secret);
      if (isEncryptedSecret(value)) {
        decryptSecret(value, env);
        continue;
      }
      await client.query(`update alerts set secret = $1 where id = $2`, [encryptSecret(value, env), row.id]);
      rewritten += 1;
    }

    await client.query('commit');
    return { rewritten };
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw new Error(`secret migration failed: ${(err as Error).message}`);
  } finally {
    client.release();
  }
}
