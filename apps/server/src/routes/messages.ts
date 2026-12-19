import type { FastifyInstance } from 'fastify';
import { all, one, run, now, tx } from '../db.ts';
import { requireAuth } from '../auth.ts';
import { assertCanRead, assertOwnerOrAdmin, getMessage, isChannelMember, isRestricted, serializeMessages } from '../model.ts';
import { parse, z, idParam } from '../validate.ts';
import { bad, forbidden, notFound } from '../errors.ts';
import { emitTo } from '../realtime.ts';
import { broadcastMessageUpdate, indexMessage, postMessage, removeMessage, deleteFilesFor, unindexMessage, validEnvelope } from '../messaging.ts';
import { channelAudience } from '../model.ts';
import { unfurlMessage } from '../unfurl.ts';
import { openJson, sealJson, sealText } from '../seal.ts';
import { extractMentions, type Attachment, type Forwarded } from '@hearth/shared';
import { randomBytes } from 'node:crypto';

export const attachmentSchema = z.object({
  id: z.number().int(),
  voice: z.object({ duration: z.number().min(0).max(3600), peaks: z.array(z.number().min(0).max(1)).max(120).optional() }).optional(),
});
const envelopeSchema = z.object({ v: z.literal(1), k: z.string().max(64), sk: z.number().int(), iv: z.string().max(64), ct: z.string().max(120_000), sig: z.string().max(200) });
export { envelopeSchema };
const pollSchema = z.object({
  question: z.string().trim().min(1).max(300),
  options: z.array(z.string().trim().min(1).max(120)).min(2).max(12),
  multi: z.boolean().default(false),
});

export function resolveAttachments(list: z.infer<typeof attachmentSchema>[], userId: number): Attachment[] {
  return list.map(({ id, voice }) => {
    const f = one('SELECT * FROM files WHERE id = ? AND user_id = ?', id, userId);
    if (!f) throw bad('Attachment not found');
    return { id: f.id, name: f.name, mime: f.mime, size: f.size, url: `/files/${f.path}`, width: f.width ?? undefined, height: f.height ?? undefined, ...(voice ? { voice } : {}) };
  });
}

