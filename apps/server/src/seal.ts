// Encryption at rest. Message text, poll/forward metadata, attachment lists and TOTP secrets are stored
// sealed with AES-256-GCM; uploaded files are encrypted on disk. Keys are derived from the server secret
// (data/secret.key or NERLO_SECRET), so a copied database or backup without that key is unreadable.
//
// End-to-end encrypted DMs are a separate layer: the server only ever sees their ciphertext.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, readFileSync, writeFileSync } from 'node:fs';
import { open, unlink } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Transform, type Readable } from 'node:stream';
import { config } from './config.ts';

const derive = (info: string) => Buffer.from(hkdfSync('sha256', Buffer.from(config.secret), Buffer.alloc(0), info, 32));
// 'hearth' is the app's name before the rename; new labels would make existing data unreadable.
const TEXT_KEY = derive('hearth-at-rest-text-v1');
const FILE_KEY = derive('hearth-at-rest-file-v1');
const PREFIX = 'e1:';

export function sealText(plain: string): string {
  if (!plain) return plain;
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', TEXT_KEY, iv);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return PREFIX + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
}

export function openText(stored: string | null | undefined): string {
  if (!stored) return '';
  if (!stored.startsWith(PREFIX)) return stored; // written before encryption at rest existed
  const buf = Buffer.from(stored.slice(PREFIX.length), 'base64');
  const d = createDecipheriv('aes-256-gcm', TEXT_KEY, buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8');
}

export const isSealed = (s: string | null | undefined) => !!s && s.startsWith(PREFIX);

export function sealJson(v: unknown): string | null {
  return v == null ? null : sealText(JSON.stringify(v));
}
export function openJson<T>(s: string | null | undefined, fallback: T): T {
  if (!s) return fallback;
  try { return JSON.parse(openText(s)) as T; } catch { return fallback; }
}

// ---- files: [12-byte IV][16-byte tag][ciphertext] ----
const HEADER = 28;

/** Encrypts `src` into `dest` (streaming) and removes `src`. */
export async function encryptFile(src: string, dest: string) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', FILE_KEY, iv);
  const out = createWriteStream(dest, { flags: 'w' });
  out.write(Buffer.alloc(HEADER));
  await pipeline(createReadStream(src), c, out);
  const fh = await open(dest, 'r+');
  try { await fh.write(Buffer.concat([iv, c.getAuthTag()]), 0, HEADER, 0); } finally { await fh.close(); }
  if (src !== dest) await unlink(src).catch(() => {});
}

/** In-place, synchronous version for the one-time migration of files uploaded before encryption at rest. */
export function encryptFileSync(path: string) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', FILE_KEY, iv);
  const ct = Buffer.concat([c.update(readFileSync(path)), c.final()]);
  writeFileSync(path, Buffer.concat([iv, c.getAuthTag(), ct]));
}

/** A plaintext stream of an encrypted file, optionally only bytes [start, end] (inclusive). */
export async function decryptFileStream(path: string, range?: { start: number; end: number }): Promise<Readable> {
  const fh = await open(path, 'r');
  const header = Buffer.alloc(HEADER);
  try { await fh.read(header, 0, HEADER, 0); } finally { await fh.close(); }
  const d = createDecipheriv('aes-256-gcm', FILE_KEY, header.subarray(0, 12));
  d.setAuthTag(header.subarray(12, 28));
  const src = createReadStream(path, { start: HEADER });
  const plain = src.pipe(d);
  src.on('error', (e) => plain.destroy(e));
  if (!range) return plain;
  // GCM isn't seekable, so decrypt from the start and pass through only the requested window.
  let pos = 0;
  let done = false;
  const slice = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      if (done) return cb();
      const s = Math.max(range.start - pos, 0);
      const e = Math.min(range.end + 1 - pos, chunk.length);
      pos += chunk.length;
      if (e > s) this.push(chunk.subarray(s, e));
      if (pos > range.end) { done = true; this.push(null); src.destroy(); }
      cb();
    },
  });
  plain.on('error', (e) => slice.destroy(e));
  return plain.pipe(slice);
}
