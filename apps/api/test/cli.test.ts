import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);
const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const CLI = path.join(ROOT, 'bin', 'evenfall.js');

async function cli(args: string[], env: Record<string, string | undefined> = {}) {
  try {
    const { stdout, stderr } = await execFileP(process.execPath, [CLI, ...args], { cwd: ROOT, env: { ...process.env, ...env } });
    return { code: 0, stdout, stderr };
  } catch (error: any) {
    return { code: error.code as number, stdout: error.stdout ?? '', stderr: error.stderr ?? '' };
  }
}

test('cli prints help with commands, environment and docs', async () => {
  const result = await cli(['--help']);
  assert.equal(result.code, 0);
  assert.match(result.stdout, /evenfall 0\.5\.0/);
  assert.match(result.stdout, /evenfall api/);
  assert.match(result.stdout, /evenfall gate/);
  assert.match(result.stdout, /DATABASE_URL/);
  assert.match(result.stdout, /github\.io\/evenfall/);
});

test('cli prints the package version', async () => {
  const result = await cli(['--version']);
  assert.equal(result.code, 0);
  assert.equal(result.stdout.trim(), '0.5.0');
});

test('cli keyring status prints key ids without secrets and rotate requires a confirmed backup', async () => {
  const status = await cli(['keyring', 'status'], {
    EVENFALL_SECRET_KEY: 'active-secret-value',
    EVENFALL_ACTIVE_KEY_ID: 'k2',
    EVENFALL_OLD_SECRET_KEYS: JSON.stringify({ k1: 'old-secret-value' }),
  });
  assert.equal(status.code, 0, status.stderr);
  assert.match(status.stdout, /active key id: k2/);
  assert.match(status.stdout, /configured key ids: k2, k1/);
  assert.equal((status.stdout + status.stderr).includes('active-secret-value'), false);
  assert.equal((status.stdout + status.stderr).includes('old-secret-value'), false);
  const missingBackup = await cli(['keyring', 'rotate']);
  assert.equal(missingBackup.code, 2);
  assert.match(missingBackup.stderr, /--confirm-backup/);
  assert.equal((await cli(['keyring', 'nope'])).code, 2);
  assert.equal((await cli(['keyring', 'rotate', '--confirm-backup'], { DATABASE_URL: undefined })).code, 2);
});

test('cli rejects unknown commands with help', async () => {
  const result = await cli(['nope']);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /unknown command 'nope'/);
  assert.match(result.stderr, /Usage:/);
});

