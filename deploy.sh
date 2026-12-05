#!/usr/bin/env bash
# Deploys the upstream branch of this checkout to the PM2 applications in
# ecosystem.config.cjs. Run by cron and by ops/deploy-now.sh.
# Usage: ./deploy.sh [--force] [--wait]
#
#   --force   build and restart even if the commit is already deployed, and
#             try again a commit this script had given up on
#   --wait    wait for a running deployment instead of exiting
#
# How it works (more in README.md, "Deployment"):
#   - The new commit is built in a second working tree, .deploy/build, so the
#     running site keeps its files during the build and after a failed build.
#   - After a successful build the database is backed up with
#     ops/backup-db.sh pre-deploy; the deployment stops if that fails.
#   - Only then is the checkout fast-forwarded and are backend/dist and
#     frontend/.output replaced. The builds they replace are kept in
#     .deploy/previous and put back if the new release fails its health checks.
#   - When the deployed commit is unhealthy it is restarted, not rebuilt.
#   - A run killed in the middle of a release is undone by the next run.
#
# Environment:
#   DEPLOY_NODE_OPTIONS       NODE_OPTIONS for the build (default --max-old-space-size=3072)
#   DEPLOY_LOCK_WAIT_SECONDS  how long --wait waits for the lock (default 1800)
#   DEPLOY_BUILD_ATTEMPTS     failed builds of one commit before giving up on it (default 3)
#   DEPLOY_SKIP_BACKUP=1      deploy without a database backup (for a database
#                             ops/backup-db.sh cannot back up)
set -Eeuo pipefail

# The directories the PM2 applications run from, replaced by each release.
RELEASE_DIRS=(backend/dist frontend/.output)

log() {
  echo "[$(date +'%Y-%m-%d %H:%M:%S')] $*"
}

healthy() {
  curl -fsS --max-time 10 http://127.0.0.1:1337/api/global >/dev/null 2>&1 &&
    curl -fsS --max-time 10 http://127.0.0.1:5000/ >/dev/null 2>&1
}

# wait_healthy <attempts> <seconds between attempts>
wait_healthy() {
  local attempt
  for ((attempt = 1; attempt <= $1; attempt++)); do
    if healthy; then
      return 0
    fi
    if [ "$attempt" -lt "$1" ]; then
      sleep "$2"
    fi
  done
  return 1
}

# Cron has a minimal environment. Selects the Node version named in <dir>/.nvmrc
# and checks that the tools this script needs come with it.
select_node() {
  local required executable
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  if [ -s "$NVM_DIR/nvm.sh" ]; then
    cd "$1"
    # NVM does not support nounset in every shell path.
    set +u
    . "$NVM_DIR/nvm.sh"
    nvm use --silent
    set -u
    cd "$SCRIPT_DIR"
  fi
  required=$(tr -d '[:space:]' < "$1/.nvmrc")
  if [ "$(node --version)" != "v$required" ]; then
    log "Node $required is required. Install/select the version in .nvmrc."
    return 1
  fi
  for executable in pnpm pm2 curl; do
    if ! command -v "$executable" >/dev/null; then
      log "Missing $executable in the selected Node environment."
      return 1
    fi
  done
  return 0
}

restart_apps() {
  mkdir -p backend/logs frontend/logs
  # Close the lock descriptor for PM2: if this starts the long-lived PM2 daemon,
  # an inherited descriptor would keep the deploy lock held after this script exits.
  pm2 startOrRestart ecosystem.config.cjs --env production --update-env 9>&-
}

release_is_complete() {
  [ -d "$1/backend/dist" ] && [ -f "$1/frontend/.output/server/index.mjs" ]
}

# Restarts the deployed release when it is unhealthy. Returns 0 when the site
# is healthy (again), 1 when it is not, 2 when the release's build is missing.
ensure_healthy() {
  # An application that PM2 is restarting on its own gets a moment to return.
  if wait_healthy 3 10; then
    return 0
  fi
  if ! release_is_complete "$SCRIPT_DIR"; then
    return 2
  fi
  log "The deployed commit is unhealthy; restarting it."
  select_node "$SCRIPT_DIR" || return 1
  # The same commit starts on the same database, so no backup is needed here.
  restart_apps || return 1
  if wait_healthy 30 2; then
    log "The deployed commit is healthy again after a restart."
    return 0
  fi
  log "The deployed commit is still unhealthy after a restart. Inspect PM2 logs; run with --force to rebuild it."
  return 1
}

