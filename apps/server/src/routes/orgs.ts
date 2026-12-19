import type { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import { slugify, ADMIN_PERMISSIONS, DEFAULT_ADMIN_PERMISSIONS, type AdminPermission, type JoinRequest } from '@hearth/shared';
import { all, one, run, now, tx } from '../db.ts';
import { requireAuth, requireOrg, requirePermission, membership, parsePermissions } from '../auth.ts';
import { orgUsers, orgFor, getUser, toUser, USER_COLS } from '../model.ts';
import { config } from '../config.ts';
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

/** Owners, plus admins who may approve people. */
const approverIds = (orgId: number) => all<{ user_id: number; role: string; permissions: string }>(
  "SELECT user_id, role, permissions FROM org_members WHERE org_id = ? AND role IN ('owner', 'admin')", orgId)
  .filter((r) => r.role === 'owner' || parsePermissions(r.permissions).includes('members')).map((r) => r.user_id);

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

/**
 * Use an invite link. When the org approves new members, this files a join request instead of
 * adding them (the link's use is counted either way, so a single-use link can't be shared around).
 */
export function acceptInviteCode(code: string, userId: number): { orgId: number; pending: boolean } {
  const inv = inviteByCode(code);
  if (!inv) throw bad('That invite link is invalid or has expired');
  if (one('SELECT 1 FROM org_members WHERE org_id = ? AND user_id = ?', inv.org_id, userId)) return { orgId: inv.org_id, pending: false };
  if (one('SELECT 1 FROM join_requests WHERE org_id = ? AND user_id = ?', inv.org_id, userId)) return { orgId: inv.org_id, pending: true };
  const approval = !!one<{ require_approval: number }>('SELECT require_approval FROM orgs WHERE id = ?', inv.org_id)?.require_approval;
  run('UPDATE invites SET uses = uses + 1 WHERE code = ?', inv.code);
  if (approval) {
    run('INSERT INTO join_requests (org_id, user_id, invite_code, created_at) VALUES (?,?,?,?)', inv.org_id, userId, inv.code, now());
    emitTo(approverIds(inv.org_id), 'join:request', { orgId: inv.org_id });
    return { orgId: inv.org_id, pending: true };
  }
  addOrgMember(inv.org_id, userId);
  return { orgId: inv.org_id, pending: false };
}

export function myJoinRequests(userId: number) {
  return all(`SELECT r.id, r.org_id, r.created_at, o.name, o.color FROM join_requests r JOIN orgs o ON o.id = r.org_id WHERE r.user_id = ? ORDER BY r.created_at DESC`, userId)
    .map((r) => ({ id: r.id, orgId: r.org_id, orgName: r.name, orgColor: r.color, createdAt: r.created_at }));
}

export function createOrg(name: string, userId: number, colorHex?: string) {
  return tx(() => {
    const t = now();
    const c = colorHex ?? ORG_COLORS[Math.floor(Math.random() * ORG_COLORS.length)];
    const { id } = run('INSERT INTO orgs (name, slug, color, created_by, created_at, require_approval) VALUES (?,?,?,?,?,?)', name, uniqueSlug(name), c, userId, t, config.joinApproval ? 1 : 0);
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

    // A pending result means an admin has to approve the request first.
    app.post('/api/invites/:code/accept', async (req) => {
      const r = acceptInviteCode((req.params as any).code, req.user.id);
      if (r.pending) {
        const o = one('SELECT id, name, color FROM orgs WHERE id = ?', r.orgId);
        return { pending: true, org: { id: o.id, name: o.name, color: o.color } };
      }
      return orgFor(r.orgId, req.user.id);
    });

    app.post('/api/orgs', async (req) => {
      if (config.orgCreation === 'admins' && !req.user.isAdmin) throw forbidden('Only the server admin can create organizations on this server');
      const b = parse(z.object({ name: z.string().trim().min(1).max(64), color: color.optional() }), req.body);
      const id = createOrg(b.name, req.user.id, b.color);
      return orgFor(id, req.user.id);
    });

    app.get('/api/orgs/:id', async (req) => {
      const { id } = parse(idParam, req.params);
      requireOrg(id, req.user.id);
      return { org: orgFor(id, req.user.id), members: orgUsers(id) };
    });

    app.patch('/api/orgs/:id', async (req) => {
      const { id } = parse(idParam, req.params);
      requirePermission(id, req.user.id, 'settings');
      const b = parse(z.object({
        name: z.string().trim().min(1).max(64).optional(), color: color.optional(), iconUrl: z.string().max(500).nullable().optional(),
        requireApproval: z.boolean().optional(),
      }), req.body);
      if (b.iconUrl && !b.iconUrl.startsWith('/files/')) throw bad('Upload an image for the icon');
      if (b.name) run('UPDATE orgs SET name = ? WHERE id = ?', b.name, id);
      if (b.color) run('UPDATE orgs SET color = ? WHERE id = ?', b.color, id);
      if (b.iconUrl !== undefined) run('UPDATE orgs SET icon_url = ? WHERE id = ?', b.iconUrl, id);
      if (b.requireApproval !== undefined) run('UPDATE orgs SET require_approval = ? WHERE id = ?', b.requireApproval ? 1 : 0, id);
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

    // Change someone's role, or an admin's permissions. Owners can do anything; an admin with the `roles`
    // permission can promote members and demote admins, but only within the permissions they hold
    // themselves, and can't touch owners.
    app.patch('/api/orgs/:id/members/:userId', async (req) => {
      const { id } = parse(idParam, req.params);
      const userId = Number((req.params as any).userId);
      const me = requirePermission(id, req.user.id, 'roles');
      const b = parse(z.object({
        role: z.enum(['owner', 'admin', 'member']).optional(),
        permissions: z.array(z.enum(ADMIN_PERMISSIONS)).max(ADMIN_PERMISSIONS.length).optional(),
      }), req.body);
      const target = membership(id, userId);
      if (!target) throw notFound('Member not found');
      if (one('SELECT 1 FROM users WHERE id = ? AND is_bot = 1', userId)) throw bad('Apps can’t be admins');
      const role = b.role ?? target.role;
      const owner = me.role === 'owner';
      if ((role === 'owner' || target.role === 'owner') && !owner) throw forbidden('Only owners can change ownership');
      if (!owner) {
        if (userId === req.user.id && role !== 'member') throw forbidden('Ask an owner or another admin to change your own permissions');
        // Don't let someone strip or edit an admin who holds permissions they don't have.
        if (target.permissions.some((p) => !me.permissions.includes(p))) throw forbidden('That admin has permissions you don’t, so only an owner can change them');
      }
      if (target.role === 'owner' && role !== 'owner' && one<{ n: number }>("SELECT COUNT(*) n FROM org_members WHERE org_id = ? AND role = 'owner'", id)!.n <= 1)
        throw bad('An organization needs at least one owner');
      let perms: AdminPermission[] = [];
      if (role === 'admin') {
        perms = b.permissions ?? (target.role === 'admin' ? target.permissions : DEFAULT_ADMIN_PERMISSIONS);
        if (!owner) {
          const extra = perms.filter((p) => !me.permissions.includes(p));
          if (b.permissions && extra.length) throw forbidden('You can only give permissions you have yourself');
          perms = perms.filter((p) => me.permissions.includes(p));
        }
        if (!perms.length) throw bad('Give an admin at least one permission, or make them a member');
      }
      run('UPDATE org_members SET role = ?, permissions = ? WHERE org_id = ? AND user_id = ?', role, JSON.stringify(perms), id, userId);
      emitTo(orgMemberIds(id), 'org:update', { orgId: id });
      return { ok: true, role, permissions: perms };
    });

    // Remove a member (needs the `members` permission), or leave (userId = me).
    app.delete('/api/orgs/:id/members/:userId', async (req) => {
      const { id } = parse(idParam, req.params);
      const userId = Number((req.params as any).userId);
      const me = membership(id, req.user.id);
      if (!me) throw notFound('Organization not found');
      const target = membership(id, userId);
      if (!target) throw notFound('Member not found');
      if (userId !== req.user.id) {
        if (!me.permissions.includes('members')) throw forbidden('You don’t have permission to remove people');
        if (target.role === 'owner' && me.role !== 'owner') throw forbidden('Only owners can remove owners');
        if (target.role === 'admin' && me.role !== 'owner' && !me.permissions.includes('roles')) throw forbidden('Removing an admin needs the “Manage admins” permission');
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

    // Join requests: people who used an invite link while the org approves new members.
    app.get('/api/orgs/:id/join-requests', async (req) => {
      const { id } = parse(idParam, req.params);
      requirePermission(id, req.user.id, 'members');
      return all(`SELECT r.id rid, r.org_id, r.created_at rcreated, ${USER_COLS} FROM join_requests r JOIN users u ON u.id = r.user_id
        WHERE r.org_id = ? AND u.disabled = 0 ORDER BY r.created_at`, id)
        .map((r): JoinRequest => ({ id: r.rid, orgId: r.org_id, createdAt: r.rcreated, user: toUser(r) }));
    });

    app.post('/api/orgs/:id/join-requests/:reqId/:action', async (req) => {
      const { id } = parse(idParam, req.params);
      requirePermission(id, req.user.id, 'members');
      const { reqId, action } = req.params as { reqId: string; action: string };
      if (action !== 'approve' && action !== 'deny') throw notFound();
      const r = one<{ user_id: number }>('SELECT user_id FROM join_requests WHERE id = ? AND org_id = ?', Number(reqId), id);
      if (!r) throw notFound('That request was already answered');
      run('DELETE FROM join_requests WHERE id = ?', Number(reqId));
      if (action === 'approve') addOrgMember(id, r.user_id);
      const org = one<{ name: string }>('SELECT name FROM orgs WHERE id = ?', id)!;
      emitTo([r.user_id], 'join:resolved', { orgId: id, approved: action === 'approve', orgName: org.name });
      emitTo(approverIds(id), 'join:request', { orgId: id });
      return { ok: true };
    });

    // Invite links
    app.get('/api/orgs/:id/invites', async (req) => {
      const { id } = parse(idParam, req.params);
      requirePermission(id, req.user.id, 'members');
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
      requirePermission(id, req.user.id, 'members');
      const b = parse(z.object({ maxUses: z.number().int().positive().max(1000).nullable().optional(), expiresInDays: z.number().positive().max(365).nullable().optional() }), req.body);
      const code = randomBytes(9).toString('base64url');
      run('INSERT INTO invites (code, org_id, created_by, max_uses, expires_at, created_at) VALUES (?,?,?,?,?,?)',
        code, id, req.user.id, b.maxUses ?? null, b.expiresInDays ? now() + b.expiresInDays * 864e5 : null, now());
      return { code };
    });

    app.delete('/api/orgs/:id/invites/:code', async (req) => {
      const { id } = parse(idParam, req.params);
      requirePermission(id, req.user.id, 'members');
      run('UPDATE invites SET revoked = 1 WHERE org_id = ? AND code = ?', id, (req.params as any).code);
      return { ok: true };
    });

    // Invite a person on this server by username: they get an in-app invite to accept.
    app.post('/api/orgs/:id/invite-user', async (req) => {
      const { id } = parse(idParam, req.params);
      requirePermission(id, req.user.id, 'members');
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
      requirePermission(id, req.user.id, 'members');
      run('DELETE FROM user_invites WHERE org_id = ? AND id = ?', id, Number((req.params as any).inviteId));
      return { ok: true };
    });
  });
}

export { disconnectUser };