test('cli gate maps policy pass, failure, bad arguments and infrastructure errors to stable exit codes', async () => {
  let response: { status: number; body: any } = { status: 200, body: null };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      res.writeHead(response.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(response.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const url = `http://127.0.0.1:${address.port}`;
  const base = ['gate', '--url', url, '--token', 'tok', '--project', 'proj', '--commit', 'a'.repeat(40)];
  const gate = {
    passed: true,
    failOn: 'new:high',
    threshold: 'high',
    counts: { new: 1, regressed: 0, blocking: 0 },
    findings: [{ fingerprint: 'f1', transition: 'new', severity: 'medium', ruleId: 'R1', title: 'Medium issue', category: 'sast', filePath: 'src/a.ts', packageName: null, packageVersion: null, fixedVersion: null, cve: null, imageRef: null, imageDigest: null, targetName: 'repository', blocking: false }],
  };
  try {
    response = { status: 200, body: { scan: { id: 'scan-1' }, gate } };
    const dir = await mkdtemp(path.join(os.tmpdir(), 'evenfall-cli-'));
    const sarifPath = path.join(dir, 'out.sarif');
    const passed = await cli([...base, '--sarif', sarifPath, '--json']);
    assert.equal(passed.code, 0, passed.stderr);
    assert.equal(JSON.parse(passed.stdout).gate.passed, true);
    const sarif = JSON.parse(await readFile(sarifPath, 'utf8'));
    assert.equal(sarif.version, '2.1.0');
    assert.equal(sarif.runs[0].results[0].ruleId, 'R1');
    assert.equal(sarif.runs[0].results[0].properties.blocking, false);
    await rm(dir, { recursive: true, force: true });

    response = { status: 200, body: { scan: { id: 'scan-2' }, gate: { ...gate, passed: false, counts: { new: 0, regressed: 0, blocking: 1 } } } };
    assert.equal((await cli(base)).code, 1);

    response = { status: 502, body: { error: 'gate scan failed', detail: 'trivy timed out' } };
    assert.equal((await cli(base)).code, 3);

    response = { status: 401, body: { error: 'unauthorized' } };
    assert.equal((await cli(base)).code, 2);

    assert.equal((await cli(['gate', '--url', url, '--token', 't', '--project', 'p', '--commit', 'b'.repeat(40), '--fail-on', 'new:urgent'])).code, 2);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('cli gate uses project policy when fail-on is omitted and keeps one sticky PR comment', async () => {
  let gateResponse: any = {
    project: { id: 'p1', slug: 'store' },
    scan: { id: 'scan-1' },
    gate: {
      passed: false,
      failOn: 'new:medium',
      threshold: 'medium',
      counts: { new: 1, regressed: 0, blocking: 1 },
      findings: [{ fingerprint: 'f1', transition: 'new', severity: 'high', ruleId: 'R1', title: 'Injected issue', category: 'sast', filePath: 'src/a.ts', blocking: true }],
    },
  };
  const gateBodies: any[] = [];
  const comments: any[] = [];
  let commentApiCalls = 0;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const url = req.url ?? '';
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (req.method === 'POST' && url === '/api/projects/store/gate') {
        gateBodies.push(JSON.parse(raw || '{}'));
        return send(200, gateResponse);
      }
      if (url.startsWith('/repos/acme/repo/issues')) {
        commentApiCalls += 1;
        if (req.method === 'GET' && url.includes('/comments')) return send(200, comments);
        if (req.method === 'POST' && url === '/repos/acme/repo/issues/42/comments') {
          const created = { id: 101, body: JSON.parse(raw).body };
          comments.push(created);
          return send(201, created);
        }
        const patch = url.match(/\/issues\/comments\/(\d+)$/);
        if (req.method === 'PATCH' && patch) {
          const body = JSON.parse(raw).body;
          const existing = comments.find((c) => c.id === Number(patch[1]));
          if (existing) existing.body = body;
          return send(200, existing ?? { id: Number(patch[1]), body });
        }
      }
      return send(404, { error: 'not found' });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const apiUrl = `http://127.0.0.1:${address.port}`;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'evenfall-pr-'));
  const eventPath = path.join(dir, 'event.json');
  await import('node:fs/promises').then((fs) => fs.writeFile(eventPath, JSON.stringify({ pull_request: { number: 42 } })));
  const base = ['gate', '--url', apiUrl, '--token', 'tok', '--project', 'store', '--commit', 'c'.repeat(40), '--pr-comment'];
  const env = {
    GITHUB_API_URL: apiUrl,
    GITHUB_TOKEN: 'test-token',
    GITHUB_REPOSITORY: 'acme/repo',
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_REF: 'refs/pull/42/merge',
  };
  try {
    const failed = await cli(base, env);
    assert.equal(failed.code, 1, failed.stderr);
    assert.equal(gateBodies[0].failOn, undefined, 'omitting --fail-on lets the project policy decide');
    assert.equal(comments.length, 1);
    assert.match(comments[0].body, /<!-- evenfall-gate -->/);
    assert.match(comments[0].body, /Evenfall gate failed/);
    assert.match(comments[0].body, /Open gate run/);

    gateResponse = { ...gateResponse, gate: { ...gateResponse.gate, passed: true, counts: { new: 0, regressed: 0, blocking: 0 }, findings: [] } };
    const passed = await cli(base, env);
    assert.equal(passed.code, 0, passed.stderr);
    assert.equal(comments.length, 1, 'the same comment is updated, not duplicated');
    assert.match(comments[0].body, /Evenfall gate passed/);

    const before = commentApiCalls;
    await cli(base, { ...env, GITHUB_EVENT_PATH: undefined, GITHUB_REF: 'refs/heads/main' });
    assert.equal(commentApiCalls, before, 'non-PR events skip the GitHub comments API');
  } finally {
    await rm(dir, { recursive: true, force: true });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
