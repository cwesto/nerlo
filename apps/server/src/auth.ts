import { scrypt, randomBytes, timingSafeEqual, createHash, createCipheriv, createDecipheriv } from 'node:crypto';
import { promisify } from 'node:util';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { one, run, now } from './db.ts';
import { config } from './config.ts';
import { unauthorized, forbidden, notFound } from './errors.ts';
import type { Role } from '@hearth/shared';

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(pw.normalize('NFKC'), salt, 64, SCRYPT);
  return `scrypt$${SCRYPT.N}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(pw: string, stored: string | null): Promise<boolean> {
  if (!stored) return false;
  const [algo, n, saltB64, keyB64] = stored.split('$');
  if (algo !== 'scrypt') return false;
  const key = Buffer.from(keyB64, 'base64');
  const got = await scryptAsync(pw.normalize('NFKC'), Buffer.from(saltB64, 'base64'), key.length, { ...SCRYPT, N: Number(n) });
  return timingSafeEqual(key, got);
}

export const SESSION_COOKIE = 'hearth_session';
const SESSION_DAYS = 60;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export function createSession(userId: number, userAgent?: string): string {
  const token = randomBytes(32).toString('base64url');
  const t = now();
  run('INSERT INTO sessions (token_hash, user_id, user_agent, created_at, last_seen, expires_at) VALUES (?,?,?,?,?,?)',
    sha(token), userId, (userAgent ?? '').slice(0, 300), t, t, t + SESSION_DAYS * 864e5);
  return token;
}

export function destroySession(token: string) {
  run('DELETE FROM sessions WHERE token_hash = ?', sha(token));
}

export function setSessionCookie(reply: FastifyReply, token: string) {
  reply.setCookie(SESSION_COOKIE, token, {
    path: '/', httpOnly: true, sameSite: 'lax', secure: config.secureCookies, maxAge: SESSION_DAYS * 86400,
  });
}

export interface AuthUser { id: number; isAdmin: boolean; username: string }

export function tokenFromRequest(headers: Record<string, any>, cookies?: Record<string, string | undefined>): string | null {
  const h = headers.authorization as string | undefined;
  if (h?.startsWith('Bearer ')) return h.slice(7);
  if (cookies?.[SESSION_COOKIE]) return cookies[SESSION_COOKIE]!;
  const raw = headers.cookie as string | undefined;
  if (raw) {
    const m = raw.match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`));
    if (m) return decodeURIComponent(m[1]);
  }
  return null;
}

export function userForToken(token: string | null): AuthUser | null {
  if (!token) return null;
  const row = one<{ id: number; is_admin: number; username: string; expires_at: number; last_seen: number; disabled: number }>(
    `SELECT u.id, u.is_admin, u.username, u.disabled, s.expires_at, s.last_seen FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
    sha(token));
  if (!row || row.disabled || row.expires_at < now()) return null;
  if (now() - row.last_seen > 3600e3) {
    run('UPDATE sessions SET last_seen = ?, expires_at = ? WHERE token_hash = ?', now(), now() + SESSION_DAYS * 864e5, sha(token));
  }
  return { id: row.id, isAdmin: !!row.is_admin, username: row.username };
}

declare module 'fastify' {
  interface FastifyRequest { user: AuthUser; token: string }
}

export async function requireAuth(req: FastifyRequest) {
  const token = tokenFromRequest(req.headers, req.cookies);
  const user = userForToken(token);
  if (!user) throw unauthorized();
  req.user = user;
  req.token = token!;
}

export function orgRole(orgId: number, userId: number): Role | null {
  return one<{ role: Role }>('SELECT role FROM org_members WHERE org_id = ? AND user_id = ?', orgId, userId)?.role ?? null;
}

export function requireOrg(orgId: number, userId: number, min: Role = 'member'): Role {
  const role = orgRole(orgId, userId);
  if (!role) throw notFound('Organization not found');
  const rank = { member: 0, admin: 1, owner: 2 };
  if (rank[role] < rank[min]) throw forbidden();
  return role;
}

// Symmetric encryption for stored third-party tokens (GitHub).
const key = createHash('sha256').update(config.secret).digest();
export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
}
export function decrypt(blob: string): string {
  const [iv, tag, enc] = blob.split('.').map((s) => Buffer.from(s, 'base64'));
  const d = createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}
