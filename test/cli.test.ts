// The command line: what it needs from the environment, and its usage. No Homey is reached: every
// case here stops before the network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAIN = fileURLToPath(new URL('../src/shell/main.js', import.meta.url));

const run = (args: readonly string[], env: Readonly<Record<string, string>> = {}) => {
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith('HOMEY_')),
  );
  const r = spawnSync(process.execPath, [MAIN, ...args], {
    env: { ...clean, ...env },
    encoding: 'utf8',
  });
  return { status: r.status, stderr: r.stderr, stdout: r.stdout };
};

test('no command: the usage, exit 64', () => {
  const r = run([]);
  assert.equal(r.status, 64);
  assert.match(r.stderr, /usage: homeyform export/);
  assert.match(r.stderr, /HOMEY_ADDRESS/);
});

test('HOMEY_ADDRESS is required: there is no default address', () => {
  for (const command of ['export', 'plan', 'apply']) {
    const r = run([command], { HOMEY_TOKEN: 'x' });
    assert.equal(r.status, 1, command);
    assert.match(r.stderr, new RegExp(`homeyform ${command}: HOMEY_ADDRESS is not set`), command);
  }
});

test('HOMEY_TOKEN is the one key, for every command', () => {
  for (const command of ['export', 'plan', 'apply']) {
    const r = run([command], { HOMEY_ADDRESS: 'http://homey.test' });
    assert.equal(r.status, 1, command);
    assert.match(r.stderr, new RegExp(`homeyform ${command}: HOMEY_TOKEN is not set`), command);
  }
});

test(
  'the built bin is executable, so an npm link or a checkout runs it by its path',
  {
    skip: process.platform === 'win32' ? 'no mode bits on Windows' : false,
  },
  () => {
    assert.ok(statSync(MAIN).mode & 0o111, `${MAIN} has no execute bit (npm run build sets it)`);
  },
);

test('check needs the address and the key like the other commands, and a scheme', () => {
  assert.match(
    run(['check'], { HOMEY_TOKEN: 'x' }).stderr,
    /homeyform check: HOMEY_ADDRESS is not set/,
  );
  assert.match(
    run(['check'], { HOMEY_ADDRESS: 'http://homey.test' }).stderr,
    /homeyform check: HOMEY_TOKEN is not set/,
  );
  const r = run(['check'], { HOMEY_ADDRESS: '192.0.2.10', HOMEY_TOKEN: 'x' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /HOMEY_ADDRESS has no scheme: set HOMEY_ADDRESS=http:\/\/192\.0\.2\.10/);
});

test('the usage names check and init', () => {
  const r = run([]);
  assert.match(r.stderr, /homeyform check/);
  assert.match(r.stderr, /homeyform init/);
});

test('init without a terminal refuses without --address and HOMEY_TOKEN, and creates nothing', () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'homeyform-cli-')), 'new');
  const r = run(['init', dir], { HOMEY_TOKEN: 'x' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no terminal to ask on/);
  assert.ok(!existsSync(dir));
});

test('init never takes the key as a flag', () => {
  const r = run(['init', '--token', 'x']);
  assert.equal(r.status, 64);
  assert.match(r.stderr, /never a command-line flag/);
});

test('init --ai takes claude, cursor, agents or none', () => {
  const r = run(['init', '--ai', 'copilot']);
  assert.equal(r.status, 64);
  assert.match(r.stderr, /not one of claude, cursor, agents, none/);
});

test('init --help: the usage and the full scope table, exit 0, nothing created', () => {
  const r = run(['init', '--help']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^usage: homeyform init/);
  assert.match(r.stdout, /For apply as well, tick the full scopes instead:/);
  assert.match(r.stdout, /homey\.zone\.readonly/);
});
