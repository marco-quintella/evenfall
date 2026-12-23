import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import {
  normalizeSeverity,
  secretFingerprint,
  dependencyFingerprint,
  iacFingerprint,
  sastFingerprint,
  normalizeMessage,
  ignoreRuleMatches,
  globToRegExp,
  parseSentryEvent,
  issueFingerprint,
  issueTitle,
  culpritOf,
  topInAppFrame,
  normalizeFramePath,
  sameFile,
  extractCommit,
  isPrivateHostname,
  decideFindingTransition,
  containerFingerprint,
  parseGateThreshold,
  evaluateGate,
  encryptSecret,
  decryptSecret,
  encryptedSecretKeyId,
  isEncryptedSecret,
  secretKeyring,
} from '../src/index.ts';

test('normalizeSeverity maps scanner words', () => {
  assert.equal(normalizeSeverity('CRITICAL'), 'critical');
  assert.equal(normalizeSeverity('High'), 'high');
  assert.equal(normalizeSeverity('moderate'), 'medium');
  assert.equal(normalizeSeverity('WARNING'), 'medium');
  assert.equal(normalizeSeverity('LOW'), 'low');
  assert.equal(normalizeSeverity('unknown'), 'info');
  assert.equal(normalizeSeverity(undefined), 'info');
});

test('fingerprints are stable and change with each input that matters', () => {
  const base = secretFingerprint('aws-access-token', 'src/config.ts', 'AKIA123');
  assert.equal(base, secretFingerprint('aws-access-token', 'src/config.ts', 'AKIA123'));
  assert.notEqual(base, secretFingerprint('aws-access-token', 'src/config.ts', 'AKIA456'));
  assert.notEqual(base, secretFingerprint('aws-access-token', 'src/other.ts', 'AKIA123'));
  assert.notEqual(base, secretFingerprint('generic-api-key', 'src/config.ts', 'AKIA123'));

  const dep = dependencyFingerprint('npm', 'lodash', '4.17.15', 'CVE-2020-8203');
  assert.notEqual(dep, dependencyFingerprint('npm', 'lodash', '4.17.16', 'CVE-2020-8203'));

  const iac = iacFingerprint('DS002', 'Dockerfile', 'Dockerfile:root');
  assert.notEqual(iac, iacFingerprint('DS002', 'Dockerfile', 'Dockerfile:app'));

  const sast = sastFingerprint('evenfall.js-sql-string-concat', 'src/checkout.ts', 'db.query(\n  a + b )', 'handler');
  assert.equal(sast, sastFingerprint('evenfall.js-sql-string-concat', 'src/checkout.ts', 'db.query(  a + b )', 'handler'));
  assert.notEqual(sast, sastFingerprint('evenfall.js-sql-string-concat', 'src/checkout.ts', 'db.query(a)', 'handler'));
});

test('secretFingerprint separates leaks of the same rule in one file by location', () => {
  assert.notEqual(
    secretFingerprint('aws-access-token', 'src/config.ts', 'REDACTED', 4),
    secretFingerprint('aws-access-token', 'src/config.ts', 'REDACTED', 9),
  );
  assert.equal(
    secretFingerprint('aws-access-token', 'src/config.ts', 'REDACTED', 4),
    secretFingerprint('aws-access-token', 'src/config.ts', 'REDACTED', '4'),
  );
});

test('isPrivateHostname blocks loopback, LAN, link-local, CGNAT and IPv6 literals', () => {
  for (const host of ['localhost', 'api.localhost', 'svc.internal', '127.0.0.1', '10.1.2.3', '172.16.0.5', '172.31.255.254', '192.168.1.9', '169.254.1.1', '100.64.0.1', '[::1]', '0.0.0.0']) {
    assert.equal(isPrivateHostname(host), true, host);
  }
  for (const host of ['example.com', '8.8.8.8', '172.32.0.1', '192.169.0.1', '100.128.0.1']) {
    assert.equal(isPrivateHostname(host), false, host);
  }
});

