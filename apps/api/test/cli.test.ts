import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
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
  assert.match(result.stdout, /evenfall 0\.1\.0/);
  assert.match(result.stdout, /evenfall api/);
  assert.match(result.stdout, /DATABASE_URL/);
  assert.match(result.stdout, /github\.io\/evenfall/);
});

test('cli prints the package version', async () => {
  const result = await cli(['--version']);
  assert.equal(result.code, 0);
  assert.equal(result.stdout.trim(), '0.1.0');
});

test('cli rejects unknown commands with help', async () => {
  const result = await cli(['nope']);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /unknown command 'nope'/);
  assert.match(result.stderr, /Usage:/);
});
