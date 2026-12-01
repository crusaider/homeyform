// The resolver both ways: raw -> file -> raw equals the raw input minus what the export drops.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildContext, type Context } from '../src/core/context.js';
import {
  exportAdvancedFlow,
  exportStandardFlow,
  importAdvancedFlow,
  importStandardFlow,
  mintFromLock,
  standardWriteBody,
  withoutComputed,
} from '../src/core/flows.js';
import { snap } from '../src/core/grid.js';
import { isRecord, str, type Obj, type Value } from '../src/core/json.js';
import { exportAlarms, importAlarms } from '../src/core/alarms.js';
import { exportDevices, importDevices } from '../src/core/devices.js';
import { exportScripts } from '../src/core/scripts.js';
import { exportVariables, importVariables } from '../src/core/variables.js';
import { exportZones, importZones } from '../src/core/zones.js';
import type { RawAdvancedFlow, RawLists, RawStandardFlow } from '../src/core/raw.js';
import { isSecretRef } from '../src/core/secret.js';
import { dump, load } from '../src/core/yaml.js';
import { errorOf, unwrap } from './support/helpers.js';
import { sampleLists, seedLock } from './support/sample.js';
import { AUTH_VALUE, ID, lists, type MObj } from './support/synthetic.js';

const ctxOf = (l: RawLists): Context => unwrap(buildContext(l));
const byName = (
  l: { advancedflows: Record<string, RawAdvancedFlow> },
  name: string,
): RawAdvancedFlow => {
  const f = Object.values(l.advancedflows).find((x) => x.name === name);
  assert.ok(f, name);
  return f;
};
const lockEntry = (name: string): Value | undefined => {
  const lock = seedLock();
  return isRecord(lock) ? lock[`flows/${name}.advancedflow.yml`] : undefined;
};
/** Through the files' text, so the YAML layer is in the round trip too. */
const viaYaml = (v: unknown): Obj => unwrap(load(dump(v))) as Obj;
const viaYamlList = (v: unknown): Value => unwrap(load(dump(v))) ?? [];
const fixedMint =
  (cardIds: ReadonlyMap<string, string>) =>
  (k: string): string =>
    cardIds.get(k) ?? assert.fail(k);
const noFresh = (): string => assert.fail('no fresh uuid expected');

test('snap rounds to the 20 px grid, half away from zero', () => {
  assert.deepEqual(
    [0, 9, 10, 250, 251, -250, -9, 1500].map(snap),
    [0, 0, 20, 260, 260, -260, 0, 1500],
  );
});

test('sample Flows: Advanced Flow round trip, with and without the lock', () => {
  const l = sampleLists();
  const ctx = ctxOf(l);
  for (const raw of Object.values(l.advancedflows)) {
    for (const entry of [undefined, lockEntry(raw.name)]) {
      const { folder, file, cardIds } = unwrap(exportAdvancedFlow(raw, ctx, { lock: entry }));
      assert.equal(folder, '');
      const back = unwrap(
        importAdvancedFlow(viaYaml(file), folder, ctx, { mintId: fixedMint(cardIds) }),
      );
      assert.deepEqual(back, withoutComputed(raw));
      if (entry) {
        const fromLock = importAdvancedFlow(viaYaml(file), folder, ctx, {
          mintId: mintFromLock(entry, noFresh),
        });
        assert.deepEqual(unwrap(fromLock), withoutComputed(raw), 'uuids from the lock');
      }
    }
  }
});

