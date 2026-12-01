// What keeps plan and apply from deleting or overwriting more than the files ask for: a kind file
// that is not a list, zones that still hold something, against the fake Homey and the sample house.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MObj } from './support/synthetic.js';
import { runExport } from '../src/shell/commands.js';
import {
  apply,
  baseLists,
  cardsOf,
  editList,
  editYaml,
  flowByName,
  harness,
  plan,
  readLock,
  repoDir,
  type Harness,
  type Lists,
  type Rec,
} from './support/plan-harness.js';

const flowsOf = (h: Harness): Record<string, Rec> => h.fake.store.advancedflows ?? {};

const F_ONLY = 'f1000000-0000-4000-8000-000000000001';
const STALE = 'e2000000-0000-4000-8000-000000000001';

// ---------------------------------------------------------------- kind files

test('a kind file that is neither a list nor empty is an error, never "delete them all"', async () => {
  for (const file of ['zones.yml', 'variables.yml', 'devices.yml', 'alarms.yml']) {
    const dir = await repoDir();
    await writeFile(join(dir, file), 'name: oops\n');
    const h = harness();
    assert.equal(await apply(h, dir, { prune: true }), 1, file);
    assert.match(h.text(), new RegExp(`${file}: not a list \\(it is a mapping\\)`), file);
    assert.equal(h.fake.writes().length, 0, file);
  }
});

test('zones.yml: a zone whose zones is not a list is an error, not "no subzones"', async () => {
  const dir = await repoDir();
  await editList(dir, 'zones.yml', (z) => {
    const upper = (z[0]!.zones as MObj[]).find((x) => x.name === 'Upper Floor')!;
    upper.zones = 'none';
  });
  const h = harness();
  assert.equal(await plan(h, dir, [], true), 1);
  assert.match(h.text(), /zones\.yml: House\/Upper Floor: zones is not a list/);
});

// ---------------------------------------------------------------- zones

test('a zone is kept while a subzone stays (here: one that holds a device); the root is never a candidate', async () => {
  const dir = await repoDir();
  await editList(dir, 'zones.yml', (z) => {
    const upper = (z[0]!.zones as MObj[]).find((x) => x.name === 'Upper Floor')!;
    upper.zones = (upper.zones as MObj[]).filter((x) => x.name !== 'Attic');
  });
  const h = harness();
  assert.equal(await apply(h, dir, { prune: true }), 0, h.text());
  assert.match(h.text(), /- zone House\/Upper Floor\/Attic\/Storage Nook .*kept: holds 1 device/);
  assert.match(h.text(), /- zone House\/Upper Floor\/Attic .*kept: holds 1 subzone\(s\) that stay/);
  assert.equal(h.fake.writes().length, 0);

  await writeFile(join(dir, 'zones.yml'), '[]\n');
  const h2 = harness();
  assert.equal(await plan(h2, dir, ['zones.yml'], true), 0, h2.text());
  assert.doesNotMatch(h2.text(), /- zone House {2}/, 'the root zone is not a candidate');
  assert.match(h2.text(), /- zone House\/Upper Floor .*kept: holds 4 subzone/);
});

// ---------------------------------------------------------------- what is managed, and the guard

test('without flows/, Flows and flow folders are not managed: no delete candidates, even with --prune', async () => {
  const dir = await repoDir();
  await rm(join(dir, 'flows'), { recursive: true });
  const l = baseLists();
  l.folders = { [F_ONLY]: { id: F_ONLY, name: 'Only', parent: null } };
  const h = harness(l);
  assert.equal(await apply(h, dir, { prune: true }), 0, h.text());
  assert.doesNotMatch(h.text(), /advancedflow|folder/);
  assert.deepEqual(h.fake.writes(), []);
  const h2 = harness(l);
  assert.equal(await plan(h2, dir, ['flows']), 1, 'flows/ selects nothing when it is missing');
  assert.match(h2.text(), /"flows": no file plan reads/);
});

test('apply --prune refuses in a directory with neither zones.yml nor flows.lock.yml; plan warns', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'homeyform-safety-'));
  await writeFile(join(dir, 'variables.yml'), '[]\n');
  const l = baseLists();
  l.variables![STALE] = { id: STALE, name: 'Stale', type: 'boolean', value: false };
  const h = harness(l);
  assert.equal(await apply(h, dir, { prune: true, pruneMany: true }), 1, h.text());
  assert.match(
    h.text(),
    /refusing --prune: this directory has neither zones\.yml nor flows\.lock\.yml/,
  );
  assert.deepEqual(h.fake.writes(), []);
  const h2 = harness(l);
  assert.equal(await plan(h2, dir, [], true), 2);
  assert.match(h2.text(), /warning: apply would refuse: this directory has neither/);
  const h3 = harness(l);
  assert.equal(await apply(h3, dir), 0, 'without --prune there is nothing to refuse');
});

