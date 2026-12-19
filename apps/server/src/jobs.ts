// Timed work: scheduled messages, reminders, disappearing messages, expiring statuses and pauses.
import { all, one, run, now } from './db.ts';
import { emitTo, isOnline } from './realtime.ts';
import { removeMessage } from './messaging.ts';
import { getUser } from './model.ts';
import { savedItems, sendScheduled } from './routes/extras.ts';
import { sendPushTo } from './push.ts';

const peersOf = (userId: number) =>
  all<{ user_id: number }>('SELECT DISTINCT b.user_id FROM org_members a JOIN org_members b ON a.org_id = b.org_id WHERE a.user_id = ?', userId).map((r) => r.user_id);

export function runJobs(t = now()) {
  // Scheduled messages.
  for (const row of all('SELECT * FROM scheduled_messages WHERE send_at <= ? AND error IS NULL ORDER BY send_at LIMIT 50', t)) {
    try { sendScheduled(row); } catch { /* error saved on the row; the author sees it in their scheduled list */ }
    emitTo([row.user_id], 'scheduled:update');
  }

  // Reminders on saved messages.
  for (const r of all<{ user_id: number; message_id: number }>('SELECT user_id, message_id FROM saved_items WHERE remind_at <= ? AND notified = 0 LIMIT 100', t)) {
    run('UPDATE saved_items SET notified = 1 WHERE user_id = ? AND message_id = ?', r.user_id, r.message_id);
    const item = savedItems(r.user_id).find((i) => i.message.id === r.message_id);
    if (!item) continue;
    if (isOnline(r.user_id)) emitTo([r.user_id], 'reminder', item);
    else sendPushTo(r.user_id, { title: 'Reminder', body: item.message.e2ee ? 'A message you saved' : item.message.body.replace(/<[@#!][^>]+>/g, '').slice(0, 180) || 'A message you saved', url: `/saved` });
    emitTo([r.user_id], 'saved:update');
  }

  // Disappearing messages.
  for (const m of all<{ id: number }>('SELECT id FROM messages WHERE expires_at IS NOT NULL AND expires_at <= ? LIMIT 500', t)) removeMessage(m.id);

  // Statuses and notification pauses that ran out: tell everyone who can see them.
  for (const u of all<{ id: number }>('SELECT id FROM users WHERE status_expires_at IS NOT NULL AND status_expires_at <= ?', t)) {
    run('UPDATE users SET status_text = NULL, status_emoji = NULL, status_expires_at = NULL WHERE id = ?', u.id);
    const user = getUser(u.id);
    if (user) emitTo(peersOf(u.id), 'user:update', user);
  }
  for (const u of all<{ id: number }>('SELECT id FROM users WHERE dnd_until IS NOT NULL AND dnd_until <= ?', t)) {
    run('UPDATE users SET dnd_until = NULL WHERE id = ?', u.id);
    const user = getUser(u.id);
    if (user) emitTo(peersOf(u.id), 'user:update', user);
  }
  void one;
}

export function startJobs() {
  const timer = setInterval(() => { try { runJobs(); } catch (e) { console.error('background jobs failed', e); } }, 10_000);
  timer.unref();
  setTimeout(() => { try { runJobs(); } catch {} }, 2000).unref();
}
