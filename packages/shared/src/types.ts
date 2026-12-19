export type ID = number;

export interface User {
  id: ID;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  statusText: string | null;
  statusEmoji: string | null;
  isBot: boolean;
  isAdmin?: boolean;
  email?: string;
  statusExpiresAt?: number | null;
  dndUntil?: number | null; // notifications paused until (ms)
  e2ee?: boolean; // has end-to-end encryption keys
}

export type Role = 'owner' | 'admin' | 'member';

/**
 * What an admin may do. Owners can do everything; members can do none of it; each admin holds the
 * permissions an owner (or an admin with `roles`) gave them.
 */
export const ADMIN_PERMISSIONS = ['members', 'roles', 'channels', 'moderation', 'settings', 'integrations'] as const;
export type AdminPermission = (typeof ADMIN_PERMISSIONS)[number];

export const PERMISSION_INFO: Record<AdminPermission, { label: string; description: string }> = {
  members: { label: 'Manage members', description: 'Invite people, create invite links, approve or deny join requests, and remove members.' },
  roles: { label: 'Manage admins', description: 'Make members admins and choose their permissions (only permissions they hold themselves).' },
  channels: { label: 'Manage channels and groups', description: 'Rename, archive and change membership of any channel or group.' },
  moderation: { label: 'Moderate messages', description: 'Delete anyone’s messages, close anyone’s polls and remove any custom emoji.' },
  settings: { label: 'Organization settings', description: 'Change the name, icon and color, and whether new members need approval.' },
  integrations: { label: 'Integrations', description: 'Connect GitHub and choose which repositories post to which channels.' },
};

/** Permissions a newly promoted admin gets unless someone picks others. */
export const DEFAULT_ADMIN_PERMISSIONS: AdminPermission[] = ['members', 'channels', 'moderation'];

export function hasPermission(m: { role: Role; permissions?: AdminPermission[] } | null | undefined, p: AdminPermission): boolean {
  if (!m) return false;
  if (m.role === 'owner') return true;
  return m.role === 'admin' && !!m.permissions?.includes(p);
}

/** Holds at least one admin permission (sees organization settings). */
export const isOrgAdmin = (m: { role: Role; permissions?: AdminPermission[] } | null | undefined) =>
  !!m && (m.role === 'owner' || (m.role === 'admin' && !!m.permissions?.length));

export interface Org {
  id: ID;
  name: string;
  slug: string;
  iconUrl: string | null;
  color: string;
  role: Role;
  permissions: AdminPermission[]; // my permissions here (all of them for owners)
  requireApproval: boolean; // people joining with an invite link wait for an admin to approve them
}

export interface OrgMember extends User {
  role: Role;
  permissions: AdminPermission[];
  joinedAt: number;
}

/** Someone asking to join an organization (they used an invite link and an admin must approve them). */
export interface JoinRequest {
  id: ID;
  orgId: ID;
  user: User;
  createdAt: number;
}

/** A request of mine that an admin hasn't answered yet. */
export interface MyJoinRequest {
  id: ID;
  orgId: ID;
  orgName: string;
  orgColor: string;
  createdAt: number;
}

export type ChannelKind = 'channel' | 'dm' | 'group_dm';

export interface Channel {
  id: ID;
  orgId: ID;
  kind: ChannelKind;
  name: string;
  topic: string;
  isPrivate: boolean;
  groupId: ID | null;
  createdAt: number;
  archived: boolean;
  memberIds: ID[];
  isMember: boolean;
  muted: boolean;
  lastReadId: ID;
  lastMessageId: ID;
  unread: number;
  mentions: number;
  e2ee: boolean; // end-to-end encrypted (DMs once every member has keys)
  disappearSeconds: number | null;
  readBy?: Record<ID, ID>; // DMs: other members' last-read message id (when read receipts are on)
  last?: Message | null; // latest message, for the inbox preview (only in the org's conversation list)
}

export interface Group {
  id: ID;
  orgId: ID;
  name: string;
  slug: string;
  description: string;
  emoji: string;
  color: string;
  memberCount: number;
  isMember: boolean;
  createdAt: number;
}

