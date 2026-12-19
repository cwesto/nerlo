// Turns GitHub webhook payloads (and Events API payloads, which share most fields) into chat cards.
import type { BotCard, GithubEvent } from '@hearth/shared';

export interface Notice { key: string; event: GithubEvent; body: string; card: BotCard }

const C = { open: '#1f883d', merged: '#8250df', closed: '#cf222e', draft: '#6e7781', neutral: '#57606a', release: '#0969da', fail: '#cf222e', ok: '#1f883d' };
const trim = (s: string | null | undefined, n = 280) => { const t = (s ?? '').replace(/\r/g, '').replace(/<!--[\s\S]*?-->/g, '').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const firstLine = (s: string) => s.split('\n')[0];

export function formatEvent(type: string, p: any, repo: string): Notice | null {
  switch (type) {
    case 'pull_request': case 'PullRequestEvent': {
      const pr = p.pull_request; if (!pr) return null;
      const action = p.action === 'closed' && pr.merged ? 'merged' : p.action;
      if (!['opened', 'closed', 'merged', 'reopened', 'ready_for_review'].includes(action)) return null;
      const color = action === 'merged' ? C.merged : action === 'closed' ? C.closed : pr.draft ? C.draft : C.open;
      const verb = { opened: pr.draft ? 'opened a draft PR' : 'opened a pull request', closed: 'closed a pull request', merged: 'merged a pull request', reopened: 'reopened a pull request', ready_for_review: 'marked a pull request ready for review' }[action as string];
      const who = (action === 'merged' ? pr.merged_by?.login : null) ?? p.sender?.login ?? pr.user?.login;
      return {
        key: `pr:${repo}:${pr.number}:${action}`, event: 'pull_request',
        body: `${who} ${verb}: #${pr.number} ${pr.title}`,
        card: {
          kind: 'github', color, repo, url: pr.html_url, title: `#${pr.number} ${pr.title}`,
          fields: [
            { label: 'Author', value: pr.user?.login ?? '' },
            ...(pr.head?.ref ? [{ label: 'Branch', value: `${pr.head.ref} → ${pr.base?.ref}` }] : []),
            ...(pr.additions !== undefined ? [{ label: 'Changes', value: `+${pr.additions} −${pr.deletions} in ${pr.changed_files} files` }] : []),
          ],
          footer: `${who} ${verb}${action === 'opened' && pr.body ? '\n\n' + trim(pr.body) : ''}`,
        },
      };
    }
    case 'issues': case 'IssuesEvent': {
      const is = p.issue; if (!is || !['opened', 'closed', 'reopened'].includes(p.action)) return null;
      const color = p.action === 'closed' ? (is.state_reason === 'not_planned' ? C.neutral : C.merged) : C.open;
      return {
        key: `issue:${repo}:${is.number}:${p.action}`, event: 'issues',
        body: `${p.sender?.login ?? is.user?.login} ${p.action} issue #${is.number}: ${is.title}`,
        card: {
          kind: 'github', color, repo, url: is.html_url, title: `#${is.number} ${is.title}`,
          fields: [{ label: 'Opened by', value: is.user?.login ?? '' }, ...(is.labels?.length ? [{ label: 'Labels', value: is.labels.map((l: any) => l.name).join(', ') }] : [])],
          footer: `${p.sender?.login ?? ''} ${p.action} this issue${p.action === 'opened' && is.body ? '\n\n' + trim(is.body) : ''}`,
        },
      };
    }
    case 'issue_comment': case 'IssueCommentEvent': {
      if (p.action && p.action !== 'created') return null;
      const is = p.issue, cm = p.comment; if (!is || !cm) return null;
      if (cm.user?.type === 'Bot') return null;
      const kind = is.pull_request ? 'PR' : 'issue';
      return {
        key: `comment:${repo}:${cm.id}`, event: 'issue_comment',
        body: `${cm.user?.login} commented on ${kind} #${is.number}: ${is.title}`,
        card: { kind: 'github', color: C.neutral, repo, url: cm.html_url, title: `Comment on #${is.number} ${is.title}`, footer: `${cm.user?.login}: ${trim(cm.body, 400)}` },
      };
    }
    case 'pull_request_review': case 'PullRequestReviewEvent': {
      const rv = p.review, pr = p.pull_request; if (!rv || !pr) return null;
      const state = (rv.state ?? '').toLowerCase();
      if (!['approved', 'changes_requested', 'commented'].includes(state) || (state === 'commented' && !rv.body)) return null;
      const verb = { approved: 'approved', changes_requested: 'requested changes on', commented: 'reviewed' }[state as 'approved'];
      return {
        key: `review:${repo}:${rv.id}`, event: 'review',
        body: `${rv.user?.login} ${verb} #${pr.number}: ${pr.title}`,
        card: { kind: 'github', color: state === 'approved' ? C.ok : state === 'changes_requested' ? C.fail : C.neutral, repo, url: rv.html_url ?? pr.html_url, title: `#${pr.number} ${pr.title}`, footer: `${rv.user?.login} ${verb} this pull request${rv.body ? '\n\n' + trim(rv.body) : ''}` },
      };
    }
    case 'push': case 'PushEvent': {
      const ref: string = p.ref ?? '';
      if (!ref.startsWith('refs/heads/')) return null;
      const branch = ref.slice(11);
      const commits: any[] = p.commits ?? [];
      if (!commits.length || p.deleted) return null;
      const who = p.pusher?.name ?? p.sender?.login ?? p.actor ?? 'Someone';
      const head = p.after ?? p.head;
      const n = p.size ?? commits.length;
      return {
        key: `push:${repo}:${head}`, event: 'push',
        body: `${who} pushed ${n} commit${n === 1 ? '' : 's'} to ${branch}`,
        card: {
          kind: 'github', color: C.neutral, repo, url: p.compare ?? `https://github.com/${repo}/commits/${branch}`,
          title: `${n} new commit${n === 1 ? '' : 's'} on ${branch}`,
          items: commits.slice(-6).reverse().map((c) => ({ title: firstLine(c.message), url: c.url?.replace('api.github.com/repos', 'github.com').replace('/commits/', '/commit/'), meta: `${(c.id ?? c.sha).slice(0, 7)} · ${c.author?.name ?? c.author?.username ?? ''}` })),
          footer: `Pushed by ${who}`,
        },
      };
    }
    case 'release': case 'ReleaseEvent': {
      const r = p.release; if (!r || (p.action && p.action !== 'published')) return null;
      return {
        key: `release:${repo}:${r.id}`, event: 'release',
        body: `New release in ${repo}: ${r.name || r.tag_name}`,
        card: { kind: 'github', color: C.release, repo, url: r.html_url, title: `Released ${r.name || r.tag_name}`, fields: [{ label: 'Tag', value: r.tag_name }], footer: trim(r.body, 500) || `Published by ${r.author?.login ?? ''}` },
      };
    }
    case 'workflow_run': {
      const w = p.workflow_run ?? p; if (!w || w.status !== 'completed') return null;
      if (!['failure', 'success', 'timed_out', 'cancelled'].includes(w.conclusion)) return null;
      const ok = w.conclusion === 'success';
      return {
        key: `run:${repo}:${w.id}:${w.run_attempt ?? 1}`, event: 'workflow_run',
        body: `${w.name} ${ok ? 'passed' : w.conclusion.replace('_', ' ')} on ${w.head_branch}`,
        card: {
          kind: 'github', color: ok ? C.ok : C.fail, repo, url: w.html_url, title: `${ok ? '✓' : '✕'} ${w.name} ${ok ? 'passed' : w.conclusion.replace('_', ' ')}`,
          fields: [{ label: 'Branch', value: w.head_branch ?? '' }, { label: 'Commit', value: `${(w.head_sha ?? '').slice(0, 7)} ${firstLine(w.head_commit?.message ?? w.display_title ?? '')}` }, { label: 'Triggered by', value: w.triggering_actor?.login ?? w.actor?.login ?? '' }],
        },
      };
    }
  }
  return null;
}
