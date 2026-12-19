import { all, one, run, now } from './db.ts';
import { openText } from './seal.ts';
import { hashRecoveryCode, verifyTotp } from './totp.ts';

/** Accepts a current authenticator code or an unused recovery code. Returns false when neither matches. */
export function checkSecondFactor(userId: number, code: string): boolean {
  const u = one<{ totp_secret: string | null; totp_last_step: number }>('SELECT totp_secret, totp_last_step FROM users WHERE id = ?', userId);
  if (!u?.totp_secret) return false;
  const step = verifyTotp(openText(u.totp_secret), code, u.totp_last_step);
  if (step !== null) { run('UPDATE users SET totp_last_step = ? WHERE id = ?', step, userId); return true; }
  const h = hashRecoveryCode(code);
  const rc = one('SELECT 1 FROM recovery_codes WHERE user_id = ? AND code_hash = ? AND used_at IS NULL', userId, h);
  if (rc) { run('UPDATE recovery_codes SET used_at = ? WHERE user_id = ? AND code_hash = ?', now(), userId, h); return true; }
  return false;
}

export const recoveryCodesLeft = (userId: number) =>
  all('SELECT 1 FROM recovery_codes WHERE user_id = ? AND used_at IS NULL', userId).length;

export function disableTwoFactor(userId: number) {
  run('UPDATE users SET totp_enabled = 0, totp_secret = NULL, totp_last_step = 0 WHERE id = ?', userId);
  run('DELETE FROM recovery_codes WHERE user_id = ?', userId);
}
