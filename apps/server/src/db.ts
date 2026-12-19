import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { config } from './config.ts';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const db = new DatabaseSync(config.dbPath);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');

const migrations: (string | (() => void))[] = [
  `
  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    email TEXT UNIQUE COLLATE NOCASE,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL,
    password_hash TEXT,
    avatar_url TEXT,
    status_text TEXT,
    status_emoji TEXT,
    is_admin INTEGER NOT NULL DEFAULT 0,
    is_bot INTEGER NOT NULL DEFAULT 0,
    disabled INTEGER NOT NULL DEFAULT 0,
    prefs TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL
  );
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    user_agent TEXT,
    created_at INTEGER NOT NULL,
    last_seen INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX sessions_user ON sessions(user_id);

  CREATE TABLE orgs (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    icon_url TEXT,
    color TEXT NOT NULL DEFAULT '#c2410c',
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE org_members (
    org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'member',
    position INTEGER NOT NULL DEFAULT 0,
    joined_at INTEGER NOT NULL,
    PRIMARY KEY (org_id, user_id)
  );
  CREATE INDEX org_members_user ON org_members(user_id);

  CREATE TABLE invites (
    code TEXT PRIMARY KEY,
    org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    max_uses INTEGER,
    uses INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER,
    revoked INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE user_invites (
    id INTEGER PRIMARY KEY,
    org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    invited_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (org_id, user_id)
  );

  CREATE TABLE groups (
    id INTEGER PRIMARY KEY,
    org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    slug TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    emoji TEXT NOT NULL DEFAULT '✳️',
    color TEXT NOT NULL DEFAULT '#64748b',
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (org_id, slug)
  );
  CREATE TABLE group_members (
    group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'member',
    joined_at INTEGER NOT NULL,
    PRIMARY KEY (group_id, user_id)
  );

  CREATE TABLE channels (
    id INTEGER PRIMARY KEY,
    org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    kind TEXT NOT NULL DEFAULT 'channel',
    name TEXT NOT NULL DEFAULT '',
    topic TEXT NOT NULL DEFAULT '',
    is_private INTEGER NOT NULL DEFAULT 0,
    group_id INTEGER REFERENCES groups(id) ON DELETE CASCADE,
    dm_key TEXT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL,
    archived INTEGER NOT NULL DEFAULT 0,
    last_message_id INTEGER NOT NULL DEFAULT 0,
    is_default INTEGER NOT NULL DEFAULT 0
  );
  CREATE UNIQUE INDEX channels_dm ON channels(org_id, dm_key) WHERE dm_key IS NOT NULL;
  CREATE INDEX channels_org ON channels(org_id);
  CREATE TABLE channel_members (
    channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    last_read_id INTEGER NOT NULL DEFAULT 0,
    muted INTEGER NOT NULL DEFAULT 0,
    joined_at INTEGER NOT NULL,
    PRIMARY KEY (channel_id, user_id)
  );
  CREATE INDEX channel_members_user ON channel_members(user_id);

  CREATE TABLE messages (
    id INTEGER PRIMARY KEY,
    channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id),
    parent_id INTEGER REFERENCES messages(id) ON DELETE CASCADE,
    body TEXT NOT NULL DEFAULT '',
    attachments TEXT NOT NULL DEFAULT '[]',
    embeds TEXT NOT NULL DEFAULT '[]',
    card TEXT,
    created_at INTEGER NOT NULL,
    edited_at INTEGER,
    deleted INTEGER NOT NULL DEFAULT 0,
    reply_count INTEGER NOT NULL DEFAULT 0,
    last_reply_at INTEGER,
    pinned INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX messages_channel ON messages(channel_id, parent_id, id);
  CREATE INDEX messages_parent ON messages(parent_id, id);
  CREATE TABLE mentions (
    message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    channel_id INTEGER NOT NULL,
    PRIMARY KEY (message_id, user_id)
  );
  CREATE INDEX mentions_user ON mentions(user_id, channel_id, message_id);
  CREATE VIRTUAL TABLE messages_fts USING fts5(body, content='messages', content_rowid='id', tokenize='porter unicode61');
  CREATE TRIGGER messages_ai AFTER INSERT ON messages BEGIN
    INSERT INTO messages_fts(rowid, body) VALUES (new.id, new.body);
  END;
  CREATE TRIGGER messages_ad AFTER DELETE ON messages BEGIN
    INSERT INTO messages_fts(messages_fts, rowid, body) VALUES ('delete', old.id, old.body);
  END;
  CREATE TRIGGER messages_au AFTER UPDATE OF body ON messages BEGIN
    INSERT INTO messages_fts(messages_fts, rowid, body) VALUES ('delete', old.id, old.body);
    INSERT INTO messages_fts(rowid, body) VALUES (new.id, new.body);
  END;

  CREATE TABLE reactions (
    message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    emoji TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (message_id, user_id, emoji)
  );

  CREATE TABLE custom_emoji (
    id INTEGER PRIMARY KEY,
    org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (org_id, name)
  );

  CREATE TABLE files (
    id INTEGER PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    path TEXT NOT NULL,
    width INTEGER,
    height INTEGER,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE github_connections (
    org_id INTEGER PRIMARY KEY REFERENCES orgs(id) ON DELETE CASCADE,
    token_enc TEXT NOT NULL,
    login TEXT NOT NULL,
    connected_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE github_subscriptions (
    id INTEGER PRIMARY KEY,
    org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    repo TEXT NOT NULL COLLATE NOCASE,
    events TEXT NOT NULL,
    webhook_secret TEXT NOT NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (channel_id, repo)
  );
  CREATE TABLE github_poll_state (
    org_id INTEGER NOT NULL,
    repo TEXT NOT NULL COLLATE NOCASE,
    etag TEXT,
    last_event_id TEXT,
    PRIMARY KEY (org_id, repo)
  );
  CREATE TABLE github_seen (
    org_id INTEGER NOT NULL,
    key TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (org_id, key)
  );

  CREATE TABLE push_tokens (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    platform TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  `,
  // 2: encryption at rest, end-to-end encrypted DMs, two-factor sign-in, and messaging features.
  `
  ALTER TABLE users ADD COLUMN kdf_salt TEXT;
  ALTER TABLE users ADD COLUMN kdf_iters INTEGER;
  ALTER TABLE users ADD COLUMN totp_secret TEXT;
  ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE users ADD COLUMN totp_last_step INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE users ADD COLUMN e2ee_backup TEXT;
  ALTER TABLE users ADD COLUMN e2ee_recovery TEXT;
  ALTER TABLE users ADD COLUMN status_expires_at INTEGER;
  ALTER TABLE users ADD COLUMN dnd_until INTEGER;

  CREATE TABLE recovery_codes (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL,
    used_at INTEGER,
    PRIMARY KEY (user_id, code_hash)
  );

  -- Public halves of each person's end-to-end encryption keys. Old keys are kept (inactive) so
  -- signatures on older messages can still be checked.
  CREATE TABLE user_keys (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    x25519 TEXT NOT NULL,
    ed25519 TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX user_keys_user ON user_keys(user_id, active);

  ALTER TABLE channels ADD COLUMN e2ee INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE channels ADD COLUMN disappear_seconds INTEGER;

  -- A conversation key, wrapped (encrypted) separately for each member's key.
  CREATE TABLE channel_keys (
    channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    key_id TEXT NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    user_key_id INTEGER NOT NULL,
    wrapped TEXT NOT NULL,
    created_by INTEGER,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (channel_id, key_id, user_id)
  );

  ALTER TABLE messages ADD COLUMN enc TEXT;
  ALTER TABLE messages ADD COLUMN kind TEXT;
  ALTER TABLE messages ADD COLUMN meta TEXT;
  ALTER TABLE messages ADD COLUMN expires_at INTEGER;
  CREATE INDEX messages_expires ON messages(expires_at) WHERE expires_at IS NOT NULL;

  CREATE TABLE poll_votes (
    message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    option_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (message_id, user_id, option_id)
  );

  CREATE TABLE saved_items (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    remind_at INTEGER,
    notified INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, message_id)
  );
  CREATE INDEX saved_due ON saved_items(remind_at) WHERE remind_at IS NOT NULL AND notified = 0;

  CREATE TABLE scheduled_messages (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    parent_id INTEGER,
    body TEXT NOT NULL DEFAULT '',
    attachments TEXT NOT NULL DEFAULT '[]',
    enc TEXT,
    send_at INTEGER NOT NULL,
    error TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX scheduled_due ON scheduled_messages(send_at);

  ALTER TABLE files ADD COLUMN enc INTEGER NOT NULL DEFAULT 0;

  -- Search index without a copy of the text (the text itself is encrypted in messages.body).
  DROP TRIGGER messages_ai;
  DROP TRIGGER messages_ad;
  DROP TRIGGER messages_au;
  DROP TABLE messages_fts;
  CREATE VIRTUAL TABLE messages_fts USING fts5(body, content='', contentless_delete=1, tokenize='porter unicode61');
  `,
  // 3: seal existing message text and files, and rebuild the search index.
  () => sealExistingData(),
  // 4: link uploads to their message, so they're deleted with it (disappearing and deleted messages).
  `ALTER TABLE files ADD COLUMN message_id INTEGER;
   CREATE INDEX files_message ON files(message_id);
   ALTER TABLE scheduled_messages ADD COLUMN file_ids TEXT;`,
  // 5: recovery keys were dropped; forget any stored copies.
  `UPDATE users SET e2ee_recovery = NULL;`,
  // 6: admin permissions, and join requests that an admin approves.
  `ALTER TABLE org_members ADD COLUMN permissions TEXT NOT NULL DEFAULT '[]';
   -- Admins from before permissions keep everything they could do.
   UPDATE org_members SET permissions = '["members","roles","channels","moderation","settings","integrations"]' WHERE role = 'admin';
   ALTER TABLE orgs ADD COLUMN require_approval INTEGER NOT NULL DEFAULT 1;
   CREATE TABLE join_requests (
     id INTEGER PRIMARY KEY,
     org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     invite_code TEXT,
     created_at INTEGER NOT NULL,
     UNIQUE (org_id, user_id)
   );
   CREATE INDEX join_requests_user ON join_requests(user_id);`,
];

