// Synthetic Homey lists, in the Web API's shapes, for what the sample (test/fixtures/sample) does
// not have: standard Flows, variables, folders, users, alarms, scripts, and the error cases. Every
// name and id here is invented. No credential is written literally: the secret-matching value is
// built at run time.
import type {
  RawAdvancedFlow,
  RawAlarm,
  RawDevice,
  RawFolder,
  RawScript,
  RawStandardFlow,
  RawUser,
  RawVariable,
  RawZone,
} from '../../src/core/raw.js';
import type { Value } from '../../src/core/json.js';

/** A writable copy of a type (one level): tests change the lists they build. */
export type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** A writable mapping, for the tests that change a card's args or a flow's cards. */
export type MObj = { [key: string]: Value | undefined };

const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const ID = {
  flat: id(1),
  kitchen: id(2),
  corridor: id(3),
  shed: id(4),
  climateKitchen: id(11),
  climateCorridor: id(12),
  ceilingLight: id(13),
  lamp1: id(14),
  lamp2: id(15),
  button: id(16),
  blind: id(17),
  varAway: id(21),
  varTemperature: id(22),
  varUrl: id(23),
  varAuth: id(24),
  user: id(31),
  folderLights: id(41),
  folderSoiree: id(42),
  flowCorridor: id(51),
  flowAlert: id(52),
  afStudy: id(53),
  c1: id(101),
  c2: id(102),
  c3: id(103),
  c4: id(104),
  c5: id(105),
  c6: id(106),
  c7: id(107),
  c8: id(108),
} as const;

/** "Authorization: Basic <24 x>" -- assembled, so no literal header value is in the repository. */
export const AUTH_VALUE = ['Author', 'ization: ', 'Ba', 'sic ', 'x'.repeat(24)].join('');

export interface Lists {
  zones: Record<string, Mutable<RawZone>>;
  devices: Record<string, Mutable<RawDevice>>;
  variables: Record<string, Mutable<RawVariable>>;
  users: Record<string, Mutable<RawUser>>;
  folders: Record<string, Mutable<RawFolder>>;
  flows: Record<string, Mutable<RawStandardFlow>>;
  advancedflows: Record<string, Mutable<RawAdvancedFlow>>;
  alarms: Record<string, Mutable<RawAlarm>>;
  scripts: RawScript[] | null;
}

const zone = (zid: string, name: string, parent: string | null, icon: string): RawZone => ({
  id: zid,
  name,
  parent,
  sortIndex: null,
  active: false,
  activeOrigins: [],
  activeLastUpdated: null,
  icon,
});

const device = (
  did: string,
  name: string,
  zid: string,
  cls: string,
  driverId: string,
  virtualClass: string | null = null,
): RawDevice => ({
  id: did,
  name,
  zone: zid,
  class: cls,
  driverId,
  driverUri: driverId.split(':').slice(0, 3).join(':'),
  virtualClass,
});

export const lists = (): Lists => ({
  zones: {
    [ID.flat]: zone(ID.flat, 'Flat', null, 'home'),
    [ID.kitchen]: zone(ID.kitchen, 'Kitchen', ID.flat, 'kitchen'),
    [ID.corridor]: zone(ID.corridor, 'Corridor', ID.flat, 'corridor'),
    [ID.shed]: zone(ID.shed, 'Shed', ID.flat, 'default'),
  },
  devices: {
    [ID.climateKitchen]: device(
      ID.climateKitchen,
      'Climate',
      ID.kitchen,
      'sensor',
      'homey:app:com.example:climate',
    ),
    [ID.climateCorridor]: device(
      ID.climateCorridor,
      'Climate',
      ID.corridor,
      'sensor',
      'homey:app:com.example:climate',
    ),
    [ID.ceilingLight]: device(
      ID.ceilingLight,
      'Ceiling Light',
      ID.corridor,
      'light',
      'homey:app:com.example:light',
    ),
    [ID.button]: device(
      ID.button,
      'Away Button',
      ID.flat,
      'button',
      'homey:virtualdrivervirtualbutton:driver',
    ),
    [ID.blind]: device(
      ID.blind,
      'Blind Left (Kitchen)',
      ID.kitchen,
      'socket',
      'homey:virtualdrivervirtualsocket:driver',
      'light',
    ),
  },
  variables: {
    [ID.varAway]: { id: ID.varAway, name: 'Away Mode', type: 'boolean', value: false },
    [ID.varTemperature]: {
      id: ID.varTemperature,
      name: 'Température',
      type: 'number',
      value: 21.5,
    },
    [ID.varUrl]: {
      id: ID.varUrl,
      name: 'Hub URL',
      type: 'string',
      value: 'http://hub.example:1880',
    },
  },
  users: {
    [ID.user]: { id: ID.user, name: 'Test User' },
  },
  folders: {
    [ID.folderLights]: { id: ID.folderLights, name: 'Lights', parent: null },
    [ID.folderSoiree]: { id: ID.folderSoiree, name: 'Soirée', parent: ID.folderLights },
  },
  flows: {
    [ID.flowCorridor]: standardFlow(),
    [ID.flowAlert]: {
      id: ID.flowAlert,
      uri: `homey:flow:${ID.flowAlert}`,
      name: 'Alert ',
      folder: null,
      enabled: false,
      broken: false,
      triggerable: true,
      trigger: {
        id: 'homey:manager:flow:programmatic_trigger',
        uri: 'homey:manager:flow',
        args: {},
      },
      conditions: [],
      actions: [
        {
          id: 'homey:manager:notifications:create_notification',
          uri: 'homey:manager:notifications',
          group: 'then',
          args: { text: 'Alert' },
        },
      ],
    },
  },
  advancedflows: { [ID.afStudy]: advancedFlow() },
  alarms: {
    a1: {
      id: 'a1',
      name: 'Wake Up',
      time: '06:30',
      enabled: true,
      repetition: {
        monday: true,
        tuesday: true,
        wednesday: true,
        thursday: true,
        friday: true,
        saturday: false,
        sunday: false,
      },
      nextOccurrence: '2026-11-25T05:30:00.000Z',
    },
  },
  scripts: [
    { id: 'example-hello-world', name: 'example-hello-world', code: 'log("hi")\n' },
    { id: 's1', name: 'Print It', code: 'const x = 1;\nlog(x);\n' },
  ],
});

