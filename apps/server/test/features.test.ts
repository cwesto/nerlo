import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.HEARTH_DATA_DIR = mkdtempSync(join(tmpdir(), 'hearth-feat-'));
// These suites cover other features on an open server; test/hosting.test.ts covers the closed defaults.
process.env.HEARTH_SIGNUP = 'open';
process.env.HEARTH_ORG_CREATION = 'anyone';
process.env.HEARTH_JOIN_APPROVAL = 'off';
process.env.HEARTH_UNFURL = 'off';
process.env.HEARTH_GITHUB_POLL_SECONDS = '0';
process.env.NODE_ENV = 'test';

const { buildApp } = await import('../src/index.ts');
const { runJobs } = await import('../src/jobs.ts');
const { inDnd } = await import('../src/push.ts');
const { DEFAULT_PREFS } = await import('@hearth/shared');
const app = await buildApp();
before(async () => { await app.ready(); });

async function call(method: string, url: string, token?: string, payload?: unknown) {
  const res = await app.inject({ method: method as any, url, payload: payload as any, headers: token ? { authorization: `Bearer ${token}` } : {} });
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
}
const signup = async (u: string) => (await call('POST', '/api/auth/signup', undefined, { username: u, displayName: u, password: 'password123' })).body;

let a: any, b: any, orgId: number, general: number, dm: number;

test('setup', async () => {
  a = await signup('ann'); b = await signup('ben');
  orgId = (await call('POST', '/api/orgs', a.token, { name: 'Org' })).body.id;
  const inv = await call('POST', `/api/orgs/${orgId}/invites`, a.token, {});
  await call('POST', `/api/invites/${inv.body.code}/accept`, b.token);
  general = (await call('GET', `/api/orgs/${orgId}/channels`, a.token)).body.find((c: any) => c.name === 'general').id;
  dm = (await call('POST', `/api/orgs/${orgId}/dms`, a.token, { userIds: [b.user.id] })).body.id;
});

test('polls: single-choice votes replace each other; closed polls reject votes', async () => {
  const p = await call('POST', `/api/channels/${general}/messages`, a.token, { poll: { question: 'Lunch?', options: ['Tacos', 'Pho'], multi: false } });
  assert.equal(p.status, 200);
  const [tacos, pho] = p.body.poll.options.map((o: any) => o.id);
  await call('POST', `/api/messages/${p.body.id}/vote`, b.token, { optionIds: [tacos] });
  const v = await call('POST', `/api/messages/${p.body.id}/vote`, b.token, { optionIds: [pho] });
  assert.deepEqual(v.body.poll.options.map((o: any) => o.votes), [[], [b.user.id]]);
  assert.equal((await call('POST', `/api/messages/${p.body.id}/vote`, b.token, { optionIds: [tacos, pho] })).status, 400);
  assert.equal((await call('POST', `/api/messages/${p.body.id}/close-poll`, b.token)).status, 403);
  await call('POST', `/api/messages/${p.body.id}/close-poll`, a.token);
  assert.equal((await call('POST', `/api/messages/${p.body.id}/vote`, b.token, { optionIds: [tacos] })).status, 400);
});

test('forwarding carries a snapshot and checks you can read the original', async () => {
  const orig = await call('POST', `/api/channels/${dm}/messages`, a.token, { body: 'private note' });
  const f = await call('POST', `/api/channels/${general}/messages`, b.token, { body: 'fyi', forwardId: orig.body.id });
  assert.equal(f.body.forward.body, 'private note');
  const c = await signup('cat');
  const inv = await call('POST', `/api/orgs/${orgId}/invites`, a.token, {});
  await call('POST', `/api/invites/${inv.body.code}/accept`, c.token);
  assert.equal((await call('POST', `/api/channels/${general}/messages`, c.token, { forwardId: orig.body.id })).status, 404);
});

test('saved messages with reminders fire once', async () => {
  const m = await call('POST', `/api/channels/${general}/messages`, a.token, { body: 'remember this' });
  const at = Date.now() + 60_000;
  await call('PUT', `/api/messages/${m.body.id}/save`, b.token, { remindAt: at });
  let saved = (await call('GET', '/api/me/saved', b.token)).body;
  assert.equal(saved[0].remindAt, at);
  runJobs(at + 1);
  saved = (await call('GET', '/api/me/saved', b.token)).body;
  assert.equal(saved[0].notified, true);
  await call('DELETE', `/api/messages/${m.body.id}/save`, b.token);
  assert.equal((await call('GET', '/api/me/saved', b.token)).body.length, 0);
});

