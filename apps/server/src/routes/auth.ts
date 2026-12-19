import type { FastifyInstance } from 'fastify';
import { BRAND } from '@hearth/shared';
import { one, run, now, tx } from '../db.ts';
import { hashPassword, verifyPassword, createSession, setSessionCookie, destroySession, SESSION_COOKIE, requireAuth } from '../auth.ts';
import { getMe, userOrgs } from '../model.ts';
import { parse, z, username } from '../validate.ts';
import { bad, conflict, forbidden, unauthorized } from '../errors.ts';
import { config } from '../config.ts';
import { acceptInviteCode, inviteByCode, myJoinRequests } from './orgs.ts';
import { activeHuddlesFor, onlineUserIds } from '../realtime.ts';
import { all } from '../db.ts';
import { deriveAuthKey, fakeSalt, KDF_ITERS, newKdfSalt } from '../kdf.ts';
import { checkSecondFactor } from '../twofactor.ts';
import { listDownloads } from '../downloads.ts';

const kdfFields = { kdfSalt: z.string().max(64).optional(), kdfIters: z.number().int().min(100_000).max(10_000_000).optional(), serverKdf: z.boolean().optional() };

export default async function (app: FastifyInstance) {
  app.get('/api/config', async () => {
    const users = one<{ n: number }>('SELECT COUNT(*) n FROM users WHERE is_bot = 0')!.n;
    return { brand: BRAND, signup: config.signup, orgCreation: config.orgCreation, publicUrl: config.publicUrl || null, needsSetup: users === 0, iceServers: config.iceServers, browserAccess: config.browserAccess };
  });

  // Public: the download page is shown before anyone signs in.
  app.get('/api/downloads', async () => ({ files: listDownloads(), iosUrl: config.iosAppUrl || null }));

  app.post('/api/auth/signup', { config: { rateLimit: { max: 10, timeWindow: '10 minutes' } } }, async (req, reply) => {
    const b = parse(z.object({
      username,
      displayName: z.string().trim().min(1).max(64),
      email: z.string().trim().email().max(200).optional().or(z.literal('')),
      password: z.string().min(8, 'Password must be at least 8 characters').max(200),
      inviteCode: z.string().trim().max(64).optional(),
      ...kdfFields,
    }), req.body);
    const firstUser = one<{ n: number }>('SELECT COUNT(*) n FROM users WHERE is_bot = 0')!.n === 0;
    const invite = b.inviteCode ? inviteByCode(b.inviteCode) : null;
    if (b.inviteCode && !invite) throw bad('That invite link is invalid or has expired');
    if (!firstUser && config.signup === 'invite' && !invite) throw forbidden('Sign-up on this server needs an invite link');
    if (one('SELECT 1 FROM users WHERE username = ?', b.username)) throw conflict('That username is taken');
    if (b.email && one('SELECT 1 FROM users WHERE email = ?', b.email)) throw conflict('An account with that email already exists');
    // The client normally sends its derived auth key with the salt it used. Without WebCrypto it sends the
    // real password and asks the server to derive it (serverKdf); old clients send neither (legacy hash).
    let salt = b.kdfSalt ?? null, iters = b.kdfIters ?? (salt ? KDF_ITERS : null), secret = b.password;
    if (b.serverKdf) { salt = newKdfSalt(); iters = KDF_ITERS; secret = await deriveAuthKey(b.password, salt, iters); }
    const hash = await hashPassword(secret);
    const id = tx(() => {
      const { id } = run('INSERT INTO users (email, username, display_name, password_hash, kdf_salt, kdf_iters, is_admin, created_at) VALUES (?,?,?,?,?,?,?,?)',
        b.email || null, b.username, b.displayName, hash, salt, iters, firstUser ? 1 : 0, now());
      if (invite) acceptInviteCode(invite.code, id);
      return id;
    });
    const token = createSession(id, req.headers['user-agent']);
    setSessionCookie(reply, token);
    return { token, user: getMe(id), orgs: userOrgs(id), joinRequests: myJoinRequests(id) };
  });

  // Step 1 of signing in: which salt to stretch the password with.
  app.post('/api/auth/prelogin', { config: { rateLimit: { max: 40, timeWindow: '10 minutes' } } }, async (req) => {
    const b = parse(z.object({ login: z.string().trim().min(1).max(200) }), req.body);
    const u = one<{ kdf_salt: string | null; kdf_iters: number | null }>('SELECT kdf_salt, kdf_iters FROM users WHERE (username = ? OR email = ?) AND is_bot = 0', b.login, b.login);
    if (!u) return { salt: fakeSalt(b.login), iters: KDF_ITERS };
    return u.kdf_salt ? { salt: u.kdf_salt, iters: u.kdf_iters ?? KDF_ITERS } : { salt: null, iters: KDF_ITERS };
  });

  app.post('/api/auth/login', { config: { rateLimit: { max: 20, timeWindow: '10 minutes' } } }, async (req, reply) => {
    const b = parse(z.object({
      login: z.string().trim().min(1), password: z.string().min(1).max(200), serverKdf: z.boolean().optional(),
      upgrade: z.object({ salt: z.string().max(64), iters: z.number().int().min(100_000).max(10_000_000), authKey: z.string().min(20).max(100) }).optional(),
      code: z.string().trim().max(20).optional(),
    }), req.body);
    const u = one<{ id: number; password_hash: string; disabled: number; kdf_salt: string | null; kdf_iters: number | null; totp_enabled: number }>(
      'SELECT id, password_hash, disabled, kdf_salt, kdf_iters, totp_enabled FROM users WHERE (username = ? OR email = ?) AND is_bot = 0', b.login, b.login);
    let secret = b.password;
    if (u?.kdf_salt && b.serverKdf) secret = await deriveAuthKey(b.password, u.kdf_salt, u.kdf_iters ?? KDF_ITERS);
    const ok = await verifyPassword(secret, u?.password_hash ?? 'scrypt$32768$AAAA$AAAA');
    if (!u || !ok) throw unauthorized('Wrong username or password');
    if (u.disabled) throw forbidden('This account has been disabled');
    if (u.totp_enabled) {
      if (!b.code) { reply.code(401); return { error: 'Enter the code from your authenticator app', twoFactor: true }; }
      if (!checkSecondFactor(u.id, b.code)) { reply.code(401); return { error: 'That code didn’t work. Try the newest one, or a recovery code.', twoFactor: true }; }
    }
    // An account from before client-side key derivation: switch it over now that we've checked the real password.
    if (!u.kdf_salt && b.upgrade) {
      run('UPDATE users SET password_hash = ?, kdf_salt = ?, kdf_iters = ? WHERE id = ?', await hashPassword(b.upgrade.authKey), b.upgrade.salt, b.upgrade.iters, u.id);
    }
    const token = createSession(u.id, req.headers['user-agent']);
    setSessionCookie(reply, token);
    return { token, user: getMe(u.id), orgs: userOrgs(u.id) };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const t = req.cookies[SESSION_COOKIE] ?? (req.headers.authorization ?? '').replace(/^Bearer /, '');
    if (t) destroySession(t);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  // Everything the client needs to boot.
  app.get('/api/bootstrap', { preHandler: requireAuth }, async (req) => {
    const me = getMe(req.user.id);
    const orgs = userOrgs(req.user.id);
    const online = new Set(onlineUserIds());
    const peers = all<{ user_id: number }>('SELECT DISTINCT b.user_id FROM org_members a JOIN org_members b ON a.org_id = b.org_id WHERE a.user_id = ?', req.user.id);
    return { user: me, orgs, joinRequests: myJoinRequests(req.user.id), online: peers.map((p) => p.user_id).filter((id) => online.has(id)), huddles: activeHuddlesFor(req.user.id) };
  });
}
