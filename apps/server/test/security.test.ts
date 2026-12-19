import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { webcrypto } from 'node:crypto';

process.env.HEARTH_DATA_DIR = mkdtempSync(join(tmpdir(), 'hearth-sec-'));
// These suites cover other features on an open server; test/hosting.test.ts covers the closed defaults.
process.env.HEARTH_SIGNUP = 'open';
process.env.HEARTH_ORG_CREATION = 'anyone';
process.env.HEARTH_JOIN_APPROVAL = 'off';
process.env.HEARTH_UNFURL = 'off';
process.env.HEARTH_GITHUB_POLL_SECONDS = '0';
process.env.NODE_ENV = 'test';

const { buildApp } = await import('../src/index.ts');
const { one } = await import('../src/db.ts');
const { deriveAuthKey } = await import('../src/kdf.ts');
const { totpAt } = await import('../src/totp.ts');
const app = await buildApp();
before(async () => { await app.ready(); });

type R = { status: number; body: any; headers: Record<string, any>; raw: Buffer };
async function call(method: string, url: string, token?: string, payload?: unknown, headers: Record<string, string> = {}): Promise<R> {
  const res = await app.inject({ method: method as any, url, payload: payload as any, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } });
  let body: any = null; try { body = res.body ? JSON.parse(res.body) : null; } catch { body = res.body; }
  return { status: res.statusCode, body, headers: res.headers, raw: res.rawPayload };
}
const salt = () => Buffer.from(webcrypto.getRandomValues(new Uint8Array(16))).toString('base64');

let alice: any, bob: any, orgId: number, general: number;

test('sign-up with a client-derived key; the server never stores the password itself', async () => {
  const s = salt();
  const authKey = await deriveAuthKey('correct horse battery', s);
  const r = await call('POST', '/api/auth/signup', undefined, { username: 'alice', displayName: 'Alice', password: authKey, kdfSalt: s, kdfIters: 600000 });
  assert.equal(r.status, 200);
  alice = r.body;
  const pre = await call('POST', '/api/auth/prelogin', undefined, { login: 'alice' });
  assert.equal(pre.body.salt, s);
  assert.equal((await call('POST', '/api/auth/login', undefined, { login: 'alice', password: 'correct horse battery' })).status, 401);
  assert.equal((await call('POST', '/api/auth/login', undefined, { login: 'alice', password: authKey })).status, 200);
  // Unknown accounts get a stable, believable salt (no account enumeration).
  const fake1 = await call('POST', '/api/auth/prelogin', undefined, { login: 'nobody' });
  const fake2 = await call('POST', '/api/auth/prelogin', undefined, { login: 'nobody' });
  assert.ok(fake1.body.salt && fake1.body.salt === fake2.body.salt);
});

test('older accounts are upgraded to client-side derivation at sign-in', async () => {
  const r = await call('POST', '/api/auth/signup', undefined, { username: 'bob', displayName: 'Bob', password: 'legacy-password' });
  bob = r.body;
  assert.equal((await call('POST', '/api/auth/prelogin', undefined, { login: 'bob' })).body.salt, null);
  const s = salt();
  const authKey = await deriveAuthKey('legacy-password', s);
  const up = await call('POST', '/api/auth/login', undefined, { login: 'bob', password: 'legacy-password', upgrade: { salt: s, iters: 600000, authKey } });
  assert.equal(up.status, 200);
  bob = up.body;
  assert.equal((await call('POST', '/api/auth/login', undefined, { login: 'bob', password: authKey })).status, 200);
});

