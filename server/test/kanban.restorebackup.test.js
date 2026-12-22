/**
 * scripts/restore-backup.mjs: which snapshots it accepts, and in-place restores.
 *
 * A project that was never compacted exists only as a journal, so a snapshot
 * without any base file is complete. An in-place restore must leave the board
 * exactly as the snapshot has it: whatever live board data is in the way (a
 * newer base, a leftover journal, sinks, later projects) is moved aside, never
 * deleted and never mixed in.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, readFile, writeFile, mkdir, symlink, chmod } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import * as store from '../store.js';
import { JsonStorage, GitYamlStorage } from '../storage.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
// The override lets the same tests be run against another copy of the script.
const RESTORE_SCRIPT = process.env.RESTORE_SCRIPT_UNDER_TEST
  || path.join(__dirname, '..', '..', 'scripts', 'restore-backup.mjs');
const SERVER = path.join(__dirname, '..', 'server.js');

const savedEnv = {};
let tmpRoot;
let seq = 0;

before(async () => {
  for (const k of Object.keys(process.env).filter((n) => n.startsWith('KANBAN_'))) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
  tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'kanban-restore-'));
  useDirs(path.join(tmpRoot, 'unused'));
});

after(async () => {
  store.setStorage(null);
  for (const k of Object.keys(process.env).filter((n) => n.startsWith('KANBAN_'))) delete process.env[k];
  Object.assign(process.env, savedEnv);
  await rm(tmpRoot, { recursive: true, force: true });
});

function useDirs(dataDir, dataFile = path.join(dataDir, 'tasks.json')) {
  process.env.KANBAN_DATA_DIR = dataDir;
  process.env.KANBAN_DATA_FILE = dataFile;
}

async function freshDir(label) {
  const dir = path.join(tmpRoot, `${label}-${++seq}`);
  await mkdir(dir, { recursive: true });
  return dir;
}

const card = (id, title, project = 'default') => ({
  id, title, project, status: 'BACKLOG', round: 1, version: 1, priority: 'P2',
  created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z',
  logs: [], comments: [], depends_on: [],
});
const defaultStore = (file) => new JsonStorage(file, { isDefault: true });
const namedStore = (dataDir, project) => new JsonStorage(path.join(dataDir, 'tasks', `${project}.json`), { project });
const titles = async (storage) => (await storage.load()).map((t) => t.title).sort();
const put = async (file, content) => {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
};
const restore = (...args) => execFileAsync(process.execPath, [RESTORE_SCRIPT, ...args]);

/** Every file under `dir` with its content, as { relative path: text }. */
async function tree(dir, prefix = '') {
  const out = {};
  for (const e of await readdir(path.join(dir, prefix), { withFileTypes: true })) {
    const rel = path.join(prefix, e.name);
    if (e.isDirectory()) Object.assign(out, await tree(dir, rel));
    else out[rel] = await readFile(path.join(dir, rel), 'utf-8');
  }
  return out;
}

/** The single set-aside folder of a restore into `into`, or null. */
async function asideOf(into) {
  const root = path.join(into, 'backups');
  const names = existsSync(root) ? (await readdir(root)).filter((n) => n.startsWith('.pre-restore-')) : [];
  assert.ok(names.length <= 1, `one set-aside folder, got ${names}`);
  return names.length ? path.join(root, names[0]) : null;
}

