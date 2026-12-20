// Password handling for end-to-end encryption.
//
// Clients stretch the password themselves (PBKDF2-SHA256) and split the result into two keys:
//   auth key → sent to the server as the "password" (the server then scrypt-hashes it as usual)
//   enc key  → never leaves the device; it unlocks the person's end-to-end encryption keys
// So the server never sees the real password and can't derive the enc key.
//
// The same derivation runs here only when the server has to set a password itself (an admin reset)
// or for a client without WebCrypto (plain-http browsers), which then can't use encrypted DMs anyway.
import { createHmac, hkdfSync, pbkdf2, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { config } from './config.ts';
import { run } from './db.ts';
import { hashPassword } from './auth.ts';

export const KDF_ITERS = 600_000;
const pbkdf2Async = promisify(pbkdf2);

export async function deriveAuthKey(password: string, saltB64: string, iters = KDF_ITERS): Promise<string> {
  const master = await pbkdf2Async(password.normalize('NFKC'), Buffer.from(saltB64, 'base64'), iters, 32, 'sha256');
  // 'hearth' is the app's name before the rename; the label must match existing accounts (and apps/web/src/lib/crypto.ts).
  return Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), 'hearth-auth-v1', 32)).toString('base64url');
}

export const newKdfSalt = () => randomBytes(16).toString('base64');

/** A stable fake salt for unknown logins, so prelogin doesn't reveal which accounts exist. */
export function fakeSalt(login: string) {
  return createHmac('sha256', config.secret).update(`prelogin|${login.toLowerCase()}`).digest().subarray(0, 16).toString('base64');
}

/**
 * Sets a password from the server side (admin reset, CLI). The person's end-to-end keys stay encrypted
 * under their old password, so after signing in they restore them with their recovery key (or start fresh).
 */
export async function setPassword(userId: number, password: string) {
  const salt = newKdfSalt();
  const authKey = await deriveAuthKey(password, salt, KDF_ITERS);
  run('UPDATE users SET password_hash = ?, kdf_salt = ?, kdf_iters = ? WHERE id = ?', await hashPassword(authKey), salt, KDF_ITERS, userId);
}