test('more than 10 deletes in one run need --prune-many, and the message says so', async () => {
  const dir = await repoDir();
  const l = baseLists();
  for (let i = 1; i <= 11; i++) {
    const id = `e1000000-0000-4000-8000-0000000000${String(i).padStart(2, '0')}`;
    l.variables![id] = { id, name: `Stale ${i}`, type: 'boolean', value: false };
  }
  const h = harness(l);
  assert.equal(await plan(h, dir, [], true), 2);
  assert.match(
    h.text(),
    /warning: apply would refuse: 11 delete\(s\) in one run.*needs --prune-many/,
  );
  const h2 = harness(l);
  assert.equal(await apply(h2, dir, { prune: true }), 1);
  assert.match(h2.text(), /refusing --prune: 11 delete\(s\) in one run, 11 of \d+ variable\(s\)/);
  assert.deepEqual(h2.fake.writes(), []);
  const h3 = harness(l);
  assert.equal(await apply(h3, dir, { pruneMany: true }), 0, '--prune-many implies --prune');
  assert.equal(h3.fake.writes().length, 11);
});

// ---------------------------------------------------------------- Flows that cannot be read

const LOUNGE = 'flows/Lounge Motion Light.advancedflow.yml';
const GONE_DEVICE = 'dead0000-0000-4000-8000-000000000001';
/** The sample with Lounge Motion Light's motion card pointing at a device that is gone. */
const listsWithBrokenFlow = (): Lists => {
  const l = baseLists();
  const lounge = flowByName(l, 'Lounge Motion Light');
  for (const c of Object.values(cardsOf(lounge))) {
    if (typeof c.id === 'string' && c.id.endsWith(':alarm_motion_true'))
      c.id = `homey:device:${GONE_DEVICE}:alarm_motion_true`;
  }
  return l;
};

test('export: a Flow it cannot read is a warning; its file and lock entry stay, the rest is written', async () => {
  const dir = await repoDir();
  const before = await readFile(join(dir, LOUNGE), 'utf8');
  const lockBefore = await readLock(dir);
  await writeFile(join(dir, 'flows/Mark Done.advancedflow.yml'), 'name: Mark Done\n');
  const h = harness(listsWithBrokenFlow());
  const code = await runExport({
    outDir: dir,
    reader: h.reader,
    out: (s) => h.out.push(s),
    err: (s) => h.err.push(s),
  });
  assert.equal(code, 0, h.text());
  assert.match(
    h.text(),
    /warning: Advanced Flow "Lounge Motion Light" not exported: .*device id dead0000-.*: not found; flows\/Lounge Motion Light\.advancedflow\.yml is left as it is/,
  );
  assert.equal(await readFile(join(dir, LOUNGE), 'utf8'), before, 'neither written nor deleted');
  assert.match(h.text(), /wrote {3}flows\/Mark Done\.advancedflow\.yml/, 'the others are exported');
  assert.deepEqual((await readLock(dir))[LOUNGE], lockBefore[LOUNGE], 'its lock entry stays');
});

test('plan/apply: a Homey Flow that cannot be read is not managed -- not written, not deleted, not replaced', async () => {
  const dir = await repoDir();
  await editYaml(dir, LOUNGE, (f) => {
    f.enabled = false;
  });
  const h = harness(listsWithBrokenFlow());
  assert.equal(await apply(h, dir, { prune: true }), 0, h.text());
  assert.match(
    h.text(),
    /warning: Advanced Flow "Lounge Motion Light" on the Homey cannot be read in file form \(.*\): not managed/,
  );
  assert.deepEqual(h.fake.writes(), [], 'the file differs, but the Homey version is unknown');

  await rm(join(dir, LOUNGE));
  const h2 = harness(listsWithBrokenFlow());
  assert.equal(await apply(h2, dir, { prune: true }), 0, h2.text());
  assert.doesNotMatch(h2.text(), /- advancedflow Lounge Motion Light/);
  assert.match(h2.text(), /not managed -- not compared, written or deleted, even with --prune/);
  assert.deepEqual(h2.fake.writes(), []);

  // As a standard Flow file of the same name: not a type change (which would delete it).
  await writeFile(
    join(dir, 'flows/Lounge Motion Light.flow.yml'),
    'name: Lounge Motion Light\nenabled: true\ntrigger:\n  card: homey:manager:flow:programmatic_trigger\n',
  );
  const h3 = harness(listsWithBrokenFlow());
  assert.equal(await apply(h3, dir), 0, h3.text());
  assert.doesNotMatch(h3.text(), /type change/);
  assert.deepEqual(h3.fake.writes(), []);
});