export interface Attachment {
  id: ID;
  name: string;
  mime: string;
  size: number;
  url: string;
  width?: number;
  height?: number;
  voice?: { duration: number; peaks?: number[] }; // a recorded voice message
  // End-to-end encrypted files (only ever inside an encrypted message): the file's own key.
  key?: string;
  iv?: string;
}

export interface Embed {
  url: string;
  title?: string;
  description?: string;
  image?: string;
  siteName?: string;
}

export interface BotCard {
  // Structured content the GitHub bot attaches to its messages.
  kind: 'github';
  color?: string;
  title?: string;
  url?: string;
  repo?: string;
  fields?: { label: string; value: string }[];
  items?: { title: string; url?: string; meta?: string; state?: string }[];
  footer?: string;
  hideBody?: boolean; // body is a plain-text summary for notifications and search; the card says it better
}

export interface Reaction {
  emoji: string; // unicode char or :custom_name:
  userIds: ID[];
}

/** End-to-end encrypted message content, as stored and relayed by the server. */
export interface Envelope {
  v: 1;
  k: string; // conversation key id
  sk: number; // sender's key id (user_keys.id), for the signature
  iv: string;
  ct: string;
  sig: string;
}

/** What an Envelope decrypts to. */
export interface SecretPayload {
  b: string;
  a?: Attachment[];
  f?: Forwarded | null;
}

export interface PollOption { id: string; text: string; votes: ID[] }
export interface Poll { question: string; options: PollOption[]; multi: boolean; closed?: boolean }

export interface Forwarded {
  messageId: ID;
  channelId: ID;
  userId: ID;
  createdAt: number;
  body: string;
  attachments: Attachment[];
}

export type SystemEvent =
  | { type: 'disappearing'; seconds: number | null; by: ID }
  | { type: 'e2ee-on'; by: ID };

export interface Message {
  id: ID;
  channelId: ID;
  userId: ID;
  parentId: ID | null;
  body: string;
  createdAt: number;
  editedAt: number | null;
  deleted: boolean;
  replyCount: number;
  lastReplyAt: number | null;
  replyUserIds: ID[];
  attachments: Attachment[];
  embeds: Embed[];
  card: BotCard | null;
  reactions: Reaction[];
  pinned: boolean;
  e2ee?: Envelope | null;
  poll?: Poll | null;
  forward?: Forwarded | null;
  system?: SystemEvent | null;
  expiresAt?: number | null;
}

export interface SavedItem {
  message: Message;
  remindAt: number | null;
  notified: boolean;
  createdAt: number;
}

export interface ScheduledMessage {
  id: ID;
  channelId: ID;
  parentId: ID | null;
  body: string;
  attachments: Attachment[];
  e2ee: Envelope | null;
  sendAt: number;
  error: string | null;
  createdAt: number;
}

export interface PublicKeys { id: ID; userId: ID; x25519: string; ed25519: string; active: boolean; createdAt: number }

export interface CustomEmoji {
  id: ID;
  orgId: ID;
  name: string;
  url: string;
  createdBy: ID;
}

export interface Invite {
  code: string;
  orgId: ID;
  orgName?: string;
  email: string | null;
  uses: number;
  maxUses: number | null;
  expiresAt: number | null;
  createdAt: number;
}

export interface GithubSubscription {
  id: ID;
  channelId: ID;
  repo: string;
  events: GithubEvent[];
  createdAt: number;
}

export type GithubEvent = 'push' | 'pull_request' | 'issues' | 'release' | 'workflow_run' | 'issue_comment' | 'review';

export interface Prefs {
  theme: 'system' | 'light' | 'dark' | 'dim' | 'paper' | 'midnight' | 'contrast';
  accent: string;
  density: 'cozy' | 'compact';
  fontSize: number;
  font: 'figtree' | 'system' | 'humanist' | 'serif' | 'mono';
  sidebar: 'match' | 'tinted' | 'dark';
  clock24: boolean;
  showAvatars: boolean;
  enterToSend: boolean;
  reduceMotion: boolean;
  notifications: 'all' | 'mentions' | 'none';
  radius: 'sharp' | 'soft' | 'round';
  readReceipts: boolean;
  skinTone: number; // 0 = default yellow, 1-5 = Fitzpatrick modifiers
  dndSchedule: { enabled: boolean; start: string; end: string; days: number[] }; // quiet hours, local time
  timezone: string;
  sounds: boolean;
}

