import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

export const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info'] as const;
export type Severity = (typeof SEVERITIES)[number];

const SEVERITY_RANK: Record<Severity, number> = { critical: 4, high: 3, medium: 2, low: 1, info: 0 };

export function severityRank(severity: Severity): number {
  return SEVERITY_RANK[severity];
}

export function normalizeSeverity(raw: unknown): Severity {
  const value = String(raw ?? '').trim().toLowerCase();
  if (value === 'critical') return 'critical';
  if (value === 'high') return 'high';
  if (value === 'medium' || value === 'moderate' || value === 'warning' || value === 'warn') return 'medium';
  if (value === 'low' || value === 'minor') return 'low';
  return 'info';
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function fingerprint(parts: Array<string | number | null | undefined>): string {
  const joined = parts.map((p) => (p === null || p === undefined ? '' : String(p))).join('\x1f');
  return sha256Hex(joined).slice(0, 32);
}

const KEY_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/;

export interface SecretKeyring {
  activeKeyId: string;
  keys: ReadonlyMap<string, Buffer>;
}

function keyMaterial(secret: string): Buffer {
  return createHash('sha256').update(secret).digest();
}

/**
 * Env configuration:
 * - EVENFALL_SECRET_KEY is the active key secret (dev fallback when unset).
 * - EVENFALL_ACTIVE_KEY_ID names it (default "default").
 * - EVENFALL_OLD_SECRET_KEYS is an optional JSON object of old id -> secret;
 *   it keeps enc:v2 rows readable and lets enc:v1 rows decrypt during rotation.
 */
export function secretKeyring(env: NodeJS.ProcessEnv = process.env): SecretKeyring {
  const activeKeyId = (env.EVENFALL_ACTIVE_KEY_ID ?? '').trim() || 'default';
  if (!KEY_ID.test(activeKeyId)) throw new Error('invalid EVENFALL_ACTIVE_KEY_ID');
  const activeSecret = env.EVENFALL_SECRET_KEY ?? 'evenfall-local-dev-key';
  const keys = new Map<string, Buffer>();
  keys.set(activeKeyId, keyMaterial(activeSecret));
  const rawOld = (env.EVENFALL_OLD_SECRET_KEYS ?? '').trim();
  if (rawOld) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawOld);
    } catch {
      throw new Error('EVENFALL_OLD_SECRET_KEYS must be a JSON object of key id to secret');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('EVENFALL_OLD_SECRET_KEYS must be a JSON object of key id to secret');
    }
    for (const [id, secret] of Object.entries(parsed as Record<string, unknown>)) {
      if (!KEY_ID.test(id)) throw new Error(`invalid old secret key id: ${id}`);
      if (typeof secret !== 'string' || !secret) throw new Error(`empty secret for old key id: ${id}`);
      const material = keyMaterial(secret);
      if (id === activeKeyId) {
        if (!material.equals(keys.get(activeKeyId)!)) throw new Error('old key id conflicts with active key id');
        continue;
      }
      if (keys.has(id)) throw new Error(`duplicate secret key id: ${id}`);
      keys.set(id, material);
    }
  }
  return { activeKeyId, keys };
}

function decryptWithKey(parts: string[], key: Buffer): string {
  const [ivHex, tagHex, dataHex] = parts;
  if (!ivHex || !tagHex || !dataHex) throw new Error('invalid encrypted secret');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8');
}

export function encryptSecret(value: string, env: NodeJS.ProcessEnv = process.env): string {
  const ring = secretKeyring(env);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', ring.keys.get(ring.activeKeyId)!, iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v2:${ring.activeKeyId}:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function encryptedSecretKeyId(value: string): string | null {
  if (value.startsWith('enc:v1:')) return 'v1';
  if (!value.startsWith('enc:v2:')) return null;
  const parts = value.split(':');
  return parts.length === 6 && parts[2] ? parts[2] : null;
}

