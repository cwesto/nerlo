import { forgetPushToken } from './mobile';
import { hasPermission } from '@nerlo/shared';
import type { Channel, CustomEmoji, ID, Me, Message, MyJoinRequest, Org, OrgMember, PendingInvite, Prefs, Attachment, Forwarded, SecretPayload } from '@nerlo/shared';
import { encryptFor, rememberSent, sendMode, forgetDevice, initE2ee, type ClientMessage } from './e2ee';
import { api } from './api';
import { get, set, upsertChannel, upsertMessages, upsertUsers, mergeIds, addMessage, errorToast } from './store';
import { applyPrefs } from './theme';

export async function bootstrap() {
  const r = await api.get<{ user: Me; orgs: Org[]; joinRequests: MyJoinRequest[]; online: ID[]; huddles: any[] }>('/api/bootstrap');
  upsertUsers([r.user]);
  set({ me: r.user, orgs: r.orgs, joinRequests: r.joinRequests ?? [], online: new Set(r.online), huddles: Object.fromEntries(r.huddles.map((h) => [h.channelId, h])) });
  applyPrefs(r.user.prefs);
  api.get<PendingInvite[]>('/api/me/invites').then((invites) => set({ invites })).catch(() => {});
  initE2ee(r.user.id).catch((e) => console.warn('encryption setup failed', e));
  // Quiet hours and reminders use the device's time zone.
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (tz && r.user.prefs.timezone !== tz) updatePrefs({ timezone: tz });
  return r;
}

export async function refreshOrgs() {
  const r = await api.get<{ orgs: Org[]; joinRequests: MyJoinRequest[] }>('/api/bootstrap');
  set({ orgs: r.orgs, joinRequests: r.joinRequests ?? [] });
  return r.orgs;
}

const loadedOrgs = new Set<ID>();
export async function loadOrg(orgId: ID, force = false) {
  if (loadedOrgs.has(orgId) && !force) return;
  loadedOrgs.add(orgId);
  try {
    const [detail, channels, emoji] = await Promise.all([
      api.get<{ org: Org; members: OrgMember[] }>(`/api/orgs/${orgId}`),
      api.get<Channel[]>(`/api/orgs/${orgId}/channels`),
      api.get<CustomEmoji[]>(`/api/orgs/${orgId}/emoji`),
    ]);
    upsertUsers(detail.members);
    // Each conversation's latest message, for the inbox preview (encrypted ones are decrypted on the way in).
    upsertMessages(channels.flatMap((c) => (c.last ? [c.last] : [])));
    set((s) => {
      const chans = { ...s.channels };
      for (const id of Object.keys(chans)) if (chans[+id].orgId === orgId) delete chans[+id];
      for (const c of channels) chans[c.id] = c;
      return {
        channels: chans,
        members: { ...s.members, [orgId]: Object.fromEntries(detail.members.map((m) => [m.id, m.role])) },
        emoji: { ...s.emoji, [orgId]: emoji },
        orgs: s.orgs.map((o) => (o.id === orgId ? detail.org : o)),
      };
    });
    if (hasPermission(detail.org, 'members')) {
      api.get<unknown[]>(`/api/orgs/${orgId}/join-requests`)
        .then((list) => set((s) => ({ pendingApprovals: { ...s.pendingApprovals, [orgId]: list.length } }))).catch(() => {});
    }
  } catch (e) {
    loadedOrgs.delete(orgId);
    throw e;
  }
}

export function invalidateOrg(orgId: ID) {
  loadedOrgs.delete(orgId);
  if (get().orgId === orgId) loadOrg(orgId).catch(() => {});
}

export async function reloadEmoji(orgId: ID) {
  const emoji = await api.get<CustomEmoji[]>(`/api/orgs/${orgId}/emoji`);
  set((s) => ({ emoji: { ...s.emoji, [orgId]: emoji } }));
}

interface Page { messages: Message[]; hasMoreBefore: boolean; hasMoreAfter: boolean }

