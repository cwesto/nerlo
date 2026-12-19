// Server admin commands. Run from the repo root: npm run admin -w @hearth/server -- <command>
import { all, one, run, db } from './db.ts';
import { config } from './config.ts';
import { backup } from 'node:sqlite';
import { cpSync, mkdirSync, readdirSync, rmSync, statSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setPassword } from './kdf.ts';
import { disableTwoFactor } from './twofactor.ts';
import { randomBytes } from 'node:crypto';
import { publishDownloads } from './downloads.ts';

const flags = new Set(process.argv.slice(2).filter((a) => a.startsWith('--')));
const [cmd, arg, arg2] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const user = (name: string) => one<{ id: number; username: string }>('SELECT id, username FROM users WHERE username = ? OR email = ?', name, name);

switch (cmd) {
  case 'users':
    for (const u of all('SELECT id, username, display_name, email, is_admin, disabled FROM users WHERE is_bot = 0'))
      console.log(`${String(u.id).padStart(4)}  @${u.username.padEnd(20)} ${u.display_name.padEnd(24)} ${u.email ?? ''}${u.is_admin ? '  [admin]' : ''}${u.disabled ? '  [disabled]' : ''}`);
    break;
  case 'reset-password': {
    const u = user(arg); if (!u) { console.error('No such user'); process.exit(1); }
    const pw = arg2 ?? randomBytes(6).toString('base64url');
    await setPassword(u.id, pw);
    run('DELETE FROM sessions WHERE user_id = ?', u.id);
    console.log(`Password for @${u.username} is now: ${pw}`);
    break;
  }
  case 'disable-2fa': {
    const u = user(arg); if (!u) { console.error('No such user'); process.exit(1); }
    disableTwoFactor(u.id);
    console.log(`Two-factor sign-in is off for @${u.username}`);
    break;
  }
  case 'make-admin': case 'remove-admin': {
    const u = user(arg); if (!u) { console.error('No such user'); process.exit(1); }
    run('UPDATE users SET is_admin = ? WHERE id = ?', cmd === 'make-admin' ? 1 : 0, u.id);
    console.log(`@${u.username} ${cmd === 'make-admin' ? 'is now' : 'is no longer'} a server admin`);
    break;
  }
  case 'backup': {
    // A consistent snapshot of the database (safe while the server runs) plus the uploads folder.
    // Keeps the newest N backups (default 14) in the target directory.
    const dir = resolve(arg ?? join(config.dataDir, 'backups'));
    const keep = Number(arg2 ?? 14);
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    const dest = join(dir, `hearth-${stamp}`);
    mkdirSync(dest, { recursive: true });
    await backup(db, join(dest, 'hearth.db'));
    if (existsSync(config.uploadsDir)) cpSync(config.uploadsDir, join(dest, 'uploads'), { recursive: true });
    // The secret key decrypts the stored messages and files. Leave it out (--no-key) for copies that leave
    // this machine, and keep the key somewhere else (a password manager).
    if (!flags.has('--no-key') && existsSync(join(config.dataDir, 'secret.key'))) cpSync(join(config.dataDir, 'secret.key'), join(dest, 'secret.key'));
    const old = readdirSync(dir).filter((n) => n.startsWith('hearth-') && statSync(join(dir, n)).isDirectory()).sort().reverse().slice(keep);
    for (const n of old) rmSync(join(dir, n), { recursive: true, force: true });
    console.log(`Backed up to ${dest}${flags.has('--no-key') ? ' without the secret key' : ''}${old.length ? ` (removed ${old.length} old)` : ''}`);
    break;
  }
  case 'publish-downloads': {
    // Copy desktop installers and update feeds from an electron-builder release folder.
    const src = resolve(arg ?? join(import.meta.dirname, '../../desktop/release'));
    if (!existsSync(src)) { console.error(`No release folder at ${src}. Build the apps first (see docs/desktop.md).`); process.exit(1); }
    const copied = publishDownloads(src);
    console.log(copied.length ? `Published ${copied.length} files to ${config.downloadsDir}:\n  ${copied.join('\n  ')}` : `No installers found in ${src}`);
    break;
  }
  case 'show-secret': {
    console.log(config.secret);
    break;
  }
  default:
    console.log(`Commands:
  users                              list accounts
  reset-password <user> [password]   set a new password (random if omitted)
  disable-2fa <user>                 turn off two-factor sign-in (lost authenticator)
  make-admin <user>                  grant server admin
  remove-admin <user>                revoke server admin
  backup [dir] [keep] [--no-key]     snapshot the database, uploads and secret key (default: data/backups, keep 14)
  show-secret                        print the secret key (store it somewhere safe, apart from off-site backups)
  publish-downloads [release-dir]    offer the desktop installers on the download page (default: apps/desktop/release)`);
}
