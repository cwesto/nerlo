import { create } from 'zustand';
import type { Channel, CustomEmoji, Huddle, ID, Me, Message, MyJoinRequest, Org, PendingInvite, Prefs, Role, User } from '@hearth/shared';
import { DEFAULT_PREFS } from '@hearth/shared';
import type { ClientMessage } from './e2ee';

export interface MessageList { ids: ID[]; hasMoreBefore: boolean; hasMoreAfter: boolean; loaded: boolean }
export type Panel = { kind: 'thread'; id: ID } | { kind: 'members' } | { kind: 'pins' } | { kind: 'search'; q: string } | { kind: 'profile'; userId: ID } | { kind: 'activity' } | null;
export type Modal =
  | { kind: 'settings'; tab?: string }
  | { kind: 'org-settings'; tab?: string }
  | { kind: 'create-org' }
  | { kind: 'join-org' }
  | { kind: 'create-channel'; groupId?: ID | null }
  | { kind: 'browse-channels' }
  | { kind: 'new-dm' }
  | { kind: 'channel-details'; channelId: ID }
  | { kind: 'invite' }
  | { kind: 'create-group' }
  | { kind: 'admin' }
  | { kind: 'shortcuts' }
  | { kind: 'image'; url: string; name: string }
  | { kind: 'unlock' }
  | { kind: 'safety'; userId: ID }
  | { kind: 'forward'; messageId: ID }
  | { kind: 'poll'; channelId: ID; parentId?: ID | null }
  | { kind: 'remind'; messageId: ID }
  | null;

interface State {
  me: Me | null;
  orgs: Org[];
  orgId: ID | null;
  users: Record<ID, User>;
  members: Record<ID, Record<ID, Role>>; // orgId -> userId -> role
  channels: Record<ID, Channel>;
  messages: Record<ID, ClientMessage>;
  lists: Record<ID, MessageList>; // channelId -> main timeline
  threads: Record<ID, ID[]>; // rootId -> reply ids
  online: Set<ID>;
  typing: Record<string, Record<ID, number>>; // `${channelId}:${parentId ?? 0}` -> userId -> expires
  huddles: Record<ID, Huddle>;
  emoji: Record<ID, CustomEmoji[]>;
  invites: PendingInvite[];
  joinRequests: MyJoinRequest[]; // mine, waiting for an admin
  pendingApprovals: Record<ID, number>; // orgId -> join requests waiting for me to review (if I may)
  panel: Panel;
  modal: Modal;
  connected: boolean;
  sidebarOpen: boolean; // mobile
  toasts: { id: number; text: string; tone?: 'error' | 'ok' }[];
}

export const useStore = create<State>(() => ({
  me: null, orgs: [], orgId: null, users: {}, members: {}, channels: {}, messages: {}, lists: {}, threads: {},
  online: new Set(), typing: {}, huddles: {}, emoji: {}, invites: [], joinRequests: [], pendingApprovals: {}, panel: null, modal: null, connected: false, sidebarOpen: false, toasts: [],
}));

export const set = useStore.setState;
export const get = useStore.getState;

export function upsertUsers(list: User[]) {
  set((s) => {
    const users = { ...s.users };
    for (const u of list) users[u.id] = { ...users[u.id], ...u };
    return { users };
  });
}

export function upsertChannel(c: Channel) {
  set((s) => ({ channels: { ...s.channels, [c.id]: c } }));
}

export function removeChannel(id: ID) {
  set((s) => { const channels = { ...s.channels }; delete channels[id]; return { channels }; });
}

// End-to-end encrypted messages are swapped for their decrypted form on the way in (see e2ee.ts).
let transform: (m: Message) => Message = (m) => m;
export const setMessageTransform = (fn: (m: Message) => Message) => { transform = fn; };

export function upsertMessages(list: Message[]) {
  if (!list.length) return;
  set((s) => {
    const messages = { ...s.messages };
    for (const m of list) messages[m.id] = transform(m);
    return { messages };
  });
}

/** Insert ids into a sorted list without duplicates. */
export function mergeIds(a: ID[], b: ID[]): ID[] {
  const out = new Set(a);
  for (const id of b) out.add(id);
  return [...out].sort((x, y) => x - y);
}

export function addMessage(raw: Message) {
  const m = transform(raw);
  set((s) => {
    const messages = { ...s.messages, [m.id]: m };
    if (m.parentId) {
      const t = s.threads[m.parentId];
      return { messages, threads: t ? { ...s.threads, [m.parentId]: mergeIds(t, [m.id]) } : s.threads };
    }
    const l = s.lists[m.channelId];
    // Only append live messages if we're showing the latest page.
    if (!l || l.hasMoreAfter) return { messages };
    return { messages, lists: { ...s.lists, [m.channelId]: { ...l, ids: mergeIds(l.ids, [m.id]) } } };
  });
}

export function deleteMessage(id: ID, channelId: ID, parentId: ID | null) {
  set((s) => {
    const messages = { ...s.messages };
    delete messages[id];
    if (parentId) {
      const t = s.threads[parentId];
      return { messages, threads: t ? { ...s.threads, [parentId]: t.filter((x) => x !== id) } : s.threads };
    }
    const l = s.lists[channelId];
    const panel = s.panel?.kind === 'thread' && s.panel.id === id ? null : s.panel;
    return { messages, panel, lists: l ? { ...s.lists, [channelId]: { ...l, ids: l.ids.filter((x) => x !== id) } } : s.lists };
  });
}

let toastId = 0;
export function toast(text: string, tone?: 'error' | 'ok') {
  const id = ++toastId;
  set((s) => ({ toasts: [...s.toasts, { id, text, tone }] }));
  setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), tone === 'error' ? 6000 : 3500);
}

export function errorToast(e: unknown) {
  toast(e instanceof Error ? e.message : String(e), 'error');
}

export const usePrefs = (): Prefs => useStore((s) => s.me?.prefs ?? DEFAULT_PREFS);
export const useOrg = () => useStore((s) => s.orgs.find((o) => o.id === s.orgId) ?? null);
export const useUser = (id: ID | null | undefined) => useStore((s) => (id ? s.users[id] : undefined));

export function displayName(u: User | undefined) {
  return u ? u.displayName || u.username : 'Unknown';
}