// Bumped by the socket on every connect. A history load that a connect overlaps may have missed a message
// sent in between (too late for the response, too early for the socket), so it loads once more.
export const connection = { epoch: 0 };

export async function loadLatest(channelId: ID): Promise<void> {
  const epoch = connection.epoch;
  const r = await api.get<Page>(`/api/channels/${channelId}/messages?limit=50`);
  upsertMessages(r.messages);
  set((s) => {
    // Keep what arrived while the request was in flight: live messages newer than this page, and our own
    // unsent ones (negative ids). Replacing the list outright would hide them until the next reload.
    const ids = r.messages.map((m) => m.id);
    const newest = ids.length ? Math.max(...ids) : 0;
    const live = Object.values(s.messages).filter((m) => m.channelId === channelId && !m.parentId && m.id > newest).map((m) => m.id);
    const unsent = (s.lists[channelId]?.ids ?? []).filter((id) => id < 0);
    return { lists: { ...s.lists, [channelId]: { ids: [...mergeIds(ids, live), ...unsent], hasMoreBefore: r.hasMoreBefore, hasMoreAfter: false, loaded: true } } };
  });
  if (connection.epoch !== epoch) return loadLatest(channelId);
}

export async function loadAround(channelId: ID, messageId: ID) {
  const r = await api.get<Page>(`/api/channels/${channelId}/messages?around=${messageId}&limit=60`);
  upsertMessages(r.messages);
  set((s) => ({ lists: { ...s.lists, [channelId]: { ids: r.messages.map((m) => m.id), hasMoreBefore: r.hasMoreBefore, hasMoreAfter: r.hasMoreAfter, loaded: true } } }));
}

export async function loadOlder(channelId: ID) {
  const l = get().lists[channelId];
  if (!l?.hasMoreBefore || !l.ids.length) return;
  const r = await api.get<Page>(`/api/channels/${channelId}/messages?before=${l.ids[0]}&limit=50`);
  upsertMessages(r.messages);
  set((s) => {
    const cur = s.lists[channelId];
    return { lists: { ...s.lists, [channelId]: { ...cur, ids: mergeIds(cur.ids, r.messages.map((m) => m.id)), hasMoreBefore: r.hasMoreBefore } } };
  });
}

export async function loadNewer(channelId: ID) {
  const l = get().lists[channelId];
  if (!l?.hasMoreAfter || !l.ids.length) return;
  const r = await api.get<Page>(`/api/channels/${channelId}/messages?after=${l.ids[l.ids.length - 1]}&limit=50`);
  upsertMessages(r.messages);
  set((s) => {
    const cur = s.lists[channelId];
    return { lists: { ...s.lists, [channelId]: { ...cur, ids: mergeIds(cur.ids, r.messages.map((m) => m.id)), hasMoreAfter: r.hasMoreAfter } } };
  });
}

export async function loadThread(rootId: ID) {
  const r = await api.get<{ root: Message; replies: Message[] }>(`/api/messages/${rootId}/thread`);
  upsertMessages([r.root, ...r.replies]);
  set((s) => ({ threads: { ...s.threads, [rootId]: r.replies.map((m) => m.id) } }));
}

let tempId = -1;
export interface SendOpts { parentId?: ID | null; attachments?: Attachment[]; forward?: Forwarded | null; forwardId?: ID; poll?: { question: string; options: string[]; multi: boolean } }
const retries = new Map<ID, () => Promise<unknown>>();
export const retrySend = (tempMessageId: ID) => retries.get(tempMessageId)?.();
export function discardFailed(id: ID) { retries.delete(id); dropTemp(id); }

function dropTemp(id: ID) {
  set((s) => {
    const m = s.messages[id];
    if (!m) return {};
    const messages = { ...s.messages }; delete messages[id];
    const lists = { ...s.lists };
    if (lists[m.channelId]) lists[m.channelId] = { ...lists[m.channelId], ids: lists[m.channelId].ids.filter((x) => x !== id) };
    const threads = { ...s.threads };
    if (m.parentId && threads[m.parentId]) threads[m.parentId] = threads[m.parentId].filter((x) => x !== id);
    return { messages, lists, threads };
  });
}

