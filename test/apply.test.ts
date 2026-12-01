// plan and apply against a fake Homey (in memory, every request recorded): create, update, no-op,
// prune, ordering, a 403, and six rules:
// (a) paired hardware is never touched; (b) the layout belongs to the app; (c) card uuids from
// the lock, new ones written back; (d) secrets never in output, argv, URLs or files; (e) no write
// before the confirmation; (f) plan only GETs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isRecord, type Obj } from '../src/core/json.js';
import { checkWrite } from '../src/core/write-policy.js';
import { dump, load } from '../src/core/yaml.js';
import { runApply } from '../src/shell/commands.js';
import { errorOf, fixture, unwrap } from './support/helpers.js';
import { SAMPLE_SECRET_RULE } from './support/sample.js';
import { AUTH_VALUE, type MObj } from './support/synthetic.js';

import {
  type Rec,
  type Lists,
  baseLists,
  SOCKET,
  BUTTON,
  MORNING,
  flowByName,
  cardsOf,
  repoDir,
  editYaml,
  editList,
  appendText,
  type Harness,
  TOKEN,
  harness,
  plan,
  apply,
  readLock,
  bodyOf,
} from './support/plan-harness.js';

// ---------------------------------------------------------------- no-op and (f)

test('no-op: the exported files against the same Homey -- exit 0, only GETs', async () => {
  const dir = await repoDir();
  const h = harness();
  assert.equal(await plan(h, dir), 0, h.text());
  assert.match(h.text(), /No changes/);
  assert.ok(h.fake.requests.length > 0);
  assert.ok(
    h.fake.requests.every((r) => r.method === 'GET' && r.body === undefined),
    'rule (f)',
  );
  assert.ok(
    h.fake.requests.some((r) => r.path === 'app/com.athom.homeyscript/script/'),
    'HomeyScript is read: scripts are managed',
  );
  assert.ok(
    !h.fake.requests.some((r) => r.path === 'app/com.athom.homeyscript/script/example-hello-world'),
    "an example script's code is never fetched",
  );
  const h2 = harness();
  assert.equal(await apply(h2, dir), 0);
  assert.match(h2.text(), /Nothing to apply/);
  assert.equal(h2.fake.writes().length, 0);
});

test('rule (f): a plan with changes still only GETs, and exits 2', async () => {
  const dir = await repoDir();
  await editYaml(dir, MORNING, (f) => {
    f.enabled = false;
  });
  await appendText(dir, 'variables.yml', '- name: Fresh\n  type: number\n  initial: 3\n');
  await appendText(dir, 'alarms.yml', '- name: Wake Up\n  time: "06:30"\n  weekdays: [monday]\n');
  const h = harness();
  assert.equal(await plan(h, dir), 2, h.text());
  assert.match(h.text(), /~ advancedflow Morning Routine/);
  assert.match(h.text(), /enabled: true → false/);
  assert.match(h.text(), /\+ variable Fresh/);
  assert.match(h.text(), /\+ alarm Wake Up/);
  assert.ok(h.fake.requests.every((r) => r.method === 'GET'));
});

test('an unresolvable reference is an error before anything else, and apply writes nothing', async () => {
  const dir = await repoDir();
  await editYaml(dir, MORNING, (f) => {
    (f.cards as Record<string, MObj>).c1!.device = {
      zone: 'House/Ground Floor/Lounge',
      name: 'Missing',
    };
    f.enabled = false;
  });
  const h = harness();
  assert.equal(await plan(h, dir), 1);
  assert.match(
    h.text(),
    /flows\/Morning Routine\.advancedflow\.yml: device House\/Ground Floor\/Lounge \/ "Missing": not found/,
  );
  const h2 = harness();
  assert.equal(await apply(h2, dir), 1);
  assert.equal(h2.fake.writes().length, 0);
});

// ---------------------------------------------------------------- create and ordering

const ALPHA = `name: Alpha
enabled: false
cards:
  c1:
    type: trigger
    card: homey:manager:flow:programmatic_trigger
    x: 0
    y: 0
    outputSuccess: [c2]
  c2:
    type: action
    card: homey:manager:flow:programmatic_trigger_string_tag
    args:
      flow: Beta
      string: "[[var:New Variable]]"
    x: 400
    y: 0
`;
const BETA = `name: Beta
enabled: true
cards:
  c1:
    type: trigger
    card: homey:manager:flow:programmatic_trigger_string_tag
    x: 0
    y: 0
    outputSuccess: [c2]
  c2:
    type: action
    card: "on"
    device: { zone: House/Storage, name: Lamp Switch }
    x: 400
    y: 0
`;

test('create: zone -> variable -> virtual device -> alarm -> the started Flow -> the starting one', async () => {
  const dir = await repoDir();
  await editList(dir, 'zones.yml', (z) => {
    (z[0]!.zones as MObj[]).push({ name: 'Storage', icon: 'default' });
  });
  await appendText(
    dir,
    'variables.yml',
    '- name: New Variable\n  type: string\n  initial: hello\n',
  );
  await appendText(
    dir,
    'devices.yml',
    `- name: Lamp Switch\n  zone: House/Storage\n  driver: ${SOCKET}\n  class: socket\n  virtualClass: light\n`,
  );
  await appendText(
    dir,
    'alarms.yml',
    '- name: Wake Up\n  time: "06:30"\n  weekdays: [monday, friday]\n',
  );
  await writeFile(join(dir, 'flows/Alpha.advancedflow.yml'), ALPHA);
  await writeFile(join(dir, 'flows/Beta.advancedflow.yml'), BETA);

  const hp = harness();
  assert.equal(await plan(hp, dir), 2, hp.text());
  assert.match(hp.text(), /Plan: 6 to create, 0 to update, 0 to delete/);

  const h = harness();
  assert.equal(await apply(h, dir), 0, h.text());
  const w = h.fake.writes();
  const first = (method: string, re: RegExp): number =>
    w.findIndex((r) => r.method === method && re.test(r.path));
  const postFlow = (name: string): number =>
    w.findIndex(
      (r) => r.method === 'POST' && r.path === 'manager/flow/advancedflow' && r.body?.name === name,
    );
  const order = [
    first('POST', /^manager\/zones\/zone$/),
    first('POST', /^manager\/logic\/variable$/),
    first('POST', /^manager\/drivers\/pairsession$/),
    first('POST', /^manager\/alarms\/alarm$/),
    postFlow('Beta'),
    postFlow('Alpha'),
  ];
  assert.ok(
    order.every((i) => i >= 0),
    JSON.stringify(order),
  );
  assert.deepEqual(
    order.toSorted((a, b) => a - b),
    order,
    'zones, variables, devices, alarms, Beta (started) before Alpha',
  );

  const { store } = h.fake;
  const zone = Object.values(store.zones).find((z) => z.name === 'Storage')!;
  const home = Object.values(store.zones).find((z) => z.name === 'House')!;
  assert.equal(zone.parent, home.id);
  assert.equal(zone.icon, 'default');
  const variable = Object.values(store.variables).find((v) => v.name === 'New Variable')!;
  assert.deepEqual([variable.type, variable.value], ['string', 'hello']);
  const dev = Object.values(store.devices).find((d) => d.name === 'Lamp Switch')!;
  assert.deepEqual([dev.zone, dev.driverId, dev.virtualClass], [zone.id, SOCKET, 'light']);
  assert.ok(
    w.some((r) => r.method === 'DELETE' && /^manager\/drivers\/pairsession\/[^/]+$/.test(r.path)),
    'pair session closed',
  );
  const alarm = Object.values(store.alarms).find((a) => a.name === 'Wake Up')!;
  assert.equal(alarm.time, '06:30');
  assert.equal((alarm.repetition as Rec).friday, true);
  assert.equal((alarm.repetition as Rec).tuesday, false);
  assert.ok(!('enabled' in alarm), 'enabled is runtime: not sent');

  const beta = Object.values(store.advancedflows).find((f) => f.name === 'Beta')!;
  const alpha = Object.values(store.advancedflows).find((f) => f.name === 'Alpha')!;
  const alphaStart = Object.values(cardsOf(alpha)).find((c) => (c.args as Rec | undefined)?.flow)!;
  assert.deepEqual(
    (alphaStart.args as Rec).flow,
    { id: beta.id, name: 'Beta', type: 'advanced' },
    'the Flow created first is resolvable',
  );
  assert.equal((alphaStart.args as Rec).string, `[[homey:manager:logic|${String(variable.id)}]]`);
  assert.ok(
    Object.values(cardsOf(beta)).some((c) => c.id === `homey:device:${String(dev.id)}:on`),
    'the device created first is resolvable',
  );
  assert.equal(alpha.enabled, false);
  assert.equal(alpha.folder, null);

  // Rule (c): the new Flows' card uuids are in the lock, and they are what the Homey has.
  const lock = await readLock(dir);
  for (const [path, f] of [
    ['flows/Alpha.advancedflow.yml', alpha],
    ['flows/Beta.advancedflow.yml', beta],
  ] as const) {
    assert.deepEqual(
      Object.values(lock[path]!.cards as Obj).toSorted(),
      Object.keys(cardsOf(f)).toSorted(),
      path,
    );
    assert.equal(lock[path]!.next, 3);
  }
  assert.ok(lock[MORNING], 'other entries kept');

  // And now it is a no-op.
  const after = harness({ ...baseLists(), ...h.fake.store, flows: {}, folders: {}, users: {} });
  assert.equal(await plan(after, dir), 0, after.text());
});

