// Server admin commands. Run from the repo root: npm run admin -w @nerlo/server -- <command>
import { all, one, run, db } from './db.ts';
import { config } from './config.ts';
import { backup } from 'node:sqlite';
import { cpSync, mkdirSync, readdirSync, rmSync, statSync, existsSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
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
  case 'orgs':
    for (const o of all(`SELECT o.id, o.name, o.slug, o.require_approval, (SELECT COUNT(*) FROM org_members WHERE org_id = o.id) n,
        (SELECT COUNT(*) FROM join_requests WHERE org_id = o.id) pending FROM orgs o ORDER BY o.id`))
      console.log(`${String(o.id).padStart(4)}  ${o.slug.padEnd(24)} ${o.name.padEnd(28)} ${o.n} members${o.pending ? `, ${o.pending} waiting for approval` : ''}${o.require_approval ? '' : '  [no approval]'}`);
    break;
  case 'create-invite': {
    // An invite link from the command line, for when nobody can sign in to make one.
    const o = one<{ id: number; name: string }>('SELECT id, name FROM orgs WHERE slug = ? OR CAST(id AS TEXT) = ?', arg ?? '', arg ?? '');
    if (!o) { console.error('No such organization (give its slug or id; see `orgs`)'); process.exit(1); }
    const days = Number(arg2 ?? 7);
    const code = randomBytes(9).toString('base64url');
    run('INSERT INTO invites (code, org_id, max_uses, expires_at, created_at) VALUES (?,?,?,?,?)', code, o.id, 1, days > 0 ? Date.now() + days * 864e5 : null, Date.now());
    console.log(`Single-use invite to ${o.name}${days > 0 ? `, valid ${days} days` : ''}:\n  ${config.publicUrl || 'https://<your server>'}/invite/${code}`);
    break;
  }
  case 'make-owner': {
    // Recover an organization whose owners are gone: make <user> an owner of <org>.
    const u = user(arg); if (!u) { console.error('No such user'); process.exit(1); }
    const o = one<{ id: number; name: string }>('SELECT id, name FROM orgs WHERE slug = ? OR CAST(id AS TEXT) = ?', arg2 ?? '', arg2 ?? '');
    if (!o) { console.error('No such organization'); process.exit(1); }
    run(`INSERT INTO org_members (org_id, user_id, role, permissions, position, joined_at) VALUES (?,?,'owner','[]',999,?)
      ON CONFLICT (org_id, user_id) DO UPDATE SET role = 'owner', permissions = '[]'`, o.id, u.id, Date.now());
    run('DELETE FROM join_requests WHERE org_id = ? AND user_id = ?', o.id, u.id);
    console.log(`@${u.username} is now an owner of ${o.name}`);
    break;
  }
  case 'backup': {
    // A consistent snapshot of the database (safe while the server runs) plus the uploads folder.
    // Keeps the newest N backups (default 14) in the target directory.
    const dir = resolve(arg ?? join(config.dataDir, 'backups'));
    const keep = Number(arg2 ?? 14);
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    const dest = join(dir, `nerlo-${stamp}`);
    mkdirSync(dest, { recursive: true });
    await backup(db, join(dest, basename(config.dbPath)));
    if (existsSync(config.uploadsDir)) cpSync(config.uploadsDir, join(dest, 'uploads'), { recursive: true });
    // The secret key decrypts the stored messages and files. Leave it out (--no-key) for copies that leave
    // this machine, and keep the key somewhere else (a password manager).
    if (!flags.has('--no-key') && existsSync(join(config.dataDir, 'secret.key'))) cpSync(join(config.dataDir, 'secret.key'), join(dest, 'secret.key'));
    const old = readdirSync(dir).filter((n) => /^(nerlo|hearth)-/.test(n) && statSync(join(dir, n)).isDirectory()).sort().reverse().slice(keep);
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
  orgs                               list organizations
  create-invite <org> [days]         print a single-use invite link (default: valid 7 days; 0 = no expiry)
  make-owner <user> <org>            make someone an owner of an organization (recovery)
  backup [dir] [keep] [--no-key]     snapshot the database, uploads and secret key (default: data/backups, keep 14)
  show-secret                        print the secret key (store it somewhere safe, apart from off-site backups)
  publish-downloads [release-dir]    offer the desktop installers on the download page (default: apps/desktop/release)`);
}
