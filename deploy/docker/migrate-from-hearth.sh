#!/usr/bin/env bash
# One-time move of a Docker server set up before the rename (Hearth) to Nerlo. Run it on the server, from the
# updated repository:
#
#   sudo /srv/hearth/deploy/docker/migrate-from-hearth.sh
#
# What it does:
#   1. Copies hearth.env to nerlo.env (HEARTH_ settings renamed to NERLO_).
#   2. Builds the Nerlo image while the old server keeps running.
#   3. Stops the old server and copies the hearth_data volume into nerlo_data (database, uploads, secret key, backups).
#   4. Starts Nerlo and checks it serves your existing data. If it doesn't, it stops Nerlo and restarts the old server.
#   5. Replaces the hearth-update / hearth-backup systemd units and the hearth-admin command with their Nerlo versions.
#
# The old volume and hearth.env are left untouched, as a fallback. Remove them once you're happy (the script prints how).
# The server is down for as long as the copy takes: seconds, or longer with many uploads.
set -euo pipefail

REPO="$(cd "$(dirname "$(readlink -f "$0")")/../.." && pwd)"
DIR="$REPO/deploy/docker"
COMPOSE=(docker compose -f "$DIR/compose.yml")
OLD_PROJECT=hearth OLD_VOL=hearth_data NEW_VOL=nerlo_data
UNITS=/etc/systemd/system

say() { printf '\n==> %s\n' "$*"; }
die() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }
has_systemd() { command -v systemctl >/dev/null 2>&1 && [[ -d $UNITS ]]; }

# ---------- checks (nothing changes until they pass) ----------
[[ $EUID -eq 0 ]] || die "Run it with sudo: it installs systemd units and the nerlo-admin command."
if ! docker volume inspect "$OLD_VOL" >/dev/null 2>&1; then
  if [[ -n "$(docker ps -q --filter label=com.docker.compose.project=nerlo)" ]]; then
    echo "This server already runs Nerlo and has no $OLD_VOL volume: the migration is done. Nothing to do."; exit 0
  fi
  die "There's no $OLD_VOL volume, so there's nothing to migrate."
fi
[[ -f $DIR/nerlo.env || -f $DIR/hearth.env ]] || die "Neither $DIR/hearth.env nor nerlo.env exists."
OLD=($(docker ps -aq --filter "label=com.docker.compose.project=$OLD_PROJECT"))   # container ids: no spaces

# Keep the auto-updater out of the way while this runs.
has_systemd && systemctl stop hearth-update.timer nerlo-update.timer 2>/dev/null || true

# ---------- 1. settings ----------
if [[ ! -f $DIR/nerlo.env ]]; then
  say "Copying hearth.env to nerlo.env"
  sed -E 's/^([[:space:]]*#?[[:space:]]*)HEARTH_/\1NERLO_/' "$DIR/hearth.env" > "$DIR/nerlo.env"
  chown --reference="$DIR/hearth.env" "$DIR/nerlo.env"
  chmod 600 "$DIR/nerlo.env"
fi

# ---------- 2. build while the old server still runs ----------
say "Building the Nerlo image (the old server keeps running meanwhile)"
"${COMPOSE[@]}" build
if docker volume inspect "$NEW_VOL" >/dev/null 2>&1; then
  docker run --rm --user 0 --entrypoint sh -v "$NEW_VOL":/d nerlo:latest -c '[ -z "$(ls -A /d)" ]' \
    || die "The $NEW_VOL volume already has data in it. If this server was migrated already, there's nothing to do."
fi

# ---------- 3. stop the old server, copy its data ----------
if (( ${#OLD[@]} )); then
  say "Stopping the old Hearth server"
  docker stop "${OLD[@]}" >/dev/null
else
  say "No old Hearth containers found; copying the volume anyway"
fi
rollback() {
  printf '\n%s\n' "$1" >&2
  "${COMPOSE[@]}" logs --tail 40 >&2 2>/dev/null || true
  # nerlo_data holds only this run's copy (it was empty or missing at the start), so drop it: a rerun starts clean.
  "${COMPOSE[@]}" down -v >/dev/null 2>&1 || true
  if (( ${#OLD[@]} )); then docker start "${OLD[@]}" >/dev/null && echo "The old Hearth server is running again; nothing was lost." >&2; fi
  echo "Its data is untouched in the $OLD_VOL volume. Fix the problem above and run this script again." >&2
  exit 1
}

say "Copying $OLD_VOL into $NEW_VOL"
"${COMPOSE[@]}" up --no-start >/dev/null || rollback "Creating the Nerlo container failed."   # creates nerlo_data (owned by this compose project) and the container
docker run --rm --user 0 --entrypoint sh -v "$OLD_VOL":/from:ro -v "$NEW_VOL":/to nerlo:latest -c '
  cp -a /from/. /to/ || exit 1
  for s in "" -wal -shm; do if [ -f "/to/hearth.db$s" ]; then mv "/to/hearth.db$s" "/to/nerlo.db$s"; fi; done
  exit 0' || rollback "Copying the data failed."

# ---------- 4. start Nerlo and check it has the old data ----------
say "Starting Nerlo"
"${COMPOSE[@]}" up -d >/dev/null || rollback "Starting Nerlo failed."
cid="$("${COMPOSE[@]}" ps -q nerlo)"
state=starting
for _ in $(seq 60); do
  state="$(docker exec "$cid" node -e "
    fetch('http://127.0.0.1:4000/api/config').then((r) => r.json())
      .then((c) => console.log(c.needsSetup ? 'empty' : 'ok'), () => console.log('starting'))" 2>/dev/null || echo starting)"
  [[ $state == starting ]] || break
  sleep 2
done
[[ $state == ok ]] || rollback "Nerlo didn't come up with your existing data (state: $state). Rolling back."
echo "Nerlo is serving your existing accounts and messages."

(( ${#OLD[@]} )) && docker rm "${OLD[@]}" >/dev/null
docker image rm hearth:latest >/dev/null 2>&1 || true

# ---------- 5. systemd units and the admin command ----------
if has_systemd; then
  owner="$(stat -c %U "$REPO")"
  for kind in update backup; do
    old="$UNITS/hearth-$kind" new="$UNITS/nerlo-$kind"
    [[ -f $old.service || -f $new.service ]] || continue
    user="$( [[ -f $old.service ]] && sed -n 's/^User=//p' "$old.service" || true)"
    say "Installing nerlo-$kind.timer"
    sed -e "s|^User=.*|User=${user:-$owner}|" -e "s|/srv/nerlo|$REPO|g" "$DIR/nerlo-$kind.service" > "$new.service"
    cp "$DIR/nerlo-$kind.timer" "$new.timer"
    if [[ -f $old.service ]]; then
      systemctl disable --now "hearth-$kind.timer" >/dev/null 2>&1 || true
      rm -f "$old.service" "$old.timer"
    fi
    systemctl daemon-reload
    systemctl enable --now "nerlo-$kind.timer" >/dev/null
  done
fi
[[ -L /usr/local/bin/hearth-admin ]] && rm /usr/local/bin/hearth-admin
ln -sf "$DIR/nerlo-admin" /usr/local/bin/nerlo-admin

cat <<DONE

Done: this server now runs Nerlo, with all its data.
  Admin command:  nerlo-admin  (replaces hearth-admin)
  Settings:       $DIR/nerlo.env
  Your tunnel's existing target hearth:4000 keeps working; you can change it to nerlo:4000 whenever you like.

Kept as a fallback, delete once you're happy:
  docker volume rm $OLD_VOL
  rm $DIR/hearth.env
DONE