describe('restore-backup accepts every snapshot that holds board data', () => {
  it('a snapshot with only the default project\'s journal', async () => {
    const data = await freshDir('journal-only');
    useDirs(data);
    const live = defaultStore(path.join(data, 'tasks.json'));
    await live.saveTask(card('a', 'from the journal'), []);
    assert.equal(existsSync(path.join(data, 'tasks.json')), false, 'no base file yet');
    const snap = await store.runBackupNow();

    const into = await freshDir('into');
    await restore(snap, '--into', into);
    assert.deepEqual(await titles(defaultStore(path.join(into, 'tasks.json'))), ['from the journal']);
    assert.equal(await asideOf(into), null, 'a fresh target has nothing to move aside');
  });

  it('the same without a manifest, and with a custom live file name', async () => {
    const snap = await freshDir('snap');
    const line = JSON.stringify({ op: 'upsert', id: 'a', task: card('a', 'x'), generation: 0 }) + '\n';
    await put(path.join(snap, 'tasks.json.journal.jsonl'), line);
    await restore(snap, '--into', await freshDir('into'));

    const data = await freshDir('custom');
    useDirs(data, path.join(data, 'board.json'));
    await defaultStore(path.join(data, 'board.json')).saveTask(card('a', 'custom'), []);
    const into = await freshDir('into');
    await restore(await store.runBackupNow(), '--into', into);
    assert.deepEqual(await titles(defaultStore(path.join(into, 'board.json'))), ['custom']);
  });

  it('never overwrites the `.git` file of a linked-worktree target', async () => {
    const snap = await freshDir('snap');
    await put(path.join(snap, 'git-root', '.git'), 'gitdir: /somewhere/else\n');
    await put(path.join(snap, 'git-root', 'atlas', 'b.yml'), 'id: b\n');
    await put(path.join(snap, 'backup-manifest.json'), JSON.stringify({ git: { snapshot_dir: 'git-root', dir: '/cards' } }));
    const cards = await freshDir('cards');
    await put(path.join(cards, '.git'), 'gitdir: /my/own\n');
    await restore(snap, '--into', await freshDir('into'), '--git-into', cards);
    assert.equal(await readFile(path.join(cards, '.git'), 'utf8'), 'gitdir: /my/own\n');
    assert.ok(existsSync(path.join(cards, 'atlas', 'b.yml')));
  });

  it('a snapshot with only settings and spill files', async () => {
    const snap = await freshDir('snap');
    await put(path.join(snap, 'settings.json'), '{"wip":3}');
    await put(path.join(snap, 'spill', 'default', 'a.jsonl'), '{}\n');
    const into = await freshDir('into');
    const { stdout } = await restore(snap, '--into', into);
    assert.deepEqual(Object.keys(await tree(into)).sort(), ['settings.json', path.join('spill', 'default', 'a.jsonl')]);
    assert.match(stdout, /no cards/);
  });

  it('a snapshot with only a git card tree inside the data dir', async () => {
    const data = await freshDir('cards-inside');
    useDirs(data);
    await put(path.join(data, 'cards', 'atlas', 'b.yml'), 'id: b\n');
    const into = await freshDir('into');
    await restore(await store.runBackupNow(), '--into', into);
    assert.ok(existsSync(path.join(into, 'cards', 'atlas', 'b.yml')));
  });

  it('still refuses an empty shell or a directory that is not a snapshot, and moves nothing', async () => {
    const into = await freshDir('into');
    await put(path.join(into, 'tasks.json'), '{"tasks":[]}');
    const before = await tree(into);
    const empty = await freshDir('empty');
    const shell = await freshDir('shell');
    await put(path.join(shell, 'backup-manifest.json'), '{"format":1}');
    await mkdir(path.join(shell, 'tasks'));
    await put(path.join(shell, 'tasks.json.journal.jsonl'), '');
    const other = await freshDir('other');
    await put(path.join(other, 'docker-compose.yml'), 'services: {}\n');
    for (const src of [empty, shell, other]) {
      await assert.rejects(restore(src, '--into', into), (err) => err.code === 2 && /no board data/.test(err.stderr));
    }
    assert.deepEqual(await tree(into), before);
  });
});

