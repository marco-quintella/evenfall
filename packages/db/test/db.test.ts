import test from 'node:test';
import assert from 'node:assert/strict';
import { createPool, migrate, resetDb, enqueue, claimJob, completeJob, failJob, getSetting, putSetting, tx } from '../src/index.ts';

const url = process.env.DATABASE_URL ?? 'postgres://evenfall:evenfall@127.0.0.1:55432/evenfall';

test('migrations are idempotent and the queue claims a job exactly once', async () => {
  const pool = createPool(url);
  try {
    await migrate(pool);
    const again = await migrate(pool);
    assert.deepEqual(again, []);
    await resetDb(pool);

    const id1 = await enqueue(pool, 'event.group', { eventId: 1 });
    const id2 = await enqueue(pool, 'event.group', { eventId: 2 }, new Date(Date.now() + 60_000));

    const first = await claimJob(pool, 'event.group');
    assert.equal(first?.id, id1);
    const second = await claimJob(pool, 'event.group');
    assert.equal(second, null, 'future job is not claimable and the first is locked');

    await completeJob(pool, id1!);
    assert.equal(await claimJob(pool, 'event.group'), null);

    // failing with a retry time makes it pending again; failing without one marks it failed
    await enqueue(pool, 'prune', {});
    const job = await claimJob(pool, 'prune');
    assert.ok(job);
    await failJob(pool, job!.id, 'boom', new Date(Date.now() - 1000));
    const retried = await claimJob(pool, 'prune');
    assert.equal(retried?.id, job!.id);
    assert.equal(retried!.attempts, 2);
    await failJob(pool, job!.id, 'done failing', null);
    assert.equal(await claimJob(pool, 'prune'), null);
    void id2;
  } finally {
    await pool.end();
  }
});

test('settings round trip and tx rollback', async () => {
  const pool = createPool(url);
  try {
    await migrate(pool);
    await resetDb(pool);
    await putSetting(pool, 'smtp', { host: 'mail.example.com', port: 25 });
    assert.deepEqual(await getSetting(pool, 'smtp'), { host: 'mail.example.com', port: 25 });
    await assert.rejects(
      tx(pool, async (client) => {
        await putSetting(client, 'temp', { a: 1 });
        throw new Error('rollback me');
      }),
      /rollback me/,
    );
    assert.equal(await getSetting(pool, 'temp'), null);
  } finally {
    await pool.end();
  }
});
