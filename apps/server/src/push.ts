// Apple Push Notifications for the iOS app, sent straight to APNs over HTTP/2 with a token-based (.p8) key.
// Only used when the APNs settings are configured; otherwise everything here is a no-op.
import { connect, type ClientHttp2Session } from 'node:http2';
import { createPrivateKey, sign, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Message } from '@hearth/shared';
import { all, one, run } from './db.ts';
import { config } from './config.ts';
import { isOnline } from './realtime.ts';
import { onMessage } from './messaging.ts';
import { parsePrefs, type ChannelRow } from './model.ts';
import { inDnd } from '@hearth/shared';

export { inDnd };

/** A plain alert push to all of a user's iOS devices (reminders and such). */
export function sendPushTo(userId: number, n: { title: string; body: string; url?: string }) {
  if (!config.apns) return;
  for (const { token } of all<{ token: string }>("SELECT token FROM push_tokens WHERE user_id = ? AND platform = 'ios'", userId))
    sendApns(token, { aps: { alert: { title: n.title, body: n.body }, sound: 'default' }, url: n.url }).catch(() => {});
}

let key: KeyObject | null = null;
let jwt: { token: string; at: number } | null = null;
let session: ClientHttp2Session | null = null;

export const pushEnabled = () => !!config.apns;

function loadKey() {
  if (key || !config.apns) return key;
  try { key = createPrivateKey(readFileSync(config.apns.keyFile)); } catch (e) { console.warn('APNs key could not be read; push is off.', (e as Error).message); config.apns = null; }
  return key;
}

function bearer(): string {
  // APNs tokens are valid for an hour; refresh every 50 minutes.
  if (jwt && Date.now() - jwt.at < 50 * 60e3) return jwt.token;
  const a = config.apns!;
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const input = `${b64({ alg: 'ES256', kid: a.keyId })}.${b64({ iss: a.teamId, iat: Math.floor(Date.now() / 1000) })}`;
  const sig = sign('sha256', Buffer.from(input), { key: loadKey()!, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  jwt = { token: `${input}.${sig}`, at: Date.now() };
  return jwt.token;
}

function client(): ClientHttp2Session {
  if (session && !session.closed && !session.destroyed) return session;
  session = connect(config.apns!.production ? 'https://api.push.apple.com' : 'https://api.sandbox.push.apple.com');
  session.on('error', () => { session = null; });
  session.on('goaway', () => { session = null; });
  session.setTimeout(10 * 60e3, () => { session?.close(); session = null; });
  return session;
}

export function sendApns(token: string, payload: object): Promise<number> {
  return new Promise((resolve) => {
    if (!loadKey()) return resolve(0);
    try {
      const req = client().request({
        ':method': 'POST', ':path': `/3/device/${token}`,
        authorization: `bearer ${bearer()}`, 'apns-topic': config.apns!.bundleId, 'apns-push-type': 'alert', 'apns-priority': '10',
      });
      req.setEncoding('utf8');
      let status = 0;
      req.on('response', (h) => { status = Number(h[':status']); });
      req.on('data', () => {});
      req.on('end', () => {
        // 410 = token no longer valid (app removed); 400 BadDeviceToken = wrong environment.
        if (status === 410 || status === 400) run('DELETE FROM push_tokens WHERE token = ?', token);
        resolve(status);
      });
      req.on('error', () => resolve(0));
      req.end(JSON.stringify(payload));
    } catch { resolve(0); }
  });
}

// Readable preview of a stored message body: <@12> → @Name, <#3> → #channel.
function preview(body: string): string {
  return body
    .replace(/<@(\d+)>/g, (_, id) => '@' + (one<{ display_name: string }>('SELECT display_name FROM users WHERE id = ?', Number(id))?.display_name ?? 'someone'))
    .replace(/<#(\d+)>/g, (_, id) => '#' + (one<{ name: string }>('SELECT name FROM channels WHERE id = ?', Number(id))?.name ?? 'channel'))
    .replace(/<!(here|channel|everyone)>/g, '@$1')
    .replace(/[*_~`>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
}

function unreadMentions(userId: number): number {
  return one<{ n: number }>(`SELECT COUNT(*) AS n FROM mentions m JOIN messages x ON x.id = m.message_id
    JOIN channel_members cm ON cm.channel_id = m.channel_id AND cm.user_id = m.user_id
    WHERE m.user_id = ? AND x.id > cm.last_read_id AND x.deleted = 0`, userId)?.n ?? 0;
}

export function startPush() {
  if (!config.apns) return;
  console.log(`APNs push on (${config.apns.production ? 'production' : 'sandbox'})`);
  onMessage((m: Message, c: ChannelRow) => {
    const targets = all<{ user_id: number; prefs: string; muted: number; dnd_until: number | null }>(`SELECT mn.user_id, u.prefs, u.dnd_until, COALESCE(cm.muted, 0) AS muted FROM mentions mn
      JOIN users u ON u.id = mn.user_id LEFT JOIN channel_members cm ON cm.channel_id = mn.channel_id AND cm.user_id = mn.user_id
      WHERE mn.message_id = ?`, m.id);
    if (!targets.length) return;
    const author = one<{ display_name: string }>('SELECT display_name FROM users WHERE id = ?', m.userId)?.display_name ?? 'Someone';
    const org = one<{ slug: string; name: string }>('SELECT slug, name FROM orgs WHERE id = ?', c.org_id);
    const where = c.kind === 'channel' ? `${author} in #${c.name}` : author;
    const body = m.e2ee ? 'Sent you an encrypted message' : preview(m.body) || (m.poll ? `Poll: ${m.poll.question}` : '') || (m.attachments.length ? `Sent ${m.attachments.length === 1 ? 'a file' : `${m.attachments.length} files`}` : 'New message');
    for (const t of targets) {
      // Online users already get the notification from the app itself.
      if (isOnline(t.user_id) || t.muted) continue;
      const prefs = parsePrefs(t.prefs);
      if (prefs.notifications === 'none' || inDnd(t.dnd_until, prefs)) continue;
      const tokens = all<{ token: string }>("SELECT token FROM push_tokens WHERE user_id = ? AND platform = 'ios'", t.user_id);
      if (!tokens.length) continue;
      const payload = {
        aps: { alert: { title: where, subtitle: org?.name, body }, sound: 'default', badge: unreadMentions(t.user_id), 'thread-id': `c${c.id}` },
        url: `/o/${org?.slug}/c/${c.id}${m.parentId ? `?thread=${m.parentId}` : ''}`,
      };
      for (const { token } of tokens) sendApns(token, payload).catch(() => {});
    }
  });
}
