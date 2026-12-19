// The GitHub bot answers questions using only GitHub data: no outside AI service.
// It understands plain-language requests through keyword matching.
import type { BotCard, Message } from '@hearth/shared';
import { all } from '../db.ts';
import { onMessage, postMessage } from '../messaging.ts';
import { getChannelRow, type ChannelRow } from '../model.ts';
import { botUserId } from './service.ts';
import { githubFor, type GitHub } from './client.ts';

const ago = (iso: string) => {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
};

const HELP: BotCard = {
  kind: 'github', color: '#57606a', title: 'Things you can ask me',
  items: [
    { title: 'open PRs  ·  PRs in api  ·  PRs by octocat', meta: 'Pull requests' },
    { title: 'issues  ·  bugs in web  ·  issues labeled design', meta: 'Issues' },
    { title: '#42  ·  status of PR 42  ·  owner/repo#42', meta: 'One PR or issue, with checks' },
    { title: 'what changed this week  ·  commits today in api', meta: 'Recent commits' },
    { title: 'CI status  ·  failing builds  ·  last deploy', meta: 'GitHub Actions' },
    { title: 'latest release  ·  releases', meta: 'Releases' },
    { title: 'needs review  ·  stale PRs', meta: 'Review queue' },
    { title: 'search login timeout', meta: 'Search issues and PRs' },
    { title: 'repos', meta: 'Repos I watch here' },
  ],
  footer: 'Mention me (@github) or start a message with /gh.',
};

interface Ctx { gh: GitHub; channel: ChannelRow; repos: string[]; text: string }

function subscribedRepos(c: ChannelRow) {
  const inChannel = all<{ repo: string }>('SELECT DISTINCT repo FROM github_subscriptions WHERE channel_id = ?', c.id).map((r) => r.repo);
  const inOrg = all<{ repo: string }>('SELECT DISTINCT repo FROM github_subscriptions WHERE org_id = ?', c.org_id).map((r) => r.repo);
  return { inChannel, inOrg };
}

