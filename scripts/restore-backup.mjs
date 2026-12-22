#!/usr/bin/env node
/**
 * scripts/restore-backup.mjs — restore kanban board data from a periodic
 * backup snapshot (ENH-02, v2.5.5 restore-runbook tooling).
 *
 * Usage:
 *   node scripts/restore-backup.mjs <backup-dir> --into <data-dir> [--default-into <dir>] [--git-into <dir>] [--dry-run]
 *
 * <backup-dir> is a timestamped snapshot directory produced by the periodic
 * backup engine (under <data-dir>/backups/, e.g.
 * /data/backups/2026-09-24T10-00-00-000Z). An off-volume copy of that folder
 * (or a tar of it) is what the runbook tells you to keep outside the volume.
 *
 * The script verifies the snapshot looks like a real backup before touching the
 * target: it must hold a non-empty file in at least one of the board's storage
 * places (a base file, a journal, tasks/, archive/, trash/, settings, spill/ or
 * git cards). A journal without a base file is a complete project. Unknown or
 * incomplete arguments are refused before anything is touched.
 *
 * Stop the service first. The script cannot tell whether a server is running,
 * and a running one can overwrite the restored files from its own memory.
 *
 * In-place restores: live board data already in the target is moved, never
 * deleted, to `<data-dir>/backups/.pre-restore-<timestamp>/` (`data/`,
 * `default/` and `git/` for the three targets) before anything is copied.
 * Otherwise a newer base file would make the server ignore the restored
 * journal, and a leftover journal would replay newer changes over a restored
 * base. Backup rotation never removes that folder. `.secrets/`, the data dir's
 * own `backups/`, the `.git` of a --git-into target and files that are not board
 * data stay where they are. A `.git` that the snapshot itself holds (git root at
 * or inside the data dir) replaces the live one, which is moved aside too.
 * --dry-run lists the moves without making them. A copy that fails halfway is
 * not rolled back: the previous files stay in the set-aside folder.
 *
 * Snapshots carry a `backup-manifest.json` describing where the default
 * project's files (live file, journal, archive, trash, settings) came from.
 * When that directory differs from the data dir (KANBAN_DATA_FILE outside
 * KANBAN_DATA_DIR, or the no-env layout), pass `--default-into <dir>` (the
 * directory of KANBAN_DATA_FILE) to put those files back there. That directory
 * may be shared: only the default project's own files and the project files in
 * its `archive/` and `trash/` are moved aside. Without the option
 * everything is copied into --into as before and a notice is printed.
 *
 * When the git backend's root lies outside the data dir, the snapshot keeps
 * its card folders, archive, trash and settings (not `.git` — history lives
 * in git) under `git-root/`, recorded as `git` in the manifest. Pass
 * `--git-into <dir>` (the KANBAN_GIT_DIR) to restore them there; without it
 * they are not copied and a notice is printed.
 *
 * Examples:
 *   node scripts/restore-backup.mjs /mnt/restore/2026-09-24T10-00-00-000Z --into /data
 *   node scripts/restore-backup.mjs /mnt/restore/2026-09-24T10-00-00-000Z --dry-run
 */
