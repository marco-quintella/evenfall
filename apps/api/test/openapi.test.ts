import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { API_ROUTES, buildOpenApi, v1Path } from '../src/openapi.ts';

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const norm = (p: string) => p.replace(/\/+$/, '');

test('OpenAPI v1 covers every /api route registered by the app', () => {
  const source = readFileSync(path.join(ROOT, 'apps/api/src/app.ts'), 'utf8');
  const routes = new Set<string>();
  for (const m of source.matchAll(/app\.(get|post|put|patch|delete)\('(\/api\/[^']+)'/g)) {
    if (m[2].startsWith('/api/v1')) continue;
    routes.add(`${m[1].toUpperCase()} ${norm(m[2].replace(/:([A-Za-z]+)/g, '{$1}'))}`);
  }
  const spec = buildOpenApi('0.6.0');
  const documented = new Set<string>();
  for (const [p, methods] of Object.entries(spec.paths)) {
    for (const method of Object.keys(methods)) {
      documented.add(`${method.toUpperCase()} ${p.replace(/^\/api\/v1/, '/api')}`);
    }
  }
  const missing = [...routes].filter((r) => !documented.has(r)).sort();
  const extra = [...documented].filter((r) => !r.endsWith('GET /api/openapi.json') && !routes.has(r)).sort();
  assert.deepEqual(missing, [], 'every app /api route is documented');
  assert.deepEqual(extra, [], 'OpenAPI has no undocumented app routes');
  assert.ok(API_ROUTES.length >= 60);
  assert.equal(v1Path('/api/projects/:id/findings'), '/api/v1/projects/{id}/findings');
  assert.equal(spec.openapi, '3.1.0');
  assert.ok(spec.paths['/api/v1/events/{id}/replay'].post);
});