test('scheduled messages post at their time', async () => {
  const sendAt = Date.now() + 120_000;
  assert.equal((await call('POST', `/api/channels/${general}/scheduled`, a.token, { body: 'too soon', sendAt: Date.now() + 1000 })).status, 400);
  const s = await call('POST', `/api/channels/${general}/scheduled`, a.token, { body: 'good morning', sendAt });
  assert.equal(s.body.length, 1);
  runJobs(sendAt - 1);
  assert.equal((await call('GET', '/api/me/scheduled', a.token)).body.length, 1);
  runJobs(sendAt + 1);
  assert.equal((await call('GET', '/api/me/scheduled', a.token)).body.length, 0);
  const latest = (await call('GET', `/api/channels/${general}/messages`, a.token)).body.messages.at(-1);
  assert.equal(latest.body, 'good morning');
});

test('disappearing messages expire and announce the change', async () => {
  assert.equal((await call('PUT', `/api/channels/${general}/disappearing`, a.token, { seconds: 3600 })).status, 400);
  await call('PUT', `/api/channels/${dm}/disappearing`, a.token, { seconds: 3600 });
  const msgs = (await call('GET', `/api/channels/${dm}/messages`, a.token)).body.messages;
  assert.equal(msgs.at(-1).system.type, 'disappearing');
  const up = await app.inject({
    method: 'POST', url: '/api/uploads', headers: { authorization: `Bearer ${b.token}`, 'content-type': 'multipart/form-data; boundary=X' },
    payload: '--X\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\nContent-Type: text/plain\r\n\r\nbye\r\n--X--\r\n',
  });
  const file = JSON.parse(up.body);
  const fileDir = join(process.env.HEARTH_DATA_DIR!, 'uploads', file.url.split('/')[2]);
  const m = await call('POST', `/api/channels/${dm}/messages`, b.token, { body: 'self-destructing', attachments: [{ id: file.id }] });
  assert.ok(m.body.expiresAt > Date.now());
  assert.ok(existsSync(fileDir));
  runJobs(m.body.expiresAt + 1);
  const after = (await call('GET', `/api/channels/${dm}/messages`, a.token)).body.messages;
  assert.ok(!after.some((x: any) => x.id === m.body.id));
  // Its file goes too.
  assert.ok(!existsSync(fileDir));
  assert.equal((await call('GET', file.url, a.token)).status, 404);
});

test('read receipts are mutual', async () => {
  const m = await call('POST', `/api/channels/${dm}/messages`, a.token, { body: 'seen?' });
  await call('POST', `/api/channels/${dm}/read`, b.token, { messageId: m.body.id });
  let ch = (await call('GET', `/api/channels/${dm}`, a.token)).body;
  assert.equal(ch.readBy[b.user.id], m.body.id);
  // Ben turns receipts off: Ann no longer sees his.
  await call('PUT', '/api/me/prefs', b.token, { readReceipts: false });
  ch = (await call('GET', `/api/channels/${dm}`, a.token)).body;
  assert.equal(ch.readBy[b.user.id], undefined);
});

test('pause notifications and quiet hours', async () => {
  const me = await call('PUT', '/api/me/dnd', a.token, { until: Date.now() + 3600e3 });
  assert.ok(me.body.dndUntil > Date.now());
  const prefs = { ...DEFAULT_PREFS, timezone: 'UTC', dndSchedule: { enabled: true, start: '22:00', end: '08:00', days: [1] } };
  // Monday 23:00 UTC is inside; Tuesday 02:00 still belongs to Monday's window; Tuesday 23:00 isn't a quiet day.
  assert.equal(inDnd(null, prefs, Date.UTC(2026, 0, 5, 23, 0)), true);
  assert.equal(inDnd(null, prefs, Date.UTC(2026, 0, 6, 2, 0)), true);
  assert.equal(inDnd(null, prefs, Date.UTC(2026, 0, 6, 23, 0)), false);
  assert.equal(inDnd(null, prefs, Date.UTC(2026, 0, 5, 12, 0)), false);
});

test('statuses can expire', async () => {
  await call('PATCH', '/api/me', a.token, { statusText: 'In a meeting', statusEmoji: '📅', statusExpiresAt: Date.now() + 1000 });
  runJobs(Date.now() + 2000);
  const me = (await call('GET', '/api/bootstrap', a.token)).body.user;
  assert.equal(me.statusText, null);
});
