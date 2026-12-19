// End-to-end encryption for DMs. The server stores and relays keys and ciphertext; it can't read either:
//  - user_keys: each person's public keys (X25519 for key agreement, Ed25519 for signatures)
//  - users.e2ee_backup: their private keys, encrypted on their device with a key
//    derived from their password, which the server never receives
//  - channel_keys: each conversation's key, wrapped separately for every member's public key
import type { FastifyInstance } from 'fastify';
import type { PublicKeys } from '@hearth/shared';
import { all, one, run, now, tx } from '../db.ts';
import { requireAuth } from '../auth.ts';
import { assertCanRead, channelMemberIds, getChannelRow } from '../model.ts';
import { parse, z, idParam } from '../validate.ts';
import { bad, forbidden, notFound } from '../errors.ts';
import { emitTo } from '../realtime.ts';
import { e2eeCapable, emitChannelUpdate, postMessage } from '../messaging.ts';

const b64 = z.string().max(200).regex(/^[A-Za-z0-9+/=_-]+$/);
const blob = z.string().max(20_000);

const toKeys = (r: any): PublicKeys => ({ id: r.id, userId: r.user_id, x25519: r.x25519, ed25519: r.ed25519, active: !!r.active, createdAt: r.created_at });

/** People who share an org with the user. */
function peersOf(userId: number): number[] {
  return all<{ user_id: number }>('SELECT DISTINCT b.user_id FROM org_members a JOIN org_members b ON a.org_id = b.org_id WHERE a.user_id = ?', userId).map((r) => r.user_id);
}
const sharesOrg = (a: number, b: number) => a === b || !!one('SELECT 1 FROM org_members x JOIN org_members y ON x.org_id = y.org_id WHERE x.user_id = ? AND y.user_id = ?', a, b);

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireAuth);

  // My encrypted key backups (decrypted on the device).
  app.get('/api/me/keys', async (req) => {
    const u = one<{ e2ee_backup: string | null }>('SELECT e2ee_backup FROM users WHERE id = ?', req.user.id)!;
    const k = one('SELECT * FROM user_keys WHERE user_id = ? AND active = 1', req.user.id);
    return { keys: k ? toKeys(k) : null, backup: u.e2ee_backup };
  });

  // Publish new keys (first setup, or a reset that gives up access to older encrypted messages).
  app.put('/api/me/keys', async (req) => {
    const b = parse(z.object({ x25519: b64, ed25519: b64, backup: blob }), req.body);
    const id = tx(() => {
      run('UPDATE user_keys SET active = 0 WHERE user_id = ?', req.user.id);
      const { id } = run('INSERT INTO user_keys (user_id, x25519, ed25519, active, created_at) VALUES (?,?,?,1,?)', req.user.id, b.x25519, b.ed25519, now());
      run('UPDATE users SET e2ee_backup = ? WHERE id = ?', b.backup, req.user.id);
      return id;
    });
    emitTo(peersOf(req.user.id), 'user:keys', { userId: req.user.id });
    return toKeys(one('SELECT * FROM user_keys WHERE id = ?', id));
  });


  // Public keys: active keys for users, or specific (possibly retired) keys by id for checking old signatures.
  app.get('/api/keys', async (req) => {
    const q = parse(z.object({ userIds: z.string().max(2000).optional(), ids: z.string().max(2000).optional() }), req.query);
    const nums = (s?: string) => (s ?? '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 200);
    const rows = [
      ...nums(q.userIds).flatMap((u) => all('SELECT * FROM user_keys WHERE user_id = ? AND active = 1', u)),
      ...nums(q.ids).flatMap((id) => all('SELECT * FROM user_keys WHERE id = ?', id)),
    ];
    return rows.filter((r) => sharesOrg(req.user.id, r.user_id)).map(toKeys);
  });

  // Everything a member needs to read and write in an encrypted conversation.
  app.get('/api/channels/:id/e2ee', async (req) => {
    const { id } = parse(idParam, req.params);
    const c = assertCanRead(id, req.user.id);
    const members = channelMemberIds(c.id).map((userId) => {
      const k = one('SELECT * FROM user_keys WHERE user_id = ? AND active = 1', userId);
      return { userId, keys: k ? toKeys(k) : null };
    });
    const mine = all<{ key_id: string; wrapped: string; user_key_id: number; created_by: number; created_at: number }>(
      'SELECT key_id, wrapped, user_key_id, created_by, created_at FROM channel_keys WHERE channel_id = ? AND user_id = ? ORDER BY created_at', c.id, req.user.id)
      .map((k) => ({ keyId: k.key_id, wrapped: k.wrapped, userKeyId: k.user_key_id, createdBy: k.created_by, createdAt: k.created_at }));
    const latestRow = one<{ key_id: string }>('SELECT key_id FROM channel_keys WHERE channel_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1', c.id);
    const latest = latestRow ? {
      keyId: latestRow.key_id,
      recipients: Object.fromEntries(all<{ user_id: number; user_key_id: number }>('SELECT user_id, user_key_id FROM channel_keys WHERE channel_id = ? AND key_id = ?', c.id, latestRow.key_id).map((r) => [r.user_id, r.user_key_id])),
    } : null;
    return { capable: e2eeCapable(c), enabled: !!c.e2ee, members, keys: mine, latest };
  });

  // Add a new conversation key, wrapped for exactly the current members' active keys.
  app.post('/api/channels/:id/e2ee/keys', async (req) => {
    const { id } = parse(idParam, req.params);
    const c = assertCanRead(id, req.user.id);
    if (!e2eeCapable(c)) throw bad('Only direct messages between people can be end-to-end encrypted');
    const b = parse(z.object({
      keyId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
      recipients: z.array(z.object({ userId: z.number().int(), userKeyId: z.number().int(), wrapped: z.string().max(1000) })).min(1).max(20),
    }), req.body);
    const memberIds = channelMemberIds(c.id);
    if (!memberIds.includes(req.user.id)) throw forbidden();
    const given = new Map(b.recipients.map((r) => [r.userId, r]));
    if (given.size !== memberIds.length || memberIds.some((m) => !given.has(m))) throw bad('Wrap the key for every member of the conversation');
    for (const m of memberIds) {
      const active = one<{ id: number }>('SELECT id FROM user_keys WHERE user_id = ? AND active = 1', m);
      if (!active || active.id !== given.get(m)!.userKeyId) throw bad('Someone’s keys changed. Refresh and try again.');
    }
    if (one('SELECT 1 FROM channel_keys WHERE channel_id = ? AND key_id = ?', c.id, b.keyId)) throw bad('Key already exists');
    const t = now();
    const first = !c.e2ee;
    tx(() => {
      for (const r of b.recipients) run('INSERT INTO channel_keys (channel_id, key_id, user_id, user_key_id, wrapped, created_by, created_at) VALUES (?,?,?,?,?,?,?)',
        c.id, b.keyId, r.userId, r.userKeyId, r.wrapped, req.user.id, t);
      if (first) run('UPDATE channels SET e2ee = 1 WHERE id = ?', c.id);
    });
    emitTo(memberIds, 'channel:keys', { channelId: c.id });
    if (first) {
      postMessage({ channel: getChannelRow(c.id), userId: req.user.id, body: '', system: { type: 'e2ee-on', by: req.user.id }, skipUnfurl: true });
      emitChannelUpdate(c.id);
    }
    return { ok: true };
  });

  void notFound;
}
