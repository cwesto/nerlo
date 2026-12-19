# GitHub integration

Each organization can connect a GitHub account. The **github** bot then posts activity from the repos you choose
into channels, and answers questions about them. It uses only the GitHub API, with no AI service involved.

## Connect

1. Create a **fine-grained personal access token** at github.com → Settings → Developer settings → Personal access tokens →
   Fine-grained tokens.
   - **Repository access:** the repos you want, or all of them.
   - **Permissions (read-only):** Contents, Metadata, Pull requests, Issues, Actions, Commit statuses.
   - Add **Webhooks: read and write** if you want instant updates (see below).
2. In Hearth, open **Organization settings → GitHub**, paste the token and click **Connect**. The token is stored encrypted.
3. Under **Channel subscriptions**, choose a repo, a channel and which events to post: pull requests, issues, pushes, releases,
   CI runs, reviews and comments.

## How updates arrive

- **Webhooks (instant).** When the server has a public `HEARTH_PUBLIC_URL` and the token can manage webhooks, Hearth
  registers a webhook on each subscribed repo automatically and verifies every delivery with a secret.
- **Polling (works anywhere).** Otherwise, Hearth checks each subscribed repo every 90 seconds (`HEARTH_GITHUB_POLL_SECONDS`).
  This works on a LAN or Tailscale setup where GitHub can't reach your server.

Noise is filtered out: label changes, tag pushes and CI runs still in progress aren't posted. CI posts appear when a run finishes.

## Asking questions

Mention **@github** in a channel (it replies in a thread), start a message with **/gh**, or DM the bot directly.

| Ask | Gets you |
|---|---|
| `open PRs` · `PRs in api` · `PRs by octocat` · `merged PRs` · `draft PRs` | Pull requests |
| `issues` · `bugs in web` · `issues labeled design` · `issues assigned to sam` · `closed issues` | Issues |
| `#42` · `status of PR 42` · `owner/repo#42` | One PR or issue, with checks and reviews |
| `what changed this week` · `commits today in api` · `what changed since monday` | Recent commits |
| `CI status` · `failing builds` · `last deploy` | GitHub Actions runs |
| `latest release` · `releases` | Releases |
| `needs review` · `stale PRs` | The review queue |
| `search login timeout` | Search issues and PRs |
| `repos` | Repos the bot watches in this channel |
| `help` | This list |

When a channel follows several repos, name one ("PRs in api"). Otherwise the bot uses the repos that channel is subscribed to.