test('issueFingerprint expands the Sentry {{ default }} placeholder', () => {
  const base = issueFingerprint({ exceptionType: 'TypeError', message: 'boom', frames: [], sdkFingerprint: null });
  assert.equal(issueFingerprint({ exceptionType: 'TypeError', message: 'boom', frames: [], sdkFingerprint: ['{{ default }}'] }), base);
  assert.notEqual(issueFingerprint({ exceptionType: 'TypeError', message: 'boom', frames: [], sdkFingerprint: ['{{ default }}', 'tenant'] }), base);
});

test('normalizeMessage collapses ids and numbers', () => {
  const a = normalizeMessage('User 12345 not found for req 9f2c1ab4e7b04d0fa5c3 at 0xdeadbeef');
  const b = normalizeMessage('User 777 not found for req ab12cd34ef56 at 0x1234');
  assert.equal(a, b);
  assert.equal(a, 'user <n> not found for req <hex> at <hex>');
  assert.equal(normalizeMessage('Invalid id 550e8400-e29b-41d4-a716-446655440000'), 'invalid id <uuid>');
});

test('extractCommit reads commits out of release strings', () => {
  assert.equal(extractCommit('store-api@1.4.0+6a1f2c9'), '6a1f2c9');
  assert.equal(extractCommit('store-api@1.4.0+1234567'), '1234567');
  assert.equal(extractCommit('release-1234567'), null);
  assert.equal(extractCommit('store-api@1.4.0'), null);
  assert.equal(extractCommit('2024.01.15'), null);
  assert.equal(
    extractCommit('web-' + 'A'.repeat(40)),
    'a'.repeat(40),
  );
  assert.equal(extractCommit('v1-abcdef0'), 'abcdef0');
});

const sampleEvent = {
  event_id: '9f2c1ab4e7b04d0fa5c3a1b2c3d4e5f6',
  timestamp: 1734000000.123,
  release: 'store-api@1.4.0+6a1f2c9',
  environment: 'production',
  level: 'error',
  exception: {
    values: [
      {
        type: 'TypeError',
        value: 'Cannot read properties of undefined (reading "total")',
        stacktrace: {
          frames: [
            { filename: 'node_modules/express/lib/router.js', function: 'route', lineno: 8, in_app: false },
            { filename: 'src/cart.ts', function: 'loadCart', lineno: 12, in_app: true },
            { filename: 'src/checkout.ts', function: 'checkout', lineno: 42, in_app: true },
          ],
        },
      },
    ],
  },
  user: { id: 'u_8812' },
  request: { url: 'https://shop.example.com/checkout' },
  tags: [{ key: 'region', value: 'br' }],
  breadcrumbs: { values: [{ message: 'clicked pay' }] },
};

test('parseSentryEvent reads exception, frames newest first and metadata', () => {
  const parsed = parseSentryEvent(sampleEvent);
  assert.equal(parsed.exceptionType, 'TypeError');
  assert.equal(parsed.message, 'Cannot read properties of undefined (reading "total")');
  assert.equal(parsed.release, 'store-api@1.4.0+6a1f2c9');
  assert.equal(parsed.environment, 'production');
  assert.equal(parsed.frames.length, 3);
  assert.equal(parsed.frames[0].file, 'src/checkout.ts');
  assert.equal(parsed.frames[0].line, 42);
  assert.equal(parsed.frames[0].inApp, true);
  assert.equal(parsed.frames[2].file, 'node_modules/express/lib/router.js');
  assert.equal(parsed.userKey, 'u_8812');
  assert.equal(parsed.tags.region, 'br');
  assert.equal(parsed.requestUrl, 'https://shop.example.com/checkout');
  assert.equal(parsed.breadcrumbs.length, 1);
  assert.equal(parsed.eventId, sampleEvent.event_id);
});

