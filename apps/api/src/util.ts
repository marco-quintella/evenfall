import { createHash, randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Context } from 'hono';

const scryptAsync = promisify(scrypt) as (password: string, salt: string, keylen: number) => Promise<Buffer>;
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { Queryable } from '../../../packages/db/src/index.ts';

export const SESSION_COOKIE = 'ev_session';
export const SESSION_DAYS = 30;

export function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hash] = parts;
  const candidate = await scryptAsync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

export function newSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

export function newApiToken(): string {
  return 'evt_' + randomBytes(24).toString('base64url');
}

export function newProjectKey(): string {
  return randomBytes(16).toString('hex');
}

export function newInviteToken(): string {
  return 'evi_' + randomBytes(24).toString('base64url');
}

export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 39) || 'project'
  );
}

export async function createSession(client: Queryable, userId: string): Promise<string> {
  const token = newSessionToken();
  await client.query(
    `insert into sessions (user_id, token_hash, expires_at) values ($1, $2, now() + interval '${SESSION_DAYS} days')`,
    [userId, sha256(token)],
  );
  return token;
}

export function setSessionCookie(c: Context, token: string, secure = false): void {
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'Lax',
    secure,
    path: '/',
    maxAge: SESSION_DAYS * 24 * 60 * 60,
  });
}

export function clearSessionCookie(c: Context): void {
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
}

export function sessionTokenFromRequest(c: Context): string | null {
  return getCookie(c, SESSION_COOKIE) ?? null;
}

export interface SessionUser {
  id: string;
  email: string;
  name: string | null;
  role: 'owner' | 'maintainer' | 'viewer';
}

export interface ParsedSentryAuth {
  key: string | null;
  client: string | null;
}

export function parseSentryAuth(header: string | null | undefined): ParsedSentryAuth {
  if (!header) return { key: null, client: null };
  const out: ParsedSentryAuth = { key: null, client: null };
  const stripped = header.replace(/^Sentry\s+/i, '');
  for (const part of stripped.split(/[,\s]+/)) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    let v = part.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (k === 'sentry_key') out.key = v;
    if (k === 'sentry_client') out.client = v;
  }
  return out;
}

export function sentryKeyFromRequest(c: Context): string | null {
  const auth = parseSentryAuth(c.req.header('x-sentry-auth') ?? null);
  return auth.key ?? c.req.query('sentry_key') ?? null;
}

export function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

export function eventIdToUuid(eventId: string | null | undefined): string {
  const clean = (eventId ?? '').replace(/-/g, '').toLowerCase();
  if (/^[0-9a-f]{32}$/.test(clean)) {
    return `${clean.slice(0, 8)}-${clean.slice(8, 12)}-${clean.slice(12, 16)}-${clean.slice(16, 20)}-${clean.slice(20)}`;
  }
  return crypto.randomUUID();
}

export function clampString(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}
