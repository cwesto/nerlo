# Self-hosting on Ubuntu Server

> New to running a server? Start with **[hosting-your-own-server.md](hosting-your-own-server.md)**, the complete
> step-by-step guide. This page is the reference for the installer, HTTPS options and backups.

> Already running other sites in Docker behind a Cloudflare Tunnel? Use [deploy/docker/README.md](../deploy/docker/README.md)
> instead of the installer below.

## Install

On the server (Ubuntu 22.04 or newer, x64 or arm64):

```sh
git clone <this repo> hearth && cd hearth
sudo ./deploy/install.sh
```

The installer:

1. Installs Node.js 24 from NodeSource, if a recent enough Node isn't already present.
2. Creates a `hearth` system user and the data folder `/var/lib/hearth`.
3. Writes settings to `/etc/hearth/hearth.env`, only on the first run.
4. Copies the app to `/opt/hearth`, installs dependencies and builds the web client.
5. Installs and starts the `hearth` systemd service and the nightly backup timer, plus the `hearth-admin` command.

Then publish the desktop installers (see [desktop.md](desktop.md)) and open `http://<server-ip>:4000` in a browser.
It shows the download page: install the app, connect it to `http://<server-ip>:4000` and create your account there.
The first account becomes the server admin, so create it straight away. Create your organization and invite people from the organization menu
(top left) → **Invite people**. People who use an invite link wait for an admin to approve them under
**Organization settings → Join requests**.

Hearth is apps-only by default: browsers get the download page, not the chat. To allow the full app in a browser too,
set `HEARTH_BROWSER_ACCESS=open` in `/etc/hearth/hearth.env` and restart. This is a choice about where people use
Hearth, not a security barrier: anyone with an account could still reach the API from other software.

