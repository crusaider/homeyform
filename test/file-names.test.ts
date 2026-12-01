// File names that work on Linux, macOS and Windows alike, and collisions as a case- and
// normalisation-insensitive file system sees them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportTree } from '../src/core/export-tree.js';
import { fileKeyCollision, fileName } from '../src/core/file-name.js';
import { planScripts } from '../src/core/plan/plan-scripts.js';
import type { Projected } from '../src/core/plan/step.js';
import { walk, writeTree } from '../src/shell/repo-files.js';
import { errorOf, unwrap } from './support/helpers.js';
import { ID, lists } from './support/synthetic.js';

test("fileName: Windows' reserved characters become _, reserved names get a _ after them", () => {
  assert.equal(unwrap(fileName('Is it: "on" <now>? a|b*')), 'Is it_ _on_ _now__ a_b_');
  assert.equal(unwrap(fileName('a/b\\c')), 'a_b_c');
  assert.equal(unwrap(fileName('CON')), 'CON_');
  assert.equal(unwrap(fileName('nul')), 'nul_');
  assert.equal(unwrap(fileName('com1.backup')), 'com1_.backup');
  assert.equal(unwrap(fileName('Console')), 'Console', 'only the whole name is reserved');
  assert.equal(unwrap(fileName('Lpt10')), 'Lpt10');
  assert.equal(unwrap(fileName(' Night mode. ')), 'Night mode');
  assert.match(errorOf(fileName(' . ')), /gives no file name/);
});

test('fileKeyCollision: case and Unicode normalisation, in files and in the folders they lie in', () => {
  assert.deepEqual(fileKeyCollision(['flows/A.flow.yml', 'flows/a.flow.yml']), [
    'flows/A.flow.yml',
    'flows/a.flow.yml',
  ]);
  const nfc = 'Déco';
  const nfd = 'Déco';
  assert.ok(fileKeyCollision([`flows/${nfc}/x.flow.yml`, `flows/${nfd}/y.flow.yml`]));
  assert.ok(fileKeyCollision(['flows/Lights/x.flow.yml', 'flows/lights/y.flow.yml']));
  assert.equal(fileKeyCollision(['flows/Lights/x.flow.yml', 'flows/Lights/y.flow.yml']), undefined);
});

test('export: two Flows, or two folders, that differ only in case are an error, nothing written', () => {
  const l = lists();
  const study = l.advancedflows[ID.afStudy]!;
  const twin = 'f2000000-0000-4000-8000-000000000001';
  l.advancedflows[twin] = { ...study, id: twin, name: 'STUDY', cards: {} };
  assert.match(
    errorOf(exportTree(l)),
    /Study\.advancedflow\.yml and .*STUDY\.advancedflow\.yml: differ only in case/,
  );

  const l2 = lists();
  const folder = 'f2000000-0000-4000-8000-000000000002';
  l2.folders[folder] = { id: folder, name: 'lights', parent: null };
  l2.advancedflows[twin] = {
    ...l2.advancedflows[ID.afStudy]!,
    id: twin,
    name: 'Other',
    folder,
    cards: {},
  };
  assert.match(errorOf(exportTree(l2)), /flows\/Lights and flows\/lights: differ only in case/);
});

test('plan: two Homey scripts that differ only in case are an error', () => {
  const l = lists();
  l.scripts = [
    { id: 's1', name: 'Print It', code: 'a' },
    { id: 's2', name: 'print it', code: 'b' },
  ];
  const projected = { scripts: [] } as unknown as Projected;
  const step = planScripts(new Map(), l, 'scripts', () => true, projected);
  assert.match(step.errors.join('\n'), /"Print It" and "print it" both map to/);
});

test('writeTree: a Flow renamed only in case -- the old file is deleted first, then the new one written', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'homeyform-names-'));
  await mkdir(join(dir, 'flows'));
  await writeFile(join(dir, 'flows/Night.flow.yml'), 'name: Night\n');
  const r = await writeTree(dir, new Map([['flows/night.flow.yml', 'name: night\n']]));
  assert.deepEqual(r, { written: ['flows/night.flow.yml'], deleted: ['flows/Night.flow.yml'] });
  assert.deepEqual(await walk(join(dir, 'flows')), ['night.flow.yml']);
});
