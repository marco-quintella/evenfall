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

async function cli(args: string[]) {
  try {
    const { stdout, stderr } = await execFileP(process.execPath, [CLI, ...args], { cwd: ROOT });
    return { code: 0, stdout, stderr };
  } catch (error: any) {
    return { code: error.code as number, stdout: error.stdout ?? '', stderr: error.stderr ?? '' };
  }
}

test('cli prints help with commands, environment and docs', async () => {
  const result = await cli(['--help']);
  assert.equal(result.code, 0);
  assert.match(result.stdout, /evenfall 0\.2\.0/);
  assert.match(result.stdout, /evenfall api/);
  assert.match(result.stdout, /evenfall gate/);
  assert.match(result.stdout, /DATABASE_URL/);
  assert.match(result.stdout, /github\.io\/evenfall/);
});

test('cli prints the package version', async () => {
  const result = await cli(['--version']);
  assert.equal(result.code, 0);
  assert.equal(result.stdout.trim(), '0.2.0');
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
