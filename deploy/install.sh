#!/usr/bin/env bash
# Installs or updates Nerlo on Ubuntu Server (22.04 or newer) as a systemd service.
#
#   git clone <your repo> nerlo && cd nerlo && sudo ./deploy/install.sh
#
# Run it again after pulling new code to update. Your data is never touched by updates.
#   Code:     /opt/nerlo
#   Data:     /var/lib/nerlo   (database, uploads, secret key, backups)
#   Settings: /etc/nerlo/nerlo.env
set -euo pipefail

APP_DIR=/opt/nerlo
DATA_DIR=/var/lib/nerlo
ENV_FILE=/etc/nerlo/nerlo.env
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
if ! id nerlo >/dev/null 2>&1; then
  say "Creating the 'nerlo' system user"
  useradd --system --home "$DATA_DIR" --shell /usr/sbin/nologin nerlo
fi
install -d -o nerlo -g nerlo -m 750 "$DATA_DIR"
install -d -m 755 /etc/nerlo

# ---- settings ----
if [[ ! -f $ENV_FILE ]]; then
  say "Writing default settings to $ENV_FILE"
  cp "$SRC_DIR/.env.example" "$ENV_FILE"
  sed -i "s|^# NERLO_DATA_DIR=.*|NERLO_DATA_DIR=$DATA_DIR|" "$ENV_FILE"
  grep -q '^NERLO_DATA_DIR=' "$ENV_FILE" || echo "NERLO_DATA_DIR=$DATA_DIR" >> "$ENV_FILE"
  chown root:nerlo "$ENV_FILE"; chmod 640 "$ENV_FILE"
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
npm ci --no-audit --no-fund --include-workspace-root -w @nerlo/shared -w @nerlo/server -w @nerlo/web
npm run build
npm prune --omit=dev --no-audit --no-fund --include-workspace-root -w @nerlo/shared -w @nerlo/server -w @nerlo/web >/dev/null 2>&1 || true
chown -R root:root "$APP_DIR"

# ---- services ----
say "Installing systemd services"
install -m 644 deploy/nerlo.service /etc/systemd/system/nerlo.service
install -m 644 deploy/nerlo-backup.service /etc/systemd/system/nerlo-backup.service
install -m 644 deploy/nerlo-backup.timer /etc/systemd/system/nerlo-backup.timer
install -m 755 deploy/nerlo-admin /usr/local/bin/nerlo-admin
systemctl daemon-reload
systemctl enable --now nerlo-backup.timer >/dev/null
systemctl enable nerlo >/dev/null
systemctl restart nerlo

sleep 2
port=$(grep -E '^NERLO_PORT=' "$ENV_FILE" | cut -d= -f2); port=${port:-4000}
if curl -fsS "http://127.0.0.1:${port}/api/health" >/dev/null; then
  say "Nerlo is running on port ${port}"
else
  echo "Nerlo didn't answer yet. Check: journalctl -u nerlo -n 50"
fi

ip=$(hostname -I 2>/dev/null | awk '{print $1}')
cat <<MSG

  Next: turn on HTTPS, then claim the server right away. The first account becomes the server admin.
  Sign-up is invite-only and new members need admin approval by default.
  Full walkthrough: docs/hosting-your-own-server.md

  Settings:   sudo nano $ENV_FILE   then   sudo systemctl restart nerlo
  Logs:       journalctl -u nerlo -f
  Admin:      sudo nerlo-admin users | orgs | create-invite <org> | reset-password <user> | make-admin <user> | backup
  Backups:    nightly to $DATA_DIR/backups (14 kept)
  HTTPS:      Caddy, Cloudflare Tunnel or Tailscale: docs/hosting-your-own-server.md#step-6-turn-on-https
MSG
[[ ${fresh:-0} == 1 ]] && echo "  Tip: set NERLO_PUBLIC_URL in $ENV_FILE once you have a domain or Tailscale name."
exit 0
