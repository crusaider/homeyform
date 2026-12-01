// The scope table (src/core/scopes.ts) is the one source: the read client's kinds, the write
// client's refusals and README.md's "API key" table all agree with it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { READ_KINDS, SCOPE_ROWS, scopeInstructions, scopesFor } from '../src/core/scopes.js';
import { scopeFor } from '../src/core/write-policy.js';
import { KINDS } from '../src/shell/read-client.js';
import { PLAN_KINDS } from '../src/shell/commands.js';

const README = fileURLToPath(new URL('../../README.md', import.meta.url));

test('every kind the read client knows, and plan reads, has a scope', () => {
  assert.deepEqual([...KINDS].toSorted(), Object.keys(READ_KINDS).toSorted());
  for (const k of PLAN_KINDS) assert.ok(READ_KINDS[k], k);
});

test("README.md's API key table names the same scopes as the core's table", () => {
  const text = readFileSync(README, 'utf8');
  const section = text.slice(text.indexOf('## API key'), text.indexOf('## The files'));
  const rows = section
    .split('\n')
    .filter((l) => /^\| [A-Z][a-z]+ +\|/.test(l))
    .map((l) => l.split('|').map((c) => c.trim()))
    .map(([, app, ids]) => ({
      app,
      ids: [...(ids ?? '').matchAll(/`([^`]+)`/g)].map((m) => m[1]),
    }));
  assert.deepEqual(
    rows,
    SCOPE_ROWS.map((r) => ({ app: r.app, ids: [...new Set([r.read, r.write])] })),
  );
});

test('the write client names the same scopes as before the table', () => {
  assert.equal(scopeFor('manager/zones/zone/z1'), 'homey.zone');
  assert.equal(scopeFor('manager/logic/variable'), 'homey.logic');
  assert.equal(scopeFor('manager/alarms/alarm/a1'), 'homey.alarm');
  assert.equal(scopeFor('manager/flow/advancedflow/f1'), 'homey.flow');
  assert.equal(scopeFor('manager/devices/device/d1'), 'homey.device');
  assert.equal(scopeFor('manager/drivers/pairsession'), 'homey.device');
  assert.equal(scopeFor('app/com.athom.homeyscript/script/s1'), 'homey.app');
  assert.equal(scopeFor('manager/other/x/y'), '(unknown)');
});

test('the two levels: apply keeps Users read-only, HomeyScript only when asked for', () => {
  assert.ok(!scopesFor('read', { homeyScript: false }).includes('homey.app'));
  assert.ok(scopesFor('read', { homeyScript: true }).includes('homey.app'));
  const write = scopesFor('write', { homeyScript: false });
  assert.ok(write.includes('homey.user.readonly'));
  assert.ok(write.includes('homey.flow'));
  assert.ok(!write.some((s) => s.endsWith('.readonly') && s !== 'homey.user.readonly'));
});

test("init's instructions list every scope id, and say Apps is needed even to read scripts", () => {
  const text = scopeInstructions().join('\n');
  for (const r of SCOPE_ROWS) {
    assert.ok(text.includes(r.read), r.read);
    assert.ok(text.includes(r.write), r.write);
  }
  assert.match(text, /needed even to read/);
});