test("sample Flows with the seed lock: the lock's keys win over (type, y, x) order; ids gone", () => {
  const l = sampleLists();
  const ctx = ctxOf(l);
  const shape = (file: Obj) =>
    Object.entries(file.cards as Record<string, Obj>).map(([k, c]) => [k, c.type, c.card]);
  // Send Webhook's seed keys are hand-picked: the trigger is c1, although it sorts last.
  const webhook = unwrap(
    exportAdvancedFlow(byName(l, 'Send Webhook'), ctx, { lock: lockEntry('Send Webhook') }),
  );
  assert.deepEqual(shape(webhook.file), [
    ['c1', 'trigger', 'homey:manager:flow:programmatic_trigger_string_tag'],
    ['c2', 'action', 'homey:manager:logic:http_advanced'],
    ['c3', 'action', 'homey:manager:notifications:create_notification'],
    ['c4', 'note', undefined],
  ]);
  assert.equal(webhook.lock.next, 6, 'the retired key c5 stays retired');
  const cards = webhook.file.cards as Record<string, Obj>;
  assert.equal((cards.c2?.args as Obj).body, '[[trigger:c1:tag]]');
  assert.equal((cards.c2?.args as Obj).url, '[[var:dashboardUrl]]/events');
  assert.equal(
    (cards.c3?.args as Obj).text,
    'Send Webhook: the dashboard did not answer ([[card:c2:error]])',
  );
  // Without the lock the same Flow is keyed in (type, y, x) order.
  assert.deepEqual(
    shape(unwrap(exportAdvancedFlow(byName(l, 'Send Webhook'), ctx)).file).map(([k, type]) => [
      k,
      type,
    ]),
    [
      ['c1', 'action'],
      ['c2', 'action'],
      ['c3', 'note'],
      ['c4', 'trigger'],
    ],
  );

  const { file, lock: entry } = unwrap(
    exportAdvancedFlow(byName(l, 'Morning Routine'), ctx, { lock: lockEntry('Morning Routine') }),
  );
  assert.deepEqual(
    entry,
    lockEntry('Morning Routine'),
    'nothing changed: the lock comes back as it was',
  );
  const morning = file.cards as Record<string, Obj>;
  assert.deepEqual(
    Object.keys(morning),
    Array.from({ length: 16 }, (_, i) => `c${i + 1}`),
  );
  assert.deepEqual(
    morning.c15,
    { type: 'start', x: 0, y: 0, outputSuccess: ['c12'] },
    'a Start block has no card',
  );
  assert.deepEqual(morning.c16?.card, 'homey:manager:cron:sunrise');
  assert.equal((morning.c3?.args as Obj).flow, 'Mark Done');
  assert.deepEqual(morning.c10?.input, ['c4::outputSuccess', 'c5::outputSuccess']);
  assert.deepEqual(morning.c12?.droptoken, { variable: 'vacationMode' });
  assert.deepEqual([morning.c5?.x, morning.c5?.y], [1020, 240], 'snapped to the grid');
  assert.equal(morning.c14?.x, -260, 'half away from zero');
  assert.deepEqual(morning.c1?.device, { zone: 'House/Ground Floor/Lounge', name: 'Lounge Lamp' });
  assert.equal(morning.c4?.args, undefined, 'empty args dropped');
  assert.equal((morning.c2?.args as Obj).dim, '[[var:morningBrightness]]');

  // Night Mode is disabled and has no lock entry: its keys come from (type, y, x) order.
  const night = unwrap(
    exportAdvancedFlow(byName(l, 'Night Mode'), ctx, { lock: lockEntry('Night Mode') }),
  );
  assert.equal(lockEntry('Night Mode'), undefined);
  assert.equal(night.file.enabled, false);
  assert.deepEqual((night.file.cards as Record<string, Obj>).c4?.device, {
    zone: 'House/Upper Floor/Nursery',
    name: 'Nap Time',
  });
  for (const f of [webhook.file, file, night.file])
    assert.doesNotMatch(JSON.stringify(f), /[0-9a-f]{8}-[0-9a-f]{4}-/);
});

test('synthetic Advanced Flow: tokens, droptokens, outputs, folder, positions', () => {
  const l = lists();
  const ctx = ctxOf(l);
  const raw = l.advancedflows[ID.afStudy]!;
  const { folder, file, cardIds } = unwrap(exportAdvancedFlow(raw, ctx));
  assert.equal(folder, 'Lights');
  const cards = file.cards as Record<string, Obj>;
  const byType = Object.fromEntries(Object.entries(cards).map(([k, c]) => [k, c.type]));
  assert.deepEqual(byType, {
    c1: 'action',
    c2: 'action',
    c3: 'action',
    c4: 'all',
    c5: 'condition',
    c6: 'condition',
    c7: 'note',
    c8: 'trigger',
  });
  assert.equal(cards.c3?.x, -260);
  assert.equal(cards.c3?.y, 620);
  assert.deepEqual(cards.c7, { type: 'note', color: 'blue', value: 'A note', x: 0, y: 0 });
  assert.equal((cards.c1?.args as Obj).url, '[[var:Hub URL]]/states');
  assert.equal((cards.c1?.args as Obj).body, '[[trigger:c8:tag]]');
  assert.equal((cards.c2?.args as Obj).text, 'Failed\n[[card:c1:error]]');
  assert.deepEqual(cards.c4?.input, ['c1::outputSuccess', 'c3::outputSuccess']);
  assert.equal(cards.c5?.droptoken, 'trigger:c8:tag');
  assert.deepEqual(cards.c6?.droptoken, { variable: 'Away Mode' });
  assert.deepEqual(cards.c6?.outputFalse, ['c3']);
  assert.equal(cards.c6?.outputTrue, undefined, 'empty output dropped');
  assert.equal(cards.c3?.outputSuccess, undefined, 'empty output dropped');
  const back = unwrap(
    importAdvancedFlow(viaYaml(file), folder, ctx, { mintId: fixedMint(cardIds) }),
  );
  assert.deepEqual(back, withoutComputed(raw));
});

