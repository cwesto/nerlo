import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { all, one, run, tx, now } from './db.ts';
import { extractMentions, hasBroadcast, type Attachment, type BotCard, type Envelope, type Forwarded, type Message, type Poll, type SystemEvent } from '@hearth/shared';
import { channelAudience, getChannelRow, getMessage, isChannelMember, isRestricted, serializeChannel, type ChannelRow } from './model.ts';
import { emitTo } from './realtime.ts';
import { bad, forbidden } from './errors.ts';
import { unfurlMessage } from './unfurl.ts';
import { sealJson, sealText } from './seal.ts';
import { config } from './config.ts';

export interface PostInput {
  channel: ChannelRow;
  userId: number;
  body: string;
  parentId?: number | null;
  attachments?: Attachment[];
  card?: BotCard | null;
  skipUnfurl?: boolean;
  e2ee?: Envelope | null;
  poll?: Omit<Poll, 'options'> & { options: { id: string; text: string }[] };
  forward?: Forwarded | null;
  system?: SystemEvent;
  /** Encrypted messages: ids of the encrypted uploads inside, so they can be deleted with the message. */
  fileIds?: number[];
}

type Listener = (m: Message, c: ChannelRow) => void;
const listeners: Listener[] = [];
export const onMessage = (fn: Listener) => listeners.push(fn);

// ---- search index (holds tokens only; the text itself is sealed in messages.body) ----
export function indexMessage(id: number, text: string) {
  run('DELETE FROM messages_fts WHERE rowid = ?', id);
  if (text.trim()) run('INSERT INTO messages_fts(rowid, body) VALUES (?, ?)', id, text);
}
export function unindexMessage(id: number) {
  run('DELETE FROM messages_fts WHERE rowid = ?', id);
}
const searchText = (body: string, extra?: { poll?: PostInput['poll']; forward?: Forwarded | null }) =>
  [body, extra?.poll ? [extra.poll.question, ...extra.poll.options.map((o) => o.text)].join(' ') : '', extra?.forward?.body ?? ''].join(' ');

/** DMs between people only (no bots) can be end-to-end encrypted. */
export function e2eeCapable(c: ChannelRow) {
  if (c.kind === 'channel') return false;
  return !one('SELECT 1 FROM channel_members cm JOIN users u ON u.id = cm.user_id WHERE cm.channel_id = ? AND u.is_bot = 1', c.id);
}

export function validEnvelope(e: unknown): e is Envelope {
  const x = e as Envelope;
  return !!x && x.v === 1 && typeof x.k === 'string' && x.k.length <= 64 && Number.isInteger(x.sk)
    && typeof x.iv === 'string' && x.iv.length <= 64 && typeof x.ct === 'string' && x.ct.length <= 120_000 && typeof x.sig === 'string' && x.sig.length <= 200;
}

export function joinChannel(c: ChannelRow, userId: number) {
  if (isChannelMember(c.id, userId)) return false;
  run('INSERT OR IGNORE INTO channel_members (channel_id, user_id, last_read_id, joined_at) VALUES (?,?,?,?)', c.id, userId, c.last_message_id, now());
  return true;
}

export function emitChannelUpdate(channelId: number, userIds?: number[]) {
  const c = getChannelRow(channelId);
  const audience = userIds ?? channelAudience(c);
  for (const uid of audience) emitTo([uid], 'channel:update', serializeChannel(c, uid));
}

