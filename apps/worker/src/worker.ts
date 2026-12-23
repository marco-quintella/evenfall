import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import nodemailer from 'nodemailer';
import type pg from 'pg';
import {
  claimJob,
  completeJob,
  enqueue,
  failJob,
  getSetting,
  putSetting,
  tx,
  type JobRow,
  type Queryable,
} from '../../../packages/db/src/index.ts';
import {
  culpritOf,
  decideFindingTransition,
  decryptSecret,
  evaluateGate,
  ignoreRuleMatches,
  isPrivateHostname,
  issueFingerprint,
  issueTitle,
  normalizeFramePath,
  parseSentryEvent,
  type FindingInput,
  type GateFinding,
  type GateResult,
  type IgnoreRule,
  type GroupInput,
  type Severity,
} from '../../../packages/core/src/index.ts';
import {
  defaultBins,
  runScanners,
  scanImage,
  scannerVersions,
  type ScannerBins,
} from '../../../packages/scanners/src/index.ts';
import {
  buildGithubCheckOutput,
  fetchGithubInstallationToken,
  githubAppConfig,
} from '../../../packages/core/src/github.ts';

export interface ScanResultLike {
  findings: FindingInput[];
  errors: Array<{ scanner: string; message: string }>;
}

export interface ImageScanResultLike extends ScanResultLike {
  digest?: string | null;
}