test('synthetic standard Flow: device, zone, variable, user, Flow references and round trip', () => {
  const l = lists();
  const ctx = ctxOf(l);
  const raw = l.flows[ID.flowCorridor]!;
  const { folder, file } = unwrap(exportStandardFlow(raw, ctx));
  assert.equal(folder, 'Lights/Soirée');
  const conditions = file.conditions as readonly Obj[];
  const actions = file.actions as readonly Obj[];
  assert.deepEqual(file.trigger, { card: 'active', zone: 'Flat/Corridor' });
  assert.equal((conditions[0]?.args as Obj).user, '@user(Test User)');
  assert.deepEqual(conditions[1]?.droptoken, { variable: 'Away Mode' });
  assert.deepEqual(conditions[2]?.droptoken, {
    device: { zone: 'Flat/Corridor', name: 'Climate' },
    capability: 'measure_temperature',
  });
  assert.deepEqual(actions[1]?.device, { zone: 'Flat/Kitchen', name: 'Blind Left (Kitchen)' });
  assert.equal((actions[2]?.args as Obj).variable, '@var(Away Mode)');
  assert.equal((actions[3]?.args as Obj).flow, 'Study');
  assert.equal(
    (actions[4]?.args as Obj).text,
    'Kitchen [[device:Flat/Kitchen|Climate|measure_temperature]] °C, away: [[var:Away Mode]], [[measure_weight]]',
  );
  const text = dump(file);
  assert.match(text, /code: \|\n/, 'inline code is a block scalar');
  const back = unwrap(importStandardFlow(unwrap(load(text)) as Obj, folder, ctx));
  assert.deepEqual(back, withoutComputed(raw));
});

