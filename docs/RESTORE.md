# Restore Runbook

How to recover the board's data from a snapshot if the live data is lost or corrupted.

## How backups work

When `KANBAN_BACKUP_ENABLED` is set (and not `false`/`0`), the server copies its
data directory into a sibling `backups/` folder every
`KANBAN_BACKUP_INTERVAL_MS` (default 600000 = 10 min) and keeps the newest
`KANBAN_BACKUP_KEEP` (default 10) snapshots, named
`YYYY-MM-DDTHH-MM-SS-mmmZ`. The live status is exposed on
`GET /api/health` under `backup`:

```json
{
  "backup": {
    "enabled": true,
    "running": true,
    "interval_ms": 600000,
    "keep": 10,
    "backup_root": "/data/backups",
    "backup_count": 10,
    "last_backup_at": "2026-09-24T18:10:00.123Z"
  }
}
```

**What is never in a snapshot (3.18.1):** the `.secrets/` directory, which
holds the master-password unlock signing secret
(`<data dir>/.secrets/master-unlock.json`). It is a server secret, not board
data, so it is left out of every local snapshot and every Telegram archive, and
`scripts/restore-backup.mjs` never copies one back (a snapshot or Telegram
archive made by 3.18.0 does contain it; the restore script skips it). After a
restore onto a **fresh volume** the server generates a new secret on start, so
every browser has to enter the master password again (the password itself is
unchanged; it lives in `KANBAN_MASTER_PASSWORD`). An **in-place** restore over
the existing data directory leaves that volume's secret as it was, so unlocks
keep working.

**Important:** these snapshots live on the SAME volume as the live data. They
protect against corruption and bad writes, not against volume loss. For
volume-loss protection, copy snapshots off the volume on a schedule (step 3
below).

## Daily Telegram copy (v3.17.0)

Snapshots on the volume do not survive losing the volume. Set
`KANBAN_TELEGRAM_BACKUP_ENABLED=1` (with the Telegram bot token and chat id) and
the server sends a full `.tar.gz` of the newest snapshot to that chat every day
at `KANBAN_TELEGRAM_BACKUP_HOUR` (default 03:00) in `KANBAN_TELEGRAM_BACKUP_TZ`
(default `Asia/Dubai`, i.e. Abu Dhabi time). No board data is stripped, so use a
private chat; only the `.secrets/` signing secret is left out (see above). To restore from one: download it from Telegram, `tar -xzf
kanban-backup-<date>.tar.gz`, then run `scripts/restore-backup.mjs` on the
extracted `<timestamp>/` directory exactly as in the procedure below.

## Deploy configuration

- **Render** (`render.yaml`): `KANBAN_BACKUP_ENABLED=1`,
  `KANBAN_BACKUP_INTERVAL_MS=600000`, `KANBAN_BACKUP_KEEP=10` are set on the
  web service — snapshots land in `/data/backups`.
- **Railway**: `railway.json` cannot declare environment variables, so set the
  same three variables in the dashboard (Service → Variables) yourself.

## Restore procedure

1. **Stop the service** (Railway dashboard → the service → Restart is *not*
   enough; the restore copies over the live tree, so pause traffic first).

2. **Verify the snapshot** you intend to restore:
   `GET /api/health` → confirm `backup.backup_count >= 1` and
   `backup.last_backup_at` is recent. Snapshot directories look like
   `/data/backups/2026-09-24T18-10-00-123Z/` and contain the default
   project's `tasks.json` and/or a non-empty `tasks/` directory (named
   projects). With the journal on (the default since v3.16.0), a project that
   has not been compacted yet may have only a `*.journal.jsonl` file and no
   `.json` file. That is a complete copy, and the server replays it on start,
   but only if the target has no newer `<project>.json`: journal lines apply
   only to the base file they were written against. For an in-place restore,
   move the live files aside first (step 4).

   A snapshot holds every project's storage files: the default project's live
   file, journal, `archive/<project>.json`, `trash/<project>.json` and
   `settings.json` (laid out relative to the directory of `KANBAN_DATA_FILE`),
   and the data dir's `tasks/` (named partitions with their `archive/` and
   `trash/`), `settings/` and `spill/`. A `backup-manifest.json` at the root
   records where the default project's files came from (`default_project.dir`)
   and whether that directory differs from the data dir (`split`).

   With the git backend (`KANBAN_STORAGE_BACKEND=git`) and a git root that is
   not inside `KANBAN_DATA_DIR` (a separate `KANBAN_GIT_DIR`), the snapshot
   also holds the git card tree (per-project card folders, `archive/`,
   `trash/`, `settings.yml`) under `git-root/`, recorded as `git` in the
   manifest. The `.git` directory itself is not copied: history lives in git,
   so push the repository or back it up separately.

