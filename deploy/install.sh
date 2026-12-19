#!/usr/bin/env bash
# Installs or updates Hearth on Ubuntu Server (22.04 or newer) as a systemd service.
#
#   git clone <your repo> hearth && cd hearth && sudo ./deploy/install.sh
#
# Run it again after pulling new code to update. Your data is never touched by updates.
#   Code:     /opt/hearth
#   Data:     /var/lib/hearth   (database, uploads, secret key, backups)
#   Settings: /etc/hearth/hearth.env
set -euo pipefail

APP_DIR=/opt/hearth
DATA_DIR=/var/lib/hearth
ENV_FILE=/etc/hearth/hearth.env
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NODE_MAJOR=24

say() { printf '\n\033[1;33m==>\033[0m %s\n' "$*"; }
[[ $EUID -eq 0 ]] || { echo "Run with sudo: sudo $0"; exit 1; }

# ---- Node.js ----
need_node=1
if command -v node >/dev/null; then
  v=$(node -p 'process.versions.node.split(".")[0]')
  (( v >= NODE_MAJOR )) && need_node=0
fi
if (( need_node )); then
  say "Installing Node.js ${NODE_MAJOR}"
  apt-get update -qq
  apt-get install -y -qq ca-certificates curl gnupg rsync
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | bash -
  apt-get install -y -qq nodejs
fi
command -v rsync >/dev/null || apt-get install -y -qq rsync
echo "Node $(node -v)"

# ---- user and folders ----
if ! id hearth >/dev/null 2>&1; then
  say "Creating the 'hearth' system user"
  useradd --system --home "$DATA_DIR" --shell /usr/sbin/nologin hearth
fi
install -d -o hearth -g hearth -m 750 "$DATA_DIR"
install -d -m 755 /etc/hearth

# ---- settings ----
if [[ ! -f $ENV_FILE ]]; then
  say "Writing default settings to $ENV_FILE"
  cp "$SRC_DIR/.env.example" "$ENV_FILE"
  sed -i "s|^# HEARTH_DATA_DIR=.*|HEARTH_DATA_DIR=$DATA_DIR|" "$ENV_FILE"
  grep -q '^HEARTH_DATA_DIR=' "$ENV_FILE" || echo "HEARTH_DATA_DIR=$DATA_DIR" >> "$ENV_FILE"
  chown root:hearth "$ENV_FILE"; chmod 640 "$ENV_FILE"
  fresh=1
fi

# ---- code ----
say "Copying the app to $APP_DIR"
install -d -m 755 "$APP_DIR"
rsync -a --delete \
  --exclude node_modules --exclude 'data/' --exclude '.env' --exclude '.git' \
  --exclude 'apps/desktop' --exclude 'apps/mobile' --exclude 'release' --exclude 'apps/web/dist' \
  "$SRC_DIR/" "$APP_DIR/"
cd "$APP_DIR"
say "Installing dependencies and building the web app"
npm ci --no-audit --no-fund --include-workspace-root -w @hearth/shared -w @hearth/server -w @hearth/web
npm run build
npm prune --omit=dev --no-audit --no-fund --include-workspace-root -w @hearth/shared -w @hearth/server -w @hearth/web >/dev/null 2>&1 || true
chown -R root:root "$APP_DIR"

# ---- services ----
say "Installing systemd services"
install -m 644 deploy/hearth.service /etc/systemd/system/hearth.service
install -m 644 deploy/hearth-backup.service /etc/systemd/system/hearth-backup.service
install -m 644 deploy/hearth-backup.timer /etc/systemd/system/hearth-backup.timer
install -m 755 deploy/hearth-admin /usr/local/bin/hearth-admin
systemctl daemon-reload
systemctl enable --now hearth-backup.timer >/dev/null
systemctl enable hearth >/dev/null
systemctl restart hearth

sleep 2
port=$(grep -E '^HEARTH_PORT=' "$ENV_FILE" | cut -d= -f2); port=${port:-4000}
if curl -fsS "http://127.0.0.1:${port}/api/health" >/dev/null; then
  say "Hearth is running on port ${port}"
else
  echo "Hearth didn't answer yet. Check: journalctl -u hearth -n 50"
fi

ip=$(hostname -I 2>/dev/null | awk '{print $1}')
cat <<MSG

  Next: turn on HTTPS, then claim the server right away. The first account becomes the server admin.
  Sign-up is invite-only and new members need admin approval by default.
  Full walkthrough: docs/hosting-your-own-server.md

  Settings:   sudo nano $ENV_FILE   then   sudo systemctl restart hearth
  Logs:       journalctl -u hearth -f
  Admin:      sudo hearth-admin users | orgs | create-invite <org> | reset-password <user> | make-admin <user> | backup
  Backups:    nightly to $DATA_DIR/backups (14 kept)
  HTTPS:      Caddy, Cloudflare Tunnel or Tailscale: docs/hosting-your-own-server.md#step-6-turn-on-https
MSG
[[ ${fresh:-0} == 1 ]] && echo "  Tip: set HEARTH_PUBLIC_URL in $ENV_FILE once you have a domain or Tailscale name."
exit 0