test('Flows that start each other in a cycle, one of them new: an error before any write', async () => {
  const dir = await repoDir();
  await writeFile(
    join(dir, 'flows/Beta.advancedflow.yml'),
    BETA.replace(
      'card: "on"\n    device: { zone: House/Storage, name: Lamp Switch }',
      'card: homey:manager:flow:programmatic_trigger_string_tag\n    args: { flow: Alpha, string: x }',
    ),
  );
  await writeFile(
    join(dir, 'flows/Alpha.advancedflow.yml'),
    ALPHA.replace('"[[var:New Variable]]"', 'y'),
  );
  const h = harness();
  assert.equal(await apply(h, dir), 1);
  assert.match(h.text(), /cycle/);
  assert.equal(h.fake.writes().length, 0);
});

// ---------------------------------------------------------------- update, rules (b) and (c)

test('rule (b): a difference only in x/y is no change', async () => {
  const dir = await repoDir();
  await editYaml(dir, MORNING, (f) => {
    const cards = f.cards as Record<string, MObj>;
    cards.c2!.x = 1000;
    cards.c3!.y = -400;
  });
  const h = harness();
  assert.equal(await plan(h, dir), 0, h.text());
});

test("update: existing cards keep the Homey's x/y and the lock's uuids; a new card gets the file's x/y, a fresh uuid, and the lock records it", async () => {
  const dir = await repoDir();
  const lockBefore = await readLock(dir);
  await editYaml(dir, MORNING, (f) => {
    const cards = f.cards as Record<string, MObj>;
    cards.c1!.x = 1000;
    cards.c1!.args = { dim: 0.5 };
    cards.c17 = { type: 'note', color: 'blue', value: 'New note', x: 2000, y: 2020 };
  });
  const hp = harness();
  assert.equal(await plan(hp, dir), 2);
  assert.match(hp.text(), /~ c1 action dim \(House\/Ground Floor\/Lounge \/ Lounge Lamp\)/);
  assert.match(hp.text(), /- args: \{ dim: 0.3 \}\n.*\+ args: \{ dim: 0.5 \}/);
  assert.match(hp.text(), /\+ c17 note {2}\(new card\)/);
  assert.doesNotMatch(hp.text(), /x: 1000/);

  const h = harness();
  assert.equal(await apply(h, dir), 0, h.text());
  const puts = h.fake.writes();
  assert.equal(puts.length, 1);
  assert.equal(puts[0]?.method, 'PUT');
  const homeyMorning = flowByName(baseLists(), 'Morning Routine');
  assert.equal(puts[0]?.path, `manager/flow/advancedflow/${String(homeyMorning.id)}`);
  const body = bodyOf(puts[0]);
  assert.deepEqual(Object.keys(body).toSorted(), ['cards', 'enabled', 'folder', 'name']);
  const entry = lockBefore[MORNING]!;
  const entryCards = entry.cards as Record<string, string>;
  const bodyCards = cardsOf(body);
  for (const [key, uuid] of Object.entries(entryCards)) {
    assert.ok(uuid in bodyCards, `${key} keeps its uuid`);
    assert.equal(bodyCards[uuid]?.x, cardsOf(homeyMorning)[uuid]?.x, `${key}: the Homey's x`);
    assert.equal(bodyCards[uuid]?.y, cardsOf(homeyMorning)[uuid]?.y, `${key}: the Homey's y`);
  }
  assert.equal((bodyCards[entryCards.c1!]?.args as Rec).dim, 0.5);
  const fresh = Object.keys(bodyCards).filter((u) => !Object.values(entryCards).includes(u));
  assert.equal(fresh.length, 1);
  assert.match(fresh[0]!, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.deepEqual(
    [bodyCards[fresh[0]!]?.x, bodyCards[fresh[0]!]?.y],
    [2000, 2020],
    "a new card: the file's position",
  );
  const lock = await readLock(dir);
  assert.equal((lock[MORNING]!.cards as Rec).c17, fresh[0]);
  assert.equal(lock[MORNING]!.next, 18);
  assert.deepEqual(
    { ...(lock[MORNING]!.cards as Rec), c17: undefined },
    { ...entryCards, c17: undefined },
  );
  assert.deepEqual(
    lock['flows/Mark Done.advancedflow.yml'],
    lockBefore['flows/Mark Done.advancedflow.yml'],
  );
});

test('a card removed from the file is removed from the Flow and its key from the lock (next stays)', async () => {
  const dir = await repoDir();
  await editYaml(dir, 'flows/Mark Done.advancedflow.yml', (f) => {
    delete (f.cards as Record<string, MObj>).c2;
  });
  const h = harness();
  assert.equal(await plan(h, dir), 2);
  assert.match(h.text(), /- c2 note .*removed/);
  const h2 = harness();
  assert.equal(await apply(h2, dir), 0, h2.text());
  assert.equal(Object.keys(cardsOf(bodyOf(h2.fake.writes()[0]))).length, 2);
  const lock = await readLock(dir);
  assert.deepEqual(Object.keys(lock['flows/Mark Done.advancedflow.yml']!.cards as Obj), [
    'c1',
    'c3',
  ]);
  assert.equal(lock['flows/Mark Done.advancedflow.yml']!.next, 4);
});

// ---------------------------------------------------------------- prune

const STALE = 'e0000000-0000-4000-8000-000000000001';
const STALE_BUTTON = 'e0000000-0000-4000-8000-000000000002';
const STALE_VARIABLE = 'e0000000-0000-4000-8000-000000000003';
const listsWithExtras = (): Lists => {
  const l = baseLists();
  const home = Object.values(l.zones!).find((z) => z.parent == null)!;
  l.advancedflows![STALE] = { id: STALE, name: 'Stale', folder: null, enabled: true, cards: {} };
  l.devices![STALE_BUTTON] = {
    id: STALE_BUTTON,
    name: 'Stale Button',
    zone: home.id,
    class: 'button',
    driverId: BUTTON,
    driverUri: 'homey:virtualdrivervirtualbutton',
    virtualClass: null,
  };
  l.variables![STALE_VARIABLE] = {
    id: STALE_VARIABLE,
    name: 'Stale Variable',
    type: 'boolean',
    value: true,
  };
  return l;
};

test('prune: without --prune delete candidates are listed and skipped; with it they go -- never paired hardware', async () => {
  const dir = await repoDir();
  const h = harness(listsWithExtras());
  assert.equal(await apply(h, dir), 0, h.text());
  assert.match(h.text(), /- advancedflow Stale {2}\(delete candidate: only with --prune\)/);
  assert.match(h.text(), /- device House \/ Stale Button/);
  assert.match(h.text(), /- variable Stale Variable/);
  assert.equal(h.fake.writes().length, 0);
  assert.doesNotMatch(h.text(), /Lounge Lamp/, 'paired hardware is not even a candidate');

  const h2 = harness(listsWithExtras());
  assert.equal(await apply(h2, dir, { prune: true }), 0, h2.text());
  assert.deepEqual(
    h2.fake.writes().map((r) => `${r.method} ${r.path}`),
    [
      `DELETE manager/flow/advancedflow/${STALE}`,
      `DELETE manager/devices/device/${STALE_BUTTON}`,
      `DELETE manager/logic/variable/${STALE_VARIABLE}`,
    ],
  );
});

test('prune with paths: only what lies inside the paths can be deleted', async () => {
  const dir = await repoDir();
  const h = harness(listsWithExtras());
  assert.equal(await apply(h, dir, { prune: true, paths: [MORNING] }), 0, h.text());
  assert.equal(h.fake.writes().length, 0);
  assert.doesNotMatch(h.text(), /Stale/);
  const h2 = harness(listsWithExtras());
  assert.equal(await apply(h2, dir, { prune: true, paths: ['flows'] }), 0);
  assert.deepEqual(
    h2.fake.writes().map((r) => r.path),
    [`manager/flow/advancedflow/${STALE}`],
  );
});

test('a zone that still holds devices is never deleted', async () => {
  const dir = await repoDir();
  await editList(dir, 'zones.yml', (z) => {
    z[0]!.zones = (z[0]!.zones as MObj[]).filter((x) => x.name !== 'Cellar');
  });
  const h = harness();
  assert.equal(await apply(h, dir, { prune: true }), 0, h.text());
  assert.match(h.text(), /- zone House\/Cellar {2}\(delete candidate, kept: holds \d+ device/);
  assert.equal(h.fake.writes().length, 0);
});

// ---------------------------------------------------------------- rule (a)

test("rule (a): a devices.yml entry at a paired device's zone and name is an error, nothing written", async () => {
  const dir = await repoDir();
  await appendText(
    dir,
    'devices.yml',
    `- name: Lounge Lamp\n  zone: House/Ground Floor/Lounge\n  driver: ${SOCKET}\n  class: socket\n`,
  );
  const h = harness();
  assert.equal(await apply(h, dir), 1);
  assert.match(
    h.text(),
    /driver homey:app:com\.example\.lights:bulb.*never touches paired hardware/,
  );
  assert.equal(h.fake.writes().length, 0);
});

test('rule (a): devices.yml may only name the virtual drivers', async () => {
  const dir = await repoDir();
  await appendText(
    dir,
    'devices.yml',
    '- name: New Lamp\n  zone: House/Ground Floor/Lounge\n  driver: homey:app:com.example.lights:bulb\n  class: light\n',
  );
  const h = harness();
  assert.equal(await plan(h, dir), 1);
  assert.match(h.text(), /is not a virtual driver/);
});

// ---------------------------------------------------------------- rule (d)

const SECRET = ['xyzzy', 'secret', 'välue', '0123456789'].join('-');

test('rule (d): a !secret value goes only into the request body -- never output, URL or file', async () => {
  const dir = await repoDir();
  await appendText(
    dir,
    'variables.yml',
    '- name: Hidden\n  type: string\n  initial: !secret NEW_SECRET\n',
  );
  await writeFile(
    join(dir, 'flows/Alpha.advancedflow.yml'),
    ALPHA.replace('"[[var:New Variable]]"', '!secret NEW_SECRET').replace(
      'flow: Beta',
      'flow: Mark Done',
    ),
  );

  const hp = harness();
  assert.equal(await plan(hp, dir), 2, 'plan needs no secret value');
  assert.match(hp.text(), /initial: !secret NEW_SECRET/);

  const hm = harness();
  assert.equal(await apply(hm, dir), 1, 'apply without the value: an error');
  assert.match(
    hm.text(),
    /!secret NEW_SECRET: not set in the environment, or empty -- apply reads `!secret NAME` from the environment variable NAME/,
  );
  assert.equal(hm.fake.writes().length, 0);

  const h = harness();
  assert.equal(await apply(h, dir, { env: { NEW_SECRET: SECRET } }), 0, h.text());
  assert.ok(!h.text().includes(SECRET), 'not in stdout or stderr');
  for (const r of h.fake.requests) assert.ok(!r.url.includes(SECRET), 'not in a URL');
  const carrying = h.fake
    .writes()
    .filter((r) => JSON.stringify(r.body).includes(SECRET))
    .map((r) => `${r.method} ${r.path}`);
  assert.deepEqual(carrying, ['POST manager/logic/variable', 'POST manager/flow/advancedflow']);
  assert.ok(
    !(await readFile(join(dir, 'flows.lock.yml'), 'utf8')).includes(SECRET),
    'not in the lock',
  );
});

test('!secret values come from the environment: every unset name is listed, before any write; only used names are read', async () => {
  const dir = await repoDir();
  await appendText(
    dir,
    'variables.yml',
    '- name: Hidden\n  type: string\n  initial: !secret NEW_SECRET\n- name: Other\n  type: string\n  initial: !secret OTHER_SECRET\n',
  );
  const h = harness();
  assert.equal(await apply(h, dir, { env: { NEW_SECRET: SECRET } }), 1);
  assert.match(h.text(), /!secret OTHER_SECRET: not set in the environment/);
  assert.equal(h.fake.writes().length, 0);
  const h2 = harness();
  assert.equal(await apply(h2, dir), 1);
  assert.match(h2.text(), /!secret NEW_SECRET, OTHER_SECRET: not set in the environment/);

  // The lookup is asked for the names the files use and nothing else (no scan of the environment).
  const asked: string[] = [];
  const h3 = harness();
  const code = await runApply({
    dir,
    yes: true,
    reader: h3.reader,
    makeWriter: h3.makeWriter,
    env: (name) => {
      asked.push(name);
      return name === 'NEW_SECRET' || name === 'OTHER_SECRET' ? SECRET : undefined;
    },
    out: (s) => h3.out.push(s),
    err: (s) => h3.err.push(s),
  });
  assert.equal(code, 0, h3.text());
  assert.deepEqual([...new Set(asked)].toSorted(), [
    'DASHBOARD_AUTH_HEADER',
    'NEW_SECRET',
    'OTHER_SECRET',
  ]);
  assert.ok(!h3.text().includes(SECRET));
});

test('!secret HOMEY_TOKEN (or any HOMEY_*) is refused: the Homey key is never a value in a file', async () => {
  const dir = await repoDir();
  await appendText(
    dir,
    'variables.yml',
    '- name: Leak\n  type: string\n  initial: !secret HOMEY_TOKEN\n',
  );
  const h = harness();
  assert.equal(await apply(h, dir, { env: { HOMEY_TOKEN: TOKEN } }), 1);
  assert.match(h.text(), /!secret HOMEY_TOKEN: HOMEY_\* variables are homeyform's own/);
  assert.equal(h.fake.writes().length, 0);
});

test("a secret's value typed in clear into a Homey Flow is redacted from apply's output", async () => {
  const dir = await repoDir();
  await appendText(
    dir,
    'variables.yml',
    '- name: Hidden\n  type: string\n  initial: !secret NEW_SECRET\n',
  );
  const lists = baseLists();
  const markDone = flowByName(lists, 'Mark Done');
  const http = Object.values(cardsOf(markDone)).find(
    (c) => c.id === 'homey:manager:logic:http_advanced',
  )!;
  (http.args as Rec).headers = `X-Key: ${SECRET}`;
  const h = harness(lists);
  assert.equal(await apply(h, dir, { env: { NEW_SECRET: SECRET } }), 0, h.text());
  assert.match(h.text(), /<redacted>/);
  assert.ok(!h.text().includes(SECRET));
});

test('a homey.yml that still names a secretsFile is an error that says what to do instead', async () => {
  const dir = await repoDir();
  await writeFile(
    join(dir, 'homey.yml'),
    dump({ secrets: [SAMPLE_SECRET_RULE], secretsFile: 'secrets/homey.sops.env' }),
  );
  const h = harness();
  assert.equal(await plan(h, dir), 1);
  assert.match(h.text(), /secretsFile is no longer a setting.*sops exec-env/);
  assert.equal(h.fake.requests.length, 0, 'refused before the Homey is read');
});

// ---------------------------------------------------------------- rule (e)

test('rule (e): without --yes nothing is written before the confirmation, nor after a no', async () => {
  const dir = await repoDir();
  await editYaml(dir, MORNING, (f) => {
    f.enabled = false;
  });
  const asked = { atQuestion: -1, empty: false };
  const h = harness();
  const code = await apply(h, dir, {
    yes: false,
    interactive: true,
    confirm: () => {
      asked.atQuestion = h.fake.writes().length;
      return Promise.resolve(false);
    },
  });
  assert.equal(code, 3);
  assert.equal(asked.atQuestion, 0);
  assert.equal(h.fake.writes().length, 0);
  assert.match(h.text(), /Nothing applied/);

  const h2 = harness();
  const code2 = await apply(h2, dir, {
    yes: false,
    interactive: true,
    confirm: () => {
      asked.empty = h2.fake.writes().length === 0;
      return Promise.resolve(true);
    },
  });
  assert.equal(code2, 0);
  assert.ok(asked.empty);
  assert.equal(h2.fake.writes().length, 1);

  const h3 = harness();
  assert.equal(
    await apply(h3, dir, { yes: false, interactive: false, confirm: () => Promise.resolve(true) }),
    1,
    'no terminal and no --yes: refused',
  );
  assert.equal(h3.fake.writes().length, 0);
});

// ---------------------------------------------------------------- errors and keys

test('a 403 on a write stops apply and says which scope is missing; what was done is reported', async () => {
  const dir = await repoDir();
  await appendText(
    dir,
    'variables.yml',
    '- name: New Variable\n  type: string\n  initial: hello\n',
  );
  await writeFile(
    join(dir, 'flows/Alpha.advancedflow.yml'),
    ALPHA.replace('flow: Beta', 'flow: Mark Done'),
  );
  const h = harness(baseLists(), {
    forbid: (m, p) => m === 'POST' && p === 'manager/flow/advancedflow',
  });
  assert.equal(await apply(h, dir), 1);
  assert.match(
    h.text(),
    /stopped after 1 of 2 change\(s\): POST \/api\/manager\/flow\/advancedflow: HTTP 403 \(Missing Scopes\) -- the key may not do this: it needs the scope homey\.flow/,
  );
  assert.match(h.text(), /created variable New Variable/);
  const lock = await readLock(dir);
  assert.ok(!('flows/Alpha.advancedflow.yml' in lock), 'no lock entry for a write that failed');
});

test('one key: reads through the GET-only client, writes through the write client', async () => {
  const dir = await repoDir();
  await editYaml(dir, MORNING, (f) => {
    f.enabled = false;
  });
  const h = harness();
  assert.equal(await apply(h, dir), 0);
  assert.ok(h.fake.requests.some((r) => r.method === 'GET'));
  assert.ok(h.fake.writes().length > 0);
  for (const r of h.fake.requests) assert.equal(r.headers.Authorization, `Bearer ${TOKEN}`);
});

// ---------------------------------------------------------------- standard Flows

const VOICE = 'flows/Voice';
const WIND_DOWN = `name: Wind Down
enabled: true
trigger:
  card: homey:manager:flow:programmatic_trigger
conditions:
  - card: onoff
    device: { zone: House, name: Guest Mode }
    group: group1
    inverted: true
  - card: homey:manager:logic:equal_boolean
    group: group2
    droptoken: { device: { zone: House, name: Guest Mode }, capability: onoff }
actions:
  - card: "off"
    device: { zone: House, name: Guest Mode }
    group: then
    delay: { multiplier: 1, number: "5" }
  - card: homey:manager:flow:programmatic_trigger_string_tag
    group: then
    args: { flow: Mark Done, string: evening }
  - card: homey:manager:notifications:create_notification
    group: else
    args: { text: "Already off, [[var:dashboardUrl]]" }
`;

test('standard Flow: create (POST manager/flow/flow), then a no-op, then an update per card (PUT)', async () => {
  const dir = await repoDir();
  await mkdir(join(dir, VOICE), { recursive: true });
  await writeFile(join(dir, VOICE, 'Wind Down.flow.yml'), WIND_DOWN);
  const h = harness();
  assert.equal(await plan(h, dir), 2, h.text());
  assert.match(h.text(), /\+ flow Wind Down\n/);
  assert.doesNotMatch(h.text(), /warning/, 'a standard Flow in standardFlowFolder is no warning');
  assert.equal(await apply(h, dir), 0, h.text());
  const w = h.fake.writes();
  assert.deepEqual(
    w.map((r) => `${r.method} ${r.path}`),
    ['POST manager/flow/flowfolder', 'POST manager/flow/flow'],
  );
  const body = bodyOf(w[1]);
  const folder = Object.values(h.fake.store.folders).find((f) => f.name === 'Voice')!;
  const markDone = Object.values(h.fake.store.advancedflows).find((f) => f.name === 'Mark Done')!;
  const guestMode = Object.values(h.fake.store.devices).find((d) => d.name === 'Guest Mode')!;
  const aid = String(guestMode.id);
  assert.equal(body.folder, folder.id);
  assert.deepEqual(
    body.trigger,
    { id: 'homey:manager:flow:programmatic_trigger', args: {} },
    'args always sent',
  );
  const conditions = body.conditions as Rec[];
  const actions = body.actions as Rec[];
  assert.deepEqual(
    conditions.map((c) => [c.id, c.group, c.inverted]),
    [
      [`homey:device:${aid}:onoff`, 'group1', true],
      ['homey:manager:logic:equal_boolean', 'group2', false],
    ],
  );
  assert.equal(conditions[1]?.droptoken, `homey:device:${aid}|onoff`);
  assert.deepEqual(
    actions.map((a) => a.group),
    ['then', 'then', 'else'],
  );
  assert.deepEqual(actions[0]?.delay, { multiplier: 1, number: '5' });
  assert.deepEqual((actions[1]?.args as Rec).flow, {
    id: markDone.id,
    name: 'Mark Done',
    type: 'advanced',
  });
  assert.match(
    String((actions[2]?.args as Rec).text),
    /^Already off, \[\[homey:manager:logic\|[0-9a-f-]{36}\]\]$/,
  );
  const created = Object.values(h.fake.store.flows ?? {}).find((f) => f.name === 'Wind Down');
  assert.deepEqual(
    (await readLock(dir))['flows/Voice/Wind Down.flow.yml'],
    { id: created?.id },
    "a standard Flow's lock entry is its new id alone: no card uuids",
  );

  const after = h.fake.store;
  const h2 = harness(after);
  assert.equal(await plan(h2, dir), 0, h2.text());
  assert.match(h2.text(), /No changes/);

  await editYaml(dir, `${VOICE}/Wind Down.flow.yml`, (f) => {
    ((f.actions as MObj[])[2]!.args as MObj).text = 'Already off';
  });
  const h3 = harness(after);
  assert.equal(await plan(h3, dir), 2, h3.text());
  assert.match(
    h3.text(),
    /~ flow Wind Down\n\s+~ actions\[2\] homey:manager:notifications:create_notification \(else\)\n\s+- args: \{ text: "Already off, \[\[var:dashboardUrl\]\]" \}\n\s+\+ args: \{ text: Already off \}\nPlan/,
  );
  assert.equal(await apply(h3, dir), 0, h3.text());
  const put = h3.fake.writes();
  assert.deepEqual(
    put.map((r) => `${r.method} ${r.path}`),
    [`PUT manager/flow/flow/${Object.keys(after.flows)[0]}`],
  );
  assert.equal(((bodyOf(put[0]).actions as Rec[])[2]?.args as Rec).text, 'Already off');

  // A card added and one removed: listed per card.
  await editYaml(dir, `${VOICE}/Wind Down.flow.yml`, (f) => {
    (f.conditions as MObj[]).splice(0, 1);
    (f.actions as MObj[]).push({
      card: 'homey:manager:notifications:create_notification',
      group: 'then',
      args: { text: 'Sleep well' },
    });
  });
  const h4 = harness(h3.fake.store);
  assert.equal(await plan(h4, dir), 2, h4.text());
  assert.match(
    h4.text(),
    /- conditions\[0\] onoff \(House \/ Guest Mode\) \(group1\) {2}\(removed\)/,
  );
  assert.match(
    h4.text(),
    /\+ actions\[3\] homey:manager:notifications:create_notification \(then\) {2}\(new card\)/,
  );
});

const STD =
  'name: Std\nenabled: false\ntrigger:\n  card: homey:manager:flow:programmatic_trigger\nconditions: []\nactions: []\n';

test('standard Flow outside standardFlowFolder: applied, with a warning; without the setting, no warning', async () => {
  const dir = await repoDir();
  await writeFile(join(dir, 'flows/Std.flow.yml'), STD);
  const h = harness();
  assert.equal(await plan(h, dir), 2, h.text());
  assert.match(h.text(), /warning: flows\/Std\.flow\.yml: a standard Flow outside "Voice"/);
  await writeFile(join(dir, 'homey.yml'), dump({ secrets: [SAMPLE_SECRET_RULE] }));
  const h2 = harness();
  assert.equal(await plan(h2, dir), 2, h2.text());
  assert.doesNotMatch(h2.text(), /warning/);
});

test('type change advanced -> standard: create, then delete the old one, in one run without --prune; the Flow that starts it is re-resolved', async () => {
  const dir = await repoDir();
  const old = flowByName(baseLists(), 'Mark Done');
  const morningId = String(flowByName(baseLists(), 'Morning Routine').id);
  await rm(join(dir, 'flows/Mark Done.advancedflow.yml'));
  await mkdir(join(dir, VOICE), { recursive: true });
  await writeFile(
    join(dir, VOICE, 'Mark Done.flow.yml'),
    'name: Mark Done\nenabled: true\ntrigger:\n  card: homey:manager:flow:programmatic_trigger_string_tag\nconditions: []\nactions:\n  - card: homey:manager:notifications:create_notification\n    group: then\n    args: { text: "[[string]]" }\n',
  );
  const h = harness();
  assert.equal(await plan(h, dir), 2, h.text());
  assert.match(
    h.text(),
    /-\/\+ flow Mark Done {2}\(type change: replaces the advancedflow on the Homey -- delete \+ create\)\n\s+type change advanced → standard: Homey cannot convert a Flow in place/,
  );
  assert.match(
    h.text(),
    /~ advancedflow Morning Routine\n\s+args\.flow Mark Done: re-resolved to the new standard Flow \(type change\)/,
  );
  assert.match(h.text(), /1 type change\(s\) \(delete \+ create\)/);
  assert.doesNotMatch(h.text(), /delete candidate/, 'the old Flow is not a --prune matter');

  // Its starter outside the paths: an error before any write.
  const h1 = harness();
  assert.equal(await apply(h1, dir, { paths: [VOICE] }), 1);
  assert.match(
    h1.text(),
    /Advanced Flow "Morning Routine" on the Homey starts "Mark Done", whose type changes, but its file is not among the paths/,
  );
  assert.equal(h1.fake.writes().length, 0);

  const h2 = harness();
  assert.equal(await apply(h2, dir), 0, h2.text());
  const w = h2.fake.writes();
  assert.deepEqual(
    w.map((r) => `${r.method} ${r.path}`),
    [
      'POST manager/flow/flowfolder',
      'POST manager/flow/flow',
      `DELETE manager/flow/advancedflow/${String(old.id)}`,
      `PUT manager/flow/advancedflow/${morningId}`,
    ],
  );
  const created = Object.values(h2.fake.store.flows).find((f) => f.name === 'Mark Done')!;
  const starts = Object.values(cardsOf(bodyOf(w[3]))).filter(
    (c) => ((c.args as Rec | undefined)?.flow as Rec | undefined)?.name === 'Mark Done',
  );
  assert.ok(starts.length > 0);
  for (const c of starts)
    assert.deepEqual((c.args as Rec).flow, {
      id: created.id,
      name: 'Mark Done',
      type: 'standard',
    });
  assert.ok(!(String(old.id) in h2.fake.store.advancedflows));
  const lock = await readLock(dir);
  assert.ok(
    !('flows/Mark Done.advancedflow.yml' in lock),
    "the old Advanced Flow's lock entry is retired",
  );
  assert.ok(MORNING in lock);

  const h3 = harness(h2.fake.store);
  assert.equal(await plan(h3, dir), 0, h3.text());
});

test('type change standard -> advanced: POST advancedflow, then DELETE manager/flow/flow/<id>; the lock gets the new entry', async () => {
  const dir = await repoDir();
  const l = baseLists();
  const sid = 'd0000000-0000-4000-8000-000000000077';
  l.flows = {
    [sid]: {
      id: sid,
      name: 'Swap',
      folder: null,
      enabled: true,
      trigger: { id: 'homey:manager:flow:programmatic_trigger', args: {} },
      conditions: [],
      actions: [],
    },
  };
  await writeFile(
    join(dir, 'flows/Swap.advancedflow.yml'),
    'name: Swap\nenabled: true\ncards:\n  c1:\n    type: trigger\n    card: homey:manager:flow:programmatic_trigger\n    x: 0\n    y: 0\n',
  );
  const h = harness(l);
  assert.equal(await apply(h, dir), 0, h.text());
  assert.match(h.text(), /type change standard → advanced/);
  assert.deepEqual(
    h.fake.writes().map((r) => `${r.method} ${r.path}`),
    ['POST manager/flow/advancedflow', `DELETE manager/flow/flow/${sid}`],
  );
  assert.deepEqual(
    Object.keys((await readLock(dir))['flows/Swap.advancedflow.yml']!.cards as Obj),
    ['c1'],
  );
});

test('a type change in a cycle of Flows that start each other: an error before any write', async () => {
  const dir = await repoDir();
  // Mark Done (replaced by a standard Flow) starts Morning Routine, which starts Mark Done.
  await rm(join(dir, 'flows/Mark Done.advancedflow.yml'));
  await mkdir(join(dir, VOICE), { recursive: true });
  await writeFile(
    join(dir, VOICE, 'Mark Done.flow.yml'),
    'name: Mark Done\nenabled: true\ntrigger:\n  card: homey:manager:flow:programmatic_trigger_string_tag\nconditions: []\nactions:\n  - card: homey:manager:flow:programmatic_trigger\n    group: then\n    args: { flow: Morning Routine }\n',
  );
  const h = harness();
  assert.equal(await apply(h, dir), 1);
  assert.match(h.text(), /cycle .* gets a new id/);
  assert.equal(h.fake.writes().length, 0);
});

test('one Flow per name in the files: X.flow.yml beside X.advancedflow.yml is an error', async () => {
  const dir = await repoDir();
  await writeFile(
    join(dir, 'flows/Morning Routine.flow.yml'),
    STD.replace('Std', 'Morning Routine'),
  );
  const h = harness();
  assert.equal(await plan(h, dir), 1);
  assert.match(
    h.text(),
    /"Morning Routine" is also flows\/Morning Routine\.(advanced)?flow\.yml -- one Flow per name/,
  );
});

test("rule (d): a credential typed in clear into a Homey Flow is redacted in plan's diff", async () => {
  const dir = await repoDir();
  const lists = baseLists();
  const markDone = flowByName(lists, 'Mark Done');
  const http = Object.values(cardsOf(markDone)).find(
    (c) => c.id === 'homey:manager:logic:http_advanced',
  )!;
  (http.args as Rec).headers = AUTH_VALUE;
  const h = harness(lists);
  assert.equal(await plan(h, dir), 2, h.text());
  assert.match(h.text(), /<redacted: a literal secret>/);
  assert.ok(!h.text().includes(AUTH_VALUE.split(' ').pop() ?? ''), 'the value is in no output');
});

test('a path that selects nothing is an error, not an all-clear', async () => {
  const dir = await repoDir();
  const h = harness();
  assert.equal(await plan(h, dir, ['../flows/Morning Routine.advancedflow.yml']), 1);
  assert.match(h.text(), /no file plan reads and no Flow on the Homey/);
  const h2 = harness();
  assert.equal(await plan(h2, dir, [MORNING, 'variables.yml', 'flows']), 0, h2.text());
  // A Flow whose file was deleted: its path still selects it, as a delete candidate.
  const h3 = harness(listsWithExtras());
  assert.equal(await plan(h3, dir, ['flows/Stale.advancedflow.yml']), 0, h3.text());
  assert.match(h3.text(), /- advancedflow Stale/);
});

// ---------------------------------------------------------------- exit code

test('plan exits 2 only when apply with the same flags would write: delete candidates count with --prune', async () => {
  const dir = await repoDir();
  const h = harness(listsWithExtras());
  assert.equal(await plan(h, dir), 0, h.text());
  assert.match(h.text(), /delete candidate: only with --prune/);
  assert.match(h.text(), /Nothing to apply without --prune/);
  const h2 = harness(listsWithExtras());
  assert.equal(await plan(h2, dir, [], true), 2, h2.text());
  assert.match(h2.text(), /Plan: 0 to create, 0 to update, 3 to delete/);
  assert.ok(h2.fake.requests.every((r) => r.method === 'GET'));
});

// ---------------------------------------------------------------- flow folders

const FOLDER = (id: string, name: string, parent: string | null = null): Rec => ({
  id,
  name,
  parent,
});
const F_LIGHTS = 'd0000000-0000-4000-8000-000000000001';
const F_SOIREE = 'd0000000-0000-4000-8000-000000000002';
const F_EMPTY = 'd0000000-0000-4000-8000-000000000003';
const CLEAR = 'flows/Mark Done.advancedflow.yml';

const moveFile = async (dir: string, from: string, to: string): Promise<void> => {
  const text = await readFile(join(dir, from), 'utf8');
  await mkdir(join(dir, to, '..'), { recursive: true });
  await writeFile(join(dir, to), text);
  await rm(join(dir, from));
};

test('folders: nested paths are created parents first, before the Flow, which lands in the new folder', async () => {
  const dir = await repoDir();
  await moveFile(dir, CLEAR, 'flows/Tasks/Archive/Mark Done.advancedflow.yml');
  const hp = harness();
  assert.equal(await plan(hp, dir), 2, hp.text());
  assert.match(hp.text(), /\+ folder Tasks\n/);
  assert.match(hp.text(), /\+ folder Tasks\/Archive\n/);
  assert.match(hp.text(), /~ advancedflow Mark Done\n\s+folder: \(top level\) → Tasks\/Archive/);
  assert.doesNotMatch(hp.text(), /new card/, 'the moved file keeps its cards (old lock entry)');

  const lockBefore = await readLock(dir);
  const h = harness();
  assert.equal(await apply(h, dir), 0, h.text());
  const w = h.fake.writes();
  assert.deepEqual(w.map((r) => `${r.method} ${r.path}`).slice(0, 2), [
    'POST manager/flow/flowfolder',
    'POST manager/flow/flowfolder',
  ]);
  assert.deepEqual(w[0]?.body, { name: 'Tasks' });
  const errorsFolder = Object.values(h.fake.store.folders).find((f) => f.name === 'Tasks')!;
  const cleanup = Object.values(h.fake.store.folders).find((f) => f.name === 'Archive')!;
  assert.deepEqual(w[1]?.body, { name: 'Archive', parent: errorsFolder.id });
  assert.equal(cleanup.parent, errorsFolder.id);
  assert.equal(w[2]?.method, 'PUT');
  assert.equal(bodyOf(w[2]).folder, cleanup.id);
  assert.deepEqual(
    Object.keys(cardsOf(bodyOf(w[2]))).toSorted(),
    Object.values(lockBefore[CLEAR]!.cards as Obj).toSorted(),
    'same card uuids',
  );
  const lock = await readLock(dir);
  assert.ok(!(CLEAR in lock), 'the old entry moved');
  assert.deepEqual(lock['flows/Tasks/Archive/Mark Done.advancedflow.yml'], lockBefore[CLEAR]);
});

const listsWithFolders = (): Lists => {
  const l = baseLists();
  l.folders = {
    [F_LIGHTS]: FOLDER(F_LIGHTS, 'Lights'),
    [F_SOIREE]: FOLDER(F_SOIREE, 'Soirée', F_LIGHTS),
    [F_EMPTY]: FOLDER(F_EMPTY, 'Empty'),
  };
  flowByName(l, 'Mark Done').folder = F_SOIREE;
  return l;
};

test('folders: a Flow moved out lets its old folders be pruned (children first); without --prune nothing changes', async () => {
  const dir = await repoDir(); // Mark Done's file is at the top level; on the Homey it is in Lights/Soirée
  const hp = harness(listsWithFolders());
  assert.equal(await plan(hp, dir), 2, 'the move is a write');
  assert.match(hp.text(), /folder: Lights\/Soirée → \(top level\)/);
  assert.match(hp.text(), /- folder Lights\/Soirée {2}\(delete candidate: only with --prune\)/);
  assert.match(hp.text(), /- folder Empty {2}\(delete candidate/);

  const h = harness(listsWithFolders());
  assert.equal(await apply(h, dir), 0, h.text());
  assert.deepEqual(
    h.fake.writes().map((r) => r.method),
    ['PUT'],
    'without --prune: only the move',
  );
  assert.equal(Object.keys(h.fake.store.folders).length, 3);

  // All three folders the Homey has: more than a quarter of the kind, so --prune-many too.
  const h1 = harness(listsWithFolders());
  assert.equal(await apply(h1, dir, { prune: true }), 1, h1.text());
  assert.match(h1.text(), /3 of 3 folder\(s\) on the Homey: .* needs --prune-many/);
  assert.deepEqual(h1.fake.writes(), []);
  const h2 = harness(listsWithFolders());
  assert.equal(await apply(h2, dir, { prune: true, pruneMany: true }), 0, h2.text());
  assert.deepEqual(
    h2.fake.writes().map((r) => `${r.method} ${r.path}`),
    [
      `PUT manager/flow/advancedflow/${String(flowByName(baseLists(), 'Mark Done').id)}`,
      `DELETE manager/flow/flowfolder/${F_SOIREE}`,
      // Deepest first, then by path: Empty before Lights.
      `DELETE manager/flow/flowfolder/${F_EMPTY}`,
      `DELETE manager/flow/flowfolder/${F_LIGHTS}`,
    ],
  );
  assert.deepEqual(h2.fake.store.folders, {});
});

test('folders: a folder that still holds a Flow with a file is never pruned; a standard Flow without one is pruned like any', async () => {
  const dir = await repoDir();
  const l = listsWithFolders();
  const remaining = {
    id: 'd0000000-0000-4000-8000-000000000009',
    name: 'Remaining',
    folder: F_SOIREE,
    enabled: false,
    trigger: { id: 'homey:manager:flow:programmatic_trigger' },
    conditions: [],
    actions: [],
  };
  l.flows = { [remaining.id]: remaining };
  await mkdir(join(dir, 'flows/Lights/Soirée'), { recursive: true });
  await writeFile(
    join(dir, 'flows/Lights/Soirée/Remaining.flow.yml'),
    STD.replace('Std', 'Remaining'),
  );
  await writeFile(join(dir, 'homey.yml'), dump({ secrets: [SAMPLE_SECRET_RULE] }));
  const h = harness(l);
  assert.equal(await apply(h, dir, { prune: true }), 0, h.text());
  assert.doesNotMatch(h.text(), /folder Lights/);
  assert.deepEqual(
    h.fake
      .writes()
      .filter((r) => r.method === 'DELETE')
      .map((r) => r.path),
    [`manager/flow/flowfolder/${F_EMPTY}`],
    'only the empty one',
  );
  await rm(join(dir, 'flows/Lights'), { recursive: true });
  const h2 = harness(l);
  assert.equal(await plan(h2, dir), 2, h2.text());
  assert.match(h2.text(), /- flow Remaining {2}\(delete candidate: only with --prune\)/);
  const h3 = harness(l);
  assert.equal(await apply(h3, dir, { prune: true, pruneMany: true }), 0, h3.text());
  const deleted = h3.fake
    .writes()
    .filter((r) => r.method === 'DELETE')
    .map((r) => r.path);
  assert.deepEqual(
    deleted.slice(0, 2),
    [`manager/flow/flow/${remaining.id}`, `manager/flow/flowfolder/${F_SOIREE}`],
    'the Flow, then its emptied folder',
  );
});

test('folders: the write client allows create and delete only -- no rename', () => {
  assert.ok(checkWrite('POST', 'manager/flow/flowfolder', { name: 'A' }, () => false).ok);
  assert.ok(checkWrite('DELETE', 'manager/flow/flowfolder/x', undefined, () => false).ok);
  assert.ok(!checkWrite('PUT', 'manager/flow/flowfolder/x', { name: 'B' }, () => false).ok);
});

test('folders: an empty folder on the Homey without a file is a candidate -- plan exit 0, apply writes nothing without --prune', async () => {
  const dir = await repoDir();
  const l = baseLists();
  l.folders = { [F_EMPTY]: FOLDER(F_EMPTY, 'Empty') };
  const h = harness(l);
  assert.equal(await plan(h, dir), 0, h.text());
  assert.match(h.text(), /- folder Empty {2}\(delete candidate: only with --prune\)/);
  const h2 = harness(l);
  assert.equal(await plan(h2, dir, [], true), 2);
  const h3 = harness(l);
  assert.equal(await apply(h3, dir), 0);
  assert.equal(h3.fake.writes().length, 0);
});

// ---------------------------------------------------------------- device groups

const GROUP = 'homey:virtualdrivergroup:driver';
const LOUNGE = '777247c8-e3ef-4826-9fe8-63ff0a25cee4';
const FLOOR_LAMP = '4406cdc5-db95-44b4-be52-dbc6b8b7d5f6'; // socket with virtualClass light
const SOFA_LAMP = '391a02dd-9c8e-4ef7-a4bd-96bbcefabd9f'; // the same
const TV_SOCKET = 'c14c2293-0923-4c2b-9143-9e3768cca171'; // socket without a virtualClass
const GID = 'e0000000-0000-4000-8000-000000000010';
const groupEntry = (members: readonly string[], name = 'Lounge Lights'): string =>
  `- name: ${name}\n  zone: House/Ground Floor/Lounge\n  group: { class: light, members: [${members.join(', ')}] }\n`;
const listsWithGroup = (memberIds: readonly string[] = [FLOOR_LAMP, SOFA_LAMP]): Lists => {
  const l = baseLists();
  l.devices![GID] = {
    id: GID,
    name: 'Lounge Lights',
    zone: LOUNGE,
    class: 'light',
    driverId: GROUP,
    driverUri: 'homey:manager:vdevice',
    virtualClass: null,
    settings: { deviceIds: memberIds },
  };
  return l;
};

test('groups: create with POST manager/devices/group, members by name in the zone; then a no-op', async () => {
  const dir = await repoDir();
  await appendText(dir, 'devices.yml', groupEntry(['Floor Lamp', 'Sofa Lamp']));
  const hp = harness();
  assert.equal(await plan(hp, dir), 2, hp.text());
  assert.match(hp.text(), /\+ group House\/Ground Floor\/Lounge \/ Lounge Lights/);
  assert.match(hp.text(), /\+ member Floor Lamp\n.*\+ member Sofa Lamp/);

  const h = harness();
  assert.equal(await apply(h, dir), 0, h.text());
  const w = h.fake.writes();
  assert.equal(w.length, 1);
  assert.deepEqual([w[0]?.method, w[0]?.path], ['POST', 'manager/devices/group']);
  assert.deepEqual(
    w[0]?.body,
    {
      name: 'Lounge Lights',
      class: 'light',
      zoneId: LOUNGE,
      deviceIds: [FLOOR_LAMP, SOFA_LAMP],
    },
    'members in name order',
  );

  const after = harness({ ...baseLists(), devices: h.fake.store.devices });
  assert.equal(await plan(after, dir), 0, after.text());
  assert.match(after.text(), /No changes/);
});

test('groups: member order is not a diff', async () => {
  const dir = await repoDir();
  await appendText(dir, 'devices.yml', groupEntry(['Sofa Lamp', 'Floor Lamp']));
  const h = harness(listsWithGroup([FLOOR_LAMP, SOFA_LAMP]));
  assert.equal(await plan(h, dir), 0, h.text());
  const h2 = harness(listsWithGroup([SOFA_LAMP, FLOOR_LAMP]));
  assert.equal(await plan(h2, dir), 0, h2.text());
});

test('groups: a member added and one removed -- one PUT with the full deviceIds, never a name', async () => {
  const dir = await repoDir();
  await appendText(dir, 'devices.yml', groupEntry(['Floor Lamp', 'TV Socket']));
  // TV Socket has no virtualClass in the sample: give it one.
  const lists = listsWithGroup([FLOOR_LAMP, SOFA_LAMP]);
  lists.devices![TV_SOCKET]!.virtualClass = 'light';
  const hp = harness(lists);
  assert.equal(await plan(hp, dir), 2, hp.text());
  assert.match(
    hp.text(),
    /~ group House\/Ground Floor\/Lounge \/ Lounge Lights\n\s+\+ member TV Socket\n\s+- member Sofa Lamp/,
  );
  const h = harness(lists);
  assert.equal(await apply(h, dir), 0, h.text());
  const w = h.fake.writes();
  assert.deepEqual(
    w.map((r) => `${r.method} ${r.path}`),
    [`PUT manager/devices/group/${GID}`],
  );
  assert.deepEqual(w[0]?.body, { deviceIds: [FLOOR_LAMP, TV_SOCKET] });
  assert.deepEqual((h.fake.store.devices[GID]!.settings as Rec).deviceIds, [FLOOR_LAMP, TV_SOCKET]);
});

test('groups: a member that is a virtual device created in the same apply -- device first, then the group', async () => {
  const dir = await repoDir();
  await appendText(
    dir,
    'devices.yml',
    `- name: Lamp Switch\n  zone: House/Ground Floor/Lounge\n  driver: ${SOCKET}\n  class: socket\n  virtualClass: light\n`,
  );
  await appendText(dir, 'devices.yml', groupEntry(['Floor Lamp', 'Lamp Switch']));
  const h = harness();
  assert.equal(await apply(h, dir), 0, h.text());
  const w = h.fake.writes();
  const pair = w.findIndex((r) => r.path === 'manager/drivers/pairsession');
  const grp = w.findIndex((r) => r.path === 'manager/devices/group');
  assert.ok(pair >= 0 && grp > pair, 'the virtual device before the group');
  const lamp = Object.values(h.fake.store.devices).find((d) => d.name === 'Lamp Switch')!;
  assert.deepEqual(bodyOf(w[grp]).deviceIds, [FLOOR_LAMP, lamp.id]);
});

test('groups: a Flow may use a group the same apply creates', async () => {
  const dir = await repoDir();
  await appendText(dir, 'devices.yml', groupEntry(['Floor Lamp']));
  await writeFile(
    join(dir, 'flows/Group User.advancedflow.yml'),
    'name: Group User\nenabled: false\ncards:\n  c1:\n    type: action\n    card: "on"\n    device: { zone: House/Ground Floor/Lounge, name: Lounge Lights }\n    x: 0\n    y: 0\n',
  );
  const h = harness();
  assert.equal(await apply(h, dir), 0, h.text());
  const w = h.fake.writes();
  const grp = w.findIndex((r) => r.path === 'manager/devices/group');
  const flow = w.findIndex((r) => r.path === 'manager/flow/advancedflow');
  assert.ok(grp >= 0 && flow > grp, 'the group before the Flow that uses it');
  const g = Object.values(h.fake.store.devices).find((d) => d.driverId === GROUP)!;
  assert.ok(
    Object.values(cardsOf(bodyOf(w[flow]))).some((c) => c.id === `homey:device:${String(g.id)}:on`),
  );
});

test('groups: a group on the Homey without an entry is a delete candidate, deleted only with --prune', async () => {
  const dir = await repoDir();
  const h = harness(listsWithGroup());
  assert.equal(await plan(h, dir), 0, h.text());
  assert.match(
    h.text(),
    /- group House\/Ground Floor\/Lounge \/ Lounge Lights {2}\(delete candidate: only with --prune\)/,
  );
  const h1 = harness(listsWithGroup());
  assert.equal(await apply(h1, dir), 0, h1.text());
  assert.equal(h1.fake.writes().length, 0);
  const h2 = harness(listsWithGroup());
  assert.equal(await apply(h2, dir, { prune: true }), 0, h2.text());
  assert.deepEqual(
    h2.fake.writes().map((r) => `${r.method} ${r.path}`),
    [`DELETE manager/devices/device/${GID}`],
  );
  assert.ok(!(GID in h2.fake.store.devices));
  assert.ok(FLOOR_LAMP in h2.fake.store.devices, 'its members stay');
});

test('groups: a member not found, in another zone, or of another class is an error; nothing written', async () => {
  const dir = await repoDir();
  await appendText(
    dir,
    'devices.yml',
    groupEntry(['Floor Lamp', 'Missing', 'Reading Lamp', 'Desk Fan']),
  );
  const h = harness();
  assert.equal(await apply(h, dir), 1);
  const t = h.text();
  assert.match(
    t,
    /group House\/Ground Floor\/Lounge \/ "Lounge Lights": member "Missing": not found/,
  );
  assert.match(
    t,
    /member "Reading Lamp": not in House\/Ground Floor\/Lounge but in House\/Ground Floor\/Den -- a group's members are in its zone/,
  );
  assert.match(
    t,
    /member "Desk Fan": class socket -- a light group takes class light or virtualClass light/,
  );
  assert.equal(h.fake.writes().length, 0);
});

test("groups: a virtual device at the group's zone and name is an error that names the two steps", async () => {
  const dir = await repoDir();
  await appendText(
    dir,
    'devices.yml',
    '- name: Movie Night\n  zone: House/Ground Floor/Lounge\n  group: { class: light, members: [Floor Lamp] }\n',
  );
  // The file keeps the virtual socket Movie Night too: the same zone and name twice is an error first.
  const h = harness();
  assert.equal(await plan(h, dir), 1);
  assert.match(h.text(), /House\/Ground Floor\/Lounge \/ "Movie Night" twice/);
  await editList(dir, 'devices.yml', (list) => list.filter((d) => d.group));
  const h2 = harness();
  assert.equal(await plan(h2, dir), 1);
  assert.match(
    h2.text(),
    /group House\/Ground Floor\/Lounge \/ "Movie Night": the device on the Homey has driver homey:virtualdrivervirtualsocket:driver -- a virtual device cannot become a group in place: remove it from devices.yml and apply --prune first/,
  );
});

test('groups: the write client -- create and members only, never a name; delete only of a group', () => {
  const isGroup = (id: string): boolean => id === 'g';
  const no = (): boolean => false;
  const ok = (m: string, p: string, b: unknown): boolean => checkWrite(m, p, b, no, isGroup).ok;
  const why = (m: string, p: string, b: unknown): string => {
    const r = checkWrite(m, p, b, no, isGroup);
    return r.ok ? '' : r.error;
  };
  assert.ok(
    ok('POST', 'manager/devices/group', { name: 'G', class: 'light', zoneId: 'z', deviceIds: [] }),
  );
  assert.ok(
    !ok('POST', 'manager/devices/group', {
      name: 'G',
      class: 'light',
      zoneId: 'z',
      deviceIds: [],
      iconOverride: 'x',
    }),
  );
  assert.ok(ok('PUT', 'manager/devices/group/g', { deviceIds: ['a'] }));
  assert.match(
    why('PUT', 'manager/devices/group/g', { name: 'New', deviceIds: ['a'] }),
    /deviceIds only/,
  );
  assert.match(
    why('PUT', 'manager/devices/group/paired', { deviceIds: ['a'] }),
    /not a device group/,
  );
  assert.ok(ok('DELETE', 'manager/devices/device/g', undefined));
  assert.match(
    why('PUT', 'manager/devices/device/g', { zone: 'z' }),
    /never touches paired hardware/,
  );
  assert.match(
    why('DELETE', 'manager/devices/group/g/device/a', undefined),
    /not a write apply makes/,
  );
  assert.match(
    why('POST', 'manager/drivers/pairsession', { type: 'pair', driverId: GROUP }),
    /virtual driver/,
  );
});

// ---------------------------------------------------------------- alarms named by Flows

const ALARM_ID = 'a0000000-0000-4000-8000-000000000001';
const DAWN_YML = '- name: Dawn\n  time: "06:30"\n  weekdays: [monday, tuesday]\n';
const dawnOnHomey = (): Lists => ({
  ...baseLists(),
  alarms: {
    [ALARM_ID]: {
      id: ALARM_ID,
      name: 'Dawn',
      time: '06:30',
      enabled: true,
      repetition: {
        monday: true,
        tuesday: true,
        wednesday: false,
        thursday: false,
        friday: false,
        saturday: false,
        sunday: false,
      },
    },
  },
});
const RISE = (alarm: string): string => `name: Rise
enabled: false
cards:
  c1:
    type: trigger
    card: homey:manager:alarms:specific_alarm_offset_is_due
    args: { alarm: "${alarm}", minutes: 20 }
    x: 0
    y: 0
    outputSuccess: [c2]
  c2:
    type: action
    card: homey:manager:notifications:create_notification
    args: { text: Soon }
    x: 400
    y: 0
`;
const offsetCard = (body: Rec): Rec | undefined =>
  Object.values(cardsOf(body)).find(
    (c) => c.id === 'homey:manager:alarms:specific_alarm_offset_is_due',
  );

test('alarms: a Flow names an alarm on the Homey by @alarm(…); plan resolves it, apply sends { id, name } and minutes', async () => {
  const dir = await repoDir();
  await appendText(dir, 'alarms.yml', DAWN_YML);
  await writeFile(join(dir, 'flows/Rise.advancedflow.yml'), RISE('@alarm(Dawn)'));
  const hp = harness(dawnOnHomey());
  assert.equal(await plan(hp, dir), 2, hp.text());
  assert.match(hp.text(), /\+ advancedflow Rise/);
  assert.doesNotMatch(hp.text(), /alarm Dawn/, 'the alarm itself is unchanged');
  const h = harness(dawnOnHomey());
  assert.equal(await apply(h, dir), 0, h.text());
  const w = h.fake.writes();
  assert.equal(w.length, 1);
  assert.deepEqual(offsetCard(bodyOf(w[0]))?.args, {
    alarm: { id: ALARM_ID, name: 'Dawn' },
    minutes: 20,
  });
  // And back: the Homey's Flow exports to the file's form, so a second plan is a no-op.
  const h2 = harness(h.fake.store);
  assert.equal(await plan(h2, dir), 0, h2.text());
});

test('alarms: a Flow may name an alarm the same apply creates -- alarm first, then the Flow with its new id', async () => {
  const dir = await repoDir();
  await appendText(dir, 'alarms.yml', DAWN_YML);
  await writeFile(join(dir, 'flows/Rise.advancedflow.yml'), RISE('@alarm(Dawn)'));
  const hp = harness();
  assert.equal(await plan(hp, dir), 2, hp.text());
  assert.match(hp.text(), /Plan: 2 to create/);
  const h = harness();
  assert.equal(await apply(h, dir), 0, h.text());
  const w = h.fake.writes();
  const alarm = w.findIndex((r) => r.method === 'POST' && r.path === 'manager/alarms/alarm');
  const flow = w.findIndex((r) => r.method === 'POST' && r.path === 'manager/flow/advancedflow');
  assert.ok(alarm >= 0 && flow > alarm, 'the alarm before the Flow that names it');
  const created = Object.values(h.fake.store.alarms).find((a) => a.name === 'Dawn')!;
  assert.deepEqual(offsetCard(bodyOf(w[flow]))?.args, {
    alarm: { id: created.id, name: 'Dawn' },
    minutes: 20,
  });
});

test('alarms: @alarm(…) of an alarm neither on the Homey nor in alarms.yml is a plan problem; apply writes nothing', async () => {
  const dir = await repoDir();
  await writeFile(join(dir, 'flows/Rise.advancedflow.yml'), RISE('@alarm(Missing)'));
  const h = harness(dawnOnHomey());
  assert.equal(await plan(h, dir, ['flows']), 1);
  assert.match(h.text(), /flows\/Rise\.advancedflow\.yml: alarm "Missing": not found/);
  const h2 = harness(dawnOnHomey());
  assert.equal(await apply(h2, dir, { paths: ['flows'] }), 1);
  assert.equal(h2.fake.writes().length, 0);
});

// ---------------------------------------------------------------- HomeyScript

const DARK = 'scripts/Is Dark Outside.js';
const LOUNGE_LIGHT = 'flows/Lounge Motion Light.advancedflow.yml';
const SCRIPTS = 'app/com.athom.homeyscript/script';
const DARK_ID = '7c1f3a52-0b8e-4d47-9a61-2f0c5e8d4b13';
const runCard = (body: Rec): Rec | undefined =>
  Object.values(cardsOf(body)).find((c) => c.id === 'homey:app:com.athom.homeyscript:run');
const scriptByName = (h: Harness, name: string): Rec | undefined =>
  Object.values(h.fake.store.scripts).find((s) => s.name === name);

test('scripts: a changed script is one PUT of its code -- never a name; then a no-op', async () => {
  const dir = await repoDir();
  await writeFile(join(dir, DARK), 'return true;\n');
  const hp = harness();
  assert.equal(await plan(hp, dir), 2, hp.text());
  assert.match(hp.text(), /scripts\/Is Dark Outside\.js\n {2}~ script Is Dark Outside/);
  assert.match(hp.text(), /- return hour >= 17 \|\| hour < 7;\n {6}\+ return true;/);
  const h = harness();
  assert.equal(await apply(h, dir), 0, h.text());
  assert.deepEqual(
    h.fake.writes().map((r) => [r.method, r.path, r.body]),
    [['PUT', `${SCRIPTS}/${DARK_ID}`, { code: 'return true;\n' }]],
  );
  assert.equal(await plan(harness(h.fake.store), dir), 0);
});

test('scripts: a Flow may run a script the same apply creates -- script first, then the Flow with its new id', async () => {
  const dir = await repoDir();
  await writeFile(join(dir, 'scripts/Is Cold.js'), 'return false;\n');
  await editYaml(dir, LOUNGE_LIGHT, (f) => {
    (f.cards as Record<string, MObj>).c2!.args = { script: '@script(Is Cold)' };
  });
  const hp = harness();
  assert.equal(await plan(hp, dir), 2, hp.text());
  assert.match(hp.text(), /\+ script Is Cold\n {6}\+ return false;/);
  assert.match(hp.text(), /~ advancedflow Lounge Motion Light/);
  const h = harness();
  assert.equal(await apply(h, dir), 0, h.text());
  const w = h.fake.writes();
  const script = w.findIndex((r) => r.method === 'POST' && r.path === SCRIPTS);
  const flow = w.findIndex((r) => r.method === 'PUT' && r.path.startsWith('manager/flow/'));
  assert.ok(script >= 0 && flow > script, 'the script before the Flow that runs it');
  assert.deepEqual(w[script]?.body, { name: 'Is Cold', code: 'return false;\n' });
  const created = scriptByName(h, 'Is Cold');
  assert.ok(created);
  assert.deepEqual(runCard(bodyOf(w[flow]))?.args, {
    script: { id: created.id, name: 'Is Cold' },
  });
  assert.equal(await plan(harness(h.fake.store), dir), 0, 'and back: a no-op');
});

test('scripts: @script(…) of a script neither on the Homey nor in the files is a plan problem; apply writes nothing', async () => {
  const dir = await repoDir();
  await editYaml(dir, LOUNGE_LIGHT, (f) => {
    (f.cards as Record<string, MObj>).c2!.args = { script: '@script(Missing)' };
  });
  const h = harness();
  assert.equal(await plan(h, dir), 1);
  assert.match(h.text(), /Lounge Motion Light\.advancedflow\.yml: script "Missing": not found/);
  const h2 = harness();
  assert.equal(await apply(h2, dir), 1);
  assert.equal(h2.fake.writes().length, 0);
});

test('scripts: one on the Homey without a file is a delete candidate, deleted only with --prune; example-* never', async () => {
  const dir = await repoDir();
  const lists = (): Lists => {
    const l = baseLists();
    l.scripts = { ...l.scripts, old: { id: 'old', name: 'Old Helper', code: 'log(0);\n' } };
    return l;
  };
  const hp = harness(lists());
  assert.equal(await plan(hp, dir), 0, hp.text());
  assert.match(hp.text(), /- script Old Helper {2}\(delete candidate: only with --prune\)/);
  assert.doesNotMatch(hp.text(), /example-hello-world/);
  const h = harness(lists());
  assert.equal(await apply(h, dir, { prune: true }), 0, h.text());
  assert.deepEqual(
    h.fake.writes().map((r) => [r.method, r.path]),
    [['DELETE', `${SCRIPTS}/old`]],
  );
  assert.ok('example-hello-world' in h.fake.store.scripts);
  // With paths, only a script whose file lies inside them.
  const h2 = harness(lists());
  assert.equal(await apply(h2, dir, { prune: true, paths: ['flows'] }), 0, h2.text());
  assert.equal(h2.fake.writes().length, 0);
  const h3 = harness(lists());
  assert.equal(await apply(h3, dir, { prune: true, paths: ['scripts/Old Helper.js'] }), 0);
  assert.equal(h3.fake.writes().length, 1);
  // A script a Flow file still runs is kept, even with --prune.
  await rm(join(dir, DARK));
  const h4 = harness(lists());
  assert.equal(await plan(h4, dir, [], true), 2, h4.text());
  assert.match(
    h4.text(),
    /- script Is Dark Outside {2}\(delete candidate, kept: a Flow file runs it \(@script\)\)/,
  );
});

test('scripts: no scripts directory -- not managed: nothing created, nothing deleted', async () => {
  const dir = await repoDir();
  await rm(join(dir, 'scripts'), { recursive: true });
  const h = harness();
  assert.equal(await plan(h, dir, [], true), 0, h.text());
  assert.match(h.text(), /No changes/);
  const h2 = harness();
  assert.equal(
    await plan(h2, dir, [DARK]),
    1,
    'a path to a script that is not managed selects nothing',
  );
  assert.match(h2.text(), /"scripts\/Is Dark Outside\.js": no file plan reads/);
});

test("scripts: a file named example-* is an error -- those are HomeyScript's own", async () => {
  const dir = await repoDir();
  await writeFile(join(dir, 'scripts/example-mine.js'), 'log(1);\n');
  const h = harness();
  assert.equal(await plan(h, dir), 1);
  assert.match(h.text(), /scripts\/example-mine\.js: example-\* scripts are HomeyScript's own/);
});

test('scripts: a key that may not read HomeyScript (403) -- script files and @script(…) are refused, not skipped', async () => {
  const forbidRead = { forbid: (m: string, p: string) => m === 'GET' && p.startsWith(SCRIPTS) };
  const dir = await repoDir();
  const h = harness(baseLists(), forbidRead);
  assert.equal(await plan(h, dir), 1);
  assert.match(
    h.text(),
    /scripts\/: the key may not read HomeyScript \(403\), so 1 script file\(s\) cannot be compared/,
  );
  assert.match(h.text(), /script "Is Dark Outside": the key may not read HomeyScript \(403\)/);
  const ha = harness(baseLists(), forbidRead);
  assert.equal(await apply(ha, dir), 1);
  assert.equal(ha.fake.writes().length, 0);
  // Neither script files nor a Flow that runs one: the rest plans, with a warning.
  await rm(join(dir, DARK));
  await rm(join(dir, LOUNGE_LIGHT));
  const h2 = harness(baseLists(), forbidRead);
  assert.equal(await plan(h2, dir), 0, h2.text());
  assert.match(
    h2.text(),
    /warning: scripts not compared: the key may not read HomeyScript \(403\)/,
  );
});

test("scripts: homey.yml scriptsDir -- plan reads that directory, and scripts/ is not HomeyScript's", async () => {
  const dir = await repoDir();
  await writeFile(
    join(dir, 'homey.yml'),
    dump({
      secrets: [SAMPLE_SECRET_RULE],
      standardFlowFolder: 'Voice',
      scriptsDir: 'homeyscripts',
    }),
  );
  await mkdir(join(dir, 'homeyscripts'));
  await cp(join(dir, DARK), join(dir, 'homeyscripts/Is Dark Outside.js'));
  await writeFile(join(dir, 'scripts/deploy.js'), 'console.log(1);\n');
  const h = harness();
  assert.equal(await plan(h, dir), 0, h.text());
  await writeFile(join(dir, 'homeyscripts/Is Dark Outside.js'), 'return true;\n');
  const h2 = harness();
  assert.equal(await plan(h2, dir, ['homeyscripts']), 2, h2.text());
  assert.match(h2.text(), /homeyscripts\/Is Dark Outside\.js\n {2}~ script Is Dark Outside/);
});

test('scripts: a 403 on a script write names HomeyScript, names the scope homey.app', async () => {
  const dir = await repoDir();
  await writeFile(join(dir, DARK), 'return true;\n');
  const h = harness(baseLists(), { forbid: (m, p) => m === 'PUT' && p.startsWith(SCRIPTS) });
  assert.equal(await apply(h, dir), 1);
  assert.match(
    h.text(),
    /PUT \/api\/app\/com\.athom\.homeyscript\/script\/[^:]+: HTTP 403 \(Missing Scopes\) -- the key may not do this: it needs the scope homey\.app/,
  );
});

test('scripts: the write client -- create {name, code}, update {code}, delete; never a run', () => {
  const no = () => false;
  assert.ok(checkWrite('POST', SCRIPTS, { name: 'A', code: 'x' }, no).ok);
  assert.ok(checkWrite('PUT', `${SCRIPTS}/s1`, { code: 'x' }, no).ok);
  assert.ok(checkWrite('DELETE', `${SCRIPTS}/s1`, undefined, no).ok);
  assert.match(
    errorOf(checkWrite('PUT', `${SCRIPTS}/s1`, { code: 'x', name: 'B' }, no)),
    /a script update sends code only/,
  );
  assert.match(errorOf(checkWrite('POST', SCRIPTS, { name: 'A' }, no)), /sends code and name only/);
  assert.match(errorOf(checkWrite('POST', `${SCRIPTS}/s1/run`, {}, no)), /not a write apply makes/);
  assert.match(
    errorOf(checkWrite('POST', `${SCRIPTS}/s1`, { name: 'A', code: 'x' }, no)),
    /not a write/,
  );
});

// Keeps the helpers' types honest: a value read back from a plan's YAML is plain data.
test('fixture sanity: the expected files load', () => {
  const lock = unwrap(load(readFileSync(fixture('expected/flows.lock.yml'), 'utf8')));
  assert.ok(isRecord(lock));
  assert.ok(Object.keys(lock).includes(MORNING));
});
