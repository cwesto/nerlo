#!/usr/bin/env bash
# Pull main; if it moved, rebuild and restart Hearth. Run by hearth-update.timer every 2 minutes.
# A failed build leaves the running version up.
set -euo pipefail
# braces: bash parses the whole script before running it, so the reset below can rewrite this file safely
{
  REPO="${REPO:-/srv/hearth}"
  BRANCH="${BRANCH:-main}"
  cd "$REPO"
  git fetch --quiet origin "$BRANCH"
  if [[ "$(git rev-parse HEAD)" == "$(git rev-parse "origin/$BRANCH")" && "${1:-}" != "--force" ]]; then exit 0; fi
  echo "updating to $(git rev-parse --short "origin/$BRANCH"): $(git log -1 --format=%s "origin/$BRANCH")"
  git reset --quiet --hard "origin/$BRANCH"
  docker compose -f deploy/docker/compose.yml up -d --build
  docker image prune -f >/dev/null
  exit
}
