import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

test('compose images track the package version and pass runtime secrets and app settings to both services', () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const compose = readFileSync(path.join(ROOT, 'docker-compose.yml'), 'utf8');
  assert.match(compose, new RegExp(`image: evenfall/api:${pkg.version.replace(/\./g, '\\.')}\\b`));
  assert.match(compose, new RegExp(`image: evenfall/worker:${pkg.version.replace(/\./g, '\\.')}\\b`));
  for (const key of ['EVENFALL_SECRET_KEY', 'EVENFALL_ACTIVE_KEY_ID', 'EVENFALL_OLD_SECRET_KEYS', 'EVENFALL_WEBHOOK_ALLOW_PRIVATE', 'GITHUB_APP_ID', 'GITHUB_APP_PRIVATE_KEY', 'GITHUB_APP_SLUG', 'GITHUB_WEBHOOK_SECRET', 'PUBLIC_URL']) {
    const matches = compose.match(new RegExp(`^\\s+${key}:`, 'gm')) ?? [];
    assert.ok(matches.length >= 2, `${key} must be wired into both api and worker, found ${matches.length}`);
  }
  assert.match(compose, /^\s+EVENFALL_METRICS_TOKEN:/m, 'EVENFALL_METRICS_TOKEN must be wired into the API');
});
