# Paginita Project

This project consists of a frontend and a backend application.

## Development

Use the Node version pinned in `.nvmrc` (24.21.0) and pnpm 10.12.1. Nuxt 4.6
requires Node 22.22.3+, 24.15.0+, or 26+; Node 20 and older Node 24 releases
cannot run the frontend.

From the repository root:

```bash
nvm install
nvm use
pnpm install --frozen-lockfile
```

To start both the frontend and backend services for development, use the `paginita_dev.sh` script:

```bash
./paginita_dev.sh
```

This script will:
1. Start the backend service in development mode.
2. Wait for the backend to be ready (checks if port 1337 is open).
3. Start the frontend service in development mode.

Both services will output their logs prefixed with `[BACKEND]` and `[FRONTEND]` respectively.

## Checks

- Unit tests: `cd frontend && node --test tests/*.test.mjs`, `cd backend && node --test tests/*.cjs`.
- Browser QA (accessibility, keyboard focus, screenshots) against any running
  site: see [`tools/qa/README.md`](tools/qa/README.md).
- How-tos: [adding a page block](docs/content-blocks.md),
  [changing CMS content with a script](docs/content-migrations.md).
- Security: [plugin admin routes need a login](docs/admin-plugin-routes.md)
  (read it before enabling a Strapi plugin or upgrading the email designer).

## Deployment (`deploy.sh`)

Install the Node version in `.nvmrc` before deploying. The script selects that
version through NVM and requires pnpm 10.12.1 and PM2 in its environment. Both
PM2 applications use paths relative to the repository and the selected Node
interpreter. Keep production `.env` files and database backups on the server.

Run from the repository root:

```bash
./deploy.sh
# Rebuild the current commit even if it was already deployed:
./deploy.sh --force
```

### Shipping (`ops/ship.sh`)

The usual way to release: push `main` and deploy it immediately.

```bash
git config paginita.deployRemote user@host              # once per checkout (stays local)
git config paginita.deployPath /var/www/example.com     # checkout path on the server
ops/ship.sh                                             # push main, then deploy now
ops/ship.sh --force                                     # ...and rebuild even if already deployed
```

It refuses to run off `main`, with uncommitted changes to tracked files, or
when `main` is behind `origin/main`, and stops before pushing if the deploy
target or path is not set. After pushing it runs `ops/deploy-now.sh`
and exits with the deployment's status. Cron would deploy the same commit a few
minutes later; the deployment lock keeps the two from overlapping.

### On-demand deployment (`ops/deploy-now.sh`)

From a machine with SSH access to production, trigger a deployment without
waiting for cron and follow it to completion:

```bash
ops/deploy-now.sh          # deploy if there is a new commit
ops/deploy-now.sh --force  # rebuild and restart anyway
```

The target comes from `PAGINITA_DEPLOY_REMOTE=user@host` or, when unset, from
`git config paginita.deployRemote`; the checkout path on the server from
`PAGINITA_DEPLOY_PATH` or `git config paginita.deployPath`. It refuses to run
when either is missing.

It starts `deploy.sh --wait` detached on the server, so closing the terminal or
losing the connection does not stop the build, and it waits for a running cron
deployment rather than starting a second one. Output also goes to `deploy.log`;
the exit status is `deploy.sh`'s. Per-run logs are kept for 14 days in
`~/.local/state/paginita/runs`.

The script fetches the upstream branch and updates with a fast-forward merge,
installs the root lockfile, builds each workspace in sequence, and restarts
PM2 in production mode. It checks the backend on port 1337 and frontend on
port 5000 before saving PM2 state and recording the successfully deployed commit.
A failed deployment is retried on the next run, even if Git already pulled that
commit. An unhealthy current release also triggers recovery.

State and an atomic deployment lock live in
`${XDG_STATE_HOME:-$HOME/.local/state}/paginita`. Only one deployment runs at a
time: a run that finds the lock held exits (cron), or with `--wait` queues behind
the running deployment for up to `DEPLOY_LOCK_WAIT_SECONDS` (default 1800).
Set `DEPLOY_NODE_OPTIONS` to
adjust the default 3072 MB build heap limit. PM2 restarts an application if it
exceeds 512 MB.

