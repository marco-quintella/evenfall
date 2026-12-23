import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { inflateRawSync, inflateSync, gunzipSync } from 'node:zlib';
import { Hono, type Context } from 'hono';
import type pg from 'pg';
import {
  enqueue,
  getSetting,
  putSetting,
  tx,
} from '../../../packages/db/src/index.ts';
import {
  decryptSecret,
  encryptSecret,
  extractCommit,
  higherRole,
  ignoreRuleMatches,
  isEncryptedSecret,
  isPrivateHostname,
  normalizeFramePath,
  parseGateThreshold,
  parseSentryEvent,
  roleCan,
  sameFile,
  type Capability,
  type Frame,
  type Role,
} from '../../../packages/core/src/index.ts';
import {
  fetchGithubInstallationToken,
  githubAppConfig,
  githubAppJwt,
  githubRepoFromUrl,
  normalizeGithubRepo,
  signGithubState,
  verifyGithubSignature,
  verifyGithubState,
  type GithubAppConfig,
} from '../../../packages/core/src/github.ts';
import * as U from './util.ts';
import { buildOpenApi } from './openapi.ts';

type Row = Record<string, any>;
const APP_VERSION = '0.6.0';

export interface AppOptions {
  pool: pg.Pool;
  publicUrl?: string;
  maxCompressedBytes?: number;
  maxInflatedBytes?: number;
  webDir?: string;
  gateTimeoutMs?: number;
}

const DEFAULT_WEB_DIR = path.resolve(import.meta.dirname, '..', '..', 'web', 'public');
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

const SEVERITY_SQL_ORDER = `case severity when 'critical' then 4 when 'high' then 3 when 'medium' then 2 when 'low' then 1 else 0 end`;

export function mapProject(r: Row) {
  return {
    id: r.id as string,
    publicId: Number(r.public_id),
    slug: r.slug as string,
    name: r.name as string,
    repoUrl: (r.repo_url ?? null) as string | null,
    hasRepoToken: Boolean(r.has_repo_token ?? r.repo_token),
    branch: (r.branch ?? 'main') as string,
    gateFailOn: (r.gate_fail_on ?? 'new:high') as string,
    accessMode: (r.access_mode ?? 'workspace') as 'workspace' | 'restricted',
    gitTargetId: (r.git_target_id ?? null) as string | null,
    scanScheduleSeconds: (r.scan_schedule_seconds ?? null) as number | null,
    createdAt: r.created_at as string,
  };
}

export function mapScan(r: Row) {
  return {
    id: r.id as string,
    projectId: r.project_id as string,
    targetId: (r.target_id ?? null) as string | null,
    trigger: r.trigger as string,
    status: r.status as string,
    commitSha: (r.commit_sha ?? null) as string | null,
    ref: (r.ref ?? null) as string | null,
    imageDigest: (r.image_digest ?? null) as string | null,
    startedAt: r.started_at ?? null,
    finishedAt: r.finished_at ?? null,
    error: (r.error ?? null) as string | null,
    scannerVersions: r.scanner_versions ?? null,
    summary: r.summary ?? null,
    gate: r.gate ?? null,
    createdAt: r.created_at as string,
  };
}

export function mapTarget(r: Row) {
  return {
    id: r.id as string,
    projectId: r.project_id as string,
    kind: r.kind as string,
    name: r.name as string,
    isDefault: Boolean(r.is_default),
    repoUrl: (r.repo_url ?? null) as string | null,
    hasRepoToken: Boolean(r.repo_token),
    branch: (r.branch ?? null) as string | null,
    imageRef: (r.image_ref ?? null) as string | null,
    selectorKind: (r.selector_kind ?? null) as string | null,
    selectorValue: (r.selector_value ?? null) as string | null,
    registryUsername: (r.registry_username ?? null) as string | null,
    hasRegistryToken: Boolean(r.registry_token),
    lastScan: r.last_scan ?? null,
    openFindings: r.open_findings === undefined ? undefined : Number(r.open_findings),
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
  };
}

export function mapFinding(r: Row) {
  return {
    id: r.id as string,
    projectId: r.project_id as string,
    targetId: (r.target_id ?? null) as string | null,
    targetName: (r.target_name ?? null) as string | null,
    targetKind: (r.target_kind ?? null) as string | null,
    fingerprint: r.fingerprint as string,
    category: r.category as string,
    scanner: r.scanner as string,
    ruleId: r.rule_id as string,
    severity: r.severity as string,
    title: r.title as string,
    description: (r.description ?? null) as string | null,
    filePath: (r.file_path ?? null) as string | null,
    line: (r.line ?? null) as number | null,
    packageName: (r.package_name ?? null) as string | null,
    packageVersion: (r.package_version ?? null) as string | null,
    fixedVersion: (r.fixed_version ?? null) as string | null,
    cve: (r.cve ?? null) as string | null,
    cwe: (r.cwe ?? null) as string | null,
    status: r.status as string,
    firstSeenAt: r.first_seen_at as string,
    lastSeenAt: r.last_seen_at as string,
    fixedAt: (r.fixed_at ?? null) as string | null,
    ignoredUntil: (r.ignored_until ?? null) as string | null,
    ignoreReason: (r.ignore_reason ?? null) as string | null,
    raw: r.raw ?? null,
  };
}

export function mapIssue(r: Row) {
  return {
    id: r.id as string,
    projectId: r.project_id as string,
    fingerprint: r.fingerprint as string,
    title: r.title as string,
    culprit: (r.culprit ?? null) as string | null,
    level: r.level as string,
    status: r.status as string,
    eventCount: Number(r.event_count),
    firstSeenAt: r.first_seen_at as string,
    lastSeenAt: r.last_seen_at as string,
    releaseFirst: (r.release_first ?? null) as string | null,
    releaseLast: (r.release_last ?? null) as string | null,
    files: (Array.isArray(r.files) ? r.files : []) as string[],
  };
}

export function issueFrames(eventPayload: unknown): Frame[] {
  return parseSentryEvent(eventPayload).frames;
}

