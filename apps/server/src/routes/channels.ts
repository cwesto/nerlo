import type { FastifyInstance } from 'fastify';
import { channelName } from '@hearth/shared';
import { all, one, run, now, tx } from '../db.ts';
import { requireAuth, requireOrg, orgRole } from '../auth.ts';
import { assertCanRead, channelAudience, getChannelRow, isChannelMember, isRestricted, serializeChannel, serializeMessages, type ChannelRow } from '../model.ts';
import { channelMemberIds } from '../model.ts';
import { parse, z, idParam } from '../validate.ts';
import { bad, conflict, forbidden, notFound } from '../errors.ts';
import { emitTo } from '../realtime.ts';
import { emitChannelUpdate, joinChannel } from '../messaging.ts';

function canManage(c: ChannelRow, userId: number) {
  const role = orgRole(c.org_id, userId);
  if (role === 'admin' || role === 'owner') return true;
  const creator = one<{ created_by: number }>('SELECT created_by FROM channels WHERE id = ?', c.id)?.created_by;
  return creator === userId;
}

export function createChannel(orgId: number, userId: number, opts: { name: string; topic?: string; isPrivate?: boolean; groupId?: number | null; memberIds?: number[] }) {
  const name = channelName(opts.name);
  if (!name) throw bad('Channel names can use letters, numbers, dashes and underscores');
  if (one("SELECT 1 FROM channels WHERE org_id = ? AND kind = 'channel' AND name = ? AND archived = 0 AND COALESCE(group_id, 0) = ?", orgId, name, opts.groupId ?? 0))
    throw conflict(`#${name} already exists`);
  return tx(() => {
    const t = now();
    const { id } = run('INSERT INTO channels (org_id, kind, name, topic, is_private, group_id, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)',
      orgId, 'channel', name, opts.topic ?? '', opts.isPrivate ? 1 : 0, opts.groupId ?? null, userId, t);
    const members = new Set([userId, ...(opts.memberIds ?? [])]);
    for (const uid of members) {
      if (!one('SELECT 1 FROM org_members WHERE org_id = ? AND user_id = ?', orgId, uid)) continue;
      run('INSERT OR IGNORE INTO channel_members (channel_id, user_id, joined_at) VALUES (?,?,?)', id, uid, t);
    }
    return id;
  });
}

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireAuth);

  // Inbox: every channel and DM I belong to in this org, each with its latest message for the preview line.
  app.get('/api/orgs/:id/channels', async (req) => {
    const { id } = parse(idParam, req.params);
    requireOrg(id, req.user.id);
    const rows = all<ChannelRow>(`SELECT c.* FROM channels c JOIN channel_members m ON m.channel_id = c.id
      WHERE c.org_id = ? AND m.user_id = ? AND c.archived = 0 ORDER BY c.name`, id, req.user.id);
    const lastIds = rows.map((c) => c.last_message_id).filter((x) => x > 0);
    const lastRows = lastIds.length ? all(`SELECT * FROM messages WHERE id IN (${lastIds.map(() => '?').join(',')})`, ...lastIds) : [];
    const last = new Map(serializeMessages(lastRows).map((m) => [m.id, m]));
    return rows.map((c) => ({ ...serializeChannel(c, req.user.id), last: last.get(c.last_message_id) ?? null }));
  });

  // Public channels I could join.
  app.get('/api/orgs/:id/channels/browse', async (req) => {
    const { id } = parse(idParam, req.params);
    requireOrg(id, req.user.id);
    const rows = all<ChannelRow>(`SELECT * FROM channels WHERE org_id = ? AND kind = 'channel' AND is_private = 0 AND archived = 0 ORDER BY name`, id);
    return rows.map((c) => serializeChannel(c, req.user.id));
  });

  app.post('/api/orgs/:id/channels', async (req) => {
    const { id } = parse(idParam, req.params);
    requireOrg(id, req.user.id);
    const b = parse(z.object({
      name: z.string().trim().min(1).max(64), topic: z.string().max(250).optional(), isPrivate: z.boolean().optional(),
      groupId: z.number().int().nullable().optional(), memberIds: z.array(z.number().int()).max(500).optional(),
    }), req.body);
    if (b.groupId && !one('SELECT 1 FROM groups WHERE id = ? AND org_id = ?', b.groupId, id)) throw notFound('Group not found');
    const cid = createChannel(id, req.user.id, b);
    emitChannelUpdate(cid);
    return serializeChannel(getChannelRow(cid), req.user.id);
  });

  // Open (or create) a DM / group DM with a set of people.
  app.post('/api/orgs/:id/dms', async (req) => {
    const { id } = parse(idParam, req.params);
    requireOrg(id, req.user.id);
    const b = parse(z.object({ userIds: z.array(z.number().int()).min(0).max(8) }), req.body);
    const ids = [...new Set([req.user.id, ...b.userIds])].sort((a, b) => a - b);
    for (const uid of ids) if (!one('SELECT 1 FROM org_members WHERE org_id = ? AND user_id = ?', id, uid)) throw bad('Everyone in a DM must be in this organization');
    const key = ids.join(',');
    let c = one<ChannelRow>('SELECT * FROM channels WHERE org_id = ? AND dm_key = ?', id, key);
    if (!c) {
      const cid = tx(() => {
        const t = now();
        const { id: cid } = run('INSERT INTO channels (org_id, kind, dm_key, created_by, created_at) VALUES (?,?,?,?,?)', id, ids.length > 2 ? 'group_dm' : 'dm', key, req.user.id, t);
        for (const uid of ids) run('INSERT INTO channel_members (channel_id, user_id, joined_at) VALUES (?,?,?)', cid, uid, t);
        return cid;
      });
      c = getChannelRow(cid);
      emitChannelUpdate(cid);
    }
    return serializeChannel(c, req.user.id);
  });

  app.get('/api/channels/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    return serializeChannel(assertCanRead(id, req.user.id), req.user.id);
  });

  app.patch('/api/channels/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    const c = assertCanRead(id, req.user.id);
    const b = parse(z.object({ name: z.string().trim().min(1).max(64).optional(), topic: z.string().max(250).optional(), archived: z.boolean().optional() }), req.body);
    if (b.topic !== undefined && !isChannelMember(c.id, req.user.id)) throw forbidden();
    if ((b.name || b.archived !== undefined) && !canManage(c, req.user.id)) throw forbidden('Only the channel creator or an admin can do that');
    if (b.name && c.kind === 'channel') {
      const n = channelName(b.name);
      if (!n) throw bad('Invalid channel name');
      if (one("SELECT 1 FROM channels WHERE org_id = ? AND kind = 'channel' AND name = ? AND id != ? AND archived = 0 AND COALESCE(group_id,0) = ?", c.org_id, n, c.id, c.group_id ?? 0))
        throw conflict(`#${n} already exists`);
      run('UPDATE channels SET name = ? WHERE id = ?', n, c.id);
    }
    if (b.topic !== undefined && b.topic !== c.topic) {
      run('UPDATE channels SET topic = ? WHERE id = ?', b.topic, c.id);
    }
    if (b.archived !== undefined) {
      if (c.is_default && b.archived) throw bad('Default channels cannot be archived');
      const audience = channelAudience(c);
      run('UPDATE channels SET archived = ? WHERE id = ?', b.archived ? 1 : 0, c.id);
      if (b.archived) { emitTo(audience, 'channel:remove', { id: c.id, orgId: c.org_id }); return { ok: true }; }
    }
    emitChannelUpdate(c.id);
    return serializeChannel(getChannelRow(c.id), req.user.id);
  });

  app.post('/api/channels/:id/join', async (req) => {
    const { id } = parse(idParam, req.params);
    const c = assertCanRead(id, req.user.id);
    if (isRestricted(c)) throw forbidden('Ask a member to add you');
    joinChannel(c, req.user.id);
    emitChannelUpdate(c.id);
    return serializeChannel(getChannelRow(c.id), req.user.id);
  });

  app.post('/api/channels/:id/leave', async (req) => {
    const { id } = parse(idParam, req.params);
    const c = assertCanRead(id, req.user.id);
    if (c.kind === 'dm') throw bad('You can close a DM, but not leave it');
    const audience = channelAudience(c);
    run('DELETE FROM channel_members WHERE channel_id = ? AND user_id = ?', c.id, req.user.id);
    emitTo([req.user.id], 'channel:remove', { id: c.id, orgId: c.org_id });
    emitChannelUpdate(c.id, audience.filter((u) => u !== req.user.id));
    return { ok: true };
  });

  app.post('/api/channels/:id/members', async (req) => {
    const { id } = parse(idParam, req.params);
    const c = assertCanRead(id, req.user.id);
    if (!isChannelMember(c.id, req.user.id)) throw forbidden();
    if (c.kind === 'dm') throw bad('Start a new group DM to add people');
    const b = parse(z.object({ userIds: z.array(z.number().int()).min(1).max(200) }), req.body);
    const added: number[] = [];
    for (const uid of b.userIds) {
      if (!one('SELECT 1 FROM org_members WHERE org_id = ? AND user_id = ?', c.org_id, uid)) continue;
      if (joinChannel(c, uid)) added.push(uid);
    }
    emitChannelUpdate(c.id);
    return { added };
  });

  app.delete('/api/channels/:id/members/:userId', async (req) => {
    const { id } = parse(idParam, req.params);
    const c = assertCanRead(id, req.user.id);
    const uid = Number((req.params as any).userId);
    if (!canManage(c, req.user.id)) throw forbidden();
    if (c.kind !== 'channel') throw bad('Not possible in DMs');
    run('DELETE FROM channel_members WHERE channel_id = ? AND user_id = ?', c.id, uid);
    if (isRestricted(c)) emitTo([uid], 'channel:remove', { id: c.id, orgId: c.org_id });
    emitChannelUpdate(c.id);
    return { ok: true };
  });

  app.post('/api/channels/:id/read', async (req) => {
    const { id } = parse(idParam, req.params);
    const c = assertCanRead(id, req.user.id);
    const b = parse(z.object({ messageId: z.number().int().nonnegative().optional() }), req.body);
    const target = Math.min(b.messageId ?? c.last_message_id, c.last_message_id);
    const before = one<{ last_read_id: number }>('SELECT last_read_id FROM channel_members WHERE channel_id = ? AND user_id = ?', c.id, req.user.id)?.last_read_id ?? 0;
    run('UPDATE channel_members SET last_read_id = MAX(last_read_id, ?) WHERE channel_id = ? AND user_id = ?', target, c.id, req.user.id);
    const fresh = getChannelRow(c.id);
    emitTo([req.user.id], 'channel:update', serializeChannel(fresh, req.user.id));
    // DMs: let the others see "Seen" (read receipts).
    if (c.kind !== 'channel' && target > before) for (const uid of channelMemberIds(c.id)) if (uid !== req.user.id) emitTo([uid], 'channel:update', serializeChannel(fresh, uid));
    return { ok: true };
  });

  app.post('/api/channels/:id/unread', async (req) => {
    const { id } = parse(idParam, req.params);
    const c = assertCanRead(id, req.user.id);
    const b = parse(z.object({ messageId: z.number().int().positive() }), req.body);
    run('UPDATE channel_members SET last_read_id = ? WHERE channel_id = ? AND user_id = ?', b.messageId - 1, c.id, req.user.id);
    emitTo([req.user.id], 'channel:update', serializeChannel(getChannelRow(c.id), req.user.id));
    return { ok: true };
  });

  app.put('/api/channels/:id/mute', async (req) => {
    const { id } = parse(idParam, req.params);
    const c = assertCanRead(id, req.user.id);
    const b = parse(z.object({ muted: z.boolean() }), req.body);
    run('UPDATE channel_members SET muted = ? WHERE channel_id = ? AND user_id = ?', b.muted ? 1 : 0, c.id, req.user.id);
    emitTo([req.user.id], 'channel:update', serializeChannel(getChannelRow(c.id), req.user.id));
    return { ok: true };
  });
}