The server is closed by default: new accounts need an invite link (`HEARTH_SIGNUP=invite`), only server admins create
organizations (`HEARTH_ORG_CREATION=admins`), and new organizations approve each person who joins with a link
(`HEARTH_JOIN_APPROVAL=on`). See [hosting-your-own-server.md](hosting-your-own-server.md#step-9-bring-people-in).

## Updating

```sh
cd hearth && git pull && sudo ./deploy/install.sh
```

Updates replace the code in `/opt/hearth` and restart the service. Your data and settings are left as they are.
Database changes apply automatically on start.

## Reaching it from outside your home

Choose one of these.

### Option A: your own domain through Cloudflare Tunnel (recommended)

The tunnel makes an outgoing connection from your server to Cloudflare, so you don't open any ports on your router
and your home IP stays hidden. Cloudflare provides the HTTPS certificate.

1. Add your domain to Cloudflare, if it isn't there already.
2. In the Cloudflare dashboard, go to **Zero Trust → Networks → Tunnels → Create a tunnel**, choose
   **Cloudflared**, and name it `hearth`. Cloudflare shows an install command with a token. Run it on the server:

   ```sh
   # Install cloudflared from Cloudflare's apt repository (the dashboard shows the current commands), then:
   sudo cloudflared service install <TOKEN>
   ```

3. Under **Public hostnames**, add `chat.example.com` → service type **HTTP**, URL **127.0.0.1:4000**.
4. In `/etc/hearth/hearth.env`, set:

   ```sh
   HEARTH_PUBLIC_URL=https://chat.example.com
   HEARTH_HOST=127.0.0.1                    # only reachable through the tunnel
   HEARTH_CLIENT_IP_HEADER=cf-connecting-ip # real visitor IPs, for sign-in rate limits
   HEARTH_MAX_UPLOAD_MB=100                 # Cloudflare rejects request bodies over 100 MB
   ```

   Then run `sudo systemctl restart hearth`.

If you'd rather manage the tunnel from the command line, use `cloudflared tunnel create hearth`,
`cloudflared tunnel route dns hearth chat.example.com`, and the example config in `deploy/cloudflared.yml`.

**Cloudflare settings for the hostname:**

- **WebSockets** must be on (Network → WebSockets). It's on by default. Live updates and huddles need it.
- Turn **Rocket Loader** off (Speed → Optimization). It rewrites the app's scripts.
- Don't add "Cache Everything" rules for the hostname. Hearth already sends the right cache headers:
  the app's static files are cached, while API responses and uploaded files are marked private and never cached.
- **Always Use HTTPS** can be on.
- Don't put **Cloudflare Access** in front of the whole hostname. The desktop and iOS apps can't complete its sign-in
  page. Hearth has its own accounts and optional two-factor sign-in.
- If the desktop or iOS app can't connect but the browser can, check **Security → Bots**: Bot Fight Mode can
  challenge app requests. Turn it off for this hostname, or add a skip rule.

**What Cloudflare can see:** Cloudflare terminates HTTPS, so traffic passes through it unencrypted at that point.
End-to-end encrypted DMs stay unreadable to Cloudflare, because they're encrypted on your devices. Channel messages are
visible to Cloudflare in transit. They're encrypted on your server's disk, but not between Cloudflare and you. Voice
in huddles doesn't go through the tunnel: it's peer-to-peer WebRTC, encrypted with DTLS-SRTP.

With a public URL, the GitHub integration can use webhooks for instant updates instead of polling.

### Option B: Tailscale (private)

Only people on your tailnet can reach the server, and you don't need to open any ports.

```sh
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up
sudo tailscale serve --bg 4000        # HTTPS at https://<machine>.<tailnet>.ts.net
```

Set `HEARTH_PUBLIC_URL=https://<machine>.<tailnet>.ts.net` in `/etc/hearth/hearth.env` and restart.
Everyone installs Tailscale on their devices and joins your tailnet. Microphone access for huddles needs HTTPS,
which `tailscale serve` provides.

### Option C: your own domain with Caddy and port forwarding

1. Point a DNS record such as `chat.example.com` at your home IP. Use dynamic DNS if your IP changes.
2. On your router, forward ports 80 and 443 to the server.
3. Install Caddy and use the included config:

   ```sh
   sudo apt install -y caddy
   sudo cp deploy/Caddyfile /etc/caddy/Caddyfile
   sudo nano /etc/caddy/Caddyfile          # replace chat.example.com
   sudo systemctl reload caddy
   ```

4. In `/etc/hearth/hearth.env`, set `HEARTH_PUBLIC_URL=https://chat.example.com` and `HEARTH_HOST=127.0.0.1`, so that
   port 4000 is only reachable through Caddy. Then run `sudo systemctl restart hearth`.

With a public URL, the GitHub integration can use webhooks for instant updates instead of polling.

### LAN only

The default works as is at `http://<server-ip>:4000`. Browsers only allow microphone access (huddles) on
HTTPS or `localhost`, so huddles in the browser and the iOS app need option A, B or C. End-to-end encrypted DMs also need HTTPS in the browser.
The desktop apps allow both either way.

## Voice huddles and NAT

Huddles are peer-to-peer. The default public STUN servers are enough when everyone is on the same network or
on typical home connections. If some people can join but can't hear each other, which happens on strict
corporate or mobile networks, run a TURN server such as `coturn` and add it to `HEARTH_ICE_SERVERS`. See
`.env.example` for the format.

## Backups

Every night at about 03:30, the `hearth-backup.timer` writes a snapshot to `/var/lib/hearth/backups/` and keeps 14 of them. Each
snapshot contains the database, the uploads and the **secret key**.

The secret key encrypts channel messages, files and GitHub tokens on disk, so anyone with a backup *and* its key can
read them. Without the key, a backup is useless, including to you. For copies that leave the machine, leave the key
out and keep it in a password manager instead:

```sh
sudo hearth-admin show-secret                              # copy this into your password manager, once
sudo hearth-admin backup                                   # take one now (includes the key)
sudo hearth-admin backup /mnt/nas/hearth 30 --no-key       # off-site copy without the key, keep 30
systemctl list-timers hearth-backup.timer                  # next run
```

To restore a `--no-key` backup, put the saved key back in `/var/lib/hearth/secret.key` (one line, no quotes).
End-to-end encrypted DMs in a backup can only be read by the people in them, whatever you have.

### Restoring

```sh
sudo systemctl stop hearth
sudo cp /var/lib/hearth/backups/hearth-<date>/hearth.db /var/lib/hearth/hearth.db
sudo rm -f /var/lib/hearth/hearth.db-wal /var/lib/hearth/hearth.db-shm
sudo rsync -a --delete /var/lib/hearth/backups/hearth-<date>/uploads/ /var/lib/hearth/uploads/
sudo cp /var/lib/hearth/backups/hearth-<date>/secret.key /var/lib/hearth/secret.key   # or paste your saved key
sudo chown -R hearth:hearth /var/lib/hearth
sudo systemctl start hearth
```

## Security

See [security.md](security.md) for how encryption, two-factor sign-in and account recovery work.

## Everyday admin

```sh
sudo hearth-admin users                        # list accounts
sudo hearth-admin reset-password alice         # prints a new temporary password (see below)
sudo hearth-admin disable-2fa alice            # lost their phone and recovery codes
sudo hearth-admin make-admin alice             # server admin (user management, stats)
sudo hearth-admin orgs                         # organizations and pending join requests
sudo hearth-admin create-invite acme 3         # single-use invite link to the "acme" org, valid 3 days
sudo hearth-admin make-owner alice acme        # recovery: make alice an owner of acme
journalctl -u hearth -f                        # logs
sudo systemctl restart hearth
```

Server admins can also manage accounts in the app under the user menu → **Hearth server admin**.

After a password reset, the person gets new encryption keys when they next sign in. Their end-to-end encrypted DMs
from before the reset can't be opened anymore: nobody, including a server admin, can recover those without the old password.

## Settings reference

See `.env.example` in the repo. It lists every setting with an explanation. Edit
`/etc/hearth/hearth.env` and restart the service to apply changes.

## Hosting the desktop apps' downloads and updates

If you put desktop builds in `/var/lib/hearth/downloads/`, the server serves them at `/downloads/`, and the
desktop apps update themselves from there. See [desktop.md](desktop.md#automatic-updates).
