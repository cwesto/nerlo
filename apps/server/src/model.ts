// Row -> API object conversion and common queries.
import { all, one, now } from './db.ts';
import type { User, Me, Channel, Message, Reaction, Org, Group, Prefs, Role, Poll, Forwarded, SystemEvent, Attachment } from '@hearth/shared';
import { openJson, openText } from './seal.ts';
import { DEFAULT_PREFS } from '@hearth/shared';
import { forbidden, notFound } from './errors.ts';
import { ADMIN_PERMISSIONS } from '@hearth/shared';
import { can, parsePermissions } from './auth.ts';

// Expects the users table aliased as `u`.
export const USER_COLS = `u.id, u.username, u.display_name, u.avatar_url, u.status_text, u.status_emoji, u.status_expires_at, u.dnd_until, u.is_bot, u.is_admin,
  (SELECT k.id FROM user_keys k WHERE k.user_id = u.id AND k.active = 1) AS key_id`;

export function toUser(r: any): User {
  const t = now();
  const statusLive = !r.status_expires_at || r.status_expires_at > t;
  return {
    id: r.id, username: r.username, displayName: r.display_name, avatarUrl: r.avatar_url,
    statusText: statusLive ? r.status_text : null, statusEmoji: statusLive ? r.status_emoji : null, statusExpiresAt: statusLive ? r.status_expires_at ?? null : null,
    dndUntil: r.dnd_until && r.dnd_until > t ? r.dnd_until : null,
    isBot: !!r.is_bot, isAdmin: !!r.is_admin, e2ee: !!r.key_id,
  };
}

export function getUser(id: number): User | undefined {
  const r = one(`SELECT ${USER_COLS} FROM users u WHERE u.id = ?`, id);
  return r ? toUser(r) : undefined;
}

export function parsePrefs(raw: string | null | undefined): Prefs {
  try { return { ...DEFAULT_PREFS, ...JSON.parse(raw || '{}') }; } catch { return DEFAULT_PREFS; }
}

export function getMe(id: number): Me {
  const r = one(`SELECT ${USER_COLS}, u.email, u.prefs, u.totp_enabled FROM users u WHERE u.id = ?`, id);
  if (!r) throw notFound();
  return { ...toUser(r), email: r.email, isAdmin: !!r.is_admin, prefs: parsePrefs(r.prefs), twoFactor: !!r.totp_enabled, keyId: r.key_id ?? null };
}

export function orgUsers(orgId: number) {
  return all(`SELECT ${USER_COLS}, m.role, m.permissions, m.joined_at
    FROM org_members m JOIN users u ON u.id = m.user_id WHERE m.org_id = ? AND u.disabled = 0 ORDER BY u.display_name COLLATE NOCASE`, orgId)
    .map((r) => ({ ...toUser(r), role: r.role as Role, permissions: permissionsFor(r.role, r.permissions), joinedAt: r.joined_at }));
}

const permissionsFor = (role: Role, raw: string | null | undefined) =>
  role === 'owner' ? [...ADMIN_PERMISSIONS] : role === 'admin' ? parsePermissions(raw) : [];

/** Expects an orgs row joined with the viewer's org_members row (role, permissions). */
export function toOrg(r: any): Org {
  return {
    id: r.id, name: r.name, slug: r.slug, iconUrl: r.icon_url, color: r.color, role: r.role,
    permissions: permissionsFor(r.role, r.permissions), requireApproval: !!r.require_approval,
  };
}

const ORG_SQL = `SELECT o.*, m.role, m.permissions FROM orgs o JOIN org_members m ON m.org_id = o.id WHERE m.user_id = ?`;

export function userOrgs(userId: number): Org[] {
  return all(`${ORG_SQL} ORDER BY m.position, m.joined_at`, userId).map(toOrg);
}

/** The org as one member sees it. */
export function orgFor(orgId: number, userId: number): Org {
  const r = one(`${ORG_SQL} AND o.id = ?`, userId, orgId);
  if (!r) throw notFound('Organization not found');
  return toOrg(r);
}

// ---------- channels ----------
export interface ChannelRow {
  id: number; org_id: number; kind: string; name: string; topic: string; is_private: number; group_id: number | null;
  created_at: number; archived: number; last_message_id: number; dm_key: string | null; is_default: number;
  e2ee: number; disappear_seconds: number | null;
}

