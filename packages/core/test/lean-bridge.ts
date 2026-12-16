import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decideFindingTransition } from '../src/index.ts';

/**
 * Bridge between proofs/FindingLifecycle.lean and packages/core/src/index.ts.
 *
 * `proofs/Bridge.lean` prints the Lean model's transition table (28 rows) and
 * scripts/check-lean.sh runs this test with EV_LEAN_TABLE pointing at that
 * output. Every row is compared against the real decideFindingTransition.
 *
 * The ignore window in the table is the model's `ignoreActive` boolean:
 *   1 -> existing.ignoredUntil an hour in the future (not expired)
 *   0 -> no ignoredUntil, which the code treats the same as an expired window
 */

const tablePath = process.env.EV_LEAN_TABLE
  ? path.resolve(process.env.EV_LEAN_TABLE)
  : fileURLToPath(new URL('../../../.tools/lean-table.tsv', import.meta.url));
if (!existsSync(tablePath)) {
  throw new Error(`no Lean transition table at ${tablePath}; run bash scripts/check-lean.sh to build it before this bridge test`);
}

test(
  'the Lean transition table matches decideFindingTransition on all 28 inputs',
  () => {
    const lines = readFileSync(tablePath, 'utf8').trim().split(/\r?\n/);
    const header = lines[0];
    assert.equal(header, 'existing\tpresent\truleIgnored\tstatus\tcreated\tregressed\tnewlyIgnored');
    const rows = lines.slice(1).map((line) => line.split('\t'));
    assert.equal(rows.length, 28, 'table must cover every existing x present x ruleIgnored combination');

    const now = new Date('2026-06-01T12:00:00.000Z');
    const future = new Date(now.getTime() + 3600_000).toISOString();
    const seen = new Set<string>();
    for (const [existingLabel, presentFlag, ruleFlag, status, created, regressed, newlyIgnored] of rows) {
      seen.add(`${existingLabel}|${presentFlag}|${ruleFlag}`);
      let existing: { status: 'open' | 'fixed' | 'ignored'; ignoredUntil?: string | null } | null;
      if (existingLabel === 'none') {
        existing = null;
      } else {
        const [st, active] = existingLabel.split(':');
        existing = { status: st as 'open' | 'fixed' | 'ignored', ignoredUntil: active === '1' ? future : null };
      }
      const actual = decideFindingTransition({
        existing,
        present: presentFlag === '1',
        ruleIgnored: ruleFlag === '1',
        now,
      });
      const label = `${existingLabel} present=${presentFlag} ruleIgnored=${ruleFlag}`;
      assert.equal(actual.status, status, `status mismatch for ${label}`);
      assert.equal(actual.created, created === '1', `created mismatch for ${label}`);
      assert.equal(actual.regressed, regressed === '1', `regressed mismatch for ${label}`);
      assert.equal(actual.newlyIgnored, newlyIgnored === '1', `newlyIgnored mismatch for ${label}`);
    }
    assert.equal(seen.size, 28, 'all 28 inputs must appear exactly once');
  },
);
