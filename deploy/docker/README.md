# Hosting Hearth with Docker

> Start with **[docs/hosting-your-own-server.md](../../docs/hosting-your-own-server.md)**. It explains why every
> organization runs its own Hearth server, how to pick and secure a machine, and what to do once it's running.
> This page is the Docker variant of its install step: use it if your server already runs other services in Docker,
> or you'd rather not install Node on the host. Use this **or** `deploy/install.sh`, not both.

Hearth runs as one container on a Docker network called `web`. A Cloudflare Tunnel container on the same network
reaches it, so no ports are opened on your router or firewall. A systemd timer can redeploy whenever your `main`
branch moves.

```
app ──https──▶ Cloudflare ◀──tunnel── cloudflared ──▶ hearth:4000   (docker network "web")
```

| What | Where |
|---|---|
| Code | `/srv/hearth` (a clone of your fork or copy of this repository) |
| Settings | `/srv/hearth/deploy/docker/hearth.env` (not in git) |
| Data: database, uploads, secret key, desktop downloads, backups | Docker volume `hearth_data` (mounted at `/data`) |
| Admin command | `hearth-admin` → `/srv/hearth/deploy/docker/hearth-admin` |

The examples use a Linux account called `hearth-deploy` that owns `/srv/hearth` and is in the `docker` group.
Use whatever account you like and substitute its name.

## 1. Get the code

If the repository is public, clone it directly:

```sh
sudo mkdir -p /srv/hearth && sudo chown "$USER" /srv/hearth
git clone https://github.com/<owner>/<repo>.git /srv/hearth
```

If it's private, give the server a read-only deploy key. GitHub won't reuse one key across repositories, so if the
server already has a deploy key for something else, make a separate one with an SSH host alias:

```sh
ssh-keygen -t ed25519 -f ~/.ssh/hearth_deploy -N "" -C "hearth-server"
cat >> ~/.ssh/config <<'CFG'
Host github-hearth
  HostName github.com
  User git
  IdentityFile ~/.ssh/hearth_deploy
  IdentitiesOnly yes
CFG
cat ~/.ssh/hearth_deploy.pub
```

On GitHub, open **your repository → Settings → Deploy keys → Add deploy key**, paste the key and leave write access **off**. Then:

```sh
git clone github-hearth:<owner>/<repo>.git /srv/hearth
```

## 2. Settings

```sh
cd /srv/hearth/deploy/docker
cp ../../.env.example hearth.env && chmod 600 hearth.env
nano hearth.env
```

Set at least these:

```sh
HEARTH_PUBLIC_URL=https://chat.yourcompany.com
HEARTH_CLIENT_IP_HEADER=cf-connecting-ip   # real visitor IPs for sign-in rate limits
HEARTH_MAX_UPLOAD_MB=100                   # Cloudflare rejects bodies over 100 MB
```

The access settings are closed by default: sign-up needs an invite (`HEARTH_SIGNUP=invite`), only the server admin
creates organizations (`HEARTH_ORG_CREATION=admins`), and new organizations approve each person who uses an invite link
(`HEARTH_JOIN_APPROVAL=on`). Leave them that way unless you have a reason not to.

Leave out `HEARTH_DATA_DIR`, `HEARTH_PORT` and `HEARTH_HOST`, because `compose.yml` fixes them. After editing, apply the
changes with `docker compose -f /srv/hearth/deploy/docker/compose.yml up -d`.

## 3. Start it

```sh
docker network create web 2>/dev/null || true   # skip if your tunnel container already made it
cd /srv/hearth
docker compose -f deploy/docker/compose.yml up -d --build
docker compose -f deploy/docker/compose.yml ps        # wait for "healthy"
sudo ln -sf /srv/hearth/deploy/docker/hearth-admin /usr/local/bin/hearth-admin
```

## 4. Connect a Cloudflare Tunnel

If you don't run a tunnel yet, create one in Cloudflare **Zero Trust → Networks → Tunnels → Create a tunnel →
Cloudflared**, then run its connector as a container on the same network:

```sh
docker run -d --name cloudflared --restart unless-stopped --network web \
  cloudflare/cloudflared:latest tunnel --no-autoupdate run --token <TOKEN>
```

In the tunnel's **Public Hostname** tab, add: subdomain `chat`, your domain, type **HTTP**, URL **`hearth:4000`**.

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
rsync -av --delete apps/desktop/release/ <you>@<your-server>:/tmp/hearth-release/
ssh <you>@<your-server> hearth-admin publish-downloads /tmp/hearth-release
```

## 6. Auto-update from `main` (optional)

Edit `User=` in both unit files to the account that owns `/srv/hearth`, then:

```sh
sudo cp /srv/hearth/deploy/docker/hearth-update.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now hearth-update.timer
journalctl -u hearth-update -f
```

- If a build fails, the old version keeps running.
- An update restarts the server. The apps reconnect on their own, and nothing is lost.
- To redeploy without a new commit, run `/srv/hearth/deploy/docker/update.sh --force`.

## 7. Backups

```sh
sudo cp /srv/hearth/deploy/docker/hearth-backup.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now hearth-backup.timer
hearth-admin show-secret          # save this in your password manager now
```

Every night at about 03:30, this writes a snapshot (database, uploads, secret key) to `/data/backups` in the volume and keeps
14 of them. These copies are on the same disk, so copy them off the machine regularly:

```sh
hearth-admin backup --no-key                 # fresh snapshot without the key, safe to store elsewhere
hearth-admin export-backups ~/backups/hearth # copy all snapshots out of the volume
```

Restoring a snapshot from `~/backups/hearth/hearth-<date>`:

```sh
cd /srv/hearth && docker compose -f deploy/docker/compose.yml stop
docker run --rm -v hearth_data:/data -v ~/backups/hearth/hearth-<date>:/b alpine sh -c '
  cp /b/hearth.db /data/hearth.db && rm -f /data/hearth.db-wal /data/hearth.db-shm &&
  rm -rf /data/uploads && cp -r /b/uploads /data/uploads &&
  { [ -f /b/secret.key ] && cp /b/secret.key /data/secret.key || true; } && chown -R 1000:1000 /data'
docker compose -f deploy/docker/compose.yml start
```

For a `--no-key` snapshot, write your saved key to `/data/secret.key` the same way.

## Everyday admin

```sh
hearth-admin users | orgs | reset-password alice | disable-2fa alice | make-admin alice
hearth-admin create-invite <org-slug>        # a single-use invite link, if nobody can sign in to make one
docker compose -f /srv/hearth/deploy/docker/compose.yml logs -f
docker compose -f /srv/hearth/deploy/docker/compose.yml restart
```