3. **Copy the snapshot off the volume** (nightly, e.g. via cron / Railway
   cron service):

   ```bash
   # example: tar the newest snapshot to object storage or another host
   LATEST=$(ls -1d /data/backups/* | sort | tail -1)
   tar -czf "/tmp/kanban-backup-$(date +%Y%m%d).tgz" -C "$LATEST" .
   # then push /tmp/kanban-backup-*.tgz to S3 / R2 / another machine
   ```

4. **Restore** (from a host that has the snapshot and the volume mounted).

   **In place (the target already holds board data): move the live files aside
   first**, with the service stopped. The script copies over the target and
   deletes nothing, so whatever is left there mixes with the snapshot:

   - a newer `<project>.json` makes the server ignore a restored journal (it
     logs "N superseded journal line(s) ignored") and the old data remains;
   - a leftover live journal can replay newer changes over a restored
     `<project>.json`.

   ```bash
   DATA=/data   # KANBAN_DATA_DIR
   OLD="$DATA/backups/.pre-restore-$(date +%Y%m%d-%H%M%S)"
   mkdir -p "$OLD"
   for f in tasks.json tasks.json.journal.jsonl tasks archive trash settings settings.json spill; do
     if [ -e "$DATA/$f" ]; then mv "$DATA/$f" "$OLD/"; fi
   done
   ```

   Leave `.secrets/` and `backups/` where they are. If `KANBAN_DATA_FILE` lives
   in another directory or has another name, also move that file, its
   `.journal.jsonl`, and the `archive/`, `trash/` and `settings.json` beside it.
   With the git backend, also move the card folders, `archive/` and `trash/` out
   of the git root, and leave `.git`. Changes made after the snapshot now exist
   only in the moved copy; rotation never removes it, so delete it yourself
   once the restore is verified. A fresh, empty target needs none of this.

   Then run the script:

   ```bash
   node scripts/restore-backup.mjs /data/backups/2026-09-24T18-10-00-123Z --into /data
   ```

   Add `--dry-run` to list what would be copied without writing. The script
   refuses to restore from an empty or missing snapshot.

   **Known limit (seen on v3.29.3):** the script refuses any snapshot that has
   neither the default project's `tasks.json` nor a non-empty `tasks/`
   directory, whatever else it holds (`tasks.json.journal.jsonl`,
   `settings.json`, `spill/` and so on), with the message "contains neither
   tasks.json nor a non-empty tasks/ directory". A small board that uses only
   the default project and has not been compacted yet looks like this. The data
   is intact; restore it by hand, with the service stopped:

   1. Move any existing `tasks.json` and `tasks.json.journal.jsonl` out of the
      directory of `KANBAN_DATA_FILE`, with the other live files, as shown
      above. If a newer `tasks.json` stays, the server ignores the restored
      journal lines and the old data remains.
   2. Copy the snapshot's `tasks.json.journal.jsonl` into that directory, and
      its `archive/`, `trash/` and `settings.json` if present.
   3. Copy the snapshot's `settings/` and `spill/`, if present, into
      `KANBAN_DATA_DIR`. Do not copy `backup-manifest.json` or `.secrets/`.

   This limit and the in-place case above are tracked on board card
   `restore-journal-only-snapshot`.

   If `KANBAN_DATA_FILE` lives outside `KANBAN_DATA_DIR` (the manifest says
   `"split": true`, and the script prints a note), also tell the script where
   the default project belongs, so its files go back where the server reads
   them:

   ```bash
   node scripts/restore-backup.mjs /data/backups/2026-09-24T18-10-00-123Z \
     --into /data --default-into "$(dirname "$KANBAN_DATA_FILE")"
   ```

   If the manifest has a `git` entry, restore the card tree with
   `--git-into "$KANBAN_GIT_DIR"`; without it the script leaves `git-root/`
   out of the data dir and prints a note. An existing `.git` in the target is
   left as it is.

