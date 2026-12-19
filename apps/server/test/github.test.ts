import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHmac } from 'node:crypto';

process.env.HEARTH_DATA_DIR = mkdtempSync(join(tmpdir(), 'hearth-gh-'));
// These suites cover other features on an open server; test/hosting.test.ts covers the closed defaults.
process.env.HEARTH_SIGNUP = 'open';
process.env.HEARTH_ORG_CREATION = 'anyone';
process.env.HEARTH_JOIN_APPROVAL = 'off';
process.env.HEARTH_UNFURL = 'off';
process.env.HEARTH_GITHUB_POLL_SECONDS = '0';

const { formatEvent } = await import('../src/github/format.ts');

test('formats a merged pull request', () => {
  const n = formatEvent('pull_request', { action: 'closed', sender: { login: 'ann' }, pull_request: { number: 7, title: 'Add search', merged: true, merged_by: { login: 'ann' }, user: { login: 'bo' }, html_url: 'u', head: { ref: 'f' }, base: { ref: 'main' } } }, 'o/r')!;
  assert.equal(n.event, 'pull_request');
  assert.match(n.body, /merged a pull request: #7 Add search/);
  assert.equal(n.key, 'pr:o/r:7:merged');
});

test('ignores noise: labeled PRs, tag pushes, in-progress runs', () => {
  assert.equal(formatEvent('pull_request', { action: 'labeled', pull_request: { number: 1 } }, 'o/r'), null);
  assert.equal(formatEvent('push', { ref: 'refs/tags/v1', commits: [{}] }, 'o/r'), null);
  assert.equal(formatEvent('workflow_run', { workflow_run: { status: 'in_progress' } }, 'o/r'), null);
});

test('formats a failed CI run', () => {
  const n = formatEvent('workflow_run', { workflow_run: { id: 1, status: 'completed', conclusion: 'failure', name: 'CI', head_branch: 'main', head_sha: 'abcdef1234', html_url: 'u' } }, 'o/r')!;
  assert.match(n.body, /CI failure on main/);
});

test('bot answers questions from (mocked) GitHub data, and webhooks are verified', async () => {
  const realFetch = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input);
    if (!url.startsWith('https://api.github.com')) return realFetch(input, init);
    calls.push(url);
    const json = (d: unknown) => new Response(JSON.stringify(d), { status: 200, headers: { 'content-type': 'application/json', etag: 'x' } });
    if (url.endsWith('/user')) return json({ login: 'octo' });
    if (url.match(/\/repos\/acme\/api$/)) return json({ full_name: 'acme/api', html_url: 'https://github.com/acme/api', default_branch: 'main' });
    if (url.includes('/search/issues')) return json({ total_count: 2, items: [{ number: 12, title: 'Faster search', html_url: 'h', user: { login: 'ann' }, updated_at: new Date().toISOString(), comments: 1 }, { number: 13, title: 'Fix login', html_url: 'h', user: { login: 'bo' }, updated_at: new Date().toISOString(), comments: 0 }] });
    if (url.includes('/hooks')) return new Response('{}', { status: 404 });
    return json([]);
  }) as typeof fetch;

  const { buildApp } = await import('../src/index.ts');
  const { startBot } = await import('../src/github/bot.ts');
  const { botUserId } = await import('../src/github/service.ts');
  const app = await buildApp();
  await app.ready();
  botUserId();
  startBot();
  const call = async (method: string, url: string, token?: string, payload?: unknown, headers: Record<string, string> = {}) => {
    const r = await app.inject({ method: method as any, url, payload: payload as any, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } });
    return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
  };
  const { body: a } = await call('POST', '/api/auth/signup', undefined, { username: 'ann', displayName: 'Ann', password: 'password123' });
  const { body: org } = await call('POST', '/api/orgs', a.token, { name: 'Acme' });
  const general = (await call('GET', `/api/orgs/${org.id}/channels`, a.token)).body.find((c: any) => c.name === 'general').id;

  assert.equal((await call('PUT', `/api/orgs/${org.id}/github`, a.token, { token: 'ghp_testtoken123' })).body.login, 'octo');
  const sub = await call('POST', `/api/orgs/${org.id}/github/subscriptions`, a.token, { repo: 'acme/api', channelId: general, events: ['pull_request'] });
  assert.equal(sub.status, 200, JSON.stringify(sub.body));

  // Ask the bot.
  const bot = botUserId();
  const q = await call('POST', `/api/channels/${general}/messages`, a.token, { body: `<@${bot}> open prs` });
  await new Promise((r) => setTimeout(r, 200));
  const thread = await call('GET', `/api/messages/${q.body.id}/thread`, a.token);
  assert.equal(thread.body.replies.length, 1);
  const reply = thread.body.replies[0];
  assert.equal(reply.userId, bot);
  assert.match(reply.card.title, /2 open pull requests/);
  assert.ok(calls.some((u) => decodeURIComponent(u).includes('repo:acme/api is:pr is:open')));

  // Webhook with a bad signature is refused; a good one posts to the channel.
  const payload = JSON.stringify({ action: 'opened', repository: { full_name: 'acme/api' }, sender: { login: 'bo' }, pull_request: { number: 14, title: 'New thing', user: { login: 'bo' }, html_url: 'h', head: { ref: 'x' }, base: { ref: 'main' } } });
  const bad = await app.inject({ method: 'POST', url: `/api/github/webhook/${sub.body.id}`, payload, headers: { 'content-type': 'application/json', 'x-github-event': 'pull_request', 'x-hub-signature-256': 'sha256=00' } });
  assert.equal(bad.statusCode, 401);
  const { db } = await import('../src/db.ts');
  const secret = (db.prepare('SELECT webhook_secret FROM github_subscriptions WHERE id = ?').get(sub.body.id) as any).webhook_secret;
  const sig = 'sha256=' + createHmac('sha256', secret).update(payload).digest('hex');
  const good = await app.inject({ method: 'POST', url: `/api/github/webhook/${sub.body.id}`, payload, headers: { 'content-type': 'application/json', 'x-github-event': 'pull_request', 'x-hub-signature-256': sig } });
  assert.equal(good.statusCode, 200);
  const msgs = await call('GET', `/api/channels/${general}/messages`, a.token);
  assert.ok(msgs.body.messages.some((m: any) => m.card?.title === '#14 New thing'));
  // Same delivery twice is deduplicated.
  await app.inject({ method: 'POST', url: `/api/github/webhook/${sub.body.id}`, payload, headers: { 'content-type': 'application/json', 'x-github-event': 'pull_request', 'x-hub-signature-256': sig } });
  const msgs2 = await call('GET', `/api/channels/${general}/messages`, a.token);
  assert.equal(msgs2.body.messages.filter((m: any) => m.card?.title === '#14 New thing').length, 1);

  globalThis.fetch = realFetch;
  await app.close();
});
