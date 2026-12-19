# Hosting Hearth for your organization

**Hearth has no central server.** Nobody, including the people who make Hearth, hosts a shared Hearth service for you
to sign up to. Every organization that uses Hearth runs **its own server**, on a machine it controls, and its members
connect their apps to that server's address. Your messages, files and accounts live only on your server.

This guide takes you from nothing to a working, secured server that your team can join. It assumes you're comfortable
typing commands into a terminal, but not that you've run a server before. Plan on about an hour.

**Contents**

1. [How it fits together](#how-it-fits-together)
2. [Step 1: Choose where to run it](#step-1-choose-where-to-run-it)
3. [Step 2: Create the server](#step-2-create-the-server)
4. [Step 3: Secure the machine](#step-3-secure-the-machine)
5. [Step 4: Point a domain at it](#step-4-point-a-domain-at-it)
6. [Step 5: Install Hearth](#step-5-install-hearth)
7. [Step 6: Turn on HTTPS](#step-6-turn-on-https)
8. [Step 7: Claim your server and create your organization](#step-7-claim-your-server-and-create-your-organization)
9. [Step 8: Give your team the apps](#step-8-give-your-team-the-apps)
10. [Step 9: Bring people in](#step-9-bring-people-in)
11. [Step 10: Choose your admins and their permissions](#step-10-choose-your-admins-and-their-permissions)
12. [Running it day to day](#running-it-day-to-day)
13. [Troubleshooting](#troubleshooting)
14. [Checklist](#checklist)

---

## How it fits together

```
 your team's devices                          your organization's server
 ┌──────────────────────┐                     ┌──────────────────────────────────────────┐
 │ desktop app (Mac,    │                     │  HTTPS (Caddy, Cloudflare Tunnel or      │
 │ Windows, Linux)      │ ── https://chat. ──▶│  Tailscale)                              │
 │ iOS app              │    yourcompany.com  │      │                                   │
 │ browser (optional)   │                     │      ▼                                   │
 └──────────────────────┘                     │  Hearth server (Node.js, port 4000)      │
                                              │      │                                   │
                                              │      ▼                                   │
                                              │  /var/lib/hearth: database, uploads,     │
                                              │  secret key, nightly backups             │
                                              └──────────────────────────────────────────┘
```

- **One server, one organization.** By default a Hearth server is closed. The first account becomes the **server admin**,
  only the server admin can create organizations, and nobody can sign up without an invite link from one of your
  admins. Usually you'll create one organization and keep it that way.
- **The apps aren't tied to any server.** On first launch, the desktop and iOS apps ask for a server address. Each person
  types in yours (for example `chat.yourcompany.com`). A different organization would type in theirs.
- **Admins control who joins.** Invite links don't let people straight in: by default each person waits until an admin
  approves them. Owners can make other people admins and choose exactly what each admin may do.

### Words used in this guide

| Term | Meaning |
|---|---|
| **Server admin** | The person who manages the Hearth installation: accounts, password resets, server stats. The first account on the server. Set with `hearth-admin make-admin`. |
| **Organization** | A workspace with its own channels, members, groups and settings. |
| **Owner** | Has every permission in an organization, including deleting it and naming other owners. Whoever creates the org is its first owner. |
| **Admin** | An organization member with some permissions that an owner (or another admin) gave them. |
| **Member** | Can chat, create channels and groups, and leave. Can't change the organization or invite people. |

---

## Step 1: Choose where to run it

Hearth is small: one Node.js process and a SQLite database file. You can run it on:

| Option | Good for | Notes |
|---|---|---|
| **A cloud VPS** (any provider that offers Ubuntu virtual machines) | Most organizations. Always on, a fixed public IP, nothing to plug in. | Roughly the cost of a lunch per month. This guide's main path. |
| **A machine in your office or home** (a mini PC, an old laptop, a Raspberry Pi 5) | Small teams that already have hardware, or want data on premises. | Use Cloudflare Tunnel or Tailscale in [Step 6](#step-6-turn-on-https) so you don't open ports on your router. |
| **An existing Docker host** | Teams that already run services in Docker. | Follow [deploy/docker/README.md](../deploy/docker/README.md) instead of Step 5. |

**Requirements**

- **Operating system:** Ubuntu Server 22.04 LTS or 24.04 LTS, 64-bit (x86-64 or ARM64). Other Linux distributions can
  work but the installer is written for Ubuntu.
- **Sizing:**

  | Team size | CPU | Memory | Disk |
  |---|---|---|---|
  | Up to ~50 people | 1 vCPU | 2 GB (1 GB works, but builds are slow) | 20 GB |
  | ~50–300 people | 2 vCPU | 4 GB | 40 GB+ |
  | Heavy file sharing | — | — | Add the space you expect uploads to use, plus room for 14 nightly backups |

- **A domain name** you control, such as `yourcompany.com`, so you can give the server an address like
  `chat.yourcompany.com`. (Optional with Tailscale, which gives you a private name.)
- **An SSH key** on your own computer. If you don't have one: `ssh-keygen -t ed25519`, then press Enter at each prompt.
  Your public key is in `~/.ssh/id_ed25519.pub`.

Voice huddles are peer-to-peer, so audio doesn't flow through the server and doesn't change the sizing.

---

## Step 2: Create the server

### A cloud VPS

The screens differ between providers, but the choices are the same:

1. Create a new virtual machine (it may be called a droplet, instance, Linode or server).
2. **Image:** Ubuntu 24.04 LTS (or 22.04 LTS).
3. **Size:** as in the table above.
4. **Region:** the one closest to most of your team.
5. **Authentication:** choose **SSH key** and paste the contents of your `~/.ssh/id_ed25519.pub`. Avoid password login.
6. **Backups/snapshots:** turning on the provider's weekly snapshots is cheap insurance on top of Hearth's own backups.
7. Create it, and note the **public IPv4 address** it shows (for example `203.0.113.10`).

Connect to it from your computer:

```sh
ssh root@203.0.113.10
```

(Some providers use `ubuntu@` instead of `root@`. Their dashboard says which.)

### Your own hardware

1. Download Ubuntu Server LTS from ubuntu.com and write it to a USB stick (for example with balenaEtcher or Raspberry Pi Imager).
2. Install it. When asked, turn on **OpenSSH server** and import your SSH key (the installer can fetch it from GitHub).
3. In your router's settings, give the machine a **fixed local IP** (a DHCP reservation), so its address doesn't change.
4. Connect from your computer: `ssh <your-user>@<its-local-ip>`.

---

## Step 3: Secure the machine

Do this before installing anything. It takes ten minutes and stops most of the internet's automated attacks.

**1. Update everything.**

```sh
sudo apt update && sudo apt full-upgrade -y
```

**2. Make your own account** (skip if you already log in as a non-root user with `sudo`):

```sh
adduser alex                     # pick your own name; set a strong password when asked
usermod -aG sudo alex
mkdir -p /home/alex/.ssh && cp ~/.ssh/authorized_keys /home/alex/.ssh/
chown -R alex:alex /home/alex/.ssh && chmod 700 /home/alex/.ssh && chmod 600 /home/alex/.ssh/authorized_keys
```

Open a **second** terminal and check that `ssh alex@203.0.113.10` works before going on. Use that account from now on.

**3. Turn off password and root logins over SSH.**

```sh
sudo tee /etc/ssh/sshd_config.d/90-hardening.conf >/dev/null <<'EOF'
PasswordAuthentication no
PermitRootLogin no
EOF
sudo systemctl restart ssh
```

**4. Turn on the firewall.** Only SSH and web traffic get in. Hearth's own port (4000) stays closed to the outside;
HTTPS reaches it locally.

```sh
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp            # only needed for Caddy (Step 6, option A)
sudo ufw allow 443/tcp           # only needed for Caddy (Step 6, option A)
sudo ufw enable
sudo ufw status
```

With Cloudflare Tunnel or Tailscale you can skip the 80 and 443 rules: they make outgoing connections only.

**5. Install security updates automatically.**

```sh
sudo apt install -y unattended-upgrades
sudo dpkg-reconfigure -plow unattended-upgrades     # answer "Yes"
```

**6. (Recommended) Slow down password guessing on SSH.**

```sh
sudo apt install -y fail2ban
```

Its defaults protect SSH as soon as it's installed.

---

## Step 4: Point a domain at it

Decide on the address your team will type into the apps, such as `chat.yourcompany.com`.

- **VPS with Caddy (option A in Step 6):** at your DNS provider, add an **A record**: name `chat`, value your server's
  public IP (`203.0.113.10`). Add an **AAAA record** too if the server has IPv6. Changes usually show up within minutes;
  check with `dig +short chat.yourcompany.com`.
- **Cloudflare Tunnel (option B):** the domain must use Cloudflare for DNS. The tunnel creates the record for you; don't add one by hand.
- **Tailscale (option C):** no domain needed.

---

## Step 5: Install Hearth

On the server:

```sh
sudo apt install -y git
git clone https://github.com/<owner>/<repo>.git hearth     # this repository, or your organization's fork of it
cd hearth
sudo ./deploy/install.sh
```

The installer:

1. Installs Node.js 24 if a recent enough version isn't already there.
2. Creates a `hearth` system user that the server runs as, and the data folder `/var/lib/hearth`.
3. Writes the settings file `/etc/hearth/hearth.env` (first run only; later runs leave your settings alone).
4. Copies the app to `/opt/hearth`, installs its dependencies and builds the web client.
5. Installs and starts the `hearth` systemd service and a nightly backup timer, plus the `hearth-admin` command.

When it finishes it prints `Hearth is running on port 4000`. Check from the server itself:

```sh
curl -s http://127.0.0.1:4000/api/config
```

You should see `"needsSetup":true`. That means **nobody has claimed the server yet**. Don't create an account yet:
the first account becomes the server admin, so do that in Step 7, once HTTPS is on.

### Settings

Open the settings file:

```sh
sudo nano /etc/hearth/hearth.env
```

Every setting is explained in the file. The ones that matter most:

| Setting | Default | What it does |
|---|---|---|
| `HEARTH_PUBLIC_URL` | empty | The address your team uses, e.g. `https://chat.yourcompany.com`. Turns on secure cookies, GitHub webhooks and correct invite links. **Set this.** |
| `HEARTH_HOST` | `0.0.0.0` | Set to `127.0.0.1` so Hearth only answers through Caddy, the tunnel or Tailscale. **Recommended.** |
| `HEARTH_SIGNUP` | `invite` | `invite`: new accounts need an invite link from an admin. `open`: anyone who can reach the server can sign up. Leave it on `invite`. |
| `HEARTH_ORG_CREATION` | `admins` | `admins`: only server admins create organizations. `anyone`: every account can. Leave it on `admins`. |
| `HEARTH_JOIN_APPROVAL` | `on` | Whether new organizations make admins approve each person who uses an invite link. Each org can change it later in its settings. |
| `HEARTH_BROWSER_ACCESS` | `apps` | `apps`: browsers see a download page and people chat in the apps. `open`: the full app works in a browser too. |
| `HEARTH_MAX_UPLOAD_MB` | `50` | Largest upload. Keep at or below 100 behind Cloudflare. |
| `HEARTH_CLIENT_IP_HEADER` | empty | Behind Cloudflare, set to `cf-connecting-ip` so sign-in rate limits see real visitor IPs. |

After any change:

```sh
sudo systemctl restart hearth
```

### Updating later

```sh
cd ~/hearth && git pull && sudo ./deploy/install.sh
```

Your data and settings aren't touched, and database changes apply automatically on start.

---

## Step 6: Turn on HTTPS

The apps should only ever talk to your server over HTTPS: it protects passwords and messages on the way, and
browsers only allow the microphone (for huddles) and end-to-end encryption on HTTPS. Pick one option.

### Option A: Caddy on a VPS (simplest with a public IP)

Caddy gets and renews a free Let's Encrypt certificate by itself.

```sh
sudo apt install -y caddy
sudo cp ~/hearth/deploy/Caddyfile /etc/caddy/Caddyfile
sudo sed -i 's/chat.example.com/chat.yourcompany.com/' /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

Then in `/etc/hearth/hearth.env`:

```sh
HEARTH_PUBLIC_URL=https://chat.yourcompany.com
HEARTH_HOST=127.0.0.1
```

and run `sudo systemctl restart hearth`. Ports 80 and 443 must be open in the firewall (Step 3) and your DNS A record must
point here (Step 4). Check: `curl -s https://chat.yourcompany.com/api/health` should print `{"ok":true,...}`.

### Option B: Cloudflare Tunnel (best for office or home hardware)

The server makes an outgoing connection to Cloudflare, so you don't open any ports and your IP stays hidden. Your domain
must use Cloudflare DNS.

1. In Cloudflare, go to **Zero Trust → Networks → Tunnels → Create a tunnel**, choose **Cloudflared** and name it `hearth`.
2. Cloudflare shows commands to install `cloudflared` and a `sudo cloudflared service install <TOKEN>` command. Run them on the server.
3. Under **Public hostnames**, add `chat.yourcompany.com` → type **HTTP**, URL **`127.0.0.1:4000`**.
4. In `/etc/hearth/hearth.env`:

   ```sh
   HEARTH_PUBLIC_URL=https://chat.yourcompany.com
   HEARTH_HOST=127.0.0.1
   HEARTH_CLIENT_IP_HEADER=cf-connecting-ip
   HEARTH_MAX_UPLOAD_MB=100
   ```

   then `sudo systemctl restart hearth`.

In Cloudflare, keep **WebSockets** on, turn **Rocket Loader** off, don't add "Cache Everything" rules, and don't put
**Cloudflare Access** in front of the hostname (the apps can't complete its sign-in page). See
[self-hosting.md](self-hosting.md#option-a-your-own-domain-through-cloudflare-tunnel-recommended) for details and what
Cloudflare can see.

### Option C: Tailscale (private to your team)

Only devices on your organization's tailnet can reach the server at all. Everyone installs Tailscale and joins it.

```sh
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up
sudo tailscale serve --bg 4000          # HTTPS at https://<machine>.<tailnet>.ts.net
```

Set `HEARTH_PUBLIC_URL=https://<machine>.<tailnet>.ts.net` and `HEARTH_HOST=127.0.0.1` in `/etc/hearth/hearth.env`, then restart.

---

## Step 7: Claim your server and create your organization

**Do this straight after Step 6.** Until someone creates the first account, whoever reaches the server first becomes its
server admin.

1. Check it's still unclaimed:

   ```sh
   curl -s https://chat.yourcompany.com/api/config
   ```

   It should include `"needsSetup":true`. If it says `false` and you didn't create an account, someone else did:
   stop the service (`sudo systemctl stop hearth`), delete `/var/lib/hearth/hearth.db*` and start again.

2. Install the desktop app (you'll publish installers for your team in Step 8; for now build it or use a copy you have),
   open it and enter `chat.yourcompany.com` as the server.
   Or, for this one step, set `HEARTH_BROWSER_ACCESS=open`, restart, and use a browser.

3. The app shows **Set up your server**. Create your account. It becomes the **server admin**.

4. On the welcome screen, choose **Create an organization** and give it your organization's name. You're its **owner**.
   It comes with `#general` and `#random` channels.

5. In the organization menu (top left) → **Organization settings**, upload your logo and pick a color.

6. Save your server's **secret key** somewhere safe, apart from the server (a password manager is ideal):

   ```sh
   sudo hearth-admin show-secret
   ```

   This key encrypts messages, files and tokens on disk. Without it, no backup can be restored.

7. Turn on **two-factor sign-in** for your own account: **Preferences** (the gear at the bottom left) → **Security**.

---

## Step 8: Give your team the apps

Everyone uses the same apps; only the server address differs between organizations.

- **Desktop (macOS, Windows, Linux):** build the installers as described in [desktop.md](desktop.md), then publish them on
  your server so your team can download them from `https://chat.yourcompany.com`:

  ```sh
  sudo hearth-admin publish-downloads /path/to/apps/desktop/release
  ```

  The desktop apps then update themselves from your server too.

- **iOS:** see [ios.md](ios.md). Set `HEARTH_IOS_URL` to your TestFlight or App Store link to show it on the download page.

- **Browser:** set `HEARTH_BROWSER_ACCESS=open` if you want people to be able to chat in a browser as well.

Tell your team: *"Install Hearth from https://chat.yourcompany.com, and when it asks for a server, enter
`chat.yourcompany.com`."*

---

## Step 9: Bring people in

On a default server **nobody can sign up on their own**. People get in only through you or the admins you choose, in
one of two ways (organization menu → **Invite people**):

| Way | When to use it | Needs approval? |
|---|---|---|
| **Invite link** | People who don't have an account on your server yet. Send them the link by email or chat. They create an account through it. | **Yes**, while *Approve new members* is on (the default). |
| **Invite by username** | People who already have an account on your server (for a second organization, or someone who left). They accept in the app. | No: you chose them personally. |

Invite links can expire (1, 7 or 30 days) and be limited to a number of uses. A single-use, short-lived link is safest.
Revoke a link at any time from **Organization settings → Invites**.

### Approving people

With **Organization settings → General → Approve new members** on:

1. Someone opens your invite link and creates an account (or signs in).
2. They see *"Request sent: an admin needs to approve you"* and can't see anything in the organization yet.
3. Every owner, and every admin with the **Manage members** permission, gets a notification. The organization menu shows
   **Join requests (n)**.
4. In **Organization settings → Join requests**, check you know who each person is, then choose **Approve** or **Deny**.
5. Approved people are let in immediately and land in the default channels. Denied people are told, and stay outside.

Turn approval off only if you're happy for anyone holding a valid link to walk in.

If you lock yourself out (for example, every owner's account is gone), the server admin can make a fresh invite link or
appoint an owner from the server's command line:

```sh
sudo hearth-admin orgs                              # list organizations and pending requests
sudo hearth-admin create-invite <org-slug> 3        # single-use link, valid 3 days
sudo hearth-admin make-owner <username> <org-slug>  # make someone an owner
```

### Removing people

**Organization settings → Members → Manage → Remove from organization** takes someone out of the organization and its
channels. To stop someone signing in to the server at all, the server admin opens user menu → **Hearth server admin**
and disables the account (or `sudo hearth-admin users` to find it). Disabling signs them out everywhere at once.

---

## Step 10: Choose your admins and their permissions

Running an organization is easier when a few trusted people share the work. Hearth has three roles:

- **Owner:** can do everything, including deleting the organization and making other owners. Keep at least two owners so
  you're never locked out, and keep the list short.
- **Admin:** can do only what their permissions allow.
- **Member:** chats, creates channels and groups, and can delete their own messages.

### Permissions

| Permission | Lets an admin… |
|---|---|
| **Manage members** | Invite people (links and usernames), revoke invites, approve or deny join requests, remove members. |
| **Manage admins** | Make members admins and choose their permissions, but only permissions they hold themselves. |
| **Manage channels and groups** | Rename, archive and change the members of any channel or group, not only their own. |
| **Moderate messages** | Delete anyone's messages, close anyone's polls, remove any custom emoji. |
| **Organization settings** | Change the name, icon and color, and turn *Approve new members* on or off. |
| **Integrations** | Connect GitHub and choose which repositories post to which channels. |

### Making someone an admin

1. **Organization settings → Members**, find the person and choose **Manage → Admin**.
2. The permission list opens. A new admin starts with *Manage members*, *Manage channels and groups* and *Moderate messages*.
   Switch permissions on or off, then **Save permissions**.
3. To change them later: **Manage → Edit permissions…**. To take away admin rights: **Manage → Member**.

The member list shows each admin's number of permissions; hover over it to see which.

### The rules

- Owners can change anyone's role and permissions, and only owners can make or remove owners.
- An admin with **Manage admins** can promote members and edit other admins, but can only give permissions they hold,
  can't change an admin who holds a permission they don't have, can't touch owners, and can't raise their own permissions.
- Removing another *admin* needs both **Manage members** and **Manage admins**.
- An organization always has at least one owner; the last owner has to name another before stepping down or leaving.

### Some useful setups

| Person | Role and permissions |
|---|---|
| Founder, IT lead | Owner |
| Office manager who onboards new staff | Admin: Manage members |
| Community moderator | Admin: Moderate messages, Manage channels and groups |
| Engineering lead who wires up GitHub | Admin: Integrations |
| Deputy who can appoint other admins | Admin: everything except what you reserve for owners |

### Server admin is separate

Being the **server admin** (accounts, password resets, server stats, the `hearth-admin` command) is a different thing
from being an organization's owner. The first account is both. To add another server admin:
user menu → **Hearth server admin**, or `sudo hearth-admin make-admin <username>`. Give it to as few people as possible.

---

## Running it day to day

### Backups

The installer schedules a backup every night at about 03:30. It keeps 14 snapshots in `/var/lib/hearth/backups/`,
each with the database, uploads and secret key. Those copies are on the same disk as the server, so **also copy backups
off the machine**, without the key:

```sh
sudo hearth-admin backup /mnt/offsite/hearth 30 --no-key     # e.g. a mounted NAS or backup volume, keep 30
```

or copy `/var/lib/hearth/backups/` elsewhere with `rsync` on a schedule. Keep the secret key (from `show-secret`) in a
password manager, never next to the off-site backups. See [self-hosting.md](self-hosting.md#restoring) for restoring.

**Test a restore once**, on a spare machine, before you need it.

### Updates

```sh
cd ~/hearth && git pull && sudo ./deploy/install.sh
```

Updates restart the server; the apps reconnect by themselves. Ubuntu's own security updates install automatically
(Step 3), but reboot when `/var/run/reboot-required` exists: `sudo reboot`.

### Keeping an eye on it

```sh
systemctl status hearth                  # is it running?
journalctl -u hearth -f                  # live logs
journalctl -u hearth --since today       # today's logs
df -h /var/lib/hearth                    # disk space
sudo hearth-admin users                  # accounts
sudo hearth-admin orgs                   # organizations and pending join requests
```

For outside monitoring, point any uptime checker at `https://chat.yourcompany.com/api/health`. It returns
`{"ok":true}` and needs no sign-in.

### Common admin tasks

```sh
sudo hearth-admin reset-password alice   # prints a temporary password to give them
sudo hearth-admin disable-2fa alice      # they lost their phone and recovery codes
sudo hearth-admin make-admin alice       # server admin
sudo systemctl restart hearth
```

After a password reset, that person's earlier end-to-end encrypted DMs can't be opened anymore. That's by design:
nobody, including a server admin, can read them without the old password. See [security.md](security.md).

---

## Troubleshooting

| Problem | What to check |
|---|---|
| The app says it can't reach the server | `curl -s https://chat.yourcompany.com/api/health` from your computer. If that fails: is Caddy, the tunnel or Tailscale running? `systemctl status hearth caddy` or `systemctl status cloudflared`. Does DNS point at the right IP (`dig +short chat.yourcompany.com`)? |
| It works in a browser but not in the app | Behind Cloudflare: Bot Fight Mode or Cloudflare Access is in the way. See Step 6, option B. |
| "Sign-up on this server needs an invite link" | Working as intended. Send the person an invite link. |
| Someone used the invite link but can't see anything | They're waiting for approval. Check **Organization settings → Join requests**. |
| "Only the server admin can create organizations on this server" | Working as intended (`HEARTH_ORG_CREATION=admins`). The server admin creates organizations. |
| An admin can't see a settings tab or menu item | They don't have the permission for it. An owner can add it under **Members → Manage → Edit permissions…**. |
| Invite links show the wrong address | Set `HEARTH_PUBLIC_URL` and restart. |
| Huddles connect but nobody hears anyone | Strict networks need a TURN server. See [self-hosting.md](self-hosting.md#voice-huddles-and-nat). |
| Caddy can't get a certificate | Ports 80 and 443 must be open (`sudo ufw status`), and the DNS A record must point at this server. `journalctl -u caddy -n 50`. |
| The service won't start | `journalctl -u hearth -n 50`. A typo in `/etc/hearth/hearth.env` is the usual cause. |

---

## Checklist

- [ ] Ubuntu LTS server created, reachable with an SSH key
- [ ] Your own sudo user; password and root SSH logins off
- [ ] Firewall on (`ufw`), automatic security updates on
- [ ] DNS name pointing at the server (or a tunnel / Tailscale name)
- [ ] Hearth installed with `deploy/install.sh` (or Docker)
- [ ] `HEARTH_PUBLIC_URL` and `HEARTH_HOST=127.0.0.1` set; HTTPS working
- [ ] Server claimed straight away: your account is the server admin
- [ ] Organization created; logo and color set
- [ ] Secret key saved in a password manager
- [ ] Two-factor sign-in on for your account
- [ ] Desktop installers published; iOS link set, if you use it
- [ ] *Approve new members* on; first invite links sent
- [ ] A second owner named; admins given only the permissions they need
- [ ] Off-site backups scheduled and a restore tested