test('grouping collapses messages that differ only by ids or numbers', () => {
  const a = issueFingerprint({ exceptionType: 'HttpError', message: 'Order 1001 failed', frames: [{ file: 'src/api.ts', fn: 'handler', line: 10, inApp: true }], sdkFingerprint: null });
  const b = issueFingerprint({ exceptionType: 'HttpError', message: 'Order 2002 failed', frames: [{ file: 'src/api.ts', fn: 'handler', line: 99, inApp: true }], sdkFingerprint: null });
  assert.equal(a, b);
  const c = issueFingerprint({ exceptionType: 'HttpError', message: 'Order 1001 failed', frames: [{ file: 'src/other.ts', fn: 'handler', line: 10, inApp: true }], sdkFingerprint: null });
  assert.notEqual(a, c);
  const withSdk = issueFingerprint({ exceptionType: 'HttpError', message: 'Order 1001 failed', frames: [], sdkFingerprint: ['custom', 'group'] });
  assert.equal(withSdk, issueFingerprint({ exceptionType: null, message: null, frames: [], sdkFingerprint: ['custom', 'group'] }));
  assert.notEqual(withSdk, a);
});

test('issueTitle and culpritOf produce readable text', () => {
  const parsed = parseSentryEvent(sampleEvent);
  const input = {
    exceptionType: parsed.exceptionType,
    message: parsed.message,
    frames: parsed.frames,
    sdkFingerprint: parsed.sdkFingerprint,
  };
  assert.equal(issueTitle(input), 'TypeError: Cannot read properties of undefined (reading "total")');
  assert.equal(issueTitle({ exceptionType: null, message: null, frames: [], sdkFingerprint: null }), 'Unnamed error');
  assert.equal(culpritOf(parsed.frames), 'checkout (src/checkout.ts)');
  assert.equal(topInAppFrame(parsed.frames)?.fn, 'checkout');
});

test('frame paths normalise across roots and match finding paths', () => {
  assert.equal(normalizeFramePath('C:\\repo\\src\\checkout.ts'), 'src/checkout.ts');
  assert.equal(normalizeFramePath('/home/ci/app/services/api/src/cart.ts'), 'src/cart.ts');
  assert.equal(normalizeFramePath('/repo/src/cart.ts', '/repo/'), 'src/cart.ts');
  assert.ok(sameFile('src/checkout.ts', '/home/runner/work/repo/src/checkout.ts'));
  assert.ok(sameFile('src/checkout.ts', 'src/checkout.ts'));
  assert.ok(!sameFile('src/checkout.ts', 'src/checkout.tsx'));
  assert.ok(!sameFile(null, 'src/checkout.ts'));
});

test('ignore rules match by fingerprint, rule and glob and respect expiry', () => {
  const now = new Date('2026-12-16T12:00:00Z');
  const finding = { fingerprint: 'fp1', ruleId: 'evenfall.js-eval', filePath: 'src/checkout.ts' };
  assert.ok(ignoreRuleMatches({ fingerprint: 'fp1' }, finding, now));
  assert.ok(!ignoreRuleMatches({ fingerprint: 'fp2' }, finding, now));
  assert.ok(ignoreRuleMatches({ ruleId: 'evenfall.js-eval', pathGlob: 'src/*.ts' }, finding, now));
  assert.ok(!ignoreRuleMatches({ ruleId: 'evenfall.js-eval', pathGlob: 'lib/*.ts' }, finding, now));
  assert.ok(ignoreRuleMatches({ ruleId: 'x', expiresAt: '2026-12-17T00:00:00Z' }, { ...finding, ruleId: 'x' }, now));
  assert.ok(!ignoreRuleMatches({ ruleId: 'x', expiresAt: '2026-12-16T11:59:59Z' }, { ...finding, ruleId: 'x' }, now));
  assert.ok(!ignoreRuleMatches({}, finding, now));
  assert.ok(globToRegExp('src/**/*.ts').test('src/a/b/c.ts'));
  assert.ok(!globToRegExp('src/*.ts').test('src/a/b.ts'));
});