// ---------------------------------------------------------------- what a Flow still uses

const MORNING = 'flows/Morning Routine.advancedflow.yml';
const dropVariable = (name: string) => (v: MObj[]) => v.filter((x) => x.name !== name);

test('--prune keeps a variable a Homey Flow uses that no file rewrites (here: its file is gone)', async () => {
  const dir = await repoDir();
  await editList(dir, 'variables.yml', dropVariable('vacationMode'));
  await rm(join(dir, MORNING));
  const h = harness();
  assert.equal(await apply(h, dir, { prune: true }), 0, h.text());
  assert.match(
    h.text(),
    /- variable vacationMode {2}\(delete candidate, kept: the Homey's Flow "Morning Routine" uses it, and no file rewrites it in this apply\)/,
  );
  assert.deepEqual(
    h.fake.writes().map((r) => `${r.method} ${r.path.split('/').slice(0, 3).join('/')}`),
    ['DELETE manager/flow/advancedflow'],
    'the Flow goes; the variable it used stays (a second prune takes it)',
  );
});

test('a Flow file among the paths that names a delete candidate is an error; outside them, the candidate is kept', async () => {
  const dir = await repoDir();
  await editList(dir, 'variables.yml', dropVariable('morningBrightness'));
  const h = harness();
  assert.equal(await plan(h, dir, [], true), 1);
  assert.match(
    h.text(),
    /flows\/Morning Routine\.advancedflow\.yml: uses variable "morningBrightness", which is on the Homey but not in variables\.yml \(a delete candidate\)/,
  );
  const h2 = harness();
  assert.equal(await apply(h2, dir, { prune: true, paths: ['variables.yml'] }), 0, h2.text());
  assert.match(
    h2.text(),
    /kept: a Flow file uses it \(flows\/Morning Routine\.advancedflow\.yml\)/,
  );
  assert.deepEqual(h2.fake.writes(), []);
});

test('dropping the reference and the variable in one apply: the Flow is written first, then the variable goes', async () => {
  const dir = await repoDir();
  await editList(dir, 'variables.yml', dropVariable('morningBrightness'));
  const p = join(dir, MORNING);
  await writeFile(p, (await readFile(p, 'utf8')).replace('"[[var:morningBrightness]]"', '0.5'));
  const h = harness();
  assert.equal(await apply(h, dir, { prune: true }), 0, h.text());
  assert.deepEqual(
    h.fake.writes().map((r) => `${r.method} ${r.path.split('/').slice(0, 3).join('/')}`),
    ['PUT manager/flow/advancedflow', 'DELETE manager/logic/variable'],
  );
});

test('--prune keeps a virtual device and an alarm a Homey Flow uses; a group cannot name a candidate', async () => {
  const dir = await repoDir();
  await editList(dir, 'devices.yml', (d) => d.filter((x) => x.name !== 'Guest Mode'));
  await rm(join(dir, 'flows/Night Mode.advancedflow.yml'));
  const l = baseLists();
  l.alarms = { a1: { id: 'a1', name: 'Wake Up', time: '06:30', repetition: {} } };
  const waker = 'e3000000-0000-4000-8000-000000000001';
  l.advancedflows![waker] = {
    id: waker,
    name: 'Waker',
    folder: null,
    enabled: true,
    cards: {
      [waker]: {
        type: 'trigger',
        id: 'homey:manager:alarms:specific_alarm_is_due',
        args: { alarm: { id: 'a1', name: 'Wake Up' } },
        x: 0,
        y: 0,
      },
    },
  };
  const h = harness(l);
  assert.equal(await apply(h, dir, { prune: true, pruneMany: true }), 0, h.text());
  assert.match(
    h.text(),
    /- device House \/ Guest Mode .*kept: the Homey's Flow "Night Mode" uses it/,
  );
  assert.match(h.text(), /- alarm Wake Up .*kept: the Homey's Flow "Waker" uses it/);
  assert.ok(
    h.fake.writes().every((r) => r.path.startsWith('manager/flow/advancedflow/')),
    'only the two Flows without a file are deleted',
  );

  const dir2 = await repoDir();
  await editList(dir2, 'devices.yml', (d) => [
    ...d.filter((x) => x.name !== 'Movie Night'),
    {
      name: 'Lounge Set',
      zone: 'House/Ground Floor/Lounge',
      group: { class: 'socket', members: ['Movie Night'] },
    },
  ]);
  const h2 = harness();
  assert.equal(await plan(h2, dir2), 1);
  assert.match(
    h2.text(),
    /member "Movie Night": a virtual device on the Homey that devices\.yml lacks/,
  );
});

// ---------------------------------------------------------------- Flow ids in flows.lock.yml

const MARK_DONE = 'flows/Mark Done.advancedflow.yml';
/** flows.lock.yml as homeyform 0.2.0 wrote it: no Flow ids. */
const withoutIds = (dir: string): Promise<void> =>
  editYaml(dir, 'flows.lock.yml', (lock) => {
    for (const entry of Object.values(lock)) delete (entry as MObj).id;
  });

test('a lock without ids still plans; apply fills in every matched Flow id, and a new Flow its own', async () => {
  const dir = await repoDir();
  await withoutIds(dir);
  const h = harness();
  assert.equal(await plan(h, dir), 0, h.text());
  assert.match(h.text(), /No changes/);
  await writeFile(
    join(dir, 'flows/Fresh.advancedflow.yml'),
    'name: Fresh\nenabled: true\ncards:\n  c1:\n    type: note\n    value: hi\n    x: 0\n    y: 0\n',
  );
  const h2 = harness();
  assert.equal(await apply(h2, dir), 0, h2.text());
  const lock = await readLock(dir);
  const ids = Object.fromEntries(
    Object.values(flowsOf(h2)).map((f) => [String(f.name), String(f.id)] as const),
  );
  assert.equal(lock[MARK_DONE]!.id, ids['Mark Done'], 'filled in');
  assert.equal(lock['flows/Fresh.advancedflow.yml']!.id, ids.Fresh, "the new Flow's id");
  assert.equal(Object.keys(lock).length, 6);
});

test('a Flow renamed in the Homey app since the last export is a plan error: export first', async () => {
  const dir = await repoDir();
  const l = baseLists();
  flowByName(l, 'Mark Done').name = 'Mark Finished';
  const h = harness(l);
  assert.equal(await apply(h, dir, { prune: true }), 1);
  assert.match(
    h.text(),
    /flows\/Mark Done\.advancedflow\.yml: renamed in the Homey app to "Mark Finished" since the last export -- export first/,
  );
  assert.deepEqual(h.fake.writes(), []);
});

test('a candidate the lock has never seen is labelled "created in the Homey app since the last export"', async () => {
  const dir = await repoDir();
  const l = baseLists();
  const fresh = 'e4000000-0000-4000-8000-000000000001';
  l.advancedflows![fresh] = {
    id: fresh,
    name: 'Made In App',
    folder: null,
    enabled: true,
    cards: {},
  };
  await rm(join(dir, MARK_DONE));
  const h = harness(l);
  assert.equal(await plan(h, dir, [], true), 2);
  assert.match(
    h.text(),
    /- advancedflow Made In App .*\n {6}created in the Homey app since the last export/,
  );
  assert.doesNotMatch(h.text(), /- advancedflow Mark Done .*\n {6}created/, 'the lock knows it');

  // A lock without ids cannot tell: no label at all.
  await withoutIds(dir);
  const h2 = harness(l);
  assert.equal(await plan(h2, dir, [], true), 2);
  assert.doesNotMatch(h2.text(), /created in the Homey app/);
});

test('flows.lock.yml missing beside Advanced Flow files: plan and export warn (every card would be new)', async () => {
  const dir = await repoDir();
  await rm(join(dir, 'flows.lock.yml'));
  const h = harness();
  await plan(h, dir);
  assert.match(h.text(), /warning: flows\.lock\.yml is missing but there are Advanced Flow files/);
  const h2 = harness();
  const code = await runExport({
    outDir: dir,
    reader: h2.reader,
    out: (s) => h2.out.push(s),
    err: (s) => h2.err.push(s),
  });
  assert.equal(code, 0, h2.text());
  assert.match(
    h2.text(),
    /warning: flows\.lock\.yml is missing but flows\/ has Advanced Flow files/,
  );
  const h3 = harness();
  await plan(h3, dir);
  assert.doesNotMatch(h3.text(), /flows\.lock\.yml is missing/, 'export wrote it');
});

// Windows cannot hold such a name at all, so the case it guards against cannot arise there.
test(
  'a folder or script file named as 0.2.0 wrote it (with : or ?) is a plan error: export first',
  { skip: process.platform === 'win32' },
  async () => {
    const dir = await repoDir();
    await mkdir(join(dir, 'flows/A:B'), { recursive: true });
    await rename(join(dir, MARK_DONE), join(dir, 'flows/A:B/Mark Done.advancedflow.yml'));
    await mkdir(join(dir, 'scripts'), { recursive: true });
    await writeFile(join(dir, 'scripts/What?.js'), 'log(1);\n');
    const h = harness();
    assert.equal(await plan(h, dir), 1);
    assert.match(h.text(), /flows\/A:B\/: a name export no longer writes .* run export first/);
    assert.match(h.text(), /scripts\/What\?\.js: a name export no longer writes/);
  },
);
