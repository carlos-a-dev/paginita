#!/usr/bin/env bash
# Tests deploy.sh against scratch Git repositories, with fake pnpm, pm2, curl,
# node and sleep commands on PATH (and an mv that can stop the run at a chosen
# move). Git, flock and ops/backup-db.sh are real.
# Everything happens in a temporary directory; no network, no PM2, no builds.
# Usage: ops/tests/deploy.test.sh [-v]      (-v prints each deploy.sh run)
set -euo pipefail

REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
VERBOSE=0
[ "${1:-}" = -v ] && VERBOSE=1
ROOT=$(mktemp -d)
trap 'rm -rf "$ROOT"' EXIT
PASSED=0
FAILED=0

# --- fake commands -----------------------------------------------------------

write_fakes() {
  mkdir -p "$S/bin"

  # install: copies the lockfile into node_modules, so tests can see which
  # lockfile was installed. build: deletes the outputs first, as `strapi build`
  # and `nuxt build` do, then writes them from the sources.
  cat > "$S/bin/pnpm" <<'FAKE'
#!/usr/bin/env bash
where=checkout
case "$PWD" in */.deploy/build) where=build-tree ;; esac
case "$*" in
  install*)
    echo "pnpm install in $where" >> "$FAKE_CTL/events"
    if [ -e "$FAKE_CTL/fail-install-$where" ]; then echo "fake pnpm: install failed" >&2; exit 1; fi
    # Simulates the deployment being killed at this point (once).
    if [ "$where" = checkout ] && [ -e "$FAKE_CTL/kill-at-checkout-install" ]; then
      rm "$FAKE_CTL/kill-at-checkout-install"
      kill -9 "$PPID"
      exit 1
    fi
    mkdir -p node_modules && cp pnpm-lock.yaml node_modules/.lock
    ;;
  *build)
    live=$(cat "$FAKE_SITE/backend/dist/version" 2>/dev/null || echo none)
    echo "pnpm build in $where (live build: $live, NODE_OPTIONS=${NODE_OPTIONS:-})" >> "$FAKE_CTL/events"
    rm -rf backend/dist frontend/.output
    version=$(cat backend/src/version)
    case "$version" in *broken*) echo "fake pnpm: build failed" >&2; exit 1 ;; esac
    if [ -e "$FAKE_CTL/fail-build" ]; then echo "fake pnpm: build failed" >&2; exit 1; fi
    mkdir -p backend/dist frontend/.output/server
    echo "$version" > backend/dist/version
    {
      echo "// version: $version"
      echo "// env: $(cat frontend/.env 2>/dev/null)"
      echo "// local file: $(cat frontend/public/local.txt 2>/dev/null || echo none)"
      echo "// app: $(cat frontend/app.txt)"
    } > frontend/.output/server/index.mjs
    ;;
  *) echo "fake pnpm: unexpected arguments: $*" >&2; exit 64 ;;
esac
FAKE

  # startOrRestart: what is in backend/dist now becomes the running version.
  cat > "$S/bin/pm2" <<'FAKE'
#!/usr/bin/env bash
lock=closed
[ -e "/proc/$$/fd/9" ] && lock=open
echo "pm2 $1 (lock descriptor $lock)" >> "$FAKE_CTL/events"
case "$1" in
  startOrRestart)
    [ -f ecosystem.config.cjs ] || { echo "fake pm2: not in the checkout" >&2; exit 1; }
    if [ -e "$FAKE_CTL/fail-pm2" ]; then exit 1; fi
    cat "$FAKE_SITE/backend/dist/version" > "$FAKE_CTL/running" 2>/dev/null || echo none > "$FAKE_CTL/running"
    rm -f "$FAKE_CTL/down-until-restart"
    # Simulates the deployment being killed right after a restart: the Nth
    # one from now, N being the number in the file (empty means the next).
    if [ -e "$FAKE_CTL/kill-at-restart" ]; then
      left=$(cat "$FAKE_CTL/kill-at-restart")
      if [ "${left:-1}" -le 1 ]; then
        rm "$FAKE_CTL/kill-at-restart"
        kill -9 "$PPID"
      else
        echo $((left - 1)) > "$FAKE_CTL/kill-at-restart"
      fi
    fi
    ;;
  save)
    if [ -e "$FAKE_CTL/fail-pm2-save" ]; then exit 1; fi
    if [ -e "$FAKE_CTL/kill-at-save" ]; then
      rm "$FAKE_CTL/kill-at-save"
      kill -9 "$PPID"
    fi
    ;;
esac
FAKE

  # The real mv, except that a move whose arguments contain the text in the
  # "kill-at-mv" file kills the deployment instead (once).
  cat > "$S/bin/mv" <<'FAKE'
#!/usr/bin/env bash
if [ -e "$FAKE_CTL/kill-at-mv" ]; then
  case "$*" in
    *"$(cat "$FAKE_CTL/kill-at-mv")"*)
      rm "$FAKE_CTL/kill-at-mv"
      kill -9 "$PPID"
      exit 1
      ;;
  esac
