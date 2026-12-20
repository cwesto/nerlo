# Hosting Nerlo with Docker

> Start with **[docs/hosting-your-own-server.md](../../docs/hosting-your-own-server.md)**. It explains why every
> organization runs its own Nerlo server, how to pick and secure a machine, and what to do once it's running.
> This page is the Docker variant of its install step: use it if your server already runs other services in Docker,
> or you'd rather not install Node on the host. Use this **or** `deploy/install.sh`, not both.

Nerlo runs as one container on a Docker network called `web`. A Cloudflare Tunnel container on the same network
reaches it, so no ports are opened on your router or firewall. A systemd timer can redeploy whenever your `main`
branch moves.

```
app ──https──▶ Cloudflare ◀──tunnel── cloudflared ──▶ nerlo:4000   (docker network "web")
```

| What | Where |
|---|---|
| Code | `/srv/nerlo` (a clone of your fork or copy of this repository) |
| Settings | `/srv/nerlo/deploy/docker/nerlo.env` (not in git) |
| Data: database, uploads, secret key, desktop downloads, backups | Docker volume `nerlo_data` (mounted at `/data`) |
| Admin command | `nerlo-admin` → `/srv/nerlo/deploy/docker/nerlo-admin` |

The examples use a Linux account called `nerlo-deploy` that owns `/srv/nerlo` and is in the `docker` group.
Use whatever account you like and substitute its name.

## 1. Get the code

If the repository is public, clone it directly:

```sh
sudo mkdir -p /srv/nerlo && sudo chown "$USER" /srv/nerlo
git clone https://github.com/<owner>/<repo>.git /srv/nerlo
```

If it's private, give the server a read-only deploy key. GitHub won't reuse one key across repositories, so if the
server already has a deploy key for something else, make a separate one with an SSH host alias:

```sh
ssh-keygen -t ed25519 -f ~/.ssh/nerlo_deploy -N "" -C "nerlo-server"
cat >> ~/.ssh/config <<'CFG'
Host github-nerlo
  HostName github.com
  User git
  IdentityFile ~/.ssh/nerlo_deploy
  IdentitiesOnly yes
CFG
cat ~/.ssh/nerlo_deploy.pub
```

On GitHub, open **your repository → Settings → Deploy keys → Add deploy key**, paste the key and leave write access **off**. Then:

```sh
git clone github-nerlo:<owner>/<repo>.git /srv/nerlo
```

## 2. Settings

```sh
cd /srv/nerlo/deploy/docker
cp ../../.env.example nerlo.env && chmod 600 nerlo.env
nano nerlo.env
```

Set at least these:

```sh
NERLO_PUBLIC_URL=https://chat.yourcompany.com
NERLO_CLIENT_IP_HEADER=cf-connecting-ip   # real visitor IPs for sign-in rate limits
NERLO_MAX_UPLOAD_MB=100                   # Cloudflare rejects bodies over 100 MB
```

The access settings are closed by default: sign-up needs an invite (`NERLO_SIGNUP=invite`), only the server admin
creates organizations (`NERLO_ORG_CREATION=admins`), and new organizations approve each person who uses an invite link
(`NERLO_JOIN_APPROVAL=on`). Leave them that way unless you have a reason not to.

Leave out `NERLO_DATA_DIR`, `NERLO_PORT` and `NERLO_HOST`, because `compose.yml` fixes them. After editing, apply the
changes with `docker compose -f /srv/nerlo/deploy/docker/compose.yml up -d`.

## 3. Start it

```sh
docker network create web 2>/dev/null || true   # skip if your tunnel container already made it
cd /srv/nerlo
docker compose -f deploy/docker/compose.yml up -d --build
docker compose -f deploy/docker/compose.yml ps        # wait for "healthy"
sudo ln -sf /srv/nerlo/deploy/docker/nerlo-admin /usr/local/bin/nerlo-admin
```

## 4. Connect a Cloudflare Tunnel

If you don't run a tunnel yet, create one in Cloudflare **Zero Trust → Networks → Tunnels → Create a tunnel →
Cloudflared**, then run its connector as a container on the same network:

```sh
docker run -d --name cloudflared --restart unless-stopped --network web \
  cloudflare/cloudflared:latest tunnel --no-autoupdate run --token <TOKEN>
```

In the tunnel's **Public Hostname** tab, add: subdomain `chat`, your domain, type **HTTP**, URL **`nerlo:4000`**.

Then, for that hostname in the Cloudflare dashboard:
- Leave **WebSockets** on. It's the default, and live updates and huddles need it.
- Turn **Rocket Loader** off, because it rewrites the app's scripts. Don't add "Cache Everything" rules.
- Don't put **Cloudflare Access** in front of it, because the desktop and iOS apps can't get through its sign-in page.
- If the apps can't connect but a browser can, **Bot Fight Mode** is challenging them. Add a skip rule for this hostname.

