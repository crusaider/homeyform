// The plan/apply harness the tests share: the sample house's lists for a fake Homey, a repository
// as export wrote it for them, and runPlan/runApply wired to the fake with recorded output.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Obj } from '../../src/core/json.js';
import { dump, load } from '../../src/core/yaml.js';
import { runApply, runPlan } from '../../src/shell/commands.js';
import { createClient, type Kind } from '../../src/shell/read-client.js';
import { createWriteClient } from '../../src/shell/write-client.js';
import { fakeHomey, type FakeHomey } from './fake-homey.js';
import { fixture, unwrap } from './helpers.js';
import { SAMPLE_SECRET_RULE } from './sample.js';
import type { MObj } from './synthetic.js';

export type Rec = Record<string, unknown>;
export type Lists = Partial<Record<Kind, Record<string, Rec>>>;

export const sample = (name: string): Record<string, Rec> =>
  JSON.parse(readFileSync(fixture(`sample/${name}.json`), 'utf8')) as Record<string, Rec>;
export const baseLists = (): Lists => ({
  zones: sample('zones'),
  devices: sample('devices'),
  variables: sample('variables'),
  advancedflows: sample('advancedflows'),
  flows: {},
  folders: {},
  alarms: {},
  users: {},
  scripts: sample('scripts'),
});
export const SOCKET = 'homey:virtualdrivervirtualsocket:driver';
export const BUTTON = 'homey:virtualdrivervirtualbutton:driver';
export const MORNING = 'flows/Morning Routine.advancedflow.yml';
export const flowByName = (l: Lists, name: string): Rec => {
  const f = Object.values(l.advancedflows ?? {}).find((x) => x.name === name);
  assert.ok(f, name);
  return f;
};
export const cardsOf = (f: unknown): Record<string, Rec> =>
  (f as { cards: Record<string, Rec> }).cards;

/** A repository as export wrote it for the sample (so plan against it is a no-op). */
export const repoDir = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'homeyform-apply-'));
  await cp(fixture('expected/'), dir, { recursive: true });
  await writeFile(
    join(dir, 'homey.yml'),
    dump({ secrets: [SAMPLE_SECRET_RULE], standardFlowFolder: 'Voice' }),
  );
  return dir;
};

export const editYaml = async (
  dir: string,
  rel: string,
  fn: (v: MObj) => unknown,
): Promise<void> => {
  const p = join(dir, rel);
  const v = unwrap(load(await readFile(p, 'utf8'))) as unknown as MObj;
  const replaced = fn(v);
  await writeFile(p, dump(replaced ?? v));
};
export const editList = async (
  dir: string,
  rel: string,
  fn: (v: MObj[]) => unknown,
): Promise<void> => editYaml(dir, rel, (v) => fn(v as unknown as MObj[]));
export const appendText = async (dir: string, rel: string, text: string): Promise<void> =>
  writeFile(
    join(dir, rel),
    (await readFile(join(dir, rel), 'utf8')).replace(/^\[\]\n?$/m, '') + text,
  );

export interface Harness {
  readonly fake: FakeHomey;
  readonly out: string[];
  readonly err: string[];
  readonly text: () => string;
  readonly reader: ReturnType<typeof createClient>;
  readonly makeWriter: Parameters<typeof runApply>[0]['makeWriter'];
}

export const TOKEN = 'THE-ONE-TOKEN';
export const harness = (
  lists: Lists = baseLists(),
  opts: Parameters<typeof fakeHomey>[1] = {},
): Harness => {
  const fake = fakeHomey(lists, opts);
  const out: string[] = [];
  const err: string[] = [];
  return {
    fake,
    out,
    err,
    text: () => [...out, ...err].join('\n'),
    reader: createClient({ address: 'http://homey.test', token: TOKEN, fetch: fake.fetch }),
    makeWriter: (isVirtualDevice, isGroup) =>
      createWriteClient({
        address: 'http://homey.test',
        token: TOKEN,
        fetch: fake.fetch,
        isVirtualDevice,
        isGroup,
      }),
  };
};

export const plan = (
  h: Harness,
  dir: string,
  paths: readonly string[] = [],
  prune = false,
): Promise<number> =>
  runPlan({
    dir,
    paths,
    prune,
    reader: h.reader,
    out: (s) => h.out.push(s),
    err: (s) => h.err.push(s),
  });

export interface ApplyOpts {
  readonly paths?: readonly string[];
  readonly yes?: boolean;
  readonly prune?: boolean;
  readonly pruneMany?: boolean;
  readonly env?: Readonly<Record<string, string>>;
  readonly confirm?: (q: string) => Promise<boolean>;
  readonly interactive?: boolean;
}
export const apply = (h: Harness, dir: string, o: ApplyOpts = {}): Promise<number> =>
  runApply({
    dir,
    paths: o.paths ?? [],
    yes: o.yes ?? true,
    prune: o.prune ?? false,
    pruneMany: o.pruneMany ?? false,
    reader: h.reader,
    makeWriter: h.makeWriter,
    env: (name) => o.env?.[name],
    ...(o.confirm ? { confirm: o.confirm } : {}),
    interactive: o.interactive ?? false,
    out: (s) => h.out.push(s),
    err: (s) => h.err.push(s),
  });

export const readLock = async (dir: string): Promise<Record<string, Obj>> =>
  unwrap(load(await readFile(join(dir, 'flows.lock.yml'), 'utf8'))) as Record<string, Obj>;
export const bodyOf = (r: { readonly body: Rec | undefined } | undefined): Rec =>
  r?.body ?? assert.fail('no body');