export function postMessage(input: PostInput): Message {
  const { channel: c, userId } = input;
  const body = (input.body ?? '').replace(/\s+$/, '').slice(0, 40000);
  const attachments = input.attachments ?? [];
  const e2ee = input.e2ee ?? null;
  if (!body.trim() && !attachments.length && !input.card && !e2ee && !input.poll && !input.forward && !input.system) throw bad('Message is empty');
  if (c.archived) throw forbidden('This channel is archived');
  if (e2ee) {
    if (!validEnvelope(e2ee)) throw bad('Malformed encrypted message');
    if (!c.e2ee) throw bad('This conversation is not end-to-end encrypted yet');
    if (body || attachments.length || input.poll || input.forward) throw bad('Encrypted messages carry their content inside the ciphertext');
  } else if (c.e2ee && !input.system) {
    throw bad('This conversation is end-to-end encrypted. Update or reload the app to send messages here.');
  }

  let parentId = input.parentId ?? null;
  if (parentId) {
    const p = one<{ channel_id: number; parent_id: number | null }>('SELECT channel_id, parent_id FROM messages WHERE id = ?', parentId);
    if (!p || p.channel_id !== c.id) throw bad('Thread not found');
    if (p.parent_id) parentId = p.parent_id; // replies to replies go to the root
  }

  const joined = !isRestricted(c) ? joinChannel(c, userId) : false;
  if (isRestricted(c) && !isChannelMember(c.id, userId)) throw forbidden();

  const t = now();
  const kind = input.system ? 'system' : input.poll ? 'poll' : null;
  const meta = input.system ? { system: input.system } : input.poll ? { poll: input.poll } : input.forward ? { forward: input.forward } : null;
  const expiresAt = c.disappear_seconds && !input.system ? t + c.disappear_seconds * 1000 : null;
  const id = tx(() => {
    const { id } = run(
      'INSERT INTO messages (channel_id, user_id, parent_id, body, attachments, card, enc, kind, meta, expires_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      c.id, userId, parentId, sealText(body), attachments.length ? sealText(JSON.stringify(attachments)) : '[]', input.card ? JSON.stringify(input.card) : null,
      e2ee ? JSON.stringify(e2ee) : null, kind, sealJson(meta), expiresAt, t);
    if (!e2ee) indexMessage(id, searchText(body, input));
    const fileIds = e2ee ? (input.fileIds ?? []) : attachments.map((a) => a.id);
    for (const fid of fileIds.slice(0, 10)) run('UPDATE files SET message_id = ? WHERE id = ? AND user_id = ? AND message_id IS NULL', id, fid, userId);
    if (parentId) run('UPDATE messages SET reply_count = reply_count + 1, last_reply_at = ? WHERE id = ?', t, parentId);
    else run('UPDATE channels SET last_message_id = ? WHERE id = ?', id, c.id);
    // The author has read their own message.
    if (!parentId) run('UPDATE channel_members SET last_read_id = ? WHERE channel_id = ? AND user_id = ?', id, c.id, userId);
    if (input.system) return id;

    const members = new Set(all<{ user_id: number }>('SELECT user_id FROM channel_members WHERE channel_id = ?', c.id).map((r) => r.user_id));
    const targets = new Set<number>();
    for (const uid of extractMentions(body)) targets.add(uid);
    if (hasBroadcast(body)) for (const uid of members) targets.add(uid);
    if (c.kind !== 'channel' && !parentId) for (const uid of members) targets.add(uid); // every DM counts as a mention
    if (c.kind !== 'channel' && parentId) {
      // Thread replies in DMs notify the thread's participants.
      for (const r of all<{ user_id: number }>('SELECT DISTINCT user_id FROM messages WHERE id = ? OR parent_id = ?', parentId, parentId)) targets.add(r.user_id);
    }
    targets.delete(userId);
    for (const uid of targets) {
      if (!members.has(uid)) {
        // Mentioning someone in a public channel adds them to it, as Slack does.
        if (isRestricted(c) || !one('SELECT 1 FROM org_members WHERE org_id = ? AND user_id = ?', c.org_id, uid)) continue;
        run('INSERT OR IGNORE INTO channel_members (channel_id, user_id, last_read_id, joined_at) VALUES (?,?,?,?)', c.id, uid, id - 1, t);
      }
      run('INSERT OR IGNORE INTO mentions (message_id, user_id, channel_id) VALUES (?,?,?)', id, uid, c.id);
    }
    return id;
  });

  const msg = getMessage(id);
  const fresh = getChannelRow(c.id);
  const audience = channelAudience(fresh);
  emitTo(audience, 'message:new', msg);
  if (parentId) emitTo(audience, 'message:update', getMessage(parentId));
  // Channel unread/mention counters for members.
  const members = all<{ user_id: number }>('SELECT user_id FROM channel_members WHERE channel_id = ?', c.id).map((r) => r.user_id);
  for (const uid of members) emitTo([uid], 'channel:update', serializeChannel(fresh, uid));
  if (joined) emitTo([userId], 'channel:update', serializeChannel(fresh, userId));

  for (const l of listeners) { try { l(msg, fresh); } catch (e) { console.error('message listener failed', e); } }
  if (!input.skipUnfurl && body && !e2ee) unfurlMessage(id, body).catch(() => {});
  return msg;
}

export function broadcastMessageUpdate(id: number) {
  const m = getMessage(id);
  emitTo(channelAudience(getChannelRow(m.channelId)), 'message:update', m);
  return m;
}

/** Hard-delete a message (and its replies), keeping thread counters and channel pointers right. */
/** Delete the uploads that belong to these messages, from disk and the database. */
export function deleteFilesFor(messageIds: number[]) {
  for (const mid of messageIds) {
    for (const f of all<{ id: number; path: string }>('SELECT id, path FROM files WHERE message_id = ?', mid)) {
      // Each upload has its own random folder.
      const dir = f.path.split('/')[0];
      if (/^[\w-]+$/.test(dir)) { try { rmSync(join(config.uploadsDir, dir), { recursive: true, force: true }); } catch {} }
      run('DELETE FROM files WHERE id = ?', f.id);
    }
  }
}

export function removeMessage(id: number) {
  const m = one<{ id: number; channel_id: number; parent_id: number | null }>('SELECT id, channel_id, parent_id FROM messages WHERE id = ?', id);
  if (!m) return;
  const c = getChannelRow(m.channel_id);
  const replies = all<{ id: number }>('SELECT id FROM messages WHERE parent_id = ?', id).map((r) => r.id);
  tx(() => {
    for (const rid of [id, ...replies]) unindexMessage(rid);
    deleteFilesFor([id, ...replies]);
    run('DELETE FROM messages WHERE id = ?', id);
    if (m.parent_id) run('UPDATE messages SET reply_count = MAX(0, reply_count - 1) WHERE id = ?', m.parent_id);
    else {
      const last = one<{ id: number }>('SELECT MAX(id) id FROM messages WHERE channel_id = ? AND parent_id IS NULL', c.id)?.id ?? 0;
      run('UPDATE channels SET last_message_id = ? WHERE id = ?', last, c.id);
    }
  });
  const audience = channelAudience(c);
  emitTo(audience, 'message:delete', { id, channelId: c.id, parentId: m.parent_id });
  if (m.parent_id && one('SELECT 1 FROM messages WHERE id = ?', m.parent_id)) emitTo(audience, 'message:update', getMessage(m.parent_id));
}