test('standard Flow with conditions (groups, inversion) and then/else actions: raw -> file -> raw', () => {
  const l = lists();
  const ctx = ctxOf(l);
  const raw: RawStandardFlow = {
    id: 'e0000000-0000-4000-8000-0000000000aa',
    name: 'Lights Out',
    folder: null,
    enabled: true,
    broken: false,
    triggerable: true,
    trigger: {
      id: 'homey:manager:flow:programmatic_trigger',
      uri: 'homey:flowcardtrigger:homey:manager:flow:programmatic_trigger',
      args: {},
    },
    conditions: [
      { id: `homey:device:${ID.ceilingLight}:onoff`, group: 'group1', inverted: false, args: {} },
      {
        id: 'homey:manager:logic:equal_boolean',
        group: 'group1',
        inverted: true,
        args: {},
        droptoken: `homey:manager:logic|${ID.varAway}`,
      },
      {
        id: 'homey:manager:presence:user_athome',
        group: 'group2',
        inverted: false,
        args: { user: { id: ID.user, name: 'Test User' } },
      },
    ],
    actions: [
      {
        id: `homey:device:${ID.ceilingLight}:off`,
        group: 'then',
        args: {},
        delay: { number: '10', multiplier: 1 },
      },
      {
        id: 'homey:manager:flow:programmatic_trigger',
        group: 'then',
        args: { flow: { id: ID.flowAlert, name: 'Alert ', type: 'standard' } },
      },
      {
        id: 'homey:manager:notifications:create_notification',
        uri: 'homey:flowcardaction:homey:manager:notifications:create_notification',
        group: 'else',
        args: { text: `Already off: [[homey:manager:logic|${ID.varAway}]]` },
      },
      {
        id: `homey:zone:${ID.corridor}:turn_on`,
        group: 'else',
        args: {},
        duration: { number: '5', multiplier: 60 },
      },
    ],
  };
  const { file } = unwrap(exportStandardFlow(raw, ctx));
  const conditions = file.conditions as readonly Obj[];
  const actions = file.actions as readonly Obj[];
  assert.deepEqual(
    conditions.map((c) => [c.group, c.inverted]),
    [
      ['group1', undefined],
      ['group1', true],
      ['group2', undefined],
    ],
    '`inverted: false` is noise',
  );
  assert.equal((actions[1]?.args as Obj).flow, 'Alert ');
  assert.deepEqual(
    actions.map((c) => c.group),
    ['then', 'then', 'else', 'else'],
  );
  assert.equal((actions[2]?.args as Obj).text, 'Already off: [[var:Away Mode]]');
  const back = unwrap(importStandardFlow(viaYaml(file), '', ctx));
  assert.deepEqual(back, withoutComputed(raw));
  const backActions = back.actions as readonly Obj[];
  assert.deepEqual(
    (backActions[1]?.args as Obj).flow,
    { id: ID.flowAlert, name: 'Alert ', type: 'standard' },
    "the target's type comes from the Homey",
  );
  // What apply sends: every card has args, every condition inverted.
  const body = standardWriteBody(back);
  assert.deepEqual((body.trigger as Obj).args, {});
  assert.deepEqual(
    (body.conditions as readonly Obj[]).map((c) => c.inverted),
    [false, true, false],
  );
  assert.ok((body.actions as readonly Obj[]).every((c) => isRecord(c.args)));
});

test('a reference to a device that is not there is an error', () => {
  const l = lists();
  const raw = structuredClone(l.flows[ID.flowCorridor]!);
  (raw.actions as unknown as MObj[])[0]!.id =
    'homey:device:00000000-0000-4000-8000-999999999999:on';
  assert.match(errorOf(exportStandardFlow(raw, ctxOf(l))), /device id .* not found/);
});

test('a missing variable, Flow or user is an error, not a guess', () => {
  const l = lists();
  const ctx = ctxOf(l);
  const { folder, file } = unwrap(exportStandardFlow(l.flows[ID.flowCorridor]!, ctx));
  const cases: readonly [readonly (string | number)[], Value, RegExp][] = [
    [['actions', 2, 'args', 'variable'], '@var(Missing)', /variable "Missing": not found/],
    [['actions', 3, 'args', 'flow'], 'Missing', /Flow "Missing": not found/],
    [['conditions', 0, 'args', 'user'], '@user(Missing)', /user "Missing": not found/],
    [
      ['actions', 0, 'device'],
      { zone: 'Flat/Corridor', name: 'Missing' },
      /device Flat\/Corridor \/ "Missing": not found/,
    ],
    [['trigger', 'zone'], 'Flat/Attic', /zone "Flat\/Attic": not found/],
  ];
  for (const [path, value, re] of cases) {
    const f: MObj = structuredClone<MObj>(file);
    const parent = path.slice(0, -1).reduce<MObj>((o, k) => o[k] as MObj, f);
    parent[path.at(-1)!] = value;
    assert.match(errorOf(importStandardFlow(f, folder, ctx)), re);
  }
});

test('two devices with the same zone and name: the reference is ambiguous both ways', () => {
  const l = lists();
  const dup = (did: string) => ({
    id: did,
    name: 'Lamp',
    zone: ID.corridor,
    class: 'light',
    driverId: 'homey:app:com.example:light',
    driverUri: 'homey:app:com.example',
    virtualClass: null,
  });
  l.devices[ID.lamp1] = dup(ID.lamp1);
  l.devices[ID.lamp2] = dup(ID.lamp2);
  const ctx = ctxOf(l);
  const raw = structuredClone(l.flows[ID.flowCorridor]!);
  (raw.actions as unknown as MObj[])[0]!.id = `homey:device:${ID.lamp1}:on`;
  assert.match(
    errorOf(exportStandardFlow(raw, ctx)),
    /ambiguous \(2 devices share zone and name\)/,
  );
  assert.match(errorOf(ctx.deviceId({ zone: 'Flat/Corridor', name: 'Lamp' })), /ambiguous/);
  // The same name in different zones is fine.
  assert.deepEqual(unwrap(ctx.deviceRef(ID.climateKitchen)), {
    zone: 'Flat/Kitchen',
    name: 'Climate',
  });
});