import {
  cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

const MANIFEST = 'backup-manifest.json';

const USAGE = 'usage: node scripts/restore-backup.mjs <backup-dir> --into <data-dir> [--default-into <dir>] [--git-into <dir>] [--dry-run]';

function fail(msg) {
  console.error(`restore-backup: ${msg}`);
  process.exit(2);
}

/** Strict: a mistyped option (`--dryrun`) must never turn into a real restore. */
function readArgs() {
  let parsed;
  try {
    parsed = parseArgs({
      args: process.argv.slice(2),
      allowPositionals: true,
      tokens: true,
      options: {
        into: { type: 'string' },
        'default-into': { type: 'string' },
        'git-into': { type: 'string' },
        'dry-run': { type: 'boolean' },
      },
    });
  } catch (err) {
    fail(`${err.message}\n${USAGE}`);
  }
  const { values, positionals, tokens } = parsed;
  if (positionals.length !== 1 || !positionals[0]) fail(`exactly one <backup-dir> is needed\n${USAGE}`);
  const names = tokens.filter((t) => t.kind === 'option').map((t) => t.name);
  for (const name of names) {
    if (values[name] === '') fail(`--${name} needs a directory\n${USAGE}`);
    if (names.filter((n) => n === name).length > 1) fail(`--${name} is given more than once\n${USAGE}`);
  }
  return { ...values, src: positionals[0] };
}

const options = readArgs();
const dryRun = options['dry-run'] === true;
const intoArg = options.into;
const defaultIntoArg = options['default-into'];
const gitIntoArg = options['git-into'];
const srcArg = options.src;

/**
 * Absolute path with symlinks resolved, as far as the path exists. The native
 * call also returns the letter case on disk, so that two spellings of one
 * directory compare equal on a case-insensitive filesystem.
 */
function canonical(p) {
  const abs = resolve(p);
  if (existsSync(abs)) return realpathSync.native(abs);
  const parent = dirname(abs);
  return parent === abs ? abs : join(canonical(parent), basename(abs));
}
/** True when `p` is `dir` or lies inside it. */
const within = (p, dir) => p === dir || p.startsWith(dir.endsWith(sep) ? dir : dir + sep);

const src = canonical(srcArg);
const dest = intoArg
  ? canonical(intoArg)
  : process.env.KANBAN_DATA_DIR
    ? canonical(process.env.KANBAN_DATA_DIR)
    : null;
if (!dest) fail('--into <data-dir> is required (or set KANBAN_DATA_DIR)');

if (!existsSync(src) || !statSync(src).isDirectory()) fail(`snapshot directory not found: ${src}`);

// Snapshots written before the manifest existed have none; they restore
// exactly as before.
let manifest = null;
if (existsSync(join(src, MANIFEST))) {
  try {
    manifest = JSON.parse(readFileSync(join(src, MANIFEST), 'utf-8'));
  } catch (err) {
    fail(`unreadable ${MANIFEST}: ${err.message}`);
  }
}
/**
 * A manifest path is used only if it is a plain relative path: no absolute
 * path, no `..` segment, and it resolves strictly inside every directory it
 * will be joined to. Anything else refuses the restore.
 */
function checkRelative(rel, what, ...bases) {
  const ok = typeof rel === 'string' && rel !== '' && !isAbsolute(rel)
    && !rel.split(/[\\/]/).includes('..')
    && bases.every((b) => resolve(b, rel).startsWith(resolve(b) + sep));
  if (!ok) fail(`${MANIFEST} lists an unsafe ${what} path: ${JSON.stringify(rel)} — refusing`);
  return rel;
}
const defaultDest = defaultIntoArg ? canonical(defaultIntoArg) : null;
const gitDest = gitIntoArg ? canonical(gitIntoArg) : null;
const defaultFiles = (manifest && manifest.default_project && Array.isArray(manifest.default_project.files))
  ? manifest.default_project.files.map((f) => checkRelative(
    f, 'default project file', src, ...(defaultDest ? [defaultDest] : []),
  ))
  : [];
const manifestLive = manifest && manifest.default_project && manifest.default_project.live_file;
const liveName = manifestLive
  ? checkRelative(manifestLive, 'live_file', src, dest, ...(defaultDest ? [defaultDest] : []))
  : 'tasks.json';

// Separately rooted git card tree (batch 3).
const gitSnap = (manifest && manifest.git && manifest.git.snapshot_dir !== undefined
  && existsSync(join(src, checkRelative(manifest.git.snapshot_dir, 'git snapshot', src))))
  ? join(src, manifest.git.snapshot_dir)
  : null;
if (defaultDest && !(manifest && manifest.default_project)) {
  fail(`--default-into given but the snapshot has no ${MANIFEST} that names the default project's files`);
}
if (gitDest && !gitSnap) fail('--git-into given but the snapshot holds no separate git card tree');

// Paths (inside the snapshot) that are not copied into the data dir.
const excluded = new Set([resolve(src, MANIFEST)]);
if (defaultDest) for (const rel of defaultFiles) excluded.add(resolve(src, rel));
// The git card tree never belongs in the data dir.
if (gitSnap) excluded.add(resolve(gitSnap));
// `.secrets/` (the master-unlock signing secret) is never restored, at any
// depth: snapshots made since 3.18.1 leave it out, but a 3.18.0 snapshot holds
// one, and copying it would overwrite the target's live secret. A board
// restored onto a fresh volume generates a new secret on start (every browser
// enters the master password again); an in-place restore keeps the existing one.
const SECRET_DIRS = new Set(['.secrets']);
const isSecretPath = (p) => relative(src, resolve(p)).split(sep).some((part) => SECRET_DIRS.has(part));
const keep = (p) => !excluded.has(resolve(p)) && !isSecretPath(p);

// ---------------------------------------------------------------------------
// Board storage names, relative to the directory they live in.
// ---------------------------------------------------------------------------
const DEFAULT_PROJECT_NAMES = [
  ...new Set(['tasks.json', liveName].flatMap((n) => [n, `${n}.journal.jsonl`])),
  'archive', 'trash', 'settings.json',
];
const NAMED_PROJECT_NAMES = ['tasks', 'settings', 'spill'];

// The data dir's own snapshots and set-aside folders. Only this directory is
// protected, not the name: `backups` is a valid git project id.
const backupsDir = canonical(join(dest, 'backups'));
const isBackupsDir = (p) => p === backupsDir || p === join(dest, 'backups');

const list = (dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []);
const isCard = (e) => !e.isDirectory() && !e.name.startsWith('.') && /\.ya?ml$/.test(e.name);
/** Git card storage directly under `root`: cards, settings.yml and project folders (the server's own rule). */
const gitCardNames = (root) => list(root)
  .filter((e) => isCard(e) || (e.isDirectory() && !e.name.startsWith('.') && list(join(root, e.name)).some(isCard)))
  .map((e) => e.name)
  .filter((name) => keep(join(root, name)));

/** Git archive or trash in the snapshot: only that backend keeps YAML in `<sink>/<project>/`. */
const holdsGitSinks = (root) => ['archive', 'trash'].some((sink) => list(join(root, sink))
  .some((e) => e.isDirectory() && list(join(root, sink, e.name)).some(isCard)));

/**
 * Copy filter for `<data-dir>/backups`: nothing may overwrite the snapshots and
 * set-aside folders there. Cards directly in it belong to a git project named
 * `backups` whose root is the data dir; their live files are moved aside.
 */
const spareBackups = (from, to) => {
  const inside = [backupsDir, join(dest, 'backups')].find((dir) => to !== dir && within(to, dir));
  return !inside || (dirname(to) === inside && !lstatSync(from).isDirectory() && /^[^.].*\.ya?ml$/.test(basename(to)));
};

/** True when `p` is, or holds at any depth, a file that passes `test`. */
function holds(p, test) {
  const st = lstatSync(p, { throwIfNoEntry: false });
  if (!st || isSecretPath(p)) return false;
  return st.isDirectory() ? readdirSync(p).some((name) => holds(join(p, name), test)) : test(p, st);
}
const nonEmpty = (p, st) => !st.isFile() || st.size > 0;

// Sanity: a snapshot must contain real data, not an empty rotation shell, and
// a mistyped source path must not displace the live board. A project that was
// never compacted has only a journal, so no single file is required. Card files
// count only next to a manifest: any code checkout holds some YAML.
const cardFile = (p) => /\.ya?ml$/.test(p) && !relative(src, p).split(sep).includes('.git');
const hasTasks = [liveName, 'tasks.json'].some((n) => holds(join(src, n), nonEmpty) || holds(join(src, `${n}.journal.jsonl`), nonEmpty))
  || holds(join(src, 'tasks'), nonEmpty)
  || (manifest !== null && holds(src, cardFile));
if (!hasTasks && ![...DEFAULT_PROJECT_NAMES, ...NAMED_PROJECT_NAMES].some((n) => holds(join(src, n), nonEmpty))) {
  fail(`snapshot ${src} contains no board data (no task file, journal, archive, trash, settings, spill or git cards) — refusing`);
}

// ---------------------------------------------------------------------------
// Plan: which live files have to be out of the way before the copy.
// ---------------------------------------------------------------------------
const roots = [dest, defaultDest, gitDest].filter(Boolean);
for (const root of roots) {
  if (within(root, src)) fail(`target ${root} is the snapshot directory or lies inside it — refusing`);
  if (within(root, backupsDir)) fail(`target ${root} lies inside the snapshot folder ${backupsDir} — refusing`);
}
const moves = []; // { from, label, rel }
/**
 * Plans moving `from` (inside `root`) aside. A directory that holds something
 * that must stay (`.secrets/`, `backups/`, another target) is emptied around it
 * instead, so the copy never overwrites a live file.
 */
function planMove(root, label, path) {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (!st) return;
  // The name as it is on disk: the snapshot may spell it in another letter case.
  const from = st.isSymbolicLink() ? path : realpathSync.native(path);
  if (SECRET_DIRS.has(basename(from))) return;
  if (isBackupsDir(from)) {
    // Never moved itself; only the cards of a git project with that name are.
    for (const e of list(from).filter(isCard)) planMove(root, label, join(from, e.name));
    return;
  }
  // The live history stays, unless the data dir's own copy would overwrite it.
  if (gitDest && from === join(gitDest, '.git')
    && !(within(from, dest) && existsSync(join(src, relative(dest, from))))) return;
  if (moves.some((m) => within(from, m.from))) return;
  const holdsSecret = (dir) => readdirSync(dir, { withFileTypes: true })
    .some((e) => SECRET_DIRS.has(e.name) || (e.isDirectory() && holdsSecret(join(dir, e.name))));
  if (st.isDirectory() && (roots.some((r) => within(r, from)) || holdsSecret(from))) {
    for (const name of readdirSync(from)) planMove(root, label, join(from, name));
    return;
  }
  moves.push({ from, label, rel: relative(root, from) });
}
function planRoot(root, label, names) {
  for (const name of new Set(names)) planMove(root, label, join(root, name));
}
const topLevel = (dir) => readdirSync(dir).filter((name) => holds(join(dir, name), keep));
const JOURNAL = '.journal.jsonl';
/**
 * A base file and its journal belong together under any name: a snapshot
 * without a manifest does not say what KANBAN_DATA_FILE was called.
 */
const withPartner = (name) => [name, name.endsWith(JOURNAL) && name !== JOURNAL
  ? name.slice(0, -JOURNAL.length) : `${name}${JOURNAL}`];
/**
 * The project files in `archive/` and `trash/` of a --default-into directory,
 * which may hold other people's files as well. The default project's name is
 * configurable, so they are recognised by content: `<project id>.json` with a
 * `tasks` list.
 */
const sinkFiles = (root) => ['archive', 'trash'].flatMap((sink) => list(join(root, sink))
  .filter((e) => /^[A-Za-z0-9_-]+\.json$/.test(e.name))
  .map((e) => join(sink, e.name))
  .filter((rel) => {
    try {
      return Array.isArray(JSON.parse(readFileSync(join(root, rel), 'utf-8')).tasks);
    } catch {
      return false; // not readable as a project file; the server ignores it too
    }
  }));
// The narrower targets first, so that their files keep their own label when a
// target lies inside the data dir.
if (defaultDest) {
  planRoot(defaultDest, 'default', [
    ...withPartner(liveName), 'settings.json',
    ...sinkFiles(defaultDest), ...defaultFiles,
  ]);
}
if (gitDest) {
  planRoot(gitDest, 'git', [
    // Without KANBAN_DATA_DIR the git root also holds settings/ and spill/.
    ...NAMED_PROJECT_NAMES, 'archive', 'trash', ...gitCardNames(gitDest),
    ...readdirSync(gitSnap).filter((name) => holds(join(gitSnap, name), () => true)),
  ]);
}
planRoot(dest, 'data', [
  ...NAMED_PROJECT_NAMES,
  ...(defaultDest && defaultDest !== dest ? [] : DEFAULT_PROJECT_NAMES),
  // The git root can be the data dir itself.
  ...(gitCardNames(src).length > 0 || holdsGitSinks(src) ? ['archive', 'trash', ...gitCardNames(dest)] : []),
  // Whatever else the copy would overwrite (the audit log, a nested git root).
  ...topLevel(src).flatMap(withPartner),
]);
for (const m of moves) {
  if (within(src, m.from)) fail(`the snapshot lies inside ${m.from}, which has to be moved aside — copy it elsewhere first`);
}
const aside = join(dest, 'backups', `.pre-restore-${new Date().toISOString().replace(/[:.]/g, '-')}`);
const asidePath = (m) => join(aside, m.label, m.rel);

/** Rename, or copy completely and then remove when the two sides are different filesystems. */
function move(from, to) {
  mkdirSync(dirname(to), { recursive: true });
  try {
    renameSync(from, to);
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    cpSync(from, to, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true, errorOnExist: true, force: false });
    try {
      rmSync(from, { recursive: true });
    } catch (rmErr) {
      rmErr.copied = true; // `to` is complete, `from` may no longer be
      throw rmErr;
    }
  }
}