export function getChannelRow(id: number): ChannelRow {
  const c = one<ChannelRow>('SELECT * FROM channels WHERE id = ?', id);
  if (!c) throw notFound('Channel not found');
  return c;
}

export const isRestricted = (c: ChannelRow) => c.kind !== 'channel' || !!c.is_private;

export function isChannelMember(channelId: number, userId: number) {
  return !!one('SELECT 1 FROM channel_members WHERE channel_id = ? AND user_id = ?', channelId, userId);
}

/** Throws unless the user may read the channel. Returns the row. */
export function assertCanRead(channelId: number, userId: number): ChannelRow {
  const c = getChannelRow(channelId);
  if (!one('SELECT 1 FROM org_members WHERE org_id = ? AND user_id = ?', c.org_id, userId)) throw notFound('Channel not found');
  if (isRestricted(c) && !isChannelMember(c.id, userId)) throw notFound('Channel not found');
  return c;
}

export function serializeChannel(c: ChannelRow, userId: number): Channel {
  const memberIds = all<{ user_id: number }>('SELECT user_id FROM channel_members WHERE channel_id = ?', c.id).map((r) => r.user_id);
  const me = one<{ last_read_id: number; muted: number }>('SELECT last_read_id, muted FROM channel_members WHERE channel_id = ? AND user_id = ?', c.id, userId);
  const lastRead = me?.last_read_id ?? c.last_message_id;
  const unread = me ? (one<{ n: number }>(
    'SELECT COUNT(*) n FROM messages WHERE channel_id = ? AND parent_id IS NULL AND id > ? AND user_id != ? AND deleted = 0', c.id, lastRead, userId)?.n ?? 0) : 0;
  const mentions = me ? (one<{ n: number }>(
    'SELECT COUNT(*) n FROM mentions WHERE user_id = ? AND channel_id = ? AND message_id > ?', userId, c.id, lastRead)?.n ?? 0) : 0;
  const out: Channel = {
    id: c.id, orgId: c.org_id, kind: c.kind as Channel['kind'], name: c.name, topic: c.topic, isPrivate: !!c.is_private,
    groupId: c.group_id, createdAt: c.created_at, archived: !!c.archived, memberIds, isMember: !!me, muted: !!me?.muted,
    lastReadId: lastRead, lastMessageId: c.last_message_id, unread, mentions, e2ee: !!c.e2ee, disappearSeconds: c.disappear_seconds ?? null,
  };
  if (c.kind !== 'channel' && me) out.readBy = readReceipts(c.id, userId);
  return out;
}

/** Other DM members' read positions. Read receipts are mutual: turn yours off and you don't see others'. */
export function readReceipts(channelId: number, userId: number): Record<number, number> {
  const rows = all<{ user_id: number; last_read_id: number; prefs: string }>(
    'SELECT cm.user_id, cm.last_read_id, u.prefs FROM channel_members cm JOIN users u ON u.id = cm.user_id WHERE cm.channel_id = ?', channelId);
  const mine = rows.find((r) => r.user_id === userId);
  if (!mine || !parsePrefs(mine.prefs).readReceipts) return {};
  const out: Record<number, number> = {};
  for (const r of rows) if (r.user_id !== userId && parsePrefs(r.prefs).readReceipts) out[r.user_id] = r.last_read_id;
  return out;
}

export function channelMemberIds(channelId: number): number[] {
  return all<{ user_id: number }>('SELECT user_id FROM channel_members WHERE channel_id = ?', channelId).map((r) => r.user_id);
}

/** Who should receive realtime events for this channel. Public channels: every org member (so browse views stay fresh). */
export function channelAudience(c: ChannelRow): number[] {
  if (isRestricted(c)) return channelMemberIds(c.id);
  return all<{ user_id: number }>('SELECT user_id FROM org_members WHERE org_id = ?', c.org_id).map((r) => r.user_id);
}

