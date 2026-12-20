#!/usr/bin/env node
// Prepares a throwaway git repository and Evenfall project for the composite Action smoke job.
import { execFile } from 'node:child_process';
import { appendFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);
const base = (process.env.EVENFALL_SMOKE_URL ?? 'http://127.0.0.1:18080').replace(/\/+$/, '');
const root = process.env.RUNNER_TEMP ?? os.tmpdir();
const dir = await mkdtemp(path.join(root, 'evenfall-action-repo-'));
const git = (args) => execFileP('git', args, { cwd: dir });

await mkdir(path.join(dir, 'src'), { recursive: true });
await writeFile(path.join(dir, 'src', 'app.ts'), 'export const ready = true;\n');
await git(['init', '-q', '-b', 'main']);
await git(['add', '-A']);
await git(['-c', 'user.email=action-smoke@evenfall.io', '-c', 'user.name=evenfall', 'commit', '-qm', 'base']);
const baseline = (await git(['rev-parse', 'HEAD'])).stdout.trim();

await git(['checkout', '-qb', 'pr']);
const fakeKey = ['AKIA', 'Q3', '7X2L9M4N6P8R1S5T'].join('');
await writeFile(path.join(dir, 'src', 'config.ts'), `export const wsKey = '${fakeKey}';\n`);
await git(['add', '-A']);
await git(['-c', 'user.email=action-smoke@evenfall.io', '-c', 'user.name=evenfall', 'commit', '-qm', 'add secret']);
const pullRequest = (await git(['rev-parse', 'HEAD'])).stdout.trim();
await git(['checkout', '-q', 'main']);
await git(['branch', '-D', 'pr']);

async function api(pathname, body, cookie) {
  const res = await fetch(`${base}${pathname}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${pathname} returned ${res.status}: ${text}`);
  return { json: JSON.parse(text), headers: res.headers };
}

const setup = await api('/api/auth/setup', { email: 'action-smoke@evenfall.io', password: 'password123' });
const cookie = (setup.headers.get('set-cookie') ?? '').split(';')[0];
if (!cookie) throw new Error('setup did not return a session cookie');
const created = await api('/api/projects', { name: 'Action Smoke', repoUrl: `local://${dir}`, branch: 'main' }, cookie);
const token = await api('/api/tokens', { name: 'action smoke', projectId: created.json.id }, cookie);
if (!token.json.token) throw new Error('token creation returned no token');

const outputs = {
  baseline,
  pr: pullRequest,
  project: created.json.id,
  token: token.json.token,
};
if (process.env.GITHUB_OUTPUT) {
  await appendFile(process.env.GITHUB_OUTPUT, Object.entries(outputs).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
}
console.log(JSON.stringify({ repo: dir, baseline, pr: pullRequest, project: created.json.id }));