test('a card token to a card not in the Flow is an error', () => {
  const l = lists();
  const raw = structuredClone(l.advancedflows[ID.afStudy]!);
  (raw.cards as unknown as Record<string, MObj>)[ID.c6]!.args = {
    text: '[[card::00000000-0000-4000-8000-999999999999::error]]',
  };
  assert.match(errorOf(exportAdvancedFlow(raw, ctxOf(l))), /no such card in this Flow/);
});

test('a device name with "|" cannot stand in a text token', () => {
  const l = lists();
  l.devices[ID.climateKitchen]!.name = 'Climate | Kitchen';
  assert.match(
    errorOf(exportStandardFlow(l.flows[ID.flowCorridor]!, ctxOf(l))),
    /cannot stand in a \[\[…\]\] token/,
  );
});

test('zones: tree by name, runtime fields dropped, round trip', () => {
  const l = lists();
  const tree = unwrap(exportZones(l.zones));
  assert.deepEqual(tree, [
    {
      name: 'Flat',
      icon: 'home',
      zones: [
        { name: 'Corridor', icon: 'corridor' },
        { name: 'Kitchen', icon: 'kitchen' },
        { name: 'Shed', icon: 'default' },
      ],
    },
  ]);
  const ctx = ctxOf(l);
  const back = unwrap(importZones(viaYamlList(tree), ctx));
  const expected = Object.values(l.zones).map(({ name, parent, sortIndex, icon }) => ({
    name,
    icon,
    parent,
    sortIndex,
  }));
  const key = (z: Obj): string => `${str(z.parent)}/${str(z.name)}`;
  assert.deepEqual(
    back.toSorted((a, b) => key(a).localeCompare(key(b))),
    expected.toSorted((a, b) => key(a).localeCompare(key(b))),
  );
});

test('devices.yml: virtual devices only, round trip', () => {
  const l = lists();
  const ctx = ctxOf(l);
  const list = unwrap(exportDevices(l.devices, ctx));
  assert.deepEqual(
    list.map((d) => d.name),
    ['Away Button', 'Blind Left (Kitchen)'],
  );
  assert.deepEqual(list[1], {
    name: 'Blind Left (Kitchen)',
    zone: 'Flat/Kitchen',
    driver: 'homey:virtualdrivervirtualsocket:driver',
    class: 'socket',
    virtualClass: 'light',
  });
  const back = unwrap(importDevices(viaYamlList(list), ctx));
  assert.deepEqual(back[1], {
    name: 'Blind Left (Kitchen)',
    zone: ID.kitchen,
    driverId: 'homey:virtualdrivervirtualsocket:driver',
    class: 'socket',
    virtualClass: 'light',
  });
});

test('variables: initial, kept unless --values, secrets', () => {
  const l = lists();
  l.variables[ID.varAuth] = { id: ID.varAuth, name: 'Hub Auth', type: 'string', value: AUTH_VALUE };
  const rules = [{ name: 'HUB_BASIC', pattern: /Authorization/ }];
  const list = unwrap(exportVariables(l.variables, { rules })).value;
  assert.deepEqual(
    list.map((v) => v.name),
    ['Away Mode', 'Hub Auth', 'Hub URL', 'Température'],
  );
  const initial = list[1]?.initial;
  assert.ok(isSecretRef(initial));
  assert.equal(initial.name, 'HUB_BASIC');
  assert.match(dump(list), /initial: !secret HUB_BASIC/);
  const back = unwrap(
    importVariables(viaYamlList(list), {
      secrets: (n) => (n === 'HUB_BASIC' ? AUTH_VALUE : undefined),
    }),
  );
  assert.deepEqual(
    back,
    Object.values(l.variables)
      .map(({ name, type, value }) => ({ name, type, value }))
      .toSorted((a, b) => (a.name < b.name ? -1 : 1)),
  );
  assert.match(
    errorOf(importVariables(viaYamlList(list), {})),
    /!secret HUB_BASIC: no value given/,
  );

  l.variables[ID.varTemperature]!.value = 19;
  const previous = viaYamlList(list);
  const initialOf = (refreshValues: boolean): Value | undefined =>
    unwrap(exportVariables(l.variables, { rules, previous, refreshValues })).value.find(
      (v) => v.name === 'Température',
    )?.initial;
  assert.equal(initialOf(false), 21.5);
  assert.equal(initialOf(true), 19);
});