test('lifecycle transitions cover open, fixed, ignored and regressed', () => {
  const now = new Date('2026-12-16T12:00:00Z');
  assert.deepEqual(decideFindingTransition({ existing: null, present: true, ruleIgnored: false, now }), {
    status: 'open', created: true, regressed: false, newlyIgnored: false,
  });
  assert.deepEqual(decideFindingTransition({ existing: { status: 'open' }, present: true, ruleIgnored: false, now }), {
    status: 'open', created: false, regressed: false, newlyIgnored: false,
  });
  assert.deepEqual(decideFindingTransition({ existing: { status: 'open' }, present: false, ruleIgnored: false, now }), {
    status: 'fixed', created: false, regressed: false, newlyIgnored: false,
  });
  assert.deepEqual(decideFindingTransition({ existing: { status: 'fixed' }, present: true, ruleIgnored: false, now }), {
    status: 'open', created: false, regressed: true, newlyIgnored: false,
  });
  assert.deepEqual(decideFindingTransition({ existing: { status: 'fixed' }, present: false, ruleIgnored: false, now }), {
    status: 'fixed', created: false, regressed: false, newlyIgnored: false,
  });
  assert.deepEqual(decideFindingTransition({ existing: { status: 'open' }, present: true, ruleIgnored: true, now }), {
    status: 'ignored', created: false, regressed: false, newlyIgnored: true,
  });
  assert.deepEqual(decideFindingTransition({ existing: null, present: true, ruleIgnored: true, now }), {
    status: 'ignored', created: true, regressed: false, newlyIgnored: true,
  });
  // ignore expired and the finding is still there: back to open and counted as a regression
  assert.deepEqual(
    decideFindingTransition({ existing: { status: 'ignored', ignoredUntil: '2026-12-15T00:00:00Z' }, present: true, ruleIgnored: false, now }),
    { status: 'open', created: false, regressed: true, newlyIgnored: false },
  );
  // ignore still active keeps it ignored
  assert.deepEqual(
    decideFindingTransition({ existing: { status: 'ignored', ignoredUntil: '2026-12-20T00:00:00Z' }, present: true, ruleIgnored: false, now }),
    { status: 'ignored', created: false, regressed: false, newlyIgnored: false },
  );
  // ignored finding absent after the ignore expired becomes fixed
  assert.deepEqual(
    decideFindingTransition({ existing: { status: 'ignored', ignoredUntil: '2026-12-15T00:00:00Z' }, present: false, ruleIgnored: false, now }),
    { status: 'fixed', created: false, regressed: false, newlyIgnored: false },
  );
});

test('container fingerprints are target scoped and stable across tags and digests', () => {
  const a = containerFingerprint('target-a', 'debian', 'openssl', '1.1.1', 'CVE-2023-0001');
  const b = containerFingerprint('target-b', 'debian', 'openssl', '1.1.1', 'CVE-2023-0001');
  assert.notEqual(a, b, 'same package in two image targets stays distinct');
  assert.equal(a, containerFingerprint('target-a', 'debian', 'openssl', '1.1.1', 'CVE-2023-0001'));
  assert.notEqual(a, containerFingerprint('target-a', 'debian', 'openssl', '1.1.1p1', 'CVE-2023-0001'));
});

