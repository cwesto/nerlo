import type { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import { slugify } from '@hearth/shared';
import { all, one, run, now, tx } from '../db.ts';
import { requireAuth, requireOrg } from '../auth.ts';
import { orgUsers, toOrg, getUser, toUser } from '../model.ts';
import { parse, z, idParam, color } from '../validate.ts';
import { bad, conflict, forbidden, notFound } from '../errors.ts';
import { emitTo, disconnectUser } from '../realtime.ts';

const ORG_COLORS = ['#c2410c', '#0f766e', '#4338ca', '#a21caf', '#15803d', '#b45309', '#0369a1', '#be123c'];

function uniqueSlug(name: string) {
  const base = slugify(name) || 'org';
  let slug = base;
  for (let i = 2; one('SELECT 1 FROM orgs WHERE slug = ?', slug); i++) slug = `${base}-${i}`;
  return slug;
}

const orgMemberIds = (orgId: number) => all<{ user_id: number }>('SELECT user_id FROM org_members WHERE org_id = ?', orgId).map((r) => r.user_id);

export function addOrgMember(orgId: number, userId: number, role = 'member') {
  tx(() => {
    run('INSERT OR IGNORE INTO org_members (org_id, user_id, role, position, joined_at) VALUES (?,?,?,?,?)', orgId, userId, role, 999, now());
    for (const c of all<{ id: number; last_message_id: number }>('SELECT id, last_message_id FROM channels WHERE org_id = ? AND is_default = 1 AND archived = 0', orgId)) {
      run('INSERT OR IGNORE INTO channel_members (channel_id, user_id, last_read_id, joined_at) VALUES (?,?,?,?)', c.id, userId, Math.max(0, c.last_message_id - 20), now());
    }
    run('DELETE FROM user_invites WHERE org_id = ? AND user_id = ?', orgId, userId);
  });
  emitTo(orgMemberIds(orgId), 'org:update', { orgId });
}

export function inviteByCode(code: string) {
  const inv = one<{ code: string; org_id: number; max_uses: number | null; uses: number; expires_at: number | null; revoked: number }>(
    'SELECT * FROM invites WHERE code = ?', code.trim().replace(/^.*\/invite\//, ''));
  if (!inv || inv.revoked) return null;
  if (inv.expires_at && inv.expires_at < now()) return null;
  if (inv.max_uses && inv.uses >= inv.max_uses) return null;
  return inv;
}

export function acceptInviteCode(code: string, userId: number) {
  const inv = inviteByCode(code);
  if (!inv) throw bad('That invite link is invalid or has expired');
  if (one('SELECT 1 FROM org_members WHERE org_id = ? AND user_id = ?', inv.org_id, userId)) return inv.org_id;
  run('UPDATE invites SET uses = uses + 1 WHERE code = ?', inv.code);
  addOrgMember(inv.org_id, userId);
  return inv.org_id;
}

export function createOrg(name: string, userId: number, colorHex?: string) {
  return tx(() => {
    const t = now();
    const c = colorHex ?? ORG_COLORS[Math.floor(Math.random() * ORG_COLORS.length)];
    const { id } = run('INSERT INTO orgs (name, slug, color, created_by, created_at) VALUES (?,?,?,?,?)', name, uniqueSlug(name), c, userId, t);
    run('INSERT INTO org_members (org_id, user_id, role, position, joined_at) VALUES (?,?,?,?,?)', id, userId, 'owner', 999, t);
    for (const [n, topic] of [['general', 'Announcements and conversation for everyone'], ['random', 'Everything else']]) {
      const ch = run('INSERT INTO channels (org_id, kind, name, topic, created_by, created_at, is_default) VALUES (?,?,?,?,?,?,1)', id, 'channel', n, topic, userId, t);
      run('INSERT INTO channel_members (channel_id, user_id, joined_at) VALUES (?,?,?)', ch.id, userId, t);
    }
    return id;
  });
}

export default async function (app: FastifyInstance) {
  // Public invite preview (so the sign-up page can show which org you're joining).
  app.get('/api/invites/:code', async (req) => {
    const inv = inviteByCode((req.params as any).code);
    if (!inv) throw notFound('That invite link is invalid or has expired');
    const o = one('SELECT id, name, color, icon_url FROM orgs WHERE id = ?', inv.org_id);
    const members = one<{ n: number }>('SELECT COUNT(*) n FROM org_members WHERE org_id = ?', inv.org_id)!.n;
    return { code: inv.code, org: { id: o.id, name: o.name, color: o.color, iconUrl: o.icon_url, members } };
  });

  app.register(async (app) => {
    app.addHook('preHandler', requireAuth);

    app.post('/api/invites/:code/accept', async (req) => {
      const orgId = acceptInviteCode((req.params as any).code, req.user.id);
      return toOrg({ ...one('SELECT * FROM orgs WHERE id = ?', orgId), role: one('SELECT role FROM org_members WHERE org_id = ? AND user_id = ?', orgId, req.user.id).role });
    });

    app.post('/api/orgs', async (req) => {
      const b = parse(z.object({ name: z.string().trim().min(1).max(64), color: color.optional() }), req.body);
      const id = createOrg(b.name, req.user.id, b.color);
      return toOrg({ ...one('SELECT * FROM orgs WHERE id = ?', id), role: 'owner' });
    });

    app.get('/api/orgs/:id', async (req) => {
      const { id } = parse(idParam, req.params);
      const role = requireOrg(id, req.user.id);
      return { org: toOrg({ ...one('SELECT * FROM orgs WHERE id = ?', id), role }), members: orgUsers(id) };
    });

    app.patch('/api/orgs/:id', async (req) => {
      const { id } = parse(idParam, req.params);
      requireOrg(id, req.user.id, 'admin');
      const b = parse(z.object({ name: z.string().trim().min(1).max(64).optional(), color: color.optional(), iconUrl: z.string().max(500).nullable().optional() }), req.body);
      if (b.iconUrl && !b.iconUrl.startsWith('/files/')) throw bad('Upload an image for the icon');
      if (b.name) run('UPDATE orgs SET name = ? WHERE id = ?', b.name, id);
      if (b.color) run('UPDATE orgs SET color = ? WHERE id = ?', b.color, id);
      if (b.iconUrl !== undefined) run('UPDATE orgs SET icon_url = ? WHERE id = ?', b.iconUrl, id);
      emitTo(orgMemberIds(id), 'org:update', { orgId: id });
      return { ok: true };
    });

    app.delete('/api/orgs/:id', async (req) => {
      const { id } = parse(idParam, req.params);
      requireOrg(id, req.user.id, 'owner');
      const members = orgMemberIds(id);
      run('DELETE FROM orgs WHERE id = ?', id);
      emitTo(members, 'org:remove', { orgId: id });
      return { ok: true };
    });

    app.patch('/api/orgs/:id/members/:userId', async (req) => {
      const { id } = parse(idParam, req.params);
      const userId = Number((req.params as any).userId);
      const myRole = requireOrg(id, req.user.id, 'admin');
      const b = parse(z.object({ role: z.enum(['owner', 'admin', 'member']) }), req.body);
      const target = one<{ role: string }>('SELECT role FROM org_members WHERE org_id = ? AND user_id = ?', id, userId);
      if (!target) throw notFound('Member not found');
      if ((b.role === 'owner' || target.role === 'owner') && myRole !== 'owner') throw forbidden('Only owners can change ownership');
      if (target.role === 'owner' && b.role !== 'owner' && one<{ n: number }>("SELECT COUNT(*) n FROM org_members WHERE org_id = ? AND role = 'owner'", id)!.n <= 1)
        throw bad('An organization needs at least one owner');
      run('UPDATE org_members SET role = ? WHERE org_id = ? AND user_id = ?', b.role, id, userId);
      emitTo(orgMemberIds(id), 'org:update', { orgId: id });
      return { ok: true };
    });

    // Remove a member, or leave (userId = me).
    app.delete('/api/orgs/:id/members/:userId', async (req) => {
      const { id } = parse(idParam, req.params);
      const userId = Number((req.params as any).userId);
      const myRole = requireOrg(id, req.user.id);
      const target = one<{ role: string }>('SELECT role FROM org_members WHERE org_id = ? AND user_id = ?', id, userId);
      if (!target) throw notFound('Member not found');
      if (userId !== req.user.id) {
        if (myRole === 'member') throw forbidden();
        if (target.role === 'owner' && myRole !== 'owner') throw forbidden('Only owners can remove owners');
      }
      if (target.role === 'owner' && one<{ n: number }>("SELECT COUNT(*) n FROM org_members WHERE org_id = ? AND role = 'owner'", id)!.n <= 1)
        throw bad('Make someone else an owner first');
      tx(() => {
        run('DELETE FROM org_members WHERE org_id = ? AND user_id = ?', id, userId);
        run('DELETE FROM channel_members WHERE user_id = ? AND channel_id IN (SELECT id FROM channels WHERE org_id = ? AND kind = ?)', userId, id, 'channel');
        run('DELETE FROM group_members WHERE user_id = ? AND group_id IN (SELECT id FROM groups WHERE org_id = ?)', userId, id);
      });
      emitTo([userId], 'org:remove', { orgId: id });
      emitTo(orgMemberIds(id), 'org:update', { orgId: id });
      return { ok: true };
    });

    // Invite links
    app.get('/api/orgs/:id/invites', async (req) => {
      const { id } = parse(idParam, req.params);
      requireOrg(id, req.user.id, 'admin');
      const links = all('SELECT * FROM invites WHERE org_id = ? AND revoked = 0 ORDER BY created_at DESC', id)
        .filter((i) => (!i.expires_at || i.expires_at > now()) && (!i.max_uses || i.uses < i.max_uses))
        .map((i) => ({ code: i.code, orgId: i.org_id, uses: i.uses, maxUses: i.max_uses, expiresAt: i.expires_at, createdAt: i.created_at, email: null }));
      const pending = all(`SELECT i.id, i.created_at, u.id uid, u.username, u.display_name, u.avatar_url, u.is_bot, u.status_text, u.status_emoji
        FROM user_invites i JOIN users u ON u.id = i.user_id WHERE i.org_id = ? ORDER BY i.created_at DESC`, id)
        .map((r) => ({ id: r.id, createdAt: r.created_at, user: toUser({ ...r, id: r.uid }) }));
      return { links, pending };
    });

    app.post('/api/orgs/:id/invites', async (req) => {
      const { id } = parse(idParam, req.params);
      requireOrg(id, req.user.id, 'admin');
      const b = parse(z.object({ maxUses: z.number().int().positive().max(1000).nullable().optional(), expiresInDays: z.number().positive().max(365).nullable().optional() }), req.body);
      const code = randomBytes(9).toString('base64url');
      run('INSERT INTO invites (code, org_id, created_by, max_uses, expires_at, created_at) VALUES (?,?,?,?,?,?)',
        code, id, req.user.id, b.maxUses ?? null, b.expiresInDays ? now() + b.expiresInDays * 864e5 : null, now());
      return { code };
    });

    app.delete('/api/orgs/:id/invites/:code', async (req) => {
      const { id } = parse(idParam, req.params);
      requireOrg(id, req.user.id, 'admin');
      run('UPDATE invites SET revoked = 1 WHERE org_id = ? AND code = ?', id, (req.params as any).code);
      return { ok: true };
    });

    // Invite a person on this server by username: they get an in-app invite to accept.
    app.post('/api/orgs/:id/invite-user', async (req) => {
      const { id } = parse(idParam, req.params);
      requireOrg(id, req.user.id, 'admin');
      const b = parse(z.object({ username: z.string().trim().min(1).max(64) }), req.body);
      const u = one<{ id: number }>('SELECT id FROM users WHERE username = ? AND is_bot = 0 AND disabled = 0', b.username.replace(/^@/, ''));
      if (!u) throw notFound(`Nobody on this server is called @${b.username.replace(/^@/, '')}`);
      if (one('SELECT 1 FROM org_members WHERE org_id = ? AND user_id = ?', id, u.id)) throw conflict('They are already a member');
      const { id: inviteId } = run('INSERT OR IGNORE INTO user_invites (org_id, user_id, invited_by, created_at) VALUES (?,?,?,?)', id, u.id, req.user.id, now());
      const org = one('SELECT name, color FROM orgs WHERE id = ?', id);
      if (inviteId) emitTo([u.id], 'invite:new', { id: inviteId, orgId: id, orgName: org.name, orgColor: org.color, invitedBy: getUser(req.user.id)!, createdAt: now() });
      return { ok: true };
    });

    app.delete('/api/orgs/:id/user-invites/:inviteId', async (req) => {
      const { id } = parse(idParam, req.params);
      requireOrg(id, req.user.id, 'admin');
      run('DELETE FROM user_invites WHERE org_id = ? AND id = ?', id, Number((req.params as any).inviteId));
      return { ok: true };
    });
  });
}

export { disconnectUser };