function moveAside() {
  const done = [];
  try {
    for (const m of moves) {
      move(m.from, asidePath(m));
      done.push(m);
    }
  } catch (err) {
    let undone = !err.copied;
    for (const m of done.reverse()) {
      try {
        move(asidePath(m), m.from);
      } catch (undoErr) {
        undone = false;
        console.error(`restore-backup: could not move ${asidePath(m)} back to ${m.from}: ${undoErr.message}`);
      }
    }
    fail(`could not move the live files aside: ${err.message}; nothing was restored` +
      (undone ? ', the live files are back in place' : `; some live files may be only in ${aside}`));
  }
}

console.log(`restore-backup: snapshot ${src}`);
console.log(`restore-backup: target  ${dest}${dryRun ? ' (dry run)' : ''}`);
if (defaultDest) {
  console.log(`restore-backup: default project files -> ${defaultDest}`);
} else if (manifest && manifest.split && defaultFiles.length > 0) {
  console.log(
    `restore-backup: note: the default project's files (${defaultFiles.join(', ')}) were backed up from ` +
    `${manifest.default_project.dir}, outside the data dir; they are copied into the target as well. ` +
    'Pass --default-into <dir of KANBAN_DATA_FILE> to restore them where the server reads them.'
  );
}
if (gitDest) {
  console.log(`restore-backup: git card tree -> ${gitDest}`);
} else if (gitSnap) {
  console.log(
    `restore-backup: note: the snapshot holds the git card tree from ${manifest.git.dir} ` +
    `(${manifest.git.snapshot_dir}/); it is NOT copied into the data dir. ` +
    'Pass --git-into <KANBAN_GIT_DIR> to restore it.'
  );
}
if (!hasTasks) {
  console.log('restore-backup: note: the snapshot holds no cards; the restored board starts without any');
}
if (dryRun) {
  for (const m of moves) console.log(`  would move aside: ${m.from} -> ${asidePath(m)}`);
  for (const name of readdirSync(src)) {
    if (keep(resolve(src, name))) console.log(`  would copy: ${name}`);
    else if (SECRET_DIRS.has(name)) console.log(`  skipping: ${name}/ (signing secret, never restored)`);
  }
  if (defaultDest) for (const rel of defaultFiles) console.log(`  would copy: ${rel} -> ${join(defaultDest, rel)}`);
  if (gitDest) console.log(`  would copy: ${manifest.git.snapshot_dir}/ -> ${gitDest}`);
  console.log('restore-backup: dry run complete, nothing written');
  process.exit(0);
}

