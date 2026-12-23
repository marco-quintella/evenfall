import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';

export type Queryable = pg.Pool | pg.PoolClient;

export function createPool(connectionString: string): pg.Pool {
  return new pg.Pool({ connectionString, max: 8 });
}

export async function tx<T>(pool: pg.Pool, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

const MIGRATIONS_DIR = path.join(import.meta.dirname, '..', 'migrations');

export async function migrate(pool: pg.Pool): Promise<string[]> {
  const client = await pool.connect();
  const applied: string[] = [];
  try {
    await client.query('select pg_advisory_lock(hashtext($1))', ['evenfall_migrate']);
    await client.query(`create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())`);
    const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
    const done = new Set((await client.query('select name from schema_migrations')).rows.map((r) => r.name as string));
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = await readFile(path.join(MIGRATIONS_DIR, file), 'utf8');
      await client.query('begin');
      try {
        await client.query(sql);
        await client.query('insert into schema_migrations (name) values ($1)', [file]);
        await client.query('commit');
        applied.push(file);
      } catch (err) {
        await client.query('rollback');
        throw new Error(`migration ${file} failed: ${(err as Error).message}`);
      }
    }
    return applied;
  } finally {
    await client.query('select pg_advisory_unlock(hashtext($1))', ['evenfall_migrate']).catch(() => {});
    client.release();
  }
}

const TABLES = [
  'event_replays', 'outbound_events', 'alert_deliveries', 'alerts', 'error_events', 'error_issues', 'finding_ignores', 'findings',
  'scans', 'scan_targets', 'project_keys', 'project_members', 'github_check_runs', 'github_repositories',
  'github_installations', 'github_webhook_deliveries', 'api_tokens', 'projects', 'settings', 'sessions',
  'invitations', 'audit_events', 'users', 'jobs',
];

export async function resetDb(pool: Queryable): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await pool.query(`truncate table ${TABLES.join(', ')} restart identity cascade`);
      return;
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code !== '40P01' || attempt >= 5) throw err;
      await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
    }
  }
}

export interface JobRow {
  id: string;
  queue: string;
  payload: Record<string, unknown>;
  status: string;
  attempts: number;
  run_at: Date;
  locked_at: Date | null;
  last_error: string | null;
}

export async function enqueue(client: Queryable, queue: string, payload: Record<string, unknown>, runAt?: Date | null): Promise<string> {
  const res = await client.query(
    `insert into jobs (queue, payload, run_at) values ($1, $2, coalesce($3::timestamptz, now())) returning id`,
    [queue, JSON.stringify(payload), runAt ?? null],
  );
  return String(res.rows[0].id);
}

export async function claimJob(pool: pg.Pool, queue?: string): Promise<JobRow | null> {
  const res = await pool.query(
    `update jobs set status = 'running', locked_at = now(), attempts = attempts + 1
     where id = (
       select id from jobs
       where (
         (status = 'pending' and run_at <= now())
         or (status = 'running' and locked_at < now() - interval '15 minutes' and attempts < 3)
       )
       and ($1::text is null or queue = $1)
       order by id
       limit 1
       for update skip locked
     )
     returning id, queue, payload, status, attempts, run_at, locked_at, last_error`,
    [queue ?? null],
  );
  return (res.rows[0] as JobRow | undefined) ?? null;
}

export async function completeJob(client: Queryable, id: string): Promise<void> {
  await client.query(`update jobs set status = 'done', locked_at = null where id = $1`, [id]);
}

export async function failJob(client: Queryable, id: string, error: string, retryAt: Date | null): Promise<void> {
  if (retryAt) {
    await client.query(`update jobs set status = 'pending', last_error = $2, run_at = $3, locked_at = null where id = $1`, [id, error, retryAt]);
  } else {
    await client.query(`update jobs set status = 'failed', last_error = $2, locked_at = null where id = $1`, [id, error]);
  }
}

export async function getSetting<T>(client: Queryable, key: string): Promise<T | null> {
  const res = await client.query(`select value from settings where key = $1`, [key]);
  return (res.rows[0]?.value as T | undefined) ?? null;
}

export async function putSetting(client: Queryable, key: string, value: unknown): Promise<void> {
  await client.query(
    `insert into settings (key, value, updated_at) values ($1, $2, now())
     on conflict (key) do update set value = excluded.value, updated_at = now()`,
    [key, JSON.stringify(value)],
  );
}
