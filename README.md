# Hearth

> **There is no shared Hearth server.** Each organization runs Hearth on its own server and its members connect their
> apps to that server's address. To set one up, follow **[docs/hosting-your-own-server.md](docs/hosting-your-own-server.md)**.

Team chat you host yourself: organizations, channels, direct messages, threads, interest groups,
custom emoji, voice huddles and a GitHub bot. It runs as one small Node server with a SQLite database,
and comes as desktop apps for macOS, Linux and Windows and an iOS app. In a browser, your server shows a download page
(set `HEARTH_BROWSER_ACCESS=open` to allow the full app in browsers too).

> “Hearth” is a placeholder name. To rename the app, see [Renaming](#renaming).

## What's in it

- **End-to-end encrypted DMs.** Direct and group messages are encrypted on your devices, with keys unlocked by signing in (your password never leaves the device). There are safety numbers for verifying people, and warnings when someone's key changes. Channels, files and tokens are encrypted on the server's disk. See [docs/security.md](docs/security.md).
- **Two-factor sign-in** with any authenticator app, plus one-time recovery codes.
- **Organizations you control.** Your server is closed by default: sign-up needs an invite, only the server admin creates organizations, and admins approve each person who joins with an invite link. Roles are owner, admin and member, and each admin gets only the permissions an owner chooses (members, admins, channels, moderation, settings, integrations).
- **Channels:** public and private, with topics, pins, archiving, unread and mention counts. **Direct messages** work one-on-one and in groups of up to 9 people.
- **Threads, @mentions, @here/@channel**, markdown (bold, italics, code blocks, quotes, lists), edits, deletes, link previews, file and image uploads with drag and drop and paste.
- **Voice messages, polls, forwarding**, **saved messages with reminders**, **scheduled messages**, **disappearing messages** in DMs, and **read receipts** in DMs (mutual: turn yours off and you don't see others').
- **Do Not Disturb** (pause for a while, or quiet hours on a weekly schedule), statuses that clear themselves, an offline banner, and retry for messages that failed to send.
- **Interest groups.** Anyone in the org can browse and join. Each group has its own channels, which joining adds you to.
- **Reactions** with the full emoji set (with your skin tone) plus each org's **custom emoji**.
- **Voice huddles** in any channel or DM: peer-to-peer audio for up to 12 people, with mute and speaking indicators. Video can be added later.
- **GitHub bot.** It posts PRs, issues, pushes, releases and CI results from the repos you connect, and answers questions such as “open PRs”, “#42”, “what changed this week” or “failing builds”. It works from GitHub data only, with no outside AI service.
- **Search** across messages (full-text, with `in:` and `from:` filters). Encrypted DMs are searched on your device. There's also an activity feed of mentions and replies.
- **Appearance:** 7 themes (light, dark, dim, paper, midnight, high contrast, system), 9 accent colors, 4 fonts, text size, compact or comfortable density, corner style, sidebar style, 12- or 24-hour clock and reduced motion. Settings are saved per person.
- **Presence, typing indicators**, notifications (desktop, in-app and iOS push), drafts, a quick switcher (⌘K / Ctrl+K) and keyboard shortcuts.
- **Server admin:** user list, disable or enable accounts, reset passwords and view stats, either in the app or with `hearth-admin` on the server.

## Quick start (development)

You need Node.js 24 or newer.

```sh
npm install
npm run dev
```

Run `npm run desktop` and connect the app to http://localhost:5173. The first account you create becomes the server admin. Sign-up is invite-only by default; put `HEARTH_SIGNUP=open` in `.env` to sign up test accounts freely. The API runs on port 4000 and Vite proxies to it. Data goes to `./data`.
In a browser, http://localhost:5173 shows the download page. To develop in the browser instead, put `HEARTH_BROWSER_ACCESS=open` in `.env`.

```sh
npm test          # server tests
npm run build && npm run e2e   # browser end-to-end test (Playwright, two people chatting)
npm run typecheck
npm run build     # production web build → apps/web/dist (the server serves it)
npm start         # production server on :4000
```

## Hosting your organization's server

Every organization hosts its own Hearth. **[docs/hosting-your-own-server.md](docs/hosting-your-own-server.md)** walks
through it end to end: choosing a VPS or your own hardware, securing it, DNS, installing, HTTPS, claiming the server,
inviting and approving people, and choosing admins and their permissions.

The short version, on Ubuntu Server:

```sh
git clone <this repo> hearth && cd hearth
sudo ./deploy/install.sh
```

This installs Node if needed, sets up a `hearth` system user, builds the app, and starts it as a systemd service on port 4000. It also schedules a nightly backup. Run the script again after `git pull` to update. See [docs/self-hosting.md](docs/self-hosting.md) for more on HTTPS options, backups and restoring, and [deploy/docker/README.md](deploy/docker/README.md) to run it in Docker.

## Apps

| Platform | Where | Guide |
|---|---|---|
| Download page | Any browser at your server's address: installers for every platform | [docs/desktop.md](docs/desktop.md#download-page) |
| macOS | `apps/desktop` (Electron) → `.dmg` for Apple Silicon and Intel | [docs/desktop.md](docs/desktop.md) |
| Linux | `apps/desktop` → AppImage, `.deb`, `.rpm` (x64 and arm64) | [docs/desktop.md](docs/desktop.md) |
| Windows | `apps/desktop` → NSIS installer (x64 and arm64) | [docs/desktop.md](docs/desktop.md) |
| iOS | `apps/mobile` (Capacitor) → Xcode project | [docs/ios.md](docs/ios.md) |

The apps don't come tied to any server. On first launch, each one asks for a server address, and everyone in your organization enters yours. Every app offers the same features, so your team can message each other from any device.

## GitHub

An owner, or an admin with the **Integrations** permission, opens **Organization settings → GitHub** and pastes a fine-grained personal access token. They then choose which repos post to which channels. See [docs/github.md](docs/github.md).

## Project layout

```
apps/server     Fastify + Socket.IO API, SQLite (node:sqlite), GitHub bot, push
apps/web        React client (Vite): the whole UI, used by every platform
apps/desktop    Electron shell for macOS, Linux, Windows
apps/mobile     Capacitor shell for iOS
packages/shared Types and text helpers used by server and client
deploy/         Ubuntu installer, systemd units, Caddyfile
docs/           Guides
```

## Renaming

The name appears in a few places:

- `packages/shared/src/brand.ts` holds the name the web app and server show.
- `apps/web/index.html` (`<title>`) and `apps/web/public/manifest.webmanifest`.
- `apps/desktop/package.json` (`productName`, `build.appId`, `build.productName`), `BRAND` in `apps/desktop/src/main.cjs`, and the connect page title.
- `apps/mobile/capacitor.config.json` (`appName`, `appId`); in Xcode, also the display name and bundle identifier.
- The `hearth://` deep-link scheme, in `apps/desktop/package.json` and `main.cjs`.

To change the icon, edit the SVGs in `apps/desktop/scripts/icons.mjs` and run `npm run icons -w @hearth/desktop`. That command regenerates the desktop and iOS icons.