fi
exec /usr/bin/mv "$@"
FAKE

  # Health: fails while a "down" file exists, for the next N calls in "flaky",
  # or while the running version has "unhealthy" in its name.
  cat > "$S/bin/curl" <<'FAKE'
#!/usr/bin/env bash
[ -e "$FAKE_CTL/down" ] && exit 7
[ -e "$FAKE_CTL/down-until-restart" ] && exit 7
if [ -e "$FAKE_CTL/flaky" ]; then
  left=$(cat "$FAKE_CTL/flaky")
  if [ "$left" -gt 0 ]; then echo $((left - 1)) > "$FAKE_CTL/flaky"; exit 7; fi
fi
case "$(cat "$FAKE_CTL/running" 2>/dev/null)" in *unhealthy*) exit 22 ;; esac
exit 0
FAKE

  cat > "$S/bin/node" <<'FAKE'
#!/usr/bin/env bash
[ "$1" = --version ] && echo "v${FAKE_NODE_VERSION:-24.21.0}"
FAKE

  cat > "$S/bin/sleep" <<'FAKE'
#!/usr/bin/env bash
echo "sleep $*" >> "$FAKE_CTL/events"
FAKE
  chmod +x "$S/bin"/*
}

# --- sandbox -----------------------------------------------------------------

dev_git() {
  git -C "$DEV" -c user.name='Example Dev' -c user.email=dev@example.com "$@"
}

# sandbox <name>: an "origin" repository, a developer clone that pushes to it,
# and "site", the checkout deploy.sh runs in.
sandbox() {
  S="$ROOT/$1"
  DEV="$S/dev"
  SITE="$S/site"
  CTL="$S/ctl"
  STATE="$S/home/.local/state/paginita"
  ENV_EXTRA=()
  mkdir -p "$S/home" "$CTL" "$S/backups"
  : > "$CTL/events"
  write_fakes

  git init --quiet --bare -b main "$S/origin.git"
  git clone --quiet "$S/origin.git" "$DEV" 2>/dev/null
  mkdir -p "$DEV/ops" "$DEV/backend/src" "$DEV/frontend/public"
  cp "$REPO/deploy.sh" "$DEV/deploy.sh"
  cp "$REPO/ops/backup-db.sh" "$DEV/ops/backup-db.sh"
  cp "$REPO/.gitignore" "$DEV/.gitignore"
  echo 24.21.0 > "$DEV/.nvmrc"
  echo 'module.exports = { apps: [] }' > "$DEV/ecosystem.config.cjs"
  echo 'lock 1' > "$DEV/pnpm-lock.yaml"
  printf 'dist\n.env\n.tmp\n' > "$DEV/backend/.gitignore"
  printf '.output\n.env\n' > "$DEV/frontend/.gitignore"
  echo v1 > "$DEV/backend/src/version"
  echo app > "$DEV/frontend/app.txt"
  : > "$DEV/frontend/public/.gitkeep"
  dev_git checkout --quiet -B main
  dev_git add -A
  dev_git commit --quiet -m 'v1'
  dev_git push --quiet origin main
  git clone --quiet "$S/origin.git" "$SITE"
}

# push_version <version>: a new commit on origin/main (after any edits the test made in $DEV).
push_version() {
  echo "$1" > "$DEV/backend/src/version"
  dev_git add -A
  dev_git commit --quiet -m "$1"
  dev_git push --quiet origin main
}

make_database() {
  mkdir -p "$SITE/backend/.tmp"
  python3 -I - "$SITE/backend/.tmp/data.db" <<'PY'
import sqlite3, sys
db = sqlite3.connect(sys.argv[1])
db.execute("create table pages (id integer primary key, title text)")
db.execute("insert into pages (title) values ('Example page')")
db.commit()
PY
}

# deploy [args]: runs the site's deploy.sh; output in $OUT, exit status in $STATUS.
deploy() {
  : > "$CTL/events"
  STATUS=0
  OUT=$(env -i PATH="$S/bin:/usr/bin:/bin" HOME="$S/home" NVM_DIR="$S/nvm" \
    PAGINITA_BACKUP_DIR="$S/backups" FAKE_CTL="$CTL" FAKE_SITE="$SITE" \
    ${ENV_EXTRA[@]+"${ENV_EXTRA[@]}"} "$SITE/deploy.sh" "$@" 2>&1) || STATUS=$?
  if [ "$VERBOSE" -eq 1 ]; then
    printf '    $ deploy.sh %s  -> exit %s\n' "$*" "$STATUS"
    printf '%s\n' "$OUT" | sed 's/^/    | /'
  fi
}

# The usual starting point: v1 deployed and healthy, with a database.
deployed_v1() {
  sandbox "$1"
  deploy
  [ "$STATUS" -eq 0 ] || { echo "setup failed in $1:"; printf '%s\n' "$OUT"; exit 1; }
  make_database
}

# --- assertions --------------------------------------------------------------

scenario() {
  echo
  echo "== $1"
}

pass() {
  PASSED=$((PASSED + 1))
  echo "  ok    $1"
}

fail() {
  FAILED=$((FAILED + 1))
  echo "  FAIL  $1"
  [ -z "${2:-}" ] || printf '%s\n' "$2" | sed 's/^/        /'
}

# is <description> <actual> <expected>
is() {
  if [ "$2" = "$3" ]; then pass "$1"; else fail "$1" "expected: $3
actual:   $2"; fi
}

status_is() { is "exit status $1" "$STATUS" "$1"; }

says() {
  if grep -qF -- "$1" <<<"$OUT"; then pass "says: $1"; else fail "says: $1" "$OUT"; fi
}

says_not() {
  if grep -qF -- "$1" <<<"$OUT"; then fail "does not say: $1" "$OUT"; else pass "does not say: $1"; fi
}

events() { cat "$CTL/events"; }

happened() {
  if grep -qF -- "$1" "$CTL/events"; then pass "ran: $1"; else fail "ran: $1" "$(events)"; fi
}

never() {
  if grep -qF -- "$1" "$CTL/events"; then fail "did not run: $1" "$(events)"; else pass "did not run: $1"; fi
}

# before <first> <second>: both lines are in the output, in that order.
before() {
  local a b
  a=$(grep -nF -- "$1" <<<"$OUT" | head -1 | cut -d: -f1 || true)
  b=$(grep -nF -- "$2" <<<"$OUT" | head -1 | cut -d: -f1 || true)
  if [ -n "$a" ] && [ -n "$b" ] && [ "$a" -lt "$b" ]; then
    pass "order: $1 < $2"
  else
    fail "order: $1 < $2" "$OUT"
  fi
}

live_version() { cat "$SITE/backend/dist/version" 2>/dev/null || echo none; }
frontend_version() { sed -n 's|^// version: ||p' "$SITE/frontend/.output/server/index.mjs" 2>/dev/null || echo none; }
running() { cat "$CTL/running" 2>/dev/null || echo none; }
site_head() { git -C "$SITE" rev-parse HEAD; }
origin_head() { git -C "$DEV" rev-parse HEAD; }
recorded() { cat "$STATE/deployed-commit" 2>/dev/null || echo none; }
backups() { find "$S/backups" -name 'paginita-*-pre-deploy.db.gz' | wc -l | tr -d ' '; }

# --- scenarios ---------------------------------------------------------------

scenario "First deployment (fresh clone, no database yet)"
sandbox first
deploy
status_is 0
says "No database yet (first deployment); nothing to back up."
happened "pnpm build in build-tree"
never "pnpm build in checkout"
happened "pm2 startOrRestart (lock descriptor closed)"
happened "pm2 save (lock descriptor closed)"
is "backend build is live" "$(live_version)" v1
is "frontend build is live" "$(frontend_version)" v1
is "deployed commit is recorded" "$(recorded)" "$(origin_head)"
if grep -qE '^\[[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}\] Successfully deployed [0-9a-f]{40}\.$' <<<"$OUT"; then
  pass "log line format"
else
  fail "log line format" "$OUT"
fi
is "git status of the checkout is clean" "$(git -C "$SITE" status --porcelain)" ""

scenario "Unchanged commit, healthy: nothing happens"
deployed_v1 unchanged
deploy
status_is 0
says "is already deployed and healthy."
is "no command ran" "$(events)" ""

scenario "New commit: built apart, backed up, swapped, restarted"
deployed_v1 success
echo 'lock 2' > "$DEV/pnpm-lock.yaml"
push_version v2
deploy
status_is 0
happened "pnpm install in build-tree"
happened "pnpm build in build-tree (live build: v1, NODE_OPTIONS=--max-old-space-size=3072)"
happened "pnpm install in checkout"
never "pnpm build in checkout"
before "Building backend and frontend..." "Backup written:"
before "Backup written:" "Restarting production processes..."
before "Restarting production processes..." "Checking application health..."
says "Successfully deployed $(origin_head)."
is "one pre-deploy backup" "$(backups)" 1
is "backend build is live" "$(live_version)" v2
is "frontend build is live" "$(frontend_version)" v2
is "running version" "$(running)" v2
is "checkout is on the new commit" "$(site_head)" "$(origin_head)"
is "new lockfile installed in the checkout" "$(cat "$SITE/node_modules/.lock")" "lock 2"
is "previous backend build is kept" "$(cat "$SITE/.deploy/previous/backend-dist/version")" v1
is "previous frontend build is kept" "$(sed -n 's|^// version: ||p' "$SITE/.deploy/previous/frontend-.output/server/index.mjs")" v1
is "deployed commit is recorded" "$(recorded)" "$(origin_head)"
is "git status of the checkout is clean" "$(git -C "$SITE" status --porcelain)" ""
ENV_EXTRA=(DEPLOY_NODE_OPTIONS=--max-old-space-size=1024)
push_version v3
deploy
happened "NODE_OPTIONS=--max-old-space-size=1024)"
is "previous build is now v2" "$(cat "$SITE/.deploy/previous/backend-dist/version")" v2

scenario "Failed build: the site is untouched; three tries, then it waits"
deployed_v1 failed-build
before_head=$(site_head)
push_version v2-broken
deploy
status_is 1
says "The build failed (attempt 1 of 3 for this commit). The running site is unchanged."
is "backend build still live" "$(live_version)" v1
is "frontend build still live" "$(frontend_version)" v1
is "checkout not updated" "$(site_head)" "$before_head"
is "deployed commit unchanged" "$(recorded)" "$before_head"
is "no backup taken" "$(backups)" 0
never "pm2"
never "pnpm install in checkout"
deploy
says "(attempt 2 of 3 for this commit)"
deploy
says "(attempt 3 of 3 for this commit)"
deploy
status_is 1
says "failed to deploy and is not tried again. Push a fix or run with --force."
never "pnpm"
deploy --force
status_is 1
says "(attempt 1 of 3 for this commit)"
push_version v3
deploy
status_is 0
is "the fixed commit is live" "$(live_version)" v3
is "attempt counter is cleared" "$(ls "$STATE" | grep -c build-attempts || true)" 0

scenario "Failed dependency install in the build tree"
deployed_v1 failed-install
push_version v2
touch "$CTL/fail-install-build-tree"
deploy
status_is 1
says "Installing dependencies failed. The running site is unchanged; the next run will retry."
is "build still live" "$(live_version)" v1
never "pnpm build"
never "pm2"
deploy
deploy
deploy
status_is 1
says "Installing dependencies failed."
says_not "is not tried again"
rm "$CTL/fail-install-build-tree"
deploy
status_is 0
is "deploys once installing works" "$(live_version)" v2

scenario "Unchanged commit, unhealthy: restart, no rebuild, no backup"
deployed_v1 restart
touch "$CTL/down-until-restart"
deploy
status_is 0
says "The deployed commit is unhealthy; restarting it."
says "The deployed commit is healthy again after a restart."
happened "pm2 startOrRestart (lock descriptor closed)"
never "pnpm"
is "no backup taken" "$(backups)" 0

scenario "Unchanged commit, still unhealthy after the restart"
deployed_v1 restart-fails
touch "$CTL/down"
deploy
status_is 1
says "still unhealthy after a restart. Inspect PM2 logs; run with --force to rebuild it."
happened "pm2 startOrRestart"
never "pnpm"
never "pm2 save"

scenario "Unchanged commit, a short blip: no restart"
deployed_v1 blip
echo 3 > "$CTL/flaky"
deploy
status_is 0
says "is already deployed and healthy."
never "pm2"
never "pnpm"

scenario "Unchanged commit, unhealthy and its build is gone: rebuild"
deployed_v1 missing-build
rm -rf "$SITE/backend/dist"
touch "$CTL/down-until-restart"
deploy
status_is 0
says "its build is missing; building it again."
happened "pnpm build in build-tree"
is "build is back" "$(live_version)" v1

scenario "Failed backup: nothing changes; the finished build is used next time"
deployed_v1 failed-backup
before_head=$(site_head)
push_version v2
echo 'not a database' > "$SITE/backend/.tmp/data.db"
deploy
status_is 1
says "The database backup failed; nothing was changed. The next run will retry."
is "build still live" "$(live_version)" v1
is "checkout not updated" "$(site_head)" "$before_head"
is "no backup file left" "$(backups)" 0
never "pm2"
never "pnpm install in checkout"
rm -f "$SITE/backend/.tmp/data.db"
deploy
status_is 1
says "Database not found"
never "pm2"
make_database
deploy
status_is 0
says "Using the build of $(origin_head) that an earlier run finished."
never "pnpm build"
is "new build is live" "$(live_version)" v2
is "one pre-deploy backup" "$(backups)" 1

scenario "Backup script exits 0 without a backup (another backup is running)"
deployed_v1 backup-busy
push_version v2
exec 8>"$S/backups/.lock"
flock -n 8
deploy
exec 8>&-
status_is 1
says "Another backup is running. Exiting."
says "The database backup failed; nothing was changed."
is "build still live" "$(live_version)" v1
never "pm2"
ENV_EXTRA=(DEPLOY_SKIP_BACKUP=1)
exec 8>"$S/backups/.lock"
flock -n 8
deploy
exec 8>&-
status_is 0
says "Skipping the database backup (DEPLOY_SKIP_BACKUP=1)."
is "new build is live" "$(live_version)" v2

scenario "Unhealthy release: rolled back, not tried again"
deployed_v1 rollback
before_head=$(site_head)
echo 'lock 2' > "$DEV/pnpm-lock.yaml"
push_version v2-unhealthy
deploy
status_is 1
says "Application health checks failed."
says "Rolled back: the previous build is serving again."
says "Deployment of $(origin_head) failed and is not tried again. Push a fix or run with --force."
says_not "Successfully deployed"
is "previous backend build is live again" "$(live_version)" v1
is "previous frontend build is live again" "$(frontend_version)" v1
is "running version" "$(running)" v1
is "checkout is back on the previous commit" "$(site_head)" "$before_head"
is "previous lockfile is installed again" "$(cat "$SITE/node_modules/.lock")" "lock 1"
is "deployed commit unchanged" "$(recorded)" "$before_head"
is "the backup was taken" "$(backups)" 1
is "failed build is kept in the build tree" "$(cat "$SITE/.deploy/build/backend/dist/version")" v2-unhealthy
never "pm2 save"
is "git status of the checkout is clean" "$(git -C "$SITE" status --porcelain)" ""
deploy
status_is 1
says "failed to deploy and is not tried again. Push a fix or run with --force."
never "pnpm"
never "pm2"
is "no second backup" "$(backups)" 1
deploy --force
status_is 1
happened "pnpm build in build-tree"
says "Rolled back: the previous build is serving again."
push_version v3
deploy
status_is 0
is "the fixed commit is live" "$(live_version)" v3
is "failure record is cleared" "$(ls "$STATE" | grep -c failed-commit || true)" 0

scenario "Given-up commit while the running release is down: restart it"
deployed_v1 gave-up-recovery
push_version v2-unhealthy
deploy
status_is 1
is "previous build is live again" "$(live_version)" v1
touch "$CTL/down-until-restart"
deploy
status_is 1
says "failed to deploy and is not tried again. Push a fix or run with --force."
says "The deployed commit is healthy again after a restart."
happened "pm2 startOrRestart"
never "pnpm"
is "still one backup" "$(backups)" 1

scenario "First deployment fails its health checks: nothing to return to"
sandbox first-unhealthy
echo v1-unhealthy > "$DEV/backend/src/version"
dev_git commit --quiet -am 'v1-unhealthy'
dev_git push --quiet origin main
git -C "$SITE" pull --quiet --ff-only
deploy
status_is 1
says "Application health checks failed."
says "There is no previous build to return to. Inspect PM2 logs."
is "the new build stays in place" "$(live_version)" v1-unhealthy
is "nothing is recorded as deployed" "$(recorded)" none
deploy
status_is 1
says "failed to deploy and is not tried again. Push a fix or run with --force."
never "pnpm"
never "pm2"

scenario "pm2 save fails: the release still counts as deployed"
deployed_v1 pm2-save
push_version v2
touch "$CTL/fail-pm2-save"
deploy
status_is 0
says "pm2 save failed; run it by hand so the applications return after a reboot."
is "deployed commit is recorded" "$(recorded)" "$(origin_head)"
deploy
status_is 0
says "is already deployed and healthy."
never "pnpm"

scenario "Run killed after the checkout was updated: the next run undoes it first"
deployed_v1 killed-after-merge
before_head=$(site_head)
echo 'lock 2' > "$DEV/pnpm-lock.yaml"
push_version v2-unhealthy
touch "$CTL/kill-at-checkout-install"
deploy
status_is 137
is "the killed run left the checkout on the new commit" "$(site_head)" "$(origin_head)"
is "build still live" "$(live_version)" v1
# Stop the next run at the backup, to see the recovery on its own.
exec 8>"$S/backups/.lock"
flock -n 8
deploy
exec 8>&-
status_is 1
says "An earlier run stopped in the middle of a release; returning to commit $before_head first."
says "The running site was not restarted and keeps serving commit $before_head."
says "The database backup failed; nothing was changed."
never "pm2"
is "build still live" "$(live_version)" v1
is "checkout is back on the previous commit" "$(site_head)" "$before_head"
is "previous lockfile is installed" "$(cat "$SITE/node_modules/.lock")" "lock 1"
is "no marker is left" "$(ls "$SITE/.deploy" | grep -c releasing || true)" 0
deploy
status_is 1
says_not "An earlier run stopped"
says "Using the build of $(origin_head) that an earlier run finished."
says "Rolled back: the previous build is serving again."
is "previous build is live" "$(live_version)" v1
is "checkout is back on the previous commit" "$(site_head)" "$before_head"

scenario "Run killed right after the restart: the next run returns to the previous build"
deployed_v1 killed-after-restart
before_head=$(site_head)
push_version v2-unhealthy
touch "$CTL/kill-at-restart"
deploy
status_is 137
is "the killed run left the new build in place" "$(live_version)" v2-unhealthy
deploy
status_is 1
says "An earlier run stopped in the middle of a release; returning to commit $before_head first."
before "Rolled back: the previous build is serving again." "Checking for remote changes..."
is "previous backend build is live" "$(live_version)" v1
is "previous frontend build is live" "$(frontend_version)" v1
is "running version" "$(running)" v1
is "checkout is back on the previous commit" "$(site_head)" "$before_head"
is "deployed commit unchanged" "$(recorded)" "$before_head"
push_version v3
deploy
status_is 0
is "a good commit deploys afterwards" "$(live_version)" v3
is "its previous build is v1" "$(cat "$SITE/.deploy/previous/backend-dist/version")" v1

scenario "Run killed between moving the old build out and the new one in"
deployed_v1 killed-mid-swap
before_head=$(site_head)
echo 'lock 2' > "$DEV/pnpm-lock.yaml"
push_version v2
echo '/.deploy/build/backend/dist' > "$CTL/kill-at-mv"
deploy
status_is 137
is "the killed run left no backend build in place" "$(live_version)" none
is "the killed run left the checkout on the new commit" "$(site_head)" "$(origin_head)"
# Stop the next run before it builds again, to see the recovery on its own.
touch "$CTL/fail-install-build-tree"
deploy
status_is 1
says "An earlier run stopped in the middle of a release; returning to commit $before_head first."
is "backend build is back" "$(live_version)" v1
is "frontend build was left alone" "$(frontend_version)" v1
is "checkout is back on the previous commit" "$(site_head)" "$before_head"
is "previous lockfile is installed" "$(cat "$SITE/node_modules/.lock")" "lock 1"
is "no marker is left" "$(ls "$SITE/.deploy" | grep -c releasing || true)" 0
rm "$CTL/fail-install-build-tree"
deploy
status_is 0
is "the commit deploys afterwards" "$(live_version)" v2
is "its previous build is v1" "$(cat "$SITE/.deploy/previous/backend-dist/version")" v1

scenario "Run killed between the two build directories"
deployed_v1 killed-between-dirs
before_head=$(site_head)
push_version v2
echo '/.deploy/previous/frontend-.output' > "$CTL/kill-at-mv"
deploy
status_is 137
is "the killed run swapped the backend" "$(live_version)" v2
is "the killed run had not swapped the frontend" "$(frontend_version)" v1
touch "$CTL/fail-install-build-tree"
deploy
status_is 1
is "backend build is back" "$(live_version)" v1
is "frontend build was left alone" "$(frontend_version)" v1
is "checkout is back on the previous commit" "$(site_head)" "$before_head"

scenario "A release that kills the deployment each time it starts is tried twice, not forever"
deployed_v1 killed-every-time
before_head=$(site_head)
push_version v2
touch "$CTL/kill-at-restart"
deploy
status_is 137
# The second run restarts twice: for the rollback, then for its own release.
echo 2 > "$CTL/kill-at-restart"
deploy
status_is 137
says "An earlier run stopped in the middle of a release"
says "Rolled back: the previous build is serving again."
happened "pnpm build in build-tree"
deploy
status_is 1
says "The release of $(origin_head) was interrupted twice."
says "failed to deploy and is not tried again. Push a fix or run with --force."
never "pnpm build"
is "previous build is live" "$(live_version)" v1
is "running version" "$(running)" v1
is "checkout is on the previous commit" "$(site_head)" "$before_head"
says_not "Backup written"
deploy
status_is 1
never "pnpm"
never "pm2"
deploy --force
status_is 0
is "--force deploys it" "$(live_version)" v2

scenario "Run killed again while it was rolling back"
deployed_v1 killed-in-rollback
before_head=$(site_head)
push_version v2-unhealthy
touch "$CTL/kill-at-restart"
deploy
status_is 137
touch "$CTL/kill-at-restart"
deploy
status_is 137
is "the builds were put back before the kill" "$(live_version)" v1
touch "$CTL/fail-install-build-tree"
deploy
status_is 1
says "An earlier run stopped in the middle of a release; returning to commit $before_head first."
says "Rolled back: the previous build is serving again."
happened "pm2 startOrRestart"
is "previous build is live" "$(live_version)" v1
is "running version" "$(running)" v1
is "checkout is on the previous commit" "$(site_head)" "$before_head"
is "no marker is left" "$(ls "$SITE/.deploy" | grep -c releasing || true)" 0

scenario "Run killed while saving PM2 state: the healthy release is not rolled back"
deployed_v1 killed-at-save
push_version v2
touch "$CTL/kill-at-save"
deploy
status_is 137
is "new build is live" "$(live_version)" v2
deploy
status_is 0
says_not "An earlier run stopped"
says_not "Rolling back"
is "new build is live" "$(live_version)" v2
is "deployed commit is recorded" "$(recorded)" "$(origin_head)"

scenario "Killed release whose previous builds were deleted by hand"
deployed_v1 previous-deleted
push_version v2
touch "$CTL/kill-at-restart"
deploy
status_is 137
rm -rf "$SITE/.deploy/previous"
touch "$CTL/fail-install-build-tree"
deploy
status_is 1
says "The previous builds in $SITE/.deploy/previous are gone; the builds in place stay."
says "There is no previous build to return to. Inspect PM2 logs."
is "the new build stays" "$(live_version)" v2
is "the checkout stays on the new commit" "$(site_head)" "$(origin_head)"

scenario "Leftover marker after the checkout was repaired by hand"
deployed_v1 stale-marker
push_version v2
deploy
status_is 0
# A marker naming a commit the checkout no longer descends from.
other=$(git -C "$DEV" -c user.name='Example Dev' -c user.email=dev@example.com commit-tree -m 'unrelated' "$(git -C "$DEV" rev-parse 'HEAD^{tree}')")
git -C "$SITE" fetch --quiet "$DEV" "$other" 2>/dev/null || git -C "$DEV" push --quiet "$SITE" "$other:refs/heads/unrelated"
printf '%s\nswapping\n%s\n' "$other" "$(site_head)" > "$SITE/.deploy/releasing"
deploy
status_is 0
says "Ignoring $SITE/.deploy/releasing: the checkout is no longer where that release left it."
says "is already deployed and healthy."
is "build untouched" "$(live_version)" v2
is "checkout untouched" "$(site_head)" "$(origin_head)"

scenario "Unhealthy release when one build did not exist before"
deployed_v1 one-missing
rm -rf "$SITE/frontend/.output"
push_version v2-unhealthy
deploy
status_is 1
says "There was no frontend/.output before this release; the new one stays."
is "previous backend build is live again" "$(live_version)" v1
is "the new frontend build stays" "$(frontend_version)" v2-unhealthy
is "the checkout stays on the new commit" "$(site_head)" "$(origin_head)"

scenario "Deployed commit unhealthy, its build gone and rebuilding fails: three tries"
deployed_v1 missing-build-fails
rm -rf "$SITE/backend/dist"
touch "$CTL/down" "$CTL/fail-build"
deploy
says "The build failed (attempt 1 of 3 for this commit)."
deploy
deploy
says "The build failed (attempt 3 of 3 for this commit)."
deploy
status_is 1
says "its build is missing and building it again failed. Run with --force."
never "pnpm"

scenario "Lock file left in the build tree by a killed run"
deployed_v1 stale-index-lock
push_version v2
deploy
status_is 0
touch "$SITE/.git/worktrees/build/index.lock"
push_version v3
deploy
status_is 0
is "new build is live" "$(live_version)" v3

scenario "Remote unreachable: the deployed release is still looked after"
deployed_v1 fetch-fails
git -C "$SITE" remote set-url origin "$S/no-such-origin.git"
touch "$CTL/down-until-restart"
deploy
status_is 0
says "Fetching failed; continuing with what was fetched last."
says "The deployed commit is healthy again after a restart."
never "pnpm"

scenario "Dependency install fails in the checkout: source is put back"
deployed_v1 failed-checkout-install
before_head=$(site_head)
push_version v2
touch "$CTL/fail-install-checkout"
deploy
status_is 1
says "Installing dependencies in the checkout failed."
says "The running site was not restarted and keeps serving commit $before_head."
is "build still live" "$(live_version)" v1
is "checkout is back on the previous commit" "$(site_head)" "$before_head"
never "pm2"

scenario "PM2 cannot restart: builds and source are put back"
deployed_v1 failed-pm2
before_head=$(site_head)
push_version v2
touch "$CTL/fail-pm2"
deploy
status_is 1
says "PM2 could not restart the applications."
is "previous build is live again" "$(live_version)" v1
is "checkout is back on the previous commit" "$(site_head)" "$before_head"

scenario "--force rebuilds and restarts the deployed commit"
deployed_v1 force
deploy --force
status_is 0
happened "pnpm build in build-tree"
happened "pm2 startOrRestart"
is "a backup was taken" "$(backups)" 1
is "build is live" "$(live_version)" v1

scenario "Lock: a second run exits, or waits with --wait"
deployed_v1 lock
push_version v2
exec 8>"$STATE/deploy.lock"
flock -n 8
deploy
status_is 0
says "Another deployment is running. Exiting."
is "no command ran" "$(events)" ""
ENV_EXTRA=(DEPLOY_LOCK_WAIT_SECONDS=1)
deploy --wait
status_is 1
says "Timed out waiting for the running deployment. Exiting."
exec 8>&-
ENV_EXTRA=()
deploy --wait
status_is 0
is "deploys once the lock is free" "$(live_version)" v2

scenario "Production .env files and local changes are part of the build"
deployed_v1 local-changes
echo 'NUXT_PUBLIC_SITE_URL=https://example.com' > "$SITE/frontend/.env"
echo 'verification file' > "$SITE/frontend/public/local.txt"
echo 'app, edited on the server' > "$SITE/frontend/app.txt"
echo 'stray copy' > "$SITE/backend/old-data.db"
push_version v2
deploy
status_is 0
says "Local changes to tracked files are part of the build:"
says "Local file is part of the build: frontend/public/local.txt"
says_not "old-data.db"
built=$(cat "$SITE/frontend/.output/server/index.mjs" || true)
is "build used the checkout's .env, local file and edit" "$built" "// version: v2
// env: NUXT_PUBLIC_SITE_URL=https://example.com
// local file: verification file
// app: app, edited on the server"
is ".env is linked, not copied" "$(readlink "$SITE/.deploy/build/frontend/.env")" "$SITE/frontend/.env"
is "local edit is kept in the checkout" "$(cat "$SITE/frontend/app.txt")" "app, edited on the server"
is "database copies are not duplicated" "$(ls "$SITE/.deploy/build/backend" | grep -c old-data || true)" 0
rm "$SITE/frontend/public/local.txt"
git -C "$SITE" checkout --quiet -- frontend/app.txt
push_version v3
deploy
status_is 0
is "removed local changes leave the next build" "$(cat "$SITE/frontend/.output/server/index.mjs")" "// version: v3
// env: NUXT_PUBLIC_SITE_URL=https://example.com
// local file: none
// app: app"

scenario "Local edit that conflicts with the new commit stops before the build"
deployed_v1 conflict
echo 'app, edited on the server' > "$SITE/frontend/app.txt"
echo 'app, edited upstream' > "$DEV/frontend/app.txt"
push_version v2
deploy
status_is 1
says "Local changes in the checkout are in the way of $(origin_head). Resolve them in the checkout."
is "build still live" "$(live_version)" v1
never "pnpm"
never "pm2"
is "no backup taken" "$(backups)" 0
is "the commit is not given up" "$(ls "$STATE" | grep -c failed-commit || true)" 0

scenario "Local edit to a file the new commit changes elsewhere: also stops before the build"
deployed_v1 conflict-other-lines
printf 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n' > "$DEV/frontend/app.txt"
push_version v2
deploy
status_is 0
printf 'one, edited on the server\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n' > "$SITE/frontend/app.txt"
printf 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight, edited upstream\n' > "$DEV/frontend/app.txt"
push_version v3
deploy
status_is 1
says "Local changes in the checkout are in the way of $(origin_head)."
never "pnpm"
is "no backup taken" "$(backups)" 1

scenario "Untracked file that the new commit adds: stops before the build"
deployed_v1 untracked-clash
echo 'on the server' > "$SITE/frontend/public/new.txt"
echo 'from upstream' > "$DEV/frontend/public/new.txt"
push_version v2
deploy
status_is 1
says "Local changes in the checkout are in the way of $(origin_head)."
never "pnpm"
never "pm2"
is "the server's file is untouched" "$(cat "$SITE/frontend/public/new.txt")" "on the server"

scenario "Checkout with its own commits cannot be fast-forwarded"
deployed_v1 diverged
echo 'local' > "$SITE/frontend/app.txt"
git -C "$SITE" -c user.name='Example Dev' -c user.email=dev@example.com commit --quiet -am 'local commit'
push_version v2
deploy
status_is 1
says "The checkout has commits that are not in origin/main; it cannot be fast-forwarded."
never "pnpm"
never "pm2"

scenario "Wrong Node version; unknown argument"
deployed_v1 node
push_version v2
ENV_EXTRA=(FAKE_NODE_VERSION=20.0.0)
deploy
status_is 1
says "Node 24.21.0 is required. Install/select the version in .nvmrc."
never "pnpm"
is "build still live" "$(live_version)" v1
ENV_EXTRA=()
deploy --bogus
status_is 1
says "Unknown argument: --bogus"

scenario "NVM: the target's Node is selected in the build tree, quietly"
deployed_v1 nvm
mkdir -p "$S/nvm"
cat > "$S/nvm/nvm.sh" <<'FAKE'
nvm() {
  local version
  echo "nvm $* in ${PWD##*/}" >> "$FAKE_CTL/events"
  # Commands failing inside command substitutions must not reach the log.
  version=$(false; cat .nvmrc)
  return 0
}
FAKE
push_version v2
deploy
status_is 0
happened "nvm use --silent in build"
says_not "Deployment failed at line"

scenario "A broken build tree is rebuilt, never the checkout"
deployed_v1 broken-tree
push_version v2
deploy
rm -f "$SITE/.deploy/build/.git"
echo 'keep me' > "$SITE/untracked-note.txt"
push_version v3
deploy
status_is 0
is "new build is live" "$(live_version)" v3
is "untracked file in the checkout survives" "$(cat "$SITE/untracked-note.txt")" "keep me"
is "build tree is a working tree again" "$(git -C "$SITE/.deploy/build" rev-parse HEAD)" "$(origin_head)"

echo
echo "$PASSED passed, $FAILED failed"
[ "$FAILED" -eq 0 ]
