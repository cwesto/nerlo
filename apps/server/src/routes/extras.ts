// Saved messages and reminders, scheduled messages, disappearing messages.
import type { FastifyInstance } from 'fastify';
import type { SavedItem, ScheduledMessage } from '@hearth/shared';
import { all, one, run, now } from '../db.ts';
import { requireAuth } from '../auth.ts';
import { assertCanRead, getChannelRow, getMessage, isChannelMember, serializeMessages } from '../model.ts';
import { parse, z, idParam } from '../validate.ts';
import { bad, forbidden, notFound } from '../errors.ts';
import { emitTo } from '../realtime.ts';
import { emitChannelUpdate, postMessage, validEnvelope } from '../messaging.ts';
import { openJson, openText, sealText } from '../seal.ts';
import { attachmentSchema, envelopeSchema, resolveAttachments } from './messages.ts';

export const DISAPPEAR_CHOICES = [null, 3600, 86400, 7 * 86400, 30 * 86400];

export function savedItems(userId: number): SavedItem[] {
  const rows = all(`SELECT m.*, s.remind_at AS s_remind_at, s.notified AS s_notified, s.created_at AS s_created_at
    FROM saved_items s JOIN messages m ON m.id = s.message_id WHERE s.user_id = ? ORDER BY COALESCE(s.remind_at, s.created_at) DESC`, userId);
  const readable = rows.filter((r) => { try { assertCanRead(r.channel_id, userId); return true; } catch { return false; } });
  const msgs = serializeMessages(readable);
  return msgs.map((message, i) => ({ message, remindAt: readable[i].s_remind_at, notified: !!readable[i].s_notified, createdAt: readable[i].s_created_at }));
}

