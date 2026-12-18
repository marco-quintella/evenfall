#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const version = pkg.version;

const HELP = `evenfall ${version} - self-hosted security scanning and error tracking

Usage:
  evenfall [start]        Start the API and worker
  evenfall api            Start only the HTTP API (runs migrations)
  evenfall worker         Start only the worker
  evenfall --version      Print the version
  evenfall --help         Show this help

Environment:
  DATABASE_URL            Postgres connection string (required for a real install)
  PORT                    API port (default 8080)
  PUBLIC_URL              Public URL used for Sentry DSNs and links
  GITLEAKS_BIN            Gitleaks executable (defaults to .tools/ or PATH)
  TRIVY_BIN               Trivy executable (defaults to .tools/ or PATH)
  SEMGREP_BIN             Semgrep executable (defaults to .tools/ or PATH)
  EVENFALL_WEBHOOK_ALLOW_PRIVATE=1  Allow webhook targets on private networks

Quick start from a git checkout with Docker:
  git clone https://github.com/marco-quintella/evenfall.git
  cd evenfall && cp .env.example .env && docker compose up -d --build

From npm, point it at Postgres and make the three scanners available:
  DATABASE_URL=postgres://user:pass@host:5432/evenfall npx evenfall

Docs: https://marco-quintella.github.io/evenfall/
`;

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log(HELP);
  process.exit(0);
}
if (args.includes('--version') || args.includes('-v')) {
  console.log(version);
  process.exit(0);
}

const command = args[0] && !args[0].startsWith('-') ? args[0] : 'start';
const ENTRIES = {
  api: 'apps/api/src/main.ts',
  worker: 'apps/worker/src/main.ts',
};
const entryPath = (entry) => {
  const compiled = path.join(ROOT, 'dist', entry.replace(/\.ts$/, '.js'));
  return existsSync(compiled) ? path.relative(ROOT, compiled) : entry;
};
if (command !== 'start' && !ENTRIES[command]) {
  console.error(`evenfall: unknown command '${command}'\n`);
  console.error(HELP);
  process.exit(1);
}

const jobs = command === 'start'
  ? [['api', entryPath(ENTRIES.api)], ['worker', entryPath(ENTRIES.worker)]]
  : [[command, entryPath(ENTRIES[command])]];

if (!process.env.DATABASE_URL) {
  console.error('[evenfall] DATABASE_URL is not set; using postgres://evenfall:***@127.0.0.1:55432/evenfall');
}

let stopping = false;
let exitCode = null;
const children = new Set();

function stopAll(signal, code) {
  if (stopping) return;
  stopping = true;
  exitCode = code;
  for (const child of children) {
    try {
      child.kill(signal);
    } catch {}
  }
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => stopAll(signal, 0));
}

for (const [name, entry] of jobs) {
  const child = spawn(process.execPath, [path.join(ROOT, entry)], {
    cwd: process.cwd(),
    env: process.env,
    stdio: 'inherit',
  });
  children.add(child);
  child.on('error', (error) => {
    console.error(`[evenfall] failed to start ${name}: ${error.message}`);
    children.delete(child);
    if (children.size === 0) process.exit(1);
  });
  child.on('exit', (code, signal) => {
    children.delete(child);
    if (!stopping) {
      if (signal) {
        stopAll(signal, 0);
      } else if (code !== 0) {
        stopAll('SIGTERM', code ?? 1);
      } else if (children.size === 0) {
        process.exit(0);
      }
    }
    if (stopping && children.size === 0) process.exit(exitCode ?? 0);
  });
}
