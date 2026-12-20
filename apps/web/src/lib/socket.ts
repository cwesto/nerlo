import { io, type Socket } from 'socket.io-client';
import type { ClientEvents, ServerEvents, Message } from '@nerlo/shared';
import { get, set, upsertChannel, removeChannel, upsertMessages, upsertUsers, addMessage, deleteMessage, toast, displayName } from './store';
import { connection, invalidateOrg, loadLatest, refreshOrgs, reloadEmoji } from './actions';
import { notifyForMessage, notifyReminder } from './notify';
import { invalidateChannel, invalidateUserKeys } from './e2ee';
import { queryClient } from './query';
import { api } from './api';
import { huddle } from './huddle';

export let socket: Socket<ServerEvents, ClientEvents> | null = null;

export function connectSocket() {
  if (socket) return socket;
  const s: Socket<ServerEvents, ClientEvents> = io({ path: '/socket.io', withCredentials: true, transports: ['websocket', 'polling'] });
  socket = s;
  (window as any).__nerloSocket = s;
  let wasConnected = false;

  s.on('connect', () => {
    set({ connected: true });
    connection.epoch++;
    const { orgId, lists } = get();
    // Catch up on messages posted before this socket could hear them: while offline, or (on the first
    // connect) between a channel's history loading and the socket joining.
    for (const id of Object.keys(lists)) loadLatest(Number(id)).catch(() => {});
    if (wasConnected) {
      if (orgId) invalidateOrg(orgId);
      refreshOrgs().catch(() => {});
    }
    wasConnected = true;
  });
  s.on('disconnect', () => set({ connected: false }));
  s.on('connect_error', (e) => { set({ connected: false }); if (e.message === 'unauthorized') location.href = '/login'; });

  s.on('message:new', (m: Message) => {
    const st = get();
    // Ignore echoes of our own optimistic sends; the HTTP response handles those.
    if (st.messages[m.id]) { upsertMessages([m]); return; }
    addMessage(m);
    if (!st.users[m.userId]) invalidateOrg(st.channels[m.channelId]?.orgId ?? st.orgId!);
    notifyForMessage(m);
    // Clear typing indicator for the author.
    const key = `${m.channelId}:${m.parentId ?? 0}`;
    if (st.typing[key]?.[m.userId]) set((x) => { const t = { ...x.typing[key] }; delete t[m.userId]; return { typing: { ...x.typing, [key]: t } }; });
  });
  s.on('message:update', (m) => upsertMessages([m]));
  s.on('message:delete', ({ id, channelId, parentId }) => deleteMessage(id, channelId, parentId));
  s.on('channel:update', (c) => {
    // Public channels we're not in still get updates (for browse); only keep ones we're a member of.
    if (c.isMember || get().channels[c.id]) upsertChannel(c);
  });
  s.on('channel:remove', ({ id }) => removeChannel(id));
  s.on('typing', ({ channelId, userId, parentId }) => {
    const key = `${channelId}:${parentId ?? 0}`;
    set((x) => ({ typing: { ...x.typing, [key]: { ...x.typing[key], [userId]: Date.now() + 4000 } } }));
  });
  s.on('presence', ({ userId, online }) => set((x) => { const o = new Set(x.online); online ? o.add(userId) : o.delete(userId); return { online: o }; }));
  s.on('user:update', (u) => { upsertUsers([u]); const me = get().me; if (me && me.id === u.id) set({ me: { ...me, ...u } }); });
  s.on('org:update', ({ orgId }) => { refreshOrgs().catch(() => {}); invalidateOrg(orgId); queryClient.invalidateQueries({ queryKey: ['org', orgId] }); });
  s.on('org:remove', ({ orgId }) => {
    const wasCurrent = get().orgId === orgId;
    set((x) => ({ orgs: x.orgs.filter((o) => o.id !== orgId) }));
    if (wasCurrent) { toast('You are no longer a member of that organization'); location.href = '/'; }
  });
  s.on('emoji:update', ({ orgId }) => reloadEmoji(orgId).catch(() => {}));
  s.on('groups:update', ({ orgId }) => queryClient.invalidateQueries({ queryKey: ['groups', orgId] }));
  s.on('invite:new', (inv) => {
    set((x) => ({ invites: [inv, ...x.invites.filter((i) => i.id !== inv.id)] }));
    toast(`${displayName(inv.invitedBy)} invited you to ${inv.orgName}`);
  });
  s.on('join:request', ({ orgId }) => {
    queryClient.invalidateQueries({ queryKey: ['org', orgId, 'join-requests'] });
    // Count requests so the admin sees there's someone waiting.
    api.get<unknown[]>(`/api/orgs/${orgId}/join-requests`).then((list) => {
      const prev = get().pendingApprovals[orgId] ?? 0;
      set((x) => ({ pendingApprovals: { ...x.pendingApprovals, [orgId]: list.length } }));
      if (list.length > prev) toast(`Someone asked to join ${get().orgs.find((o) => o.id === orgId)?.name ?? 'your organization'}. Review it in Organization settings → Join requests.`);
    }).catch(() => {});
  });
  s.on('join:resolved', ({ approved, orgName }) => {
    refreshOrgs().catch(() => {});
    toast(approved ? `You’re in! ${orgName} approved your request.` : `${orgName} didn’t approve your request to join.`, approved ? 'ok' : undefined);
  });
  s.on('huddle:state', (h) => {
    set((x) => {
      const huddles = { ...x.huddles };
      if (!h.participants.length) delete huddles[h.channelId]; else huddles[h.channelId] = h as any;
      return { huddles };
    });
    huddle.onState(h as any);
  });
  s.on('channel:keys', ({ channelId }) => invalidateChannel(channelId));
  s.on('user:keys', ({ userId }) => {
    invalidateUserKeys(userId);
    const u = get().users[userId];
    if (u) upsertUsers([{ ...u, e2ee: true }]);
  });
  s.on('reminder', (item) => notifyReminder(item));
  s.on('saved:update', () => queryClient.invalidateQueries({ queryKey: ['saved'] }));
  s.on('scheduled:update', () => queryClient.invalidateQueries({ queryKey: ['scheduled'] }));
  s.on('huddle:signal', (p) => huddle.onSignal(p.from, p.channelId, p.data));
  s.on('huddle:peer-left', (p) => huddle.onPeerLeft(p.userId, p.channelId));
  return s;
}

// Drop expired typing indicators.
setInterval(() => {
  const now = Date.now();
  const typing = get().typing;
  let changed = false;
  const next: typeof typing = {};
  for (const [k, users] of Object.entries(typing)) {
    const kept = Object.fromEntries(Object.entries(users).filter(([, exp]) => exp > now));
    if (Object.keys(kept).length !== Object.keys(users).length) changed = true;
    next[k] = kept;
  }
  if (changed) set({ typing: next });
}, 1500);

let lastTyping = 0;
export function sendTyping(channelId: number, parentId: number | null) {
  if (Date.now() - lastTyping < 2500) return;
  lastTyping = Date.now();
  socket?.emit('typing', { channelId, parentId });
}