test('one secret name for two different values is refused', async () => {
  const { checkHits } = await import('../src/core/secret-rules.js');
  const l = lists();
  l.variables[ID.varAuth] = { id: ID.varAuth, name: 'A', type: 'string', value: AUTH_VALUE };
  l.variables.other = { id: 'other', name: 'B', type: 'string', value: `${AUTH_VALUE}y` };
  const { hits } = unwrap(
    exportVariables(l.variables, { rules: [{ name: 'X', pattern: /Authorization/ }] }),
  );
  assert.match(errorOf(checkHits(hits)), /matches two different values/);
});

test('alarms: weekdays, enabled dropped, round trip', () => {
  const l = lists();
  const list = unwrap(exportAlarms(l.alarms));
  assert.deepEqual(list, [
    {
      name: 'Wake Up',
      time: '06:30',
      weekdays: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'],
    },
  ]);
  assert.match(dump(list), /time: "06:30"/);
  const { id: _id, enabled: _enabled, nextOccurrence: _next, ...rest } = l.alarms.a1!;
  assert.deepEqual(importAlarms(viaYamlList(list)), [rest]);
});

// The shape of an alarm arg is homey-api's autocomplete item, { id, name, … }: from the
// specification, not yet confirmed on a Homey with alarms. Only id and name are kept.
const ALARM_ID = '00000000-0000-4000-8000-000000000061';
const alarmFlow = (alarm: Value): RawAdvancedFlow => ({
  id: ID.afStudy,
  name: 'Dawn',
  folder: null,
  enabled: true,
  cards: {
    [ID.c1]: {
      type: 'trigger',
      id: 'homey:manager:alarms:specific_alarm_offset_is_due',
      x: 0,
      y: 0,
      args: { alarm, minutes: 20 },
      outputSuccess: [ID.c2],
    },
    [ID.c2]: {
      type: 'trigger',
      id: 'homey:manager:alarms:specific_alarm_is_due',
      x: 0,
      y: 200,
      args: { alarm },
      outputSuccess: [ID.c3],
    },
    [ID.c3]: { type: 'action', id: `homey:device:${ID.ceilingLight}:on`, x: 400, y: 0 },
  },
});
const alarmLists = () => {
  const l = lists();
  l.alarms = {
    [ALARM_ID]: { id: ALARM_ID, name: 'Dawn', time: '06:30', enabled: true, repetition: {} },
  };
  return l;
};
const cardsOf = (file: Obj): readonly Obj[] => Object.values(file.cards as Record<string, Obj>);

test('alarm args: { id, name, … } <-> @alarm(<name>), minutes kept, round trip', () => {
  const l = alarmLists();
  const ctx = ctxOf(l);
  const raw = alarmFlow({ id: ALARM_ID, name: 'Dawn', description: '06:30' });
  const { file, cardIds } = unwrap(exportAdvancedFlow(raw, ctx));
  const byCard = Object.fromEntries(cardsOf(file).map((c) => [str(c.card), c.args]));
  assert.deepEqual(byCard['homey:manager:alarms:specific_alarm_offset_is_due'], {
    alarm: '@alarm(Dawn)',
    minutes: 20,
  });
  assert.deepEqual(byCard['homey:manager:alarms:specific_alarm_is_due'], { alarm: '@alarm(Dawn)' });
  assert.doesNotMatch(dump(file), new RegExp(ALARM_ID));
  const back = unwrap(importAdvancedFlow(viaYaml(file), '', ctx, { mintId: fixedMint(cardIds) }));
  assert.deepEqual(back, withoutComputed(raw));
  assert.deepEqual(
    (back.cards as Record<string, Obj>)[ID.c1]?.args,
    { alarm: { id: ALARM_ID, name: 'Dawn' }, minutes: 20 },
    'only id and name are sent',
  );
});

