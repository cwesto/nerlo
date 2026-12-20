// End-to-end encryption state for this device: unlocking keys, conversation keys, and decrypting
// messages as they arrive. Decrypted text lives only in memory.
import { create } from 'zustand';
import type { Attachment, Channel, Envelope, ID, Message, PublicKeys, SecretPayload } from '@nerlo/shared';
import * as C from './crypto';
import { api } from './api';
import { get as getStore, setMessageTransform, upsertMessages, toast } from './store';

export type E2eeStatus = 'starting' | 'unsupported' | 'locked' | 'ready';

interface E2eeState {
  status: E2eeStatus;
  keyId: ID | null;
  /** People whose keys changed since this device last saw them (userId → true). */
  changed: Record<ID, boolean>;
  verified: Record<ID, string>; // userId → fingerprint the user confirmed
}
export const useE2ee = create<E2eeState>(() => ({ status: 'starting', keyId: null, changed: {}, verified: loadVerified() }));
const setE = useE2ee.setState;
const getE = useE2ee.getState;

/** Messages as the UI sees them: decrypted fields merged in, plus how decryption went. */
export type DecState = 'ok' | 'pending' | 'locked' | 'failed' | 'unverified';
export interface ClientMessage extends Message { dec?: DecState; decError?: string; pending?: boolean; failed?: boolean }

// ---------- device storage (IndexedDB holds non-extractable keys) ----------
interface DeviceRecord { userId: ID; keyId: ID; identity: C.Identity; deviceKey: CryptoKey; sealed: string }
// Storage names keep the app's pre-rename name, so devices keep their keys and trust records.
const DB = 'hearth-e2ee';
function idb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('device', { keyPath: 'userId' });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function idbGet(userId: ID): Promise<DeviceRecord | undefined> {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const q = db.transaction('device').objectStore('device').get(userId);
    q.onsuccess = () => resolve(q.result); q.onerror = () => reject(q.error);
  });
}
async function idbPut(rec: DeviceRecord) {
  const db = await idb();
  await new Promise<void>((resolve, reject) => {
    const t = db.transaction('device', 'readwrite'); t.objectStore('device').put(rec);
    t.oncomplete = () => resolve(); t.onerror = () => reject(t.error);
  });
}
export async function forgetDevice() {
  try { const db = await idb(); db.transaction('device', 'readwrite').objectStore('device').clear(); } catch {}
  me = null; channelInfo.clear(); channelKeys.clear(); plain.clear();
}

let me: DeviceRecord | null = null;
let pendingEncKey: CryptoKey | null = null; // from the sign-in form; never stored

/** The sign-in form hands over the password-derived key before the app boots. */
export const setPendingEncKey = (k: CryptoKey | null) => { pendingEncKey = k; };

async function adopt(secret: C.IdentitySecret, keyId: ID, userId: ID) {
  const deviceKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const rec: DeviceRecord = { userId, keyId, identity: await C.importIdentity(secret), deviceKey, sealed: await C.wrapIdentity(secret, deviceKey) };
  await idbPut(rec);
  me = rec;
  setE({ status: 'ready', keyId });
  redecryptAll();
}

async function createKeys(userId: ID, encKey: CryptoKey) {
  const secret = await C.generateIdentity();
  // The private keys are stored on the server encrypted with the password, so any device can unlock them by signing in.
  const keys = await api.put<PublicKeys>('/api/me/keys', { x25519: secret.xp, ed25519: secret.ep, backup: await C.wrapIdentity(secret, encKey) });
  await adopt(secret, keys.id, userId);
}

/** Works out whether this device can read encrypted messages yet (at sign-in and after each app start). */
export function initE2ee(userId: ID): Promise<void> {
  return initInner(userId).catch((e) => {
    // Never leave messages stuck on "Decrypting…".
    if (getE().status === 'starting') setE({ status: 'locked' });
    throw e;
  });
}

async function initInner(userId: ID) {
  if (!(await C.e2eeSupported())) { setE({ status: 'unsupported' }); return; }
  const encKey = pendingEncKey;
  pendingEncKey = null;
  const server = await api.get<{ keys: PublicKeys | null; backup: string | null }>('/api/me/keys');
  const local = await idbGet(userId).catch(() => undefined);
  if (local && server.keys && local.keyId === server.keys.id) { me = local; setE({ status: 'ready', keyId: local.keyId }); redecryptAll(); return; }
  if (!encKey) { setE({ status: 'locked', keyId: server.keys?.id ?? null }); return; }
  if (!server.keys || !server.backup) { await createKeys(userId, encKey); return; }
  try {
    await adopt(await C.unwrapIdentity(server.backup, encKey), server.keys.id, userId);
  } catch {
    // An admin reset the password, so the stored keys are still locked with the old one.
    // Start fresh: new keys for new messages; messages encrypted before the reset can't be read.
    channelInfo.clear(); channelKeys.clear();
    await createKeys(userId, encKey);
    toast('Your password was reset, so you have new encryption keys. Encrypted messages from before the reset can’t be opened.');
  }
}

