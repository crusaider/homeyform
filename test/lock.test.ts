// Sticky card keys (flows.lock.yml): a move in the app changes only x/y, new cards get max + 1,
// retired keys are never reused, and the lock survives its own round trip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assignCardKeys } from '../src/core/card-keys.js';
import { buildContext } from '../src/core/context.js';
import { exportTree, type ExportOptions } from '../src/core/export-tree.js';
import { exportAdvancedFlow } from '../src/core/flows.js';
import type { Obj, Value } from '../src/core/json.js';
import type { RawLists } from '../src/core/raw.js';
import { load } from '../src/core/yaml.js';
import { readPrevious, writeTree } from '../src/shell/repo-files.js';
import { errorOf, unwrap } from './support/helpers.js';
import { ID, lists, type MObj } from './support/synthetic.js';

const AF = 'flows/Lights/Study.advancedflow.yml';
const newCard = (n: number): string =>
  `00000000-0000-4000-8000-${String(900 + n).padStart(12, '0')}`;
const files = (raw: RawLists, opts?: ExportOptions): ReadonlyMap<string, string> =>
  unwrap(exportTree(raw, opts)).files;
const fileText = (m: ReadonlyMap<string, string>, p: string): string => m.get(p) ?? assert.fail(p);
const lockOf = (raw: RawLists, opts?: ExportOptions): Record<string, Obj> =>
  unwrap(load(fileText(files(raw, opts), 'flows.lock.yml'))) as Record<string, Obj>;
const cardsOf = (l: ReturnType<typeof lists>): Record<string, MObj> =>
  l.advancedflows[ID.afStudy]!.cards as unknown as Record<string, MObj>;

const changedLines = (a: string, b: string): readonly (readonly [string, string | undefined])[] => {
  const x = a.split('\n');
  const y = b.split('\n');
  assert.equal(x.length, y.length, 'same number of lines');
  return x.map((l, i) => [l, y[i]] as const).filter(([l, m]) => l !== m);
};

test('first export without a lock: plain (type, y, x) order, next = n + 1', () => {
  const l = lists();
  const { file, lock } = unwrap(
    exportAdvancedFlow(l.advancedflows[ID.afStudy]!, unwrap(buildContext(l))),
  );
  assert.deepEqual(Object.keys(file.cards as Obj), [
    'c1',
    'c2',
    'c3',
    'c4',
    'c5',
    'c6',
    'c7',
    'c8',
  ]);
  assert.equal(lock.next, 9);
  assert.equal(lock.cards.c8, ID.c1, 'the trigger sorts last');
  assert.equal(lock.cards.c1, ID.c4);
});

test('moving one card changes only its x/y lines', () => {
  const l = lists();
  const first = files(l);
  const lock = unwrap(load(fileText(first, 'flows.lock.yml')));
  // Move the trigger far down and right: without the lock it would sort differently.
  Object.assign(cardsOf(l)[ID.c5]!, { x: 2000, y: 2000 });
  const second = files(l, { previous: { flowsLock: lock } });
  assert.deepEqual(changedLines(fileText(first, AF), fileText(second, AF)), [
    ['    x: -260', '    x: 2000'],
    ['    y: 620', '    y: 2000'],
  ]);
  assert.equal(second.get('flows.lock.yml'), first.get('flows.lock.yml'));
  // A move inside the grid is no change at all.
  Object.assign(cardsOf(l)[ID.c5]!, { x: 2005, y: 1995 });
  assert.equal(files(l, { previous: { flowsLock: lock } }).get(AF), second.get(AF));
});

