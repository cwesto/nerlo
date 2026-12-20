// Cryptographic building blocks for sign-in and end-to-end encrypted DMs (WebCrypto only, no libraries).
// Kept free of imports so the server's test suite can exercise it directly in Node.
//
//   Password  ─PBKDF2-SHA256(600k)─▶ master ─HKDF─┬─▶ auth key (sent to the server instead of the password)
//                                                 └─▶ enc key  (stays here; encrypts the identity backup)
//   Identity: X25519 (key agreement) + Ed25519 (signatures), generated on the device.
//   Conversation key: random AES-256-GCM key, wrapped for each member with ephemeral X25519 + HKDF.
//   Message: AES-256-GCM under the conversation key, bound (AAD) to channel, sender, key and thread,
//            and signed by the sender's Ed25519 key.

const subtle = () => globalThis.crypto.subtle;
const te = new TextEncoder();
const td = new TextDecoder();

export type Bytes = Uint8Array<ArrayBuffer>;

// ---------- encoding ----------
export function b64(buf: ArrayBuffer | Uint8Array): string {
  const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}
export function unb64(s: string): Bytes {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '='));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export const b64url = (buf: ArrayBuffer | Uint8Array) => b64(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const random = (n: number): Bytes => globalThis.crypto.getRandomValues(new Uint8Array(n));
export function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
const utf8 = (s: string): Bytes => te.encode(s) as Bytes;

/** True when this browser can do everything end-to-end encryption needs (HTTPS + X25519/Ed25519). */
export async function e2eeSupported(): Promise<boolean> {
  try {
    if (!globalThis.crypto?.subtle) return false;
    await subtle().generateKey({ name: 'X25519' }, false, ['deriveBits']);
    await subtle().generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']);
    return true;
  } catch { return false; }
}
export const kdfSupported = () => !!globalThis.crypto?.subtle;

// ---------- password → keys ----------
export const KDF_ITERS = 600_000;

async function hkdfBits(ikm: ArrayBuffer | Uint8Array, info: string, salt: Uint8Array = new Uint8Array()) {
  const k = await subtle().importKey('raw', ikm as BufferSource, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await subtle().deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: salt as BufferSource, info: utf8(info) }, k, 256));
}
async function aesKey(raw: Uint8Array, usages: KeyUsage[] = ['encrypt', 'decrypt']) {
  return subtle().importKey('raw', raw as BufferSource, { name: 'AES-GCM' }, false, usages);
}

export async function derivePasswordKeys(password: string, saltB64: string, iters = KDF_ITERS): Promise<{ authKey: string; encKey: CryptoKey }> {
  const base = await subtle().importKey('raw', utf8(password.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  const master = await subtle().deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: unb64(saltB64), iterations: iters }, base, 256);
  // Key labels below say 'hearth' (the app's name before the rename): changing them would lock out existing accounts and data.
  const auth = await hkdfBits(master, 'hearth-auth-v1');
  const enc = await hkdfBits(master, 'hearth-enc-v1');
  return { authKey: b64url(auth), encKey: await aesKey(enc) };
}
export const newSalt = () => b64(random(16));

// ---------- symmetric helpers ----------
export async function seal(key: CryptoKey, data: Uint8Array, aad?: string): Promise<{ iv: string; ct: string }> {
  const iv = random(12);
  const ct = await subtle().encrypt({ name: 'AES-GCM', iv, ...(aad ? { additionalData: utf8(aad) } : {}) }, key, data as BufferSource);
  return { iv: b64(iv), ct: b64(ct) };
}
export async function open(key: CryptoKey, box: { iv: string; ct: string }, aad?: string): Promise<Bytes> {
  return new Uint8Array(await subtle().decrypt({ name: 'AES-GCM', iv: unb64(box.iv), ...(aad ? { additionalData: utf8(aad) } : {}) }, key, unb64(box.ct)));
}

