import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.HEARTH_DATA_DIR = mkdtempSync(join(tmpdir(), 'hearth-test-'));
// These suites cover other features on an open server; test/hosting.test.ts covers the closed defaults.
process.env.HEARTH_SIGNUP = 'open';
process.env.HEARTH_ORG_CREATION = 'anyone';
process.env.HEARTH_JOIN_APPROVAL = 'off';
process.env.HEARTH_UNFURL = 'off';
process.env.HEARTH_GITHUB_POLL_SECONDS = '0';
process.env.NODE_ENV = 'test';

const { buildApp } = await import('../src/index.ts');
const app = await buildApp();

type R = { status: number; body: any };
async function call(method: string, url: string, token?: string, payload?: unknown): Promise<R> {
  const res = await app.inject({ method: method as any, url, payload: payload as any, headers: token ? { authorization: `Bearer ${token}` } : {} });
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
}
async function signup(username: string, inviteCode?: string) {
  const r = await call('POST', '/api/auth/signup', undefined, { username, displayName: username[0].toUpperCase() + username.slice(1), password: 'password123', inviteCode });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body as { token: string; user: { id: number; isAdmin: boolean } };
}

let alice: Awaited<ReturnType<typeof signup>>, bob: Awaited<ReturnType<typeof signup>>, carol: Awaited<ReturnType<typeof signup>>;
let orgId: number, general: number;

before(async () => { await app.ready(); });

test('first account becomes server admin; later ones do not', async () => {
  alice = await signup('alice');
  assert.equal(alice.user.isAdmin, true);
  carol = await signup('carol');
  assert.equal(carol.user.isAdmin, false);
});

test('wrong password is rejected', async () => {
  const r = await call('POST', '/api/auth/login', undefined, { login: 'alice', password: 'nope-nope' });
  assert.equal(r.status, 401);
});

test('creating an org makes default channels', async () => {
  const r = await call('POST', '/api/orgs', alice.token, { name: 'Acme' });
  assert.equal(r.status, 200);
  orgId = r.body.id;
  const ch = await call('GET', `/api/orgs/${orgId}/channels`, alice.token);
  assert.deepEqual(ch.body.map((c: any) => c.name).sort(), ['general', 'random']);
  general = ch.body.find((c: any) => c.name === 'general').id;
});

test('invite links let new people sign up straight into the org', async () => {
  const inv = await call('POST', `/api/orgs/${orgId}/invites`, alice.token, { maxUses: 1 });
  bob = await signup('bob', inv.body.code);
  const boot = await call('GET', '/api/bootstrap', bob.token);
  assert.equal(boot.body.orgs[0].id, orgId);
  // Single-use link is now spent.
  const again = await call('GET', `/api/invites/${inv.body.code}`);
  assert.equal(again.status, 404);
});

test('outsiders cannot read an org they are not in', async () => {
  const r = await call('GET', `/api/channels/${general}/messages`, carol.token);
  assert.equal(r.status, 404);
});

test('in-app invites by username', async () => {
  const r = await call('POST', `/api/orgs/${orgId}/invite-user`, alice.token, { username: 'carol' });
  assert.equal(r.status, 200);
  const mine = await call('GET', '/api/me/invites', carol.token);
  assert.equal(mine.body.length, 1);
  const acc = await call('POST', `/api/me/invites/${mine.body[0].id}/accept`, carol.token);
  assert.equal(acc.status, 200);
  const boot = await call('GET', '/api/bootstrap', carol.token);
  assert.ok(boot.body.orgs.some((o: any) => o.id === orgId));
});

test('members cannot invite or change roles', async () => {
  assert.equal((await call('POST', `/api/orgs/${orgId}/invites`, bob.token, {})).status, 403);
  assert.equal((await call('PATCH', `/api/orgs/${orgId}/members/${carol.user.id}`, bob.token, { role: 'admin' })).status, 403);
});

test('messages, mentions and unread counts', async () => {
  const m = await call('POST', `/api/channels/${general}/messages`, alice.token, { body: `hey <@${bob.user.id}> look at this` });
  assert.equal(m.status, 200);
  const ch = await call('GET', `/api/channels/${general}`, bob.token);
  assert.equal(ch.body.unread, 1);
  assert.equal(ch.body.mentions, 1);
  await call('POST', `/api/channels/${general}/read`, bob.token, {});
  const after = await call('GET', `/api/channels/${general}`, bob.token);
  assert.equal(after.body.unread, 0);
});

test('threads count replies and keep them out of the main timeline', async () => {
  const root = await call('POST', `/api/channels/${general}/messages`, alice.token, { body: 'thread root' });
  await call('POST', `/api/channels/${general}/messages`, bob.token, { body: 'reply one', parentId: root.body.id });
  const t = await call('GET', `/api/messages/${root.body.id}/thread`, alice.token);
  assert.equal(t.body.root.replyCount, 1);
  const list = await call('GET', `/api/channels/${general}/messages`, alice.token);
  assert.ok(!list.body.messages.some((x: any) => x.body === 'reply one'));
});