5. **Restart the service** and verify recovery:

   ```bash
   curl -s https://<your-board>/api/health
   ```

   `status` should be `ok`, `store_loaded` true, `tasks_total` matching the
   snapshot's task count, and `backup.last_backup_at` advancing on the next
   interval.

## Drill

Run a restore drill on a schedule (e.g. quarterly and after any storage-format
change): restore the newest snapshot into a scratch directory against a local
instance, then diff `GET /api/tasks` output against a pre-drill capture. Record
the drill date in this file.

- **Latest drill: 2026-12-22 (v3.29.3) — passed.** A local end-to-end drill with
  throwaway data, the first recorded since v3.16.0 turned the journal on by
  default:
  1. An instance with `KANBAN_BACKUP_ENABLED=1`,
     `KANBAN_BACKUP_INTERVAL_MS=3000`, `KANBAN_BACKUP_KEEP=3` and the reaper off
     was seeded with 10 cards in three projects (4 in `alpha`, 4 in `beta`, 2 in
     the default project): one walked to `DONE`, one claimed mid-flight with a
     log and a comment, one deleted into the trash, the rest in
     `BACKLOG`/`READY`.
  2. The backup engine wrote the snapshots (three kept, as configured). In the
     newest one `alpha` and the default project existed only as journals, with no
     `.json` file.
  3. The service was stopped (exit code 0) and that snapshot was restored with
     `scripts/restore-backup.mjs` into a fresh directory, `--dry-run` first.
  4. A second instance on the restored directory reported `store_loaded: true`
     and `tasks_total: 9` (the tenth card was in the trash, also restored).

  **Result:** the task and trash lists of all three projects were byte-identical
  to a plain restart of the original data. Against the pre-drill capture, the
  only differences were load-time defaults on cards that lacked the fields:
  `reclaim_count` as `0`, and `claim_expires_at`, `claim_lease_ms` and
  `last_progress_at` as `null`.

  **Not covered:** the git backend, `--default-into` / `--git-into`, and a
  restore from an off-volume copy onto the production volume. A separate check
  the same day found the journal-only limit described in step 4 of the restore
  procedure.

- **Earlier drill: 2026-10-19 (v3.7.3) — passed.** A real end-to-end local
  drill, not a dry run against a fixture:
  1. A local instance with `KANBAN_BACKUP_ENABLED=1`,
     `KANBAN_BACKUP_INTERVAL_MS=5000`, `KANBAN_BACKUP_KEEP=3` was seeded with 8
     cards across two projects (`alpha`, `beta`) — one walked all the way to
     `DONE`, one left claimed mid-flight with a log and a comment, the rest
     parked in `BACKLOG`/`READY`.
  2. The **backup engine itself** wrote the snapshots (three appeared,
     retention honoured at `keep=3`); `GET /api/tasks` was captured per project
     beforehand.
  3. The service was stopped, and the newest snapshot was restored with
     `scripts/restore-backup.mjs` into a **fresh** data directory — a `--dry-run`
     first, then a real copy.
  4. A second instance was started against the restored directory:
     `store_loaded: true`, `tasks_total: 8`, every card's status and owner
     intact.
  5. `GET /api/tasks` diffed against the pre-drill capture, field by field.

  **Result:** the restored board is byte-identical to a plain restart of the
  original data. The only difference from the pre-drill capture is
  `reclaim_count` appearing as `0` on cards that had never been claimed — that
  is the load-path default (today `backfillLeaseFields` in
  `server/task-identity.js`), and a plain restart of the *original* directory reproduces it exactly, so it is
  not restore damage.

  Two notes for whoever runs the next one:
  - Disable the reaper (`KANBAN_REAP_ENABLED=0`) if the drill data includes a
    card claimed mid-flight, or the lease will be reaped mid-drill and the diff
    will show a card that legitimately moved.
  - With the reaper off, `GET /api/health` reports `status: "degraded"` — the
    verify step above expects `ok`, which assumes the reaper is enabled
    (`routes/health.js`: `loaded && reaperEnabled`). That is the drill's own
    configuration showing up, not a failed restore.

  **Still untested:** a restore from an *off-volume* copy onto the production
  Railway volume. This drill ran locally, so it exercises the tooling and the
  data path but not the volume-loss scenario the warning above describes.