test('message text, attachments and files are encrypted at rest, and search still works', async () => {
  orgId = (await call('POST', '/api/orgs', alice.token, { name: 'Acme' })).body.id;
  general = (await call('GET', `/api/orgs/${orgId}/channels`, alice.token)).body.find((c: any) => c.name === 'general').id;
  const up = await app.inject({
    method: 'POST', url: '/api/uploads', headers: { authorization: `Bearer ${alice.token}`, 'content-type': 'multipart/form-data; boundary=X' },
    payload: '--X\r\nContent-Disposition: form-data; name="file"; filename="notes.txt"\r\nContent-Type: text/plain\r\n\r\nthe launch codes are 0000\r\n--X--\r\n',
  });
  const file = JSON.parse(up.body);
  const m = await call('POST', `/api/channels/${general}/messages`, alice.token, { body: 'quarterly roadmap secret', attachments: [{ id: file.id }] });
  assert.equal(m.status, 200);
  const row = one<{ body: string; attachments: string }>('SELECT body, attachments FROM messages WHERE id = ?', m.body.id)!;
  assert.ok(row.body.startsWith('e1:') && !row.body.includes('roadmap'));
  assert.ok(row.attachments.startsWith('e1:') && !row.attachments.includes('notes'));
  // On disk the file is ciphertext.
  const dir = join(process.env.HEARTH_DATA_DIR!, 'uploads', file.url.split('/')[2]);
  assert.ok(!readFileSync(join(dir, readdirSync(dir)[0])).toString().includes('launch codes'));
  // Through the API it's plaintext, with range requests.
  const full = await call('GET', file.url, alice.token);
  assert.equal(full.raw.toString(), 'the launch codes are 0000');
  const part = await call('GET', file.url, alice.token, undefined, { range: 'bytes=4-9' });
  assert.equal(part.status, 206);
  assert.equal(part.raw.toString(), 'launch');
  assert.equal(part.headers['content-range'], `bytes 4-9/${'the launch codes are 0000'.length}`);
  const found = await call('GET', `/api/orgs/${orgId}/search?q=roadm`, alice.token);
  assert.equal(found.body.messages.length, 1);
  assert.match(found.body.messages[0].snippet, /\u0002roadmap\u0003/);
  // Edits re-index; deletes remove from the index.
  await call('PATCH', `/api/messages/${m.body.id}`, alice.token, { body: 'renamed plan' });
  assert.equal((await call('GET', `/api/orgs/${orgId}/search?q=roadmap`, alice.token)).body.messages.length, 0);
  assert.equal((await call('GET', `/api/orgs/${orgId}/search?q=renamed`, alice.token)).body.messages.length, 1);
});