Open `https://chat.yourcompany.com`. It shows the download page.

## 5. Claim the server right away

The first account created becomes the **server admin**. Do this immediately, before you share the address:
check that `curl -s https://chat.yourcompany.com/api/config` shows `"needsSetup":true`, then install the desktop app,
connect it to your address and create your account. Continue with
[Claim your server](../../docs/hosting-your-own-server.md#step-7-claim-your-server-and-create-your-organization) in the main guide.

To publish the desktop installers from the machine where you built them (see [docs/desktop.md](../../docs/desktop.md)):

```sh
rsync -av --delete apps/desktop/release/ <you>@<your-server>:/tmp/nerlo-release/
ssh <you>@<your-server> nerlo-admin publish-downloads /tmp/nerlo-release
```

## 6. Auto-update from `main` (optional)

Edit `User=` in both unit files to the account that owns `/srv/nerlo`, then:

```sh
sudo cp /srv/nerlo/deploy/docker/nerlo-update.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now nerlo-update.timer
journalctl -u nerlo-update -f
```

- If a build fails, the old version keeps running.
- An update restarts the server. The apps reconnect on their own, and nothing is lost.
- To redeploy without a new commit, run `/srv/nerlo/deploy/docker/update.sh --force`.

## 7. Backups

```sh
sudo cp /srv/nerlo/deploy/docker/nerlo-backup.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now nerlo-backup.timer
nerlo-admin show-secret          # save this in your password manager now
```

Every night at about 03:30, this writes a snapshot (database, uploads, secret key) to `/data/backups` in the volume and keeps
14 of them. These copies are on the same disk, so copy them off the machine regularly:

```sh
nerlo-admin backup --no-key                 # fresh snapshot without the key, safe to store elsewhere
nerlo-admin export-backups ~/backups/nerlo # copy all snapshots out of the volume
```

Restoring a snapshot from `~/backups/nerlo/nerlo-<date>`:

```sh
cd /srv/nerlo && docker compose -f deploy/docker/compose.yml stop
docker run --rm -v nerlo_data:/data -v ~/backups/nerlo/nerlo-<date>:/b alpine sh -c '
  cp /b/nerlo.db /data/nerlo.db && rm -f /data/nerlo.db-wal /data/nerlo.db-shm &&
  rm -rf /data/uploads && cp -r /b/uploads /data/uploads &&
  { [ -f /b/secret.key ] && cp /b/secret.key /data/secret.key || true; } && chown -R 1000:1000 /data'
docker compose -f deploy/docker/compose.yml start
```

For a `--no-key` snapshot, write your saved key to `/data/secret.key` the same way.

## Upgrading a server from before the rename (Hearth)

Nerlo used to be called Hearth. A server set up then runs a `hearth` container with its data in the `hearth_data`
volume, settings in `hearth.env` and `hearth-update` / `hearth-backup` timers. Until it's migrated, `update.sh` refuses
to deploy, so it can't start a second, empty server beside the old one. Migrate once, on the server:

```sh
git -C /srv/hearth pull                                  # as the account that owns the repo (skip if the timer already pulled)
sudo /srv/hearth/deploy/docker/migrate-from-hearth.sh
```

The script copies `hearth.env` to `nerlo.env`, builds the new image while the old server keeps running, then copies
the volume into `nerlo_data` and starts Nerlo. The server is down only for that copy. If Nerlo doesn't come up with
your existing accounts, it restarts the old server and changes nothing else. On success it swaps the timers and
`hearth-admin` for their Nerlo versions. Accounts, passwords, sign-ins, messages and encryption keys all carry over,
and the old `hearth:4000` tunnel target keeps working.

It keeps `hearth_data` and `hearth.env` as a fallback. Once you're happy, delete them:
`docker volume rm hearth_data` and `rm /srv/hearth/deploy/docker/hearth.env`.

Browsers and apps that loaded the site in the hour before the upgrade may keep the old page until that hour is up.
A hard reload (⌘⇧R or Ctrl+Shift+R, or **View → Force Reload** in the desktop app) shows the new one straight away.

## Everyday admin

```sh
nerlo-admin users | orgs | reset-password alice | disable-2fa alice | make-admin alice
nerlo-admin create-invite <org-slug>        # a single-use invite link, if nobody can sign in to make one
docker compose -f /srv/nerlo/deploy/docker/compose.yml logs -f
docker compose -f /srv/nerlo/deploy/docker/compose.yml restart
```
