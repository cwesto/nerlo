import type { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import { all, one, run, now } from '../db.ts';
import { requireAuth, requireOrg, requirePermission, can, encrypt } from '../auth.ts';
import { assertCanRead, getChannelRow } from '../model.ts';
import { parse, z, idParam } from '../validate.ts';
import { bad, conflict, notFound } from '../errors.ts';
import { GitHub, githubFor } from '../github/client.ts';
import { ALL_EVENTS, DEFAULT_EVENTS, botUserId, ensureBotInOrg, handleWebhook, tryCreateWebhook } from '../github/service.ts';
import { joinChannel, emitChannelUpdate, postMessage } from '../messaging.ts';
import { emitTo } from '../realtime.ts';
import { config } from '../config.ts';
import type { GithubEvent } from '@hearth/shared';

export default async function (app: FastifyInstance) {
  // Webhook receiver: raw body needed for the signature check.
  app.register(async (app) => {
    app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
    app.post('/api/github/webhook/:id', async (req, reply) => {
      const event = String(req.headers['x-github-event'] ?? '');
      if (event === 'ping') return { ok: true };
      const ok = handleWebhook(Number((req.params as any).id), event, req.body as Buffer, req.headers['x-hub-signature-256'] as string | undefined);
      if (!ok) return reply.code(401).send({ error: 'Bad signature' });
      return { ok: true };
    });
  });

  app.register(async (app) => {
    app.addHook('preHandler', requireAuth);

    app.get('/api/orgs/:id/github', async (req) => {
      const { id } = parse(idParam, req.params);
      requireOrg(id, req.user.id);
      const admin = can(id, req.user.id, 'integrations');
      const conn = one('SELECT login, created_at FROM github_connections WHERE org_id = ?', id);
      const subs = all(`SELECT s.*, c.name channel_name FROM github_subscriptions s JOIN channels c ON c.id = s.channel_id WHERE s.org_id = ? ORDER BY s.repo`, id)
        .map((s) => ({ id: s.id, channelId: s.channel_id, channelName: s.channel_name, repo: s.repo, events: JSON.parse(s.events), createdAt: s.created_at,
          webhookUrl: admin && config.publicUrl ? `${config.publicUrl}/api/github/webhook/${s.id}` : null, webhookSecret: admin ? s.webhook_secret : null }));
      return { connected: !!conn, login: conn?.login ?? null, connectedAt: conn?.created_at ?? null, subscriptions: subs, botUserId: botUserId(), events: ALL_EVENTS, publicUrl: config.publicUrl || null, pollSeconds: config.githubPollSeconds };
    });

    app.put('/api/orgs/:id/github', async (req) => {
      const { id } = parse(idParam, req.params);
      requirePermission(id, req.user.id, 'integrations');
      const b = parse(z.object({ token: z.string().trim().min(10).max(500) }), req.body);
      const gh = new GitHub(b.token);
      let login: string;
      try { login = (await gh.get('/user')).login; } catch { throw bad('GitHub rejected that token. Check it was copied correctly and has not expired.'); }
      run('INSERT INTO github_connections (org_id, token_enc, login, connected_by, created_at) VALUES (?,?,?,?,?) ON CONFLICT(org_id) DO UPDATE SET token_enc = excluded.token_enc, login = excluded.login, connected_by = excluded.connected_by',
        id, encrypt(b.token), login, req.user.id, now());
      ensureBotInOrg(id);
      emitTo(all<{ user_id: number }>('SELECT user_id FROM org_members WHERE org_id = ?', id).map((r) => r.user_id), 'org:update', { orgId: id });
      return { ok: true, login };
    });

    app.delete('/api/orgs/:id/github', async (req) => {
      const { id } = parse(idParam, req.params);
      requirePermission(id, req.user.id, 'integrations');
      run('DELETE FROM github_connections WHERE org_id = ?', id);
      return { ok: true };
    });

    // Repos the token can see, for the picker.
    app.get('/api/orgs/:id/github/repos', async (req) => {
      const { id } = parse(idParam, req.params);
      requirePermission(id, req.user.id, 'integrations');
      const gh = githubFor(id);
      if (!gh) throw bad('Connect GitHub first');
      const repos: any[] = [];
      for (let page = 1; page <= 5; page++) {
        const batch = await gh.get(`/user/repos?per_page=100&sort=pushed&page=${page}`);
        repos.push(...batch);
        if (batch.length < 100) break;
      }
      return repos.map((r) => ({ fullName: r.full_name, private: r.private, description: r.description, pushedAt: r.pushed_at }));
    });

    app.post('/api/orgs/:id/github/subscriptions', async (req) => {
      const { id } = parse(idParam, req.params);
      requirePermission(id, req.user.id, 'integrations');
      const b = parse(z.object({
        repo: z.string().trim().regex(/^[\w.-]+\/[\w.-]+$/, 'Use the owner/name form'),
        channelId: z.number().int(),
        events: z.array(z.enum(ALL_EVENTS as [GithubEvent, ...GithubEvent[]])).min(1).default(DEFAULT_EVENTS),
      }), req.body);
      const c = assertCanRead(b.channelId, req.user.id);
      if (c.org_id !== id) throw notFound('Channel not found');
      const gh = githubFor(id);
      if (!gh) throw bad('Connect GitHub first');
      const info = await gh.get(`/repos/${b.repo}`).catch(() => { throw bad(`The token can't see ${b.repo}. Grant it access to that repository.`); });
      if (one('SELECT 1 FROM github_subscriptions WHERE channel_id = ? AND repo = ?', c.id, info.full_name)) throw conflict('That channel already follows this repo');
      const secret = randomBytes(20).toString('hex');
      const { id: subId } = run('INSERT INTO github_subscriptions (org_id, channel_id, repo, events, webhook_secret, created_by, created_at) VALUES (?,?,?,?,?,?,?)',
        id, c.id, info.full_name, JSON.stringify(b.events), secret, req.user.id, now());
      ensureBotInOrg(id);
      const bot = botUserId();
      joinChannel(getChannelRow(c.id), bot);
      emitChannelUpdate(c.id);
      const webhook = await tryCreateWebhook(gh, subId, info.full_name, secret);
      postMessage({ channel: getChannelRow(c.id), userId: bot, skipUnfurl: true,
        body: `This channel now follows ${info.full_name}. Ask me about it any time: mention @github or start a message with /gh.`,
        card: { kind: 'github', color: '#57606a', repo: info.full_name, url: info.html_url, title: `Following ${info.full_name}`, fields: [{ label: 'Updates', value: b.events.map((e) => e.replace('_', ' ')).join(', ') }, { label: 'Delivery', value: webhook ? 'Instant (webhook)' : `Checked every ${config.githubPollSeconds}s` }] } });
      return { id: subId, webhook };
    });

    app.patch('/api/orgs/:id/github/subscriptions/:subId', async (req) => {
      const { id } = parse(idParam, req.params);
      requirePermission(id, req.user.id, 'integrations');
      const b = parse(z.object({ events: z.array(z.enum(ALL_EVENTS as [GithubEvent, ...GithubEvent[]])).min(1) }), req.body);
      run('UPDATE github_subscriptions SET events = ? WHERE id = ? AND org_id = ?', JSON.stringify(b.events), Number((req.params as any).subId), id);
      return { ok: true };
    });

    app.delete('/api/orgs/:id/github/subscriptions/:subId', async (req) => {
      const { id } = parse(idParam, req.params);
      requirePermission(id, req.user.id, 'integrations');
      run('DELETE FROM github_subscriptions WHERE id = ? AND org_id = ?', Number((req.params as any).subId), id);
      return { ok: true };
    });
  });
}