// ---------- groups ----------
export function serializeGroup(r: any, userId: number): Group {
  const memberCount = one<{ n: number }>('SELECT COUNT(*) n FROM group_members WHERE group_id = ?', r.id)!.n;
  const isMember = !!one('SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?', r.id, userId);
  return { id: r.id, orgId: r.org_id, name: r.name, slug: r.slug, description: r.description, emoji: r.emoji, color: r.color, memberCount, isMember, createdAt: r.created_at };
}

// ---------- messages ----------
export function serializeMessages(rows: any[]): Message[] {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const marks = ids.map(() => '?').join(',');
  const rx = all<{ message_id: number; emoji: string; user_id: number }>(
    `SELECT message_id, emoji, user_id FROM reactions WHERE message_id IN (${marks}) ORDER BY created_at`, ...ids);
  const byMsg = new Map<number, Reaction[]>();
  for (const r of rx) {
    const list = byMsg.get(r.message_id) ?? [];
    let entry = list.find((e) => e.emoji === r.emoji);
    if (!entry) { entry = { emoji: r.emoji, userIds: [] }; list.push(entry); }
    entry.userIds.push(r.user_id);
    byMsg.set(r.message_id, list);
  }
  const withReplies = rows.filter((r) => r.reply_count > 0).map((r) => r.id);
  const replyUsers = new Map<number, number[]>();
  if (withReplies.length) {
    const rr = all<{ parent_id: number; user_id: number }>(
      `SELECT parent_id, user_id FROM messages WHERE parent_id IN (${withReplies.map(() => '?').join(',')}) AND deleted = 0 GROUP BY parent_id, user_id ORDER BY MAX(id) DESC`, ...withReplies);
    for (const r of rr) {
      const l = replyUsers.get(r.parent_id) ?? [];
      if (l.length < 5) l.push(r.user_id);
      replyUsers.set(r.parent_id, l);
    }
  }
  const polls = rows.filter((r) => r.kind === 'poll').map((r) => r.id);
  const votes = new Map<number, { user_id: number; option_id: string }[]>();
  if (polls.length) {
    for (const v of all<{ message_id: number; user_id: number; option_id: string }>(
      `SELECT message_id, user_id, option_id FROM poll_votes WHERE message_id IN (${polls.map(() => '?').join(',')}) ORDER BY created_at`, ...polls)) {
      const l = votes.get(v.message_id) ?? [];
      l.push(v);
      votes.set(v.message_id, l);
    }
  }
  return rows.map((r) => {
    const meta = r.deleted ? null : openJson<any>(r.meta, null);
    let poll: Poll | null = null;
    if (r.kind === 'poll' && meta?.poll) {
      const vs = votes.get(r.id) ?? [];
      poll = { ...meta.poll, options: meta.poll.options.map((o: { id: string; text: string }) => ({ ...o, votes: vs.filter((v) => v.option_id === o.id).map((v) => v.user_id) })) };
    }
    return {
      id: r.id, channelId: r.channel_id, userId: r.user_id, parentId: r.parent_id,
      body: r.deleted ? '' : openText(r.body), createdAt: r.created_at, editedAt: r.edited_at, deleted: !!r.deleted,
      replyCount: r.reply_count, lastReplyAt: r.last_reply_at, replyUserIds: replyUsers.get(r.id) ?? [],
      attachments: r.deleted ? [] : openJson<Attachment[]>(r.attachments, []), embeds: r.deleted ? [] : JSON.parse(r.embeds),
      card: r.deleted || !r.card ? null : JSON.parse(r.card), reactions: r.deleted ? [] : byMsg.get(r.id) ?? [], pinned: !!r.pinned,
      e2ee: !r.deleted && r.enc ? JSON.parse(r.enc) : null,
      poll, forward: (meta?.forward as Forwarded) ?? null, system: r.kind === 'system' ? (meta?.system as SystemEvent) ?? null : null,
      expiresAt: r.expires_at ?? null,
    };
  });
}

export function getMessage(id: number): Message {
  const r = one('SELECT * FROM messages WHERE id = ?', id);
  if (!r) throw notFound('Message not found');
  return serializeMessages([r])[0];
}

/** The author, or an admin who may moderate messages. */
export function assertOwnerOrAdmin(authorId: number, userId: number, orgId: number) {
  if (authorId === userId) return;
  if (!can(orgId, userId, 'moderation')) throw forbidden();
}
