import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createPool, enqueue, migrate, resetDb } from '../../../packages/db/src/index.ts';
import { processEventGroup } from '../src/worker.ts';

/**
 * Conformance bridge for specs/EventGrouping.tla.
 *
 * These tests call the real processEventGroup against Postgres. They are the
 * link between the TLA+ model and the code: the model says the row lock and
 * the processed_at check make every event increment event_count exactly once;
 * these tests fail if that code path is broken.
 *
 * Covered code: apps/worker/src/worker.ts processEventGroup, plus the
 * transaction helper in packages/db/src/index.ts.
 */

const url = process.env.DATABASE_URL ?? 'postgres://evenfall:evenfall@127.0.0.1:55432/evenfall';
const pool = createPool(url);

after(async () => {
  await pool.end();
});

beforeEach(async () => {
  await migrate(pool);
  await resetDb(pool);
});

async function seedProject() {
  const res = await pool.query(`insert into projects (name, slug) values ('verify', 'verify') returning id`);
  return res.rows[0].id as string;
}

function eventPayload(id: string, message: string) {
  return {
    event_id: id,
    timestamp: Math.floor(Date.now() / 1000),
    release: 'verify@1.0.0+aaaaaaa',
    level: 'error',
    exception: {
      values: [
        {
          type: 'TypeError',
          value: message,
          stacktrace: { frames: [{ filename: 'src/checkout.ts', function: 'checkout', lineno: 4, in_app: true }] },
        },
      ],
    },
  };
}

async function seedEvent(projectId: string, id: string, message: string): Promise<string> {
  const uuid = `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`;
  const res = await pool.query(
    `insert into error_events (project_id, event_id, payload, release) values ($1, $2, $3, 'verify@1.0.0+aaaaaaa') returning id`,
    [projectId, uuid, JSON.stringify(eventPayload(id, message))],
  );
  return String(res.rows[0].id);
}

test('two concurrent workers on the same event row increment event_count exactly once', async () => {
  const projectId = await seedProject();
  const eventRowId = await seedEvent(projectId, 'a0000000000040008000000000000001', 'Cannot read total for cart 1');

  // Release both workers at the same instant so the race is deterministic:
  // the second worker must wait on the event row lock until the first commits.
  let arrivals = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const beforeRead = async () => {
    arrivals += 1;
    if (arrivals === 2) release();
    await gate;
  };

  const results = await Promise.allSettled([
    processEventGroup(pool, eventRowId, new Date(), { beforeRead }),
    processEventGroup(pool, eventRowId, new Date(), { beforeRead }),
  ]);
  assert.deepEqual(results.map((r) => r.status), ['fulfilled', 'fulfilled']);

  const issues = await pool.query(`select * from error_issues`);
  assert.equal(issues.rows.length, 1);
  assert.equal(issues.rows[0].event_count, 1, 'one event is counted once, not once per worker');
  const event = (await pool.query(`select processed_at from error_events where id = $1`, [eventRowId])).rows[0];
  assert.ok(event.processed_at);
  const duplicates = results.filter((r) => r.status === 'fulfilled' && (r.value as any)?.duplicate === true).length;
  assert.equal(duplicates, 1, 'the second worker takes the duplicate path');
});

test('four distinct events for an existing issue processed concurrently are all counted', async () => {
  const projectId = await seedProject();
  // Create the issue (and the row the workers lock) first.
  const seed = await seedEvent(projectId, 'b0000000000040008000000000000000', 'Cannot read total for cart 200');
  await processEventGroup(pool, seed);

  const rows: string[] = [];
  for (let i = 1; i <= 4; i++) {
    rows.push(await seedEvent(projectId, `b000000000004000800000000000000${i}`, `Cannot read total for cart ${200 + i}`));
  }
  const results = await Promise.allSettled(rows.map((id) => processEventGroup(pool, id)));
  for (const r of results) assert.equal(r.status, 'fulfilled', r.status === 'rejected' ? String(r.reason?.message ?? r.reason) : '');
  const issues = await pool.query(`select * from error_issues`);
  assert.equal(issues.rows.length, 1);
  assert.equal(issues.rows[0].event_count, 5);
  const processed = (await pool.query(`select count(*)::int as n from error_events where processed_at is not null`)).rows[0].n;
  assert.equal(processed, 5);
});

test('reprocessing an already processed event is a no-op', async () => {
  const projectId = await seedProject();
  const eventRowId = await seedEvent(projectId, 'c0000000000040008000000000000001', 'repeat');
  await processEventGroup(pool, eventRowId);
  const second = await processEventGroup(pool, eventRowId);
  assert.equal((second as any).duplicate, true);
  assert.equal((await pool.query(`select event_count from error_issues`)).rows[0].event_count, 1);
});

test('two first events for the same new fingerprint: unique constraint rejects one, the retry lands, count is 2', async () => {
  const projectId = await seedProject();
  const first = await seedEvent(projectId, 'd0000000000040008000000000000001', 'brand new crash 1');
  const second = await seedEvent(projectId, 'd0000000000040008000000000000002', 'brand new crash 2');
  // Both events have the same grouping fingerprint (same type, frame and message template).
  // The first insert wins; the other transaction fails on the unique constraint and its job retries.
  const settled = await Promise.allSettled([processEventGroup(pool, first), processEventGroup(pool, second)]);
  const rejected = settled.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
  const fulfilled = settled.filter((r) => r.status === 'fulfilled') as PromiseFulfilledResult<any>[];
  assert.equal(fulfilled.length, 1);
  if (rejected.length === 1) {
    assert.match(String(rejected[0].reason?.message ?? rejected[0].reason), /duplicate key|unique/i);
    // That event row is still pending, so the retried job processes it normally.
    await processEventGroup(pool, rejected[0] === settled[0] ? first : second);
  } else {
    // If the scheduler happened to run them one after the other, the second saw the issue row.
    await processEventGroup(pool, second);
  }
  const issues = await pool.query(`select * from error_issues`);
  assert.equal(issues.rows.length, 1);
  assert.equal(issues.rows[0].event_count, 2);
});

test('a queued duplicate job payload is harmless because the job claims and processes once per event', async () => {
  const projectId = await seedProject();
  const eventRowId = await seedEvent(projectId, 'e0000000000040008000000000000001', 'queued twice');
  // Same job payload queued twice, as after a crash between commit and ack.
  await enqueue(pool, 'event.group', { eventRowId });
  await enqueue(pool, 'event.group', { eventRowId });
  const jobs = await pool.query(`select count(*)::int as n from jobs where queue = 'event.group'`);
  assert.equal(jobs.rows[0].n, 2);
  await processEventGroup(pool, eventRowId);
  await processEventGroup(pool, eventRowId);
  assert.equal((await pool.query(`select event_count from error_issues`)).rows[0].event_count, 1);
});