export function scheduledFor(userId: number): ScheduledMessage[] {
  return all('SELECT * FROM scheduled_messages WHERE user_id = ? ORDER BY send_at', userId).map((r) => ({
    id: r.id, channelId: r.channel_id, parentId: r.parent_id, body: openText(r.body), attachments: openJson(r.attachments, []),
    e2ee: r.enc ? JSON.parse(r.enc) : null, sendAt: r.send_at, error: r.error, createdAt: r.created_at,
  }));
}

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireAuth);

  // ---- saved messages & reminders ----
  app.get('/api/me/saved', async (req) => savedItems(req.user.id));

  app.put('/api/messages/:id/save', async (req) => {
    const { id } = parse(idParam, req.params);
    const m = getMessage(id);
    assertCanRead(m.channelId, req.user.id);
    const b = parse(z.object({ remindAt: z.number().int().nullable().optional() }), req.body);
    const remindAt = b.remindAt && b.remindAt > now() ? b.remindAt : null;
    run(`INSERT INTO saved_items (user_id, message_id, remind_at, notified, created_at) VALUES (?,?,?,0,?)
      ON CONFLICT(user_id, message_id) DO UPDATE SET remind_at = excluded.remind_at, notified = 0`, req.user.id, id, remindAt, now());
    emitTo([req.user.id], 'saved:update');
    return { ok: true, remindAt };
  });

  app.delete('/api/messages/:id/save', async (req) => {
    const { id } = parse(idParam, req.params);
    run('DELETE FROM saved_items WHERE user_id = ? AND message_id = ?', req.user.id, id);
    emitTo([req.user.id], 'saved:update');
    return { ok: true };
  });

  // ---- scheduled messages ----
  app.get('/api/me/scheduled', async (req) => scheduledFor(req.user.id));

  const schedBody = z.object({
    body: z.string().max(40000).default(''), parentId: z.number().int().nullable().optional(),
    attachments: z.array(attachmentSchema).max(10).optional(), e2ee: envelopeSchema.nullable().optional(),
    fileIds: z.array(z.number().int()).max(10).optional(),
    sendAt: z.number().int(),
  });

  app.post('/api/channels/:id/scheduled', async (req) => {
    const { id } = parse(idParam, req.params);
    const c = assertCanRead(id, req.user.id);
    const b = parse(schedBody, req.body);
    if (b.sendAt < now() + 30_000) throw bad('Pick a time at least a minute from now');
    if (b.sendAt > now() + 366 * 864e5) throw bad('Pick a time within the next year');
    if (c.e2ee && !b.e2ee) throw bad('This conversation is end-to-end encrypted');
    if (b.e2ee && !validEnvelope(b.e2ee)) throw bad('Malformed encrypted message');
    if (!b.body.trim() && !b.attachments?.length && !b.e2ee) throw bad('Message is empty');
    const attachments = resolveAttachments(b.attachments ?? [], req.user.id);
    run('INSERT INTO scheduled_messages (user_id, channel_id, parent_id, body, attachments, enc, file_ids, send_at, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      req.user.id, c.id, b.parentId ?? null, sealText(b.body), sealText(JSON.stringify(attachments)), b.e2ee ? JSON.stringify(b.e2ee) : null,
      b.e2ee && b.fileIds?.length ? JSON.stringify(b.fileIds) : null, b.sendAt, now());
    emitTo([req.user.id], 'scheduled:update');
    return scheduledFor(req.user.id);
  });

  app.patch('/api/scheduled/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    const row = one('SELECT * FROM scheduled_messages WHERE id = ? AND user_id = ?', id, req.user.id);
    if (!row) throw notFound('Scheduled message not found');
    const b = parse(z.object({ body: z.string().max(40000).optional(), e2ee: envelopeSchema.nullable().optional(), sendAt: z.number().int().optional() }), req.body);
    if (b.sendAt !== undefined) {
      if (b.sendAt < now() + 30_000) throw bad('Pick a time at least a minute from now');
      run('UPDATE scheduled_messages SET send_at = ?, error = NULL WHERE id = ?', b.sendAt, id);
    }
    if (b.body !== undefined && !row.enc) run('UPDATE scheduled_messages SET body = ? WHERE id = ?', sealText(b.body), id);
    if (b.e2ee && row.enc) run('UPDATE scheduled_messages SET enc = ? WHERE id = ?', JSON.stringify(b.e2ee), id);
    emitTo([req.user.id], 'scheduled:update');
    return scheduledFor(req.user.id);
  });

  app.delete('/api/scheduled/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    run('DELETE FROM scheduled_messages WHERE id = ? AND user_id = ?', id, req.user.id);
    emitTo([req.user.id], 'scheduled:update');
    return { ok: true };
  });

  app.post('/api/scheduled/:id/send', async (req) => {
    const { id } = parse(idParam, req.params);
    const row = one('SELECT * FROM scheduled_messages WHERE id = ? AND user_id = ?', id, req.user.id);
    if (!row) throw notFound('Scheduled message not found');
    const m = sendScheduled(row);
    emitTo([req.user.id], 'scheduled:update');
    return m;
  });

  // ---- disappearing messages (DMs and group DMs) ----
  app.put('/api/channels/:id/disappearing', async (req) => {
    const { id } = parse(idParam, req.params);
    const c = assertCanRead(id, req.user.id);
    if (c.kind === 'channel') throw bad('Disappearing messages are for direct messages');
    if (!isChannelMember(c.id, req.user.id)) throw forbidden();
    const b = parse(z.object({ seconds: z.number().int().nullable() }), req.body);
    if (!DISAPPEAR_CHOICES.includes(b.seconds)) throw bad('Choose off, 1 hour, 1 day, 7 days or 30 days');
    if ((c.disappear_seconds ?? null) === b.seconds) return { ok: true };
    run('UPDATE channels SET disappear_seconds = ? WHERE id = ?', b.seconds, c.id);
    postMessage({ channel: getChannelRow(c.id), userId: req.user.id, body: '', system: { type: 'disappearing', seconds: b.seconds, by: req.user.id }, skipUnfurl: true });
    emitChannelUpdate(c.id);
    return { ok: true };
  });
}

/** Posts a scheduled message now and removes it from the queue. Throws (and records the error) on failure. */
export function sendScheduled(row: any) {
  try {
    const c = assertCanRead(row.channel_id, row.user_id);
    const m = postMessage({
      channel: c, userId: row.user_id, body: openText(row.body), parentId: row.parent_id,
      attachments: openJson(row.attachments, []), e2ee: row.enc ? JSON.parse(row.enc) : null,
      fileIds: row.file_ids ? JSON.parse(row.file_ids) : undefined,
    });
    run('DELETE FROM scheduled_messages WHERE id = ?', row.id);
    return m;
  } catch (e) {
    run('UPDATE scheduled_messages SET error = ? WHERE id = ?', (e as Error).message.slice(0, 300), row.id);
    throw e;
  }
}
