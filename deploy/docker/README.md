# Hosting Hearth on the home server (Docker)

This runs Hearth the same way as InterOrbital on `snowbunniesserver`. It's one container on the shared `web` Docker
network, the existing Cloudflare Tunnel reaches it, and a systemd timer redeploys whenever `main` moves. No ports open on
the router, and Hearth never touches the host's Node, users or `/opt`.

```
app ──https──▶ Cloudflare ◀──tunnel── cloudflared ──▶ interorbital:8787
                                                  └──▶ hearth:4000        (docker network "web")
```

| What | Where |
|---|---|
| Code | `/srv/hearth` (git clone of `cwesto/hearth-DMs`) |
| Settings | `/srv/hearth/deploy/docker/hearth.env` (not in git) |
| Data: database, uploads, secret key, desktop downloads, backups | Docker volume `hearth_data` (mounted at `/data`) |
| Admin command | `hearth-admin` → `/srv/hearth/deploy/docker/hearth-admin` |

This replaces `deploy/install.sh` on this server. Use one or the other, not both.

## 1. Get the code (second deploy key)

GitHub won't reuse a deploy key across repos, and `~/.ssh/id_ed25519` is already InterOrbital's, so Hearth gets its own key and
an SSH host alias:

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
On GitHub, go to **cwesto/hearth-DMs → Settings → Deploy keys → Add deploy key**, paste the key and leave write access **off**.
```sh
git clone github-hearth:cwesto/hearth-DMs.git /srv/hearth
```

## 2. Settings

```sh
cd /srv/hearth/deploy/docker
cp ../../.env.example hearth.env && chmod 600 hearth.env
nano hearth.env
```
Set at least these:
```sh
HEARTH_PUBLIC_URL=https://chat.yourdomain.com
HEARTH_CLIENT_IP_HEADER=cf-connecting-ip   # real visitor IPs for sign-in rate limits
HEARTH_MAX_UPLOAD_MB=100                   # Cloudflare rejects bodies over 100 MB
```
Leave out `HEARTH_DATA_DIR`, `HEARTH_PORT` and `HEARTH_HOST`, because `compose.yml` fixes them. After editing, apply the
changes with `docker compose -f /srv/hearth/deploy/docker/compose.yml up -d`.

## 3. Start it

The tunnel container (`/srv/cloudflared`) must already be running, because it creates the `web` network.

```sh
cd /srv/hearth
docker compose -f deploy/docker/compose.yml up -d --build
docker compose -f deploy/docker/compose.yml ps        # wait for "healthy"
sudo ln -sf /srv/hearth/deploy/docker/hearth-admin /usr/local/bin/hearth-admin
```

## 4. Add the hostname to the tunnel

Go to Cloudflare **Zero Trust → Networks → Tunnels → `home` → Public Hostname → Add**: subdomain `chat`, your domain, type **HTTP**,
URL **`hearth:4000`**.

Then, for that hostname in the Cloudflare dashboard:
- Leave **WebSockets** on. It's the default, and live updates and huddles need it.
- Turn **Rocket Loader** off, because it rewrites the app's scripts. Don't add "Cache Everything" rules.
- Don't put **Cloudflare Access** in front of it, because the desktop and iOS apps can't get through its sign-in page.
- If the apps can't connect but a browser can, **Bot Fight Mode** is challenging them. Add a skip rule for this hostname.

Open `https://chat.yourdomain.com`. It shows the download page.

## 5. Publish the desktop apps and create your account

From the Mac, after `npm run dist:mac` (and `dist:win`/`dist:linux`) in `apps/desktop`:
```sh
rsync -av --delete apps/desktop/release/ cwesto@snowbunniesserver:/tmp/hearth-release/
ssh cwesto@snowbunniesserver hearth-admin publish-downloads /tmp/hearth-release
```
Install the app, connect it to `https://chat.yourdomain.com` and sign up. The first account becomes the server admin.
When everyone has joined, set `HEARTH_SIGNUP=invite` in `hearth.env` and run `up -d` again.

## 6. Auto-update from `main`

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
14 of them. These copies are on the same disk, so copy them off the machine now and then:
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
hearth-admin users | reset-password alice | disable-2fa alice | make-admin alice
docker compose -f /srv/hearth/deploy/docker/compose.yml logs -f
docker compose -f /srv/hearth/deploy/docker/compose.yml restart
```