/** Turn an encrypted-or-not decision into the request body for a new message. */
async function wireMessage(channelId: ID, body: string, opts: SendOpts) {
  const channel = get().channels[channelId];
  const mode = channel ? await sendMode(channel) : { mode: 'plain' as const };
  if (mode.mode === 'blocked') throw new Error(mode.reason);
  if (mode.mode === 'e2ee') {
    if (opts.poll) throw new Error('Polls aren’t available in end-to-end encrypted conversations');
    const payload: SecretPayload = { b: body, a: opts.attachments ?? [], f: opts.forward ?? null };
    const fileIds = (opts.attachments ?? []).map((a) => a.id).filter((id) => id > 0);
    return { payload, data: { e2ee: await encryptFor(channelId, opts.parentId ?? null, payload, mode), parentId: opts.parentId ?? null, ...(fileIds.length ? { fileIds } : {}) } };
  }
  if ((opts.attachments ?? []).some((a) => a.key)) throw new Error('These files were encrypted for a different conversation. Attach them again.');
  return {
    payload: null,
    data: {
      body, parentId: opts.parentId ?? null,
      attachments: (opts.attachments ?? []).map((a) => ({ id: a.id, ...(a.voice ? { voice: a.voice } : {}) })),
      ...(opts.poll ? { poll: opts.poll } : {}), ...(opts.forwardId ? { forwardId: opts.forwardId } : {}),
    },
  };
}

export async function sendMessage(channelId: ID, body: string, opts: SendOpts = {}): Promise<Message> {
  const me = get().me!;
  const id = tempId--;
  const pending: ClientMessage = {
    id, channelId, userId: me.id, parentId: opts.parentId ?? null, body, createdAt: Date.now(), editedAt: null, deleted: false,
    replyCount: 0, lastReplyAt: null, replyUserIds: [], attachments: opts.attachments ?? [], embeds: [], card: null, reactions: [], pinned: false, pending: true,
    forward: opts.forward ?? null, poll: opts.poll ? { question: opts.poll.question, multi: opts.poll.multi, options: opts.poll.options.map((t, i) => ({ id: String(i), text: t, votes: [] })) } : null,
  };
  // Optimistic: show it right away.
  set((s) => {
    const messages = { ...s.messages, [id]: pending };
    if (pending.parentId) {
      const t = s.threads[pending.parentId] ?? [];
      return { messages, threads: { ...s.threads, [pending.parentId]: [...t, id] } };
    }
    const l = s.lists[channelId];
    return { messages, lists: l ? { ...s.lists, [channelId]: { ...l, ids: [...l.ids, id] } } : s.lists };
  });
  const attempt = async (): Promise<Message> => {
    set((s) => (s.messages[id] ? { messages: { ...s.messages, [id]: { ...s.messages[id], failed: false, pending: true } } } : {}));
    try {
      const { payload, data } = await wireMessage(channelId, body, opts);
      const m = await api.post<Message>(`/api/channels/${channelId}/messages`, data);
      if (payload) rememberSent(m, payload);
      retries.delete(id);
      dropTemp(id);
      addMessage(m);
      return m;
    } catch (e) {
      // Keep it in place, marked as failed, with Retry / Discard.
      set((s) => (s.messages[id] ? { messages: { ...s.messages, [id]: { ...s.messages[id], pending: false, failed: true, decError: e instanceof Error ? e.message : String(e) } } } : {}));
      throw e;
    }
  };
  retries.set(id, () => attempt().catch(() => {}));
  return attempt();
}

/** Schedule a message (encrypted now if the conversation is). */
export async function scheduleMessage(channelId: ID, body: string, sendAt: number, opts: SendOpts = {}) {
  const { data } = await wireMessage(channelId, body, opts);
  if ('poll' in data || 'forwardId' in data) throw new Error('Polls and forwards can’t be scheduled');
  return api.post(`/api/channels/${channelId}/scheduled`, { ...data, sendAt });
}

