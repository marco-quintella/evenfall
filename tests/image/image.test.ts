import test from 'node:test';
import assert from 'node:assert/strict';
import { scanImage } from '../../packages/scanners/src/index.ts';

const ref = process.env.EVENFALL_IMAGE_FIXTURE ?? 'localhost:5000/evenfall-fixture:1.0.0';
const insecure = process.env.EVENFALL_IMAGE_INSECURE === '1';

test('real Trivy remote registry scan reports the vulnerable fixture package and digest', async () => {
  const result = await scanImage(ref, 'oci-fixture-target', {
    timeoutMs: 240_000,
    insecure,
    cacheDir: process.env.EVENFALL_TRIVY_CACHE || undefined,
  });
  assert.deepEqual(result.errors, [], result.errors.map((e) => e.message).join('; '));
  assert.match(result.digest ?? '', /^sha256:[a-f0-9]{64}$/i, 'scan resolves an image digest');
  const lodash = result.findings.find((f) => f.packageName === 'lodash' && f.packageVersion === '4.17.15');
  assert.ok(lodash, `expected lodash 4.17.15 finding, got ${result.findings.length} findings`);
  assert.equal(lodash.category, 'container');
  assert.equal(lodash.scanner, 'trivy');
  assert.ok(['critical', 'high', 'medium'].includes(lodash.severity), `unexpected severity ${lodash.severity}`);
  assert.match(lodash.cve ?? '', /^CVE-\d{4}-\d+$/);
  assert.equal(lodash.ruleId, lodash.cve);
});
