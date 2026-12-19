import { createHmac, timingSafeEqual } from 'node:crypto';
import { all, one, run, now } from '../db.ts';
import { getChannelRow } from '../model.ts';
import { joinChannel, postMessage, emitChannelUpdate } from '../messaging.ts';
import { formatEvent, type Notice } from './format.ts';
import { GitHub, githubFor } from './client.ts';
import { config } from '../config.ts';
import type { GithubEvent } from '@hearth/shared';

export const ALL_EVENTS: GithubEvent[] = ['pull_request', 'issues', 'push', 'release', 'workflow_run', 'review', 'issue_comment'];
export const DEFAULT_EVENTS: GithubEvent[] = ['pull_request', 'issues', 'release', 'workflow_run', 'review'];

export function botUserId(): number {
  const row = one<{ id: number }>("SELECT id FROM users WHERE is_bot = 1 AND username = 'github'");
  if (row) return row.id;
  return run("INSERT INTO users (username, display_name, is_bot, created_at, avatar_url) VALUES ('github', 'GitHub', 1, ?, '/bot-github.svg')", now()).id;
}

export function ensureBotInOrg(orgId: number) {
  run('INSERT OR IGNORE INTO org_members (org_id, user_id, role, joined_at) VALUES (?,?,?,?)', orgId, botUserId(), 'member', now());
}

function markSeen(orgId: number, key: string): boolean {
  return run('INSERT OR IGNORE INTO github_seen (org_id, key, created_at) VALUES (?,?,?)', orgId, key, now()).changes > 0;
}

/** Post a notice to every channel in the org subscribed to this repo and event type. Deduplicated across webhook + polling. */
export function deliver(orgId: number, repo: string, n: Notice) {
  const subs = all<{ channel_id: number; events: string }>('SELECT channel_id, events FROM github_subscriptions WHERE org_id = ? AND repo = ?', orgId, repo)
    .filter((s) => (JSON.parse(s.events) as string[]).includes(n.event));
  if (!subs.length) return;
  if (!markSeen(orgId, n.key)) return;
  const bot = botUserId();
  for (const s of subs) {
    try {
      const c = getChannelRow(s.channel_id);
      if (c.archived) continue;
      if (joinChannel(c, bot)) emitChannelUpdate(c.id);
      postMessage({ channel: c, userId: bot, body: n.body, card: { ...n.card, hideBody: true }, skipUnfurl: true });
    } catch (e) { console.error('github deliver failed', e); }
  }
}

// ---------- webhooks ----------
export function verifySignature(secret: string, raw: Buffer, sig: string | undefined) {
  if (!sig?.startsWith('sha256=')) return false;
  const expected = Buffer.from('sha256=' + createHmac('sha256', secret).update(raw).digest('hex'));
  const got = Buffer.from(sig);
  return expected.length === got.length && timingSafeEqual(expected, got);
}

export function handleWebhook(subId: number, event: string, raw: Buffer, sig: string | undefined): boolean {
  const sub = one<{ org_id: number; repo: string; webhook_secret: string }>('SELECT org_id, repo, webhook_secret FROM github_subscriptions WHERE id = ?', subId);
  if (!sub || !verifySignature(sub.webhook_secret, raw, sig)) return false;
  const payload = JSON.parse(raw.toString('utf8'));
  const repo = payload.repository?.full_name ?? sub.repo;
  const n = formatEvent(event, payload, repo);
  if (n) deliver(sub.org_id, repo.toLowerCase() === sub.repo.toLowerCase() ? sub.repo : repo, n);
  return true;
}

/** Try to register a repo webhook (needs a public URL and a token with webhook admin rights). */
export async function tryCreateWebhook(gh: GitHub, subId: number, repo: string, secret: string): Promise<boolean> {
  if (!config.publicUrl || /localhost|127\.0\.0\.1|\.local\b/.test(config.publicUrl)) return false;
  try {
    await gh.req(`/repos/${repo}/hooks`, {
      method: 'POST',
      body: JSON.stringify({ name: 'web', active: true, events: ['push', 'pull_request', 'issues', 'issue_comment', 'pull_request_review', 'release', 'workflow_run'],
        config: { url: `${config.publicUrl}/api/github/webhook/${subId}`, content_type: 'json', secret } }),
    });
    return true;
  } catch { return false; }
}

