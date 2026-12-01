// `homeyform check` against the fake Homey: one GET per kind, never a write, the verdict.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkHomey, repoUsesScripts } from '../src/shell/check-command.js';
import { PLAN_KINDS } from '../src/shell/commands.js';
import { createClient, ENDPOINTS, type Fetch } from '../src/shell/read-client.js';
import { fakeHomey } from './support/fake-homey.js';
import { baseLists } from './support/plan-harness.js';

const KEY = ['check', 'key', 'never', 'printed', '42'].join('-');
const ADDRESS = 'http://homey.test';

const run = async (
  fetch: Fetch,
  opts: { dir?: string; address?: string; keyFromEnv?: 'init' | 'check' } = {},
) => {
  const lines: string[] = [];
  const address = opts.address ?? ADDRESS;
  const report = await checkHomey({
    reader: createClient({ address, token: KEY, fetch }),
    address,
    dir: opts.dir,
    keyFromEnv: opts.keyFromEnv,
    out: (l) => lines.push(l),
  });
  return { report, text: lines.join('\n') };
};

test('check: one GET per kind plan reads, no write, ready when all are readable', async () => {
  const fake = fakeHomey(baseLists());
  const { report, text } = await run(fake.fetch);
  assert.ok(report.ready);
  assert.deepEqual(
    fake.requests.map((r) => `${r.method} ${r.path}`),
    PLAN_KINDS.map((k) => `GET ${ENDPOINTS[k]}`),
  );
  assert.deepEqual(fake.writes(), []);
  assert.match(text, /^Zones +OK$/m);
  assert.match(text, /^HomeyScript scripts +OK$/m);
  assert.match(text, /^export\/plan: ready$/m);
  assert.match(text, /^apply: cannot be checked without writing/m);
  assert.ok(!text.includes(KEY));
});

test('check: HomeyScript refused is a note; with --dir holding scripts, export is ready and plan not', async () => {
  const forbid = (_m: string, p: string): boolean => p.startsWith('app/com.athom.homeyscript');
  const fake = fakeHomey(baseLists(), { forbid });
  const free = await run(fake.fetch);
  assert.ok(free.report.ready);
  assert.match(free.text, /refused \(403\): the key needs homey\.app \(a note/);

  const dir = await mkdtemp(join(tmpdir(), 'homeyform-check-'));
  assert.equal(await repoUsesScripts(dir), false);
  await mkdir(join(dir, 'flows'));
  await writeFile(join(dir, 'flows', 'A.advancedflow.yml'), 'args: { script: "@script(X)" }\n');
  assert.equal(await repoUsesScripts(dir), true);
  const used = await run(fakeHomey(baseLists(), { forbid }).fetch, { dir });
  assert.ok(!used.report.ready);
  assert.ok(used.report.exportReady);
  assert.match(used.text, /^export: ready \(it skips HomeyScript scripts\)$/m);
  assert.match(used.text, /^plan: not ready \(missing: homey\.app\)$/m);

  const scripts = await mkdtemp(join(tmpdir(), 'homeyform-check-'));
  await writeFile(join(scripts, 'homey.yml'), 'scriptsDir: homeyscripts\n');
  await mkdir(join(scripts, 'homeyscripts'));
  await writeFile(join(scripts, 'homeyscripts', 'Is Dark.js'), 'return true;\n');
  assert.equal(await repoUsesScripts(scripts), true);
});

test('check: a refused kind names its scope; not ready', async () => {
  const fake = fakeHomey(baseLists(), { forbid: (_m, p) => p.startsWith('manager/logic') });
  const { report, text } = await run(fake.fetch);
  assert.ok(!report.ready);
  assert.match(text, /^Logic variables +refused \(403\): the key needs homey\.logic\.readonly$/m);
  assert.match(text, /^export\/plan: not ready \(missing: homey\.logic\.readonly\)$/m);
});

test('check: an https address failing on the certificate gets the http hint; one request only', async () => {
  const calls: string[] = [];
  const tlsFetch: Fetch = (input) => {
    calls.push(input instanceof Request ? input.url : input.toString());
    const cause = Object.assign(new Error('self-signed certificate'), {
      code: 'DEPTH_ZERO_SELF_SIGNED_CERT',
    });
    return Promise.reject(new TypeError('fetch failed', { cause }));
  };
  const { report, text } = await run(tlsFetch, { address: 'https://192.0.2.10' });
  assert.ok(!report.ready);
  assert.equal(calls.length, 1);
  assert.match(text, /^Zones +not reachable: DEPTH_ZERO_SELF_SIGNED_CERT/m);
  assert.match(text, /^Devices +not tried: the Homey is not reachable$/m);
  assert.match(text, /use HOMEY_ADDRESS=http:\/\/192\.0\.2\.10$/m);
  assert.ok(!text.includes(KEY));
});

test('check: a key the Homey refuses on every request is one line, and says where it came from', async () => {
  const fake = fakeHomey(baseLists(), { rejectKey: true });
  const { report, text } = await run(fake.fetch, { keyFromEnv: 'check' });
  assert.ok(!report.ready);
  assert.match(text, /The Homey did not accept the key \(401 on every request\)/);
  assert.match(text, /It came from HOMEY_TOKEN in this shell: set it to a new key/);
  assert.doesNotMatch(text, /or it needs/);
  assert.ok(!text.includes(KEY));
});
