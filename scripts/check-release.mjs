import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const pkg = JSON.parse(read('package.json'));
const version = pkg.version;
const failures = [];
const expectIncludes = (rel, needle, label = needle) => {
  const text = read(rel);
  if (!text.includes(needle)) failures.push(`${rel} missing ${label}`);
};
const expectMatch = (rel, re, label) => {
  const text = read(rel);
  if (!re.test(text)) failures.push(`${rel} missing ${label}`);
};

const lock = JSON.parse(read('package-lock.json'));
if (lock.version !== version) failures.push(`package-lock.json version ${lock.version} != ${version}`);
if (lock.packages?.['']?.version !== version) failures.push(`package-lock root version ${lock.packages?.['']?.version} != ${version}`);
expectIncludes('apps/api/src/app.ts', `const APP_VERSION = '${version}'`, `app version ${version}`);
expectIncludes('bin/lib/sarif.js', `version || '${version}'`, `SARIF fallback version ${version}`);
expectMatch('docker-compose.yml', new RegExp(`image: evenfall/api:${version.replace(/\./g, '\\.')}\\b`), `api image tag ${version}`);
expectMatch('docker-compose.yml', new RegExp(`image: evenfall/worker:${version.replace(/\./g, '\\.')}\\b`), `worker image tag ${version}`);
expectIncludes('site/site.config.json', `"version": "${version}"`, `site version ${version}`);
expectIncludes('site/pages/overview.html', `v${version}`, `overview version v${version}`);
expectIncludes('SECURITY.md', `${version.split('.').slice(0, 2).join('.')}.x`, `supported minor ${version.split('.').slice(0, 2).join('.')}.x`);
expectIncludes('README.md', `v${version}`, `README version v${version}`);
for (const file of ['tests/fixtures/v0.4-upgrade.sql', 'tests/fixtures/v0.5-upgrade.sql']) {
  if (!existsSync(path.join(ROOT, file))) failures.push(`missing ${file}`);
}
const evidence = [
  'docs/verification/evidence/production-install.txt',
  'docs/verification/evidence/oci-image.txt',
  'docs/verification/evidence/upgrade-fixture.txt',
  'docs/verification/evidence/compose-smoke.txt',
  'docs/verification/evidence/restore-drill.txt',
];
for (const file of evidence) {
  if (!existsSync(path.join(ROOT, file))) {
    failures.push(`missing evidence ${file}`);
    continue;
  }
  const text = read(file);
  if (!new RegExp(`(^|[^0-9])${version.replace(/\./g, '\\.')}([^0-9]|$)`).test(text)) {
    failures.push(`${file} has no ${version} run`);
  }
}
if (failures.length) {
  console.error(`release check FAILED for ${version}:`);
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}
console.log(`release check PASSED for ${version}: version, compose tags, docs, support policy, fixture and evidence agree`);