// ---------- identity ----------
export interface IdentitySecret { x: string; e: string; xp: string; ep: string } // pkcs8 private + raw public, base64
export interface Identity { xPriv: CryptoKey; ePriv: CryptoKey; xPub: string; ePub: string }

export async function generateIdentity(): Promise<IdentitySecret> {
  const x = await subtle().generateKey({ name: 'X25519' }, true, ['deriveBits']) as CryptoKeyPair;
  const e = await subtle().generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']) as CryptoKeyPair;
  return {
    x: b64(await subtle().exportKey('pkcs8', x.privateKey)), e: b64(await subtle().exportKey('pkcs8', e.privateKey)),
    xp: b64(await subtle().exportKey('raw', x.publicKey)), ep: b64(await subtle().exportKey('raw', e.publicKey)),
  };
}

/** Non-extractable runtime keys from the secret. */
export async function importIdentity(s: IdentitySecret): Promise<Identity> {
  return {
    xPriv: await subtle().importKey('pkcs8', unb64(s.x), { name: 'X25519' }, false, ['deriveBits']),
    ePriv: await subtle().importKey('pkcs8', unb64(s.e), { name: 'Ed25519' }, false, ['sign']),
    xPub: s.xp, ePub: s.ep,
  };
}

/** The identity secret encrypted under a wrapping key (the password's enc key, or this device's key). */
export async function wrapIdentity(s: IdentitySecret, key: CryptoKey): Promise<string> {
  return JSON.stringify({ v: 1, ...(await seal(key, utf8(JSON.stringify(s)), 'hearth-identity-v1')) });
}
export async function unwrapIdentity(blob: string, key: CryptoKey): Promise<IdentitySecret> {
  const box = JSON.parse(blob);
  return JSON.parse(td.decode(await open(key, box, 'hearth-identity-v1')));
}

// ---------- conversation keys ----------
export const newConversationKey = () => random(32);
export const importConversationKey = (raw: Uint8Array) => aesKey(raw);
export const newKeyId = () => b64url(random(12));

const wrapContext = (channelId: number, keyId: string, userId: number, userKeyId: number) => `hearth-wrap-v1|${channelId}|${keyId}|${userId}|${userKeyId}`;

/** Encrypt a conversation key to one member's X25519 public key. */
export async function wrapFor(raw: Uint8Array, recipientXPub: string, ctx: { channelId: number; keyId: string; userId: number; userKeyId: number }): Promise<string> {
  const eph = await subtle().generateKey({ name: 'X25519' }, true, ['deriveBits']) as CryptoKeyPair;
  const ephPub = new Uint8Array(await subtle().exportKey('raw', eph.publicKey));
  const pub = await subtle().importKey('raw', unb64(recipientXPub), { name: 'X25519' }, false, []);
  const shared = await subtle().deriveBits({ name: 'X25519', public: pub }, eph.privateKey, 256);
  const context = wrapContext(ctx.channelId, ctx.keyId, ctx.userId, ctx.userKeyId);
  const k = await aesKey(await hkdfBits(shared, context, concat(ephPub, unb64(recipientXPub))));
  return JSON.stringify({ e: b64(ephPub), ...(await seal(k, raw, context)) });
}

export async function unwrapFor(wrapped: string, me: Identity, ctx: { channelId: number; keyId: string; userId: number; userKeyId: number }): Promise<CryptoKey> {
  const w = JSON.parse(wrapped) as { e: string; iv: string; ct: string };
  const ephPub = await subtle().importKey('raw', unb64(w.e), { name: 'X25519' }, false, []);
  const shared = await subtle().deriveBits({ name: 'X25519', public: ephPub }, me.xPriv, 256);
  const context = wrapContext(ctx.channelId, ctx.keyId, ctx.userId, ctx.userKeyId);
  const k = await aesKey(await hkdfBits(shared, context, concat(unb64(w.e), unb64(me.xPub))));
  return importConversationKey(await open(k, w, context));
}