function migrate() {
  const { user_version } = db.prepare('PRAGMA user_version').get() as { user_version: number };
  for (let v = user_version; v < migrations.length; v++) {
    db.exec('BEGIN');
    try {
      const m = migrations[v];
      if (typeof m === 'string') db.exec(m); else m();
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
}
migrate();

type Params = SQLInputValue[];
const cache = new Map<string, ReturnType<DatabaseSync['prepare']>>();
function stmt(sql: string) {
  let s = cache.get(sql);
  if (!s) { s = db.prepare(sql); cache.set(sql, s); }
  return s;
}

export function one<T = any>(sql: string, ...params: Params): T | undefined {
  return stmt(sql).get(...params) as T | undefined;
}
export function all<T = any>(sql: string, ...params: Params): T[] {
  return stmt(sql).all(...params) as T[];
}
export function run(sql: string, ...params: Params) {
  const r = stmt(sql).run(...params);
  return { changes: Number(r.changes), id: Number(r.lastInsertRowid) };
}
export function tx<T>(fn: () => T): T {
  if (db.isTransaction) return fn();
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
export const now = () => Date.now();

// Lazily imported to avoid a cycle (seal.ts → config.ts only, but keep db.ts load order simple).
import { sealText, isSealed, encryptFileSync } from './seal.ts';

function sealExistingData() {
  const rows = db.prepare('SELECT id, body, attachments, deleted FROM messages').all() as { id: number; body: string; attachments: string; deleted: number }[];
  const upd = db.prepare('UPDATE messages SET body = ?, attachments = ? WHERE id = ?');
  const idx = db.prepare('INSERT INTO messages_fts(rowid, body) VALUES (?, ?)');
  for (const r of rows) {
    if (!r.deleted && r.body) idx.run(r.id, r.body);
    upd.run(isSealed(r.body) ? r.body : sealText(r.body), isSealed(r.attachments) || r.attachments === '[]' ? r.attachments : sealText(r.attachments), r.id);
  }
  const files = db.prepare('SELECT id, path FROM files WHERE enc = 0').all() as { id: number; path: string }[];
  const mark = db.prepare('UPDATE files SET enc = 1 WHERE id = ?');
  for (const f of files) {
    const p = join(config.uploadsDir, decodeURIComponent(f.path));
    if (existsSync(p) && statSync(p).isFile()) { encryptFileSync(p); mark.run(f.id); }
  }
  void readdirSync;
}