test('alarm args: an unknown id, a missing name, two alarms of one name are errors', () => {
  const l = alarmLists();
  const ctx = ctxOf(l);
  assert.match(
    errorOf(exportAdvancedFlow(alarmFlow({ id: 'nope', name: 'X' }), ctx)),
    /alarm id nope: not found/,
  );
  const { file } = unwrap(exportAdvancedFlow(alarmFlow({ id: ALARM_ID, name: 'Dawn' }), ctx));
  const f = viaYaml(file);
  const due = Object.values(f.cards as Record<string, MObj>).find(
    (c) => c.card === 'homey:manager:alarms:specific_alarm_is_due',
  );
  (due!.args as MObj).alarm = '@alarm(Missing)';
  assert.match(
    errorOf(importAdvancedFlow(f, '', ctx, { mintId: () => 'u' })),
    /alarm "Missing": not found/,
  );
  l.alarms.twin = { id: 'twin', name: 'Dawn', time: '07:00' };
  assert.match(
    errorOf(exportAdvancedFlow(alarmFlow({ id: ALARM_ID, name: 'Dawn' }), ctxOf(l))),
    /alarm "Dawn": ambiguous/,
  );
});

test("alarm args: only on the alarms manager's cards; elsewhere an `alarm` arg is left alone", () => {
  const l = alarmLists();
  const ctx = ctxOf(l);
  const raw = alarmFlow({ id: ALARM_ID, name: 'Dawn' }) as RawAdvancedFlow & {
    cards: Record<string, Obj>;
  };
  raw.cards[ID.c3] = {
    type: 'action',
    id: 'homey:app:com.example:set',
    x: 400,
    y: 0,
    args: { alarm: '@alarm(Dawn)' },
  };
  const { file, cardIds } = unwrap(exportAdvancedFlow(raw, ctx));
  const app = cardsOf(file).find((c) => c.card === 'homey:app:com.example:set');
  assert.equal((app?.args as Obj).alarm, '@alarm(Dawn)');
  const back = unwrap(importAdvancedFlow(viaYaml(file), '', ctx, { mintId: fixedMint(cardIds) }));
  assert.deepEqual((back.cards as Record<string, Obj>)[ID.c3]?.args, { alarm: '@alarm(Dawn)' });
});

// A HomeyScript script arg is HomeyScript's autocomplete item, { id, name, … }, whose `id` is the
// script API's id (measured on a Homey: a card applied with { id, name } keeps it). Only id and
// name are sent.
const SCRIPT_ID = '00000000-0000-4000-8000-000000000071';
const scriptFlow = (script: Value): RawAdvancedFlow => ({
  id: ID.afStudy,
  name: 'Dusk Check',
  folder: null,
  enabled: true,
  cards: {
    [ID.c1]: {
      type: 'trigger',
      id: 'homey:manager:cron:sunset',
      x: 0,
      y: 0,
      outputSuccess: [ID.c2],
    },
    [ID.c2]: {
      type: 'condition',
      id: 'homey:app:com.athom.homeyscript:run',
      x: 400,
      y: 0,
      args: { script },
      outputTrue: [ID.c3],
    },
    [ID.c3]: {
      type: 'action',
      id: 'homey:app:com.athom.homeyscript:runWithArg',
      x: 800,
      y: 0,
      args: { script, argument: 'dusk' },
    },
  },
});
const scriptLists = () => {
  const l = lists();
  l.scripts = [
    { id: 'example-hello-world', name: 'example-hello-world' },
    { id: SCRIPT_ID, name: 'Is Dark', code: 'return true;\n' },
  ];
  return l;
};

test('script args: { id, name, … } <-> @script(<name>) on run and runWithArg, round trip', () => {
  const ctx = ctxOf(scriptLists());
  const raw = scriptFlow({ id: SCRIPT_ID, name: 'Is Dark', description: 'x' });
  const { file, cardIds } = unwrap(exportAdvancedFlow(raw, ctx));
  const byCard = Object.fromEntries(cardsOf(file).map((c) => [str(c.card), c.args]));
  assert.deepEqual(byCard['homey:app:com.athom.homeyscript:run'], { script: '@script(Is Dark)' });
  assert.deepEqual(byCard['homey:app:com.athom.homeyscript:runWithArg'], {
    argument: 'dusk',
    script: '@script(Is Dark)',
  });
  assert.doesNotMatch(dump(file), new RegExp(SCRIPT_ID));
  const back = unwrap(importAdvancedFlow(viaYaml(file), '', ctx, { mintId: fixedMint(cardIds) }));
  assert.deepEqual(
    (back.cards as Record<string, Obj>)[ID.c2]?.args,
    { script: { id: SCRIPT_ID, name: 'Is Dark' } },
    'only id and name are sent',
  );
  // An example script is in the list without code: a card may still run it.
  const ex = unwrap(
    exportAdvancedFlow(scriptFlow({ id: 'example-hello-world', name: 'example-hello-world' }), ctx),
  );
  assert.match(dump(ex.file), /script: "@script\(example-hello-world\)"/);
});