const standardFlow = (): RawStandardFlow => ({
  id: ID.flowCorridor,
  uri: `homey:flow:${ID.flowCorridor}`,
  name: 'Corridor On',
  folder: ID.folderSoiree,
  enabled: true,
  broken: false,
  triggerable: false,
  trigger: { id: `homey:zone:${ID.corridor}:active`, uri: `homey:zone:${ID.corridor}`, args: {} },
  conditions: [
    {
      id: 'homey:manager:presence:user_athome',
      uri: 'homey:manager:presence',
      group: 'group1',
      args: {
        user: {
          id: ID.user,
          name: 'Test User',
          image: 'https://example.invalid/avatar',
          athomId: 'f00',
        },
      },
    },
    {
      id: 'homey:manager:logic:equal_boolean',
      uri: 'homey:manager:logic',
      group: 'group1',
      inverted: true,
      args: {},
      droptoken: `homey:manager:logic|${ID.varAway}`,
    },
    {
      id: 'homey:manager:logic:lt',
      uri: 'homey:manager:logic',
      group: 'group1',
      args: { comparator: 20 },
      droptoken: `homey:device:${ID.climateCorridor}|measure_temperature`,
    },
  ],
  actions: [
    {
      id: `homey:device:${ID.ceilingLight}:on`,
      uri: `homey:device:${ID.ceilingLight}`,
      group: 'then',
      args: {},
    },
    {
      id: `homey:device:${ID.blind}:on`,
      ownerUri: `homey:device:${ID.blind}`,
      group: 'then',
      args: {},
      delay: { number: '2', multiplier: 60 },
    },
    {
      id: 'homey:manager:logic:variable_set_boolean',
      uri: 'homey:manager:logic',
      group: 'then',
      args: { variable: { id: ID.varAway, name: 'Away Mode' }, value: true },
    },
    {
      id: 'homey:manager:flow:programmatic_trigger',
      uri: 'homey:manager:flow',
      group: 'then',
      args: { flow: { id: ID.afStudy, name: 'Study', type: 'advanced' } },
    },
    {
      id: 'homey:manager:notifications:create_notification',
      uri: 'homey:manager:notifications',
      group: 'then',
      args: {
        text: `Kitchen [[homey:device:${ID.climateKitchen}|measure_temperature]] °C, away: [[homey:manager:logic|${ID.varAway}]], [[measure_weight]]`,
      },
    },
    {
      id: 'homey:app:com.athom.homeyscript:runCode',
      uri: 'homey:app:com.athom.homeyscript',
      group: 'then',
      args: { code: 'const a = 1;\nreturn a + 1;\n' },
    },
  ],
});

const advancedFlow = (): RawAdvancedFlow => ({
  id: ID.afStudy,
  uri: `homey:advancedflow:${ID.afStudy}`,
  name: 'Study',
  folder: ID.folderLights,
  triggerable: false,
  enabled: true,
  broken: false,
  cards: {
    [ID.c1]: {
      type: 'trigger',
      id: 'homey:manager:flow:programmatic_trigger_string_tag',
      x: 0,
      y: 250,
      outputSuccess: [ID.c2, ID.c3],
    },
    [ID.c2]: {
      type: 'condition',
      id: 'homey:manager:logic:contains',
      x: 480,
      y: 380,
      args: { comparator: 'state' },
      droptoken: `trigger::${ID.c1}::tag`,
      outputTrue: [ID.c4],
      outputFalse: [],
    },
    [ID.c3]: {
      type: 'condition',
      id: 'homey:manager:logic:equal_boolean',
      x: 480,
      y: 600,
      droptoken: `homey:manager:logic|${ID.varAway}`,
      outputTrue: [],
      outputFalse: [ID.c5],
    },
    [ID.c4]: {
      type: 'action',
      id: 'homey:manager:logic:http_advanced',
      x: 1000,
      y: 300,
      args: {
        method: 'post',
        url: `[[homey:manager:logic|${ID.varUrl}]]/states`,
        body: `[[trigger::${ID.c1}::tag]]`,
      },
      outputError: [ID.c6],
    },
    [ID.c5]: {
      type: 'action',
      id: `homey:device:${ID.ceilingLight}:off`,
      x: -250,
      y: 610,
      args: {},
      outputSuccess: [],
    },
    [ID.c6]: {
      type: 'action',
      id: 'homey:manager:notifications:create_notification',
      x: 1660,
      y: 560,
      args: { text: `Failed\n[[card::${ID.c4}::error]]` },
    },
    [ID.c8]: {
      type: 'all',
      input: [`${ID.c4}::outputSuccess`, `${ID.c5}::outputSuccess`],
      x: 1500,
      y: 640,
      outputSuccess: [ID.c6],
    },
    [ID.c7]: { type: 'note', x: 3, y: -9, value: 'A note', color: 'blue' },
  },
});