/** A snapshot of the message being forwarded, checked against what the forwarder can read. */
function forwardOf(messageId: number, userId: number): Forwarded {
  const src = getMessage(messageId);
  if (src.deleted) throw notFound('Message not found');
  assertCanRead(src.channelId, userId);
  if (src.e2ee) throw bad('Forward encrypted messages from the app; it re-encrypts them for you');
  return { messageId: src.id, channelId: src.channelId, userId: src.userId, createdAt: src.createdAt, body: src.body, attachments: src.attachments };
}

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireAuth);

  app.get('/api/channels/:id/messages', async (req) => {
    const { id } = parse(idParam, req.params);
    const c = assertCanRead(id, req.user.id);
    const q = parse(z.object({
      before: z.coerce.number().int().optional(), after: z.coerce.number().int().optional(), around: z.coerce.number().int().optional(),
      limit: z.coerce.number().int().min(1).max(100).default(50),
    }), req.query);
    let rows: any[];
    if (q.around) {
      const older = all('SELECT * FROM messages WHERE channel_id = ? AND parent_id IS NULL AND id <= ? ORDER BY id DESC LIMIT ?', c.id, q.around, Math.ceil(q.limit / 2));
      const newer = all('SELECT * FROM messages WHERE channel_id = ? AND parent_id IS NULL AND id > ? ORDER BY id ASC LIMIT ?', c.id, q.around, Math.floor(q.limit / 2));
      rows = [...older.reverse(), ...newer];
      return { messages: serializeMessages(rows), hasMoreBefore: older.length === Math.ceil(q.limit / 2), hasMoreAfter: newer.length === Math.floor(q.limit / 2) };
    }
    if (q.after) {
      rows = all('SELECT * FROM messages WHERE channel_id = ? AND parent_id IS NULL AND id > ? ORDER BY id ASC LIMIT ?', c.id, q.after, q.limit + 1);
      const more = rows.length > q.limit;
      return { messages: serializeMessages(rows.slice(0, q.limit)), hasMoreBefore: true, hasMoreAfter: more };
    }
    rows = all('SELECT * FROM messages WHERE channel_id = ? AND parent_id IS NULL AND id < ? ORDER BY id DESC LIMIT ?', c.id, q.before ?? Number.MAX_SAFE_INTEGER, q.limit + 1);
    const more = rows.length > q.limit;
    return { messages: serializeMessages(rows.slice(0, q.limit).reverse()), hasMoreBefore: more, hasMoreAfter: false };
  });

  app.post('/api/channels/:id/messages', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const c = assertCanRead(id, req.user.id);
    const b = parse(z.object({
      body: z.string().max(40000).default(''), parentId: z.number().int().nullable().optional(),
      attachments: z.array(attachmentSchema).max(10).optional(),
      e2ee: envelopeSchema.optional(),
      fileIds: z.array(z.number().int()).max(10).optional(),
      poll: pollSchema.optional(),
      forwardId: z.number().int().optional(),
    }), req.body);
    if (b.poll && c.e2ee) throw bad('Polls aren’t available in end-to-end encrypted conversations');
    return postMessage({
      channel: c, userId: req.user.id, body: b.body, parentId: b.parentId, attachments: resolveAttachments(b.attachments ?? [], req.user.id),
      e2ee: b.e2ee ?? null, fileIds: b.fileIds,
      poll: b.poll ? { question: b.poll.question, multi: b.poll.multi, options: b.poll.options.map((text) => ({ id: randomBytes(4).toString('hex'), text })) } : undefined,
      forward: b.forwardId ? forwardOf(b.forwardId, req.user.id) : null,
    });
  });

  app.get('/api/messages/:id/thread', async (req) => {
    const { id } = parse(idParam, req.params);
    const root = getMessage(id);
    assertCanRead(root.channelId, req.user.id);
    const replies = all('SELECT * FROM messages WHERE parent_id = ? ORDER BY id ASC', id);
    return { root, replies: serializeMessages(replies) };
  });

  app.patch('/api/messages/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    const m = one('SELECT * FROM messages WHERE id = ?', id);
    if (!m || m.deleted) throw notFound('Message not found');
    assertCanRead(m.channel_id, req.user.id);
    if (m.user_id !== req.user.id) throw forbidden('You can only edit your own messages');
    const b = parse(z.object({ body: z.string().max(40000).default(''), e2ee: envelopeSchema.optional() }), req.body);
    if (m.enc) {
      // End-to-end encrypted: replace the ciphertext; it must stay encrypted.
      if (!b.e2ee || !validEnvelope(b.e2ee)) throw bad('Send the edited message encrypted');
      run('UPDATE messages SET enc = ?, edited_at = ? WHERE id = ?', JSON.stringify(b.e2ee), now(), id);
      return broadcastMessageUpdate(id);
    }
    if (!b.body.trim()) throw bad('Message is empty');
    tx(() => {
      run('UPDATE messages SET body = ?, edited_at = ?, embeds = ? WHERE id = ?', sealText(b.body), now(), '[]', id);
      indexMessage(id, b.body);
      run('DELETE FROM mentions WHERE message_id = ?', id);
      for (const uid of extractMentions(b.body)) if (uid !== req.user.id && isChannelMember(m.channel_id, uid))
        run('INSERT OR IGNORE INTO mentions (message_id, user_id, channel_id) VALUES (?,?,?)', id, uid, m.channel_id);
    });
    unfurlMessage(id, b.body).catch(() => {});
    return broadcastMessageUpdate(id);
  });

  app.delete('/api/messages/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    const m = one('SELECT * FROM messages WHERE id = ?', id);
    if (!m || m.deleted) throw notFound('Message not found');
    const c = assertCanRead(m.channel_id, req.user.id);
    assertOwnerOrAdmin(m.user_id, req.user.id, c.org_id);
    const audience = channelAudience(c);
    // Keep the row as a tombstone when it has replies, so the thread survives.
    if (m.reply_count > 0) {
      run("UPDATE messages SET deleted = 1, body = '', attachments = '[]', embeds = '[]', card = NULL, enc = NULL, meta = NULL WHERE id = ?", id);
      unindexMessage(id);
      run('DELETE FROM reactions WHERE message_id = ?', id);
      run('DELETE FROM mentions WHERE message_id = ?', id);
      run('DELETE FROM poll_votes WHERE message_id = ?', id);
      deleteFilesFor([id]);
      emitTo(audience, 'message:update', getMessage(id));
    } else {
      removeMessage(id);
    }
    return { ok: true };
  });

  app.post('/api/messages/:id/reactions', async (req) => {
    const { id } = parse(idParam, req.params);
    const m = one('SELECT * FROM messages WHERE id = ?', id);
    if (!m || m.deleted) throw notFound('Message not found');
    const c = assertCanRead(m.channel_id, req.user.id);
    if (isRestricted(c) && !isChannelMember(c.id, req.user.id)) throw forbidden();
    const b = parse(z.object({ emoji: z.string().min(1).max(64) }), req.body);
    const custom = b.emoji.match(/^:([a-z0-9_+-]+):$/);
    if (custom && !one('SELECT 1 FROM custom_emoji WHERE org_id = ? AND name = ?', c.org_id, custom[1])) throw bad('Unknown emoji');
    const exists = one('SELECT 1 FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?', id, req.user.id, b.emoji);
    if (exists) run('DELETE FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?', id, req.user.id, b.emoji);
    else {
      const distinct = one<{ n: number }>('SELECT COUNT(DISTINCT emoji) n FROM reactions WHERE message_id = ?', id)!.n;
      if (distinct >= 40) throw bad('Too many different reactions on this message');
      run('INSERT INTO reactions (message_id, user_id, emoji, created_at) VALUES (?,?,?,?)', id, req.user.id, b.emoji, now());
    }
    return broadcastMessageUpdate(id);
  });

  // Vote in a poll. optionIds replaces your previous vote (empty to withdraw).
  app.post('/api/messages/:id/vote', async (req) => {
    const { id } = parse(idParam, req.params);
    const m = getMessage(id);
    if (!m.poll || m.deleted) throw notFound('Poll not found');
    const c = assertCanRead(m.channelId, req.user.id);
    if (isRestricted(c) && !isChannelMember(c.id, req.user.id)) throw forbidden();
    if (m.poll.closed) throw bad('This poll is closed');
    const b = parse(z.object({ optionIds: z.array(z.string().max(16)).max(12) }), req.body);
    const valid = new Set(m.poll.options.map((o) => o.id));
    const ids = [...new Set(b.optionIds)].filter((o) => valid.has(o));
    if (!m.poll.multi && ids.length > 1) throw bad('Pick one option');
    tx(() => {
      run('DELETE FROM poll_votes WHERE message_id = ? AND user_id = ?', id, req.user.id);
      for (const o of ids) run('INSERT INTO poll_votes (message_id, user_id, option_id, created_at) VALUES (?,?,?,?)', id, req.user.id, o, now());
    });
    return broadcastMessageUpdate(id);
  });

  app.post('/api/messages/:id/close-poll', async (req) => {
    const { id } = parse(idParam, req.params);
    const row = one('SELECT * FROM messages WHERE id = ?', id);
    if (!row || row.kind !== 'poll') throw notFound('Poll not found');
    const c = assertCanRead(row.channel_id, req.user.id);
    assertOwnerOrAdmin(row.user_id, req.user.id, c.org_id);
    const meta = openJson<any>(row.meta, {});
    meta.poll.closed = true;
    run('UPDATE messages SET meta = ? WHERE id = ?', sealJson(meta), id);
    return broadcastMessageUpdate(id);
  });

  app.put('/api/messages/:id/pin', async (req) => {
    const { id } = parse(idParam, req.params);
    const m = one('SELECT * FROM messages WHERE id = ?', id);
    if (!m || m.deleted) throw notFound('Message not found');
    const c = assertCanRead(m.channel_id, req.user.id);
    if (!isChannelMember(c.id, req.user.id)) throw forbidden();
    const b = parse(z.object({ pinned: z.boolean() }), req.body);
    run('UPDATE messages SET pinned = ? WHERE id = ?', b.pinned ? 1 : 0, id);
    return broadcastMessageUpdate(id);
  });

  app.get('/api/channels/:id/pins', async (req) => {
    const { id } = parse(idParam, req.params);
    const c = assertCanRead(id, req.user.id);
    return serializeMessages(all('SELECT * FROM messages WHERE channel_id = ? AND pinned = 1 AND deleted = 0 ORDER BY id DESC LIMIT 100', c.id));
  });

  // Files shared in a channel.
  app.get('/api/channels/:id/files', async (req) => {
    const { id } = parse(idParam, req.params);
    const c = assertCanRead(id, req.user.id);
    return serializeMessages(all("SELECT * FROM messages WHERE channel_id = ? AND deleted = 0 AND attachments != '[]' ORDER BY id DESC LIMIT 100", c.id));
  });

  // Mentions and replies to me across the org ("Activity").
  app.get('/api/orgs/:id/activity', async (req) => {
    const { id } = parse(idParam, req.params);
    const rows = all(`SELECT m.* FROM mentions x JOIN messages m ON m.id = x.message_id JOIN channels c ON c.id = m.channel_id
      WHERE x.user_id = ? AND c.org_id = ? AND m.deleted = 0
      UNION SELECT r.* FROM messages r JOIN messages p ON p.id = r.parent_id JOIN channels c ON c.id = r.channel_id
      WHERE p.user_id = ? AND r.user_id != ? AND c.org_id = ? AND r.deleted = 0
      ORDER BY id DESC LIMIT 50`, req.user.id, id, req.user.id, req.user.id, id);
    return serializeMessages(rows.filter((r) => { try { assertCanRead(r.channel_id, req.user.id); return true; } catch { return false; } }));
  });

}
