import type { Message, SavedItem } from '@nerlo/shared';
import { BRAND, inDnd } from '@nerlo/shared';
import { decrypted } from './e2ee';
import { get, displayName, toast } from './store';
import { plainText } from './plain';
import { setMobileBadge } from './mobile';

let audio: AudioContext | null = null;
function chime() {
  try {
    audio ??= new AudioContext();
    const t = audio.currentTime;
    for (const [i, f] of [660, 880].entries()) {
      const o = audio.createOscillator(); const g = audio.createGain();
      o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0, t + i * 0.09); g.gain.linearRampToValueAtTime(0.06, t + i * 0.09 + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.09 + 0.35);
      o.connect(g).connect(audio.destination); o.start(t + i * 0.09); o.stop(t + i * 0.09 + 0.4);
    }
  } catch {}
}

export function requestNotificationPermission() {
  if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
}

export async function notifyForMessage(raw: Message) {
  const s = get();
  const me = s.me;
  if (!me || raw.userId === me.id || raw.system) return;
  const c = s.channels[raw.channelId];
  if (!c || c.muted) return;
  const mode = me.prefs.notifications;
  if (mode === 'none' || inDnd(me.dndUntil, me.prefs)) return;
  // Encrypted messages are decrypted here on the device, so the notification can show the text.
  const m = await decrypted(raw);
  const mentioned = m.body.includes(`<@${me.id}>`) || /<!(here|channel|everyone)>/.test(m.body) || c.kind !== 'channel';
  const threadReply = m.parentId && s.messages[m.parentId]?.userId === me.id;
  if (mode === 'mentions' && !mentioned && !threadReply) return;
  if (mode === 'all' && c.kind === 'channel' && !mentioned && !threadReply && m.parentId) return;
  const viewing = document.hasFocus() && location.pathname.endsWith(`/c/${c.id}`);
  if (viewing) return;
  const author = displayName(s.users[m.userId]);
  const org = s.orgs.find((o) => o.id === c.orgId);
  const where = c.kind === 'channel' ? `#${c.name}` : c.kind === 'dm' ? author : 'Group message';
  const title = c.kind === 'dm' ? author : `${author} in ${where}`;
  const body = plainText(m.body, s.users, s.channels).slice(0, 180)
    || (m.attachments.some((a) => a.voice) ? 'Sent a voice message' : m.attachments.length ? `Shared ${m.attachments.length} file${m.attachments.length > 1 ? 's' : ''}` : '')
    || (m.poll ? `Poll: ${m.poll.question}` : m.forward ? 'Forwarded a message' : m.e2ee ? 'Encrypted message' : m.card?.title ?? '');
  if (me.prefs.sounds) chime();
  const native = (window as any).nerloNative;
  const url = `/o/${org?.slug ?? ''}/c/${c.id}${m.parentId ? `?thread=${m.parentId}` : ''}`;
  if (native?.notify) { native.notify({ title, body, url }); return; }
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const n = new Notification(title, { body, tag: `c${c.id}`, icon: '/icon.svg?v=2', silent: true });
  n.onclick = () => { window.focus(); history.pushState(null, '', url); dispatchEvent(new PopStateEvent('popstate')); n.close(); };
}

/** Keep the tab title and app badge in sync with unread counts. */
export function updateBadge() {
  const s = get();
  let mentions = 0; let unread = false;
  for (const c of Object.values(s.channels)) {
    if (c.muted) continue;
    mentions += c.mentions;
    if (c.unread) unread = true;
  }
  const org = s.orgs.find((o) => o.id === s.orgId);
  document.title = `${mentions ? `(${mentions}) ` : unread ? '• ' : ''}${org ? `${org.name} · ` : ''}${BRAND.name}`;
  const native = (window as any).nerloNative;
  native?.setBadge?.(mentions);
  setMobileBadge(mentions);
  (navigator as any).setAppBadge?.(mentions || undefined)?.catch?.(() => {});
}

export async function notifyReminder(item: SavedItem) {
  const s = get();
  const m = await decrypted(item.message);
  const c = s.channels[m.channelId];
  const org = s.orgs.find((o) => o.id === c?.orgId);
  const text = plainText(m.body, s.users, s.channels).slice(0, 160) || 'A message you saved';
  const url = `/o/${org?.slug ?? ''}/c/${m.channelId}?${m.parentId ? `thread=${m.parentId}&` : ''}msg=${m.id}`;
  if (s.me?.prefs.sounds) chime();
  toast(`Reminder: ${text}`);
  const native = (window as any).nerloNative;
  if (native?.notify) { native.notify({ title: 'Reminder', body: text, url }); return; }
  if ('Notification' in window && Notification.permission === 'granted') {
    const n = new Notification('Reminder', { body: text, tag: `r${m.id}`, icon: '/icon.svg?v=2' });
    n.onclick = () => { window.focus(); history.pushState(null, '', url); dispatchEvent(new PopStateEvent('popstate')); n.close(); };
  }
}
