import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseGitleaks,
  parseTrivy,
  parseSemgrep,
  parseTrivyImage,
  gitleaksSeverity,
  defaultBins,
  BUNDLED_RULES,
} from '../src/index.ts';
import { existsSync } from 'node:fs';

test('gitleaks output maps to secret findings with stable fingerprints', () => {
  const raw = [
    {
      RuleID: 'aws-access-token',
      Description: 'Identified a pattern that may indicate AWS credentials.',
      File: 'src/config.ts',
      StartLine: 3,
      Secret: 'AKIAIOSFODNN7REALKEY',
      Match: 'const key = "AKIAIOSFODNN7REALKEY"',
    },
    {
      RuleID: 'generic-api-key',
      Description: 'Detected a Generic API Key',
      File: 'src/payments.ts',
      StartLine: 9,
      Secret: 'sk_live_51H8xyzabcdefghij',
    },
  ];
  const [aws, generic] = parseGitleaks(raw);
  assert.equal(aws.category, 'secret');
  assert.equal(aws.scanner, 'gitleaks');
  assert.equal(aws.ruleId, 'aws-access-token');
  assert.equal(aws.severity, 'critical');
  assert.equal(aws.filePath, 'src/config.ts');
  assert.equal(aws.line, 3);
  assert.equal(generic.severity, 'high');
  assert.match(aws.fingerprint, /^[0-9a-f]{32}$/);
  assert.notEqual(aws.fingerprint, generic.fingerprint);
  assert.equal(parseGitleaks([]).length, 0);
  assert.equal(parseGitleaks(null).length, 0);
  assert.equal(gitleaksSeverity('private-key'), 'critical');
  assert.equal(gitleaksSeverity('some-custom-rule'), 'medium');
});

test('trivy vulnerabilities and misconfigurations map to dependency and iac findings', () => {
  const raw = {
    SchemaVersion: 2,
    Results: [
      {
        Target: 'package-lock.json',
        Class: 'lang-pkgs',
        Type: 'npm',
        Vulnerabilities: [
          {
            VulnerabilityID: 'CVE-2020-8203',
            PkgName: 'lodash',
            InstalledVersion: '4.17.15',
            FixedVersion: '4.17.19',
            Severity: 'HIGH',
            Title: 'Prototype Pollution in lodash',
            Description: 'lodash before 4.17.19 is vulnerable to prototype pollution',
            CweIDs: ['CWE-1321'],
          },
        ],
      },
      {
        Target: 'Dockerfile',
        Class: 'config',
        Type: 'dockerfile',
        Misconfigurations: [
          {
            ID: 'DS002',
            AVDID: 'AVD-DS-0002',
            Title: 'Image user should not be root',
            Description: 'Running containers with root user is dangerous',
            Resolution: 'Add a USER statement with a non-root user',
            Severity: 'HIGH',
            CauseMetadata: { StartLine: 1, EndLine: 6, Resource: '' },
          },
        ],
      },
    ],
  };
  const findings = parseTrivy(raw);
  assert.equal(findings.length, 2);
  const dep = findings.find((f) => f.category === 'dependency')!;
  assert.equal(dep.ruleId, 'CVE-2020-8203');
  assert.equal(dep.severity, 'high');
  assert.equal(dep.packageName, 'lodash');
  assert.equal(dep.packageVersion, '4.17.15');
  assert.equal(dep.fixedVersion, '4.17.19');
  assert.equal(dep.cve, 'CVE-2020-8203');
  assert.equal(dep.cwe, 'CWE-1321');
  assert.equal(dep.filePath, 'package-lock.json');
  const iac = findings.find((f) => f.category === 'iac')!;
  assert.equal(iac.ruleId, 'DS002');
  assert.equal(iac.filePath, 'Dockerfile');
  assert.equal(iac.line, 1);
  assert.match(iac.description ?? '', /Fix: Add a USER statement/);
  assert.notEqual(dep.fingerprint, iac.fingerprint);
  assert.equal(parseTrivy({}).length, 0);
});

test('semgrep output maps to sast findings with severity from metadata', () => {
  const raw = {
    version: '1.189.0',
    results: [
      {
        check_id: 'evenfall.js-sql-string-concat',
        path: 'src/checkout.ts',
        start: { line: 17, col: 5 },
        extra: {
          message: 'SQL built by string concatenation. Use parameterized queries.',
          severity: 'ERROR',
          metadata: { cwe: 'CWE-89: Improper Neutralization of Special Elements used in an SQL Command', evenfall_severity: 'high' },
          lines: '  db.query("select * from orders where id = " + id)',
        },
      },
      {
        check_id: 'evenfall.js-eval',
        path: 'src/checkout.ts',
        start: { line: 30, col: 1 },
        extra: {
          message: 'Avoid eval().',
          severity: 'ERROR',
          metadata: { cwe: ['CWE-95: ...'], evenfall_severity: 'critical' },
          lines: '  eval(expr)',
        },
      },
    ],
  };
  const findings = parseSemgrep(raw);
  assert.equal(findings.length, 2);
  const sql = findings[0];
  assert.equal(sql.category, 'sast');
  assert.equal(sql.scanner, 'semgrep');
  assert.equal(sql.ruleId, 'evenfall.js-sql-string-concat');
  assert.equal(sql.severity, 'high');
  assert.equal(sql.cwe, 'CWE-89');
  assert.equal(sql.line, 17);
  assert.equal(findings[1].severity, 'critical');
  assert.notEqual(sql.fingerprint, findings[1].fingerprint);
  assert.equal(parseSemgrep(null).length, 0);
});

test('trivy image output maps to container findings with a resolved digest', () => {
  const digest = 'sha256:' + 'a'.repeat(64);
  const raw = {
    Metadata: { RepoDigests: [`registry.example.com/app@${digest}`], ImageID: 'sha256:' + 'b'.repeat(64) },
    Results: [
      {
        Target: 'debian 12',
        Type: 'debian',
        Vulnerabilities: [
          { VulnerabilityID: 'CVE-2024-0001', PkgName: 'openssl', InstalledVersion: '3.0.1', FixedVersion: '3.0.2', Severity: 'HIGH', Title: 'OpenSSL issue', CweIDs: ['CWE-787'] },
        ],
      },
    ],
  };
  const { findings, digest: resolved } = parseTrivyImage(raw, 'target-1');
  assert.equal(resolved, digest);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].category, 'container');
  assert.equal(findings[0].scanner, 'trivy');
  assert.equal(findings[0].ruleId, 'CVE-2024-0001');
  assert.equal(findings[0].severity, 'high');
  assert.equal(findings[0].packageName, 'openssl');
  assert.equal(findings[0].packageVersion, '3.0.1');
  assert.equal(findings[0].fixedVersion, '3.0.2');
  assert.equal(findings[0].filePath, 'debian 12');
  const otherTarget = parseTrivyImage(raw, 'target-2');
  assert.notEqual(findings[0].fingerprint, otherTarget.findings[0].fingerprint);
});

test('the bundled semgrep ruleset exists and default bins resolve', () => {
  assert.ok(existsSync(BUNDLED_RULES), 'bundled semgrep rules file exists');
  const bins = defaultBins({});
  assert.ok(bins.gitleaks.length > 0 && bins.trivy.length > 0 && bins.semgrep.length > 0);
});