/** Password → keys for this device (for sessions that started before, or after the keys were cleared). */
export async function unlockWithPassword(userId: ID, password: string) {
  let kdf = await api.get<{ salt: string | null; iters: number }>('/api/me/kdf');
  if (!kdf.salt) {
    const salt = C.newSalt();
    const { authKey } = await C.derivePasswordKeys(password, salt, kdf.iters);
    await api.post('/api/me/kdf-upgrade', { current: password, salt, iters: kdf.iters, authKey });
    kdf = { salt, iters: kdf.iters };
  }
  const { authKey, encKey } = await C.derivePasswordKeys(password, kdf.salt!, kdf.iters);
  await api.post('/api/me/verify-password', { password: authKey });
  pendingEncKey = encKey;
  await initE2ee(userId);
}

/** Start over with new keys. Messages encrypted to the old keys can no longer be read. */
export async function resetKeys(userId: ID, password: string) {
  const kdf = await api.get<{ salt: string | null; iters: number }>('/api/me/kdf');
  if (!kdf.salt) throw new Error('Unlock with your password first');
  const d = await C.derivePasswordKeys(password, kdf.salt, kdf.iters);
  await api.post('/api/me/verify-password', { password: d.authKey });
  channelInfo.clear(); channelKeys.clear();
  await createKeys(userId, d.encKey);
}

/** For a password change: the identity backup re-wrapped under the new password's enc key. */
export async function rewrapBackup(currentEncKey: CryptoKey, newEncKey: CryptoKey): Promise<string | undefined> {
  let secret: C.IdentitySecret | null = null;
  if (me) secret = await C.unwrapIdentity(me.sealed, me.deviceKey);
  else {
    const server = await api.get<{ backup: string | null }>('/api/me/keys');
    if (server.backup) { try { secret = await C.unwrapIdentity(server.backup, currentEncKey); } catch {} }
  }
  return secret ? C.wrapIdentity(secret, newEncKey) : undefined;
}

// ---------- public keys & change detection ----------
const keyById = new Map<ID, Promise<PublicKeys | null>>();
function publicKey(id: ID): Promise<PublicKeys | null> {
  let p = keyById.get(id);
  if (!p) {
    p = api.get<PublicKeys[]>(`/api/keys?ids=${id}`).then((r) => r[0] ?? null).catch(() => { keyById.delete(id); return null; });
    keyById.set(id, p);
  }
  return p;
}

const SEEN = 'hearth.e2ee.seen';
const VERIFIED = 'hearth.e2ee.verified';
function loadVerified(): Record<ID, string> { try { return JSON.parse(localStorage.getItem(VERIFIED) ?? '{}'); } catch { return {}; } }

/** Trust on first use: remember each person's key fingerprint and flag changes. */
async function noticeKeys(list: PublicKeys[]) {
  let seen: Record<string, string> = {};
  try { seen = JSON.parse(localStorage.getItem(SEEN) ?? '{}'); } catch {}
  const changed = { ...getE().changed };
  let dirty = false;
  for (const k of list) {
    if (k.userId === getStore().me?.id) continue;
    const fp = await C.fingerprint(k.x25519, k.ed25519);
    if (seen[k.userId] && seen[k.userId] !== fp) { changed[k.userId] = true; dirty = true; }
    seen[k.userId] = fp;
  }
  localStorage.setItem(SEEN, JSON.stringify(seen));
  if (dirty) setE({ changed });
}
export function dismissKeyChange(userId: ID) {
  const changed = { ...getE().changed }; delete changed[userId]; setE({ changed });
}
export async function markVerified(userId: ID, keys: PublicKeys) {
  const verified = { ...getE().verified, [userId]: await C.fingerprint(keys.x25519, keys.ed25519) };
  localStorage.setItem(VERIFIED, JSON.stringify(verified));
  setE({ verified });
  dismissKeyChange(userId);
}
export async function isVerified(userId: ID, keys: PublicKeys) {
  return getE().verified[userId] === await C.fingerprint(keys.x25519, keys.ed25519);
}

export async function safetyNumberWith(userId: ID): Promise<{ digits: string[]; theirs: PublicKeys } | null> {
  if (!me) return null;
  const [theirs] = await api.get<PublicKeys[]>(`/api/keys?userIds=${userId}`);
  if (!theirs) return null;
  const digits = await C.safetyNumber({ userId: me.userId, xPub: me.identity.xPub, ePub: me.identity.ePub }, { userId, xPub: theirs.x25519, ePub: theirs.ed25519 });
  return { digits, theirs };
}

