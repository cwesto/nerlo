import type { FastifyInstance } from 'fastify';
import { slugify } from '@hearth/shared';
import { all, one, run, now, tx } from '../db.ts';
import { requireAuth, requireOrg, orgRole } from '../auth.ts';
import { serializeChannel, serializeGroup, type ChannelRow } from '../model.ts';
import { parse, z, idParam, color } from '../validate.ts';
import { conflict, forbidden, notFound } from '../errors.ts';
import { emitTo } from '../realtime.ts';
import { createChannel } from './channels.ts';
import { emitChannelUpdate, joinChannel } from '../messaging.ts';

const orgMemberIds = (orgId: number) => all<{ user_id: number }>('SELECT user_id FROM org_members WHERE org_id = ?', orgId).map((r) => r.user_id);

function getGroup(id: number, userId: number) {
  const g = one('SELECT * FROM groups WHERE id = ?', id);
  if (!g) throw notFound('Group not found');
  requireOrg(g.org_id, userId);
  return g;
}

function canManageGroup(g: any, userId: number) {
  const role = orgRole(g.org_id, userId);
  if (role === 'admin' || role === 'owner') return true;
  return one<{ role: string }>('SELECT role FROM group_members WHERE group_id = ? AND user_id = ?', g.id, userId)?.role === 'lead';
}

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireAuth);

  app.get('/api/orgs/:id/groups', async (req) => {
    const { id } = parse(idParam, req.params);
    requireOrg(id, req.user.id);
    return all('SELECT * FROM groups WHERE org_id = ? ORDER BY name COLLATE NOCASE', id).map((g) => serializeGroup(g, req.user.id));
  });

  app.post('/api/orgs/:id/groups', async (req) => {
    const { id } = parse(idParam, req.params);
    requireOrg(id, req.user.id);
    const b = parse(z.object({
      name: z.string().trim().min(1).max(64), description: z.string().max(500).default(''),
      emoji: z.string().max(32).default('✳️'), color: color.default('#64748b'),
    }), req.body);
    const slug = slugify(b.name) || 'group';
    if (one('SELECT 1 FROM groups WHERE org_id = ? AND slug = ?', id, slug)) throw conflict('A group with that name already exists');
    const gid = tx(() => {
      const { id: gid } = run('INSERT INTO groups (org_id, name, slug, description, emoji, color, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)',
        id, b.name, slug, b.description, b.emoji, b.color, req.user.id, now());
      run('INSERT INTO group_members (group_id, user_id, role, joined_at) VALUES (?,?,?,?)', gid, req.user.id, 'lead', now());
      createChannel(id, req.user.id, { name: 'general', topic: b.description, groupId: gid });
      return gid;
    });
    emitTo(orgMemberIds(id), 'groups:update', { orgId: id });
    for (const c of all<ChannelRow>('SELECT * FROM channels WHERE group_id = ?', gid)) emitChannelUpdate(c.id);
    return serializeGroup(one('SELECT * FROM groups WHERE id = ?', gid), req.user.id);
  });

  app.get('/api/groups/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    const g = getGroup(id, req.user.id);
    const channels = all<ChannelRow>("SELECT * FROM channels WHERE group_id = ? AND archived = 0 AND (is_private = 0 OR id IN (SELECT channel_id FROM channel_members WHERE user_id = ?)) ORDER BY name", id, req.user.id)
      .map((c) => serializeChannel(c, req.user.id));
    const members = all(`SELECT u.id, u.username, u.display_name, u.avatar_url, m.role FROM group_members m JOIN users u ON u.id = m.user_id WHERE m.group_id = ? ORDER BY m.role = 'lead' DESC, u.display_name`, id)
      .map((r) => ({ id: r.id, username: r.username, displayName: r.display_name, avatarUrl: r.avatar_url, role: r.role }));
    return { group: serializeGroup(g, req.user.id), channels, members, canManage: canManageGroup(g, req.user.id) };
  });

  app.patch('/api/groups/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    const g = getGroup(id, req.user.id);
    if (!canManageGroup(g, req.user.id)) throw forbidden();
    const b = parse(z.object({ name: z.string().trim().min(1).max(64).optional(), description: z.string().max(500).optional(), emoji: z.string().max(32).optional(), color: color.optional() }), req.body);
    if (b.name) run('UPDATE groups SET name = ? WHERE id = ?', b.name, id);
    if (b.description !== undefined) run('UPDATE groups SET description = ? WHERE id = ?', b.description, id);
    if (b.emoji) run('UPDATE groups SET emoji = ? WHERE id = ?', b.emoji, id);
    if (b.color) run('UPDATE groups SET color = ? WHERE id = ?', b.color, id);
    emitTo(orgMemberIds(g.org_id), 'groups:update', { orgId: g.org_id });
    return serializeGroup(one('SELECT * FROM groups WHERE id = ?', id), req.user.id);
  });

  app.delete('/api/groups/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    const g = getGroup(id, req.user.id);
    if (!canManageGroup(g, req.user.id)) throw forbidden();
    const chans = all<{ id: number }>('SELECT id FROM channels WHERE group_id = ?', id);
    run('DELETE FROM groups WHERE id = ?', id);
    const members = orgMemberIds(g.org_id);
    for (const c of chans) emitTo(members, 'channel:remove', { id: c.id, orgId: g.org_id });
    emitTo(members, 'groups:update', { orgId: g.org_id });
    return { ok: true };
  });

  app.post('/api/groups/:id/join', async (req) => {
    const { id } = parse(idParam, req.params);
    const g = getGroup(id, req.user.id);
    run('INSERT OR IGNORE INTO group_members (group_id, user_id, role, joined_at) VALUES (?,?,?,?)', id, req.user.id, 'member', now());
    // Joining a group joins its public channels.
    for (const c of all<ChannelRow>('SELECT * FROM channels WHERE group_id = ? AND is_private = 0 AND archived = 0', id)) {
      joinChannel(c, req.user.id);
      emitChannelUpdate(c.id);
    }
    emitTo(orgMemberIds(g.org_id), 'groups:update', { orgId: g.org_id });
    return serializeGroup(g, req.user.id);
  });

  app.post('/api/groups/:id/leave', async (req) => {
    const { id } = parse(idParam, req.params);
    const g = getGroup(id, req.user.id);
    run('DELETE FROM group_members WHERE group_id = ? AND user_id = ?', id, req.user.id);
    for (const c of all<ChannelRow>('SELECT * FROM channels WHERE group_id = ?', id)) {
      if (run('DELETE FROM channel_members WHERE channel_id = ? AND user_id = ?', c.id, req.user.id).changes) {
        emitTo([req.user.id], 'channel:remove', { id: c.id, orgId: g.org_id });
        emitChannelUpdate(c.id);
      }
    }
    emitTo(orgMemberIds(g.org_id), 'groups:update', { orgId: g.org_id });
    return serializeGroup(g, req.user.id);
  });
}