For example, for a checkout at `/var/www/example.com` run by the user `deploy`,
create the durable log directory and add to that user's crontab:

```bash
mkdir -p /home/deploy/.local/state/paginita
```

```cron
*/5 * * * * /var/www/example.com/deploy.sh >> /home/deploy/.local/state/paginita/deploy.log 2>&1
```

The cron command must match the actual checkout path. Log redirection must
point to an existing directory; `/tmp` directories may disappear after reboot.

## Search engine notification (`ops/indexnow.sh`)

Set `NUXT_INDEXNOW_KEY` in `frontend/.env` (8-128 letters, digits or dashes, e.g. `openssl rand -hex 16`) and redeploy; the site then serves the key at `/indexnow-key.txt`. After content changes, tell IndexNow engines (Bing, which also feeds ChatGPT search and Copilot, plus Yandex, Seznam and Naver):

```bash
ops/indexnow.sh https://example.com                       # every URL in sitemap.xml
ops/indexnow.sh https://example.com https://example.com/about   # specific pages
```

Google does not use IndexNow; submit the sitemap and request indexing in Google Search Console.

## Backups (`ops/backup-db.sh`)

The script copies the SQLite database with SQLite's online backup API, checks
the copy's integrity, gzips it, and archives `backend/public/uploads`. Output
goes to `~/backups/paginita` (`PAGINITA_BACKUP_DIR`), and files older than 14 days
(`PAGINITA_BACKUP_KEEP_DAYS`) are deleted. Each run also deletes any other database
copy older than 30 days (`PAGINITA_COPY_MAX_DAYS`): ad-hoc snapshots in
`~/.local/state/paginita/backups`, `data.db.*` copies next to the live database, and
stray `*.db` files in the repo root. Keep the 14-day window well under the contact
retention period so deleted records don't live on in backups.

```cron
30 3 * * * /var/www/example.com/ops/backup-db.sh >> /home/deploy/.local/state/paginita/backup.log 2>&1
```

To restore, stop the backend, replace `backend/.tmp/data.db` with the
decompressed file (`gunzip -c paginita-…db.gz > data.db`), extract the uploads
archive into `backend/public`, and start the backend again.

### Off-server copies (`ops/pull-backups.sh`)

Run on a workstation with SSH access to production. It pulls new backups into
`~/backups/paginita` (`PAGINITA_BACKUP_LOCAL_DIR`; never mirroring deletions, so a wiped server
can't erase local copies), checks the newest database copy, keeps 30 days
locally, and exits non-zero if the newest backup is over 48 hours old.

To run it daily as a systemd user timer (catches up after the machine was off):

```bash
mkdir -p ~/.config/systemd/user && cp ops/systemd/paginita-backup-pull.* ~/.config/systemd/user/ && systemctl --user daemon-reload && systemctl --user enable --now paginita-backup-pull.timer
```

The service path assumes the checkout is at `~/projects/paginita`, and it reads
its settings (at least `PAGINITA_BACKUP_REMOTE`) from
`~/.config/paginita/backup-pull.env`.

Give the pulling machine its own key and restrict it, in the server's
`~/.ssh/authorized_keys` (here for the user `deploy`), to read-only rsync of the
backup folder:

```text
command="/usr/bin/rrsync -ro /home/deploy/backups/paginita",restrict ssh-ed25519 AAAA… paginita-backup-pull
```

On the pulling machine, `~/.config/paginita/backup-pull.env` (read by the service) sets
`PAGINITA_BACKUP_REMOTE=deploy@your-server`, `PAGINITA_BACKUP_SSH_KEY`, `PAGINITA_BACKUP_REMOTE_DIR=.` (rrsync already
roots the path at the backup folder) and, optionally, `PAGINITA_BACKUP_LOCAL_DIR`. Enable lingering
(`sudo loginctl enable-linger "$USER"`) so the timer runs without a login session.