/** Pick the repo the user means: explicit owner/repo, a short name we know, or the channel's own repo. */
function resolveRepo(text: string, c: ChannelRow): { repo?: string; error?: string; all: string[] } {
  const explicit = text.match(/\b([\w.-]+\/[\w.-]+?)(?=#|\s|$|[?,.!])/);
  const { inChannel, inOrg } = subscribedRepos(c);
  const known = [...new Set([...inChannel, ...inOrg])];
  if (explicit && !explicit[1].includes('://')) return { repo: explicit[1], all: known };
  const lower = text.toLowerCase();
  const short = known.filter((r) => new RegExp(`\\b${r.split('/')[1].toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(lower));
  if (short.length === 1) return { repo: short[0], all: known };
  if (inChannel.length === 1) return { repo: inChannel[0], all: known };
  if (!inChannel.length && inOrg.length === 1) return { repo: inOrg[0], all: known };
  if (!known.length) return { error: 'No repositories are connected yet. An admin can add them in **Organization settings → GitHub**, or name one directly, like `octocat/hello-world`.', all: known };
  return { error: `Which repo? I watch ${known.map((r) => `\`${r}\``).join(', ')}. Add a name to your question.`, all: known };
}

function sinceFrom(text: string): { since: Date; label: string } {
  const t = text.toLowerCase();
  const d = new Date();
  if (/\btoday\b/.test(t)) { d.setHours(0, 0, 0, 0); return { since: d, label: 'today' }; }
  if (/\byesterday\b/.test(t)) { d.setDate(d.getDate() - 1); d.setHours(0, 0, 0, 0); return { since: d, label: 'since yesterday' }; }
  const n = t.match(/(?:last|past)\s+(\d+)\s+(day|week|hour)s?/);
  if (n) { const k = Number(n[1]) * (n[2] === 'week' ? 7 * 864e5 : n[2] === 'hour' ? 36e5 : 864e5); return { since: new Date(Date.now() - k), label: `in the last ${n[1]} ${n[2]}${n[1] === '1' ? '' : 's'}` }; }
  if (/\bmonth\b/.test(t)) return { since: new Date(Date.now() - 30 * 864e5), label: 'in the last 30 days' };
  if (/\bweek\b/.test(t)) return { since: new Date(Date.now() - 7 * 864e5), label: 'in the last 7 days' };
  return { since: new Date(Date.now() - 7 * 864e5), label: 'in the last 7 days' };
}

async function showNumber(ctx: Ctx, repo: string, num: number): Promise<{ body: string; card: BotCard }> {
  const is = await ctx.gh.get(`/repos/${repo}/issues/${num}`);
  if (!is.pull_request) {
    return {
      body: `#${num} ${is.title}`,
      card: {
        kind: 'github', repo, url: is.html_url, title: `#${num} ${is.title}`, color: is.state === 'open' ? '#1f883d' : '#8250df',
        fields: [
          { label: 'State', value: is.state === 'open' ? 'Open' : `Closed${is.state_reason === 'not_planned' ? ' (not planned)' : ''}` },
          { label: 'Opened by', value: `${is.user.login}, ${ago(is.created_at)}` },
          ...(is.assignees?.length ? [{ label: 'Assignees', value: is.assignees.map((a: any) => a.login).join(', ') }] : []),
          ...(is.labels?.length ? [{ label: 'Labels', value: is.labels.map((l: any) => l.name).join(', ') }] : []),
          { label: 'Comments', value: String(is.comments) },
        ],
        footer: (is.body ?? '').slice(0, 400) || undefined,
      },
    };
  }
  const pr = await ctx.gh.get(`/repos/${repo}/pulls/${num}`);
  const [checks, reviews] = await Promise.all([
    ctx.gh.get(`/repos/${repo}/commits/${pr.head.sha}/check-runs?per_page=50`).catch(() => null),
    ctx.gh.get(`/repos/${repo}/pulls/${num}/reviews?per_page=50`).catch(() => []),
  ]);
  const runs: any[] = checks?.check_runs ?? [];
  const failed = runs.filter((r) => ['failure', 'timed_out', 'action_required'].includes(r.conclusion));
  const pending = runs.filter((r) => r.status !== 'completed');
  const checkText = !runs.length ? 'No checks' : failed.length ? `${failed.length} failing (${failed.slice(0, 3).map((r) => r.name).join(', ')})` : pending.length ? `${pending.length} running` : `All ${runs.length} passed`;
  const latest = new Map<string, string>();
  for (const r of reviews as any[]) if (r.state !== 'COMMENTED') latest.set(r.user.login, r.state);
  const approvals = [...latest].filter(([, s]) => s === 'APPROVED').map(([u]) => u);
  const changes = [...latest].filter(([, s]) => s === 'CHANGES_REQUESTED').map(([u]) => u);
  const state = pr.merged ? 'Merged' : pr.state === 'closed' ? 'Closed' : pr.draft ? 'Draft' : 'Open';
  return {
    body: `PR #${num} ${pr.title}: ${state.toLowerCase()}, checks: ${checkText.toLowerCase()}`,
    card: {
      kind: 'github', repo, url: pr.html_url, title: `#${num} ${pr.title}`,
      color: pr.merged ? '#8250df' : pr.state === 'closed' ? '#cf222e' : failed.length ? '#cf222e' : pr.draft ? '#6e7781' : '#1f883d',
      fields: [
        { label: 'State', value: state + (pr.mergeable_state === 'dirty' ? ' · has conflicts' : '') },
        { label: 'Author', value: `${pr.user.login}, ${ago(pr.created_at)}` },
        { label: 'Branch', value: `${pr.head.ref} → ${pr.base.ref}` },
        { label: 'Checks', value: checkText },
        { label: 'Reviews', value: [approvals.length ? `✓ ${approvals.join(', ')}` : '', changes.length ? `Changes requested by ${changes.join(', ')}` : '', pr.requested_reviewers?.length ? `Waiting on ${pr.requested_reviewers.map((r: any) => r.login).join(', ')}` : ''].filter(Boolean).join(' · ') || 'None yet' },
        { label: 'Size', value: `+${pr.additions} −${pr.deletions} in ${pr.changed_files} files, ${pr.commits} commits` },
      ],
    },
  };
}

async function answer(ctx: Ctx): Promise<{ body: string; card?: BotCard }> {
  const t = ctx.text.toLowerCase().trim();
  if (!t || /^(help|\?|what can you do|commands)\b/.test(t)) return { body: 'Here is what I can help with.', card: HELP };

  if (/^repos?\b|which repos|what repos/.test(t)) {
    const { inChannel, inOrg } = subscribedRepos(ctx.channel);
    if (!inOrg.length) return { body: 'No repositories are connected yet. An admin can add them in **Organization settings → GitHub**.' };
    return { body: 'Repositories I watch', card: { kind: 'github', title: 'Watched repositories', color: '#57606a', items: inOrg.map((r) => ({ title: r, url: `https://github.com/${r}`, meta: inChannel.includes(r) ? 'this channel' : 'elsewhere in this org' })) } };
  }

  // A specific number: "#42", "pr 42", "owner/repo#42"
  const num = t.match(/(?:#|\b(?:pr|issue|pull request|number)\s*#?)(\d+)\b/);
  const r = resolveRepo(ctx.text, ctx.channel);
  if (r.error && !(r.all.length === 0 && /search/.test(t))) return { body: r.error };
  const repo = r.repo!;
  if (num) return showNumber(ctx, repo, Number(num[1]));

  if (/\bsearch\b|\bfind\b/.test(t)) {
    const q = ctx.text.replace(/.*?\b(search|find)\b\s*(for)?/i, '').replace(/\b[\w.-]+\/[\w.-]+\b/, '').trim();
    if (!q) return { body: 'What should I search for? Try `search login timeout`.' };
    const res = await ctx.gh.get(`/search/issues?q=${encodeURIComponent(`${q} repo:${repo}`)}&per_page=8`);
    if (!res.items?.length) return { body: `Nothing in \`${repo}\` matches “${q}”.` };
    return { body: `Search results for “${q}”`, card: { kind: 'github', repo, color: '#57606a', title: `${res.total_count} results for “${q}”`, items: res.items.map((i: any) => ({ title: `#${i.number} ${i.title}`, url: i.html_url, state: i.pull_request ? (i.pull_request.merged_at ? 'merged' : i.state) : i.state, meta: `${i.pull_request ? 'PR' : 'Issue'} · ${i.user.login} · ${ago(i.updated_at)}` })) } };
  }

  if (/\b(ci|build|builds|actions?|workflows?|checks?|pipeline|deploy|deploys|deployment|tests?)\b/.test(t)) {
    const failing = /\b(fail|failing|failed|broken|red)\b/.test(t);
    const runs = await ctx.gh.get(`/repos/${repo}/actions/runs?per_page=${failing ? 30 : 10}${failing ? '&status=failure' : ''}`);
    let list: any[] = runs.workflow_runs ?? [];
    if (/deploy/.test(t)) list = list.filter((w) => /deploy|release|publish/i.test(w.name));
    if (!list.length) return { body: failing ? `No failing runs in \`${repo}\` recently.` : `I couldn't find any workflow runs in \`${repo}\`.` };
    const icon = (w: any) => w.status !== 'completed' ? '◌' : w.conclusion === 'success' ? '✓' : w.conclusion === 'skipped' ? '–' : '✕';
    const latestMain = list.find((w) => w.head_branch === (runs.workflow_runs?.[0]?.repository?.default_branch ?? 'main'));
    return {
      body: latestMain ? `Latest on ${latestMain.head_branch}: ${latestMain.name} ${latestMain.conclusion ?? latestMain.status}` : 'Recent workflow runs',
      card: { kind: 'github', repo, color: list[0].conclusion === 'success' ? '#1f883d' : list[0].status !== 'completed' ? '#9a6700' : '#cf222e', title: failing ? 'Recent failing runs' : 'Recent workflow runs',
        items: list.slice(0, 8).map((w) => ({ title: `${icon(w)} ${w.name}`, url: w.html_url, state: w.status === 'completed' ? w.conclusion : w.status, meta: `${w.head_branch} · ${(w.display_title ?? '').slice(0, 60)} · ${ago(w.updated_at)}` })) },
    };
  }

  if (/\brelease|version|tag\b/.test(t)) {
    const rels = await ctx.gh.get(`/repos/${repo}/releases?per_page=${/latest|last|newest|current/.test(t) ? 1 : 5}`);
    if (!rels.length) return { body: `\`${repo}\` has no releases yet.` };
    if (rels.length === 1) return { body: `Latest release: ${rels[0].name || rels[0].tag_name}`, card: { kind: 'github', repo, color: '#0969da', url: rels[0].html_url, title: rels[0].name || rels[0].tag_name, fields: [{ label: 'Tag', value: rels[0].tag_name }, { label: 'Published', value: ago(rels[0].published_at) }], footer: (rels[0].body ?? '').slice(0, 600) || undefined } };
    return { body: 'Recent releases', card: { kind: 'github', repo, color: '#0969da', title: 'Recent releases', items: rels.map((x: any) => ({ title: x.name || x.tag_name, url: x.html_url, meta: `${x.tag_name} · ${ago(x.published_at)}` })) } };
  }

  if (/\b(commits?|changed|changes|activity|happening|shipped|merged|pushed|new|going on)\b/.test(t) && !/\b(prs?|pull)\b/.test(t)) {
    const { since, label } = sinceFrom(t);
    const commits = await ctx.gh.get(`/repos/${repo}/commits?since=${since.toISOString()}&per_page=30`);
    const merged = await ctx.gh.get(`/search/issues?q=${encodeURIComponent(`repo:${repo} is:pr is:merged merged:>=${since.toISOString().slice(0, 10)}`)}&per_page=10`).catch(() => ({ items: [] }));
    if (!commits.length && !merged.items?.length) return { body: `Quiet: nothing landed on the default branch of \`${repo}\` ${label}.` };
    const authors = new Map<string, number>();
    for (const c of commits) { const a = c.author?.login ?? c.commit.author?.name ?? 'unknown'; authors.set(a, (authors.get(a) ?? 0) + 1); }
    const top = [...authors].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([a, n]) => `${a} (${n})`).join(', ');
    const items = merged.items?.length
      ? merged.items.map((p: any) => ({ title: `#${p.number} ${p.title}`, url: p.html_url, state: 'merged', meta: `${p.user.login} · merged ${ago(p.closed_at)}` }))
      : commits.slice(0, 8).map((c: any) => ({ title: c.commit.message.split('\n')[0], url: c.html_url, meta: `${c.sha.slice(0, 7)} · ${c.author?.login ?? c.commit.author?.name} · ${ago(c.commit.author.date)}` }));
    return { body: `${commits.length} commits ${label}`, card: { kind: 'github', repo, color: '#57606a', title: `What changed ${label}`, fields: [{ label: 'Commits', value: `${commits.length}${commits.length === 30 ? '+' : ''}` }, { label: 'Merged PRs', value: String(merged.total_count ?? merged.items?.length ?? 0) }, ...(top ? [{ label: 'Most active', value: top }] : [])], items } };
  }

  if (/\b(review|reviews|stale|waiting|blocked)\b/.test(t)) {
    const stale = /stale|old|waiting|blocked/.test(t);
    const prs: any[] = await ctx.gh.get(`/repos/${repo}/pulls?state=open&per_page=50&sort=${stale ? 'updated' : 'created'}&direction=${stale ? 'asc' : 'desc'}`);
    const list = prs.filter((p) => !p.draft && (stale ? Date.now() - Date.parse(p.updated_at) > 3 * 864e5 : p.requested_reviewers?.length || p.requested_teams?.length));
    if (!list.length) return { body: stale ? 'No stale PRs. Everything open has moved in the last 3 days.' : `No PRs in \`${repo}\` are waiting on review.` };
    return { body: stale ? 'Stale pull requests' : 'Pull requests waiting on review', card: { kind: 'github', repo, color: '#9a6700', title: stale ? `${list.length} PRs without activity for 3+ days` : `${list.length} PRs need review`, items: list.slice(0, 10).map((p) => ({ title: `#${p.number} ${p.title}`, url: p.html_url, state: 'open', meta: `${p.user.login} · ${stale ? 'updated ' + ago(p.updated_at) : 'waiting on ' + (p.requested_reviewers ?? []).map((r: any) => r.login).join(', ')}` })) } };
  }

  if (/\b(prs?|pull requests?|pulls?|merge requests?)\b/.test(t)) {
    const closed = /\b(merged|closed|recent(ly)? merged)\b/.test(t);
    const by = t.match(/\bby\s+@?([\w-]+)/)?.[1];
    const q = `repo:${repo} is:pr ${closed ? 'is:merged' : 'is:open'}${by ? ` author:${by}` : ''}${/\bdrafts?\b/.test(t) ? ' draft:true' : ''}`;
    const res = await ctx.gh.get(`/search/issues?q=${encodeURIComponent(q)}&per_page=10&sort=updated`);
    if (!res.items?.length) return { body: `No ${closed ? 'merged' : 'open'} pull requests${by ? ` by ${by}` : ''} in \`${repo}\`.` };
    return { body: `${res.total_count} ${closed ? 'merged' : 'open'} pull requests`, card: { kind: 'github', repo, color: closed ? '#8250df' : '#1f883d', url: `https://github.com/${repo}/pulls`, title: `${res.total_count} ${closed ? 'merged' : 'open'} pull request${res.total_count === 1 ? '' : 's'}${by ? ` by ${by}` : ''}`, items: res.items.map((p: any) => ({ title: `#${p.number} ${p.title}`, url: p.html_url, state: closed ? 'merged' : p.draft ? 'draft' : 'open', meta: `${p.user.login} · updated ${ago(p.updated_at)}${p.comments ? ` · ${p.comments} comments` : ''}` })) } };
  }

  if (/\b(issues?|bugs?|tickets?|todo|tasks?)\b/.test(t)) {
    const label = t.match(/\blabel(?:ed|led)?\s+["']?([\w -]+?)["']?(?:$|\s+in\b)/)?.[1] ?? (/\bbugs?\b/.test(t) ? 'bug' : undefined);
    const closed = /\bclosed\b/.test(t);
    const assignee = t.match(/\bassigned to\s+@?([\w-]+)/)?.[1];
    const q = `repo:${repo} is:issue ${closed ? 'is:closed' : 'is:open'}${label ? ` label:"${label}"` : ''}${assignee ? ` assignee:${assignee}` : ''}`;
    const res = await ctx.gh.get(`/search/issues?q=${encodeURIComponent(q)}&per_page=10&sort=updated`);
    if (!res.items?.length) return { body: `No ${closed ? 'closed' : 'open'} issues${label ? ` labeled “${label}”` : ''} in \`${repo}\`.` };
    return { body: `${res.total_count} ${closed ? 'closed' : 'open'} issues`, card: { kind: 'github', repo, color: '#1f883d', url: `https://github.com/${repo}/issues`, title: `${res.total_count} ${closed ? 'closed' : 'open'} issue${res.total_count === 1 ? '' : 's'}${label ? ` labeled “${label}”` : ''}`, items: res.items.map((i: any) => ({ title: `#${i.number} ${i.title}`, url: i.html_url, state: i.state, meta: `${i.user.login} · ${ago(i.updated_at)}${i.labels?.length ? ' · ' + i.labels.map((l: any) => l.name).slice(0, 3).join(', ') : ''}` })) } };
  }

  // Fallback: a repo overview.
  const info = await ctx.gh.get(`/repos/${repo}`);
  const [prs, runs] = await Promise.all([
    ctx.gh.get(`/search/issues?q=${encodeURIComponent(`repo:${repo} is:pr is:open`)}&per_page=1`).catch(() => ({ total_count: '?' })),
    ctx.gh.get(`/repos/${repo}/actions/runs?per_page=1&branch=${info.default_branch}`).catch(() => null),
  ]);
  const last = runs?.workflow_runs?.[0];
  return {
    body: `I'm not sure what you meant, so here's an overview of ${repo}. Say “help” to see what I understand.`,
    card: { kind: 'github', repo, url: info.html_url, color: '#57606a', title: info.full_name, fields: [
      { label: 'Open PRs', value: String(prs.total_count) }, { label: 'Open issues', value: String(info.open_issues_count - (typeof prs.total_count === 'number' ? prs.total_count : 0)) },
      { label: 'Default branch', value: info.default_branch }, { label: 'Last push', value: ago(info.pushed_at) },
      ...(last ? [{ label: 'Latest CI', value: `${last.name}: ${last.conclusion ?? last.status}` }] : []),
    ], footer: info.description ?? undefined },
  };
}

export function startBot() {
  onMessage(async (m: Message, c: ChannelRow) => {
    const bot = botUserId();
    if (m.userId === bot || m.deleted) return;
    const mentioned = m.body.includes(`<@${bot}>`);
    const slash = /^\s*[/!]gh\b/i.test(m.body);
    // In a DM with the bot, every message is a question.
    const dmWithBot = c.kind === 'dm' && (c.dm_key ?? '').split(',').map(Number).includes(bot);
    if (!mentioned && !slash && !dmWithBot) return;
    const text = m.body.replace(new RegExp(`<@${bot}>`, 'g'), '').replace(/^\s*[/!]gh\b/i, '').replace(/<@\d+>/g, '').trim();
    const reply = (body: string, card?: BotCard) => {
      try { postMessage({ channel: getChannelRow(c.id), userId: bot, body, card, parentId: m.parentId ?? (c.kind === 'channel' ? m.id : null), skipUnfurl: true }); }
      catch (e) { console.error('bot reply failed', e); }
    };
    const gh = githubFor(c.org_id);
    if (!gh) return reply('GitHub isn’t connected for this organization yet. An admin can connect it in **Organization settings → GitHub**.');
    try {
      const a = await answer({ gh, channel: c, repos: [], text });
      reply(a.body, a.card);
    } catch (e: any) {
      reply(`I couldn’t get that from GitHub: ${e.message?.replace(/^GitHub: /, '') ?? 'unknown error'}. Check that the token can see this repository.`);
    }
  });
}