# Points .deploy/build at the target commit, with this checkout's .env files
# and local changes.
prepare_build_tree() {
  local top app file name
  top=$(git -C "$BUILD_DIR" rev-parse --show-toplevel 2>/dev/null || true)
  # Without its own .git, git commands in that directory would act on this checkout.
  # "clean" removes what an earlier run copied in; ignored files (node_modules) stay.
  if [ -e "$BUILD_DIR/.git" ] && [ -n "$top" ] && [ "$top" -ef "$BUILD_DIR" ] &&
     git -C "$BUILD_DIR" checkout --quiet --force --detach "$TARGET_COMMIT" &&
     git -C "$BUILD_DIR" clean -fdq; then
    :
  else
    # Missing, not a working tree of its own, or unusable (say, a lock file
    # left by a run that was killed): start it afresh.
    rm -rf "$BUILD_DIR"
    git worktree prune
    mkdir -p "$DEPLOY_DIR"
    git worktree add --quiet --force --detach "$BUILD_DIR" "$TARGET_COMMIT"
  fi

  # Secrets are linked, not copied.
  for app in backend frontend; do
    find "$BUILD_DIR/$app" -maxdepth 1 -name '.env*' -type l -delete
    for file in "$SCRIPT_DIR/$app"/.env*; do
      name=${file##*/}
      if [ -f "$file" ] && [ ! -e "$BUILD_DIR/$app/$name" ]; then
        ln -s "$file" "$BUILD_DIR/$app/$name"
      fi
    done
  done

  # Production-specific changes in the checkout are built too, as they were
  # when the build ran in place: edits to tracked files, and untracked files
  # in the application directories that Git does not ignore.
  if ! git diff --quiet HEAD; then
    log "Local changes to tracked files are part of the build:"
    git diff --stat HEAD
    if ! git diff --binary HEAD | git -C "$BUILD_DIR" apply --whitespace=nowarn; then
      log "The local changes do not apply to $TARGET_COMMIT. Resolve them in the checkout."
      exit 1
    fi
  fi
  while IFS= read -r -d '' file; do
    file=${file%/}   # Git lists an untracked nested repository as "dir/"
    case "${file##*/}" in
      # Never duplicate a database copy; ops/backup-db.sh expires the original.
      *.db | *.db.* | *.sqlite | *.sqlite.* | *.sql.gz) continue ;;
    esac
    # Already there: an .env file linked above.
    if [ -e "$BUILD_DIR/$file" ] || [ -L "$BUILD_DIR/$file" ]; then
      continue
    fi
    log "Local file is part of the build: $file"
    mkdir -p "$BUILD_DIR/$(dirname "$file")"
    cp -a "$file" "$BUILD_DIR/$file"
  done < <(git ls-files -z --others --exclude-standard -- backend frontend)
}

build_failed() {
  log "$1 (attempt $BUILD_ATTEMPT of $MAX_BUILD_ATTEMPTS for this commit). The running site is unchanged."
  exit 1
}

# Takes the pre-deploy database backup. Returns 1 unless a backup was written.
backup_database() {
  local output status attempt
  if [ "${DEPLOY_SKIP_BACKUP:-0}" = 1 ]; then
    log "Skipping the database backup (DEPLOY_SKIP_BACKUP=1)."
    return 0
  fi
  for attempt in 1 2 3; do
    status=0
    output=$("$SCRIPT_DIR/ops/backup-db.sh" pre-deploy 2>&1 9>&-) || status=$?
    if [ -n "$output" ]; then
      printf '%s\n' "$output"
    fi
    # The script also exits 0 without a backup when another backup is running.
    if [ "$status" -eq 0 ] && grep -q 'Backup written' <<<"$output"; then
      return 0
    fi
    if [ "$status" -eq 3 ] && [ -z "$LAST_DEPLOYED" ]; then
      log "No database yet (first deployment); nothing to back up."
      return 0
    fi
    if [ "$status" -ne 0 ] || [ "$attempt" -eq 3 ]; then
      return 1
    fi
    sleep 20
  done
  return 1
}

