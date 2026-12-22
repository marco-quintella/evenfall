import { createHmac, createSign, timingSafeEqual } from 'node:crypto';

export interface GithubAppConfig {
  appId: string;
  privateKey: string;
  slug: string;
  webhookSecret: string;
  apiBase: string;
}

export function githubAppConfig(env: NodeJS.ProcessEnv = process.env): GithubAppConfig | null {
  const appId = env.GITHUB_APP_ID?.trim();
  const rawKey = env.GITHUB_APP_PRIVATE_KEY?.trim();
  const webhookSecret = env.GITHUB_WEBHOOK_SECRET?.trim();
  if (!appId || !rawKey || !webhookSecret) return null;
  return {
    appId,
    privateKey: rawKey.replace(/\\n/g, '\n'),
    slug: env.GITHUB_APP_SLUG?.trim() ?? '',
    webhookSecret,
    apiBase: (env.GITHUB_API_BASE?.trim() || 'https://api.github.com').replace(/\/+$/, ''),
  };
}

function b64url(value: string | Buffer): string {
  return Buffer.from(value).toString('base64url');
}

export function githubAppJwt(config: GithubAppConfig, nowMs: number = Date.now()): string {
  const now = Math.floor(nowMs / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = b64url(JSON.stringify({ iat: now - 60, exp: now + 540, iss: config.appId }));
  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${payload}`);
  signer.end();
  return `${header}.${payload}.${signer.sign(config.privateKey).toString('base64url')}`;
}

export function verifyGithubSignature(secret: string, rawBody: string, signatureHeader: string | null | undefined): boolean {
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) return false;
  const expected = `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  const a = Buffer.from(signatureHeader);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function signGithubState(secret: string, userId: string, nowMs: number = Date.now()): string {
  const payload = `${userId}.${Math.floor(nowMs / 1000)}`;
  const mac = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${Buffer.from(payload).toString('base64url')}.${mac}`;
}

export function verifyGithubState(secret: string, userId: string, state: string, maxAgeMs = 10 * 60 * 1000, nowMs: number = Date.now()): boolean {
  const [encoded, mac] = state.split('.');
  if (!encoded || !mac) return false;
  const payload = Buffer.from(encoded, 'base64url').toString('utf8');
  const expected = createHmac('sha256', secret).update(payload).digest('base64url');
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
  const { userId: stateUser, issuedAt } = (() => {
    const idx = payload.lastIndexOf('.');
    return { userId: payload.slice(0, idx), issuedAt: Number(payload.slice(idx + 1)) };
  })();
  if (stateUser !== userId) return false;
  const now = Math.floor(nowMs / 1000);
  return Number.isFinite(issuedAt) && issuedAt <= now + 60 && now - issuedAt <= maxAgeMs / 1000;
}

export function normalizeGithubRepo(value: string): string | null {
  let raw = value.trim();
  if (!raw) return null;
  raw = raw.replace(/^git@github\.com:/i, '').replace(/^https?:\/\/(www\.)?github\.com\//i, '');
  raw = raw.replace(/\.git$/i, '').replace(/\/+$/, '');
  const parts = raw.split('/');
  if (parts.length !== 2) return null;
  const [owner, repo] = parts;
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner)) return null;
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(repo) || repo === '.' || repo === '..') return null;
  return `${owner}/${repo}`.toLowerCase();
}

export function githubRepoFromUrl(value: string | null | undefined): string | null {
  if (!value || value.startsWith('local://')) return null;
  try {
    const u = new URL(value);
    if (u.hostname.toLowerCase() !== 'github.com') return null;
    return normalizeGithubRepo(`${u.pathname.replace(/^\/+/, '')}`);
  } catch {
    return null;
  }
}

export async function fetchGithubInstallationToken(
  config: GithubAppConfig,
  installationId: string | number,
  fetchImpl: typeof fetch = fetch,
): Promise<{ token: string; expiresAt: number }> {
  const res = await fetchImpl(`${config.apiBase}/app/installations/${encodeURIComponent(String(installationId))}/access_tokens`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${githubAppJwt(config)}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
    },
  });
  const data = (await res.json().catch(() => null)) as Record<string, any> | null;
  if (!res.ok || typeof data?.token !== 'string') {
    throw new Error(`GitHub installation token failed: HTTP ${res.status}${data?.message ? ` ${String(data.message)}` : ''}`);
  }
  const expiresMs = data.expires_at ? new Date(String(data.expires_at)).getTime() : Date.now() + 50 * 60 * 1000;
  return { token: data.token, expiresAt: Number.isFinite(expiresMs) ? expiresMs : Date.now() + 50 * 60 * 1000 };
}

export interface GithubAnnotation {  path: string;
  start_line: number;
  end_line: number;
  annotation_level: 'failure' | 'warning' | 'notice';
  message: string;
  title: string;
}

export function buildGithubCheckOutput(
  gate: Record<string, any>,
  opts: { projectId: string; projectName?: string; scanId: string | null; baseUrl: string; imageDigest?: string | null; maxAnnotations?: number },
): { conclusion: 'success' | 'failure'; detailsUrl: string; title: string; summary: string; annotations: GithubAnnotation[]; annotationCount: number } {
  const max = opts.maxAnnotations ?? 50;
  const findings: Array<Record<string, any>> = Array.isArray(gate.findings) ? gate.findings : [];
  const blocking = findings.filter((f) => f.blocking);
  const nonBlocking = findings.filter((f) => !f.blocking);
  const ordered = [...blocking, ...nonBlocking];
  const annotations: GithubAnnotation[] = [];
  for (const f of ordered) {
    if (annotations.length >= max) break;
    const rawPath = typeof f.filePath === 'string' ? f.filePath.trim() : '';
    if (!rawPath) continue;
    const path = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!path) continue;
    const line = Number.isInteger(f.line) && f.line > 0 ? f.line : 1;
    annotations.push({
      path,
      start_line: line,
      end_line: line,
      annotation_level: f.blocking ? 'failure' : 'notice',
      title: `${String(f.severity ?? 'finding')} ${String(f.ruleId ?? 'finding')}`.slice(0, 255),
      message: [f.title, f.description].filter(Boolean).join('\n').slice(0, 8000),
    });
  }
  const passed = gate.passed === true;
  const counts = gate.counts ?? { blocking: 0, new: 0, regressed: 0 };
  const detailsUrl = `${opts.baseUrl.replace(/\/+$/, '')}/#/projects/${opts.projectId}/gates/${opts.scanId ?? ''}`;
  const title = passed ? 'Evenfall Gate passed' : 'Evenfall Gate failed';
  const lines = [
    `**${passed ? 'Passed' : 'Failed'}** for \`${opts.projectName ?? opts.projectId}\`${opts.imageDigest ? ` at digest \`${opts.imageDigest}\`` : ''}.`,
    `Blocking: **${counts.blocking ?? 0}** · new: ${counts.new ?? 0} · regressed: ${counts.regressed ?? 0} · policy \`${gate.failOn ?? 'new:high'}\`.`,
  ];
  if (annotations.length) lines.push(`${annotations.length} inline annotation${annotations.length === 1 ? '' : 's'} attached${findings.filter((f) => f.filePath).length > annotations.length ? ` (${findings.filter((f) => f.filePath).length - annotations.length} overflow in summary)` : ''}.`);
  lines.push(`[Open gate run in Evenfall](${detailsUrl})`);
  return {
    conclusion: passed ? 'success' : 'failure',
    detailsUrl,
    title,
    summary: lines.join('\n').slice(0, 65535),
    annotations,
    annotationCount: annotations.length,
  };
}