test('only the author can edit; reactions toggle', async () => {
  const m = await call('POST', `/api/channels/${general}/messages`, alice.token, { body: 'original' });
  assert.equal((await call('PATCH', `/api/messages/${m.body.id}`, bob.token, { body: 'hacked' })).status, 403);
  assert.equal((await call('PATCH', `/api/messages/${m.body.id}`, alice.token, { body: 'edited' })).body.body, 'edited');
  const r1 = await call('POST', `/api/messages/${m.body.id}/reactions`, bob.token, { emoji: '👍' });
  assert.deepEqual(r1.body.reactions, [{ emoji: '👍', userIds: [bob.user.id] }]);
  const r2 = await call('POST', `/api/messages/${m.body.id}/reactions`, bob.token, { emoji: '👍' });
  assert.deepEqual(r2.body.reactions, []);
  // Unknown custom emoji is refused.
  assert.equal((await call('POST', `/api/messages/${m.body.id}/reactions`, bob.token, { emoji: ':nope:' })).status, 400);
});

test('private channels and DMs are invisible to non-members', async () => {
  const priv = await call('POST', `/api/orgs/${orgId}/channels`, alice.token, { name: 'secret plans', isPrivate: true });
  assert.equal(priv.body.name, 'secret-plans');
  assert.equal((await call('GET', `/api/channels/${priv.body.id}`, bob.token)).status, 404);
  const dm = await call('POST', `/api/orgs/${orgId}/dms`, alice.token, { userIds: [bob.user.id] });
  await call('POST', `/api/channels/${dm.body.id}/messages`, alice.token, { body: 'just between us' });
  assert.equal((await call('GET', `/api/channels/${dm.body.id}/messages`, carol.token)).status, 404);
  // Opening the same DM again returns the same channel.
  const again = await call('POST', `/api/orgs/${orgId}/dms`, bob.token, { userIds: [alice.user.id] });
  assert.equal(again.body.id, dm.body.id);
});

test('search finds public messages but not DMs you are not in', async () => {
  const s = await call('GET', `/api/orgs/${orgId}/search?q=between`, carol.token);
  assert.equal(s.body.messages.length, 0);
  const s2 = await call('GET', `/api/orgs/${orgId}/search?q=between`, bob.token);
  assert.equal(s2.body.messages.length, 1);
  const s3 = await call('GET', `/api/orgs/${orgId}/search?q=edit`, carol.token);
  assert.ok(s3.body.messages.length >= 1);
});

test('groups: create, join adds you to its channels, leave removes you', async () => {
  const g = await call('POST', `/api/orgs/${orgId}/groups`, alice.token, { name: 'Climbing', emoji: '🧗' });
  assert.equal(g.status, 200);
  await call('POST', `/api/groups/${g.body.id}/join`, carol.token);
  const detail = await call('GET', `/api/groups/${g.body.id}`, carol.token);
  assert.equal(detail.body.group.memberCount, 2);
  assert.ok(detail.body.channels[0].memberIds.includes(carol.user.id));
  await call('POST', `/api/groups/${g.body.id}/leave`, carol.token);
  const after = await call('GET', `/api/groups/${g.body.id}`, carol.token);
  assert.ok(!after.body.channels[0].memberIds.includes(carol.user.id));
});

test('the last owner cannot leave', async () => {
  const r = await call('DELETE', `/api/orgs/${orgId}/members/${alice.user.id}`, alice.token);
  assert.equal(r.status, 400);
});

test('admin can reset a password; old sessions stop working', async () => {
  const r = await call('POST', `/api/admin/users/${bob.user.id}/reset-password`, alice.token);
  assert.equal(r.status, 200);
  assert.equal((await call('GET', '/api/bootstrap', bob.token)).status, 401);
  // The reset password is stored as a derived key; a client derives it from the prelogin salt,
  // or (without WebCrypto) asks the server to.
  const pre = await call('POST', '/api/auth/prelogin', undefined, { login: 'bob' });
  const { deriveAuthKey } = await import('../src/kdf.ts');
  const derived = await call('POST', '/api/auth/login', undefined, { login: 'bob', password: await deriveAuthKey(r.body.password, pre.body.salt, pre.body.iters) });
  assert.equal(derived.status, 200);
  assert.equal((await call('POST', '/api/auth/login', undefined, { login: 'bob', password: r.body.password })).status, 401);
  const login = await call('POST', '/api/auth/login', undefined, { login: 'bob', password: r.body.password, serverKdf: true });
  assert.equal(login.status, 200);
  assert.equal((await call('POST', `/api/admin/users/${carol.user.id}/reset-password`, login.body.token)).status, 403);
});

test('health check is public with CORS; push tokens register and move between accounts', async () => {
  const h = await app.inject({ method: 'GET', url: '/api/health' });
  assert.equal(h.headers['access-control-allow-origin'], '*');
  const token = 'ab'.repeat(32);
  assert.equal((await call('POST', '/api/me/push-tokens', alice.token, { token, platform: 'ios' })).status, 200);
  assert.equal((await call('POST', '/api/me/push-tokens', alice.token, { token: 'not hex!', platform: 'ios' })).status, 400);
  // Signing in as someone else on the same device moves the token to them.
  assert.equal((await call('POST', '/api/me/push-tokens', carol.token, { token, platform: 'ios' })).status, 200);
  const { one } = await import('../src/db.ts');
  assert.equal(one<{ user_id: number }>('SELECT user_id FROM push_tokens WHERE token = ?', token)?.user_id, carol.user.id);
  await call('DELETE', `/api/me/push-tokens/${token}`, carol.token);
  assert.equal(one('SELECT 1 FROM push_tokens WHERE token = ?', token), undefined);
});