if (moves.length > 0) {
  moveAside();
  for (const m of moves) console.log(`  moved aside: ${m.from}`);
  console.log(`restore-backup: the live files that were in the way are now in ${aside}`);
  console.log('restore-backup: they are the only copy of changes made after the snapshot; delete them once the restore is verified');
}

try {
  cpSync(src, dest, { recursive: true, filter: (from, to) => keep(from) && spareBackups(from, to) });
  if (defaultDest) {
    for (const rel of defaultFiles) {
      const from = join(src, rel);
      if (!existsSync(from)) continue;
      const to = join(defaultDest, rel);
      mkdirSync(dirname(to), { recursive: true });
      cpSync(from, to);
    }
  }
  if (gitDest) {
    // The card tree only; an existing .git in the target is left untouched.
    cpSync(gitSnap, gitDest, { recursive: true, // A linked worktree's `.git` is a file, so a snapshot can hold it; never copy it over the target's own.
      filter: (from, to) => from !== join(gitSnap, '.git') && !isSecretPath(from) && spareBackups(from, to) });
  }
} catch (err) {
  fail(`copy failed, the target is incomplete and was not rolled back: ${err.message}` +
    (moves.length > 0 ? `; the previous live files are in ${aside}` : ''));
}
console.log('restore-backup: copy complete');
console.log('restore-backup: restart the service so the store reloads from the restored files');