describe('restore-backup in place', () => {
  it('default and named project: a base compacted after the snapshot does not win', async () => {
    const data = await freshDir('compacted');
    useDirs(data);
    const def = defaultStore(path.join(data, 'tasks.json'));
    const atlas = namedStore(data, 'atlas');
    await mkdir(path.join(data, 'tasks'));
    await def.saveTask(card('a', 'old'), []);
    await atlas.saveTask(card('b', 'old named', 'atlas'), []);
    const snap = await store.runBackupNow();
    await def.save([card('a', 'new')]);
    await atlas.save([card('b', 'new named', 'atlas')]);

    const { stdout } = await restore(snap, '--into', data);
    assert.deepEqual(await titles(defaultStore(path.join(data, 'tasks.json'))), ['old']);
    assert.deepEqual(await titles(namedStore(data, 'atlas')), ['old named']);

    const aside = await asideOf(data);
    assert.ok(stdout.includes(path.basename(aside)), 'the script says where the live files went');
    assert.match(await readFile(path.join(aside, 'data', 'tasks.json'), 'utf-8'), /"new"/);
    assert.match(await readFile(path.join(aside, 'data', 'tasks', 'atlas.json'), 'utf-8'), /new named/);
    assert.ok(existsSync(snap), 'the snapshot itself is untouched');
  });

  it('named project only: the old copy-over accepted the snapshot but kept the newer base', async () => {
    const data = await freshDir('named');
    useDirs(data);
    await mkdir(path.join(data, 'tasks'));
    const atlas = namedStore(data, 'atlas');
    await atlas.saveTask(card('b', 'old', 'atlas'), []);
    const snap = await store.runBackupNow();
    await atlas.save([card('b', 'new', 'atlas')]);
    await restore(snap, '--into', data);
    assert.deepEqual(await titles(namedStore(data, 'atlas')), ['old']);
  });

  it('a leftover live journal is not replayed over the restored base', async () => {
    const data = await freshDir('leftover');
    useDirs(data);
    const file = path.join(data, 'tasks.json');
    const live = defaultStore(file);
    await live.save([card('a', 'old')]);
    await rm(live.journalFile, { force: true });
    const snap = await store.runBackupNow();
    assert.equal(existsSync(path.join(snap, 'tasks.json.journal.jsonl')), false);
    // Same generation as the snapshot's base, so replay would accept it.
    await live.saveTask({ ...card('a', 'new'), version: 2 }, []);

    await restore(snap, '--into', data);
    assert.deepEqual(await titles(defaultStore(file)), ['old']);
    assert.ok(existsSync(path.join(await asideOf(data), 'data', 'tasks.json.journal.jsonl')));
  });

  it('trash, archive, settings, spill, audit log and later projects match the snapshot; the rest stays', async () => {
    const data = await freshDir('sinks');
    useDirs(data);
    await defaultStore(path.join(data, 'tasks.json')).save([card('a', 'old')]);
    await put(path.join(data, 'audit.jsonl'), 'old audit\n');
    const snap = await store.runBackupNow();
    const later = {
      'audit.jsonl': 'old audit\nnew audit\n',
      [path.join('archive', 'default.json')]: '{"tasks":[]}',
      [path.join('trash', 'default.json')]: '{"tasks":[{"id":"a"}]}',
      'settings.json': '{"wip":9}',
      [path.join('settings', 'late.json')]: '{}',
      [path.join('spill', 'default', 'a.jsonl')]: '{}\n',
      [path.join('tasks', 'late.json')]: '{"project":"late","tasks":[]}',
    };
    for (const [rel, text] of Object.entries(later)) await put(path.join(data, rel), text);
    await put(path.join(data, '.secrets', 's.json'), 'secret');
    await put(path.join(data, 'notes.txt'), 'mine');

    await restore(snap, '--into', data);
    const aside = await asideOf(data);
    for (const [rel, text] of Object.entries(later)) {
      assert.equal(await readFile(path.join(aside, 'data', rel), 'utf-8'), text, `${rel} kept aside`);
      if (rel !== 'audit.jsonl') assert.equal(existsSync(path.join(data, rel)), false, `${rel} not live`);
    }
    assert.equal(await readFile(path.join(data, 'audit.jsonl'), 'utf-8'), 'old audit\n');
    assert.equal(await readFile(path.join(data, '.secrets', 's.json'), 'utf-8'), 'secret');
    assert.equal(await readFile(path.join(data, 'notes.txt'), 'utf-8'), 'mine');
  });

  it('--default-into: moves the default project aside in its own directory, also when it overlaps --into', async () => {
    for (const layout of ['outside', 'inside']) {
      const base = await freshDir(`split-${layout}`);
      const data = path.join(base, 'data');
      const home = layout === 'outside' ? path.join(base, 'home') : path.join(data, 'home');
      const file = path.join(home, 'board.json');
      await mkdir(home, { recursive: true });
      await mkdir(path.join(data, 'tasks'), { recursive: true });
      useDirs(data, file);
      await defaultStore(file).saveTask(card('a', 'old'), []);
      await namedStore(data, 'atlas').saveTask(card('b', 'old', 'atlas'), []);
      await put(path.join(home, 'notes.txt'), 'before');
      const snap = await store.runBackupNow();
      await put(path.join(home, 'notes.txt'), 'after');
      await defaultStore(file).save([card('a', 'new')]);
      await put(path.join(home, 'trash', 'default.json'), '{"tasks":[]}');
      await put(path.join(home, 'keep.txt'), 'mine');

      await restore(snap, '--into', data, '--default-into', home);
      assert.deepEqual(await titles(defaultStore(file)), ['old'], layout);
      assert.deepEqual(await titles(namedStore(data, 'atlas')), ['old'], layout);
      assert.equal(existsSync(path.join(home, 'trash', 'default.json')), false);
      const kept = Object.entries(await tree(await asideOf(data)));
      assert.ok(kept.some(([f]) => f === path.join('default', 'board.json')), layout);
      // Never overwritten: either still in place, or kept aside.
      if (layout === 'outside') assert.equal(await readFile(path.join(home, 'notes.txt'), 'utf-8'), 'after');
      else assert.ok(kept.some(([f, text]) => f.endsWith('notes.txt') && text === 'after'), layout);
      assert.ok(kept.some(([f, text]) => f.endsWith('board.json') && text.includes('"new"')), layout);
      assert.ok(kept.some(([f]) => f.endsWith(path.join('trash', 'default.json'))), layout);
      if (layout === 'outside') assert.equal(await readFile(path.join(home, 'keep.txt'), 'utf-8'), 'mine');
    }

    // The default project's directory is the named partitions' own `tasks/`.
    const data = await freshDir('split-tasks');
    const home = path.join(data, 'tasks');
    useDirs(data, path.join(home, 'board.json'));
    await put(path.join(home, 'board.json'), JSON.stringify({ tasks: [card('a', 'old')] }));
    await put(path.join(home, 'atlas.json'), JSON.stringify({ project: 'atlas', tasks: [card('b', 'old', 'atlas')] }));
    const snap = await store.runBackupNow();
    await namedStore(data, 'atlas').saveTask({ ...card('b', 'new', 'atlas'), version: 2 }, []);
    await restore(snap, '--into', data, '--default-into', home);
    assert.deepEqual(await titles(namedStore(data, 'atlas')), ['old']);
  });

  it('--git-into: later cards, projects and sinks go aside, .git stays', async () => {
    const base = await freshDir('git');
    const data = path.join(base, 'data');
    const cards = path.join(base, 'cards');
    useDirs(data);
    await mkdir(data);
    await put(path.join(cards, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    const git = (project) => new GitYamlStorage(project ? path.join(cards, project) : cards,
      { project, rootPath: cards, autoCommit: false });
    await git().saveTask(card('a', 'old'));
    await git('atlas').saveTask(card('b', 'old', 'atlas'));
    Object.assign(process.env, { KANBAN_STORAGE_BACKEND: 'git', KANBAN_GIT_DIR: cards });
    let snap;
    try {
      snap = await store.runBackupNow();
    } finally {
      delete process.env.KANBAN_STORAGE_BACKEND;
      delete process.env.KANBAN_GIT_DIR;
    }
    await git().saveTask(card('a', 'new'));
    await git().saveTask(card('late', 'late'));
    await git('later').saveTask(card('c', 'late', 'later'));
    // An archived twin makes the board drop the live card on load.
    await put(path.join(cards, 'archive', 'default', 'a.yml'), await readFile(path.join(cards, 'a.yml'), 'utf-8'));
    await put(path.join(cards, 'README.md'), 'mine');
    await put(path.join(data, 'other', 'mine.yml'), 'not a card');

    await restore(snap, '--into', data, '--git-into', cards);
    assert.deepEqual(await titles(git()), ['old']);
    assert.deepEqual(await titles(git('atlas')), ['old']);
    assert.equal(existsSync(path.join(cards, 'later')), false);
    assert.equal(existsSync(path.join(cards, 'archive')), false);
    assert.equal(await readFile(path.join(cards, '.git', 'HEAD'), 'utf-8'), 'ref: refs/heads/main\n');
    assert.equal(await readFile(path.join(cards, 'README.md'), 'utf-8'), 'mine');
    assert.ok(existsSync(path.join(data, 'other', 'mine.yml')), 'YAML in the data dir is not a card here');
    const aside = path.join(await asideOf(data), 'git');
    for (const f of ['a.yml', 'late.yml', 'later/c.yml', 'archive/default/a.yml']) {
      assert.ok(existsSync(path.join(aside, f)), `${f} kept aside`);
    }
  });

  it('a git root that is the data dir: later card folders go aside too', async () => {
    const data = await freshDir('git-is-data');
    useDirs(data);
    await put(path.join(data, 'atlas', 'b.yml'), 'id: b\n');
    const snap = await store.runBackupNow();
    await put(path.join(data, 'later', 'c.yml'), 'id: c\n');
    await restore(snap, '--into', data);
    assert.ok(existsSync(path.join(data, 'atlas', 'b.yml')));
    assert.equal(existsSync(path.join(data, 'later')), false);
    assert.ok(existsSync(path.join(await asideOf(data), 'data', 'later', 'c.yml')));
  });

  it('a nested .secrets/ stays where it is when its folder is moved aside', async () => {
    const data = await freshDir('nested-secret');
    useDirs(data);
    await put(path.join(data, 'cards', 'atlas', 'b.yml'), 'id: b\n');
    const snap = await store.runBackupNow();
    await put(path.join(data, 'cards', '.secrets', 's.json'), 'secret');
    await put(path.join(data, 'cards', 'atlas', 'late.yml'), 'id: late\n');
    await restore(snap, '--into', data);
    assert.equal(await readFile(path.join(data, 'cards', '.secrets', 's.json'), 'utf-8'), 'secret');
    assert.deepEqual(await readdir(path.join(data, 'cards', 'atlas')), ['b.yml']);
    assert.ok(existsSync(path.join(await asideOf(data), 'data', 'cards', 'atlas', 'late.yml')));
  });

  it('copies and then removes the live files when the set-aside folder is on another filesystem', async () => {
    const data = await freshDir('exdev');
    useDirs(data);
    await mkdir(path.join(data, 'tasks'));
    const atlas = namedStore(data, 'atlas');
    await atlas.saveTask(card('b', 'old', 'atlas'), []);
    const snap = await store.runBackupNow();
    await atlas.save([card('b', 'new', 'atlas')]);
    const crossDevice = (extra = '') => {
      const preload = `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
        fs.renameSync = () => { throw Object.assign(new Error('cross-device link'), { code: 'EXDEV' }); };
        ${extra} syncBuiltinESMExports();`;
      return execFileAsync(process.execPath,
        ['--import', `data:text/javascript,${encodeURIComponent(preload)}`, RESTORE_SCRIPT, snap, '--into', data]);
    };
    // The originals cannot be removed after the copy: say where the copy is.
    await assert.rejects(crossDevice(`fs.rmSync = () => { throw new Error('busy'); };`), (err) => err.code === 2
      && /nothing was restored/.test(err.stderr) && /\.pre-restore-/.test(err.stderr) && !/back in place/.test(err.stderr));
    await rm(await asideOf(data), { recursive: true });

    await crossDevice();
    assert.deepEqual(await titles(namedStore(data, 'atlas')), ['old']);
    assert.match(await readFile(path.join(await asideOf(data), 'data', 'tasks', 'atlas.json'), 'utf-8'), /"new"/);
  });

  it('--dry-run lists what would be moved aside and changes nothing', async () => {
    const data = await freshDir('dry');
    useDirs(data);
    const live = defaultStore(path.join(data, 'tasks.json'));
    await live.save([card('a', 'old')]);
    const snap = await store.runBackupNow();
    await live.save([card('a', 'new')]);
    const before = await tree(data);
    const { stdout } = await restore(snap, '--into', data, '--dry-run');
    assert.match(stdout, /would move aside: .*tasks\.json/);
    assert.match(stdout, /nothing written/);
    assert.deepEqual(await tree(data), before);
  });

  it('refuses overlapping snapshot and target, and an unsafe live_file, before moving anything', async () => {
    const data = await freshDir('overlap');
    await put(path.join(data, 'tasks.json'), '{"tasks":[]}');
    const inside = path.join(data, 'tasks', 'snap');
    await put(path.join(inside, 'tasks.json'), '{"tasks":[]}');
    const link = path.join(await freshDir('link'), 'alias');
    await symlink(data, link);
    const unsafe = await freshDir('unsafe');
    await put(path.join(unsafe, 'tasks.json'), '{"tasks":[]}');
    await put(path.join(unsafe, 'backup-manifest.json'),
      JSON.stringify({ default_project: { files: ['tasks.json'], live_file: '../x.json' } }));
    const before = await tree(data);
    for (const [src, into] of [
      [data, data], [data, link], [data, path.join(data, 'sub')], [inside, data], [unsafe, data],
    ]) {
      await assert.rejects(restore(src, '--into', into), (err) => err.code === 2, `${src} -> ${into}`);
    }
    assert.deepEqual(await tree(data), before);
  });

  it('a failed move puts the live files back and copies nothing', { skip: process.getuid?.() === 0 }, async () => {
    const base = await freshDir('failmove');
    const data = path.join(base, 'data');
    const home = path.join(base, 'home');
    useDirs(data, path.join(home, 'tasks.json'));
    await put(path.join(data, 'tasks', 'atlas.json'), '{"project":"atlas","tasks":[]}');
    await put(path.join(home, 'tasks.json'), '{"tasks":[]}');
    const snap = await store.runBackupNow();
    await put(path.join(home, 'tasks.json'), '{"tasks":[],"new":true}');
    const before = [await tree(path.join(data, 'tasks')), await tree(home)];
    await chmod(home, 0o555);
    try {
      await assert.rejects(restore(snap, '--into', data, '--default-into', home),
        (err) => err.code === 2 && /nothing was restored/.test(err.stderr));
    } finally {
      await chmod(home, 0o755);
    }
    assert.deepEqual([await tree(path.join(data, 'tasks')), await tree(home)], before);
  });

  it('--git-into: a project named `backups` is kept aside, the data dir\'s own backups/ stays', async () => {
    const manifest = JSON.stringify({ default_project: { files: [] }, git: { dir: '/x', snapshot_dir: 'git-root' } });
    const snap = await freshDir('snap');
    await put(path.join(snap, 'backup-manifest.json'), manifest);
    await put(path.join(snap, 'git-root', 'backups', 'a.yml'), 'id: a\ntitle: old\n');
    await put(path.join(snap, 'git-root', 'backups', '.pre-restore-1', 'data', 'x.json'), 'stale');
    // Separate roots, and KANBAN_GIT_DIR doubling as the data dir.
    const apart = await freshDir('apart');
    const same = await freshDir('same');
    for (const [data, cards] of [[path.join(apart, 'data'), path.join(apart, 'cards')], [same, same]]) {
      await put(path.join(cards, 'backups', 'a.yml'), 'id: a\ntitle: new\n');
      await put(path.join(cards, 'backups', 'late.yml'), 'id: late\n');
      await put(path.join(data, 'backups', '2026-01-01T00-00-00-000Z', 'tasks.json'), 'snapshot');
      await put(path.join(data, 'backups', '.pre-restore-1', 'data', 'x.json'), 'only copy');

      await restore(snap, '--into', data, '--git-into', cards);
      assert.match(await readFile(path.join(cards, 'backups', 'a.yml'), 'utf-8'), /old/);
      assert.equal(existsSync(path.join(cards, 'backups', 'late.yml')), false);
      assert.equal(await readFile(path.join(data, 'backups', '2026-01-01T00-00-00-000Z', 'tasks.json'), 'utf-8'), 'snapshot');
      assert.equal(await readFile(path.join(data, 'backups', '.pre-restore-1', 'data', 'x.json'), 'utf-8'), 'only copy');
      const folder = (await readdir(path.join(data, 'backups'))).find((n) => /^\.pre-restore-\d{4}-/.test(n));
      const aside = path.join(data, 'backups', folder, 'git', 'backups');
      assert.match(await readFile(path.join(aside, 'a.yml'), 'utf-8'), /new/);
      assert.ok(existsSync(path.join(aside, 'late.yml')));
    }
  });

  it('without a manifest, a custom live file and its journal are moved aside together', async () => {
    const line = (title, version) => `${JSON.stringify({ op: 'upsert', id: 'a', task: { ...card('a', title), version }, generation: 0 })}\n`;
    const base = (title, generation) => JSON.stringify({ generation, tasks: [card('a', title)] });
    // [in the snapshot, live]: a newer base over a journal, a leftover journal over a base.
    for (const [snapName, snapText, liveName, liveText] of [
      ['board.json.journal.jsonl', line('old', 1), 'board.json', base('new', 1)],
      ['board.json', base('old', 0), 'board.json.journal.jsonl', line('new', 2)],
    ]) {
      const snap = await freshDir('snap');
      await put(path.join(snap, 'tasks', 'atlas.json'), '{"project":"atlas","tasks":[]}');
      await put(path.join(snap, snapName), snapText);
      const data = await freshDir('custom-live');
      await put(path.join(data, liveName), liveText);
      await restore(snap, '--into', data);
      assert.deepEqual(await titles(defaultStore(path.join(data, 'board.json'))), ['old'], snapName);
      assert.equal(await readFile(path.join(await asideOf(data), 'data', liveName), 'utf-8'), liveText);
    }
  });

  it('refuses unknown, incomplete, repeated and surplus arguments before doing anything', async () => {
    const snap = await freshDir('snap');
    await put(path.join(snap, 'tasks.json'), '{"tasks":[]}');
    const data = await freshDir('args');
    await put(path.join(data, 'tasks.json'), '{"tasks":[],"live":true}');
    const before = await tree(data);
    for (const extra of [
      ['--dryrun'], ['--dry-run=no'], ['-n'], ['surplus'], ['--into', data], ['--git-into'],
      ['--default-into', ''], ['--default-into', '--dry-run'],
    ]) {
      await assert.rejects(restore(snap, '--into', data, ...extra),
        (err) => err.code === 2 && /usage: /.test(err.stderr), extra.join(' '));
      assert.deepEqual(await tree(data), before, extra.join(' '));
    }
    await assert.rejects(restore('--into', data), (err) => err.code === 2 && /usage: /.test(err.stderr));
    await restore('--dry-run', '--into', data, snap); // any order
    assert.deepEqual(await tree(data), before);
  });

  it('a path in another letter case is still the same directory', async (t) => {
    const data = await freshDir('lettercase');
    const other = path.join(path.dirname(data), path.basename(data).toUpperCase());
    if (!existsSync(other)) return t.skip('case-sensitive filesystem');
    await put(path.join(data, 'tasks.json'), '{"tasks":[]}');
    const before = await tree(data);
    for (const into of [other, path.join(other, 'sub')]) {
      await assert.rejects(restore(data, '--into', into), (err) => err.code === 2 && /snapshot directory/.test(err.stderr));
    }
    assert.deepEqual(await tree(data), before);
  });

  it('--default-into a shared directory: only board files leave archive/ and trash/', async () => {
    const base = await freshDir('shared');
    const data = path.join(base, 'data');
    const home = path.join(base, 'home');
    useDirs(data, path.join(home, 'board.json'));
    await mkdir(data);
    await defaultStore(path.join(home, 'board.json')).save([card('a', 'old')]);
    const snap = await store.runBackupNow();
    const mine = {
      [path.join('archive', 'photos.zip')]: 'zip',
      [path.join('archive', 'report.json')]: '{"rows":[]}',
      [path.join('archive', 'broken.json')]: '{',
      [path.join('trash', 'old', 'letter.txt')]: 'text',
      'tasks.json': '{"another":"app"}',
    };
    const board = {
      [path.join('archive', 'default.json')]: '{"project":"default","tasks":[]}',
      [path.join('trash', 'renamed.json')]: '{"project":"renamed","tasks":[]}',
    };
    for (const [rel, text] of Object.entries({ ...mine, ...board })) await put(path.join(home, rel), text);

    await restore(snap, '--into', data, '--default-into', home);
    const aside = path.join(await asideOf(data), 'default');
    for (const [rel, text] of Object.entries(mine)) assert.equal(await readFile(path.join(home, rel), 'utf-8'), text);
    for (const [rel, text] of Object.entries(board)) {
      assert.equal(existsSync(path.join(home, rel)), false, rel);
      assert.equal(await readFile(path.join(aside, rel), 'utf-8'), text);
    }
  });

  it('a git root that is the data dir: later cards go aside when the snapshot has only archived ones', async () => {
    const data = await freshDir('git-archived-only');
    useDirs(data);
    await put(path.join(data, 'archive', 'atlas', 'b.yml'), 'id: b\n');
    const snap = await store.runBackupNow();
    await put(path.join(data, 'later', 'c.yml'), 'id: c\n');
    await put(path.join(data, 'd.yml'), 'id: d\n');
    await restore(snap, '--into', data);
    const aside = path.join(await asideOf(data), 'data');
    for (const f of ['d.yml', path.join('later', 'c.yml')]) {
      assert.equal(existsSync(path.join(data, f)), false, f);
      assert.ok(existsSync(path.join(aside, f)), f);
    }
  });

  it('refuses a target inside backups/, and --default-into for a snapshot without a manifest', async () => {
    const data = await freshDir('refuse');
    const home = await freshDir('refuse-home');
    await put(path.join(home, 'tasks.json'), '{"tasks":[]}');
    const snap = await freshDir('snap');
    await put(path.join(snap, 'tasks.json'), '{"tasks":[]}');
    await assert.rejects(restore(snap, '--into', data, '--default-into', home), (err) => err.code === 2 && /manifest/.test(err.stderr));
    await put(path.join(snap, 'backup-manifest.json'), '{"default_project":{"files":["tasks.json"],"live_file":"tasks.json"}}');
    await assert.rejects(restore(snap, '--into', data, '--default-into', path.join(data, 'backups', 'x')),
      (err) => err.code === 2 && /inside the snapshot folder/.test(err.stderr));
    assert.deepEqual(await tree(data), {});
    assert.ok(existsSync(path.join(home, 'tasks.json')));
  });
});

describe('restore-backup end to end', () => {
  async function serverTasks(dataDir) {
    const port = await new Promise((resolve, reject) => {
      const probe = net.createServer();
      probe.on('error', reject);
      probe.listen(0, '127.0.0.1', () => {
        const { port: free } = probe.address();
        probe.close(() => resolve(free));
      });
    });
    const env = Object.fromEntries(Object.entries(process.env)
      .filter(([k]) => !k.startsWith('KANBAN_') && !k.startsWith('TURNSTILE_')));
    const child = spawn(process.execPath, [SERVER], {
      env: {
        ...env, PORT: String(port), HOST: '127.0.0.1',
        KANBAN_DATA_DIR: dataDir, KANBAN_DATA_FILE: path.join(dataDir, 'tasks.json'),
        KANBAN_REAP_ENABLED: 'false', KANBAN_DEPLOY_DRIFT_INTERVAL_MS: '0',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (d) => { output += d; });
    child.stderr.on('data', (d) => { output += d; });
    const exited = new Promise((resolve) => child.once('exit', resolve));
    try {
      const get = async (project) => {
        const res = await fetch(`http://127.0.0.1:${port}/api/tasks?project=${project}`);
        assert.equal(res.status, 200);
        const body = await res.json();
        return (Array.isArray(body) ? body : body.tasks).map((t) => t.title).sort();
      };
      for (let i = 0; ; i += 1) {
        try {
          await fetch(`http://127.0.0.1:${port}/api/health`);
          break;
        } catch (err) {
          if (i > 150 || child.exitCode !== null) throw new Error(`server did not start: ${output}`, { cause: err });
          await new Promise((r) => setTimeout(r, 100));
        }
      }
      return { tasks: { default: await get('default'), atlas: await get('atlas') }, output };
    } finally {
      child.kill('SIGTERM');
      await exited;
    }
  }

  it('the server serves the snapshot\'s cards after an in-place restore', async () => {
    const data = await freshDir('e2e');
    useDirs(data);
    await mkdir(path.join(data, 'tasks'));
    const def = defaultStore(path.join(data, 'tasks.json'));
    const atlas = namedStore(data, 'atlas');
    await def.saveTask(card('a', 'old default'), []);
    await atlas.saveTask(card('b', 'old atlas', 'atlas'), []);
    const snap = await store.runBackupNow();
    await def.save([card('a', 'new default'), card('a2', 'late')]);
    await atlas.save([card('b', 'new atlas', 'atlas')]);

    await restore(snap, '--into', data);
    const { tasks, output } = await serverTasks(data);
    assert.deepEqual(tasks, { default: ['old default'], atlas: ['old atlas'] });
    assert.doesNotMatch(output, /superseded journal line/);
  });
});