export interface WorkerOptions {
  pool: pg.Pool;
  bins?: Partial<ScannerBins>;
  trivyCacheDir?: string;
  scanner?: (repoDir: string) => Promise<ScanResultLike>;
  imageScanner?: (imageRef: string, targetId: string, credentials: { username?: string | null; password?: string | null }) => Promise<ImageScanResultLike>;
  fetchImpl?: typeof fetch;
  log?: (line: string) => void;
  maxAttempts?: number;
  retryDelaysMs?: number[];
  scanTimeoutMs?: number;
  /** Allow webhook targets on loopback/private addresses. Off by default; set EVENFALL_WEBHOOK_ALLOW_PRIVATE=1 in dev/tests. */
  allowPrivateWebhookTargets?: boolean;
  publicUrl?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function execGit(args: string[], timeoutMs: number, env: NodeJS.ProcessEnv): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, windowsHide: true, env }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(`git ${args[0]} failed: ${(error as Error).message}${stderr ? ' :: ' + String(stderr).slice(0, 300) : ''}`));
        return;
      }
      resolve({ stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

function redact(text: string, secrets: Array<string | null | undefined>): string {
  let out = text;
  for (const secret of secrets) {
    if (!secret) continue;
    out = out.split(secret).join('***');
    out = out.split(encodeURIComponent(secret)).join('***');
  }
  return out;
}

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const BRANCH_RE = /^(?!-)[A-Za-z0-9._/-]{1,120}$/;

// ---------------------------------------------------------------------------
// Sentry event grouping
// ---------------------------------------------------------------------------

export async function processEventGroup(
  pool: pg.Pool,
  eventRowId: string,
  now = new Date(),
  hooks: { beforeRead?: () => Promise<void> } = {},
) {
  return tx(pool, async (client) => {
    if (hooks.beforeRead) await hooks.beforeRead();
    const evRes = await client.query(`select * from error_events where id = $1 for update`, [eventRowId]);
    const event = evRes.rows[0];
    if (!event) return null;
    if (event.processed_at) return { duplicate: true, issueId: event.issue_id as string | null, isNew: false, isRegression: false };

    const parsed = parseSentryEvent(event.payload);
    const group: GroupInput = {
      exceptionType: parsed.exceptionType,
      message: parsed.message,
      frames: parsed.frames,
      sdkFingerprint: parsed.sdkFingerprint,
    };
    const fingerprint = issueFingerprint(group);
    const title = issueTitle(group);
    const culprit = culpritOf(parsed.frames);
    const inAppFiles = parsed.frames
      .filter((f) => f.inApp)
      .map((f) => normalizeFramePath(f.file))
      .filter((f): f is string => Boolean(f));
    const allFiles = parsed.frames.map((f) => normalizeFramePath(f.file)).filter((f): f is string => Boolean(f));
    const files = [...new Set(inAppFiles.length > 0 ? inAppFiles : allFiles)];
    const release = parsed.release ?? (event.release as string | null);
    const receivedAt: Date = event.received_at;
    const level = parsed.level ?? 'error';

    const existingRes = await client.query(
      `select * from error_issues where project_id = $1 and fingerprint = $2 for update`,
      [event.project_id, fingerprint],
    );
    const existing = existingRes.rows[0];
    let issue: Record<string, any>;
    let isNew = false;
    let isRegression = false;

    if (!existing) {
      const inserted = await client.query(
        `insert into error_issues (project_id, fingerprint, title, culprit, level, status, event_count, first_seen_at, last_seen_at, release_first, release_last, files)
         values ($1, $2, $3, $4, $5, 'unresolved', 1, $6, $6, $7, $7, $8) returning *`,
        [event.project_id, fingerprint, title, culprit, level, receivedAt, release, JSON.stringify(files)],
      );
      issue = inserted.rows[0];
      isNew = true;
    } else {
      isRegression = existing.status === 'resolved';
      const mergedFiles = [...new Set([...(Array.isArray(existing.files) ? existing.files : []), ...files])];
      const updated = await client.query(
        `update error_issues set
           title = $2, culprit = $3, level = $4,
           status = case when status = 'resolved' then 'unresolved' else status end,
           event_count = event_count + 1,
           last_seen_at = greatest(last_seen_at, $5),
           release_first = coalesce(release_first, $6),
           release_last = coalesce($6, release_last),
           files = $7
         where id = $1 returning *`,
        [existing.id, title, culprit, level, receivedAt, release, JSON.stringify(mergedFiles)],
      );
      issue = updated.rows[0];
    }

    await client.query(
      `update error_events set issue_id = $2, processed_at = now(), fingerprint = $3, title = $4, culprit = $5, level = $6 where id = $1`,
      [eventRowId, issue.id, fingerprint, title, culprit, level],
    );

    const projectRes = await client.query(`select id, slug, name from projects where id = $1`, [event.project_id]);
    const project = projectRes.rows[0];
    const projectInfo = project ? { id: project.id, slug: project.slug, name: project.name } : { id: event.project_id, slug: '', name: '' };

    if (isNew) {
      await enqueueAlertsFor(client, event.project_id, 'issue.new', `[Evenfall] ${projectInfo.slug} new error issue ${title}`, {
        type: 'issue.new',
        project: projectInfo,
        title,
        issueId: issue.id,
        culprit,
        release,
      });
    } else if (isRegression) {
      await enqueueAlertsFor(client, event.project_id, 'issue.regression', `[Evenfall] ${projectInfo.slug} regression in ${title}`, {
        type: 'issue.regression',
        project: projectInfo,
        title,
        issueId: issue.id,
        culprit,
        release,
      });
    }

    return { issueId: issue.id as string, isNew, isRegression, fingerprint };
  });
}

// ---------------------------------------------------------------------------
// Alerts
// ---------------------------------------------------------------------------

export async function enqueueAlertsFor(
  client: Queryable,
  projectId: string | null,
  eventType: string,
  subject: string,
  body: Record<string, unknown>,
): Promise<number> {
  const eventRes = await client.query(
    `insert into outbound_events (project_id, event_type, subject, body)
     values ($1, $2, $3, $4) returning id`,
    [projectId, eventType, subject, JSON.stringify(body)],
  );
  const eventId = eventRes.rows[0].id as string;
  const res = await client.query(
    `select id from alerts
     where enabled = true and (project_id is null or project_id = $1) and events @> $2::jsonb`,
    [projectId, JSON.stringify([eventType])],
  );
  for (const alert of res.rows) {
    await enqueue(client, 'alert.send', { alertId: alert.id, eventType, subject, body, eventId });
  }
  return res.rows.length;
}

export function renderChannelText(subject: string, body: Record<string, unknown>): string {
  const lines: string[] = [subject];
  const project = body.project as { name?: string } | undefined;
  if (project?.name) lines.push(`Project: ${project.name}`);
  if (body.title) lines.push(`Title: ${String(body.title)}`);
  if (body.severity) lines.push(`Severity: ${String(body.severity)}`);
  if (body.file) lines.push(`File: ${String(body.file)}`);
  if (body.culprit) lines.push(`Culprit: ${String(body.culprit)}`);
  if (body.message) lines.push(String(body.message));
  return lines.join('\n').slice(0, 1900);
}

function renderEmailText(body: Record<string, unknown>): string {
  const lines: string[] = [];
  const project = body.project as { name?: string } | undefined;
  if (project?.name) lines.push(`Project: ${project.name}`);
  if (body.title) lines.push(`Title: ${String(body.title)}`);
  if (body.severity) lines.push(`Severity: ${String(body.severity)}`);
  if (body.file) lines.push(`File: ${String(body.file)}`);
  if (body.culprit) lines.push(`Culprit: ${String(body.culprit)}`);
  lines.push('', 'Sent by Evenfall.');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Scan application
// ---------------------------------------------------------------------------

export interface ScanSummary {
  total: number;
  new: number;
  fixed: number;
  regressed: number;
  ignored: number;
  bySeverity: Record<Severity, number>;
  openBySeverity: Record<Severity, number>;
}

export interface FindingTarget {
  id: string;
  name: string;
  kind: 'git' | 'image' | string;
  imageRef?: string | null;
  imageDigest?: string | null;
}

export async function applyScanFindings(
  pool: pg.Pool,
  project: { id: string; slug: string; name: string },
  scanId: string,
  inputs: FindingInput[],
  now = new Date(),
  target?: FindingTarget,
): Promise<ScanSummary> {
  if (!target?.id) throw new Error('scan target is required');
  return tx(pool, async (client) => {
    // Serialise concurrent scans of the same target. The project row is the lock.
    await client.query(`select id from projects where id = $1 for update`, [project.id]);

    const existingRes = await client.query(`select * from findings where target_id = $1`, [target.id]);
    const existingByFp = new Map<string, Record<string, any>>();
    for (const row of existingRes.rows) existingByFp.set(row.fingerprint, row);

    const ignoreRes = await client.query(`select * from finding_ignores where project_id = $1`, [project.id]);
    const ignores: IgnoreRule[] = ignoreRes.rows.map((r) => ({
      fingerprint: r.fingerprint,
      ruleId: r.rule_id,
      pathGlob: r.path_glob,
      expiresAt: r.expires_at,
      reason: r.reason,
    }));

    const summary: ScanSummary = {
      total: inputs.length,
      new: 0,
      fixed: 0,
      regressed: 0,
      ignored: 0,
      bySeverity: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
      openBySeverity: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
    };
    const projectInfo = { id: project.id, slug: project.slug, name: project.name };
    const targetInfo = { id: target.id, name: target.name, kind: target.kind, imageRef: target.imageRef ?? null, imageDigest: target.imageDigest ?? null };
    const seen = new Set<string>();

    for (const input of inputs) {
      if (seen.has(input.fingerprint)) continue;
      seen.add(input.fingerprint);
      const existing = existingByFp.get(input.fingerprint) ?? null;
      const matchedRule = ignores.find((rule) =>
        ignoreRuleMatches(rule, { fingerprint: input.fingerprint, ruleId: input.ruleId, filePath: input.filePath }, now),
      );
      const ruleIgnored = Boolean(matchedRule);
      const transition = decideFindingTransition({
        existing: existing ? { status: existing.status, ignoredUntil: existing.ignored_until } : null,
        present: true,
        ruleIgnored,
        now,
      });
      const ignoreReason = transition.status === 'ignored' ? (matchedRule?.reason ?? existing?.ignore_reason ?? null) : null;
      // ignored_until tracks a manual per-finding ignore only. Rule-based ignores are enforced by
      // re-matching rules on each scan, so shortening or deleting a rule reopens the finding.
      const ignoredUntil = transition.status === 'ignored' ? (existing?.ignored_until ?? null) : null;

      if (!existing) {
        const inserted = await client.query(
          `insert into findings (project_id, target_id, fingerprint, category, scanner, rule_id, severity, title, description,
             file_path, line, package_name, package_version, fixed_version, cve, cwe, status, first_seen_at, last_seen_at,
             ignore_reason, ignored_until, raw)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$18,$19,$20,$21) returning id`,
          [
            project.id, target.id, input.fingerprint, input.category, input.scanner, input.ruleId, input.severity, input.title,
            input.description, input.filePath, input.line, input.packageName, input.packageVersion, input.fixedVersion,
            input.cve, input.cwe, transition.status, now, ignoreReason, ignoredUntil, JSON.stringify(input.raw ?? null),
          ],
        );
        summary.new += 1;
        if (transition.status === 'ignored') summary.ignored += 1;
        if (transition.status === 'open') {
          summary.bySeverity[input.severity] += 1;
          if (input.severity === 'critical') {
            await enqueueAlertsFor(client, project.id, 'finding.new_critical',
              `[Evenfall] ${project.slug} new critical finding in ${input.filePath ?? input.ruleId}`, {
                type: 'finding.new_critical', project: projectInfo, target: targetInfo,
                title: input.title, severity: input.severity,
                file: input.filePath, ruleId: input.ruleId, findingId: inserted.rows[0].id,
              });
          }
        }
      } else {
        const clearedFixedAt = transition.status === 'open';
        await client.query(
          `update findings set category = $2, scanner = $3, rule_id = $4, severity = $5, title = $6, description = $7,
             file_path = $8, line = $9, package_name = $10, package_version = $11, fixed_version = $12, cve = $13, cwe = $14,
             status = $15, last_seen_at = $16,
             fixed_at = case when $17 then null else fixed_at end,
             ignore_reason = $19,
             ignored_until = $20,
             raw = $18
           where id = $1`,
          [
            existing.id, input.category, input.scanner, input.ruleId, input.severity, input.title, input.description,
            input.filePath, input.line, input.packageName, input.packageVersion, input.fixedVersion, input.cve, input.cwe,
            transition.status, now, clearedFixedAt, JSON.stringify(input.raw ?? null), ignoreReason, ignoredUntil,
          ],
        );
        if (transition.regressed) {
          summary.regressed += 1;
          await enqueueAlertsFor(client, project.id, 'finding.regression',
          `[Evenfall] ${project.slug} regression in ${input.filePath ?? input.ruleId}`, {
            type: 'finding.regression', project: projectInfo, target: targetInfo, title: input.title, severity: input.severity,
            file: input.filePath, ruleId: input.ruleId, findingId: existing.id,
          });
        }
        if (transition.newlyIgnored) summary.ignored += 1;
        if (transition.status === 'open') summary.bySeverity[input.severity] += 1;
      }
    }

    // Findings that the current scan no longer sees.
    for (const [fp, existing] of existingByFp) {
      if (seen.has(fp)) continue;
      const ruleIgnored = ignores.some((rule) =>
        ignoreRuleMatches(rule, { fingerprint: fp, ruleId: existing.rule_id, filePath: existing.file_path }, now),
      );
      const transition = decideFindingTransition({
        existing: { status: existing.status, ignoredUntil: existing.ignored_until },
        present: false,
        ruleIgnored,
        now,
      });
      if (transition.status === existing.status) continue;
      await client.query(
        `update findings set status = $2, fixed_at = case when $2 = 'fixed' then $3 else fixed_at end,
           ignore_reason = case when $2 = 'ignored' then ignore_reason else null end,
           ignored_until = case when $2 = 'ignored' then ignored_until else null end
         where id = $1`,
        [existing.id, transition.status, now],
      );
      if (transition.status === 'fixed') summary.fixed += 1;
      if (transition.status === 'open') summary.bySeverity[existing.severity as Severity] += 1;
    }

    const openCounts = await client.query(
      `select severity, count(*)::int as n from findings where target_id = $1 and status = 'open' group by severity`,
      [target.id],
    );
    for (const row of openCounts.rows) {
      const sev = row.severity as Severity;
      if (sev in summary.openBySeverity) summary.openBySeverity[sev] = row.n;
    }
    await client.query(`update projects set updated_at = now() where id = $1`, [project.id]);
    void scanId;
    return summary;
  });
}

interface MaterializedRepo {
  dir: string;
  commit: string | null;
  ref: string;
}

async function materializeRepo(source: Record<string, any>, timeoutMs: number, requestedCommit?: string | null): Promise<MaterializedRepo> {
  const repoUrl = String(source.repo_url ?? '').trim();
  if (!repoUrl) throw new Error('target has no repoUrl');
  if (repoUrl.startsWith('-')) throw new Error('invalid repository URL');
  const branch = String(source.branch || 'main');
  if (!BRANCH_RE.test(branch) || branch.includes('..')) throw new Error('invalid branch name');
  const repoToken = source.repo_token ? decryptSecret(String(source.repo_token)) : null;
  const workRoot = await mkdtemp(path.join(os.tmpdir(), 'evenfall-repo-'));
  try {
    if (repoUrl.startsWith('local://')) {
      const sourceDir = path.resolve(repoUrl.slice('local://'.length));
      const root = path.resolve(process.env.EVENFALL_LOCAL_REPOS_ROOT ?? REPO_ROOT);
      if (sourceDir !== root && !sourceDir.startsWith(root + path.sep)) {
        throw new Error('local:// path is outside EVENFALL_LOCAL_REPOS_ROOT');
      }
      await cp(sourceDir, workRoot, { recursive: true });
      if (requestedCommit) {
        await execGit(['-C', workRoot, 'checkout', '--quiet', '--detach', requestedCommit], timeoutMs, process.env);
      }
    } else {
      const parsed = new URL(repoUrl);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error('repository URL must be http(s):// or local://');
      }
      let cloneUrl = repoUrl;
      if (repoToken) {
        parsed.username = 'x-access-token';
        parsed.password = repoToken;
        cloneUrl = parsed.toString();
      }
      if (requestedCommit) {
        await execGit(['init', '-q', workRoot], timeoutMs, process.env);
        await execGit(['-C', workRoot, 'remote', 'add', 'origin', cloneUrl], timeoutMs, process.env);
        await execGit(['-C', workRoot, 'fetch', '--depth', '1', 'origin', requestedCommit], timeoutMs, process.env);
        await execGit(['-C', workRoot, 'checkout', '--quiet', '--detach', 'FETCH_HEAD'], timeoutMs, process.env);
      } else {
        await execGit(
          ['clone', '--depth', '1', '--single-branch', '--branch', branch, '--', cloneUrl, workRoot],
          timeoutMs,
          process.env,
        );
      }
    }
  } catch (err) {
    await rm(workRoot, { recursive: true, force: true }).catch(() => {});
    throw new Error(redact((err as Error).message, [repoToken]));
  }
  let commit: string | null = null;
  try {
    const res = await execGit(['-C', workRoot, 'rev-parse', 'HEAD'], 30_000, process.env);
    commit = res.stdout.trim() || null;
  } catch {
    commit = null;
  }
  return { dir: workRoot, commit, ref: branch };
}

function imageReferenceFor(target: Record<string, any>): string {
  const ref = String(target.image_ref ?? '').trim();
  const kind = String(target.selector_kind ?? 'tag');
  const value = String(target.selector_value ?? '').trim();
  if (!ref) throw new Error('image target has no image_ref');
  if (!value) return ref;
  return kind === 'digest' ? `${ref}@${value}` : `${ref}:${value}`;
}

async function evaluateCiGate(
  pool: pg.Pool,
  project: { id: string },
  target: Record<string, any>,
  inputs: FindingInput[],
  failOn: string,
  now: Date,
): Promise<GateResult> {
  const baselineRes = await pool.query(`select * from findings where target_id = $1`, [target.id]);
  const baseline = new Map<string, Record<string, any>>();
  for (const row of baselineRes.rows) baseline.set(row.fingerprint, row);
  const ignoreRes = await pool.query(`select * from finding_ignores where project_id = $1`, [project.id]);
  const ignores: IgnoreRule[] = ignoreRes.rows.map((r) => ({
    fingerprint: r.fingerprint,
    ruleId: r.rule_id,
    pathGlob: r.path_glob,
    expiresAt: r.expires_at,
    reason: r.reason,
  }));
  const findings: GateFinding[] = [];
  const seen = new Set<string>();
  for (const input of inputs) {
    if (seen.has(input.fingerprint)) continue;
    seen.add(input.fingerprint);
    const existing = baseline.get(input.fingerprint) ?? null;
    const ruleIgnored = ignores.some((rule) =>
      ignoreRuleMatches(rule, { fingerprint: input.fingerprint, ruleId: input.ruleId, filePath: input.filePath }, now),
    );
    let transition: 'new' | 'regressed' | null = null;
    if (!existing) {
      if (ruleIgnored) continue;
      transition = 'new';
    } else {
      const manualActive = existing.status === 'ignored' && existing.ignored_until
        && new Date(existing.ignored_until).getTime() > now.getTime();
      if (ruleIgnored || manualActive) continue;
      if (existing.status === 'open') continue;
      transition = 'regressed';
    }
    findings.push({
      fingerprint: input.fingerprint,
      transition,
      severity: input.severity,
      ruleId: input.ruleId,
      title: input.title,
      category: input.category,
      filePath: input.filePath,
      packageName: input.packageName,
      packageVersion: input.packageVersion,
      fixedVersion: input.fixedVersion,
      cve: input.cve,
      imageRef: null,
      imageDigest: null,
      targetName: String(target.name),
    });
  }
  const result = evaluateGate(findings, failOn);
  if (!result) throw new Error(`invalid fail-on value: ${failOn}`);
  return result;
}

async function processScan(pool: pg.Pool, scanId: string, options: WorkerOptions) {
  const claimed = await pool.query(
    `update scans set status = 'running', started_at = now()
     where id = $1 and (status = 'queued' or (status = 'running' and started_at < now() - interval '15 minutes'))
     returning *`,
    [scanId],
  );
  const scan = claimed.rows[0];
  if (!scan) return { skipped: true };

  let workDir: string | null = null;
  let project: Record<string, any> | null = null;
  let target: Record<string, any> | null = null;
  let registryPassword: string | null = null;
  const bins: ScannerBins = { ...defaultBins(), ...(options.bins ?? {}) };
  try {
    const projectRes = await pool.query(`select * from projects where id = $1`, [scan.project_id]);
    project = projectRes.rows[0] ?? null;
    if (!project) {
      await pool.query(`update scans set status = 'failed', finished_at = now(), error = 'project missing' where id = $1`, [scan.id]);
      return { failed: true };
    }
    const targetRes = await pool.query(`select * from scan_targets where id = $1 and project_id = $2`, [scan.target_id, project.id]);
    target = targetRes.rows[0] ?? null;
    if (!target) {
      await pool.query(`update scans set status = 'failed', finished_at = now(), error = 'scan target missing' where id = $1`, [scan.id]);
      return { failed: true };
    }
    const projectInfo = project as { id: string; slug: string; name: string };

    if (target.kind === 'image') {
      const digestOverride = scan.trigger === 'ci' && scan.image_digest ? String(scan.image_digest) : null;
      const imageRef = digestOverride ? `${String(target.image_ref)}@${digestOverride}` : imageReferenceFor(target);
      const username = target.registry_username ? String(target.registry_username) : null;
      registryPassword = target.registry_token ? decryptSecret(String(target.registry_token)) : null;
      const result = options.imageScanner
        ? await options.imageScanner(imageRef, target.id, { username, password: registryPassword })
        : await scanImage(imageRef, target.id, {
            bins,
            cacheDir: options.trivyCacheDir,
            timeoutMs: options.scanTimeoutMs,
            username,
            password: registryPassword,
          });
      if (result.errors.length > 0) {
        throw new Error(result.errors.map((e) => `${e.scanner}: ${e.message}`).join('; ').slice(0, 2000));
      }
      const digest = result.digest ?? (imageRef.includes('@') ? imageRef.split('@')[1] ?? null : null);
      const versions = options.imageScanner ? {} : await scannerVersions(bins);
      if (scan.trigger === 'ci') {
        const gate = await evaluateCiGate(
          pool,
          projectInfo,
          target,
          result.findings,
          String(scan.fail_on ?? project.gate_fail_on ?? 'new:high'),
          new Date(),
        );
        const bySeverity: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
        for (const finding of gate.findings) bySeverity[finding.severity] += 1;
        const summary: ScanSummary = {
          total: result.findings.length,
          new: gate.counts.new,
          fixed: 0,
          regressed: gate.counts.regressed,
          ignored: 0,
          bySeverity,
          openBySeverity: { ...bySeverity },
        };
        await pool.query(
          `update scans set status = 'done', finished_at = now(), image_digest = $2, ref = $3,
             scanner_versions = $4, summary = $5, raw = $6, gate = $7, error = null where id = $1`,
          [
            scan.id,
            digest,
            imageRef,
            JSON.stringify(versions),
            JSON.stringify(summary),
            JSON.stringify({ imageRef, digest, findingCount: result.findings.length, gate: true }),
            JSON.stringify(gate),
          ],
        );
        return gate;
      }
      const targetInfo: FindingTarget = { id: target.id, name: target.name, kind: 'image', imageRef, imageDigest: digest };
      const summary = await applyScanFindings(pool, projectInfo, scan.id, result.findings, new Date(), targetInfo);
      await pool.query(
        `update scans set status = 'done', finished_at = now(), image_digest = $2, ref = $3,
           scanner_versions = $4, summary = $5, raw = $6, error = null where id = $1`,
        [
          scan.id,
          digest,
          imageRef,
          JSON.stringify(versions),
          JSON.stringify(summary),
          JSON.stringify({ imageRef, digest, findingCount: result.findings.length }),
        ],
      );
      return summary;
    }

    const requestedCommit = scan.trigger === 'ci' && scan.commit_sha ? String(scan.commit_sha) : null;
    const repo = await materializeRepo(target, options.scanTimeoutMs ?? 180_000, requestedCommit);
    workDir = repo.dir;
    const result = options.scanner
      ? await options.scanner(repo.dir)
      : await runScanners(repo.dir, { bins, cacheDir: options.trivyCacheDir });
    const versions = options.scanner ? {} : await scannerVersions(bins);
    const errorText = result.errors.length > 0
      ? result.errors.map((e) => `${e.scanner}: ${e.message}`).join('; ').slice(0, 2000)
      : null;

    if (scan.trigger === 'ci') {
      if (result.errors.length > 0) throw new Error(errorText ?? 'scanner error');
      const gate = await evaluateCiGate(pool, projectInfo, target, result.findings, String(scan.fail_on ?? 'new:high'), new Date());
      const bySeverity: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
      for (const finding of gate.findings) bySeverity[finding.severity] += 1;
      const summary: ScanSummary = {
        total: result.findings.length,
        new: gate.counts.new,
        fixed: 0,
        regressed: gate.counts.regressed,
        ignored: 0,
        bySeverity,
        openBySeverity: { ...bySeverity },
      };
      await pool.query(
        `update scans set status = 'done', finished_at = now(), commit_sha = $2, ref = $3,
           scanner_versions = $4, summary = $5, raw = $6, gate = $7, error = null where id = $1`,
        [
          scan.id,
          repo.commit,
          repo.ref,
          JSON.stringify(versions),
          JSON.stringify(summary),
          JSON.stringify({ root: repo.dir, scannerErrors: result.errors, findingCount: result.findings.length, gate: true }),
          JSON.stringify(gate),
        ],
      );
      return gate;
    }

    const targetInfo: FindingTarget = { id: target.id, name: target.name, kind: 'git' };
    const summary = await applyScanFindings(pool, projectInfo, scan.id, result.findings, new Date(), targetInfo);
    await pool.query(
      `update scans set status = 'done', finished_at = now(), commit_sha = $2, ref = $3,
         scanner_versions = $4, summary = $5, raw = $6, error = $7 where id = $1`,
      [
        scan.id,
        repo.commit,
        repo.ref,
        JSON.stringify(versions),
        JSON.stringify(summary),
        JSON.stringify({ root: repo.dir, scannerErrors: result.errors, findingCount: result.findings.length }),
        errorText,
      ],
    );
    return summary;
  } catch (err) {
    const message = redact((err as Error).message, [project?.repo_token, target?.repo_token, registryPassword]).slice(0, 2000);
    await pool.query(`update scans set status = 'failed', finished_at = now(), error = $2 where id = $1`, [scan.id, message]).catch(() => {});
    options.log?.(`scan ${scan.id} failed: ${message}`);
    return { failed: true, error: message };
  } finally {
    if (workDir) await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Alert delivery and prune
// ---------------------------------------------------------------------------

async function deliverAlert(pool: pg.Pool, job: JobRow, options: WorkerOptions): Promise<void> {
  const payload = job.payload as { alertId: string; eventType: string; subject: string; body: Record<string, unknown>; eventId?: string };
  const res = await pool.query(`select * from alerts where id = $1`, [payload.alertId]);
  const alert = res.rows[0];
  if (!alert) throw new Error('alert not found');
  if (!alert.enabled) return;

  const attempts = job.attempts;
  const eventId = payload.eventId ?? null;
  try {
    let status: number;
    if (alert.type === 'webhook' || alert.type === 'slack' || alert.type === 'discord') {
      const channel = alert.type === 'slack' || alert.type === 'discord';
      const target = channel ? decryptSecret(String(alert.target)) : String(alert.target);
      const targetUrl = new URL(target);
      if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') throw new Error(`${alert.type} target must be an http(s) URL`);
      const allowPrivate = options.allowPrivateWebhookTargets ?? process.env.EVENFALL_WEBHOOK_ALLOW_PRIVATE === '1';
      if (!allowPrivate && isPrivateHostname(targetUrl.hostname)) {
        throw new Error(`${alert.type} target ${targetUrl.hostname} is a private address`);
      }
      const headers: Record<string, string> = { 'content-type': 'application/json', 'user-agent': 'Evenfall/0.6' };
      let outgoing: string;
      if (alert.type === 'slack') {
        outgoing = JSON.stringify({ text: renderChannelText(payload.subject, payload.body) });
      } else if (alert.type === 'discord') {
        outgoing = JSON.stringify({ content: renderChannelText(payload.subject, payload.body).slice(0, 1900) });
      } else {
        outgoing = JSON.stringify({
          version: 1,
          ...(eventId ? { eventId } : {}),
          ...payload.body,
          type: payload.eventType,
          subject: payload.subject,
          alert: { id: alert.id, name: alert.name },
        });
        const secret = alert.secret ? decryptSecret(String(alert.secret)) : null;
        if (secret) headers['x-evenfall-signature'] = 'sha256=' + createHmac('sha256', secret).update(outgoing).digest('hex');
      }
      const fetchImpl = options.fetchImpl ?? fetch;
      const response = await fetchImpl(targetUrl, {
        method: 'POST',
        headers,
        body: outgoing,
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
      });
      status = response.status;
      if (!response.ok) {
        await pool.query(
          `insert into alert_deliveries (alert_id, event_id, event_type, subject, body, status, error, attempts) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [alert.id, eventId, payload.eventType, payload.subject, JSON.stringify(payload.body), status, `${alert.type} responded ${status}`, attempts],
        );
        throw new Error(`${alert.type} responded ${status}`);
      }
    } else {
      const smtp = await getSetting<Record<string, any>>(pool, 'smtp');
      if (!smtp) throw new Error('smtp is not configured');
      const transport = nodemailer.createTransport({
        host: smtp.host,
        port: Number(smtp.port),
        secure: Boolean(smtp.secure),
        auth: smtp.user ? { user: smtp.user, pass: smtp.pass ? decryptSecret(String(smtp.pass)) : undefined } : undefined,
        connectionTimeout: 5000,
        greetingTimeout: 5000,
        socketTimeout: 5000,
      });
      try {
        await transport.sendMail({
          from: smtp.from,
          to: alert.target,
          subject: payload.subject,
          text: renderEmailText(payload.body),
        });
      } finally {
        transport.close();
      }
      status = 250;
    }
    await pool.query(
      `insert into alert_deliveries (alert_id, event_id, event_type, subject, body, status, attempts, sent_at) values ($1,$2,$3,$4,$5,$6,$7,now())`,
      [alert.id, eventId, payload.eventType, payload.subject, JSON.stringify(payload.body), status, attempts],
    );
  } catch (err) {
    const message = (err as Error).message;
    if (!message.includes('responded')) {
      await pool.query(
        `insert into alert_deliveries (alert_id, event_id, event_type, subject, body, status, error, attempts) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [alert.id, eventId, payload.eventType, payload.subject, JSON.stringify(payload.body), 0, message.slice(0, 500), attempts],
      );
    }
    throw err;
  }
}

async function processGithubCheck(pool: pg.Pool, checkId: string, options: WorkerOptions): Promise<void> {
  const log = options.log ?? (() => {});
  const fetchImpl = options.fetchImpl ?? fetch;
  const config = githubAppConfig();
  const checkRow = (await pool.query(`select * from github_check_runs where id = $1`, [checkId])).rows[0] as Record<string, any> | undefined;
  if (!checkRow) throw new Error('github check row not found');
  if (!config) throw new Error('github app not configured');
  const projectRow = (await pool.query(`select * from projects where id = $1`, [checkRow.project_id])).rows[0] as Record<string, any> | undefined;
  const mapping = (await pool.query(`select * from github_repositories where project_id = $1`, [checkRow.project_id])).rows[0] as Record<string, any> | undefined;
  const installation = mapping
    ? (await pool.query(`select * from github_installations where id = $1`, [mapping.installation_id])).rows[0] as Record<string, any> | undefined
    : undefined;
  if (!projectRow || !mapping || !installation) throw new Error('github repository mapping missing for check run');
  const repoFullName = String(mapping.repo_full_name);
  const installationId = String(installation.installation_id);
  const baseUrl = (options.publicUrl ?? process.env.EVENFALL_PUBLIC_URL ?? process.env.PUBLIC_URL ?? 'http://localhost:8080').replace(/\/+$/, '');
  const tokenCache = (globalThis as any).__evenfallGithubTokens as Map<string, { token: string; expiresAt: number }> | undefined;
  const cache = tokenCache ?? new Map<string, { token: string; expiresAt: number }>();
  (globalThis as any).__evenfallGithubTokens = cache;

  async function token(): Promise<string> {
    const cached = cache.get(installationId);
    if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;
    const fresh = await fetchGithubInstallationToken(config!, installationId, fetchImpl);
    cache.set(installationId, fresh);
    return fresh.token;
  }

  async function gh(method: string, pathname: string, body?: unknown): Promise<any> {
    const res = await fetchImpl(`${config!.apiBase}${pathname}`, {
      method,
      headers: { authorization: `Bearer ${await token()}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`GitHub API ${method} ${pathname} failed: HTTP ${res.status}${data?.message ? ` ${String(data.message)}` : ''}`);
    return data;
  }

  let checkRunId: string | null = checkRow.check_run_id ? String(checkRow.check_run_id) : null;
  try {
    if (!checkRunId) {
      const created = await gh('POST', `/repos/${repoFullName}/check-runs`, {
        name: 'Evenfall Gate',
        head_sha: checkRow.head_sha,
        status: 'in_progress',
        started_at: new Date().toISOString(),
        external_id: checkId,
        details_url: `${baseUrl}/#/projects/${checkRow.project_id}/gate`,
      });
      checkRunId = String(created.id);
      await pool.query(`update github_check_runs set check_run_id = $2, status = 'in_progress', updated_at = now() where id = $1`, [checkId, checkRunId]);
    } else {
      await pool.query(`update github_check_runs set status = 'in_progress', updated_at = now() where id = $1`, [checkId]);
    }

    const gitTarget = (await pool.query(
      `select * from scan_targets where project_id = $1 and kind = 'git' and is_default limit 1`,
      [checkRow.project_id],
    )).rows[0] as Record<string, any> | undefined;
    if (!gitTarget || !gitTarget.repo_url) throw new Error('project has no repository target configured');
    const baseline = await pool.query(
      `select 1 from scans where target_id = $1 and trigger <> 'ci' and status = 'done' limit 1`,
      [gitTarget.id],
    );
    if (!baseline.rowCount) {
      const boot = await tx(pool, async (client) => {
        const res = await client.query(`insert into scans (project_id, target_id, trigger, status) values ($1, $2, 'bootstrap', 'queued') returning id`, [checkRow.project_id, gitTarget.id]);
        await enqueue(client, 'scan.run', { scanId: res.rows[0].id });
        return res.rows[0].id as string;
      });
      await processScan(pool, boot, options);
      const bootRow = (await pool.query(`select status, error from scans where id = $1`, [boot])).rows[0];
      if (!bootRow || bootRow.status !== 'done') throw new Error(`baseline scan failed: ${bootRow?.error ?? 'unknown error'}`);
    }
    const scanId = await tx(pool, async (client) => {
      const res = await client.query(
        `insert into scans (project_id, target_id, trigger, status, commit_sha, fail_on)
         values ($1, $2, 'ci', 'queued', $3, $4) returning id`,
        [checkRow.project_id, gitTarget.id, checkRow.head_sha, projectRow.gate_fail_on ?? 'new:high'],
      );
      await enqueue(client, 'scan.run', { scanId: res.rows[0].id });
      return res.rows[0].id as string;
    });
    await processScan(pool, scanId, options);
    const scan = (await pool.query(`select * from scans where id = $1`, [scanId])).rows[0] as Record<string, any> | undefined;
    if (!scan || scan.status !== 'done') throw new Error(`gate scan failed: ${scan?.error ?? 'unknown error'}`);
    if (!scan.gate) throw new Error('gate result missing');
    const gate = scan.gate as Record<string, any>;
    const output = buildGithubCheckOutput(gate, {
      projectId: String(checkRow.project_id),
      projectName: String(projectRow.name ?? checkRow.project_id),
      scanId,
      baseUrl,
    });
    await gh('PATCH', `/repos/${repoFullName}/check-runs/${checkRunId}`, {
      status: 'completed',
      conclusion: output.conclusion,
      completed_at: new Date().toISOString(),
      details_url: output.detailsUrl,
      output: { title: output.title, summary: output.summary, annotations: output.annotations },
    });
    await pool.query(
      `update github_check_runs set scan_id = $2, status = 'completed', conclusion = $3, annotations_count = $4, updated_at = now() where id = $1`,
      [checkId, scanId, output.conclusion === 'success' ? 'success' : 'failure', output.annotationCount],
    );
    log(`github check ${checkId} completed: ${output.conclusion}`);
  } catch (err) {
    const message = (err as Error).message;
    log(`github check ${checkId} failed: ${message}`);
    try {
      if (checkRunId) {
        await gh('PATCH', `/repos/${repoFullName}/check-runs/${checkRunId}`, {
          status: 'completed',
          conclusion: 'failure',
          completed_at: new Date().toISOString(),
          details_url: `${baseUrl}/#/projects/${checkRow.project_id}/gate`,
          output: { title: 'Evenfall Gate failed', summary: `Gate could not be evaluated: ${message}`.slice(0, 60000), annotations: [] },
        });
      }
      await pool.query(
        `update github_check_runs set status = 'failed', conclusion = 'failure', updated_at = now() where id = $1`,
        [checkId],
      );
    } catch (reportErr) {
      await pool.query(`update github_check_runs set status = 'failed', conclusion = 'failure', updated_at = now() where id = $1`, [checkId]).catch(() => {});
      throw reportErr;
    }
  }
}

export async function prune(pool: pg.Pool, retentionDays?: number): Promise<{ events: number; deliveries: number; jobs: number; sessions: number; invitations: number; webhookDeliveries: number; checkRuns: number; outboundEvents: number }> {
  const days = retentionDays ?? (await getSetting<number>(pool, 'retentionDays')) ?? 30;
  const events = await pool.query(`delete from error_events where received_at < now() - ($1::int * interval '1 day')`, [days]);
  const deliveries = await pool.query(`delete from alert_deliveries where created_at < now() - interval '90 days'`);
  const jobs = await pool.query(`delete from jobs where status in ('done', 'failed') and created_at < now() - interval '7 days'`);
  const sessions = await pool.query(`delete from sessions where expires_at < now()`);
  const invitations = await pool.query(
    `delete from invitations
      where expires_at < now()
         or accepted_at < now() - interval '30 days'
         or revoked_at < now() - interval '30 days'`,
  );
  const webhookDeliveries = await pool.query(`delete from github_webhook_deliveries where received_at < now() - interval '30 days'`);
  const checkRuns = await pool.query(`delete from github_check_runs where created_at < now() - interval '90 days'`);
  const outboundEvents = await pool.query(`delete from outbound_events where created_at < now() - interval '90 days'`);
  return {
    events: events.rowCount ?? 0,
    deliveries: deliveries.rowCount ?? 0,
    jobs: jobs.rowCount ?? 0,
    sessions: sessions.rowCount ?? 0,
    invitations: invitations.rowCount ?? 0,
    webhookDeliveries: webhookDeliveries.rowCount ?? 0,
    checkRuns: checkRuns.rowCount ?? 0,
    outboundEvents: outboundEvents.rowCount ?? 0,
  };
}

export async function enqueueScheduledScans(pool: pg.Pool): Promise<number> {
  const due = await pool.query(
    `select t.id as target_id, t.project_id from scan_targets t
     join projects p on p.id = t.project_id
     where p.scan_schedule_seconds is not null and t.kind = 'git' and t.is_default and t.repo_url is not null
       and not exists (select 1 from scans s where s.target_id = t.id and s.status in ('queued', 'running'))
       and coalesce((select max(s.created_at) from scans s where s.target_id = t.id), to_timestamp(0))
           < now() - (p.scan_schedule_seconds * interval '1 second')`,
  );
  for (const row of due.rows) {
    await tx(pool, async (client) => {
      const scan = await client.query(`insert into scans (project_id, target_id, trigger) values ($1, $2, 'schedule') returning id`, [row.project_id, row.target_id]);
      await enqueue(client, 'scan.run', { scanId: scan.rows[0].id });
    });
  }
  return due.rows.length;
}

// ---------------------------------------------------------------------------
// Worker loop
// ---------------------------------------------------------------------------

export async function runScheduledMaintenance(pool: pg.Pool): Promise<{ owned: boolean; scheduled: number; pruned: boolean }> {
  const client = await pool.connect();
  try {
    const lock = await client.query(`select pg_try_advisory_lock(hashtext($1)) as owned`, ['evenfall_worker_maintenance']);
    if (!lock.rows[0]?.owned) return { owned: false, scheduled: 0, pruned: false };
    try {
      const scheduled = await enqueueScheduledScans(pool).catch(() => 0);
      await sweepStuckWork(pool).catch(() => {});
      const pruned = await enqueueDailyPrune(pool).catch(() => false);
      return { owned: true, scheduled, pruned };
    } finally {
      await client.query(`select pg_advisory_unlock(hashtext($1))`, ['evenfall_worker_maintenance']).catch(() => {});
    }
  } finally {
    client.release();
  }
}

export async function enqueueDailyPrune(pool: pg.Pool, now = Date.now()): Promise<boolean> {
  const active = await pool.query(`select 1 from jobs where queue = 'prune.run' and status in ('pending', 'running') limit 1`);
  if (active.rowCount) return false;
  const last = await getSetting<number>(pool, 'lastPruneAt');
  if (last && now - Number(last) < 24 * 60 * 60 * 1000) return false;
  await enqueue(pool, 'prune.run', {});
  return true;
}

/** Fails scans and jobs left running by a worker that died. */
export async function sweepStuckWork(pool: pg.Pool): Promise<void> {
  await pool.query(
    `update jobs set status = 'failed', last_error = 'worker stopped mid-job', locked_at = null
     where status = 'running' and locked_at < now() - interval '15 minutes' and attempts >= 3`,
  );
  await pool.query(
    `update scans s set status = 'failed', finished_at = now(), error = 'worker stopped during scan'
     where s.status = 'running' and s.started_at < now() - interval '15 minutes'
       and not exists (
         select 1 from jobs j
         where j.queue = 'scan.run' and (j.payload->>'scanId') = s.id::text
           and (j.status = 'pending' or (j.status = 'running' and j.locked_at >= now() - interval '15 minutes'))
       )`,
  );
}

export function createWorker(options: WorkerOptions) {
  const { pool } = options;
  const log = options.log ?? (() => {});
  const maxAttempts = options.maxAttempts ?? 3;
  const retryDelays = options.retryDelaysMs ?? [1000, 5000, 30_000];

  async function handle(job: JobRow): Promise<void> {
    switch (job.queue) {
      case 'event.group':
        await processEventGroup(pool, String((job.payload as Record<string, unknown>).eventRowId));
        return;
      case 'scan.run':
        await processScan(pool, String((job.payload as Record<string, unknown>).scanId), { ...options, log });
        return;
      case 'github.check':
        await processGithubCheck(pool, String((job.payload as Record<string, unknown>).checkId), { ...options, log });
        return;
      case 'alert.send':
        await deliverAlert(pool, job, options);
        return;
      case 'alert.test': {
        const alertId = String((job.payload as Record<string, unknown>).alertId ?? '');
        const alertRes = await pool.query(`select * from alerts where id = $1`, [alertId]).catch(() => ({ rows: [] as Record<string, any>[] }));
        const alert = alertRes.rows[0] as Record<string, any> | undefined;
        if (!alert) throw new Error('alert not found');
        const testJob: JobRow = {
          ...job,
          payload: {
            alertId: alert.id,
            eventType: 'test',
            subject: `[Evenfall] ${alert.name} test alert`,
            body: { type: 'test', title: 'Test alert', message: 'This is a test notification from Evenfall.', alert: alert.name },
          },
        };
        await deliverAlert(pool, testJob, options);
        return;
      }
      case 'prune.run':
        await prune(pool, (job.payload as Record<string, unknown>).retentionDays as number | undefined);
        await putSetting(pool, 'lastPruneAt', Date.now());
        return;
      default:
        throw new Error(`unknown queue ${job.queue}`);
    }
  }

  async function runOnce(): Promise<boolean> {
    const job = await claimJob(pool);
    if (!job) return false;
    try {
      await handle(job);
      await completeJob(pool, String(job.id));
      return true;
    } catch (err) {
      const message = (err as Error).message.slice(0, 1000);
      log(`job ${job.id} (${job.queue}) failed attempt ${job.attempts}: ${message}`);
      if (job.attempts < maxAttempts) {
        const delay = retryDelays[Math.min(job.attempts - 1, retryDelays.length - 1)] ?? 1000;
        await failJob(pool, String(job.id), message, new Date(Date.now() + delay));
      } else {
        await failJob(pool, String(job.id), message, null);
      }
      return true;
    }
  }

  async function drain(limit = 1000): Promise<number> {
    let count = 0;
    while (count < limit && (await runOnce())) count++;
    return count;
  }

  async function runLoop(signal: AbortSignal, pollMs = 400): Promise<void> {
    let lastSchedule = 0;
    while (!signal.aborted) {
      let worked = false;
      try {
        worked = await runOnce();
      } catch (err) {
        log(`worker error: ${(err as Error).message}`);
      }
      try {
        writeFileSync(process.env.EVENFALL_WORKER_HEARTBEAT ?? path.join(os.tmpdir(), 'evenfall-worker-heartbeat'), new Date().toISOString());
      } catch {}
      if (Date.now() - lastSchedule > 15_000) {
        lastSchedule = Date.now();
        await runScheduledMaintenance(pool).catch(() => {});
      }
      if (!worked) await sleep(pollMs);
    }
  }

  return { runOnce, drain, runLoop, handle };
}