/** Edit a message, re-encrypting if it's end-to-end encrypted. */
export async function editMessage(m: ClientMessage, body: string) {
  if (m.e2ee) {
    const channel = get().channels[m.channelId];
    const mode = await sendMode(channel);
    if (mode.mode !== 'e2ee') throw new Error(mode.mode === 'blocked' ? mode.reason : 'Can’t re-encrypt this message');
    const payload: SecretPayload = { b: body, a: m.attachments, f: m.forward ?? null };
    const updated = await api.patch<Message>(`/api/messages/${m.id}`, { e2ee: await encryptFor(m.channelId, m.parentId, payload, mode) });
    rememberSent(updated, payload);
    upsertMessages([updated]);
    return;
  }
  upsertMessages([await api.patch<Message>(`/api/messages/${m.id}`, { body })]);
}

export async function toggleReaction(messageId: ID, emoji: string) {
  const m = get().messages[messageId];
  const me = get().me!.id;
  if (m) {
    // Optimistic toggle.
    const reactions = m.reactions.map((r) => ({ ...r, userIds: [...r.userIds] }));
    const r = reactions.find((x) => x.emoji === emoji);
    if (r?.userIds.includes(me)) r.userIds = r.userIds.filter((u) => u !== me);
    else if (r) r.userIds.push(me);
    else reactions.push({ emoji, userIds: [me] });
    upsertMessages([{ ...m, reactions: reactions.filter((x) => x.userIds.length) }]);
  }
  try { upsertMessages([await api.post<Message>(`/api/messages/${messageId}/reactions`, { emoji })]); }
  catch (e) { if (m) upsertMessages([m]); errorToast(e); }
  rememberEmoji(emoji);
}

export function rememberEmoji(emoji: string) {
  try {
    const list: string[] = JSON.parse(localStorage.getItem('hearth.recentEmoji') ?? '[]');
    localStorage.setItem('hearth.recentEmoji', JSON.stringify([emoji, ...list.filter((e) => e !== emoji)].slice(0, 24)));
  } catch {}
}

export function recentEmoji(): string[] {
  try { return JSON.parse(localStorage.getItem('hearth.recentEmoji') ?? '[]'); } catch { return []; }
}

const readTimers = new Map<ID, ReturnType<typeof setTimeout>>();
export function markRead(channelId: ID) {
  const c = get().channels[channelId];
  if (!c || !c.isMember) return;
  if (c.unread === 0 && c.mentions === 0 && c.lastReadId >= c.lastMessageId) return;
  upsertChannel({ ...c, unread: 0, mentions: 0, lastReadId: c.lastMessageId });
  clearTimeout(readTimers.get(channelId));
  readTimers.set(channelId, setTimeout(() => api.post(`/api/channels/${channelId}/read`, {}).catch(() => {}), 300));
}

export async function openDM(orgId: ID, userIds: ID[]) {
  const c = await api.post<Channel>(`/api/orgs/${orgId}/dms`, { userIds });
  upsertChannel(c);
  return c;
}

let prefsTimer: ReturnType<typeof setTimeout> | undefined;
export function updatePrefs(patch: Partial<Prefs>) {
  const me = get().me;
  if (!me) return;
  const prefs = { ...me.prefs, ...patch };
  set({ me: { ...me, prefs } });
  applyPrefs(prefs);
  clearTimeout(prefsTimer);
  pendingPrefs = prefs;
  prefsTimer = setTimeout(() => { pendingPrefs = null; api.put('/api/me/prefs', prefs).catch(errorToast); }, 400);
}

// Don't lose a setting changed just before closing or reloading the page.
let pendingPrefs: Prefs | null = null;
addEventListener('pagehide', () => {
  if (!pendingPrefs) return;
  clearTimeout(prefsTimer);
  fetch('/api/me/prefs', { method: 'PUT', keepalive: true, credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(pendingPrefs) }).catch(() => {});
  pendingPrefs = null;
});

export async function logout() {
  await forgetPushToken();
  await forgetDevice();
  await api.post('/api/auth/logout').catch(() => {});
  location.href = '/login';
}