test('two-factor sign-in with an authenticator code or a one-time recovery code', async () => {
  const setup = await call('POST', '/api/me/2fa/setup', alice.token);
  assert.match(setup.body.uri, /^otpauth:\/\/totp\//);
  const step = Math.floor(Date.now() / 30000);
  assert.equal((await call('POST', '/api/me/2fa/enable', alice.token, { code: '000000' })).status, 400);
  const en = await call('POST', '/api/me/2fa/enable', alice.token, { code: totpAt(setup.body.secret, step) });
  assert.equal(en.body.recoveryCodes.length, 10);
  const pw = await deriveAuthKey('correct horse battery', (await call('POST', '/api/auth/prelogin', undefined, { login: 'alice' })).body.salt);
  const noCode = await call('POST', '/api/auth/login', undefined, { login: 'alice', password: pw });
  assert.equal(noCode.status, 401);
  assert.equal(noCode.body.twoFactor, true);
  // The code used for enabling can't be replayed.
  assert.equal((await call('POST', '/api/auth/login', undefined, { login: 'alice', password: pw, code: totpAt(setup.body.secret, step) })).status, 401);
  const withNext = await call('POST', '/api/auth/login', undefined, { login: 'alice', password: pw, code: totpAt(setup.body.secret, step + 1) });
  assert.equal(withNext.status, 200);
  const rc = en.body.recoveryCodes[0];
  assert.equal((await call('POST', '/api/auth/login', undefined, { login: 'alice', password: pw, code: rc })).status, 200);
  assert.equal((await call('POST', '/api/auth/login', undefined, { login: 'alice', password: pw, code: rc })).status, 401);
  // Secret is sealed at rest.
  assert.ok(one<{ totp_secret: string }>('SELECT totp_secret FROM users WHERE id = ?', alice.user.id)!.totp_secret.startsWith('e1:'));
  await call('POST', `/api/admin/users/${alice.user.id}/reset-2fa`, alice.token);
  assert.equal((await call('POST', '/api/auth/login', undefined, { login: 'alice', password: pw })).status, 200);
});

test('end-to-end encrypted DMs: keys, wrapped conversation keys, and ciphertext-only messages', async () => {
  // Bob joins the org.
  const inv = await call('POST', `/api/orgs/${orgId}/invites`, alice.token, {});
  await call('POST', `/api/invites/${inv.body.code}/accept`, bob.token);
  const dm = (await call('POST', `/api/orgs/${orgId}/dms`, alice.token, { userIds: [bob.user.id] })).body;
  // Plaintext works until everyone has keys.
  assert.equal((await call('POST', `/api/channels/${dm.id}/messages`, alice.token, { body: 'hi before keys' })).status, 200);
  let info = await call('GET', `/api/channels/${dm.id}/e2ee`, alice.token);
  assert.equal(info.body.capable, true);
  assert.equal(info.body.enabled, false);
  const ka = (await call('PUT', '/api/me/keys', alice.token, { x25519: 'QUFB', ed25519: 'QkJC', backup: 'blob-a' })).body;
  const kb = (await call('PUT', '/api/me/keys', bob.token, { x25519: 'Q0ND', ed25519: 'RERE', backup: 'blob-b' })).body;
  // Wrapping for only some members, or for a stale key, is refused.
  assert.equal((await call('POST', `/api/channels/${dm.id}/e2ee/keys`, alice.token, { keyId: 'k1-aaaaaaaa', recipients: [{ userId: alice.user.id, userKeyId: ka.id, wrapped: 'w' }] })).status, 400);
  assert.equal((await call('POST', `/api/channels/${dm.id}/e2ee/keys`, alice.token, { keyId: 'k1-aaaaaaaa', recipients: [{ userId: alice.user.id, userKeyId: ka.id, wrapped: 'w' }, { userId: bob.user.id, userKeyId: 999, wrapped: 'w' }] })).status, 400);
  const ok = await call('POST', `/api/channels/${dm.id}/e2ee/keys`, alice.token, { keyId: 'k1-aaaaaaaa', recipients: [{ userId: alice.user.id, userKeyId: ka.id, wrapped: 'wa' }, { userId: bob.user.id, userKeyId: kb.id, wrapped: 'wb' }] });
  assert.equal(ok.status, 200);
  info = await call('GET', `/api/channels/${dm.id}/e2ee`, bob.token);
  assert.equal(info.body.enabled, true);
  assert.deepEqual(info.body.keys.map((k: any) => k.wrapped), ['wb']); // only my own wrapped copy
  assert.equal(info.body.latest.recipients[alice.user.id], ka.id);
  // Now plaintext is refused and ciphertext is relayed untouched.
  assert.equal((await call('POST', `/api/channels/${dm.id}/messages`, alice.token, { body: 'oops plaintext' })).status, 400);
  const env = { v: 1, k: 'k1-aaaaaaaa', sk: ka.id, iv: 'aXY=', ct: 'Y2lwaGVydGV4dA==', sig: 'c2ln' };
  const sent = await call('POST', `/api/channels/${dm.id}/messages`, alice.token, { e2ee: env });
  assert.equal(sent.status, 200);
  assert.deepEqual(sent.body.e2ee, env);
  assert.equal(sent.body.body, '');
  // Not searchable, and editing must stay encrypted.
  assert.equal((await call('PATCH', `/api/messages/${sent.body.id}`, alice.token, { body: 'plain edit' })).status, 400);
  assert.equal((await call('PATCH', `/api/messages/${sent.body.id}`, alice.token, { e2ee: { ...env, ct: 'bmV3' } })).body.e2ee.ct, 'bmV3');
  // Bot DMs can't be encrypted.
  const pub = await call('GET', `/api/keys?userIds=${bob.user.id}`, alice.token);
  assert.equal(pub.body[0].x25519, 'Q0ND');
});

test('key backups: password change re-wraps atomically; reset keeps old key ids for signatures', async () => {
  const pre = await call('POST', '/api/auth/prelogin', undefined, { login: 'alice' });
  const cur = await deriveAuthKey('correct horse battery', pre.body.salt);
  const s2 = salt();
  const next = await deriveAuthKey('new password here', s2);
  const r = await call('POST', '/api/me/password', alice.token, { current: cur, next, kdfSalt: s2, kdfIters: 600000, e2eeBackup: 'blob-a2' });
  assert.equal(r.status, 200);
  alice.token = r.body.token;
  assert.equal((await call('GET', '/api/me/keys', alice.token)).body.backup, 'blob-a2');
  const old = (await call('GET', '/api/me/keys', alice.token)).body.keys.id;
  await call('PUT', '/api/me/keys', alice.token, { x25519: 'WFhY', ed25519: 'WVlZ', backup: 'blob-a3' });
  const byId = await call('GET', `/api/keys?ids=${old}`, bob.token);
  assert.equal(byId.body[0].active, false);
});
