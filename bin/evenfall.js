#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildSarif } from './lib/sarif.js';
import { buildPrComment, prNumberFromEvent, upsertPrComment } from './lib/pr-comment.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const version = pkg.version;

const HELP = `evenfall ${version} - self-hosted security scanning and error tracking

Usage:
  evenfall [start]        Start the API and worker
  evenfall api            Start only the HTTP API (runs migrations)
  evenfall worker         Start only the worker
  evenfall keyring status Show the active and configured key ids (never secrets)
  evenfall keyring rotate --confirm-backup [--batch N]
                  Rewrite stored encrypted secrets to the active key id in bounded batches
  evenfall gate --url URL --token TOKEN --project PROJECT --commit SHA
  evenfall gate --url URL --token TOKEN --project PROJECT --image-target NAME --digest sha256:...
                  Scan a commit, or an immutable image digest on an image target, and exit
                  0 on pass, 1 on policy failure, 2 on bad arguments/auth, 3 on scan error.
                  Options: --fail-on new:high  --sarif FILE  --json
                  --fail-on is optional and defaults to the project policy
                  --pr-comment updates one sticky comment on a pull request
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
  EVENFALL_ACTIVE_KEY_ID  Name for the active encryption key (default default)
  EVENFALL_OLD_SECRET_KEYS  JSON object of old key id to secret for rotation/decrypt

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

if (command === 'gate') {
  process.exitCode = await runGate(args.slice(1));
} else if (command === 'keyring') {
  process.exitCode = await runKeyring(args.slice(1));
} else {
  startEvenfall();
}

function moduleUrl(rel) {
  const source = path.join(ROOT, rel);
  const compiled = path.join(ROOT, 'dist', rel.replace(/\.ts$/, '.js'));
  return pathToFileURL(existsSync(source) ? source : compiled).href;
}

async function runKeyring(keyringArgs) {
  const sub = keyringArgs[0] ?? 'status';
  if (sub === 'status') {
    if (keyringArgs.length > 1) {
      console.error('evenfall keyring status: unexpected arguments');
      return 2;
    }
    try {
      const { secretKeyring } = await import(moduleUrl('packages/core/src/index.ts'));
      const ring = secretKeyring(process.env);
      console.log(`active key id: ${ring.activeKeyId}`);
      console.log(`configured key ids: ${[...ring.keys.keys()].join(', ')}`);
      return 0;
    } catch (error) {
      console.error(`evenfall keyring status: ${error instanceof Error ? error.message : String(error)}`);
      return 2;
    }
  }
  if (sub === 'rotate') {
    const flags = {};
    for (let i = 1; i < keyringArgs.length; i++) {
      const arg = keyringArgs[i];
      if (arg === '--confirm-backup') flags.confirmBackup = true;
      else if (arg === '--batch') {
        const value = keyringArgs[++i];
        const parsed = Number(value);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 5000) {
          console.error('evenfall keyring rotate: --batch must be an integer from 1 to 5000');
          return 2;
        }
        flags.batch = parsed;
      } else {
        console.error(`evenfall keyring rotate: unexpected argument '${arg}'`);
        return 2;
      }
    }
    if (!flags.confirmBackup) {
      console.error('evenfall keyring rotate: take a database backup and pass --confirm-backup');
      return 2;
    }
    if (!process.env.DATABASE_URL) {
      console.error('evenfall keyring rotate: DATABASE_URL is required');
      return 2;
    }
    try {
      const [{ createPool }, { rotateStoredSecrets }] = await Promise.all([
        import(moduleUrl('packages/db/src/index.ts')),
        import(moduleUrl('packages/db/src/rotate.ts')),
      ]);
      const pool = createPool(process.env.DATABASE_URL);
      try {
        const result = await rotateStoredSecrets(pool, {
          batchSize: flags.batch,
          onProgress: (p) => console.log(`[rotate] ${p.table} batch=${p.batches} processed=${p.processed} rewritten=${p.rewritten}`),
        });
        console.log(`rotation complete: active key ${result.activeKeyId}, scanned ${result.scanned}, rewritten ${result.rewritten}, batches ${result.batches}`);
        return 0;
      } finally {
        await pool.end().catch(() => {});
      }
    } catch (error) {
      console.error(`evenfall keyring rotate: ${error instanceof Error ? error.message : String(error)}`);
      return 3;
    }
  }
  console.error(`evenfall keyring: unknown subcommand '${sub}' (use status or rotate)`);
  return 2;
}

async function runGate(gateArgs) {
  const flags = {};
  for (let i = 0; i < gateArgs.length; i++) {
    const arg = gateArgs[i];
    if (!arg.startsWith('--')) {
      console.error(`evenfall gate: unexpected argument '${arg}'`);
      return 2;
    }
    const eq = arg.indexOf('=');
    const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    if (eq === -1 && (name === 'json' || name === 'pr-comment')) {
      flags[name] = true;
      continue;
    }
    const value = eq === -1 ? gateArgs[++i] : arg.slice(eq + 1);
    if (value === undefined) {
      console.error(`evenfall gate: missing value for --${name}`);
      return 2;
    }
    flags[name] = value;
  }
  const url = flags.url ?? process.env.EVENFALL_URL;
  const token = flags.token ?? process.env.EVENFALL_TOKEN;
  const project = flags.project ?? process.env.EVENFALL_PROJECT;
  const imageTarget = flags['image-target'];
  const digest = flags.digest;
  const imageMode = imageTarget !== undefined || digest !== undefined;
  const commit = imageMode ? digest : flags.commit ?? process.env.GITHUB_SHA;
  const failOn = flags['fail-on'];
  const timeoutSeconds = Number(flags.timeout ?? 300);
  if (!url || !token || !project) {
    console.error('evenfall gate: --url, --token and --project are required');
    return 2;
  }
  if (imageMode) {
    if (flags.commit !== undefined) {
      console.error('evenfall gate: --commit cannot be combined with --image-target/--digest');
      return 2;
    }
    if (!imageTarget || !digest) {
      console.error('evenfall gate: --image-target and --digest are required together');
      return 2;
    }
    if (!/^sha256:[0-9a-f]{64}$/.test(digest)) {
      console.error('evenfall gate: --digest must be sha256:<64 lowercase hex>');
      return 2;
    }
  } else if (!commit) {
    console.error('evenfall gate: --url, --token, --project and --commit are required');
    return 2;
  }
  if (failOn !== undefined && !/^(none|new:(critical|high|medium|low))$/.test(failOn)) {
    console.error(`evenfall gate: invalid --fail-on '${failOn}'`);
    return 2;
  }
  if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) {
    console.error('evenfall gate: --timeout must be a positive number of seconds');
    return 2;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutSeconds * 1000);
  let res;
  let payload;
  let targetId;
  try {
    if (imageMode) {
      const targetsRes = await fetch(`${String(url).replace(/\/+$/, '')}/api/projects/${encodeURIComponent(project)}/targets`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: controller.signal,
      });
      const targetsPayload = await targetsRes.json().catch(() => null);
      if (!targetsRes.ok) {
        console.error(`evenfall gate: ${targetsPayload?.error ?? `HTTP ${targetsRes.status}`}`);
        clearTimeout(timer);
        return 2;
      }
      const found = (targetsPayload?.targets ?? []).find((t) => t.kind === 'image' && (t.id === imageTarget || t.name === imageTarget));
      if (!found) {
        console.error(`evenfall gate: image target '${imageTarget}' not found`);
        clearTimeout(timer);
        return 2;
      }
      targetId = found.id;
    }
    const requestBody = imageMode
      ? { targetId, digest, ...(failOn !== undefined ? { failOn } : {}) }
      : { commit, ...(failOn !== undefined ? { failOn } : {}) };
    res = await fetch(`${String(url).replace(/\/+$/, '')}/api/projects/${encodeURIComponent(project)}/gate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody),
      signal: controller.signal,
    });
    payload = await res.json().catch(() => null);
  } catch (error) {
    clearTimeout(timer);
    console.error(`evenfall gate: request failed: ${error instanceof Error ? error.message : String(error)}`);
    return 3;
  }
  clearTimeout(timer);
  if (!res.ok) {
    console.error(`evenfall gate: ${payload?.error ?? `HTTP ${res.status}`}${payload?.detail ? ` (${payload.detail})` : ''}`);
    return res.status === 400 || res.status === 401 || res.status === 403 || res.status === 404 ? 2 : 3;
  }
  const gate = payload?.gate;
  if (!gate || typeof gate.passed !== 'boolean') {
    console.error('evenfall gate: response did not include a gate result');
    return 3;
  }
  if (flags.sarif) {
    writeFileSync(flags.sarif, JSON.stringify(buildSarif(gate, version), null, 2));
  }
  if (flags.json) {
    console.log(JSON.stringify(payload, null, 2));
  } else {
    const counts = gate.counts ?? { new: 0, regressed: 0, blocking: 0 };
    console.log(`Evenfall gate ${gate.passed ? 'PASSED' : 'FAILED'} for ${project} ${imageMode ? 'image' : 'at'} ${String(commit).slice(0, 27)}`);
    console.log(`${counts.blocking} blocking, ${counts.new} new, ${counts.regressed} regressed, fail-on ${gate.failOn}`);
    for (const finding of (gate.findings ?? []).slice(0, 20)) {
      const mark = finding.blocking ? 'BLOCK' : 'info';
      console.log(`  ${mark} ${finding.severity} ${finding.ruleId} ${finding.filePath ?? finding.targetName}: ${finding.title}`);
    }
    if (payload?.scan?.id) console.log(`Scan: ${String(url).replace(/\/+$/, '')}/#/scans/${payload.scan.id}`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    const counts = gate.counts ?? { new: 0, regressed: 0, blocking: 0 };
    const lines = [
      `### Evenfall gate ${gate.passed ? 'passed' : 'failed'}`,
      '',
      `Project \`${project}\`, ${imageMode ? 'image digest' : 'commit'} \`${String(commit).slice(0, imageMode ? 27 : 12)}\`, fail-on \`${gate.failOn}\`.`,
      '',
      `Blocking: **${counts.blocking}**, new: ${counts.new}, regressed: ${counts.regressed}.`,
      '',
    ];
    if ((gate.findings ?? []).length) {
      lines.push('| Blocking | Severity | Transition | Rule | Location | Title |', '| --- | --- | --- | --- | --- | --- |');
      for (const finding of gate.findings.slice(0, 50)) {
        const location = String(finding.filePath ?? finding.targetName ?? '').replace(/\|/g, '\\|');
        const title = String(finding.title ?? '').replace(/\|/g, '\\|');
        lines.push(`| ${finding.blocking ? 'yes' : 'no'} | ${finding.severity} | ${finding.transition} | ${finding.ruleId} | ${location} | ${title} |`);
      }
    }
    try {
      const { appendFileSync } = await import('node:fs');
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
    } catch {
      // A missing summary path must not change the gate result.
    }
  }
  if (flags['pr-comment']) {
    try {
      const prNumber = prNumberFromEvent(process.env.GITHUB_EVENT_PATH, process.env.GITHUB_REF);
      const event = prNumber ? null : 'not a pull request event';
      if (prNumber) {
        const body = buildPrComment({
          project: payload.project ?? { id: project, slug: project },
          commit,
          gate,
          scanId: payload?.scan?.id,
          baseUrl: url,
        });
        const posted = await upsertPrComment({
          token: process.env.GITHUB_TOKEN,
          repository: process.env.GITHUB_REPOSITORY,
          prNumber,
          body,
        });
        if (posted.skipped) console.error('evenfall gate: pr comment skipped (missing GitHub token or repository)');
      } else if (event) {
        console.error(`evenfall gate: pr comment skipped (${event})`);
      }
    } catch (error) {
      console.error(`evenfall gate: pr comment failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return gate.passed ? 0 : 1;
}

function startEvenfall() {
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
}