// ---------- conversation keys ----------
interface ChannelInfo {
  capable: boolean;
  enabled: boolean;
  members: { userId: ID; keys: PublicKeys | null }[];
  keys: { keyId: string; wrapped: string; userKeyId: ID }[];
  latest: { keyId: string; recipients: Record<ID, ID> } | null;
}
const channelInfo = new Map<ID, Promise<ChannelInfo>>();
const channelKeys = new Map<string, Promise<CryptoKey>>();

function info(channelId: ID, fresh = false): Promise<ChannelInfo> {
  let p = fresh ? undefined : channelInfo.get(channelId);
  if (!p) {
    p = api.get<ChannelInfo>(`/api/channels/${channelId}/e2ee`).then((i) => { noticeKeys(i.members.flatMap((m) => (m.keys ? [m.keys] : []))); return i; });
    p.catch(() => channelInfo.delete(channelId));
    channelInfo.set(channelId, p);
  }
  return p;
}
export function invalidateChannel(channelId: ID) { channelInfo.delete(channelId); }
export function invalidateUserKeys(userId: ID) {
  for (const [cid, p] of channelInfo) p.then((i) => { if (i.members.some((m) => m.userId === userId)) channelInfo.delete(cid); }).catch(() => {});
}

async function conversationKey(channelId: ID, keyId: string): Promise<CryptoKey> {
  const cacheKey = `${channelId}|${keyId}`;
  let p = channelKeys.get(cacheKey);
  if (!p) {
    p = (async () => {
      if (!me) throw new Error('locked');
      let i = await info(channelId);
      let mine = i.keys.find((k) => k.keyId === keyId);
      if (!mine) { i = await info(channelId, true); mine = i.keys.find((k) => k.keyId === keyId); }
      if (!mine) throw new Error('This message was encrypted before you joined the conversation');
      if (mine.userKeyId !== me.keyId) throw new Error('This message was encrypted to keys you’ve since reset');
      return C.unwrapFor(mine.wrapped, me.identity, { channelId, keyId, userId: me.userId, userKeyId: me.keyId });
    })();
    p.catch(() => channelKeys.delete(cacheKey));
    channelKeys.set(cacheKey, p);
  }
  return p;
}

export type SendMode = { mode: 'plain' } | { mode: 'e2ee'; keyId: string; key: CryptoKey } | { mode: 'blocked'; reason: string };

/** How to send in this channel right now: plaintext (channels, bots, someone without keys yet) or encrypted. */
export async function sendMode(channel: Channel): Promise<SendMode> {
  if (channel.kind === 'channel') return { mode: 'plain' };
  const i = await info(channel.id);
  if (!i.capable) return { mode: 'plain' };
  const missing = i.members.filter((m) => !m.keys);
  if (missing.length) {
    if (i.enabled) return { mode: 'blocked', reason: 'Someone in this conversation has no encryption keys. Ask them to sign in again.' };
    return { mode: 'plain' };
  }
  const st = getE().status;
  if (!me || st !== 'ready') return { mode: 'blocked', reason: st === 'unsupported' ? 'This browser can’t send encrypted messages. Use HTTPS or the desktop app.' : 'Unlock encrypted messages to send here.' };
  const current = i.latest && i.members.every((m) => i.latest!.recipients[m.userId] === m.keys!.id) ? i.latest.keyId : null;
  if (current) return { mode: 'e2ee', keyId: current, key: await conversationKey(channel.id, current) };
  // Members or their keys changed: make a fresh conversation key for exactly the current members.
  const raw = C.newConversationKey();
  const keyId = C.newKeyId();
  const recipients = await Promise.all(i.members.map(async (m) => ({
    userId: m.userId, userKeyId: m.keys!.id,
    wrapped: await C.wrapFor(raw, m.keys!.x25519, { channelId: channel.id, keyId, userId: m.userId, userKeyId: m.keys!.id }),
  })));
  try {
    await api.post(`/api/channels/${channel.id}/e2ee/keys`, { keyId, recipients });
  } catch (e) {
    channelInfo.delete(channel.id);
    throw e;
  }
  channelInfo.delete(channel.id);
  const key = await C.importConversationKey(raw);
  channelKeys.set(`${channel.id}|${keyId}`, Promise.resolve(key));
  return { mode: 'e2ee', keyId, key };
}

export async function encryptFor(channelId: ID, parentId: ID | null, payload: SecretPayload, mode: Extract<SendMode, { mode: 'e2ee' }>): Promise<Envelope> {
  if (!me) throw new Error('locked');
  return C.encryptMessage(payload, mode.key, { channelId, senderId: me.userId, keyId: mode.keyId, parentId }, { ePriv: me.identity.ePriv, keyId: me.keyId }) as Promise<Envelope>;
}