export function decryptSecret(value: string, env: NodeJS.ProcessEnv = process.env): string {
  if (value.startsWith('enc:v2:')) {
    const parts = value.split(':');
    if (parts.length !== 6 || !parts[2]) throw new Error('invalid encrypted secret');
    const ring = secretKeyring(env);
    const key = ring.keys.get(parts[2]);
    if (!key) throw new Error(`unknown secret key id: ${parts[2]}`);
    return decryptWithKey(parts.slice(3), key);
  }
  if (value.startsWith('enc:v1:')) {
    const parts = value.split(':');
    if (parts.length !== 5) throw new Error('invalid encrypted secret');
    const ring = secretKeyring(env);
    let lastError: unknown = null;
    for (const key of ring.keys.values()) {
      try {
        return decryptWithKey(parts.slice(2), key);
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError instanceof Error ? lastError : new Error('invalid encrypted secret');
  }
  return value;
}

export function isEncryptedSecret(value: unknown): boolean {
  return typeof value === 'string' && (value.startsWith('enc:v1:') || value.startsWith('enc:v2:'));
}

export const ROLES = ['owner', 'maintainer', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

export type Capability =
  | 'read'
  | 'operate'
  | 'manage_projects'
  | 'manage_gate_policy'
  | 'manage_settings'
  | 'manage_members'
  | 'manage_tokens'
  | 'delete_project'
  | 'manage_project_access'
  | 'manage_integrations'
  | 'run_image_gate';

const ROLE_CAPABILITIES: Record<Role, ReadonlySet<Capability>> = {
  owner: new Set([
    'read', 'operate', 'manage_projects', 'manage_gate_policy',
    'manage_settings', 'manage_members', 'manage_tokens', 'delete_project',
    'manage_project_access', 'manage_integrations', 'run_image_gate',
  ]),
  maintainer: new Set(['read', 'operate', 'manage_projects', 'run_image_gate']),
  viewer: new Set(['read']),
};

export function higherRole(a: Role, b: Role): Role {
  const rank: Record<Role, number> = { viewer: 0, maintainer: 1, owner: 2 };
  return rank[a] >= rank[b] ? a : b;
}

export function isRole(value: unknown): value is Role {
  return value === 'owner' || value === 'maintainer' || value === 'viewer';
}

export function roleCan(role: Role, capability: Capability): boolean {
  return ROLE_CAPABILITIES[role].has(capability);
}

export type FindingCategory = 'secret' | 'dependency' | 'sast' | 'iac' | 'container';
export type FindingStatus = 'open' | 'fixed' | 'ignored';

export interface FindingInput {
  category: FindingCategory;
  scanner: string;
  ruleId: string;
  severity: Severity;
  title: string;
  description: string | null;
  filePath: string | null;
  line: number | null;
  packageName: string | null;
  packageVersion: string | null;
  fixedVersion: string | null;
  cve: string | null;
  cwe: string | null;
  fingerprint: string;
  raw: unknown;
}

export type FindingDraft = Omit<FindingInput, 'fingerprint' | 'description' | 'filePath' | 'line' | 'packageName' | 'packageVersion' | 'fixedVersion' | 'cve' | 'cwe' | 'raw'> &
  Partial<Pick<FindingInput, 'description' | 'filePath' | 'line' | 'packageName' | 'packageVersion' | 'fixedVersion' | 'cve' | 'cwe' | 'raw'>> & {
    fingerprint?: string;
  };

export function secretFingerprint(
  ruleId: string,
  filePath: string | null,
  secretValue: string,
  location: string | number | null = null,
): string {
  // Gitleaks runs with --redact, so the raw secret is a constant once redacted.
  // The location keeps two leaks of the same rule in one file as separate findings.
  return fingerprint(['secret', ruleId, filePath ?? '', String(location ?? ''), sha256Hex(secretValue)]);
}

export function dependencyFingerprint(ecosystem: string, pkg: string, version: string, vulnId: string): string {
  return fingerprint(['dep', ecosystem, pkg, version, vulnId]);
}

export function iacFingerprint(ruleId: string, filePath: string | null, resource: string | null): string {
  return fingerprint(['iac', ruleId, filePath ?? '', resource ?? '']);
}

export function sastFingerprint(ruleId: string, filePath: string | null, snippet: string, fnName: string | null): string {
  const normalizedSnippet = snippet.replace(/\s+/g, ' ').trim();
  return fingerprint(['sast', ruleId, filePath ?? '', normalizedSnippet, fnName ?? '']);
}

export function containerFingerprint(
  targetId: string,
  ecosystem: string,
  pkg: string,
  version: string,
  vulnId: string,
): string {
  return fingerprint(['container', targetId, ecosystem, pkg, version, vulnId]);
}

export function finalizeDraft(draft: FindingDraft): FindingInput {
  return {
    category: draft.category,
    scanner: draft.scanner,
    ruleId: draft.ruleId,
    severity: draft.severity,
    title: draft.title,
    description: draft.description ?? null,
    filePath: draft.filePath ?? null,
    line: draft.line ?? null,
    packageName: draft.packageName ?? null,
    packageVersion: draft.packageVersion ?? null,
    fixedVersion: draft.fixedVersion ?? null,
    cve: draft.cve ?? null,
    cwe: draft.cwe ?? null,
    fingerprint: draft.fingerprint ?? fingerprint([draft.category, draft.scanner, draft.ruleId, draft.filePath ?? '', draft.line ?? '']),
    raw: draft.raw ?? null,
  };
}

// ---------------------------------------------------------------------------
// Errors: message templates, frames, grouping
// ---------------------------------------------------------------------------

export function normalizeMessage(message: string): string {
  return message
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>')
    .replace(/0x[0-9a-f]+/gi, '<hex>')
    .replace(/\b[0-9a-f]{8,}\b/gi, '<hex>')
    .replace(/\b\d+(?:\.\d+)?(?::\d+)?\b/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export interface Frame {
  file: string | null;
  fn: string | null;
  line: number | null;
  inApp: boolean;
}

export interface GroupInput {
  exceptionType: string | null;
  message: string | null;
  frames: Frame[]; // newest first, as returned by parseSentryEvent
  sdkFingerprint: string[] | null;
}

export function topInAppFrame(frames: Frame[]): Frame | null {
  for (const frame of frames) if (frame.inApp) return frame;
  return frames[0] ?? null;
}

export function issueFingerprint(input: GroupInput): string {
  const frame = topInAppFrame(input.frames);
  const defaultFingerprint = fingerprint([
    'err',
    input.exceptionType ?? '',
    frame?.file ?? '',
    frame?.fn ?? '',
    normalizeMessage(input.message ?? ''),
  ]);
  if (input.sdkFingerprint && input.sdkFingerprint.length > 0) {
    // Sentry SDKs may prepend the literal '{{ default }}' placeholder to extend grouping.
    const expanded = input.sdkFingerprint.map((part) => (part === '{{ default }}' ? defaultFingerprint : part));
    if (expanded.length === 1 && expanded[0] === defaultFingerprint) return defaultFingerprint;
    return fingerprint(['sdk', ...expanded]);
  }
  return defaultFingerprint;
}

/** True for loopback, private, link-local, CGNAT and IPv6 literal hosts. */
export function isPrivateHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (host.includes(':')) return true;
  const parts = host.split('.');
  if (parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)) {
    const [a, b] = parts.map(Number);
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

export function issueTitle(input: GroupInput): string {
  const type = input.exceptionType?.trim();
  const message = (input.message ?? '').trim().split('\n')[0] ?? '';
  const clipped = message.length > 120 ? message.slice(0, 117) + '...' : message;
  if (type && clipped) return `${type}: ${clipped}`;
  if (type) return type;
  if (clipped) return clipped;
  const frame = topInAppFrame(input.frames);
  return frame?.fn ?? 'Unnamed error';
}

export function culpritOf(frames: Frame[]): string | null {
  const frame = topInAppFrame(frames);
  if (!frame) return null;
  const file = normalizeFramePath(frame.file) ?? frame.file ?? '<unknown>';
  return frame.fn ? `${frame.fn} (${file})` : file;
}

export function normalizeFramePath(path: string | null | undefined, repoRoot?: string | null): string | null {
  if (!path) return null;
  let p = path.replace(/\\/g, '/').trim();
  if (p.startsWith('file://')) p = p.slice('file://'.length);
  if (repoRoot) {
    const root = repoRoot.replace(/\\/g, '/').replace(/\/+$/, '');
    if (root && p.startsWith(root + '/')) p = p.slice(root.length + 1);
  }
  p = p.replace(/^\.\//, '').replace(/^\/+/, '');
  if (p.includes('node_modules/')) return p;
  const re = /(?:^|\/)((?:src|app|apps|lib|packages|server|api)\/.*)$/g;
  let match: RegExpExecArray | null;
  let last: string | null = null;
  while ((match = re.exec(p)) !== null) {
    last = match[1];
    re.lastIndex = match.index + 1;
  }
  if (last) p = last;
  return p;
}

export function sameFile(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const norm = (v: string) => v.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
  const left = norm(a);
  const right = norm(b);
  if (left === right) return true;
  return left.endsWith('/' + right) || right.endsWith('/' + left);
}

export function extractCommit(release: string | null | undefined): string | null {
  if (!release) return null;
  const re = /(?:^|[^0-9a-z])([0-9a-f]{7,40})(?=$|[^0-9a-z])/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(release)) !== null) {
    const sha = match[1].toLowerCase();
    const start = match.index + match[0].length - match[1].length;
    const before = start > 0 ? release[start - 1] : '';
    if (sha.length === 40 || /[a-f]/.test(sha) || before === '+') return sha;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Sentry event parsing
// ---------------------------------------------------------------------------

export interface ParsedSentryEvent {
  eventId: string | null;
  timestamp: string | null;
  release: string | null;
  environment: string | null;
  level: string | null;
  exceptionType: string | null;
  message: string | null;
  frames: Frame[];
  sdkFingerprint: string[] | null;
  userKey: string | null;
  tags: Record<string, string>;
  requestUrl: string | null;
  breadcrumbs: unknown[];
  transaction: string | null;
  raw: unknown;
}

type Json = Record<string, unknown>;

function asObject(value: unknown): Json | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function parseFrames(event: Json): Frame[] {
  const framesNewestFirst: Frame[] = [];
  const exception = asObject(event.exception);
  const values = Array.isArray(exception?.values) ? (exception!.values as unknown[]) : [];
  const collect = (rawFrames: unknown) => {
    if (!Array.isArray(rawFrames)) return;
    const ordered = rawFrames.map((f) => asObject(f)).filter((f): f is Json => f !== null);
    // Sentry lists oldest first; reverse so the newest (crash site) comes first.
    for (const f of [...ordered].reverse()) {
      framesNewestFirst.push({
        file: asString(f.filename) ?? asString(f.abs_path),
        fn: asString(f.function),
        line: typeof f.lineno === 'number' ? f.lineno : null,
        inApp: f.in_app === true,
      });
    }
  };
  // Only the last exception value carries the crash frames.
  const last = values.length > 0 ? asObject(values[values.length - 1]) : null;
  const stacktrace = asObject(last?.stacktrace);
  collect(stacktrace?.frames);
  if (framesNewestFirst.length === 0 && Array.isArray(event.threads)) {
    const threads = asObject(event.threads as unknown);
    const threadValues = Array.isArray(threads?.values) ? (threads!.values as unknown[]) : [];
    for (const t of threadValues) {
      const threadObj = asObject(t);
      if (!threadObj) continue;
      const st = asObject(threadObj.stacktrace);
      collect(st?.frames);
      if (framesNewestFirst.length > 0) break;
    }
  }
  return framesNewestFirst;
}

export function parseSentryEvent(payload: unknown): ParsedSentryEvent {
  const event = asObject(payload) ?? {};
  const exception = asObject(event.exception);
  const values = Array.isArray(exception?.values) ? (exception!.values as unknown[]) : [];
  const last = values.length > 0 ? asObject(values[values.length - 1]) : null;
  const exceptionType = asString(last?.type);
  const exceptionValue = asString(last?.value);
  const messageDirect = asString(event.message);
  const logEntry = asObject(event.logentry);
  const formatted = asString(logEntry?.formatted);
  const message = exceptionValue ?? messageDirect ?? formatted ?? null;

  let sdkFingerprint: string[] | null = null;
  if (Array.isArray(event.fingerprint)) {
    const parts = (event.fingerprint as unknown[]).filter((x): x is string => typeof x === 'string');
    if (parts.length > 0) sdkFingerprint = parts;
  }

  const tags: Record<string, string> = {};
  const rawTags = asObject(event.tags);
  if (rawTags) for (const [k, v] of Object.entries(rawTags)) if (typeof v === 'string') tags[k] = v;
  if (Array.isArray(event.tags)) {
    for (const pair of event.tags as unknown[]) {
      if (Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string') tags[pair[0]] = pair[1];
      const obj = asObject(pair);
      if (obj && typeof obj.key === 'string' && typeof obj.value === 'string') tags[obj.key] = obj.value;
    }
  }

  const request = asObject(event.request);
  const user = asObject(event.user);
  const breadcrumbsObj = asObject(event.breadcrumbs);
  const breadcrumbs = Array.isArray(breadcrumbsObj?.values)
    ? (breadcrumbsObj!.values as unknown[])
    : Array.isArray(event.breadcrumbs)
      ? (event.breadcrumbs as unknown[])
      : [];

  return {
    eventId: asString(event.event_id),
    timestamp: asString(event.timestamp),
    release: asString(event.release),
    environment: asString(event.environment),
    level: asString(event.level),
    exceptionType,
    message,
    frames: parseFrames(event),
    sdkFingerprint,
    userKey: asString(user?.id) ?? asString(user?.email) ?? asString(user?.ip_address),
    tags,
    requestUrl: asString(request?.url),
    breadcrumbs,
    transaction: asString(event.transaction),
    raw: payload,
  };
}

// ---------------------------------------------------------------------------
// Findings lifecycle
// ---------------------------------------------------------------------------

export interface IgnoreRule {
  fingerprint?: string | null;
  ruleId?: string | null;
  pathGlob?: string | null;
  expiresAt?: string | Date | null;
  reason?: string | null;
}

export function globToRegExp(glob: string): RegExp {
  let out = '^';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        out += '.*';
        i++;
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else {
      out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  out += '$';
  return new RegExp(out);
}

function isExpired(expiresAt: string | Date | null | undefined, now: Date): boolean {
  if (!expiresAt) return false;
  return new Date(expiresAt).getTime() <= now.getTime();
}

export function ignoreRuleMatches(
  rule: IgnoreRule,
  finding: { fingerprint: string; ruleId: string; filePath: string | null },
  now: Date,
): boolean {
  if (isExpired(rule.expiresAt, now)) return false;
  if (rule.fingerprint && rule.fingerprint !== finding.fingerprint) return false;
  if (rule.ruleId && rule.ruleId !== finding.ruleId) return false;
  if (rule.pathGlob && (!finding.filePath || !globToRegExp(rule.pathGlob).test(finding.filePath))) return false;
  return Boolean(rule.fingerprint || rule.ruleId || rule.pathGlob);
}

export interface FindingLifecycleInput {
  existing: { status: FindingStatus; ignoredUntil?: string | Date | null } | null;
  present: boolean;
  ruleIgnored: boolean;
  now: Date;
}

export interface FindingTransition {
  status: FindingStatus;
  created: boolean;
  regressed: boolean;
  newlyIgnored: boolean;
}

export function decideFindingTransition(input: FindingLifecycleInput): FindingTransition {
  const { existing, present, ruleIgnored, now } = input;
  const existingIgnoreActive = Boolean(existing?.ignoredUntil && !isExpired(existing.ignoredUntil, now));
  const ignoreActive = ruleIgnored || existingIgnoreActive;
  const created = existing === null;
  const previouslyFixedOrIgnored = existing !== null && (existing.status === 'fixed' || existing.status === 'ignored');

  if (present) {
    if (ignoreActive) {
      return {
        status: 'ignored',
        created,
        regressed: existing !== null && existing.status === 'fixed',
        newlyIgnored: existing?.status !== 'ignored',
      };
    }
    return {
      status: 'open',
      created,
      regressed: previouslyFixedOrIgnored,
      newlyIgnored: false,
    };
  }

  // Absent from the current scan.
  if (existing === null) return { status: 'fixed', created: false, regressed: false, newlyIgnored: false };
  if (existing.status === 'open') return { status: 'fixed', created: false, regressed: false, newlyIgnored: false };
  if (existing.status === 'ignored' && !existingIgnoreActive && !ruleIgnored) {
    return { status: 'fixed', created: false, regressed: false, newlyIgnored: false };
  }
  return { status: existing.status, created: false, regressed: false, newlyIgnored: false };
}

// ---------------------------------------------------------------------------
// CI gate policy
// ---------------------------------------------------------------------------

export type GateFailureMode = 'none' | 'new';

export interface GateThreshold {
  mode: GateFailureMode;
  /** Minimum severity that blocks the merge when mode is 'new'. */
  threshold: Severity | null;
  raw: string;
}

export interface GateFinding {
  fingerprint: string;
  transition: 'new' | 'regressed';
  severity: Severity;
  ruleId: string;
  title: string;
  category: FindingCategory | string;
  filePath: string | null;
  packageName: string | null;
  packageVersion: string | null;
  fixedVersion: string | null;
  cve: string | null;
  imageRef: string | null;
  imageDigest: string | null;
  targetName: string;
}

export interface GateFindingResult extends GateFinding {
  blocking: boolean;
}

export interface GateResult {
  passed: boolean;
  failOn: string;
  threshold: Severity | null;
  counts: { new: number; regressed: number; blocking: number };
  findings: GateFindingResult[];
}

export function parseGateThreshold(raw: unknown): GateThreshold | null {
  const value = String(raw ?? 'new:high').trim().toLowerCase();
  if (value === 'none') return { mode: 'none', threshold: null, raw: value };
  if (!value.startsWith('new:')) return null;
  const severity = value.slice(4) as Severity;
  if (!(SEVERITIES as readonly string[]).includes(severity)) return null;
  return { mode: 'new', threshold: severity, raw: value };
}

export function evaluateGate(
  findings: GateFinding[],
  rawThreshold: unknown = 'new:high',
): GateResult | null {
  const threshold = parseGateThreshold(rawThreshold);
  if (!threshold) return null;
  const normalized = findings.map((finding) => {
    const severity = normalizeSeverity(finding.severity);
    const blocking = threshold.mode === 'new' && threshold.threshold !== null
      && severityRank(severity) >= severityRank(threshold.threshold);
    return { ...finding, severity, blocking };
  });
  normalized.sort((a, b) => severityRank(b.severity) - severityRank(a.severity) || a.title.localeCompare(b.title));
  const counts = {
    new: normalized.filter((f) => f.transition === 'new').length,
    regressed: normalized.filter((f) => f.transition === 'regressed').length,
    blocking: normalized.filter((f) => f.blocking).length,
  };
  return {
    passed: counts.blocking === 0,
    failOn: threshold.raw,
    threshold: threshold.threshold,
    counts,
    findings: normalized,
  };
}