// ---------- polling (works without a public URL) ----------
async function pollRepo(orgId: number, repo: string, gh: GitHub) {
  const state = one<{ etag: string | null; last_event_id: string | null }>('SELECT etag, last_event_id FROM github_poll_state WHERE org_id = ? AND repo = ?', orgId, repo);
  const first = !state;
  const r = await gh.req<any[]>(`/repos/${repo}/events?per_page=50`, { etag: state?.etag ?? undefined });
  if (r.status !== 304 && Array.isArray(r.data)) {
    const last = BigInt(state?.last_event_id ?? '0');
    const fresh = r.data.filter((e) => BigInt(e.id) > last).reverse();
    const newest = r.data[0]?.id ?? state?.last_event_id ?? null;
    run('INSERT INTO github_poll_state (org_id, repo, etag, last_event_id) VALUES (?,?,?,?) ON CONFLICT(org_id, repo) DO UPDATE SET etag = excluded.etag, last_event_id = excluded.last_event_id',
      orgId, repo, r.etag, newest);
    if (!first) {
      for (const e of fresh) {
        const payload = { ...e.payload, sender: e.actor, actor: e.actor?.login };
        if (e.type === 'PushEvent' && !payload.commits?.length && payload.before && payload.head) {
          // Newer Events API payloads omit commits; fetch them.
          try {
            const cmp = await gh.get(`/repos/${repo}/compare/${payload.before}...${payload.head}`);
            payload.commits = (cmp.commits ?? []).map((c: any) => ({ id: c.sha, message: c.commit.message, author: { name: c.commit.author?.name }, url: c.html_url }));
            payload.size = cmp.total_commits ?? payload.commits.length;
            payload.compare = cmp.html_url;
          } catch {}
        }
        const n = formatEvent(e.type, payload, repo);
        if (n) deliver(orgId, repo, n);
      }
    }
  }
  // Workflow runs aren't in the Events API.
  const wantsRuns = all<{ events: string }>('SELECT events FROM github_subscriptions WHERE org_id = ? AND repo = ?', orgId, repo).some((s) => s.events.includes('workflow_run'));
  if (wantsRuns) {
    const runs = await gh.get(`/repos/${repo}/actions/runs?per_page=10&status=completed`).catch(() => null);
    const cutoff = now() - 15 * 60e3;
    for (const w of (runs?.workflow_runs ?? []).reverse()) {
      if (Date.parse(w.updated_at) < cutoff) { markSeen(orgId, `run:${repo}:${w.id}:${w.run_attempt ?? 1}`); continue; }
      if (first) { markSeen(orgId, `run:${repo}:${w.id}:${w.run_attempt ?? 1}`); continue; }
      const n = formatEvent('workflow_run', { workflow_run: w }, repo);
      if (n) deliver(orgId, repo, n);
    }
  }
}

let polling = false;
async function pollAll() {
  if (polling) return;
  polling = true;
  try {
    const pairs = all<{ org_id: number; repo: string }>('SELECT DISTINCT org_id, repo FROM github_subscriptions');
    for (const p of pairs) {
      const gh = githubFor(p.org_id);
      if (!gh) continue;
      try { await pollRepo(p.org_id, p.repo, gh); } catch (e: any) { if (config.dev) console.warn(`github poll ${p.repo}:`, e.message); }
    }
    run('DELETE FROM github_seen WHERE created_at < ?', now() - 30 * 864e5);
  } finally { polling = false; }
}

export function startPoller() {
  if (config.githubPollSeconds <= 0) return;
  setTimeout(pollAll, 5000);
  setInterval(pollAll, config.githubPollSeconds * 1000).unref();
}