// ---------- messages ----------
export interface EnvelopeLike { v: 1; k: string; sk: number; iv: string; ct: string; sig: string }
export interface MsgContext { channelId: number; senderId: number; keyId: string; parentId: number | null }
const msgAad = (c: MsgContext) => `hearth-msg-v1|${c.channelId}|${c.senderId}|${c.keyId}|${c.parentId ?? 0}`;

export async function encryptMessage(payload: unknown, key: CryptoKey, ctx: MsgContext, signer: { ePriv: CryptoKey; keyId: number }): Promise<EnvelopeLike> {
  const aad = msgAad(ctx);
  const box = await seal(key, utf8(JSON.stringify(payload)), aad);
  const sig = await subtle().sign({ name: 'Ed25519' }, signer.ePriv, concat(utf8(aad), unb64(box.iv), unb64(box.ct)));
  return { v: 1, k: ctx.keyId, sk: signer.keyId, iv: box.iv, ct: box.ct, sig: b64(sig) };
}

/** Decrypts and checks the signature. `verified` is false when the signature doesn't match the sender's key. */
export async function decryptMessage<T>(env: EnvelopeLike, key: CryptoKey, ctx: MsgContext, senderEdPub: string | null): Promise<{ payload: T; verified: boolean }> {
  const aad = msgAad(ctx);
  const plain = await open(key, env, aad);
  let verified = false;
  if (senderEdPub) {
    try {
      const pub = await subtle().importKey('raw', unb64(senderEdPub), { name: 'Ed25519' }, false, ['verify']);
      verified = await subtle().verify({ name: 'Ed25519' }, pub, unb64(env.sig), concat(utf8(aad), unb64(env.iv), unb64(env.ct)));
    } catch { verified = false; }
  }
  return { payload: JSON.parse(td.decode(plain)) as T, verified };
}

// ---------- files ----------
export async function encryptFile(data: ArrayBuffer): Promise<{ blob: Bytes; key: string; iv: string }> {
  const raw = random(32);
  const iv = random(12);
  const ct = await subtle().encrypt({ name: 'AES-GCM', iv }, await aesKey(raw), data);
  return { blob: new Uint8Array(ct), key: b64(raw), iv: b64(iv) };
}
export async function decryptFile(data: ArrayBuffer, keyB64: string, ivB64: string): Promise<ArrayBuffer> {
  return subtle().decrypt({ name: 'AES-GCM', iv: unb64(ivB64) }, await aesKey(unb64(keyB64)), data);
}

// ---------- verification ----------
async function userDigits(userId: number, xPub: string, ePub: string): Promise<string[]> {
  let h: Uint8Array = concat(utf8(`hearth-safety-v1|${userId}|`), unb64(xPub), unb64(ePub));
  for (let i = 0; i < 1024; i++) h = new Uint8Array(await subtle().digest('SHA-512', h as BufferSource));
  const groups: string[] = [];
  for (let i = 0; i < 6; i++) {
    const n = h.subarray(i * 5, i * 5 + 5).reduce((acc, b) => acc * 256 + b, 0);
    groups.push(String(n % 100000).padStart(5, '0'));
  }
  return groups;
}

/** A 60-digit safety number two people compare (same on both sides). */
export async function safetyNumber(a: { userId: number; xPub: string; ePub: string }, b: { userId: number; xPub: string; ePub: string }): Promise<string[]> {
  const [first, second] = a.userId < b.userId ? [a, b] : [b, a];
  return [...await userDigits(first.userId, first.xPub, first.ePub), ...await userDigits(second.userId, second.xPub, second.ePub)];
}

/** Short fingerprint of one person's keys, for noticing changes. */
export async function fingerprint(xPub: string, ePub: string): Promise<string> {
  const h = new Uint8Array(await subtle().digest('SHA-256', concat(unb64(xPub), unb64(ePub))));
  return b64url(h.subarray(0, 12));
}
