// The defaults for an organization running its own server: closed sign-up, server admins create
// organizations, admins approve people who join, and admins hold only the permissions they're given.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.HEARTH_DATA_DIR = mkdtempSync(join(tmpdir(), 'hearth-host-'));
process.env.HEARTH_UNFURL = 'off';
process.env.HEARTH_GITHUB_POLL_SECONDS = '0';
process.env.NODE_ENV = 'test';
// Spell out the defaults so a developer's .env can't change them.
process.env.HEARTH_SIGNUP = 'invite';
process.env.HEARTH_ORG_CREATION = 'admins';
process.env.HEARTH_JOIN_APPROVAL = 'on';

const { buildApp } = await import('../src/index.ts');
const app = await buildApp();

async function call(method: string, url: string, token?: string, payload?: unknown) {
  const res = await app.inject({ method: method as any, url, payload: payload as any, headers: token ? { authorization: `Bearer ${token}` } : {} });
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
}
async function signup(username: string, inviteCode?: string) {
  return call('POST', '/api/auth/signup', undefined, { username, displayName: username, password: 'password123', inviteCode });
}
async function invite(orgId: number, token: string) {
  const r = await call('POST', `/api/orgs/${orgId}/invites`, token, {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.code as string;
}

let owner: { token: string; user: { id: number } };
let orgId: number;
const people: Record<string, { token: string; user: { id: number } }> = {};

before(async () => { await app.ready(); });

test('config reports a closed server', async () => {
  const c = await call('GET', '/api/config');
  assert.equal(c.body.signup, 'invite');
  assert.equal(c.body.orgCreation, 'admins');
  assert.equal(c.body.needsSetup, true);
});

test('the first account is allowed and becomes server admin; strangers cannot sign up', async () => {
  const r = await signup('olive');
  assert.equal(r.status, 200);
  owner = r.body;
  assert.equal((await signup('stranger')).status, 403);
});

test('only server admins create organizations', async () => {
  const r = await call('POST', '/api/orgs', owner.token, { name: 'Acme' });
  assert.equal(r.status, 200);
  orgId = r.body.id;
  assert.equal(r.body.requireApproval, true);
  assert.equal(r.body.permissions.length, 6, 'owners hold every permission');

  // Someone who joined via an invite (after approval) still can't create another org.
  const code = await invite(orgId, owner.token);
  const p = await signup('pat', code);
  assert.equal(p.status, 200);
  assert.equal((await call('POST', '/api/orgs', p.body.token, { name: 'Side project' })).status, 403);
  people.pat = p.body;
});

test('invite links file a join request that an admin approves or denies', async () => {
  // pat signed up with a link but is not in yet.
  const boot = await call('GET', '/api/bootstrap', people.pat.token);
  assert.equal(boot.body.orgs.length, 0);
  assert.equal(boot.body.joinRequests.length, 1);
  assert.equal(boot.body.joinRequests[0].orgId, orgId);
  assert.equal((await call('GET', `/api/orgs/${orgId}/channels`, people.pat.token)).status, 404);

  const reqs = await call('GET', `/api/orgs/${orgId}/join-requests`, owner.token);
  assert.equal(reqs.body.length, 1);
  assert.equal(reqs.body[0].user.username, 'pat');
  // Not a member yet, so they can't see the request list either.
  assert.equal((await call('GET', `/api/orgs/${orgId}/join-requests`, people.pat.token)).status, 404);

  assert.equal((await call('POST', `/api/orgs/${orgId}/join-requests/${reqs.body[0].id}/approve`, owner.token)).status, 200);
  const after = await call('GET', '/api/bootstrap', people.pat.token);
  assert.equal(after.body.orgs[0].id, orgId);
  assert.equal(after.body.joinRequests.length, 0);

  // A denied request leaves them outside.
  const code = await invite(orgId, owner.token);
  const q = await signup('quinn', code);
  people.quinn = q.body;
  const r2 = await call('GET', `/api/orgs/${orgId}/join-requests`, owner.token);
  await call('POST', `/api/orgs/${orgId}/join-requests/${r2.body[0].id}/deny`, owner.token);
  assert.equal((await call('GET', '/api/bootstrap', q.body.token)).body.orgs.length, 0);
});

test('turning approval off lets invite links add people straight away', async () => {
  assert.equal((await call('PATCH', `/api/orgs/${orgId}`, owner.token, { requireApproval: false })).status, 200);
  const code = await invite(orgId, owner.token);
  const r = await call('POST', `/api/invites/${code}/accept`, people.quinn.token);
  assert.equal(r.body.id, orgId);
  assert.equal(r.body.pending, undefined);
  await call('PATCH', `/api/orgs/${orgId}`, owner.token, { requireApproval: true });
});

test('admins hold only the permissions they are given', async () => {
  // Promoting without a list gives the default set: no settings, integrations or admin management.
  const p = await call('PATCH', `/api/orgs/${orgId}/members/${people.pat.user.id}`, owner.token, { role: 'admin' });
  assert.equal(p.status, 200);
  assert.deepEqual(p.body.permissions.sort(), ['channels', 'members', 'moderation']);
  const pat = people.pat.token;
  assert.equal((await call('POST', `/api/orgs/${orgId}/invites`, pat, {})).status, 200, 'members permission');
  assert.equal((await call('PATCH', `/api/orgs/${orgId}`, pat, { name: 'Hijacked' })).status, 403, 'no settings permission');
  assert.equal((await call('PATCH', `/api/orgs/${orgId}/members/${people.quinn.user.id}`, pat, { role: 'admin' })).status, 403, 'no roles permission');
  assert.equal((await call('PUT', `/api/orgs/${orgId}/github`, pat, { token: 'github_pat_xxxxxxxxxxxx' })).status, 403, 'no integrations permission');

  // Narrow pat to moderation only: inviting stops working.
  await call('PATCH', `/api/orgs/${orgId}/members/${people.pat.user.id}`, owner.token, { permissions: ['moderation'] });
  assert.equal((await call('POST', `/api/orgs/${orgId}/invites`, pat, {})).status, 403);
  const org = (await call('GET', `/api/orgs/${orgId}`, pat)).body.org;
  assert.deepEqual(org.permissions, ['moderation']);
});

test('an admin who manages admins can only hand out what they hold', async () => {
  await call('PATCH', `/api/orgs/${orgId}/members/${people.pat.user.id}`, owner.token, { role: 'admin', permissions: ['roles', 'members'] });
  const pat = people.pat.token;
  const quinn = people.quinn.user.id;
  assert.equal((await call('PATCH', `/api/orgs/${orgId}/members/${quinn}`, pat, { role: 'admin', permissions: ['settings'] })).status, 403);
  const ok = await call('PATCH', `/api/orgs/${orgId}/members/${quinn}`, pat, { role: 'admin', permissions: ['members'] });
  assert.equal(ok.status, 200);
  // Can't make anyone an owner, edit an owner, or raise their own permissions.
  assert.equal((await call('PATCH', `/api/orgs/${orgId}/members/${quinn}`, pat, { role: 'owner' })).status, 403);
  assert.equal((await call('PATCH', `/api/orgs/${orgId}/members/${owner.user.id}`, pat, { role: 'member' })).status, 403);
  assert.equal((await call('PATCH', `/api/orgs/${orgId}/members/${people.pat.user.id}`, pat, { permissions: ['roles', 'members', 'settings'] })).status, 403);
  // An admin with more permissions than pat can't be changed by pat.
  await call('PATCH', `/api/orgs/${orgId}/members/${quinn}`, owner.token, { permissions: ['members', 'settings'] });
  assert.equal((await call('PATCH', `/api/orgs/${orgId}/members/${quinn}`, pat, { role: 'member' })).status, 403);
  assert.equal((await call('DELETE', `/api/orgs/${orgId}/members/${quinn}`, pat)).status, 200, 'but may remove them with members + roles');
});

test('an admin needs at least one permission', async () => {
  const r = await call('PATCH', `/api/orgs/${orgId}/members/${people.pat.user.id}`, owner.token, { permissions: [] });
  assert.equal(r.status, 400);
});