export const DEFAULT_PREFS: Prefs = {
  theme: 'system',
  accent: 'ember',
  density: 'cozy',
  fontSize: 15,
  font: 'figtree',
  sidebar: 'match',
  clock24: false,
  showAvatars: true,
  enterToSend: true,
  reduceMotion: false,
  notifications: 'all',
  radius: 'soft',
  readReceipts: true,
  skinTone: 0,
  dndSchedule: { enabled: false, start: '22:00', end: '08:00', days: [0, 1, 2, 3, 4, 5, 6] },
  timezone: '',
  sounds: true,
};

export interface Me extends User {
  email: string;
  isAdmin: boolean;
  prefs: Prefs;
  twoFactor: boolean;
  keyId: ID | null; // my active end-to-end key id
}

// Socket events, server -> client
export interface ServerEvents {
  'message:new': (m: Message) => void;
  'message:update': (m: Message) => void;
  'message:delete': (p: { id: ID; channelId: ID; parentId: ID | null }) => void;
  'channel:update': (c: Channel) => void;
  'channel:remove': (p: { id: ID; orgId: ID }) => void;
  'channel:read': (p: { channelId: ID; lastReadId: ID }) => void;
  'typing': (p: { channelId: ID; userId: ID; parentId: ID | null }) => void;
  'presence': (p: { userId: ID; online: boolean }) => void;
  'user:update': (u: User) => void;
  'org:update': (o: { orgId: ID }) => void;
  'org:remove': (o: { orgId: ID }) => void;
  'emoji:update': (o: { orgId: ID }) => void;
  'groups:update': (o: { orgId: ID }) => void;
  'invite:new': (i: PendingInvite) => void;
  'join:request': (p: { orgId: ID }) => void; // to admins who can approve it
  'join:resolved': (p: { orgId: ID; approved: boolean; orgName: string }) => void; // to the person who asked
  'huddle:state': (h: Huddle | { channelId: ID; participants: [] }) => void;
  'huddle:signal': (p: { from: ID; channelId: ID; data: RTCSignal }) => void;
  'huddle:peer-left': (p: { channelId: ID; userId: ID }) => void;
  'channel:keys': (p: { channelId: ID }) => void;
  'user:keys': (p: { userId: ID }) => void;
  'reminder': (p: SavedItem) => void;
  'saved:update': () => void;
  'scheduled:update': () => void;
}

export interface ClientEvents {
  'typing': (p: { channelId: ID; parentId: ID | null }) => void;
  'huddle:join': (p: { channelId: ID }, ack: (r: { ok: boolean; error?: string; iceServers?: IceServer[]; huddle?: Huddle }) => void) => void;
  'huddle:leave': (p: { channelId: ID }) => void;
  'huddle:signal': (p: { to: ID; channelId: ID; data: RTCSignal }) => void;
  'huddle:media': (p: { channelId: ID; muted: boolean; speaking: boolean; video: boolean }) => void;
}

// Pending in-app invite addressed to a specific user (by username).
export interface PendingInvite {
  id: ID;
  orgId: ID;
  orgName: string;
  orgColor: string;
  invitedBy: User;
  createdAt: number;
}

export interface HuddleParticipant {
  userId: ID;
  muted: boolean;
  speaking: boolean;
  video: boolean; // reserved for future video support
  joinedAt: number;
}

export interface Huddle {
  channelId: ID;
  orgId: ID;
  startedAt: number;
  participants: HuddleParticipant[];
}

export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export type RTCSignal =
  | { type: 'offer' | 'answer'; sdp: string }
  | { type: 'candidate'; candidate: unknown };

/** A desktop installer the server offers on its download page. */
export interface Download {
  platform: 'mac' | 'windows' | 'linux';
  kind: 'dmg' | 'exe' | 'appimage' | 'deb' | 'rpm';
  arch: 'arm64' | 'x64' | 'universal';
  name: string;
  version: string;
  size: number;
  url: string;
  updatedAt: number;
}
