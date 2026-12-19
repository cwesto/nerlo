import type { FastifyInstance } from 'fastify';
import { DEFAULT_PREFS } from '@hearth/shared';
import { all, one, run, now, tx } from '../db.ts';
import { requireAuth, hashPassword, verifyPassword, createSession, setSessionCookie } from '../auth.ts';
import { getMe, getUser, toUser, orgFor, USER_COLS } from '../model.ts';
import { BRAND } from '@hearth/shared';
import { deriveAuthKey, KDF_ITERS, newKdfSalt } from '../kdf.ts';
import { newRecoveryCodes, hashRecoveryCode, newTotpSecret, otpauthUri, verifyTotp } from '../totp.ts';
import { checkSecondFactor, disableTwoFactor, recoveryCodesLeft } from '../twofactor.ts';
import { openText, sealText } from '../seal.ts';

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const dndSchedule = z.object({ enabled: z.boolean(), start: hhmm, end: hhmm, days: z.array(z.number().int().min(0).max(6)).max(7) });
import { parse, z, username } from '../validate.ts';
import { bad, conflict, notFound } from '../errors.ts';
import { emitTo } from '../realtime.ts';
import { createHash } from 'node:crypto';

function notifyPeers(userId: number) {
  const peers = all<{ user_id: number }>('SELECT DISTINCT b.user_id FROM org_members a JOIN org_members b ON a.org_id = b.org_id WHERE a.user_id = ?', userId).map((r) => r.user_id);
  emitTo(new Set([...peers, userId]), 'user:update', getUser(userId)!);
}

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireAuth);

  app.patch('/api/me', async (req) => {
    const b = parse(z.object({
      displayName: z.string().trim().min(1).max(64).optional(),
      username: username.optional(),
      email: z.string().trim().email().max(200).optional().or(z.literal('')),
      statusText: z.string().trim().max(100).nullable().optional(),
      statusEmoji: z.string().trim().max(64).nullable().optional(),
      statusExpiresAt: z.number().int().nullable().optional(),
      avatarUrl: z.string().max(500).nullable().optional(),
    }), req.body);
    if (b.username && one('SELECT 1 FROM users WHERE username = ? AND id != ?', b.username, req.user.id)) throw conflict('That username is taken');
    if (b.email && one('SELECT 1 FROM users WHERE email = ? AND id != ?', b.email, req.user.id)) throw conflict('That email is already in use');
    if (b.avatarUrl && !b.avatarUrl.startsWith('/files/')) throw bad('Upload an image for your avatar');
    const map: Record<string, string> = { displayName: 'display_name', username: 'username', email: 'email', statusText: 'status_text', statusEmoji: 'status_emoji', avatarUrl: 'avatar_url', statusExpiresAt: 'status_expires_at' };
    if ((b.statusText === null || b.statusText === '') && b.statusEmoji == null && b.statusExpiresAt === undefined) b.statusExpiresAt = null;
    for (const [k, col] of Object.entries(map)) {
      const v = (b as any)[k];
      if (v !== undefined) run(`UPDATE users SET ${col} = ? WHERE id = ?`, v === '' ? null : v, req.user.id);
    }
    notifyPeers(req.user.id);
    return getMe(req.user.id);
  });

  app.put('/api/me/prefs', async (req) => {
    const allowed = Object.keys(DEFAULT_PREFS);
    const cur = getMe(req.user.id).prefs as any;
    for (const [k, v] of Object.entries((req.body ?? {}) as object)) {
      if (!allowed.includes(k) || typeof v !== typeof (DEFAULT_PREFS as any)[k]) continue;
      if (k === 'dndSchedule') {
        const r = dndSchedule.safeParse(v);
        if (r.success) cur[k] = r.data;
      } else if (k === 'timezone') {
        if (typeof v === 'string' && v.length < 64) cur[k] = v;
      } else if (k === 'skinTone') {
        if (Number.isInteger(v) && v >= 0 && v <= 5) cur[k] = v;
      } else cur[k] = v;
    }
    run('UPDATE users SET prefs = ? WHERE id = ?', JSON.stringify(cur), req.user.id);
    return cur;
  });

  // Change password. Clients send derived auth keys (current and next) plus the new salt, and re-wrap their
  // encryption-key backup with the new enc key in the same request so the two can't get out of step.
  app.post('/api/me/password', async (req, reply) => {
    const b = parse(z.object({
      current: z.string().max(200), next: z.string().min(8, 'Password must be at least 8 characters').max(200),
      kdfSalt: z.string().max(64).optional(), kdfIters: z.number().int().min(100_000).max(10_000_000).optional(),
      serverKdf: z.boolean().optional(), e2eeBackup: z.string().max(20_000).optional(),
    }), req.body);
    const u = one<{ password_hash: string; kdf_salt: string | null; kdf_iters: number | null }>('SELECT password_hash, kdf_salt, kdf_iters FROM users WHERE id = ?', req.user.id)!;
    let cur = b.current, next = b.next, salt = b.kdfSalt ?? null, iters = b.kdfIters ?? (salt ? KDF_ITERS : null);
    if (b.serverKdf) {
      if (u.kdf_salt) cur = await deriveAuthKey(b.current, u.kdf_salt, u.kdf_iters ?? KDF_ITERS);
      salt = newKdfSalt(); iters = KDF_ITERS; next = await deriveAuthKey(b.next, salt, iters);
    }
    if (!(await verifyPassword(cur, u.password_hash))) throw bad('Current password is wrong');
    run('UPDATE users SET password_hash = ?, kdf_salt = ?, kdf_iters = ? WHERE id = ?', await hashPassword(next), salt, iters, req.user.id);
    if (b.e2eeBackup) run('UPDATE users SET e2ee_backup = ? WHERE id = ?', b.e2eeBackup, req.user.id);
    run('DELETE FROM sessions WHERE user_id = ?', req.user.id);
    const token = createSession(req.user.id, req.headers['user-agent']);
    setSessionCookie(reply, token);
    return { ok: true, token };
  });

  app.get('/api/me/sessions', async (req) => {
    const cur = createHash('sha256').update(req.token).digest('hex');
    return all('SELECT token_hash, user_agent, created_at, last_seen FROM sessions WHERE user_id = ? ORDER BY last_seen DESC', req.user.id)
      .map((s) => ({ id: s.token_hash.slice(0, 16), userAgent: s.user_agent, createdAt: s.created_at, lastSeen: s.last_seen, current: s.token_hash === cur }));
  });

  app.delete('/api/me/sessions/others', async (req) => {
    const cur = createHash('sha256').update(req.token).digest('hex');
    run('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?', req.user.id, cur);
    return { ok: true };
  });

  // Device tokens for mobile push. A token belongs to one account at a time (the last one signed in on the device).
  app.post('/api/me/push-tokens', async (req) => {
    const b = parse(z.object({ token: z.string().regex(/^[0-9a-fA-F]{32,200}$/), platform: z.enum(['ios']) }), req.body);
    run('INSERT INTO push_tokens (token, user_id, platform, created_at) VALUES (?,?,?,?) ON CONFLICT(token) DO UPDATE SET user_id = excluded.user_id, created_at = excluded.created_at',
      b.token.toLowerCase(), req.user.id, b.platform, now());
    return { ok: true };
  });

  app.delete('/api/me/push-tokens/:token', async (req) => {
    run('DELETE FROM push_tokens WHERE token = ? AND user_id = ?', String((req.params as any).token).toLowerCase(), req.user.id);
    return { ok: true };
  });

  app.put('/api/me/org-order', async (req) => {
    const b = parse(z.object({ orgIds: z.array(z.number().int()).max(200) }), req.body);
    tx(() => b.orgIds.forEach((id, i) => run('UPDATE org_members SET position = ? WHERE org_id = ? AND user_id = ?', i, id, req.user.id)));
    return { ok: true };
  });

  // In-app invites addressed to me.
  app.get('/api/me/invites', async (req) => {
    return all(`SELECT i.id, i.org_id, i.created_at, o.name org_name, o.color org_color, u.id uid, u.username, u.display_name, u.avatar_url, u.status_text, u.status_emoji, u.is_bot
      FROM user_invites i JOIN orgs o ON o.id = i.org_id LEFT JOIN users u ON u.id = i.invited_by WHERE i.user_id = ? ORDER BY i.created_at DESC`, req.user.id)
      .map((r) => ({ id: r.id, orgId: r.org_id, orgName: r.org_name, orgColor: r.org_color, createdAt: r.created_at, invitedBy: toUser({ ...r, id: r.uid }) }));
  });

  app.post('/api/me/invites/:id/:action', async (req) => {
    const { id, action } = req.params as { id: string; action: string };
    const inv = one<{ org_id: number }>('SELECT org_id FROM user_invites WHERE id = ? AND user_id = ?', Number(id), req.user.id);
    if (!inv) throw notFound('Invite not found');
    run('DELETE FROM user_invites WHERE id = ?', Number(id));
    if (action === 'accept') {
      const { addOrgMember } = await import('./orgs.ts');
      addOrgMember(inv.org_id, req.user.id);
      return { ok: true, org: orgFor(inv.org_id, req.user.id) };
    }
    return { ok: true };
  });

  // Join requests of mine still waiting for an admin.
  app.get('/api/me/join-requests', async (req) => {
    const { myJoinRequests } = await import('./orgs.ts');
    return myJoinRequests(req.user.id);
  });

  app.delete('/api/me/join-requests/:id', async (req) => {
    run('DELETE FROM join_requests WHERE id = ? AND user_id = ?', Number((req.params as any).id), req.user.id);
    return { ok: true };
  });

  // Switch an older account to client-side key derivation (needed to unlock encrypted messages).
  app.post('/api/me/kdf-upgrade', async (req) => {
    const b = parse(z.object({ current: z.string().max(200), salt: z.string().max(64), iters: z.number().int().min(100_000).max(10_000_000), authKey: z.string().min(20).max(100) }), req.body);
    const u = one<{ password_hash: string; kdf_salt: string | null }>('SELECT password_hash, kdf_salt FROM users WHERE id = ?', req.user.id)!;
    if (u.kdf_salt) return { ok: true, salt: u.kdf_salt };
    if (!(await verifyPassword(b.current, u.password_hash))) throw bad('Wrong password');
    run('UPDATE users SET password_hash = ?, kdf_salt = ?, kdf_iters = ? WHERE id = ?', await hashPassword(b.authKey), b.salt, b.iters, req.user.id);
    return { ok: true, salt: b.salt };
  });

  // Check a password (as a derived auth key) without signing in again, e.g. before unlocking encryption keys.
  app.post('/api/me/verify-password', { config: { rateLimit: { max: 10, timeWindow: '10 minutes' } } }, async (req) => {
    const b = parse(z.object({ password: z.string().max(200) }), req.body);
    const u = one<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = ?', req.user.id)!;
    if (!(await verifyPassword(b.password, u.password_hash))) throw bad('Wrong password');
    return { ok: true };
  });

  app.get('/api/me/kdf', async (req) => {
    const u = one<{ kdf_salt: string | null; kdf_iters: number | null }>('SELECT kdf_salt, kdf_iters FROM users WHERE id = ?', req.user.id)!;
    return { salt: u.kdf_salt, iters: u.kdf_iters ?? KDF_ITERS };
  });

  // ---- two-factor sign-in ----
  app.post('/api/me/2fa/setup', async (req) => {
    const u = one<{ totp_enabled: number; username: string }>('SELECT totp_enabled, username FROM users WHERE id = ?', req.user.id)!;
    if (u.totp_enabled) throw bad('Two-factor sign-in is already on');
    const secret = newTotpSecret();
    run('UPDATE users SET totp_secret = ?, totp_last_step = 0 WHERE id = ?', sealText(secret), req.user.id);
    return { secret, uri: otpauthUri(secret, u.username, BRAND.name) };
  });

  app.post('/api/me/2fa/enable', async (req) => {
    const b = parse(z.object({ code: z.string().trim().max(20) }), req.body);
    const u = one<{ totp_secret: string | null; totp_enabled: number }>('SELECT totp_secret, totp_enabled FROM users WHERE id = ?', req.user.id)!;
    if (u.totp_enabled) throw bad('Two-factor sign-in is already on');
    if (!u.totp_secret) throw bad('Start setup first');
    const step = verifyTotp(openText(u.totp_secret), b.code);
    if (step === null) throw bad('That code didn’t match. Check your phone’s clock and try the newest code.');
    const codes = newRecoveryCodes();
    tx(() => {
      run('UPDATE users SET totp_enabled = 1, totp_last_step = ? WHERE id = ?', step, req.user.id);
      run('DELETE FROM recovery_codes WHERE user_id = ?', req.user.id);
      for (const c of codes) run('INSERT INTO recovery_codes (user_id, code_hash) VALUES (?,?)', req.user.id, hashRecoveryCode(c));
    });
    return { recoveryCodes: codes };
  });

  app.post('/api/me/2fa/disable', async (req) => {
    const b = parse(z.object({ code: z.string().trim().max(20) }), req.body);
    if (!checkSecondFactor(req.user.id, b.code)) throw bad('That code didn’t work');
    disableTwoFactor(req.user.id);
    return { ok: true };
  });

  app.post('/api/me/2fa/recovery-codes', async (req) => {
    const b = parse(z.object({ code: z.string().trim().max(20) }), req.body);
    if (!checkSecondFactor(req.user.id, b.code)) throw bad('That code didn’t work');
    const codes = newRecoveryCodes();
    tx(() => {
      run('DELETE FROM recovery_codes WHERE user_id = ?', req.user.id);
      for (const c of codes) run('INSERT INTO recovery_codes (user_id, code_hash) VALUES (?,?)', req.user.id, hashRecoveryCode(c));
    });
    return { recoveryCodes: codes };
  });

  app.get('/api/me/2fa', async (req) => {
    const u = one<{ totp_enabled: number }>('SELECT totp_enabled FROM users WHERE id = ?', req.user.id)!;
    return { enabled: !!u.totp_enabled, recoveryCodesLeft: recoveryCodesLeft(req.user.id) };
  });

  // ---- pause notifications ----
  app.put('/api/me/dnd', async (req) => {
    const b = parse(z.object({ until: z.number().int().nullable() }), req.body);
    run('UPDATE users SET dnd_until = ? WHERE id = ?', b.until && b.until > Date.now() ? b.until : null, req.user.id);
    notifyPeers(req.user.id);
    return getMe(req.user.id);
  });

  // Find people on this server (for DMs and in-app invites).
  app.get('/api/users/search', async (req) => {
    const q = String((req.query as any).q ?? '').trim().replace(/^@/, '');
    if (!q) return [];
    return all(`SELECT ${USER_COLS} FROM users u
      WHERE u.disabled = 0 AND u.is_bot = 0 AND (u.username LIKE ? OR u.display_name LIKE ?) ORDER BY (u.username = ?) DESC, u.username LIMIT 10`, q + '%', '%' + q + '%', q).map(toUser);
  });
}