test('script args: an unknown id or name is an error; elsewhere a `script` arg is left alone', () => {
  const ctx = ctxOf(scriptLists());
  assert.match(
    errorOf(exportAdvancedFlow(scriptFlow({ id: 'nope', name: 'X' }), ctx)),
    /script id nope: not found/,
  );
  const { file } = unwrap(exportAdvancedFlow(scriptFlow({ id: SCRIPT_ID, name: 'Is Dark' }), ctx));
  const f = viaYaml(file);
  const run = Object.values(f.cards as Record<string, MObj>).find(
    (c) => c.card === 'homey:app:com.athom.homeyscript:run',
  );
  (run!.args as MObj).script = '@script(Missing)';
  assert.match(
    errorOf(importAdvancedFlow(f, '', ctx, { mintId: () => 'u' })),
    /script "Missing": not found/,
  );
  const raw = scriptFlow({ id: SCRIPT_ID, name: 'Is Dark' }) as RawAdvancedFlow & {
    cards: Record<string, Obj>;
  };
  raw.cards[ID.c3] = {
    type: 'action',
    id: 'homey:app:com.example:set',
    x: 800,
    y: 0,
    args: { script: '@script(Is Dark)' },
  };
  const out = unwrap(exportAdvancedFlow(raw, ctx));
  const app = cardsOf(out.file).find((c) => c.card === 'homey:app:com.example:set');
  assert.equal((app?.args as Obj).script, '@script(Is Dark)');
  assert.match(
    errorOf(
      exportAdvancedFlow(
        {
          ...raw,
          cards: { ...raw.cards, [ID.c2]: { ...raw.cards[ID.c2], args: { script: '@script(X)' } } },
        },
        ctx,
      ),
    ),
    /a literal that reads as a reference/,
  );
});

test("script args when HomeyScript could not be read (403): export takes the card's name, import refuses", () => {
  const l = { ...scriptLists(), scripts: null };
  const ctx = ctxOf(l);
  const { file } = unwrap(exportAdvancedFlow(scriptFlow({ id: SCRIPT_ID, name: 'Is Dark' }), ctx));
  const run = cardsOf(file).find((c) => c.card === 'homey:app:com.athom.homeyscript:run');
  assert.deepEqual(run?.args, { script: '@script(Is Dark)' });
  assert.match(
    errorOf(importAdvancedFlow(viaYaml(file), '', ctx, { mintId: () => 'u' })),
    /script "Is Dark": the key may not read HomeyScript \(403\)/,
  );
});

test('scripts: example-* skipped, code verbatim', () => {
  const files = unwrap(exportScripts(lists().scripts, 'scripts'));
  assert.deepEqual([...files], [['scripts/Print It.js', 'const x = 1;\nlog(x);\n']]);
});

test('standardWriteBody: conditions and actions are always sent, empty when the file has none', () => {
  // The Homey answers HTTP 400 to a standard Flow without `conditions`.
  const body = standardWriteBody({
    name: 'Lights Out',
    trigger: { id: 'homey:manager:flow:programmatic_trigger' },
  });
  assert.deepEqual(body.conditions, []);
  assert.deepEqual(body.actions, []);
  assert.deepEqual((body.trigger as Obj).args, {});
  const withCond = standardWriteBody({
    name: 'X',
    conditions: [{ id: 'c', group: 'group1' }],
    actions: [{ id: 'a', group: 'then' }],
  });
  assert.equal((withCond.conditions as readonly Obj[])[0]?.inverted, false);
  assert.deepEqual((withCond.actions as readonly Obj[])[0]?.args, {});
});
