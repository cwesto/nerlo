#!/usr/bin/env bash
# Pull main; if it moved, rebuild and restart Nerlo. Run by nerlo-update.timer every 2 minutes.
# A failed build leaves the running version up.
set -euo pipefail
# braces: bash parses the whole script before running it, so the reset below can rewrite this file safely
{
  REPO="${REPO:-$(cd "$(dirname "$(readlink -f "$0")")/../.." && pwd)}"
  BRANCH="${BRANCH:-main}"
  cd "$REPO"
  git fetch --quiet origin "$BRANCH"
  if [[ "$(git rev-parse HEAD)" == "$(git rev-parse "origin/$BRANCH")" && "${1:-}" != "--force" ]]; then exit 0; fi
  echo "updating to $(git rev-parse --short "origin/$BRANCH"): $(git log -1 --format=%s "origin/$BRANCH")"
  git reset --quiet --hard "origin/$BRANCH"
  # A server set up before the rename runs the old "hearth" containers, and deploying now would start a second,
  # empty server beside them. It needs the one-time migration first.
  if [[ -n "$(docker ps -aq --filter label=com.docker.compose.project=hearth)" ]]; then
    echo "Not deploying: this server still runs the pre-rename Hearth containers. Run once: sudo $REPO/deploy/docker/migrate-from-hearth.sh" >&2
    exit 1
  fi
  docker compose -f deploy/docker/compose.yml up -d --build
  docker image prune -f >/dev/null
  exit
}