/** Encrypt a file for an encrypted conversation; returns the bytes to upload and the key to put in the message. */
export async function encryptUpload(file: File) {
  const { blob, key, iv } = await C.encryptFile(await file.arrayBuffer());
  return { file: new File([blob], 'encrypted.bin', { type: 'application/octet-stream' }), key, iv };
}

const fileCache = new Map<string, Promise<string>>();
/** A blob: URL for an encrypted attachment (downloaded and decrypted once per session). */
export function decryptedFileUrl(a: Attachment): Promise<string> {
  let p = fileCache.get(a.url);
  if (!p) {
    p = (async () => {
      const res = await fetch(a.url, { credentials: 'include' });
      if (!res.ok) throw new Error('Download failed');
      const data = await C.decryptFile(await res.arrayBuffer(), a.key!, a.iv!);
      return URL.createObjectURL(new Blob([data], { type: a.mime }));
    })();
    p.catch(() => fileCache.delete(a.url));
    fileCache.set(a.url, p);
  }
  return p;
}

// ---------- decrypting messages into the store ----------
interface Plain { body: string; attachments: Attachment[]; forward: Message['forward']; dec: DecState; decError?: string }
const plain = new Map<string, Plain>();
const inflight = new Set<string>();
const cacheKey = (m: Message) => `${m.id}:${m.editedAt ?? 0}:${m.e2ee?.ct.slice(0, 16)}`;

/** Remember what we just sent, so our own message shows instantly without a decrypt round trip. */
export function rememberSent(m: Message, payload: SecretPayload) {
  plain.set(cacheKey(m), { body: payload.b, attachments: payload.a ?? [], forward: payload.f ?? null, dec: 'ok' });
}

function transform(m: Message): ClientMessage {
  if (!m.e2ee) return m;
  const hit = plain.get(cacheKey(m));
  if (hit) return { ...m, ...hit };
  queueDecrypt(m);
  const st = getE().status;
  return { ...m, body: '', attachments: [], dec: st === 'ready' || st === 'starting' ? 'pending' : 'locked' };
}
setMessageTransform(transform);
useE2ee.subscribe((s, prev) => {
  if (s.status !== prev.status && s.status !== 'ready') upsertMessages(Object.values(getStore().messages).filter((m) => m.e2ee));
});

function queueDecrypt(m: Message) {
  const k = cacheKey(m);
  if (inflight.has(k) || !me) return;
  inflight.add(k);
  decryptOne(m).then((p) => {
    plain.set(k, p);
    const cur = getStore().messages[m.id];
    if (cur && cacheKey(cur) === k) upsertMessages([cur]);
  }).finally(() => inflight.delete(k));
}

async function decryptOne(m: Message): Promise<Plain> {
  const env = m.e2ee!;
  try {
    const key = await conversationKey(m.channelId, env.k);
    const sender = await publicKey(env.sk);
    const signerOk = !!sender && sender.userId === m.userId;
    const { payload, verified } = await C.decryptMessage<SecretPayload>(env, key, { channelId: m.channelId, senderId: m.userId, keyId: env.k, parentId: m.parentId }, signerOk ? sender!.ed25519 : null);
    return { body: payload.b ?? '', attachments: payload.a ?? [], forward: payload.f ?? null, dec: verified ? 'ok' : 'unverified' };
  } catch (e) {
    const msg = e instanceof Error && e.message !== 'locked' && !/operation|decrypt/i.test(e.message) ? e.message : 'This message couldn’t be decrypted on this device';
    return { body: '', attachments: [], forward: null, dec: 'failed', decError: msg };
  }
}

/** Decrypt now (for notifications); resolves to the message with plaintext merged in. */
export async function decrypted(m: Message): Promise<ClientMessage> {
  if (!m.e2ee) return m;
  const k = cacheKey(m);
  const hit = plain.get(k) ?? (me ? await decryptOne(m) : null);
  if (hit) plain.set(k, hit);
  return hit ? { ...m, ...hit } : { ...m, dec: 'locked' };
}

function redecryptAll() {
  const msgs = Object.values(getStore().messages).filter((m) => m.e2ee);
  for (const m of msgs) if (!plain.get(cacheKey(m)) || plain.get(cacheKey(m))!.dec === 'failed') { plain.delete(cacheKey(m)); queueDecrypt(m); }
  upsertMessages(msgs);
}

/** All decrypted messages held in memory, for on-device search of encrypted DMs. */
export function searchDecrypted(q: string, orgId: ID): ClientMessage[] {
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const s = getStore();
  return (Object.values(s.messages) as ClientMessage[])
    .filter((m) => m.e2ee && m.dec === 'ok' && s.channels[m.channelId]?.orgId === orgId)
    .filter((m) => { const t = m.body.toLowerCase(); return terms.every((w) => t.includes(w)); })
    .sort((a, b) => b.id - a.id)
    .slice(0, 50);
}