test('new cards get max + 1 on, among themselves in (type, y, x) order', () => {
  const l = lists();
  const lock = lockOf(l);
  const cards = cardsOf(l);
  cards[newCard(1)] = {
    type: 'delay',
    x: 0,
    y: 100,
    args: { delay: { number: '1', multiplier: 1 } },
  };
  cards[newCard(2)] = {
    type: 'action',
    x: 0,
    y: 900,
    id: 'homey:manager:notifications:create_notification',
    args: { text: 'new' },
  };
  const out = files(l, { previous: { flowsLock: lock } });
  const entry = (unwrap(load(fileText(out, 'flows.lock.yml'))) as Record<string, Obj>)[AF]!;
  const entryCards = entry.cards as Obj;
  assert.equal(entryCards.c9, newCard(2), 'action before delay');
  assert.equal(entryCards.c10, newCard(1));
  assert.equal(entry.next, 11);
  for (let i = 1; i <= 8; i++)
    assert.equal(entryCards[`c${i}`], (lock[AF]!.cards as Obj)[`c${i}`], `c${i} kept`);
  const fileCards = (unwrap(load(fileText(out, AF))) as Obj).cards as Obj;
  assert.deepEqual(Object.keys(fileCards).slice(-2), ['c9', 'c10'], 'cards in key order');
});

test("a removed card's key is retired, never reused", () => {
  const l = lists();
  const lock0 = lockOf(l);
  const cards = cardsOf(l);
  // c8 (the highest key: the trigger) goes; its references go with it.
  delete cards[ID.c1];
  for (const c of Object.values(cards)) {
    const args = c.args as MObj | undefined;
    if (args?.body) delete args.body;
    if (typeof c.droptoken === 'string' && c.droptoken.startsWith('trigger::')) delete c.droptoken;
  }
  const lock1 = lockOf(l, { previous: { flowsLock: lock0 } });
  assert.equal((lock1[AF]!.cards as Obj).c8, undefined);
  assert.equal(lock1[AF]!.next, 9, 'the high-water mark stays');
  cards[newCard(3)] = {
    type: 'trigger',
    x: 0,
    y: 0,
    id: 'homey:manager:flow:programmatic_trigger',
  };
  const lock2 = lockOf(l, { previous: { flowsLock: lock1 } });
  assert.equal((lock2[AF]!.cards as Obj).c9, newCard(3));
  assert.equal((lock2[AF]!.cards as Obj).c8, undefined);
  assert.equal(lock2[AF]!.next, 10);
});

test('a Flow that is gone drops out of the lock; a renamed one starts over', () => {
  const l = lists();
  const lock = lockOf(l);
  assert.ok(lock[AF]);
  delete l.advancedflows[ID.afStudy];
  (l.flows[ID.flowCorridor]!.actions as unknown as Value[]).splice(3, 1); // the action that starts Study
  const after = lockOf(l, { previous: { flowsLock: lock } });
  assert.equal(after[AF], undefined);
  // The standard Flows' entries are their ids alone.
  assert.deepEqual(after, {
    'flows/Alert.flow.yml': { id: ID.flowAlert },
    'flows/Lights/Soirée/Corridor On.flow.yml': { id: ID.flowCorridor },
  });
});

test('lock round trip on disk: export, read back, export again -- nothing written', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'homeyform-lock-'));
  try {
    const l = lists();
    await writeTree(dir, files(l));
    const text = await readFile(join(dir, 'flows.lock.yml'), 'utf8');
    assert.match(
      text,
      /^flows\/Lights\/Study\.advancedflow\.yml:\n {2}id: 00000000-0000-4000-8000-000000000053\n {2}next: 9\n {2}cards:\n {4}c1: 00000000-/m,
    );
    const prev = await readPrevious(dir);
    assert.deepEqual(prev.previous.flowsLock, unwrap(load(text)));
    assert.deepEqual(await writeTree(dir, files(l, prev)), { written: [], deleted: [] });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a broken lock entry is an error', () => {
  assert.match(
    errorOf(assignCardKeys({}, { next: 0, cards: {} })),
    /next 0 is not a positive integer/,
  );
  assert.match(errorOf(assignCardKeys({}, { cards: { x1: 'u' } })), /card key "x1" is not cN/);
  assert.match(errorOf(assignCardKeys({}, { cards: { c1: 'u', c2: 'u' } })), /card u has two keys/);
});
