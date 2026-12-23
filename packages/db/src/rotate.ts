import type pg from 'pg';
import { decryptSecret, encryptSecret, encryptedSecretKeyId, isEncryptedSecret, secretKeyring } from '../../core/src/index.ts';

export interface RotateProgress {
  table: 'settings' | 'scan_targets' | 'alerts';
  processed: number;
  rewritten: number;
  batches: number;
}

export interface RotateResult {
  activeKeyId: string;
  scanned: number;
  rewritten: number;
  batches: number;
}

export interface RotateOptions {
  batchSize?: number;
  env?: NodeJS.ProcessEnv;
  onProgress?: (progress: RotateProgress) => void;
}

/**
 * Rewrites every encrypted or plaintext secret to the active key id in bounded
 * batches. Old keys must remain in EVENFALL_OLD_SECRET_KEYS until this command
 * reports rewritten=0. Safe to rerun: rows already on the active key are
 * validated and skipped.
 */
export async function rotateStoredSecrets(pool: pg.Pool, options: RotateOptions = {}): Promise<RotateResult> {
  const env = options.env ?? process.env;
  const batchSize = Math.max(1, Math.floor(options.batchSize ?? 200));
  const activeKeyId = secretKeyring(env).activeKeyId;
  const client = await pool.connect();
  let scanned = 0;
  let rewritten = 0;
  let batches = 0;
  let locked = false;
  const progress = (table: RotateProgress['table'], processed: number, batchRewritten: number) => {
    options.onProgress?.({ table, processed, rewritten: batchRewritten, batches });
  };
  const rewrite = (value: string): string | null => {
    if (!isEncryptedSecret(value)) return encryptSecret(value, env);
    const plain = decryptSecret(value, env);
    if (encryptedSecretKeyId(value) === activeKeyId) return null;
    return encryptSecret(plain, env);
  };
  try {
    const lock = await client.query(`select pg_try_advisory_lock(hashtext($1)) as owned`, ['evenfall_secret_rotation']);
    if (!lock.rows[0]?.owned) throw new Error('another secret rotation is running');
    locked = true;

    await client.query('begin');
    const smtpRes = await client.query(`select value from settings where key = 'smtp' for update`);
    if (smtpRes.rows[0]) {
      batches += 1;
      const smtp = { ...(smtpRes.rows[0].value as Record<string, unknown>) };
      let changed = 0;
      if (typeof smtp.pass === 'string' && smtp.pass.length > 0) {
        scanned += 1;
        const next = rewrite(smtp.pass);
        if (next) {
          smtp.pass = next;
          changed += 1;
          rewritten += 1;
        }
      }
      if (changed) {
        await client.query(`update settings set value = $1, updated_at = now() where key = 'smtp'`, [JSON.stringify(smtp)]);
      }
      progress('settings', 1, changed);
    }
    await client.query('commit');

    for (const table of ['scan_targets', 'alerts'] as const) {
      let cursor = '00000000-0000-0000-0000-000000000000';
      for (;;) {
        await client.query('begin');
        const columns = table === 'scan_targets' ? 'id, repo_token, registry_token' : 'id, secret';
        const res = await client.query(
          `select ${columns} from ${table} where id > $1::uuid order by id limit $2 for update`,
          [cursor, batchSize],
        );
        let batchRewritten = 0;
        for (const row of res.rows) {
          cursor = row.id;
          const fields = table === 'scan_targets' ? (['repo_token', 'registry_token'] as const) : (['secret'] as const);
          const sets: string[] = [];
          const values: unknown[] = [];
          for (const field of fields) {
            const value = row[field] as string | null;
            if (!value) continue;
            scanned += 1;
            const next = rewrite(String(value));
            if (next) {
              values.push(next);
              sets.push(`${field} = $${values.length}`);
              batchRewritten += 1;
              rewritten += 1;
            }
          }
          if (sets.length) {
            values.push(row.id);
            await client.query(`update ${table} set ${sets.join(', ')} where id = $${values.length}`, values);
          }
        }
        await client.query('commit');
        if (res.rows.length) {
          batches += 1;
          progress(table, res.rows.length, batchRewritten);
        }
        if (res.rows.length < batchSize) break;
      }
    }
    return { activeKeyId, scanned, rewritten, batches };
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    if (locked) await client.query(`select pg_advisory_unlock(hashtext($1))`, ['evenfall_secret_rotation']).catch(() => {});
    client.release();
  }
}
