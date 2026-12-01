// exportTree (pure) and writeTree (disk), and the YAML layer they share.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultConfig, parseConfig, type Config } from '../src/core/config.js';
import { buildContext } from '../src/core/context.js';
import { importDevices } from '../src/core/devices.js';
import { exportTree, type ExportOptions } from '../src/core/export-tree.js';
import type { Obj, Value } from '../src/core/json.js';
import type { RawLists } from '../src/core/raw.js';
import { isSecretRef, secretRef } from '../src/core/secret.js';
import { dump, load } from '../src/core/yaml.js';
import { runExport } from '../src/shell/commands.js';
import { createClient } from '../src/shell/read-client.js';
import { readPrevious, walk, writeTree } from '../src/shell/repo-files.js';
import { fakeHomey } from './support/fake-homey.js';
import { errorOf, fixture, unwrap } from './support/helpers.js';
import { SAMPLE_SECRET_RULE, sampleLists, seedLock, type SampleLists } from './support/sample.js';
import { AUTH_VALUE, ID, lists, type MObj } from './support/synthetic.js';

const config = (v: Value): Config => unwrap(parseConfig(v));
const sampleRaw = (l: SampleLists = sampleLists()): RawLists => ({
  ...l,
  flows: {},
  folders: {},
  alarms: {},
  users: [],
});
/** What the sample's repository gives export: the secret rule and the seed lock. */
const sampleOpts = (): ExportOptions => ({
  config: config({ secrets: [SAMPLE_SECRET_RULE] }),
  previous: { flowsLock: seedLock() },
});
const files = (raw: RawLists, opts?: ExportOptions): ReadonlyMap<string, string> =>
  unwrap(exportTree(raw, opts)).files;
const text = (m: ReadonlyMap<string, string>, path: string): string =>
  m.get(path) ?? assert.fail(`no ${path}`);
const tmp = (): Promise<string> => mkdtemp(join(tmpdir(), 'homeyform-test-'));
const studyArgs = (l: ReturnType<typeof lists>, card: string): MObj =>
  (l.advancedflows[ID.afStudy]!.cards as unknown as Record<string, MObj>)[card]!.args as MObj;

test('the sample exports to the expected files, byte for byte', async () => {
  const { files: out, warnings } = unwrap(exportTree(sampleRaw(), sampleOpts()));
  assert.deepEqual(warnings, []);
  const expected = await walk(fixture('expected'));
  assert.deepEqual([...out.keys()].toSorted(), [...expected].toSorted());
  for (const [path, t] of out)
    assert.equal(t, readFileSync(fixture(`expected/${path}`), 'utf8'), path);
});

test('every written YAML file loads back to what was dumped', () => {
  const out = files(lists());
  for (const [path, t] of out) if (path.endsWith('.yml')) assert.ok(load(t).ok, path);
  assert.ok(out.has('flows/Lights/Soirée/Corridor On.flow.yml'));
  assert.ok(out.has('flows/Lights/Study.advancedflow.yml'));
  assert.ok(out.has('flows/Alert.flow.yml'), 'trailing space trimmed from the file name');
  assert.equal(
    (unwrap(load(text(out, 'flows/Alert.flow.yml'))) as Obj).name,
    'Alert ',
    'but kept in the file',
  );
  assert.ok(out.has('scripts/Print It.js'));
});

test('a standard Flow outside standardFlowFolder is exported with a warning; no setting, no warning', () => {
  const l = lists();
  assert.deepEqual(
    unwrap(exportTree(l)).warnings,
    [],
    'without standardFlowFolder nothing is warned about',
  );
  const opts = { config: config({ standardFlowFolder: 'Voice' }) };
  const { warnings } = unwrap(exportTree(l, opts));
  assert.equal(warnings.length, 2);
  assert.match(warnings[0] ?? '', /standard Flow .* outside "Voice"/);
  l.folders.voice = { id: 'voice', name: 'Voice', parent: null };
  l.folders.voicesub = { id: 'voicesub', name: 'Evening', parent: 'voice' };
  l.flows[ID.flowAlert]!.folder = 'voice';
  l.flows[ID.flowCorridor]!.folder = 'voicesub';
  const { files: out, warnings: none } = unwrap(exportTree(l, opts));
  assert.deepEqual(none, []);
  assert.ok(out.has('flows/Voice/Alert.flow.yml'));
});