# write_file <path> <line>...: replaces the file in one step.
write_file() {
  local path=$1
  shift
  printf '%s\n' "$@" > "$path.tmp" && mv "$path.tmp" "$path"
}

# Moves the new builds into place; the builds they replace go to
# .deploy/previous. "mv -T" never moves a directory into an existing one.
swap_in() {
  local name slot
  # Renamed before it is deleted, so that .deploy/previous is never half a build.
  rm -rf "$DEPLOY_DIR/previous.old" || return 1
  if [ -e "$PREVIOUS_DIR" ]; then
    mv -T "$PREVIOUS_DIR" "$DEPLOY_DIR/previous.old" || return 1
  fi
  rm -rf "$DEPLOY_DIR/previous.old" || return 1
  mkdir -p "$PREVIOUS_DIR" || return 1
  # From here on .deploy/previous holds what this release replaced.
  write_file "$RELEASING" "$PREVIOUS_COMMIT" swapping "$TARGET_COMMIT" || return 1
  SWAPPING=1
  for name in "${RELEASE_DIRS[@]}"; do
    slot=${name//\//-}
    if [ -e "$SCRIPT_DIR/$name" ]; then
      mv -T "$SCRIPT_DIR/$name" "$PREVIOUS_DIR/$slot" || return 1
    else
      : > "$PREVIOUS_DIR/$slot.none" || return 1
    fi
    mv -T "$BUILD_DIR/$name" "$SCRIPT_DIR/$name" || return 1
  done
}

# Undoes what a release changed in the checkout, as far as it got: in this run,
# or in an earlier run that was killed (see the "releasing" file in main).
# Every step is attempted even if an earlier one fails.
roll_back() {
  local name slot restored=0 missing=0
  if [ "$SWAPPING" -eq 1 ] && [ ! -d "$PREVIOUS_DIR" ]; then
    log "The previous builds in $PREVIOUS_DIR are gone; the builds in place stay."
    missing=1
  elif [ "$SWAPPING" -eq 1 ]; then
    for name in "${RELEASE_DIRS[@]}"; do
      slot=${name//\//-}
      if [ -e "$PREVIOUS_DIR/$slot" ]; then
        # The failed build goes back to the build tree, where it can be inspected.
        rm -rf "${BUILD_DIR:?}/$name" || true
        if [ -e "$SCRIPT_DIR/$name" ] && ! mv -T "$SCRIPT_DIR/$name" "$BUILD_DIR/$name"; then
          rm -rf "${SCRIPT_DIR:?}/$name" || true
        fi
        if mv -T "$PREVIOUS_DIR/$slot" "$SCRIPT_DIR/$name"; then
          restored=1
        else
          missing=1
          log "Could not put the previous $name back."
        fi
      elif [ -e "$PREVIOUS_DIR/$slot.none" ]; then
        log "There was no $name before this release; the new one stays."
        missing=1
      fi
      # Neither: this directory was not swapped yet and still holds the previous build.
    done
  fi
  # The checkout follows the builds: it stays on the new commit if one of them could not be put back.
  if [ "$MERGED" -eq 1 ] && [ "$missing" -eq 0 ] && [ "$(git rev-parse HEAD)" != "$PREVIOUS_COMMIT" ]; then
    # --keep leaves local changes in the checkout alone.
    git reset --quiet --keep "$PREVIOUS_COMMIT" || log "Could not return the checkout to $PREVIOUS_COMMIT."
    select_node "$SCRIPT_DIR" || true
    pnpm install --frozen-lockfile --prefer-offline || log "Could not reinstall the previous dependencies."
  else
    select_node "$SCRIPT_DIR" || true
  fi
  if [ "$RESTARTED" -eq 0 ]; then
    log "The running site was not restarted and keeps serving commit $PREVIOUS_COMMIT."
  elif [ "$restored" -eq 0 ] && [ "$missing" -eq 1 ]; then
    log "There is no previous build to return to. Inspect PM2 logs."
  else
    # Also when nothing had to be put back: an earlier run may have been killed
    # after it restored the builds and before it restarted the applications.
    log "Rolling back to the previous build (commit $PREVIOUS_COMMIT)..."
    restart_apps || log "PM2 could not restart the previous build."
    if wait_healthy 30 2; then
      log "Rolled back: the previous build is serving again."
    else
      log "The previous build is unhealthy too. Inspect PM2 logs."
    fi
    log "If the failed release changed the database, restore the pre-deploy backup (README.md, Backups)."
  fi
  rm -f "$RELEASING" || true
}

# For failures once the checkout is being changed: undo, and leave this commit
# alone until a new commit or --force.
release_failed() {
  log "$1"
  write_file "$STATE_DIR/failed-commit" "$TARGET_COMMIT" || log "Could not record the failed commit."
  roll_back
  log "Deployment of $TARGET_COMMIT failed and is not tried again. Push a fix or run with --force."
  exit 1
}

main() {
  SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
  cd "$SCRIPT_DIR"
  STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/paginita"
  mkdir -p "$STATE_DIR"
  chmod 700 "$STATE_DIR"
  DEPLOY_DIR="$SCRIPT_DIR/.deploy"
  BUILD_DIR="$DEPLOY_DIR/build"
  PREVIOUS_DIR="$DEPLOY_DIR/previous"
  BUILT_STAMP="$DEPLOY_DIR/built-commit"
  # Exists while a release is changing the checkout. Lines: the commit to
  # return to; "merging", or "swapping" once the builds are being replaced;
  # the commit being released.
  RELEASING="$DEPLOY_DIR/releasing"
  MAX_BUILD_ATTEMPTS="${DEPLOY_BUILD_ATTEMPTS:-3}"
  PREVIOUS_COMMIT=''
  MERGED=0
  SWAPPING=0
  RESTARTED=0

  FORCE_DEPLOY=0
  WAIT_FOR_LOCK=0
  local arg
  for arg in "$@"; do
    case "$arg" in
      --force) FORCE_DEPLOY=1 ;;
      --wait) WAIT_FOR_LOCK=1 ;;
      *) log "Unknown argument: $arg"; exit 1 ;;
    esac
  done
  if ! [[ "$MAX_BUILD_ATTEMPTS" =~ ^[1-9][0-9]*$ ]]; then
    log "Invalid DEPLOY_BUILD_ATTEMPTS: $MAX_BUILD_ATTEMPTS"
    exit 1
  fi

  # Only one deployment runs at a time. The kernel releases this lock when the
  # process exits, including after failures. Cron runs skip when it is held;
  # --wait (on-demand runs) queue behind the running deployment instead.
  exec 9>"$STATE_DIR/deploy.lock"
  if ! flock -n 9; then
    if [ "$WAIT_FOR_LOCK" -eq 0 ]; then
      log "Another deployment is running. Exiting."
      exit 0
    fi
    LOCK_WAIT_SECONDS="${DEPLOY_LOCK_WAIT_SECONDS:-1800}"
    log "Another deployment is running; waiting up to ${LOCK_WAIT_SECONDS}s for it to finish..."
    if ! flock -w "$LOCK_WAIT_SECONDS" 9; then
      log "Timed out waiting for the running deployment. Exiting."
      exit 1
    fi
  fi
  # For errors no step below handles itself. -E carries the trap into
  # functions; it stays quiet in subshells, whose output may be captured.
  trap 'if [ "$BASHPID" = "$$" ]; then log "Deployment failed at line $LINENO; the next run will retry."; fi' ERR
  if [ -n "${DEPLOY_TRIGGER:-}" ]; then
    log "Deployment requested (${DEPLOY_TRIGGER}$([ "$FORCE_DEPLOY" -eq 1 ] && echo ', forced'))."
  fi

  # A run that was killed in the middle of a release (reboot, out of memory)
  # left the checkout half-way. Return to the release it was replacing first.
  if [ -f "$RELEASING" ]; then
    local stage='' interrupted=''
    { read -r PREVIOUS_COMMIT && read -r stage && read -r interrupted; } < "$RELEASING" || true
    if git cat-file -e "${PREVIOUS_COMMIT:-none}^{commit}" 2>/dev/null &&
       git merge-base --is-ancestor "$PREVIOUS_COMMIT" HEAD; then
      log "An earlier run stopped in the middle of a release; returning to commit $PREVIOUS_COMMIT first."
      MERGED=1
      if [ "$stage" = swapping ]; then
        SWAPPING=1
        RESTARTED=1
      fi
      roll_back
      MERGED=0
      SWAPPING=0
      RESTARTED=0
      # A release that takes this script down with it when it starts (out of
      # memory, a reboot) gets one more try, not one every run.
      if [ "$stage" = swapping ] && [ -n "$interrupted" ]; then
        if [ "$(cat "$STATE_DIR/interrupted-commit" 2>/dev/null || true)" = "$interrupted" ]; then
          log "The release of $interrupted was interrupted twice."
          write_file "$STATE_DIR/failed-commit" "$interrupted" || log "Could not record the failed commit."
        else
          write_file "$STATE_DIR/interrupted-commit" "$interrupted" || true
        fi
      fi
    else
      # Someone repaired the checkout by hand since; that wins.
      log "Ignoring $RELEASING: the checkout is no longer where that release left it."
      rm -f "$RELEASING"
    fi
  fi

  log "Checking for remote changes..."
  # Without the remote, the health check of what is deployed still runs.
  git fetch origin || log "Fetching failed; continuing with what was fetched last."
  UPSTREAM=$(git rev-parse --abbrev-ref '@{u}')
  TARGET_COMMIT=$(git rev-parse "$UPSTREAM")
  LAST_DEPLOYED=$(cat "$STATE_DIR/deployed-commit" 2>/dev/null || true)
  FAILED_COMMIT=$(cat "$STATE_DIR/failed-commit" 2>/dev/null || true)
  ATTEMPTS_COMMIT=''
  ATTEMPTS=0
  if [ -f "$STATE_DIR/build-attempts" ]; then
    read -r ATTEMPTS_COMMIT ATTEMPTS < "$STATE_DIR/build-attempts" || true
  fi
  if [ "$ATTEMPTS_COMMIT" != "$TARGET_COMMIT" ] || ! [[ "$ATTEMPTS" =~ ^[0-9]+$ ]]; then
    ATTEMPTS=0
  fi

  if [ "$FORCE_DEPLOY" -eq 0 ]; then
    local status=0
    if [ "$TARGET_COMMIT" = "$LAST_DEPLOYED" ]; then
      if healthy; then
        log "Commit $TARGET_COMMIT is already deployed and healthy."
        exit 0
      fi
      ensure_healthy || status=$?
      if [ "$status" -eq 0 ]; then
        log "Commit $TARGET_COMMIT is already deployed and healthy."
        exit 0
      elif [ "$status" -ne 2 ]; then
        exit 1
      fi
      if [ "$ATTEMPTS" -ge "$MAX_BUILD_ATTEMPTS" ]; then
        log "The deployed commit is unhealthy, its build is missing and building it again failed. Run with --force."
        exit 1
      fi
      log "The deployed commit is unhealthy and its build is missing; building it again."
    elif [ "$TARGET_COMMIT" = "$FAILED_COMMIT" ] || [ "$ATTEMPTS" -ge "$MAX_BUILD_ATTEMPTS" ]; then
      log "Commit $TARGET_COMMIT failed to deploy and is not tried again. Push a fix or run with --force."
      # Still look after the release that is running.
      if [ -n "$LAST_DEPLOYED" ] && ! healthy; then
        ensure_healthy || true
      fi
      exit 1
    fi
  else
    ATTEMPTS=0
    rm -f "$STATE_DIR/interrupted-commit"
  fi

  # Stop before building anything when the checkout could not take the commit.
  PREVIOUS_COMMIT=$(git rev-parse HEAD)
  if ! git merge-base --is-ancestor "$PREVIOUS_COMMIT" "$TARGET_COMMIT"; then
    log "The checkout has commits that are not in $UPSTREAM; it cannot be fast-forwarded."
    exit 1
  fi
  # A dry run of the fast-forward: it fails when the commit changes a file that
  # was edited here, or adds a file that exists here untracked.
  git update-index -q --refresh || true
  if ! git read-tree -n -m -u HEAD "$TARGET_COMMIT"; then
    log "Local changes in the checkout are in the way of $TARGET_COMMIT. Resolve them in the checkout."
    exit 1
  fi

  prepare_build_tree
  select_node "$BUILD_DIR" || exit 1

  if [ "$FORCE_DEPLOY" -eq 0 ] && [ "$(cat "$BUILT_STAMP" 2>/dev/null || true)" = "$TARGET_COMMIT" ] &&
     release_is_complete "$BUILD_DIR"; then
    log "Using the build of $TARGET_COMMIT that an earlier run finished."
  else
    rm -f "$BUILT_STAMP" "$STATE_DIR/failed-commit"
    log "Installing locked dependencies with $(node --version)..."
    # Not counted as a build attempt: a registry that is down for a while is no reason to give up.
    if ! (cd "$BUILD_DIR" && pnpm install --frozen-lockfile); then
      log "Installing dependencies failed. The running site is unchanged; the next run will retry."
      exit 1
    fi
    BUILD_ATTEMPT=$((ATTEMPTS + 1))
    write_file "$STATE_DIR/build-attempts" "$TARGET_COMMIT $BUILD_ATTEMPT"
    log "Building backend and frontend..."
    if ! (cd "$BUILD_DIR" && NODE_OPTIONS="${DEPLOY_NODE_OPTIONS:---max-old-space-size=3072}" pnpm -r --workspace-concurrency=1 build); then
      build_failed "The build failed"
    fi
    if ! release_is_complete "$BUILD_DIR"; then
      build_failed "The build did not produce backend/dist and frontend/.output"
    fi
    write_file "$BUILT_STAMP" "$TARGET_COMMIT"
    rm -f "$STATE_DIR/build-attempts"
  fi

  # Strapi alters the database to match the new code when it starts, dropping
  # columns and tables the code no longer has. Nothing is restarted without a backup.
  log "Backing up the database..."
  if ! backup_database; then
    log "The database backup failed; nothing was changed. The next run will retry."
    exit 1
  fi

  log "Updating the checkout to $TARGET_COMMIT..."
  write_file "$RELEASING" "$PREVIOUS_COMMIT" merging "$TARGET_COMMIT"
  MERGED=1
  # Do not create merge commits or discard production-specific working-tree changes.
  if ! git merge --ff-only "$TARGET_COMMIT"; then
    release_failed "The checkout could not be fast-forwarded."
  fi
  # The store already has every package from the build above.
  if ! pnpm install --frozen-lockfile --prefer-offline; then
    release_failed "Installing dependencies in the checkout failed."
  fi
  rm -f "$BUILT_STAMP"
  if ! swap_in; then
    release_failed "The new build could not be moved into place."
  fi

  log "Restarting production processes..."
  RESTARTED=1
  if ! restart_apps; then
    release_failed "PM2 could not restart the applications."
  fi

  log "Checking application health..."
  if ! wait_healthy 30 2; then
    release_failed "Application health checks failed."
  fi
  # The release is live and healthy from here on. The marker goes first: were
  # the run killed now, the next run would deploy this commit again rather
  # than roll a healthy release back, or take a rolled-back checkout for it.
  rm -f "$RELEASING"
  pm2 save 9>&- || log "pm2 save failed; run it by hand so the applications return after a reboot."
  write_file "$STATE_DIR/deployed-commit" "$TARGET_COMMIT"
  rm -f "$STATE_DIR/failed-commit" "$STATE_DIR/build-attempts" "$STATE_DIR/interrupted-commit"
  log "Successfully deployed $TARGET_COMMIT."
}

# Git replaces this file during a deployment. Bash has read all of main by now
# and, with exit on the same line, reads nothing after it.
main "$@"; exit