test('gate thresholds and evaluation block only new risk at or above the threshold', () => {
  assert.equal(parseGateThreshold(undefined)?.raw, 'new:high');
  assert.equal(parseGateThreshold('new:critical')?.threshold, 'critical');
  assert.equal(parseGateThreshold('none')?.mode, 'none');
  assert.equal(parseGateThreshold('new:urgent'), null);
  const base = { fingerprint: 'f1', ruleId: 'R1', title: 'legacy', category: 'sast', filePath: 'a.ts', packageName: null, packageVersion: null, fixedVersion: null, cve: null, imageRef: null, imageDigest: null, targetName: 'repository' };
  const findings = [
    { ...base, fingerprint: 'f1', transition: 'new' as const, severity: 'medium' as const, title: 'new medium' },
    { ...base, fingerprint: 'f2', transition: 'regressed' as const, severity: 'high' as const, title: 'regressed high' },
    { ...base, fingerprint: 'f3', transition: 'new' as const, severity: 'low' as const, title: 'new low' },
  ];
  const gate = evaluateGate(findings, 'new:high');
  assert.ok(gate);
  assert.equal(gate.passed, false);
  assert.equal(gate.counts.blocking, 1);
  assert.equal(gate.counts.new, 2);
  assert.equal(gate.counts.regressed, 1);
  assert.equal(gate.findings[0].severity, 'high');
  assert.equal(gate.findings.find((f) => f.fingerprint === 'f1')?.blocking, false);
  assert.equal(evaluateGate(findings, 'new:critical')?.passed, true);
  assert.equal(evaluateGate(findings, 'new:medium')?.counts.blocking, 2);
  assert.equal(evaluateGate(findings, 'none')?.passed, true);
});

test('registry secrets encrypt at rest and round trip', () => {
  const env = { EVENFALL_SECRET_KEY: 'unit-secret-key', EVENFALL_ACTIVE_KEY_ID: 'k1' } as NodeJS.ProcessEnv;
  const encrypted = encryptSecret('registry-token-value', env);
  assert.match(encrypted, /^enc:v2:k1:/);
  assert.equal(encrypted.includes('registry-token-value'), false);
  assert.equal(isEncryptedSecret(encrypted), true);
  assert.equal(encryptedSecretKeyId(encrypted), 'k1');
  assert.equal(decryptSecret(encrypted, env), 'registry-token-value');
  assert.throws(() => decryptSecret(encrypted, { EVENFALL_SECRET_KEY: 'other', EVENFALL_ACTIVE_KEY_ID: 'k1' } as NodeJS.ProcessEnv));
});

test('keyring decrypts legacy v1 and mixed v2 rows and writes with the active key', () => {
  const oldEnv = { EVENFALL_SECRET_KEY: 'old-secret', EVENFALL_ACTIVE_KEY_ID: 'k1' } as NodeJS.ProcessEnv;
  const newEnv = {
    EVENFALL_SECRET_KEY: 'new-secret',
    EVENFALL_ACTIVE_KEY_ID: 'k2',
    EVENFALL_OLD_SECRET_KEYS: JSON.stringify({ k1: 'old-secret' }),
  } as NodeJS.ProcessEnv;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', createHash('sha256').update('old-secret').digest(), iv);
  const data = Buffer.concat([cipher.update('legacy-v1-value', 'utf8'), cipher.final()]);
  const v1 = `enc:v1:${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${data.toString('hex')}`;
  const oldV2 = encryptSecret('old-v2-value', oldEnv);
  assert.equal(decryptSecret(v1, newEnv), 'legacy-v1-value');
  assert.equal(decryptSecret(oldV2, newEnv), 'old-v2-value');
  const fresh = encryptSecret('fresh-value', newEnv);
  assert.match(fresh, /^enc:v2:k2:/);
  assert.equal(decryptSecret(fresh, newEnv), 'fresh-value');
  assert.deepEqual([...secretKeyring(newEnv).keys.keys()].sort(), ['k1', 'k2']);
  assert.throws(() => decryptSecret('enc:v2:missing:aa:bb:cc', newEnv), /unknown secret key id/);
  assert.throws(() => secretKeyring({ ...newEnv, EVENFALL_OLD_SECRET_KEYS: 'not-json' } as NodeJS.ProcessEnv), /JSON object/);
  assert.throws(() => secretKeyring({ ...newEnv, EVENFALL_OLD_SECRET_KEYS: JSON.stringify({ k2: 'different' }) } as NodeJS.ProcessEnv), /conflicts/);
});