test('a literal credential is refused even with no secret rule', () => {
  const l = lists();
  l.variables[ID.varAuth] = { id: ID.varAuth, name: 'Hub Auth', type: 'string', value: AUTH_VALUE };
  const e = errorOf(exportTree(l));
  assert.match(
    e,
    /variables\.yml, variable "Hub Auth": looks like an Authorization header with a credential \(built-in rule "authorization-header"\)/,
  );
  assert.ok(!e.includes('xxxx'));
});

test('a secret rule turns the value into !secret, in variables and in Flow args', () => {
  const l = lists();
  l.variables[ID.varAuth] = { id: ID.varAuth, name: 'Hub Auth', type: 'string', value: AUTH_VALUE };
  studyArgs(l, ID.c4).headers = AUTH_VALUE;
  const out = files(l, {
    config: config({ secrets: [{ name: 'HUB_BASIC', pattern: 'Authorization' }] }),
  });
  assert.match(
    text(out, 'variables.yml'),
    /name: Hub Auth\n {2}type: string\n {2}initial: !secret HUB_BASIC\n/,
  );
  assert.match(text(out, 'flows/Lights/Study.advancedflow.yml'), /headers: !secret HUB_BASIC/);
  for (const t of out.values()) assert.ok(!t.includes(AUTH_VALUE));
});

test('a rule by variable name; a rule whose pattern still matches the output refuses the export', () => {
  const l = lists();
  const out = files(l, { config: config({ secrets: [{ name: 'HUB_URL', variable: 'Hub URL' }] }) });
  assert.match(text(out, 'variables.yml'), /initial: !secret HUB_URL/);
  // A pattern that matches text the export cannot replace (here: a Flow's name) is refused.
  assert.match(
    errorOf(exportTree(l, { config: config({ secrets: [{ name: 'STUDY', pattern: 'Study' }] }) })),
    /flows\/Lights\/Study\.advancedflow\.yml, Flow "Study", at name: matches the pattern of secret rule "STUDY" in homey\.yml/,
  );
});

test('a value a variable rule hides is refused wherever else it appears in clear', () => {
  const l = lists();
  const value = ['tok', 'en-', 'x'.repeat(12)].join('');
  l.variables[ID.varAuth] = { id: ID.varAuth, name: 'Api Key', type: 'string', value };
  studyArgs(l, ID.c4).headers = `X-Key: ${value}`;
  const e = errorOf(
    exportTree(l, { config: config({ secrets: [{ name: 'API_KEY', variable: 'Api Key' }] }) }),
  );
  assert.match(
    e,
    /Study\.advancedflow\.yml, Flow "Study", card c1, argument "headers": holds the value of !secret API_KEY in clear/,
  );
  assert.match(e, /- name: API_KEY\n {10}pattern:/, 'the fix reuses the name');
  assert.ok(!e.includes(value) && !e.includes('tok' + 'en-'));
});

// A credential found by export: every match is located and has its fix, and the value -- not even
// a prefix of it -- is in no message.
const TOKEN_TAIL = ['k9Xq', '2LmZ', '7pR4', 'tW8v', 'Y3nB'].join('');
const BEARER = ['Author', 'ization: ', 'Bear', 'er ', TOKEN_TAIL].join('');

test('literal secrets: every match located, with its rule and the homey.yml rule that fixes it, never the value', () => {
  const l = lists();
  l.variables[ID.varAuth] = { id: ID.varAuth, name: 'hubAuth', type: 'string', value: BEARER };
  studyArgs(l, ID.c4).headers = BEARER;
  const r = exportTree(l);
  assert.ok(!r.ok && r.error.kind === 'literal-secrets');
  assert.deepEqual(
    r.error.findings.map((f) => [
      f.file,
      f.location,
      f.rule.kind === 'builtin' ? f.rule.rule.id : f.rule.kind,
    ]),
    [
      ['variables.yml', { kind: 'variable', name: 'hubAuth' }, 'authorization-header'],
      [
        'flows/Lights/Study.advancedflow.yml',
        { kind: 'flow', flow: 'Study', card: 'c1', arg: 'headers' },
        'authorization-header',
      ],
    ],
    'one finding per location, all of them',
  );
  const e = errorOf(r);
  assert.match(e, /^refusing to write anything: 2 literal secret\(s\)/);
  assert.match(
    e,
    /variables\.yml, variable "hubAuth": .*\n {4}To fix it, add to homey\.yml:\n {6}secrets:\n {8}- name: HUB_AUTH\n {10}variable: hubAuth\n {4}export then writes it as `!secret HUB_AUTH`, and apply reads it from the environment variable HUB_AUTH\./,
  );
  assert.match(
    e,
    /Flow "Study", card c1, argument "headers": .*\n {4}To fix it, add to homey\.yml:\n {6}secrets:\n {8}- name: STUDY_HEADERS\n {10}pattern: 'Authorization:\\s\*\(Basic\|Bearer\)'/,
  );
  assert.match(e, /environment variable STUDY_HEADERS/);
  for (const part of [TOKEN_TAIL, TOKEN_TAIL.slice(0, 4), BEARER])
    assert.ok(!e.includes(part), part);
});

