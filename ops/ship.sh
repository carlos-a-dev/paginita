#!/usr/bin/env bash
# Ships main to production: pushes it, then deploys right away with
# ops/deploy-now.sh instead of waiting for the cron job (which would deploy
# the same commit within a few minutes anyway).
# Usage: ops/ship.sh [--force]
#
#   --force   rebuild and restart even if the commit is already deployed
#
# Refuses to run unless the current branch is main, tracked files are clean,
# and main is not behind origin/main. With nothing new to push it still runs
# the deployment check (deploy-now reports "already deployed" when up to date).
# Exits with deploy-now's (deploy.sh's) exit status.
#
# The ssh target and the checkout path on the server come from
# PAGINITA_DEPLOY_REMOTE and PAGINITA_DEPLOY_PATH or, if unset, this checkout's
# local git config: git config paginita.deployRemote user@host
#                   git config paginita.deployPath /var/www/example.com
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

case "${1:-}" in
  ''|--force) ;;
  -h|--help) sed -n '2,17p' "$0"; exit 0 ;;
  *) echo "Unknown argument: $1" >&2; exit 1 ;;
esac

export PAGINITA_DEPLOY_REMOTE="${PAGINITA_DEPLOY_REMOTE:-$(git config --get paginita.deployRemote || true)}"
if [[ -z "$PAGINITA_DEPLOY_REMOTE" ]]; then
  echo "Set PAGINITA_DEPLOY_REMOTE or run: git config paginita.deployRemote user@host" >&2
  exit 1
fi
# Checked here too so a missing path stops the run before anything is pushed.
export PAGINITA_DEPLOY_PATH="${PAGINITA_DEPLOY_PATH:-$(git config --get paginita.deployPath || true)}"
if [[ -z "$PAGINITA_DEPLOY_PATH" ]]; then
  echo "Set PAGINITA_DEPLOY_PATH or run: git config paginita.deployPath /path/to/checkout/on/server" >&2
  exit 1
fi

branch=$(git rev-parse --abbrev-ref HEAD)
[[ "$branch" == main ]] || { echo "On '$branch'; ship from main." >&2; exit 1; }
git diff --quiet && git diff --cached --quiet || { echo "Uncommitted changes to tracked files; commit or stash them first." >&2; exit 1; }

git fetch --quiet origin main
behind=$(git rev-list --count main..origin/main)
ahead=$(git rev-list --count origin/main..main)
(( behind == 0 )) || { echo "main is $behind commit(s) behind origin/main; pull first." >&2; exit 1; }

if (( ahead > 0 )); then
  echo "Pushing $ahead commit(s) to origin/main:"
  git log --oneline origin/main..main
  git push origin main
else
  echo "Nothing new to push; checking the deployment."
fi

echo "Deploying $(git rev-parse --short HEAD) to $PAGINITA_DEPLOY_REMOTE:$PAGINITA_DEPLOY_PATH..."
exec ops/deploy-now.sh "$@"