export function createApp(options: AppOptions) {
  const { pool } = options;
  const webDir = options.webDir ?? DEFAULT_WEB_DIR;
  const maxCompressed = options.maxCompressedBytes ?? 1024 * 1024;
  const maxInflated = options.maxInflatedBytes ?? 4 * 1024 * 1024;

  const app = new Hono();

  // -------------------------------------------------------------------------
  // auth helpers
  // -------------------------------------------------------------------------
  async function sessionUser(c: Context): Promise<U.SessionUser | null> {
    const token = U.sessionTokenFromRequest(c);
    if (!token) return null;
    const res = await pool.query(
      `select u.id, u.email, u.name, u.role from sessions s join users u on u.id = s.user_id
       where s.token_hash = $1 and s.expires_at > now()`,
      [U.sha256(token)],
    );
    const row = res.rows[0];
    return row ? { id: row.id as string, email: row.email as string, name: (row.name ?? null) as string | null, role: row.role as Role } : null;
  }

  async function audit(
    action: string,
    actorUserId: string | null,
    subjectUserId: string | null = null,
    detail: Record<string, unknown> = {},
    client: { query: pg.Pool['query'] } = pool,
  ): Promise<void> {
    await client.query(
      `insert into audit_events (actor_user_id, action, subject_user_id, detail) values ($1,$2,$3,$4)`,
      [actorUserId, action, subjectUserId, JSON.stringify(detail)],
    );
  }

  async function requireCapability(c: Context, capability: Capability): Promise<U.SessionUser | Response> {
    const user = await requireUser(c);
    if (user instanceof Response) return user;
    if (!roleCan(user.role, capability)) return c.json({ error: 'forbidden' }, 403);
    return user;
  }

  async function startSession(c: Context, userId: string): Promise<void> {
    const token = await U.createSession(pool, userId);
    const forwardedHttps = c.req.header('x-forwarded-proto') === 'https';
    const publicHttps = (options.publicUrl ?? '').startsWith('https://');
    const secure = forwardedHttps || publicHttps || new URL(c.req.url).protocol === 'https:';
    U.setSessionCookie(c, token, secure);
  }

  function validRepoUrl(value: string): boolean {
    if (value.startsWith('-') || /\s/.test(value)) return false;
    if (value.startsWith('local://')) return value.length > 'local://'.length;
    try {
      const u = new URL(value);
      return u.protocol === 'https:' || u.protocol === 'http:';
    } catch {
      return false;
    }
  }

  function validBranch(value: string): boolean {
    return /^(?!-)[A-Za-z0-9._/-]{1,120}$/.test(value) && !value.includes('..');
  }

  function webhookPrivateAllowed(): boolean {
    return process.env.EVENFALL_WEBHOOK_ALLOW_PRIVATE === '1';
  }

  const authFailures = new Map<string, { count: number; resetAt: number }>();
  const AUTH_WINDOW_MS = 15 * 60 * 1000;
  const AUTH_MAX_FAILURES = 10;
  function authBucketKey(c: Context, email: string): string {
    const ip = (c.req.header('x-forwarded-for') ?? '').split(',')[0]?.trim() || c.req.header('x-real-ip') || 'local';
    return `${ip}|${email}`;
  }
  function authBlocked(key: string): boolean {
    const entry = authFailures.get(key);
    if (!entry) return false;
    if (Date.now() > entry.resetAt) {
      authFailures.delete(key);
      return false;
    }
    return entry.count >= AUTH_MAX_FAILURES;
  }
  function noteAuthFailure(key: string): void {
    const now = Date.now();
    const entry = authFailures.get(key);
    if (entry && now <= entry.resetAt) entry.count += 1;
    else authFailures.set(key, { count: 1, resetAt: now + AUTH_WINDOW_MS });
    if (authFailures.size > 5000) {
      for (const [k, v] of authFailures) if (now > v.resetAt) authFailures.delete(k);
    }
  }

  const ingestWindows = new Map<string, { count: number; resetAt: number }>();
  const INGEST_WINDOW_MS = 60 * 1000;
  const INGEST_MAX_REQUESTS = 300;
  function ingestBlocked(publicId: string): boolean {
    const now = Date.now();
    const entry = ingestWindows.get(publicId);
    if (!entry || now > entry.resetAt) {
      ingestWindows.set(publicId, { count: 1, resetAt: now + INGEST_WINDOW_MS });
      return false;
    }
    entry.count += 1;
    return entry.count > INGEST_MAX_REQUESTS;
  }

  async function tokenAuth(c: Context): Promise<{ tokenId: string; projectId: string | null } | null> {
    const header = c.req.header('authorization') ?? '';
    const m = header.match(/^Bearer\s+(.+)$/i);
    if (!m) return null;
    const res = await pool.query(
      `select id, project_id from api_tokens where token_hash = $1 and (expires_at is null or expires_at > now())`,
      [U.sha256(m[1].trim())],
    );
    const row = res.rows[0];
    if (!row) return null;
    await pool.query(`update api_tokens set last_used_at = now() where id = $1`, [row.id]);
    return { tokenId: row.id as string, projectId: (row.project_id ?? null) as string | null };
  }

  async function requireUser(c: Context): Promise<U.SessionUser | Response> {
    const user = await sessionUser(c);
    if (!user) return c.json({ error: 'unauthorized' }, 401);
    return user;
  }

  async function getProject(idOrSlug: string): Promise<Row | null> {
    const res = await pool.query(
      `select p.*, t.id as git_target_id, t.repo_url, t.branch, (t.repo_token is not null) as has_repo_token
       from projects p
       left join scan_targets t on t.project_id = p.id and t.kind = 'git' and t.is_default
       where p.id::text = $1 or p.slug = $1 limit 1`,
      [idOrSlug],
    );
    return res.rows[0] ?? null;
  }

  async function getTarget(id: string): Promise<Row | null> {
    if (!U.isUuid(id)) return null;
    const res = await pool.query(
      `select t.*,
              (select json_build_object('id', s.id, 'status', s.status, 'trigger', s.trigger, 'createdAt', s.created_at,
                                        'finishedAt', s.finished_at, 'commitSha', s.commit_sha, 'imageDigest', s.image_digest)
               from scans s where s.target_id = t.id order by s.created_at desc limit 1) as last_scan,
              (select count(*)::int from findings f where f.target_id = t.id and f.status = 'open') as open_findings
       from scan_targets t where t.id = $1`,
      [id],
    );
    return res.rows[0] ?? null;
  }

  function parseImageTargetInput(body: Row, existing?: Row): { kind: string; name: string; imageRef: string; selectorKind: string; selectorValue: string } | string {
    let imageRef = U.clampString(body.imageRef ?? existing?.image_ref, 400);
    let selectorKind = U.clampString(body.selectorKind, 20);
    let selectorValue = U.clampString(body.selectorValue, 200);
    if (!imageRef) return 'imageRef is required';
    imageRef = imageRef.trim();
    if (imageRef.startsWith('-') || /\s/.test(imageRef)) return 'invalid image reference';
    if (body.imageRef === undefined) {
      selectorKind = selectorKind ?? U.clampString(existing?.selector_kind, 20);
      selectorValue = selectorValue ?? U.clampString(existing?.selector_value, 200);
    }
    // Accept a pasted image:tag or image@sha256:... when selector fields are omitted.
    if (!selectorValue) {
      const at = imageRef.indexOf('@');
      if (at > 0) {
        selectorKind = 'digest';
        selectorValue = imageRef.slice(at + 1);
        imageRef = imageRef.slice(0, at);
      } else {
        const lastSlash = imageRef.lastIndexOf('/');
        const lastColon = imageRef.lastIndexOf(':');
        if (lastColon > lastSlash) {
          selectorKind = 'tag';
          selectorValue = imageRef.slice(lastColon + 1);
          imageRef = imageRef.slice(0, lastColon);
        }
      }
    }
    selectorKind = (selectorKind ?? 'tag').toLowerCase();
    if (selectorKind !== 'tag' && selectorKind !== 'digest') return 'selectorKind must be tag or digest';
    if (!selectorValue) selectorValue = 'latest';
    if (!/^(?![-.])[A-Za-z0-9._:/-]{1,400}$/.test(imageRef) || imageRef.includes('@')) return 'invalid image reference';
    if (selectorKind === 'tag' && !/^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/.test(selectorValue)) return 'invalid image tag';
    if (selectorKind === 'digest' && !/^sha256:[a-f0-9]{64}$/i.test(selectorValue)) return 'digest must match sha256:<64 hex>';
    const name = U.clampString(body.name ?? existing?.name, 120) ?? `${imageRef}:${selectorValue}`.slice(0, 120);
    return { kind: 'image', name, imageRef, selectorKind, selectorValue };
  }

  function baseUrl(c: Context): string {
    if (options.publicUrl) return options.publicUrl.replace(/\/+$/, '');
    const url = new URL(c.req.url);
    return `${url.protocol}//${url.host}`;
  }

  async function activeKey(projectId: string): Promise<string | null> {
    const res = await pool.query(`select public_key from project_keys where project_id = $1 and active = true order by created_at desc limit 1`, [projectId]);
    return (res.rows[0]?.public_key as string | undefined) ?? null;
  }

  async function effectiveProjectRole(user: U.SessionUser, project: Row): Promise<Role | null> {
    if (user.role === 'owner') return 'owner';
    if ((project.access_mode ?? 'workspace') === 'workspace') return user.role;
    const res = await pool.query(
      `select role from project_members where project_id = $1 and user_id = $2`,
      [project.id, user.id],
    );
    const grant = res.rows[0]?.role as Role | undefined;
    return grant ? higherRole(user.role, grant) : null;
  }

  type ProjectAccess = { user: U.SessionUser; project: Row; role: Role };

  async function requireProjectAccess(c: Context, idOrSlug: string, capability: Capability = 'read'): Promise<ProjectAccess | Response> {
    const user = await sessionUser(c);
    if (!user) return c.json({ error: 'unauthorized' }, 401);
    const project = await getProject(idOrSlug);
    if (!project) return c.json({ error: 'project not found' }, 404);
    const role = await effectiveProjectRole(user, project);
    if (!role) return c.json({ error: 'project not found' }, 404);
    if (!roleCan(role, capability)) return c.json({ error: 'forbidden' }, 403);
    return { user, project, role };
  }

  async function projectPayload(c: Context, project: Row, role: Role | null = null) {
    const key = await activeKey(project.id);
    const base = baseUrl(c);
    const origin = new URL(base);
    return {
      ...mapProject(project),
      effectiveRole: role,
      dsn: key ? `${origin.protocol}//${key}@${origin.host}/${project.public_id}` : null,
      publicKey: key,
      ingestBase: `${base}/api/${project.public_id}`,
    };
  }

  // -------------------------------------------------------------------------
  // health and auth
  // -------------------------------------------------------------------------
  app.get('/healthz', async (c) => {
    try {
      await pool.query('select 1');
      return c.json({ ok: true, db: true, version: APP_VERSION });
    } catch {
      return c.json({ ok: false, db: false }, 503);
    }
  });

  app.get('/readyz', async (c) => {
    try {
      const migrations = await pool.query(`select count(*)::int as n from schema_migrations`);
      return c.json({ ok: true, db: true, migrations: migrations.rows[0].n, version: APP_VERSION });
    } catch {
      return c.json({ ok: false, db: false }, 503);
    }
  });

  app.get('/metrics', async (c) => {
    const token = (process.env.EVENFALL_METRICS_TOKEN ?? '').trim();
    if (!token) return c.json({ error: 'metrics disabled' }, 404);
    const auth = c.req.header('authorization') ?? '';
    const provided = auth.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? '';
    if (!provided || U.sha256(provided) !== U.sha256(token)) return c.json({ error: 'unauthorized' }, 401);
    try {
      const jobs = await pool.query(
        `select queue, status, count(*)::int as n,
                coalesce(extract(epoch from now() - min(created_at)), 0)::double precision as oldest
           from jobs group by queue, status order by queue, status`,
      );
      const scans = await pool.query(
        `select status, count(*)::int as n,
                coalesce(extract(epoch from now() - min(started_at)), 0)::double precision as oldest
           from scans where status in ('queued', 'running') group by status order by status`,
      );
      const esc = (value: string) => value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
      const lines = [
        '# HELP evenfall_build_info Evenfall build version.',
        '# TYPE evenfall_build_info gauge',
        `evenfall_build_info{version="${APP_VERSION}"} 1`,
        '# HELP evenfall_queue_jobs Jobs by queue and status.',
        '# TYPE evenfall_queue_jobs gauge',
        ...jobs.rows.map((r) => `evenfall_queue_jobs{queue="${esc(String(r.queue))}",status="${esc(String(r.status))}"} ${Number(r.n)}`),
        '# HELP evenfall_queue_oldest_pending_seconds Age of the oldest pending job per queue.',
        '# TYPE evenfall_queue_oldest_pending_seconds gauge',
        ...jobs.rows.filter((r) => r.status === 'pending').map((r) => `evenfall_queue_oldest_pending_seconds{queue="${esc(String(r.queue))}"} ${Number(r.oldest)}`),
        '# HELP evenfall_scans_active Active scans by status.',
        '# TYPE evenfall_scans_active gauge',
        ...scans.rows.map((r) => `evenfall_scans_active{status="${esc(String(r.status))}"} ${Number(r.n)}`),
        '# HELP evenfall_scans_oldest_active_seconds Age of the oldest active scan by status.',
        '# TYPE evenfall_scans_oldest_active_seconds gauge',
        ...scans.rows.map((r) => `evenfall_scans_oldest_active_seconds{status="${esc(String(r.status))}"} ${Number(r.oldest)}`),
      ];
      return c.text(lines.join('\n') + '\n', 200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' });
    } catch {
      return c.text('# metrics unavailable\n', 503);
    }
  });

  app.get('/api/v1', (c) => c.json({ version: 'v1', appVersion: APP_VERSION, openapi: '/api/v1/openapi.json' }));
  app.get('/api/v1/openapi.json', (c) => c.json(buildOpenApi(APP_VERSION)));

  // `/api/v1/*` is the contract surface; `/api/*` stays as the legacy alias.
  app.use('/api/v1/*', async (c) => {
    const url = new URL(c.req.url);
    url.pathname = url.pathname.replace(/^\/api\/v1(?=\/|$)/, '/api');
    return app.fetch(new Request(url, c.req.raw));
  });

  app.get('/api/auth/status', async (c) => {
    const count = Number((await pool.query(`select count(*)::int as n from users`)).rows[0].n);
    const user = await sessionUser(c);
    return c.json({ needsSetup: count === 0, user });
  });

  app.post('/api/auth/setup', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Row;
    const email = U.clampString(body.email, 200)?.toLowerCase() ?? null;
    const password = typeof body.password === 'string' ? body.password : '';
    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return c.json({ error: 'valid email required' }, 400);
    if (password.length < 8) return c.json({ error: 'password must have at least 8 characters' }, 400);
    const bucket = authBucketKey(c, email);
    if (authBlocked(bucket)) return c.json({ error: 'too many attempts, try again later' }, 429);
    const created = await tx(pool, async (client) => {
      await client.query('lock table users in exclusive mode');
      const count = Number((await client.query(`select count(*)::int as n from users`)).rows[0].n);
      if (count > 0) return null;
      const res = await client.query(
        `insert into users (email, password_hash, role, name) values ($1, $2, 'owner', $3) returning id, email, name, role`,
        [email, U.hashPassword(password), U.clampString(body.name, 120)],
      );
      const row = res.rows[0] as U.SessionUser;
      await audit('auth.setup', row.id, row.id, { role: 'owner' }, client);
      return row;
    });
    if (!created) {
      noteAuthFailure(bucket);
      return c.json({ error: 'already set up' }, 409);
    }
    await startSession(c, created.id);
    return c.json({ user: { id: created.id, email: created.email, name: created.name, role: created.role } }, 201);
  });

  app.post('/api/auth/login', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Row;
    const email = String(body.email ?? '').toLowerCase();
    const password = String(body.password ?? '');
    const bucket = authBucketKey(c, email);
    if (authBlocked(bucket)) return c.json({ error: 'too many attempts, try again later' }, 429);
    const res = await pool.query(`select id, email, name, role, password_hash from users where email = $1`, [email]);
    const user = res.rows[0];
    const ok = user ? await U.verifyPassword(password, user.password_hash) : false;
    if (!user || !ok) {
      noteAuthFailure(bucket);
      return c.json({ error: 'invalid credentials' }, 401);
    }
    authFailures.delete(bucket);
    await startSession(c, user.id);
    await audit('auth.signed_in', user.id, user.id, {});
    return c.json({ user: { id: user.id, email: user.email, name: user.name ?? null, role: user.role } });
  });

  app.post('/api/auth/logout', async (c) => {
    const token = U.sessionTokenFromRequest(c);
    if (token) await pool.query(`delete from sessions where token_hash = $1`, [U.sha256(token)]);
    U.clearSessionCookie(c);
    return c.json({ ok: true });
  });

  app.get('/api/auth/me', async (c) => {
    const user = await requireUser(c);
    if (user instanceof Response) return user;
    return c.json({ user });
  });

  // -------------------------------------------------------------------------
  // team access, invitations and audit
  // -------------------------------------------------------------------------
  function mapMember(r: Row) {
    return {
      id: r.id as string,
      email: r.email as string,
      name: (r.name ?? null) as string | null,
      role: r.role as Role,
      createdAt: r.created_at as string,
    };
  }

  function mapInvitation(r: Row) {
    return {
      id: r.id as string,
      role: r.role as string,
      emailLabel: (r.email_label ?? null) as string | null,
      createdBy: (r.created_by ?? null) as string | null,
      createdAt: r.created_at as string,
      expiresAt: r.expires_at as string,
    };
  }

  app.get('/api/team', async (c) => {
    const user = await requireUser(c);
    if (user instanceof Response) return user;
    const members = await pool.query(`select id, email, name, role, created_at from users order by created_at asc`);
    const invitations = await pool.query(
      `select * from invitations where accepted_at is null and revoked_at is null and expires_at > now() order by created_at desc`,
    );
    const auditRes = await pool.query(
      `select a.id, a.action, a.detail, a.created_at,
              actor.email as actor_email, actor.name as actor_name,
              subject.email as subject_email, subject.name as subject_name
       from audit_events a
       left join users actor on actor.id = a.actor_user_id
       left join users subject on subject.id = a.subject_user_id
       order by a.id desc limit 50`,
    );
    return c.json({
      members: members.rows.map(mapMember),
      invitations: invitations.rows.map(mapInvitation),
      audit: auditRes.rows.map((r) => ({
        id: String(r.id),
        action: r.action as string,
        actorEmail: (r.actor_email ?? null) as string | null,
        actorName: (r.actor_name ?? null) as string | null,
        subjectEmail: (r.subject_email ?? null) as string | null,
        subjectName: (r.subject_name ?? null) as string | null,
        detail: r.detail ?? {},
        createdAt: r.created_at as string,
      })),
    });
  });

  app.post('/api/team/invitations', async (c) => {
    const actor = await requireCapability(c, 'manage_members');
    if (actor instanceof Response) return actor;
    const body = (await c.req.json().catch(() => ({}))) as Row;
    const role = String(body.role ?? 'viewer').toLowerCase();
    if (role !== 'maintainer' && role !== 'viewer') return c.json({ error: 'role must be maintainer or viewer' }, 400);
    const emailLabel = U.clampString(body.emailLabel, 200)?.toLowerCase() ?? null;
    if (emailLabel && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(emailLabel)) return c.json({ error: 'emailLabel must be a valid email' }, 400);
    const rawHours = body.expiresInHours ?? 168;
    const hours = Number(rawHours);
    if (!Number.isInteger(hours) || hours < 1 || hours > 720) return c.json({ error: 'expiresInHours must be an integer between 1 and 720' }, 400);
    const token = U.newInviteToken();
    const inserted = await tx(pool, async (client) => {
      const res = await client.query(
        `insert into invitations (token_hash, role, email_label, created_by, expires_at)
         values ($1, $2, $3, $4, now() + ($5::int * interval '1 hour')) returning *`,
        [U.sha256(token), role, emailLabel, actor.id, hours],
      );
      const invite = res.rows[0] as Row;
      await audit('invite.created', actor.id, null, { invitationId: invite.id, role, emailLabel, expiresAt: invite.expires_at }, client);
      return invite;
    });
    return c.json({ ...mapInvitation(inserted), token, inviteUrl: `${baseUrl(c)}/#/invite/${token}` }, 201);
  });

  app.delete('/api/team/invitations/:id', async (c) => {
    const actor = await requireCapability(c, 'manage_members');
    if (actor instanceof Response) return actor;
    if (!U.isUuid(c.req.param('id'))) return c.json({ error: 'invitation not found' }, 404);
    const revoked = await tx(pool, async (client) => {
      const res = await client.query(
        `update invitations set revoked_at = now()
         where id = $1 and accepted_at is null and revoked_at is null returning *`,
        [c.req.param('id')],
      );
      const invite = res.rows[0] as Row | undefined;
      if (!invite) return null;
      await audit('invite.revoked', actor.id, null, { invitationId: invite.id, role: invite.role, emailLabel: invite.email_label ?? null }, client);
      return invite;
    });
    if (!revoked) return c.json({ error: 'pending invitation not found' }, 404);
    return c.json({ ok: true });
  });

  app.patch('/api/team/members/:id/role', async (c) => {
    const actor = await requireCapability(c, 'manage_members');
    if (actor instanceof Response) return actor;
    if (!U.isUuid(c.req.param('id'))) return c.json({ error: 'member not found' }, 404);
    const body = (await c.req.json().catch(() => ({}))) as Row;
    const role = String(body.role ?? '');
    if (role !== 'owner' && role !== 'maintainer' && role !== 'viewer') return c.json({ error: 'role must be owner, maintainer or viewer' }, 400);
    const result = await tx(pool, async (client) => {
      const targetRes = await client.query(`select * from users where id = $1 for update`, [c.req.param('id')]);
      const target = targetRes.rows[0] as Row | undefined;
      if (!target) return { status: 404, error: 'member not found' };
      if (target.role === 'owner' && role !== 'owner') {
        const owners = Number((await client.query(`select count(*)::int as n from users where role = 'owner'`)).rows[0].n);
        if (owners <= 1) return { status: 409, error: 'the last owner cannot be demoted' };
      }
      if (target.role === role) return { status: 200, user: mapMember(target) };
      const updated = await client.query(`update users set role = $2 where id = $1 returning id, email, name, role, created_at`, [target.id, role]);
      await audit('member.role_changed', actor.id, target.id, { from: target.role, to: role, email: target.email }, client);
      return { status: 200, user: mapMember(updated.rows[0]) };
    });
    if (result.error) return c.json({ error: result.error }, result.status as 400);
    return c.json(result.user);
  });

  app.delete('/api/team/members/:id', async (c) => {
    const actor = await requireCapability(c, 'manage_members');
    if (actor instanceof Response) return actor;
    if (!U.isUuid(c.req.param('id'))) return c.json({ error: 'member not found' }, 404);
    const result = await tx(pool, async (client) => {
      const targetRes = await client.query(`select * from users where id = $1 for update`, [c.req.param('id')]);
      const target = targetRes.rows[0] as Row | undefined;
      if (!target) return { status: 404, error: 'member not found' };
      if (target.role === 'owner') {
        const owners = Number((await client.query(`select count(*)::int as n from users where role = 'owner'`)).rows[0].n);
        if (owners <= 1) return { status: 409, error: 'the last owner cannot be removed' };
      }
      await client.query(`delete from users where id = $1`, [target.id]);
      await audit('member.removed', actor.id, null, { email: target.email, role: target.role }, client);
      return { status: 200 };
    });
    if (result.error) return c.json({ error: result.error }, result.status as 400);
    return c.json({ ok: true });
  });

  async function findInvitation(token: string): Promise<{ invite: Row | null; invalid: boolean }> {
    const clean = U.clampString(token, 200);
    if (!clean) return { invite: null, invalid: false };
    const res = await pool.query(`select * from invitations where token_hash = $1`, [U.sha256(clean)]);
    const invite = res.rows[0] as Row | undefined;
    if (!invite) return { invite: null, invalid: false };
    const dead = Boolean(invite.accepted_at || invite.revoked_at || new Date(invite.expires_at).getTime() <= Date.now());
    return { invite, invalid: dead };
  }

  app.get('/api/invitations/:token', async (c) => {
    const { invite, invalid } = await findInvitation(c.req.param('token'));
    if (!invite) return c.json({ error: 'invitation not found' }, 404);
    if (invalid) return c.json({ error: 'invitation is no longer valid' }, 410);
    return c.json({
      role: invite.role as string,
      emailLabel: (invite.email_label ?? null) as string | null,
      expiresAt: invite.expires_at as string,
    });
  });

  app.post('/api/invitations/:token/accept', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Row;
    const email = U.clampString(body.email, 200)?.toLowerCase() ?? '';
    const password = typeof body.password === 'string' ? body.password : '';
    const name = U.clampString(body.name, 120);
    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return c.json({ error: 'valid email required' }, 400);
    if (password.length < 8) return c.json({ error: 'password must have at least 8 characters' }, 400);
    const token = U.clampString(c.req.param('token'), 200);
    if (!token) return c.json({ error: 'invitation not found' }, 404);
    const hash = U.sha256(token);
    const result = await tx(pool, async (client) => {
      const invRes = await client.query(`select * from invitations where token_hash = $1 for update`, [hash]);
      const invite = invRes.rows[0] as Row | undefined;
      if (!invite) return { status: 404, error: 'invitation not found' };
      if (invite.accepted_at || invite.revoked_at || new Date(invite.expires_at).getTime() <= Date.now()) {
        return { status: 410, error: 'invitation is no longer valid' };
      }
      if (invite.email_label && String(invite.email_label).toLowerCase() !== email) {
        return { status: 400, error: 'email does not match invitation' };
      }
      const existing = await client.query(`select 1 from users where email = $1`, [email]);
      if (existing.rowCount) return { status: 409, error: 'email already registered' };
      const insert = await client.query(
        `insert into users (email, name, password_hash, role) values ($1, $2, $3, $4) returning id, email, name, role`,
        [email, name ?? email.split('@')[0], U.hashPassword(password), invite.role],
      );
      const user = insert.rows[0] as U.SessionUser;
      await client.query(`update invitations set accepted_at = now(), accepted_by = $2 where id = $1`, [invite.id, user.id]);
      await audit('invite.accepted', user.id, user.id, { invitationId: invite.id, role: invite.role }, client);
      return { status: 201, user };
    });
    if (result.error) return c.json({ error: result.error }, result.status as 400);
    const user = result.user as U.SessionUser;
    await startSession(c, user.id);
    return c.json({ user: { id: user.id, email: user.email, name: user.name, role: user.role } }, 201);
  });

  // -------------------------------------------------------------------------
  // projects
  // -------------------------------------------------------------------------
  app.get('/api/projects', async (c) => {
    const user = await requireUser(c);
    if (user instanceof Response) return user;
    const res = await pool.query(
      `select p.*, t.id as git_target_id, t.repo_url, t.branch, (t.repo_token is not null) as has_repo_token,
        pm.role as project_grant,
        (select count(*)::int from findings f where f.project_id = p.id and f.status = 'open') as open_findings,
        (select count(*)::int from error_issues i where i.project_id = p.id and i.status = 'unresolved') as open_issues
       from projects p
       left join scan_targets t on t.project_id = p.id and t.kind = 'git' and t.is_default
       left join project_members pm on pm.project_id = p.id and pm.user_id = $1
       order by p.created_at desc`,
      [user.id],
    );
    const visible = res.rows.flatMap((r) => {
      const role = user.role === 'owner'
        ? 'owner'
        : (r.access_mode ?? 'workspace') === 'workspace'
          ? user.role
          : r.project_grant
            ? higherRole(user.role, r.project_grant as Role)
            : null;
      if (!role) return [];
      return [{ ...mapProject(r), effectiveRole: role, openFindings: r.open_findings, openIssues: r.open_issues }];
    });
    return c.json({ projects: visible });
  });

  app.post('/api/projects', async (c) => {
    const user = await requireCapability(c, 'manage_projects');
    if (user instanceof Response) return user;
    const body = (await c.req.json().catch(() => ({}))) as Row;
    const name = U.clampString(body.name, 120);
    if (!name) return c.json({ error: 'name is required' }, 400);
    let slug = U.clampString(body.slug, 40)?.toLowerCase() ?? U.slugify(name);
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(slug)) return c.json({ error: 'slug must be lowercase letters, digits and hyphens' }, 400);
    const repoUrl = U.clampString(body.repoUrl, 500);
    const rawRepoToken = U.clampString(body.repoToken, 500);
    const repoToken = rawRepoToken ? encryptSecret(rawRepoToken) : null;
    const branch = U.clampString(body.branch, 120) ?? 'main';
    if (repoUrl && !validRepoUrl(repoUrl)) return c.json({ error: 'repository URL must be an http(s):// URL or a local:// path' }, 400);
    if (!validBranch(branch)) return c.json({ error: 'invalid branch name' }, 400);
    const schedule = body.scanScheduleSeconds === undefined || body.scanScheduleSeconds === null || body.scanScheduleSeconds === ''
      ? null
      : Number(body.scanScheduleSeconds);
    if (schedule !== null && (!Number.isInteger(schedule) || schedule < 300)) {
      return c.json({ error: 'scanScheduleSeconds must be an integer >= 300 or null' }, 400);
    }
    const exists = await pool.query(`select 1 from projects where slug = $1`, [slug]);
    if (exists.rowCount) slug = `${slug.slice(0, 32)}-${Math.random().toString(36).slice(2, 6)}`;
    try {
      const created = await tx(pool, async (client) => {
        const res = await client.query(
          `insert into projects (name, slug, scan_schedule_seconds) values ($1, $2, $3) returning id`,
          [name, slug, schedule],
        );
        const project = res.rows[0] as Row;
        await client.query(
          `insert into scan_targets (project_id, kind, name, repo_url, branch, repo_token, is_default)
           values ($1, 'git', 'repository', $2, $3, $4, true)`,
          [project.id, repoUrl, branch, repoToken],
        );
        await client.query(`insert into project_keys (project_id, public_key) values ($1, $2)`, [project.id, U.newProjectKey()]);
        return project;
      });
      const loaded = await getProject(String(created.id));
      return c.json(await projectPayload(c, loaded ?? created, 'owner'), 201);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.get('/api/projects/:id', async (c) => {
    const access = await requireProjectAccess(c, c.req.param('id'));
    if (access instanceof Response) return access;
    return c.json(await projectPayload(c, access.project, access.role));
  });

  app.patch('/api/projects/:id', async (c) => {
    const access = await requireProjectAccess(c, c.req.param('id'), 'manage_projects');
    if (access instanceof Response) return access;
    const project = access.project;
    const body = (await c.req.json().catch(() => ({}))) as Row;
    const projectFields: string[] = [];
    const projectValues: unknown[] = [];
    const targetFields: string[] = [];
    const targetValues: unknown[] = [];
    const pushProject = (col: string, value: unknown) => {
      projectValues.push(value);
      projectFields.push(`${col} = $${projectValues.length}`);
    };
    const pushTarget = (col: string, value: unknown) => {
      targetValues.push(value);
      targetFields.push(`${col} = $${targetValues.length}`);
    };
    if (body.name !== undefined) pushProject('name', U.clampString(body.name, 120) ?? project.name);
    if (body.repoUrl !== undefined) {
      const repoUrl = U.clampString(body.repoUrl, 500);
      if (repoUrl && !validRepoUrl(repoUrl)) return c.json({ error: 'repository URL must be an http(s):// URL or a local:// path' }, 400);
      pushTarget('repo_url', repoUrl);
    }
    if (body.repoToken !== undefined && body.repoToken !== '') {
      const raw = U.clampString(body.repoToken, 500);
      if (raw) pushTarget('repo_token', encryptSecret(raw));
    }
    if (body.clearRepoToken === true) pushTarget('repo_token', null);
    if (body.branch !== undefined) {
      const branch = U.clampString(body.branch, 120) ?? 'main';
      if (!validBranch(branch)) return c.json({ error: 'invalid branch name' }, 400);
      pushTarget('branch', branch);
    }
    if (body.scanScheduleSeconds !== undefined) {
      const value = body.scanScheduleSeconds === null || body.scanScheduleSeconds === '' ? null : Number(body.scanScheduleSeconds);
      if (value !== null && (!Number.isInteger(value) || value < 300)) return c.json({ error: 'scanScheduleSeconds must be an integer >= 300 or null' }, 400);
      pushProject('scan_schedule_seconds', value);
    }
    if (projectFields.length === 0 && targetFields.length === 0) return c.json(await projectPayload(c, project, access.role));
    if (projectFields.length) {
      projectValues.push(project.id);
      await pool.query(`update projects set ${projectFields.join(', ')}, updated_at = now() where id = $${projectValues.length}`, projectValues);
    }
    if (targetFields.length) {
      targetValues.push(project.id);
      await pool.query(
        `update scan_targets set ${targetFields.join(', ')}, updated_at = now()
         where project_id = $${targetValues.length} and kind = 'git' and is_default`,
        targetValues,
      );
    }
    const updated = await getProject(project.id);
    return c.json(await projectPayload(c, updated ?? project, access.role));
  });

  app.delete('/api/projects/:id', async (c) => {
    const access = await requireProjectAccess(c, c.req.param('id'), 'delete_project');
    if (access instanceof Response) return access;
    await pool.query(`delete from projects where id = $1`, [access.project.id]);
    return c.json({ ok: true });
  });

  app.post('/api/projects/:id/rotate-key', async (c) => {
    const access = await requireProjectAccess(c, c.req.param('id'), 'manage_projects');
    if (access instanceof Response) return access;
    const project = access.project;
    await tx(pool, async (client) => {
      await client.query(`update project_keys set active = false where project_id = $1`, [project.id]);
      await client.query(`insert into project_keys (project_id, public_key) values ($1, $2)`, [project.id, U.newProjectKey()]);
    });
    return c.json(await projectPayload(c, project, access.role));
  });

  app.get('/api/projects/:id/overview', async (c) => {
    const access = await requireProjectAccess(c, c.req.param('id'));
    if (access instanceof Response) return access;
    const project = access.project;
    const pid = project.id;

    const findingCounts = await pool.query(
      `select severity, category, count(*)::int as n from findings
       where project_id = $1 and status = 'open' group by severity, category`,
      [pid],
    );
    const bySeverity: Record<string, number> = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
    const byCategory: Record<string, number> = { secret: 0, dependency: 0, sast: 0, iac: 0, container: 0 };
    let openFindings = 0;
    for (const row of findingCounts.rows) {
      bySeverity[row.severity] = (bySeverity[row.severity] ?? 0) + row.n;
      byCategory[row.category] = (byCategory[row.category] ?? 0) + row.n;
      openFindings += row.n;
    }

    const issueRes = await pool.query(
      `select count(*) filter (where status = 'unresolved')::int as unresolved,
              count(*) filter (where first_seen_at > now() - interval '24 hours')::int as new24,
              count(*) filter (where status = 'unresolved' and last_seen_at > now() - interval '7 days')::int as recent
       from error_issues where project_id = $1`,
      [pid],
    );
    const eventsRes = await pool.query(
      `select count(*)::int as n from error_events where project_id = $1 and received_at > now() - interval '24 hours'`,
      [pid],
    );
    const lastScan = await pool.query(`select * from scans where project_id = $1 and trigger <> 'ci' order by created_at desc limit 1`, [pid]);
    const imageTargets = await pool.query(`select count(*)::int as n from scan_targets where project_id = $1 and kind = 'image'`, [pid]);
    const latestIssueRes = await pool.query(
      `select id, title, culprit, level, event_count, last_seen_at from error_issues
       where project_id = $1 and status = 'unresolved' order by last_seen_at desc limit 1`,
      [pid],
    );
    const latestIssue = latestIssueRes.rows[0]
      ? {
          id: latestIssueRes.rows[0].id,
          title: latestIssueRes.rows[0].title,
          culprit: latestIssueRes.rows[0].culprit,
          level: latestIssueRes.rows[0].level,
          eventCount: latestIssueRes.rows[0].event_count,
          lastSeenAt: latestIssueRes.rows[0].last_seen_at,
        }
      : null;

    return c.json({
      project: { ...mapProject(project), effectiveRole: access.role },
      targets: { image: imageTargets.rows[0]?.n ?? 0 },
      findings: { open: openFindings, bySeverity, byCategory },
      errors: {
        unresolved: issueRes.rows[0].unresolved,
        new24h: issueRes.rows[0].new24,
        events24h: eventsRes.rows[0].n,
        latest: latestIssue,
      },
      lastScan: lastScan.rows[0] ? mapScan(lastScan.rows[0]) : null,
    });
  });

  // -------------------------------------------------------------------------
  // gate policy (v0.3)
  // -------------------------------------------------------------------------
  app.get('/api/projects/:id/gate-policy', async (c) => {
    const access = await requireProjectAccess(c, c.req.param('id'));
    if (access instanceof Response) return access;
    return c.json({ failOn: access.project.gate_fail_on ?? 'new:high' });
  });

  app.patch('/api/projects/:id/gate-policy', async (c) => {
    const access = await requireProjectAccess(c, c.req.param('id'), 'manage_gate_policy');
    if (access instanceof Response) return access;
    const actor = access.user;
    const project = access.project;
    const body = (await c.req.json().catch(() => ({}))) as Row;
    const threshold = parseGateThreshold(body.failOn);
    if (!threshold) return c.json({ error: 'failOn must be none or new:<critical|high|medium|low>' }, 400);
    const from = project.gate_fail_on ?? 'new:high';
    if (threshold.raw !== from) {
      await pool.query(`update projects set gate_fail_on = $2, updated_at = now() where id = $1`, [project.id, threshold.raw]);
      await audit('gate.policy_changed', actor.id, null, { projectId: project.id, from, to: threshold.raw });
    }
    return c.json({ failOn: threshold.raw });
  });

  // -------------------------------------------------------------------------
  // project-scoped access (v0.4)
  // -------------------------------------------------------------------------
  async function projectAccessPayload(project: Row) {
    const owners = await pool.query(`select id, email, name from users where role = 'owner' order by created_at asc`);
    const grants = await pool.query(
      `select pm.project_id, pm.user_id, pm.role, pm.granted_by, pm.created_at,
              u.email, u.name, u.role as workspace_role, gb.email as granted_by_email
       from project_members pm
       join users u on u.id = pm.user_id
       left join users gb on gb.id = pm.granted_by
       where pm.project_id = $1 order by pm.created_at asc`,
      [project.id],
    );
    return {
      mode: (project.access_mode ?? 'workspace') as 'workspace' | 'restricted',
      owners: owners.rows.map((o) => ({ id: o.id as string, email: o.email as string, name: (o.name ?? null) as string | null })),
      grants: grants.rows.map((g) => ({
        userId: g.user_id as string,
        email: g.email as string,
        name: (g.name ?? null) as string | null,
        workspaceRole: g.workspace_role as string,
        role: g.role as 'viewer' | 'maintainer',
        grantedByEmail: (g.granted_by_email ?? null) as string | null,
        createdAt: g.created_at as string,
      })),
    };
  }

  app.get('/api/projects/:id/members', async (c) => {
    const access = await requireProjectAccess(c, c.req.param('id'));
    if (access instanceof Response) return access;
    return c.json(await projectAccessPayload(access.project));
  });

  app.patch('/api/projects/:id/access', async (c) => {
    const access = await requireProjectAccess(c, c.req.param('id'), 'manage_project_access');
    if (access instanceof Response) return access;
    const body = (await c.req.json().catch(() => ({}))) as Row;
    const mode = String(body.mode ?? '');
    if (mode !== 'workspace' && mode !== 'restricted') return c.json({ error: 'mode must be workspace or restricted' }, 400);
    const from = (access.project.access_mode ?? 'workspace') as string;
    if (mode !== from) {
      await pool.query(`update projects set access_mode = $2, updated_at = now() where id = $1`, [access.project.id, mode]);
      await audit('project.access_mode_changed', access.user.id, null, {
        projectId: access.project.id,
        projectName: access.project.name,
        from,
        to: mode,
      });
    }
    const updated = await getProject(access.project.id);
    return c.json(await projectAccessPayload(updated ?? { ...access.project, access_mode: mode }));
  });

  app.post('/api/projects/:id/members', async (c) => {
    const access = await requireProjectAccess(c, c.req.param('id'), 'manage_project_access');
    if (access instanceof Response) return access;
    const body = (await c.req.json().catch(() => ({}))) as Row;
    const email = U.clampString(body.email, 320)?.toLowerCase();
    const role = String(body.role ?? '');
    if (!email) return c.json({ error: 'email is required' }, 400);
    if (role !== 'viewer' && role !== 'maintainer') return c.json({ error: 'role must be viewer or maintainer' }, 400);
    const targetRes = await pool.query(`select id, email, name, role from users where lower(email) = $1`, [email]);
    const target = targetRes.rows[0] as Row | undefined;
    if (!target) return c.json({ error: 'workspace member not found' }, 404);
    if (target.role === 'owner') return c.json({ error: 'workspace owners always have access' }, 409);
    const existing = await pool.query(`select role from project_members where project_id = $1 and user_id = $2`, [access.project.id, target.id]);
    await pool.query(
      `insert into project_members (project_id, user_id, role, granted_by)
       values ($1, $2, $3, $4)
       on conflict (project_id, user_id) do update set role = excluded.role, granted_by = excluded.granted_by`,
      [access.project.id, target.id, role, access.user.id],
    );
    const had = existing.rows[0]?.role as string | undefined;
    await audit(had ? 'project.member_changed' : 'project.member_granted', access.user.id, String(target.id), {
      projectId: access.project.id,
      projectName: access.project.name,
      role,
      ...(had ? { from: had } : {}),
    });
    return c.json(await projectAccessPayload(access.project), had ? 200 : 201);
  });

  app.patch('/api/projects/:id/members/:userId', async (c) => {
    const access = await requireProjectAccess(c, c.req.param('id'), 'manage_project_access');
    if (access instanceof Response) return access;
    const userId = c.req.param('userId') ?? '';
    if (!U.isUuid(userId)) return c.json({ error: 'workspace member not found' }, 404);
    const targetRes = await pool.query(`select id, email, role from users where id = $1`, [userId]);
    const target = targetRes.rows[0] as Row | undefined;
    if (!target) return c.json({ error: 'workspace member not found' }, 404);
    if (target.role === 'owner') return c.json({ error: 'workspace owners always have access' }, 409);
    const body = (await c.req.json().catch(() => ({}))) as Row;
    const role = String(body.role ?? '');
    if (role !== 'viewer' && role !== 'maintainer') return c.json({ error: 'role must be viewer or maintainer' }, 400);
    const existing = await pool.query(`select role from project_members where project_id = $1 and user_id = $2`, [access.project.id, userId]);
    if (!existing.rows[0]) return c.json({ error: 'project member not found' }, 404);
    const from = existing.rows[0].role as string;
    if (from !== role) {
      await pool.query(
        `update project_members set role = $3, granted_by = $4 where project_id = $1 and user_id = $2`,
        [access.project.id, userId, role, access.user.id],
      );
      await audit('project.member_changed', access.user.id, userId, {
        projectId: access.project.id,
        projectName: access.project.name,
        from,
        to: role,
      });
    }
    return c.json(await projectAccessPayload(access.project));
  });

  app.delete('/api/projects/:id/members/:userId', async (c) => {
    const access = await requireProjectAccess(c, c.req.param('id'), 'manage_project_access');
    if (access instanceof Response) return access;
    const userId = c.req.param('userId') ?? '';
    if (!U.isUuid(userId)) return c.body(null, 204);
    const targetRes = await pool.query(`select role from users where id = $1`, [userId]);
    if (targetRes.rows[0]?.role === 'owner') return c.json({ error: 'workspace owners always have access' }, 409);
    const deleted = await pool.query(
      `delete from project_members where project_id = $1 and user_id = $2 returning role`,
      [access.project.id, userId],
    );
    if (deleted.rowCount) {
      await audit('project.member_revoked', access.user.id, userId, {
        projectId: access.project.id,
        projectName: access.project.name,
        role: deleted.rows[0].role,
      });
    }
    return c.body(null, 204);
  });

  // -------------------------------------------------------------------------
  // GitHub App (v0.4)
  // -------------------------------------------------------------------------
  const githubTokenCache = new Map<string, { token: string; expiresAt: number }>();

  async function githubToken(config: GithubAppConfig, installationId: string): Promise<string> {
    const cached = githubTokenCache.get(installationId);
    if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;
    const fresh = await fetchGithubInstallationToken(config, installationId);
    githubTokenCache.set(installationId, fresh);
    return fresh.token;
  }

  async function githubJson(pathname: string, token: string): Promise<{ ok: boolean; status: number; data: any }> {
    const config = githubAppConfig();
    if (!config) return { ok: false, status: 503, data: { message: 'github app not configured' } };
    const res = await fetch(`${config.apiBase}${pathname}`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
    });
    const data = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, data };
  }

  app.get('/api/github', async (c) => {
    const user = await requireUser(c);
    if (user instanceof Response) return user;
    const config = githubAppConfig();
    if (!config) return c.json({ error: 'github app not configured' }, 503);
    const installations = await pool.query(
      `select i.*, u.email as claimed_by_email from github_installations i left join users u on u.id = i.claimed_by
       where i.claimed_by is not null order by i.claimed_at desc nulls last`,
    );
    const repoRows = await pool.query(
      `select r.*, p.name as project_name, p.access_mode, i.installation_id as gh_installation_id
       from github_repositories r join projects p on p.id = r.project_id
       join github_installations i on i.id = r.installation_id
       order by r.created_at desc`,
    );
    const mappings = [];
    for (const row of repoRows.rows) {
      if (!(await effectiveProjectRole(user, { id: row.project_id, access_mode: row.access_mode }))) continue;
      mappings.push({
        projectId: row.project_id as string,
        projectName: row.project_name as string,
        repoFullName: row.repo_full_name as string,
        defaultBranch: (row.default_branch ?? null) as string | null,
        installationId: String(row.gh_installation_id),
        createdAt: row.created_at as string,
      });
    }
    const accessibleProjectIds = new Set(mappings.map((m) => m.projectId));
    const checksRows = await pool.query(`select * from github_check_runs order by updated_at desc limit 100`);
    const checks = [];
    for (const row of checksRows.rows) {
      if (!accessibleProjectIds.has(row.project_id as string)) continue;
      checks.push({
        id: row.id as string,
        projectId: row.project_id as string,
        projectName: mappings.find((m) => m.projectId === row.project_id)?.projectName ?? row.project_id,
        repoFullName: row.repo_full_name as string,
        prNumber: Number(row.pr_number),
        headSha: row.head_sha as string,
        status: row.status as string,
        conclusion: (row.conclusion ?? null) as string | null,
        annotationsCount: Number(row.annotations_count ?? 0),
        scanId: (row.scan_id ?? null) as string | null,
        updatedAt: row.updated_at as string,
      });
      if (checks.length >= 20) break;
    }
    const owner = user.role === 'owner';
    const installUrl = owner && config.slug
      ? `https://github.com/apps/${encodeURIComponent(config.slug)}/installations/new?state=${encodeURIComponent(signGithubState(config.webhookSecret, user.id))}`
      : null;
    return c.json({
      configured: true,
      appSlug: config.slug || null,
      installUrl,
      installations: installations.rows.map((i) => ({
        installationId: String(i.installation_id),
        accountLogin: i.account_login as string,
        accountType: (i.account_type ?? null) as string | null,
        claimedByEmail: (i.claimed_by_email ?? null) as string | null,
        claimedAt: (i.claimed_at ?? null) as string | null,
      })),
      mappings,
      checks,
    });
  });

  app.post('/api/github/installations/claim', async (c) => {
    const user = await requireCapability(c, 'manage_integrations');
    if (user instanceof Response) return user;
    const config = githubAppConfig();
    if (!config) return c.json({ error: 'github app not configured' }, 503);
    const body = (await c.req.json().catch(() => ({}))) as Row;
    const installationId = String(body.installationId ?? '').trim();
    const state = String(body.state ?? '');
    if (!/^\d+$/.test(installationId)) return c.json({ error: 'installationId must be numeric' }, 400);
    if (!verifyGithubState(config.webhookSecret, user.id, state)) return c.json({ error: 'invalid or expired state' }, 400);
    const jwt = githubAppJwt(config);
    const res = await fetch(`${config.apiBase}/app/installations/${installationId}`, {
      headers: { authorization: `Bearer ${jwt}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
    });
    const installation = (await res.json().catch(() => null)) as Record<string, any> | null;
    if (!res.ok || !installation?.account?.login) {
      return c.json({ error: `GitHub installation check failed: HTTP ${res.status}` }, 400);
    }
    const accountLogin = String(installation.account.login);
    await pool.query(
      `insert into github_installations (installation_id, account_login, account_type, claimed_by, claimed_at)
       values ($1, $2, $3, $4, now())
       on conflict (installation_id) do update set account_login = excluded.account_login,
         account_type = excluded.account_type, claimed_by = excluded.claimed_by, claimed_at = now()`,
      [installationId, accountLogin, installation.account.type ?? null, user.id],
    );
    await audit('github.installation_claimed', user.id, null, { installationId, accountLogin });
    return c.json({ installation: { installationId, accountLogin, accountType: installation.account.type ?? null } }, 201);
  });

  app.post('/api/projects/:id/github', async (c) => {
    const access = await requireProjectAccess(c, c.req.param('id'), 'manage_integrations');
    if (access instanceof Response) return access;
    const config = githubAppConfig();
    if (!config) return c.json({ error: 'github app not configured' }, 503);
    const body = (await c.req.json().catch(() => ({}))) as Row;
    const repoFullName = normalizeGithubRepo(String(body.repoFullName ?? ''));
    if (!repoFullName) return c.json({ error: 'repoFullName must be owner/repo' }, 400);
    const target = (await pool.query(
      `select repo_url from scan_targets where project_id = $1 and kind = 'git' and is_default limit 1`,
      [access.project.id],
    )).rows[0] as Row | undefined;
    const expected = githubRepoFromUrl(target?.repo_url ?? null);
    if (!expected || expected !== repoFullName) {
      return c.json({ error: 'GitHub repository must match the project default git target' }, 400);
    }
    const jwt = githubAppJwt(config);
    const instRes = await fetch(`${config.apiBase}/repos/${repoFullName}/installation`, {
      headers: { authorization: `Bearer ${jwt}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
    });
    const instData = (await instRes.json().catch(() => null)) as Record<string, any> | null;
    if (!instRes.ok || !instData?.id) return c.json({ error: 'GitHub App is not installed for that repository' }, 400);
    const installationId = String(instData.id);
    const dbInst = (await pool.query(
      `select * from github_installations where installation_id = $1 and claimed_by is not null`,
      [installationId],
    )).rows[0] as Row | undefined;
    if (!dbInst) return c.json({ error: 'GitHub App installation is not claimed in this workspace' }, 400);
    let token: string;
    try {
      token = await githubToken(config, installationId);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 502);
    }
    const repoRes = await githubJson(`/repos/${repoFullName}`, token);
    if (!repoRes.ok || String(repoRes.data?.full_name ?? '').toLowerCase() !== repoFullName) {
      return c.json({ error: `GitHub repository lookup failed: HTTP ${repoRes.status}` }, 400);
    }
    const defaultBranch = typeof repoRes.data.default_branch === 'string' ? repoRes.data.default_branch : null;
    await pool.query(
      `insert into github_repositories (installation_id, project_id, repo_full_name, default_branch, mapped_by)
       values ($1, $2, $3, $4, $5)
       on conflict (project_id) do update set installation_id = excluded.installation_id,
         repo_full_name = excluded.repo_full_name, default_branch = excluded.default_branch, mapped_by = excluded.mapped_by`,
      [dbInst.id, access.project.id, repoFullName, defaultBranch, access.user.id],
    );
    await audit('github.repo_mapped', access.user.id, null, { projectId: access.project.id, projectName: access.project.name, repoFullName });
    return c.json({ mapping: { projectId: access.project.id, repoFullName, defaultBranch, installationId } }, 201);
  });

  app.delete('/api/projects/:id/github', async (c) => {
    const access = await requireProjectAccess(c, c.req.param('id'), 'manage_integrations');
    if (access instanceof Response) return access;
    if (!githubAppConfig()) return c.json({ error: 'github app not configured' }, 503);
    const removed = await pool.query(`delete from github_repositories where project_id = $1 returning repo_full_name`, [access.project.id]);
    if (removed.rowCount) {
      await audit('github.repo_unmapped', access.user.id, null, {
        projectId: access.project.id,
        projectName: access.project.name,
        repoFullName: removed.rows[0].repo_full_name,
      });
    }
    return c.json({ ok: true });
  });

  app.post('/api/webhooks/github', async (c) => {
    const config = githubAppConfig();
    if (!config) return c.json({ error: 'github app not configured' }, 503);
    const raw = await c.req.text();
    const signature = c.req.header('x-hub-signature-256');
    if (!verifyGithubSignature(config.webhookSecret, raw, signature)) return c.json({ error: 'invalid signature' }, 401);
    const event = c.req.header('x-github-event') ?? '';
    const delivery = (c.req.header('x-github-delivery') ?? '').trim();
    if (!delivery) return c.json({ error: 'x-github-delivery is required' }, 400);
    if (event !== 'pull_request') {
      await pool.query(`insert into github_webhook_deliveries (delivery_id, event) values ($1, $2) on conflict do nothing`, [delivery, event]);
      return c.json({ ok: true, ignored: 'event' }, 202);
    }
    let payload: Record<string, any>;
    try {
      payload = JSON.parse(raw);
    } catch {
      return c.json({ error: 'invalid JSON payload' }, 400);
    }
    const action = String(payload.action ?? '');
    const pr = payload.pull_request ?? {};
    const repoFullName = normalizeGithubRepo(String(payload.repository?.full_name ?? ''));
    const headRepo = normalizeGithubRepo(String(pr.head?.repo?.full_name ?? ''));
    const headSha = String(pr.head?.sha ?? '').toLowerCase();
    const prNumber = Number(payload.number ?? pr.number);
    const installationId = String(payload.installation?.id ?? '');
    const allowedActions = ['opened', 'synchronize', 'reopened', 'ready_for_review'];
    if (!allowedActions.includes(action) || pr.draft === true || !repoFullName || headRepo !== repoFullName || !/^[a-f0-9]{7,40}$/.test(headSha) || !Number.isInteger(prNumber) || !/^\d+$/.test(installationId)) {
      await pool.query(`insert into github_webhook_deliveries (delivery_id, event) values ($1, $2) on conflict do nothing`, [delivery, event]);
      return c.json({ ok: true, ignored: 'pull_request filter' }, 202);
    }
    const result = await tx(pool, async (client) => {
      const inserted = await client.query(
        `insert into github_webhook_deliveries (delivery_id, event) values ($1, $2) on conflict (delivery_id) do nothing returning delivery_id`,
        [delivery, event],
      );
      if (!inserted.rowCount) return { duplicate: true as const };
      const mapping = (await client.query(
        `select r.project_id from github_repositories r
         join github_installations i on i.id = r.installation_id
         where lower(r.repo_full_name) = $1 and i.installation_id = $2 and i.claimed_by is not null limit 1`,
        [repoFullName, installationId],
      )).rows[0] as Row | undefined;
      if (!mapping) return { mapped: false as const };
      const check = (await client.query(
        `insert into github_check_runs (project_id, repo_full_name, pr_number, head_sha, status)
         values ($1, $2, $3, $4, 'queued')
         on conflict (repo_full_name, head_sha) do update set pr_number = excluded.pr_number, status = 'queued', updated_at = now()
         returning id`,
        [mapping.project_id, repoFullName, prNumber, headSha],
      )).rows[0] as Row;
      await enqueue(client, 'github.check', { checkId: check.id });
      return { queued: true as const, checkId: check.id as string };
    });
    if ('duplicate' in result) return c.json({ ok: true, duplicate: true }, 202);
    if ('mapped' in result) return c.json({ ok: true, ignored: 'repository not mapped' }, 202);
    return c.json({ ok: true, queued: true, checkId: result.checkId }, 202);
  });

  // -------------------------------------------------------------------------
  // scan targets (v0.2 container images; git target is managed with the project)
  // -------------------------------------------------------------------------
  app.get('/api/projects/:id/targets', async (c) => {
    const access = await requireProjectAccess(c, c.req.param('id'));
    if (access instanceof Response) return access;
    const project = access.project;
    const res = await pool.query(
      `select t.*,
              (select json_build_object('id', s.id, 'status', s.status, 'trigger', s.trigger, 'createdAt', s.created_at,
                                        'finishedAt', s.finished_at, 'commitSha', s.commit_sha, 'imageDigest', s.image_digest)
               from scans s where s.target_id = t.id order by s.created_at desc limit 1) as last_scan,
              (select count(*)::int from findings f where f.target_id = t.id and f.status = 'open') as open_findings
       from scan_targets t where t.project_id = $1
       order by t.is_default desc, t.created_at asc`,
      [project.id],
    );
    return c.json({ targets: res.rows.map(mapTarget) });
  });

  app.post('/api/projects/:id/targets', async (c) => {
    const access = await requireProjectAccess(c, c.req.param('id'), 'operate');
    if (access instanceof Response) return access;
    const project = access.project;
    const body = (await c.req.json().catch(() => ({}))) as Row;
    const parsed = parseImageTargetInput(body);
    if (typeof parsed === 'string') return c.json({ error: parsed }, 400);
    const username = U.clampString(body.registryUsername, 200);
    const token = typeof body.registryToken === 'string' && body.registryToken.trim()
      ? encryptSecret(body.registryToken.trim())
      : null;
    try {
      const inserted = await pool.query(
        `insert into scan_targets (project_id, kind, name, image_ref, selector_kind, selector_value, registry_username, registry_token)
         values ($1, 'image', $2, $3, $4, $5, $6, $7) returning id`,
        [project.id, parsed.name, parsed.imageRef, parsed.selectorKind, parsed.selectorValue, username, token],
      );
      const target = await getTarget(String(inserted.rows[0].id));
      return c.json(mapTarget(target ?? inserted.rows[0]), 201);
    } catch (err) {
      if ((err as { code?: string }).code === '23505') return c.json({ error: 'a target with that name already exists' }, 409);
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.patch('/api/targets/:id', async (c) => {
    if (!U.isUuid(c.req.param('id'))) return c.json({ error: 'target not found' }, 404);
    const target = await getTarget(c.req.param('id'));
    if (!target) return c.json({ error: 'target not found' }, 404);
    const access = await requireProjectAccess(c, String(target.project_id), 'operate');
    if (access instanceof Response) return access;
    if (target.kind !== 'image') return c.json({ error: 'only image targets can be edited here' }, 400);
    const body = (await c.req.json().catch(() => ({}))) as Row;
    const parsed = parseImageTargetInput(body, target);
    if (typeof parsed === 'string') return c.json({ error: parsed }, 400);
    const sets: string[] = [];
    const values: unknown[] = [];
    const push = (col: string, value: unknown) => {
      values.push(value);
      sets.push(`${col} = $${values.length}`);
    };
    push('name', parsed.name);
    push('image_ref', parsed.imageRef);
    push('selector_kind', parsed.selectorKind);
    push('selector_value', parsed.selectorValue);
    if (body.registryUsername !== undefined) push('registry_username', U.clampString(body.registryUsername, 200));
    if (body.registryToken !== undefined) {
      const value = typeof body.registryToken === 'string' && body.registryToken.trim() ? encryptSecret(body.registryToken.trim()) : null;
      push('registry_token', value);
    }
    values.push(target.id);
    try {
      await pool.query(`update scan_targets set ${sets.join(', ')}, updated_at = now() where id = $${values.length}`, values);
    } catch (err) {
      if ((err as { code?: string }).code === '23505') return c.json({ error: 'a target with that name already exists' }, 409);
      throw err;
    }
    const updated = await getTarget(String(target.id));
    return c.json(mapTarget(updated ?? target));
  });

  app.delete('/api/targets/:id', async (c) => {
    if (!U.isUuid(c.req.param('id'))) return c.json({ error: 'target not found' }, 404);
    const target = await getTarget(c.req.param('id'));
    if (!target) return c.json({ error: 'target not found' }, 404);
    const access = await requireProjectAccess(c, String(target.project_id), 'operate');
    if (access instanceof Response) return access;
    if (target.kind === 'git' && target.is_default) return c.json({ error: 'the default repository target cannot be deleted' }, 400);
    await pool.query(`delete from scan_targets where id = $1`, [target.id]);
    return c.json({ ok: true });
  });

  // -------------------------------------------------------------------------
  // scans
  // -------------------------------------------------------------------------
  async function waitForScan(scanId: string, timeoutMs: number): Promise<Row | null> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const res = await pool.query(`select * from scans where id = $1`, [scanId]);
      const row = res.rows[0];
      if (!row) return null;
      if (row.status === 'done' || row.status === 'failed') return row as Row;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return null;
  }

  app.post('/api/projects/:id/gate', async (c) => {
    const header = c.req.header('authorization') ?? '';
    let token: { tokenId: string; projectId: string | null } | null = null;
    let project: Row;
    if (/^Bearer\s+/i.test(header)) {
      token = await tokenAuth(c);
      if (!token) return c.json({ error: 'unauthorized' }, 401);
      const loaded = await getProject(c.req.param('id'));
      if (!loaded) return c.json({ error: 'project not found' }, 404);
      project = loaded;
      if (token.projectId !== null && token.projectId !== project.id) return c.json({ error: 'forbidden' }, 403);
    } else {
      const access = await requireProjectAccess(c, c.req.param('id'), 'run_image_gate');
      if (access instanceof Response) return access;
      project = access.project;
    }

    const body = (await c.req.json().catch(() => ({}))) as Row;
    const requestedThreshold = body.failOn === undefined || body.failOn === null || body.failOn === ''
      ? String(project.gate_fail_on ?? 'new:high')
      : body.failOn;
    const threshold = parseGateThreshold(requestedThreshold);
    if (!threshold) return c.json({ error: 'failOn must be none or new:<critical|high|medium|low>' }, 400);
    const timeoutMs = options.gateTimeoutMs ?? 240_000;

    const imageMode = body.targetId !== undefined || body.digest !== undefined;
    if (imageMode) {
      const targetId = String(body.targetId ?? '');
      const digest = String(body.digest ?? '');
      if (!targetId || !digest) return c.json({ error: 'targetId and digest are required together' }, 400);
      if (!/^sha256:[0-9a-f]{64}$/.test(digest)) return c.json({ error: 'digest must be sha256:<64 lowercase hex>' }, 400);
      if (!U.isUuid(targetId)) return c.json({ error: 'image target not found' }, 404);
      const targetRes = await pool.query(
        `select * from scan_targets where id = $1 and project_id = $2 and kind = 'image'`,
        [targetId, project.id],
      );
      const imageTarget = targetRes.rows[0] as Row | undefined;
      if (!imageTarget) return c.json({ error: 'image target not found' }, 404);
      const baseline = await pool.query(
        `select 1 from scans where target_id = $1 and trigger <> 'ci' and status = 'done' limit 1`,
        [imageTarget.id],
      );
      if (!baseline.rowCount) return c.json({ error: 'image target has no baseline scan' }, 409);
      const ciScanId = await tx(pool, async (client) => {
        const res = await client.query(
          `insert into scans (project_id, target_id, trigger, status, image_digest, fail_on)
           values ($1, $2, 'ci', 'queued', $3, $4) returning id`,
          [project.id, imageTarget.id, digest, threshold.raw],
        );
        await enqueue(client, 'scan.run', { scanId: res.rows[0].id });
        return res.rows[0].id as string;
      });
      const finished = await waitForScan(ciScanId, timeoutMs);
      if (!finished) return c.json({ error: 'gate scan timed out' }, 504);
      if (finished.status !== 'done') return c.json({ error: 'gate scan failed', detail: finished.error ?? null }, 502);
      if (!finished.gate) return c.json({ error: 'gate result missing' }, 502);
      return c.json({
        project: mapProject(project),
        scan: mapScan(finished),
        gate: finished.gate,
        exceptions: await projectExceptions(project.id),
        target: mapTarget(imageTarget),
      });
    }

    const commit = String(body.commit ?? '').trim().toLowerCase();
    if (!/^[a-f0-9]{7,40}$/.test(commit)) return c.json({ error: 'commit must be a 7 to 40 character git SHA' }, 400);

    const targetRes = await pool.query(
      `select * from scan_targets where project_id = $1 and kind = 'git' and is_default limit 1`,
      [project.id],
    );
    const gitTarget = targetRes.rows[0] as Row | undefined;
    if (!gitTarget || !gitTarget.repo_url) return c.json({ error: 'project has no repository target configured' }, 400);

    const baseline = await pool.query(
      `select 1 from scans where target_id = $1 and trigger <> 'ci' and status = 'done' limit 1`,
      [gitTarget.id],
    );
    if (!baseline.rowCount) {
      const boot = await tx(pool, async (client) => {
        const res = await client.query(
          `insert into scans (project_id, target_id, trigger, status) values ($1, $2, 'bootstrap', 'queued') returning id`,
          [project.id, gitTarget.id],
        );
        await enqueue(client, 'scan.run', { scanId: res.rows[0].id });
        return res.rows[0].id as string;
      });
      const finishedBoot = await waitForScan(boot, timeoutMs);
      if (!finishedBoot) return c.json({ error: 'baseline scan timed out' }, 504);
      if (finishedBoot.status !== 'done') {
        return c.json({ error: 'baseline scan failed', detail: finishedBoot.error ?? null }, 502);
      }
    }

    const ciScanId = await tx(pool, async (client) => {
      const res = await client.query(
        `insert into scans (project_id, target_id, trigger, status, commit_sha, fail_on)
         values ($1, $2, 'ci', 'queued', $3, $4) returning id`,
        [project.id, gitTarget.id, commit, threshold.raw],
      );
      await enqueue(client, 'scan.run', { scanId: res.rows[0].id });
      return res.rows[0].id as string;
    });
    const finished = await waitForScan(ciScanId, timeoutMs);
    if (!finished) return c.json({ error: 'gate scan timed out' }, 504);
    if (finished.status !== 'done') return c.json({ error: 'gate scan failed', detail: finished.error ?? null }, 502);
    if (!finished.gate) return c.json({ error: 'gate result missing' }, 502);
    return c.json({ project: mapProject(project), scan: mapScan(finished), gate: finished.gate, exceptions: await projectExceptions(project.id) });
  });

  app.post('/api/projects/:id/scans', async (c) => {
    const header = c.req.header('authorization') ?? '';
    let token: { tokenId: string; projectId: string | null } | null = null;
    let project: Row;
    if (/^Bearer\s+/i.test(header)) {
      token = await tokenAuth(c);
      if (!token) return c.json({ error: 'unauthorized' }, 401);
      const loaded = await getProject(c.req.param('id'));
      if (!loaded) return c.json({ error: 'project not found' }, 404);
      project = loaded;
      if (token.projectId !== null && token.projectId !== project.id) {
        return c.json({ error: 'forbidden' }, 403);
      }
    } else {
      const access = await requireProjectAccess(c, c.req.param('id'), 'operate');
      if (access instanceof Response) return access;
      project = access.project;
    }
    const body = (await c.req.json().catch(() => ({}))) as Row;
    let target: Row | undefined;
    if (body.targetId !== undefined && body.targetId !== null && body.targetId !== '') {
      if (!U.isUuid(String(body.targetId))) return c.json({ error: 'scan target not found' }, 404);
      const targetRes = await pool.query(`select * from scan_targets where id = $1 and project_id = $2`, [String(body.targetId), project.id]);
      target = targetRes.rows[0] as Row | undefined;
    } else {
      const targetRes = await pool.query(
        `select * from scan_targets where project_id = $1 and kind = 'git' and is_default limit 1`,
        [project.id],
      );
      target = targetRes.rows[0] as Row | undefined;
    }
    if (!target) return c.json({ error: 'scan target not found' }, 404);
    if (target.kind === 'git' && !target.repo_url) return c.json({ error: 'project has no repoUrl configured' }, 400);

    const scan = await tx(pool, async (client) => {
      const res = await client.query(
        `insert into scans (project_id, target_id, trigger, status) values ($1, $2, $3, 'queued') returning *`,
        [project.id, target.id, c.req.header('authorization') ? 'api' : 'manual'],
      );
      await enqueue(client, 'scan.run', { scanId: res.rows[0].id });
      return res.rows[0] as Row;
    });
    return c.json(mapScan(scan), 201);
  });

  app.get('/api/projects/:id/scans', async (c) => {
    const access = await requireProjectAccess(c, c.req.param('id'));
    if (access instanceof Response) return access;
    const project = access.project;
    const res = await pool.query(`select * from scans where project_id = $1 order by created_at desc limit 50`, [project.id]);
    return c.json({ scans: res.rows.map(mapScan) });
  });

  async function projectExceptions(projectId: string): Promise<Array<Record<string, unknown>>> {
    const ignores = await pool.query(
      `select i.*, u.email as owner_email, u.name as owner_name
       from finding_ignores i left join users u on u.id = i.owner_user_id
       where i.project_id = $1 order by i.created_at desc`,
      [projectId],
    );
    return ignores.rows.map(mapIgnoreRule);
  }

  async function loadScanDetail(row: Row): Promise<Record<string, unknown>> {
    return { ...mapScan(row), exceptions: await projectExceptions(row.project_id) };
  }

  app.get('/api/scans/:id', async (c) => {
    if (!U.isUuid(c.req.param('id'))) return c.json({ error: 'scan not found' }, 404);
    const res = await pool.query(`select * from scans where id = $1`, [c.req.param('id')]);
    const scan = res.rows[0] as Row | undefined;
    if (!scan) return c.json({ error: 'scan not found' }, 404);
    const access = await requireProjectAccess(c, String(scan.project_id), 'read');
    if (access instanceof Response) return access;
    return c.json(await loadScanDetail(scan));
  });

  // -------------------------------------------------------------------------
  // findings
  // -------------------------------------------------------------------------
  app.get('/api/projects/:id/findings', async (c) => {
    const access = await requireProjectAccess(c, c.req.param('id'));
    if (access instanceof Response) return access;
    const project = access.project;
    const where = ['f.project_id = $1'];
    const values: unknown[] = [project.id];
    const add = (clause: string, value: unknown) => {
      values.push(value);
      where.push(clause.replace('?', `$${values.length}`));
    };
    const status = c.req.query('status');
    if (status) add('f.status = ?', status);
    const severity = c.req.query('severity');
    if (severity) add('f.severity = ?', severity);
    const category = c.req.query('category');
    if (category) add('f.category = ?', category);
    const scanner = c.req.query('scanner');
    if (scanner) add('f.scanner = ?', scanner);
    const targetId = c.req.query('targetId');
    if (targetId) {
      if (!U.isUuid(targetId)) return c.json({ error: 'invalid targetId' }, 400);
      add('f.target_id = ?', targetId);
    }
    const q = c.req.query('q');
    if (q) {
      values.push(`%${q}%`);
      const n = `$${values.length}`;
      where.push(`(f.title ilike ${n} or coalesce(f.file_path, '') ilike ${n} or f.rule_id ilike ${n})`);
    }
    const res = await pool.query(
      `select f.*, t.name as target_name, t.kind as target_kind
       from findings f join scan_targets t on t.id = f.target_id
       where ${where.join(' and ')}
       order by ${SEVERITY_SQL_ORDER.replace('severity', 'f.severity')} desc, f.last_seen_at desc limit 300`,
      values,
    );
    return c.json({ findings: res.rows.map(mapFinding) });
  });

  app.get('/api/findings/:id', async (c) => {
    if (!U.isUuid(c.req.param('id'))) return c.json({ error: 'finding not found' }, 404);
    const res = await pool.query(
      `select f.*, t.name as target_name, t.kind as target_kind
       from findings f join scan_targets t on t.id = f.target_id where f.id = $1`,
      [c.req.param('id')],
    );
    const row = res.rows[0];
    if (!row) return c.json({ error: 'finding not found' }, 404);
    const access = await requireProjectAccess(c, String(row.project_id), 'read');
    if (access instanceof Response) return access;
    const finding = mapFinding(row);
    const ignores = await pool.query(
      `select i.*, u.email as owner_email, u.name as owner_name
       from finding_ignores i left join users u on u.id = i.owner_user_id
       where i.project_id = $1 order by i.created_at desc`,
      [row.project_id],
    );
    const issues = await pool.query(`select * from error_issues where project_id = $1`, [row.project_id]);
    const relatedIssues = issues.rows
      .filter((issue) => Array.isArray(issue.files) && issue.files.some((file: string) => sameFile(finding.filePath, file)))
      .map(mapIssue);
    return c.json({
      finding,
      ignores: ignores.rows.map(mapIgnoreRule),
      relatedIssues,
    });
  });

  function mapIgnoreRule(r: Row) {
    const expiresAt = (r.expires_at ?? null) as string | null;
    const expired = Boolean(expiresAt && new Date(expiresAt).getTime() <= Date.now());
    return {
      id: r.id as string,
      projectId: r.project_id as string,
      fingerprint: (r.fingerprint ?? null) as string | null,
      ruleId: (r.rule_id ?? null) as string | null,
      pathGlob: (r.path_glob ?? null) as string | null,
      reason: r.reason as string,
      expiresAt,
      status: expired ? 'expired' : 'active',
      ownerUserId: (r.owner_user_id ?? null) as string | null,
      ownerEmail: (r.owner_email ?? null) as string | null,
      ownerName: (r.owner_name ?? null) as string | null,
      createdBy: (r.created_by ?? null) as string | null,
      createdAt: r.created_at as string,
    };
  }

  async function authorizeFinding(c: Context, capability: Capability): Promise<Response | null> {
    const id = c.req.param('id') ?? '';
    if (!U.isUuid(id)) return c.json({ error: 'finding not found' }, 404);
    const res = await pool.query(`select project_id from findings where id = $1`, [id]);
    if (!res.rows[0]) return c.json({ error: 'finding not found' }, 404);
    const access = await requireProjectAccess(c, String(res.rows[0].project_id), capability);
    return access instanceof Response ? access : null;
  }

  app.post('/api/findings/:id/ignore', async (c) => {
    const denied = await authorizeFinding(c, 'operate');
    if (denied) return denied;
    const body = (await c.req.json().catch(() => ({}))) as Row;
    const reason = U.clampString(body.reason, 400);
    if (!reason) return c.json({ error: 'reason is required' }, 400);
    let until: Date;
    if (body.until) {
      const parsed = new Date(String(body.until));
      if (Number.isNaN(parsed.getTime())) return c.json({ error: 'until must be an ISO date' }, 400);
      until = parsed;
    } else {
      // A manual ignore without an expiry is indefinite; NULL would read as an expired window on the next scan.
      until = new Date('9999-12-31T23:59:59.000Z');
    }
    const res = await pool.query(
      `update findings set status = 'ignored', ignore_reason = $2, ignored_until = $3 where id = $1 returning *`,
      [c.req.param('id'), reason, until],
    );
    if (!res.rows[0]) return c.json({ error: 'finding not found' }, 404);
    return c.json(mapFinding(res.rows[0]));
  });

  app.post('/api/findings/:id/unignore', async (c) => {
    const denied = await authorizeFinding(c, 'operate');
    if (denied) return denied;
    const res = await pool.query(
      `update findings set status = 'open', ignore_reason = null, ignored_until = null where id = $1 returning *`,
      [c.req.param('id')],
    );
    if (!res.rows[0]) return c.json({ error: 'finding not found' }, 404);
    return c.json(mapFinding(res.rows[0]));
  });

  app.get('/api/projects/:id/finding-ignores', async (c) => {
    const access = await requireProjectAccess(c, c.req.param('id'));
    if (access instanceof Response) return access;
    const project = access.project;
    const res = await pool.query(
      `select i.*, u.email as owner_email, u.name as owner_name
       from finding_ignores i left join users u on u.id = i.owner_user_id
       where i.project_id = $1 order by i.created_at desc`,
      [project.id],
    );
    return c.json({ ignores: res.rows.map(mapIgnoreRule) });
  });

  app.post('/api/projects/:id/finding-ignores', async (c) => {
    const access = await requireProjectAccess(c, c.req.param('id'), 'operate');
    if (access instanceof Response) return access;
    const user = access.user;
    const project = access.project;
    const body = (await c.req.json().catch(() => ({}))) as Row;
    const reason = U.clampString(body.reason, 400);
    const ruleId = U.clampString(body.ruleId, 200);
    const pathGlob = U.clampString(body.pathGlob, 300);
    const fingerprint = U.clampString(body.fingerprint, 64);
    if (!reason) return c.json({ error: 'reason is required' }, 400);
    if (!ruleId && !pathGlob && !fingerprint) return c.json({ error: 'ruleId, pathGlob or fingerprint is required' }, 400);
    const expiresAt = body.expiresAt ? new Date(String(body.expiresAt)) : null;
    if (!expiresAt || Number.isNaN(expiresAt.getTime())) return c.json({ error: 'expiresAt is required and must be an ISO date' }, 400);
    const maxExpiry = Date.now() + 180 * 24 * 60 * 60 * 1000;
    if (expiresAt.getTime() <= Date.now()) return c.json({ error: 'expiresAt must be in the future' }, 400);
    if (expiresAt.getTime() > maxExpiry) return c.json({ error: 'expiresAt cannot be more than 180 days away' }, 400);
    let ownerUserId = user.id;
    if (body.ownerUserId !== undefined && body.ownerUserId !== null && body.ownerUserId !== '') {
      if (typeof body.ownerUserId !== 'string' || !U.isUuid(body.ownerUserId)) return c.json({ error: 'ownerUserId must be a user id' }, 400);
      const owner = await pool.query(`select id from users where id = $1`, [body.ownerUserId]);
      if (!owner.rowCount) return c.json({ error: 'owner not found' }, 400);
      ownerUserId = body.ownerUserId;
    }

    const rule = await tx(pool, async (client) => {
      const ins = await client.query(
        `insert into finding_ignores (project_id, fingerprint, rule_id, path_glob, reason, expires_at, owner_user_id, created_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8) returning *`,
        [project.id, fingerprint, ruleId, pathGlob, reason, expiresAt, ownerUserId, user.id],
      );
      const open = await client.query(`select * from findings where project_id = $1 and status in ('open', 'fixed')`, [project.id]);
      for (const f of open.rows) {
        if (
          ignoreRuleMatches(
            { fingerprint, ruleId, pathGlob, expiresAt },
            { fingerprint: f.fingerprint, ruleId: f.rule_id, filePath: f.file_path },
            new Date(),
          )
        ) {
          await client.query(
            `update findings set status = 'ignored', ignore_reason = $2, ignored_until = null where id = $1`,
            [f.id, reason],
          );
        }
      }
      return ins.rows[0] as Row;
    });
    const owner = await pool.query(`select email, name from users where id = $1`, [ownerUserId]);
    return c.json(mapIgnoreRule({ ...rule, owner_email: owner.rows[0]?.email ?? null, owner_name: owner.rows[0]?.name ?? null }), 201);
  });

  app.delete('/api/finding-ignores/:id', async (c) => {
    if (!U.isUuid(c.req.param('id'))) return c.json({ error: 'ignore rule not found' }, 404);
    const row = await pool.query(`select project_id from finding_ignores where id = $1`, [c.req.param('id')]);
    if (!row.rows[0]) return c.json({ error: 'ignore rule not found' }, 404);
    const access = await requireProjectAccess(c, String(row.rows[0].project_id), 'operate');
    if (access instanceof Response) return access;
    await pool.query(`delete from finding_ignores where id = $1`, [c.req.param('id')]);
    return c.json({ ok: true });
  });

  // -------------------------------------------------------------------------
  // error issues
  // -------------------------------------------------------------------------
  app.get('/api/projects/:id/issues', async (c) => {
    const access = await requireProjectAccess(c, c.req.param('id'));
    if (access instanceof Response) return access;
    const project = access.project;
    const where = ['project_id = $1'];
    const values: unknown[] = [project.id];
    const status = c.req.query('status');
    if (status) {
      values.push(status);
      where.push(`status = $${values.length}`);
    }
    const release = c.req.query('release');
    if (release) {
      values.push(`%${release}%`);
      where.push(`(release_last ilike $${values.length} or release_first ilike $${values.length})`);
    }
    const res = await pool.query(
      `select * from error_issues where ${where.join(' and ')} order by last_seen_at desc limit 200`,
      values,
    );
    return c.json({ issues: res.rows.map(mapIssue) });
  });

  async function loadIssueDetail(issueId: string) {
    const res = await pool.query(`select * from error_issues where id = $1`, [issueId]);
    const row = res.rows[0];
    if (!row) return null;
    const issue = mapIssue(row);
    const eventsRes = await pool.query(
      `select id, event_id, received_at, timestamp, release, environment, level, payload
       from error_events where issue_id = $1 order by received_at desc limit 25`,
      [issueId],
    );
    const events = eventsRes.rows.map((e) => {
      const parsed = parseSentryEvent(e.payload);
      return {
        id: String(e.id),
        eventId: e.event_id as string,
        receivedAt: e.received_at as string,
        timestamp: e.timestamp ?? null,
        release: (e.release ?? null) as string | null,
        environment: (e.environment ?? null) as string | null,
        level: (e.level ?? null) as string | null,
        parsed,
        payload: e.payload,
      };
    });

    const findingsRes = await pool.query(`select * from findings where project_id = $1 order by ${SEVERITY_SQL_ORDER} desc`, [row.project_id]);
    const relatedFindings = findingsRes.rows
      .map(mapFinding)
      .filter((f) => issue.files.some((file) => sameFile(f.filePath, file)));

    let releaseScan: Row | null = null;
    const latestRelease = issue.releaseLast ?? events[0]?.release ?? null;
    const commit = extractCommit(latestRelease);
    if (commit) {
      const scanRes = await pool.query(
        `select * from scans where project_id = $1 and status = 'done' and lower(commit_sha) like $2 order by finished_at desc limit 1`,
        [row.project_id, `${commit.toLowerCase()}%`],
      );
      if (scanRes.rows[0]) {
        const scan = mapScan(scanRes.rows[0]);
        const countRes = await pool.query(
          `select severity, count(*)::int as n from findings where project_id = $1 group by severity`,
          [row.project_id],
        );
        releaseScan = { ...scan, currentFindingsBySeverity: Object.fromEntries(countRes.rows.map((r) => [r.severity, r.n])) };
      }
    }
    return { issue, events, relatedFindings, releaseScan, correlatedCommit: commit };
  }

  async function authorizeIssue(c: Context, capability: Capability): Promise<Response | null> {
    const id = c.req.param('id') ?? '';
    if (!U.isUuid(id)) return c.json({ error: 'issue not found' }, 404);
    const res = await pool.query(`select project_id from error_issues where id = $1`, [id]);
    if (!res.rows[0]) return c.json({ error: 'issue not found' }, 404);
    const access = await requireProjectAccess(c, String(res.rows[0].project_id), capability);
    return access instanceof Response ? access : null;
  }

  app.get('/api/issues/:id', async (c) => {
    const denied = await authorizeIssue(c, 'read');
    if (denied) return denied;
    const detail = await loadIssueDetail(c.req.param('id'));
    if (!detail) return c.json({ error: 'issue not found' }, 404);
    return c.json(detail);
  });

  app.patch('/api/issues/:id', async (c) => {
    const denied = await authorizeIssue(c, 'operate');
    if (denied) return denied;
    const body = (await c.req.json().catch(() => ({}))) as Row;
    const status = String(body.status ?? '');
    if (!['unresolved', 'resolved', 'ignored'].includes(status)) return c.json({ error: 'invalid status' }, 400);
    const res = await pool.query(`update error_issues set status = $2 where id = $1 returning *`, [c.req.param('id'), status]);
    if (!res.rows[0]) return c.json({ error: 'issue not found' }, 404);
    return c.json(mapIssue(res.rows[0]));
  });

  app.get('/api/issues/:id/events', async (c) => {
    const denied = await authorizeIssue(c, 'read');
    if (denied) return denied;
    const detail = await loadIssueDetail(c.req.param('id'));
    if (!detail) return c.json({ error: 'issue not found' }, 404);
    return c.json({ events: detail.events });
  });

  // -------------------------------------------------------------------------
  // alerts, settings, tokens
  // -------------------------------------------------------------------------
  function mapAlert(r: Row) {
    const channel = r.type === 'slack' || r.type === 'discord';
    return {
      id: r.id as string,
      projectId: (r.project_id ?? null) as string | null,
      name: r.name as string,
      type: r.type as string,
      target: channel ? '' : r.target as string,
      hasTarget: Boolean(r.target),
      events: (Array.isArray(r.events) ? r.events : []) as string[],
      hasSecret: Boolean(r.secret),
      enabled: Boolean(r.enabled),
      createdAt: r.created_at as string,
    };
  }

  app.get('/api/alerts', async (c) => {
    const user = await requireCapability(c, 'manage_settings');
    if (user instanceof Response) return user;
    const res = await pool.query(`select * from alerts order by created_at desc`);
    return c.json({ alerts: res.rows.map(mapAlert) });
  });

  app.post('/api/alerts', async (c) => {
    const user = await requireCapability(c, 'manage_settings');
    if (user instanceof Response) return user;
    const body = (await c.req.json().catch(() => ({}))) as Row;
    const name = U.clampString(body.name, 120);
    const type = String(body.type ?? '');
    const target = U.clampString(body.target, 500);
    if (!name || !target) return c.json({ error: 'name and target are required' }, 400);
    if (!['email', 'webhook', 'slack', 'discord'].includes(type)) {
      return c.json({ error: 'type must be email, webhook, slack or discord' }, 400);
    }
    if (type !== 'email') {
      let url: URL;
      try {
        url = new URL(target);
      } catch {
        return c.json({ error: `${type} target must be an http(s) URL` }, 400);
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return c.json({ error: `${type} target must be an http(s) URL` }, 400);
      if (!webhookPrivateAllowed() && isPrivateHostname(url.hostname)) {
        return c.json({ error: 'webhook target host is a private address; set EVENFALL_WEBHOOK_ALLOW_PRIVATE=1 to allow it' }, 400);
      }
    }
    if (type === 'email' && !target.includes('@')) return c.json({ error: 'email target must be an address' }, 400);
    const events = Array.isArray(body.events) && body.events.length > 0
      ? body.events.filter((e: unknown) => typeof e === 'string')
      : ['finding.new_critical', 'finding.regression', 'issue.new', 'issue.regression'];
    let projectId: string | null = null;
    if (body.projectId) {
      const project = await getProject(String(body.projectId));
      if (!project) return c.json({ error: 'project not found' }, 404);
      projectId = project.id;
    }
    const secretValue = typeof body.secret === 'string' && body.secret.trim() ? encryptSecret(U.clampString(body.secret, 200) ?? body.secret.trim()) : null;
    const channelTarget = type === 'slack' || type === 'discord' ? encryptSecret(target) : target;
    const res = await pool.query(
      `insert into alerts (project_id, name, type, target, events, secret, enabled)
       values ($1, $2, $3, $4, $5, $6, $7) returning *`,
      [projectId, name, type, channelTarget, JSON.stringify(events), secretValue, body.enabled !== false],
    );
    return c.json(mapAlert(res.rows[0]), 201);
  });

  app.delete('/api/alerts/:id', async (c) => {
    const user = await requireCapability(c, 'manage_settings');
    if (user instanceof Response) return user;
    if (!U.isUuid(c.req.param('id'))) return c.json({ error: 'alert not found' }, 404);
    await pool.query(`delete from alerts where id = $1`, [c.req.param('id')]);
    return c.json({ ok: true });
  });

  app.post('/api/alerts/:id/test', async (c) => {
    const user = await requireCapability(c, 'manage_settings');
    if (user instanceof Response) return user;
    if (!U.isUuid(c.req.param('id'))) return c.json({ error: 'alert not found' }, 404);
    const res = await pool.query(`select * from alerts where id = $1`, [c.req.param('id')]);
    const alert = res.rows[0];
    if (!alert) return c.json({ error: 'alert not found' }, 404);
    await enqueue(pool, 'alert.test', { alertId: alert.id });
    return c.json({ queued: true });
  });

  app.get('/api/alert-deliveries', async (c) => {
    const user = await requireCapability(c, 'manage_settings');
    if (user instanceof Response) return user;
    const res = await pool.query(`select * from alert_deliveries order by id desc limit 100`);
    return c.json({
      deliveries: res.rows.map((r) => ({
        id: String(r.id),
        alertId: (r.alert_id ?? null) as string | null,
        eventType: r.event_type as string,
        subject: r.subject as string,
        status: (r.status ?? null) as number | null,
        error: (r.error ?? null) as string | null,
        attempts: Number(r.attempts),
        eventId: (r.event_id ?? null) as string | null,
        replayOf: (r.replay_of ?? null) as string | null,
        createdAt: r.created_at as string,
        sentAt: (r.sent_at ?? null) as string | null,
      })),
    });
  });

  app.get('/api/events', async (c) => {
    const user = await requireCapability(c, 'manage_settings');
    if (user instanceof Response) return user;
    const raw = Number(c.req.query('limit') ?? 100);
    const limit = Number.isInteger(raw) ? Math.min(Math.max(raw, 1), 500) : 100;
    const res = await pool.query(`select * from outbound_events order by created_at desc, id desc limit $1`, [limit]);
    return c.json({
      events: res.rows.map((r) => ({
        id: r.id as string,
        projectId: (r.project_id ?? null) as string | null,
        eventType: r.event_type as string,
        version: Number(r.version),
        subject: r.subject as string,
        body: r.body,
        createdAt: r.created_at as string,
      })),
    });
  });

  app.post('/api/events/:id/replay', async (c) => {
    const user = await requireCapability(c, 'manage_settings');
    if (user instanceof Response) return user;
    if (!U.isUuid(c.req.param('id'))) return c.json({ error: 'event not found' }, 404);
    const key = U.clampString(c.req.header('idempotency-key'), 100);
    if (!key) return c.json({ error: 'Idempotency-Key header is required' }, 400);
    return tx(pool, async (client) => {
      const event = (await client.query(`select * from outbound_events where id = $1`, [c.req.param('id')])).rows[0];
      if (!event) return c.json({ error: 'event not found' }, 404);
      const prior = await client.query(
        `select alert_count from event_replays where event_id = $1 and idempotency_key = $2`,
        [event.id, key],
      );
      if (prior.rows[0]) {
        return c.json({ replayed: false, duplicate: true, queued: Number(prior.rows[0].alert_count), eventId: event.id });
      }
      const alerts = await client.query(
        `select id from alerts where enabled = true and (project_id is null or project_id = $1) and events @> $2::jsonb`,
        [event.project_id, JSON.stringify([event.event_type])],
      );
      for (const alert of alerts.rows) {
        await enqueue(client, 'alert.send', {
          alertId: alert.id,
          eventType: event.event_type,
          subject: event.subject,
          body: event.body,
          eventId: event.id,
          replay: true,
        });
      }
      await client.query(
        `insert into event_replays (event_id, idempotency_key, alert_count) values ($1, $2, $3)`,
        [event.id, key, alerts.rowCount ?? 0],
      );
      return c.json({ replayed: true, duplicate: false, queued: alerts.rowCount ?? 0, eventId: event.id }, 202);
    });
  });

  app.get('/api/settings', async (c) => {
    const user = await requireUser(c);
    if (user instanceof Response) return user;
    const smtp = await getSetting<Row>(pool, 'smtp');
    const retentionDays = (await getSetting<number>(pool, 'retentionDays')) ?? 30;
    return c.json({
      smtp: smtp
        ? { host: smtp.host, port: smtp.port, secure: Boolean(smtp.secure), user: smtp.user ?? '', from: smtp.from ?? '', passSet: Boolean(smtp.pass) }
        : null,
      retentionDays,
    });
  });

  app.put('/api/settings', async (c) => {
    const user = await requireCapability(c, 'manage_settings');
    if (user instanceof Response) return user;
    const body = (await c.req.json().catch(() => ({}))) as Row;
    if (body.smtp !== undefined) {
      if (body.smtp === null) {
        await pool.query(`delete from settings where key = 'smtp'`);
      } else {
        const incoming = body.smtp as Row;
        const existing = (await getSetting<Row>(pool, 'smtp')) ?? {};
        const host = U.clampString(incoming.host, 200);
        const port = Number(incoming.port ?? 587);
        const from = U.clampString(incoming.from, 200);
        if (!host || !Number.isInteger(port) || !from) {
          return c.json({ error: 'smtp host, port and from are required' }, 400);
        }
        let pass = typeof existing.pass === 'string' ? existing.pass : '';
        if (typeof incoming.pass === 'string' && incoming.pass.length > 0) pass = encryptSecret(incoming.pass);
        else if (pass && !isEncryptedSecret(pass)) pass = encryptSecret(pass);
        await putSetting(pool, 'smtp', {
          host,
          port,
          secure: Boolean(incoming.secure),
          user: U.clampString(incoming.user, 200) ?? '',
          pass,
          from,
        });
      }
    }
    if (body.retentionDays !== undefined) {
      const days = Number(body.retentionDays);
      if (!Number.isInteger(days) || days < 1 || days > 3650) return c.json({ error: 'retentionDays must be 1 to 3650' }, 400);
      await putSetting(pool, 'retentionDays', days);
    }
    const smtp = await getSetting<Row>(pool, 'smtp');
    const retentionDays = (await getSetting<number>(pool, 'retentionDays')) ?? 30;
    return c.json({
      smtp: smtp ? { host: smtp.host, port: smtp.port, secure: Boolean(smtp.secure), user: smtp.user ?? '', from: smtp.from ?? '', passSet: Boolean(smtp.pass) } : null,
      retentionDays,
    });
  });

  app.get('/api/tokens', async (c) => {
    const user = await requireCapability(c, 'manage_tokens');
    if (user instanceof Response) return user;
    const res = await pool.query(`select id, name, project_id, last_used_at, expires_at, created_at from api_tokens order by created_at desc`);
    return c.json({
      tokens: res.rows.map((r) => ({
        id: r.id as string,
        name: r.name as string,
        projectId: (r.project_id ?? null) as string | null,
        lastUsedAt: (r.last_used_at ?? null) as string | null,
        expiresAt: (r.expires_at ?? null) as string | null,
        createdAt: r.created_at as string,
      })),
    });
  });

  app.post('/api/tokens', async (c) => {
    const user = await requireCapability(c, 'manage_tokens');
    if (user instanceof Response) return user;
    const body = (await c.req.json().catch(() => ({}))) as Row;
    const name = U.clampString(body.name, 120);
    if (!name) return c.json({ error: 'name is required' }, 400);
    let projectId: string | null = null;
    if (body.projectId) {
      const project = await getProject(String(body.projectId));
      if (!project) return c.json({ error: 'project not found' }, 404);
      projectId = project.id;
    }
    let expiresAt: Date | null = null;
    if (body.expiresInDays !== undefined && body.expiresInDays !== null) {
      const days = Number(body.expiresInDays);
      if (!Number.isInteger(days) || days < 1 || days > 3650) return c.json({ error: 'expiresInDays must be an integer between 1 and 3650' }, 400);
      expiresAt = new Date(Date.now() + days * 86_400_000);
    }
    const token = U.newApiToken();
    const res = await pool.query(
      `insert into api_tokens (name, token_hash, project_id, expires_at) values ($1, $2, $3, $4)
       returning id, name, project_id, expires_at, created_at`,
      [name, U.sha256(token), projectId, expiresAt],
    );
    return c.json({
      id: res.rows[0].id, name: res.rows[0].name, projectId: res.rows[0].project_id,
      expiresAt: res.rows[0].expires_at, createdAt: res.rows[0].created_at, token,
    }, 201);
  });

  app.delete('/api/tokens/:id', async (c) => {
    const user = await requireCapability(c, 'manage_tokens');
    if (user instanceof Response) return user;
    if (!U.isUuid(c.req.param('id'))) return c.json({ error: 'token not found' }, 404);
    await pool.query(`delete from api_tokens where id = $1`, [c.req.param('id')]);
    return c.json({ ok: true });
  });

  // -------------------------------------------------------------------------
  // Sentry compatible ingest
  // -------------------------------------------------------------------------
  function setIngestCors(c: Context): void {
    c.header('Access-Control-Allow-Origin', '*');
    c.header('Access-Control-Allow-Headers', 'content-type, x-sentry-auth, sentry-trace, baggage, x-request-id');
    c.header('Access-Control-Allow-Methods', 'POST, OPTIONS');
  }

  for (const suffix of ['envelope', 'envelope/', 'store', 'store/']) {
    app.options(`/api/:publicId/${suffix}`, (c) => {
      setIngestCors(c);
      c.header('Access-Control-Max-Age', '86400');
      return c.body(null, 204);
    });
  }

  async function handleIngest(c: Context, mode: 'envelope' | 'store') {
    setIngestCors(c);
    const fail = (status: number, message: string) => {
      c.header('X-Sentry-Error', message);
      return c.json({ error: message }, status as 400);
    };
    const publicId = c.req.param('publicId') ?? '';
    if (!/^\d+$/.test(publicId)) return fail(404, 'unknown project');
    const projectRes = await pool.query(`select id from projects where public_id = $1`, [Number(publicId)]);
    const project = projectRes.rows[0];
    if (!project) return fail(404, 'unknown project');
    const key = U.sentryKeyFromRequest(c);
    if (!key) return fail(401, 'missing sentry key');
    const keyRes = await pool.query(
      `select 1 from project_keys where project_id = $1 and public_key = $2 and active = true`,
      [project.id, key],
    );
    if (!keyRes.rowCount) return fail(401, 'invalid sentry key');
    if (ingestBlocked(publicId)) return fail(429, 'rate limit exceeded');

    const declaredLength = Number(c.req.header('content-length') ?? '0');
    if (Number.isFinite(declaredLength) && declaredLength > maxCompressed) return fail(413, 'payload too large');
    const raw = Buffer.from(await c.req.arrayBuffer());
    if (raw.byteLength > maxCompressed) return fail(413, 'payload too large');

    let bodyBuf = raw;
    const encoding = (c.req.header('content-encoding') ?? '').toLowerCase();
    try {
      if (encoding === 'gzip') bodyBuf = gunzipSync(raw, { maxOutputLength: maxInflated });
      else if (encoding === 'deflate') {
        try {
          bodyBuf = inflateSync(raw, { maxOutputLength: maxInflated });
        } catch {
          bodyBuf = inflateRawSync(raw, { maxOutputLength: maxInflated });
        }
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') return fail(413, 'payload too large');
      return fail(400, 'invalid content encoding');
    }
    if (bodyBuf.byteLength > maxInflated) return fail(413, 'payload too large');

    const text = bodyBuf.toString('utf8');
    const events: Row[] = [];
    if (mode === 'store') {
      try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === 'object') events.push(parsed as Row);
      } catch {
        return fail(400, 'invalid json');
      }
    } else {
      const parsed = parseEnvelope(text);
      if (parsed === null) return fail(400, 'invalid envelope');
      for (const item of parsed) {
        if (item.type !== 'event') continue;
        try {
          const event = JSON.parse(item.payload);
          if (event && typeof event === 'object') events.push(event as Row);
        } catch {
          // A malformed item never fails the whole envelope.
        }
      }
    }

    if (events.length > 100) return fail(413, 'too many events in one request');

    let lastEventId: string | null = null;
    for (const event of events) {
      const eventId = U.eventIdToUuid(typeof event.event_id === 'string' ? event.event_id : null);
      lastEventId = eventId;
      let timestamp: Date | null = null;
      if (typeof event.timestamp === 'number') timestamp = new Date(event.timestamp * 1000);
      else if (typeof event.timestamp === 'string') {
        const d = new Date(event.timestamp);
        if (!Number.isNaN(d.getTime())) timestamp = d;
      }
      const inserted = await pool.query(
        `insert into error_events (project_id, event_id, timestamp, release, environment, payload)
         values ($1, $2, $3, $4, $5, $6)
         on conflict (event_id) do nothing
         returning id`,
        [
          project.id,
          eventId,
          timestamp,
          U.clampString(event.release, 200),
          U.clampString(event.environment, 100),
          JSON.stringify(event),
        ],
      );
      if (inserted.rows[0]) {
        await enqueue(pool, 'event.group', { eventRowId: String(inserted.rows[0].id) });
      }
    }
    return c.json({ id: lastEventId });
  }

  app.post('/api/:publicId/envelope', (c) => handleIngest(c, 'envelope'));
  app.post('/api/:publicId/envelope/', (c) => handleIngest(c, 'envelope'));
  app.post('/api/:publicId/store', (c) => handleIngest(c, 'store'));
  app.post('/api/:publicId/store/', (c) => handleIngest(c, 'store'));

  // -------------------------------------------------------------------------
  // static web app
  // -------------------------------------------------------------------------
  app.get('*', async (c) => {
    let urlPath: string;
    try {
      urlPath = decodeURIComponent(new URL(c.req.url).pathname);
    } catch {
      return c.text('not found', 404);
    }
    if (urlPath.startsWith('/api/')) return c.json({ error: 'not found' }, 404);
    const webRoot = path.resolve(webDir);
    let rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
    let file = path.resolve(webRoot, rel);
    if (file !== webRoot && !file.startsWith(webRoot + path.sep)) return c.text('not found', 404);
    if (!existsSync(file)) {
      if (path.extname(rel)) return c.text('not found', 404);
      rel = 'index.html';
      file = path.resolve(webRoot, rel);
    }
    try {
      const content = await readFile(file);
      c.header('Content-Type', MIME[path.extname(file)] ?? 'application/octet-stream');
      c.header('Cache-Control', path.extname(file) === '.html' ? 'no-cache' : 'public, max-age=300');
      return c.body(content);
    } catch {
      return c.text('not found', 404);
    }
  });

  return app;
}

export interface EnvelopeItem {
  type: string;
  payload: string;
}

/**
 * Parse a Sentry envelope body into its items. Returns null when the header
 * line is not valid JSON. Item payloads honour the optional length field and
 * otherwise end at the next newline.
 */
export function parseEnvelope(text: string): EnvelopeItem[] | null {
  const normalized = text.replace(/\r\n/g, '\n');
  const firstBreak = normalized.indexOf('\n');
  const headerText = firstBreak === -1 ? normalized : normalized.slice(0, firstBreak);
  try {
    JSON.parse(headerText);
  } catch {
    return null;
  }
  const items: EnvelopeItem[] = [];
  let offset = firstBreak === -1 ? normalized.length : firstBreak + 1;
  while (offset < normalized.length) {
    while (offset < normalized.length && normalized[offset] === '\n') offset++;
    if (offset >= normalized.length) break;
    const headerEnd = normalized.indexOf('\n', offset);
    const itemHeaderText = headerEnd === -1 ? normalized.slice(offset) : normalized.slice(offset, headerEnd);
    offset = headerEnd === -1 ? normalized.length : headerEnd + 1;
    let itemHeader: Row;
    try {
      itemHeader = JSON.parse(itemHeaderText) as Row;
    } catch {
      return null;
    }
    const type = typeof itemHeader.type === 'string' ? itemHeader.type : '';
    let payload: string;
    if (typeof itemHeader.length === 'number' && itemHeader.length >= 0) {
      payload = normalized.slice(offset, offset + itemHeader.length);
      offset += itemHeader.length;
    } else {
      const nextBreak = normalized.indexOf('\n', offset);
      payload = nextBreak === -1 ? normalized.slice(offset) : normalized.slice(offset, nextBreak);
      offset = nextBreak === -1 ? normalized.length : nextBreak + 1;
    }
    items.push({ type, payload });
  }
  return items;
}

export { normalizeFramePath };