test('literal secrets: a header written as a mapping, and a script, are found too', () => {
  const l = lists();
  studyArgs(l, ID.c4).headers = { Authorization: `Bearer ${TOKEN_TAIL}` };
  l.scripts = [
    { id: 's1', name: 'Print It', code: `const h = 'Bearer ${TOKEN_TAIL}${TOKEN_TAIL}';\n` },
  ];
  const e = errorOf(exportTree(l));
  assert.match(
    e,
    /Flow "Study", card c1, argument "headers", at Authorization: looks like an Authorization header/,
  );
  assert.match(
    e,
    /scripts\/Print It\.js, line 1: looks like a bearer token \(built-in rule "bearer-token"\)/,
  );
  assert.match(e, /export cannot replace text here/);
  assert.ok(!e.includes(TOKEN_TAIL.slice(0, 4)));
});

test('writeTree writes, skips unchanged files, deletes Flows and scripts that are gone, leaves the rest', async () => {
  const dir = await tmp();
  try {
    await mkdir(join(dir, 'flows/Old'), { recursive: true });
    await writeFile(join(dir, 'flows/Old/Gone.advancedflow.yml'), 'name: Gone\n');
    await writeFile(join(dir, 'flows/README.md'), 'not ours\n');
    await mkdir(join(dir, 'scripts'));
    await writeFile(join(dir, 'scripts/gone.js'), '\n');
    await writeFile(join(dir, 'homey.yml'), 'secrets: []\n');
    const out = files(lists());
    const first = await writeTree(dir, out);
    assert.deepEqual([...first.deleted].toSorted(), [
      'flows/Old/Gone.advancedflow.yml',
      'scripts/gone.js',
    ]);
    assert.ok(!existsSync(join(dir, 'flows/Old')), 'emptied folder removed');
    assert.ok(existsSync(join(dir, 'flows/README.md')));
    assert.ok(existsSync(join(dir, 'homey.yml')));
    assert.equal(await readFile(join(dir, 'zones.yml'), 'utf8'), out.get('zones.yml'));
    const second = await writeTree(dir, out);
    assert.deepEqual(second, { written: [], deleted: [] });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('readPrevious: homey.yml and variables.yml feed the next export (initial kept)', async () => {
  const dir = await tmp();
  try {
    const l = lists();
    await writeTree(dir, files(l));
    l.variables[ID.varTemperature]!.value = 30;
    const prev = await readPrevious(dir);
    assert.match(
      text(files(l, prev), 'variables.yml'),
      /name: Température\n {2}type: number\n {2}initial: 21.5\n/,
    );
    const refreshed = text(files(l, { ...prev, refreshValues: true }), 'variables.yml');
    assert.match(refreshed, /initial: 30\n/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('yaml: quoting, flow style, block scalars, !secret survive a round trip', () => {
  const value = {
    a: 'off',
    b: 'on',
    c: '07:30',
    d: '13',
    e: 13,
    f: 'plain text',
    g: 'line 1\nline 2\n',
    h: 'x '.repeat(70).trim(),
    i: unwrap(secretRef('A_B')),
    j: '@var(Away Mode)',
    k: ' lead',
    l: 'yes',
    args: { z: 1, a: 'off' },
    outputSuccess: ['c1', 'c10'],
    device: { zone: 'House/Ground Floor/Déco Room', name: 'Piano Lamp (Déco Room)' },
  };
  const t = dump(value);
  assert.match(t, /^a: "off"$/m);
  assert.match(t, /^c: "07:30"$/m);
  assert.match(t, /^g: \|\n {2}line 1\n {2}line 2\n/m);
  assert.match(t, /^h: >-\n/m);
  assert.match(t, /^i: !secret A_B$/m);
  assert.match(t, /^outputSuccess: \[c1, c10\]$/m);
  assert.match(
    t,
    /^device: \{ zone: House\/Ground Floor\/Déco Room, name: Piano Lamp \(Déco Room\) \}$/m,
  );
  assert.match(t, /^args: \{ z: 1, a: "off" \}$/m);
  const back = unwrap(load(t)) as Obj;
  assert.ok(isSecretRef(back.i) && back.i.name === 'A_B');
  assert.deepEqual({ ...back, i: 'x' }, { ...value, i: 'x' });
  for (const line of t.split('\n')) assert.ok(line.length <= 100, line);
});

test('yaml: a flow value too long for the line is written in block style', () => {
  const t = dump({ cards: { c1: { args: { text: 'word '.repeat(30).trim() } } } });
  assert.match(t, /args:\n {6}text: >-/);
});

test('yaml: a bad !secret name and a syntax error are errors, not exceptions', () => {
  assert.match(errorOf(load('a: !secret lower\n')), /bad name/);
  assert.ok(!load('a: [1\n').ok);
  assert.equal(unwrap(load('')), null);
});

test('skipped scripts: no script files are produced, and writeTree leaves scripts/ alone', async () => {
  const { files: out, warnings } = unwrap(exportTree({ ...lists(), scripts: null }));
  assert.ok(![...out.keys()].some((k) => k.startsWith('scripts/')));
  assert.ok(warnings.some((w) => w.startsWith('scripts skipped')));
  const dir = await mkdtemp(join(tmpdir(), 'homeyform-skip-'));
  try {
    await mkdir(join(dir, 'scripts'), { recursive: true });
    await writeFile(join(dir, 'scripts', 'mine.js'), 'log(1)\n');
    await writeTree(dir, out, { skip: ['scripts'] });
    assert.equal(readFileSync(join(dir, 'scripts', 'mine.js'), 'utf8'), 'log(1)\n');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('homey.yml scriptsDir: default scripts, a trailing slash dropped, a bad value refused', () => {
  assert.equal(config({}).scriptsDir, 'scripts');
  assert.equal(config({ scriptsDir: 'homeyscripts/' }).scriptsDir, 'homeyscripts');
  assert.equal(config({ scriptsDir: 'homey/scripts' }).scriptsDir, 'homey/scripts');
  for (const bad of ['/abs', '../up', 'a/../b', 'flows', 'flows/x', '.', 3, '']) {
    assert.match(errorOf(parseConfig({ scriptsDir: bad })), /scriptsDir/, String(bad));
  }
});

test("scriptsDir: export writes scripts there, and leaves scripts/ (the repository's own tools) alone", async () => {
  const dir = await tmp();
  try {
    await writeFile(join(dir, 'homey.yml'), 'scriptsDir: homeyscripts\n');
    await mkdir(join(dir, 'scripts'));
    await writeFile(join(dir, 'scripts/tool.js'), 'console.log(1)\n');
    await mkdir(join(dir, 'homeyscripts'));
    await writeFile(join(dir, 'homeyscripts/Gone.js'), 'log(0)\n');
    const fake = fakeHomey(lists());
    const out: string[] = [];
    const code = await runExport({
      outDir: dir,
      reader: createClient({ address: 'http://homey.test', token: 't', fetch: fake.fetch }),
      out: (s) => out.push(s),
      err: (s) => out.push(s),
    });
    assert.equal(code, 0, out.join('\n'));
    assert.equal(
      readFileSync(join(dir, 'homeyscripts/Print It.js'), 'utf8'),
      'const x = 1;\nlog(x);\n',
    );
    assert.ok(!existsSync(join(dir, 'homeyscripts/Gone.js')), 'a script that is gone is deleted');
    assert.equal(readFileSync(join(dir, 'scripts/tool.js'), 'utf8'), 'console.log(1)\n');
    assert.ok(!existsSync(join(dir, 'scripts/Print It.js')));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const LOUNGE = '777247c8-e3ef-4826-9fe8-63ff0a25cee4';
const FLOOR_LAMP = '4406cdc5-db95-44b4-be52-dbc6b8b7d5f6';
const SOFA_LAMP = '391a02dd-9c8e-4ef7-a4bd-96bbcefabd9f';
const TV_SOCKET = 'c14c2293-0923-4c2b-9143-9e3768cca171';
const READING_LAMP = '4338b5b1-c5a2-4cdd-bf41-d1db0127eee8';

test('device groups: export writes class and members by name; round trip; errors', () => {
  const l = sampleLists();
  const gid = 'e0000000-0000-4000-8000-000000000010';
  // A group of three members in the lounge. The read client keeps a group's
  // settings.deviceIds as groupDeviceIds.
  l.devices[gid] = {
    id: gid,
    name: 'Test group',
    zone: LOUNGE,
    class: 'light',
    virtualClass: null,
    driverId: 'homey:virtualdrivergroup:driver',
    driverUri: 'homey:manager:vdevice',
    groupDeviceIds: [SOFA_LAMP, FLOOR_LAMP, TV_SOCKET],
  };
  const out = files(sampleRaw(l), sampleOpts());
  const devicesYml = text(out, 'devices.yml');
  assert.match(
    devicesYml,
    /- name: Test group\n {2}zone: House\/Ground Floor\/Lounge\n {2}group: \{ class: light, members: \[ Floor Lamp, Sofa Lamp, TV Socket \] \}\n/,
  );
  assert.match(
    text(out, 'devices.lock.yml'),
    /name: Test group\n {2}id: e0000000-0000-4000-8000-000000000010\n {2}class: light\n {2}driver: homey:virtualdrivergroup:driver/,
  );
  const ctx = unwrap(buildContext(sampleRaw(l)));
  const back = unwrap(importDevices(unwrap(load(devicesYml)) ?? [], ctx)).find(
    (d) => d.name === 'Test group',
  );
  assert.deepEqual(back, {
    name: 'Test group',
    zone: LOUNGE,
    driverId: 'homey:virtualdrivergroup:driver',
    class: 'light',
    groupDeviceIds: [FLOOR_LAMP, SOFA_LAMP, TV_SOCKET],
  });

  // A member that is gone, or in another zone, is an error, not a guess.
  const gone = sampleLists();
  gone.devices[gid] = {
    ...l.devices[gid],
    groupDeviceIds: ['f0000000-0000-4000-8000-00000000dead'],
  };
  assert.match(
    errorOf(exportTree(sampleRaw(gone), sampleOpts())),
    /device id f0000000-0000-4000-8000-00000000dead: not found/,
  );
  const elsewhere = sampleLists();
  elsewhere.devices[gid] = { ...l.devices[gid], groupDeviceIds: [READING_LAMP] };
  assert.match(
    errorOf(exportTree(sampleRaw(elsewhere), sampleOpts())),
    /member "Reading Lamp" is in House\/Ground Floor\/Den, not in the group's zone/,
  );
});

test('homey.yml: settings and their defaults', () => {
  assert.deepEqual(unwrap(parseConfig(null)), defaultConfig);
  assert.equal(config({ standardFlowFolder: 'Voice' }).standardFlowFolder, 'Voice');
  // secretsFile is gone (secrets come from the environment): a stale setting is an error, not ignored.
  assert.match(
    errorOf(parseConfig({ secretsFile: 'secrets/homey.sops.env' })),
    /secretsFile is no longer a setting: `!secret NAME` is read from the environment variable NAME.*sops exec-env/,
  );
  assert.match(
    errorOf(parseConfig({ standardFlowFolder: 3 })),
    /standardFlowFolder must be a non-empty string/,
  );
  assert.match(errorOf(parseConfig({ secrets: [{ pattern: 'x' }] })), /every rule needs a name/);
  assert.match(errorOf(parseConfig({ secrets: [{ name: 'X', pattern: '(' }] })), /rule X/);
});

test('runExport: a literal secret means nothing is written, and the message is printed', async () => {
  const dir = await tmp();
  try {
    const l = lists();
    l.variables[ID.varAuth] = { id: ID.varAuth, name: 'hubAuth', type: 'string', value: BEARER };
    const fake = fakeHomey({ ...l, scripts: {} });
    const out: string[] = [];
    const err: string[] = [];
    const code = await runExport({
      outDir: dir,
      reader: createClient({ address: 'http://homey.test', token: 't', fetch: fake.fetch }),
      out: (s) => out.push(s),
      err: (s) => err.push(s),
    });
    assert.equal(code, 1);
    assert.deepEqual(await walk(dir), [], 'nothing written');
    assert.match(err.join('\n'), /^homeyform export: refusing to write anything: 1 literal secret/);
    assert.match(err.join('\n'), /variable: hubAuth/);
    assert.ok(![...out, ...err].join('\n').includes(TOKEN_TAIL.slice(0, 4)));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
