import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  containerFingerprint,
  dependencyFingerprint,
  finalizeDraft,
  iacFingerprint,
  normalizeSeverity,
  sastFingerprint,
  secretFingerprint,
  type FindingInput,
  type Severity,
} from '../../core/src/index.ts';

export const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
export const BUNDLED_RULES = path.join(import.meta.dirname, '..', 'rules', 'evenfall.yml');

function str(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function firstCwe(value: unknown): string | null {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  for (const item of list) {
    if (typeof item === 'string') {
      const m = item.match(/CWE-\d+/i);
      if (m) return m[0].toUpperCase();
    }
  }
  return null;
}

export function gitleaksSeverity(ruleId: string): Severity {
  const id = ruleId.toLowerCase();
  if (/private-key|aws-access-token|github-pat|gitlab-pat|.*token.*|.*private.*key.*/.test(id)) return 'critical';
  if (/generic|entropy/.test(id)) return 'high';
  return 'medium';
}

export interface GitleaksFinding {
  RuleID?: string;
  Description?: string;
  File?: string;
  StartLine?: number;
  Secret?: string;
  Match?: string;
  [key: string]: unknown;
}

export function parseGitleaks(output: unknown): FindingInput[] {
  if (!Array.isArray(output)) return [];
  const findings: FindingInput[] = [];
  for (const raw of output as GitleaksFinding[]) {
    const ruleId = str(raw.RuleID) ?? 'gitleaks-unknown';
    const filePath = str(raw.File);
    const secret = str(raw.Secret) ?? str(raw.Match) ?? '';
    if (!secret) continue;
    findings.push(
      finalizeDraft({
        category: 'secret',
        scanner: 'gitleaks',
        ruleId,
        severity: gitleaksSeverity(ruleId),
        title: str(raw.Description) ?? ruleId,
        description: str(raw.Description),
        filePath,
        line: typeof raw.StartLine === 'number' ? raw.StartLine : null,
        fingerprint: secretFingerprint(ruleId, filePath, secret, typeof raw.StartLine === 'number' ? raw.StartLine : null),
        raw,
      }),
    );
  }
  return findings;
}

interface TrivyVuln {
  VulnerabilityID?: string;
  PkgName?: string;
  InstalledVersion?: string;
  FixedVersion?: string;
  Severity?: string;
  Title?: string;
  Description?: string;
  CweIDs?: string[];
  [key: string]: unknown;
}

interface TrivyMisconfig {
  ID?: string;
  AVDID?: string;
  Title?: string;
  Description?: string;
  Severity?: string;
  Resolution?: string;
  CauseMetadata?: { StartLine?: number; EndLine?: number; Resource?: string; [key: string]: unknown };
  [key: string]: unknown;
}

interface TrivyResult {
  Target?: string;
  Class?: string;
  Type?: string;
  Vulnerabilities?: TrivyVuln[];
  Misconfigurations?: TrivyMisconfig[];
  [key: string]: unknown;
}

export function parseTrivy(output: unknown): FindingInput[] {
  const doc = output as { Results?: TrivyResult[] } | null;
  const results = Array.isArray(doc?.Results) ? doc!.Results : [];
  const findings: FindingInput[] = [];
  for (const result of results) {
    const target = str(result.Target) ?? '<unknown>';
    const ecosystem = str(result.Type) ?? str(result.Class) ?? 'unknown';
    for (const vuln of result.Vulnerabilities ?? []) {
      const id = str(vuln.VulnerabilityID);
      const pkg = str(vuln.PkgName);
      const version = str(vuln.InstalledVersion);
      if (!id || !pkg || !version) continue;
      findings.push(
        finalizeDraft({
          category: 'dependency',
          scanner: 'trivy',
          ruleId: id,
          severity: normalizeSeverity(vuln.Severity),
          title: str(vuln.Title) ?? id,
          description: str(vuln.Description),
          filePath: target,
          packageName: pkg,
          packageVersion: version,
          fixedVersion: str(vuln.FixedVersion),
          cve: id,
          cwe: firstCwe(vuln.CweIDs),
          fingerprint: dependencyFingerprint(ecosystem, pkg, version, id),
          raw: vuln,
        }),
      );
    }
    for (const misconfig of result.Misconfigurations ?? []) {
      const id = str(misconfig.ID) ?? str(misconfig.AVDID);
      if (!id) continue;
      const startLine = typeof misconfig.CauseMetadata?.StartLine === 'number' ? misconfig.CauseMetadata.StartLine : null;
      const resource = str(misconfig.CauseMetadata?.Resource) ?? (startLine !== null ? `line:${startLine}` : null);
      findings.push(
        finalizeDraft({
          category: 'iac',
          scanner: 'trivy',
          ruleId: id,
          severity: normalizeSeverity(misconfig.Severity),
          title: str(misconfig.Title) ?? id,
          description: [str(misconfig.Description), str(misconfig.Resolution) ? `Fix: ${misconfig.Resolution}` : null]
            .filter(Boolean)
            .join(' ') || null,
          filePath: target,
          line: startLine,
          cwe: null,
          fingerprint: iacFingerprint(id, target, resource),
          raw: misconfig,
        }),
      );
    }
  }
  return findings;
}

interface SemgrepResult {
  check_id?: string;
  path?: string;
  start?: { line?: number; col?: number };
  extra?: {
    message?: string;
    severity?: string;
    metadata?: Record<string, unknown>;
    lines?: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export function parseTrivyImage(output: unknown, targetId: string): { findings: FindingInput[]; digest: string | null } {
  const doc = output as { Results?: TrivyResult[]; Metadata?: Record<string, unknown> } | null;
  const results = Array.isArray(doc?.Results) ? doc!.Results : [];
  const metadata = doc?.Metadata ?? {};
  const repoDigests = Array.isArray(metadata.RepoDigests) ? metadata.RepoDigests.filter((v): v is string => typeof v === 'string') : [];
  const digestMatch = repoDigests.join(' ').match(/sha256:[a-f0-9]{64}/i);
  const imageId = str(metadata.ImageID);
  const digest = digestMatch?.[0] ?? (imageId?.match(/sha256:[a-f0-9]{64}/i)?.[0] ?? null);
  const findings: FindingInput[] = [];
  for (const result of results) {
    const target = str(result.Target) ?? '<image>';
    const ecosystem = str(result.Type) ?? 'image';
    for (const vuln of result.Vulnerabilities ?? []) {
      const id = str(vuln.VulnerabilityID);
      const pkg = str(vuln.PkgName);
      const version = str(vuln.InstalledVersion);
      if (!id || !pkg || !version) continue;
      findings.push(
        finalizeDraft({
          category: 'container',
          scanner: 'trivy',
          ruleId: id,
          severity: normalizeSeverity(vuln.Severity),
          title: str(vuln.Title) ?? id,
          description: str(vuln.Description),
          filePath: target,
          packageName: pkg,
          packageVersion: version,
          fixedVersion: str(vuln.FixedVersion),
          cve: id,
          cwe: firstCwe(vuln.CweIDs),
          fingerprint: containerFingerprint(targetId, ecosystem, pkg, version, id),
          raw: { ...vuln, _image: { ecosystem, target } },
        }),
      );
    }
  }
  return { findings, digest };
}

export interface ImageScanOptions {
  bins?: Partial<ScannerBins>;
  cacheDir?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  username?: string | null;
  password?: string | null;
  insecure?: boolean;
}

export interface ImageScanResult {
  findings: FindingInput[];
  errors: Array<{ scanner: string; message: string }>;
  digest: string | null;
}

export async function scanImage(imageRef: string, targetId: string, options: ImageScanOptions = {}): Promise<ImageScanResult> {
  const bins: ScannerBins = { ...defaultBins(options.env ?? process.env), ...(options.bins ?? {}) };
  const timeoutMs = options.timeoutMs ?? 10 * 60 * 1000;
  const cacheDir = options.cacheDir ?? path.join(REPO_ROOT, '.tools', 'trivy-cache');
  const env: NodeJS.ProcessEnv = {
    ...(options.env ?? process.env),
    TRIVY_NO_PROGRESS: 'true',
    ...(options.username ? { TRIVY_USERNAME: options.username } : {}),
    ...(options.password ? { TRIVY_PASSWORD: options.password } : {}),
  };
  try {
    const { stdout } = await run(
      bins.trivy,
      ['image', '--scanners', 'vuln', '--format', 'json', '--quiet', '--skip-version-check', '--image-src', 'remote',
        ...(options.insecure ? ['--insecure'] : []),
        '--cache-dir', cacheDir, imageRef],
      timeoutMs,
      env,
    );
    const parsed = parseTrivyImage(JSON.parse(stdout), targetId);
    return { findings: parsed.findings, errors: [], digest: parsed.digest };
  } catch (err) {
    return { findings: [], errors: [{ scanner: 'trivy', message: (err as Error).message }], digest: null };
  }
}

export function parseSemgrep(output: unknown, repoRoot?: string): FindingInput[] {
  const doc = output as { results?: SemgrepResult[] } | null;
  const results = Array.isArray(doc?.results) ? doc!.results : [];
  const findings: FindingInput[] = [];
  const root = repoRoot ? repoRoot.replace(/\\/g, '/').replace(/\/+$/, '') + '/' : null;
  for (const result of results) {
    const rawRuleId = str(result.check_id);
    const rawPath = str(result.path);
    if (!rawRuleId || !rawPath) continue;
    const ruleId = rawRuleId.includes('evenfall.') ? rawRuleId.slice(rawRuleId.lastIndexOf('evenfall.')) : rawRuleId;
    let filePath = rawPath.replace(/\\/g, '/');
    if (root && filePath.startsWith(root)) filePath = filePath.slice(root.length);
    filePath = filePath.replace(/^\.\//, '');
    const extra = result.extra ?? {};
    const metadata = extra.metadata ?? {};
    const message = str(extra.message) ?? ruleId;
    const severity: Severity = metadata.evenfall_severity !== undefined
      ? normalizeSeverity(metadata.evenfall_severity)
      : extra.severity === 'ERROR'
        ? 'high'
        : extra.severity === 'WARNING'
          ? 'medium'
          : 'low';
    const snippet = str(extra.lines) ?? '';
    findings.push(
      finalizeDraft({
        category: 'sast',
        scanner: 'semgrep',
        ruleId,
        severity,
        title: message.length > 140 ? message.slice(0, 137) + '...' : message,
        description: message,
        filePath,
        line: typeof result.start?.line === 'number' ? result.start.line : null,
        cwe: firstCwe(metadata.cwe),
        fingerprint: sastFingerprint(ruleId, filePath, snippet, null),
        raw: result,
      }),
    );
  }
  return findings;
}

export interface ScannerBins {
  gitleaks: string;
  trivy: string;
  semgrep: string;
}

export function defaultBins(env: NodeJS.ProcessEnv = process.env): ScannerBins {
  const local = (name: string) => path.join(REPO_ROOT, '.tools', process.platform === 'win32' ? `${name}.exe` : name);
  const pick = (envKey: string, name: string) => {
    if (env[envKey]) return env[envKey]!;
    return existsSync(local(name)) ? local(name) : name;
  };
  return {
    gitleaks: pick('GITLEAKS_BIN', 'gitleaks'),
    trivy: pick('TRIVY_BIN', 'trivy'),
    semgrep: pick('SEMGREP_BIN', 'semgrep'),
  };
}

export interface RunOptions {
  bins?: Partial<ScannerBins>;
  rulesPath?: string;
  cacheDir?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

export interface ScanRunResult {
  findings: FindingInput[];
  versions: Record<string, string | null>;
  errors: Array<{ scanner: string; message: string }>;
}

function run(bin: string, args: string[], timeoutMs: number, env: NodeJS.ProcessEnv): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      args,
      { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, windowsHide: true, env },
      (error, stdout, stderr) => {
        if (error) {
          const e = error as NodeJS.ErrnoException & { killed?: boolean };
          reject(new Error(`${bin} failed: ${e.killed ? 'timeout' : e.message}${stderr ? ' :: ' + stderr.slice(0, 400) : ''}`));
          return;
        }
        resolve({ stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });
}

function firstLine(text: string): string | null {
  const line = text.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  return line ?? null;
}

export async function scannerVersions(bins: ScannerBins, timeoutMs = 30_000): Promise<Record<string, string | null>> {
  const versions: Record<string, string | null> = {};
  const probe = async (name: keyof ScannerBins, args: string[]) => {
    try {
      const { stdout, stderr } = await run(bins[name], args, timeoutMs, process.env);
      versions[name] = firstLine(stdout) ?? firstLine(stderr);
    } catch {
      versions[name] = null;
    }
  };
  await Promise.all([probe('gitleaks', ['version']), probe('trivy', ['--version']), probe('semgrep', ['--version'])]);
  return versions;
}

export async function runScanners(repoDir: string, options: RunOptions = {}): Promise<ScanRunResult> {
  const bins: ScannerBins = { ...defaultBins(options.env ?? process.env), ...(options.bins ?? {}) };
  const rulesPath = options.rulesPath ?? BUNDLED_RULES;
  const timeoutMs = options.timeoutMs ?? 10 * 60 * 1000;
  const env = { ...(options.env ?? process.env), TRIVY_NO_PROGRESS: 'true', SEMGREP_SEND_METRICS: 'off' };
  const workDir = await mkdtemp(path.join(os.tmpdir(), 'evenfall-scan-'));
  const findings: FindingInput[] = [];
  const errors: Array<{ scanner: string; message: string }> = [];

  try {
    const cacheDir = options.cacheDir ?? path.join(REPO_ROOT, '.tools', 'trivy-cache');
    const glReport = path.join(workDir, 'gitleaks.json');
    // Start all three scanners together; merge results in a fixed order after all settle.
    const tasks = (async () => {
      try {
        await run(bins.gitleaks, ['git', '--no-banner', '--redact', '--report-format', 'json', '--report-path', glReport, '--exit-code', '0', repoDir], timeoutMs, env);
        const text = await readFile(glReport, 'utf8').catch(() => '[]');
        return { scanner: 'gitleaks', findings: parseGitleaks(text.trim() ? JSON.parse(text) : []), errors: [] as Array<{ scanner: string; message: string }> };
      } catch (err) {
        return { scanner: 'gitleaks', findings: [] as FindingInput[], errors: [{ scanner: 'gitleaks', message: (err as Error).message }] };
      }
    })();
    const trivyTask = (async () => {
      try {
        const { stdout } = await run(
          bins.trivy,
          ['fs', '--scanners', 'vuln,misconfig', '--format', 'json', '--quiet', '--skip-version-check', '--cache-dir', cacheDir, repoDir],
          timeoutMs,
          env,
        );
        return { scanner: 'trivy', findings: parseTrivy(JSON.parse(stdout)), errors: [] as Array<{ scanner: string; message: string }> };
      } catch (err) {
        return { scanner: 'trivy', findings: [] as FindingInput[], errors: [{ scanner: 'trivy', message: (err as Error).message }] };
      }
    })();
    const semgrepTask = (async () => {
      try {
        const { stdout } = await run(
          bins.semgrep,
          ['scan', '--json', '--quiet', '--metrics=off', '--disable-version-check', '--config', rulesPath, repoDir],
          timeoutMs,
          env,
        );
        return { scanner: 'semgrep', findings: parseSemgrep(JSON.parse(stdout), repoDir), errors: [] as Array<{ scanner: string; message: string }> };
      } catch (err) {
        return { scanner: 'semgrep', findings: [] as FindingInput[], errors: [{ scanner: 'semgrep', message: (err as Error).message }] };
      }
    })();
    for (const settled of await Promise.all([tasks, trivyTask, semgrepTask])) {
      findings.push(...settled.findings);
      errors.push(...settled.errors);
    }
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }

  return { findings, versions: {}, errors };
}
