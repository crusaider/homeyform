// `homeyform init` against the fake Homey, and its pure parts: homey.yml's text, the hidden
// input. No terminal and no real git: the prompts and git are passed in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultConfig, parseConfig } from '../src/core/config.js';
import { EMPTY_INPUT, typeHidden } from '../src/core/hidden-input.js';
import {
  GITIGNORE,
  gitignoreAddition,
  HOMEY_YML,
  initDir,
  initHelp,
  nextSteps,
  refusedDir,
  shellWord,
  type DirEntry,
} from '../src/core/init-files.js';
import { firstKeyInstructions, scopeInstructions } from '../src/core/scopes.js';
import {
  aiKeyAdvice,
  aiTarget,
  aiWrites,
  parseAiChoice,
  POINTER_SECTION,
} from '../src/core/ai-guide.js';
import { load } from '../src/core/yaml.js';
import {
  runInit,
  writeAiGuide,
  type GitResult,
  type InitCommand,
} from '../src/shell/init-command.js';
import { createClient } from '../src/shell/read-client.js';
import { fakeHomey, type FakeHomey } from './support/fake-homey.js';
import { baseLists } from './support/plan-harness.js';
import { AUTH_VALUE } from './support/synthetic.js';
import { errorOf, unwrap } from './support/helpers.js';

const KEY = ['init', 'key', 'never', 'printed', '7'].join('-');
const AI_GUIDE = fileURLToPath(new URL('../../templates/AI_GUIDE.md', import.meta.url));

const newDir = async (): Promise<string> =>
  join(await mkdtemp(join(tmpdir(), 'homeyform-init-')), 'my-homey');

interface Run {
  readonly code: number;
  readonly out: string;
  readonly err: string;
  readonly asked: readonly string[];
  readonly git: readonly string[];
  readonly addresses: readonly string[];
  readonly tokens: readonly string[];
}

const run = async (
  fake: FakeHomey,
  opts: Partial<InitCommand> & { answers?: readonly string[]; gitFails?: string },
): Promise<Run> => {
  const out: string[] = [];
  const err: string[] = [];
  const asked: string[] = [];
  const git: string[] = [];
  const addresses: string[] = [];
  const tokens: string[] = [];
  const answers = [...(opts.answers ?? [])];
  const runGit = async (args: readonly string[]): Promise<GitResult> => {
    git.push(args.join(' '));
    return Promise.resolve(
      opts.gitFails !== undefined && args[0] === opts.gitFails
        ? { ok: false, output: 'Please tell me who you are.' }
        : { ok: true, output: '' },
    );
  };
  const code = await runInit({
    dir: opts.dir ?? (await newDir()),
    interactive: false,
    ask: (q) => {
      asked.push(q);
      return Promise.resolve(answers.shift() ?? '');
    },
    askHidden: (q) => {
      asked.push(q);
      return Promise.resolve(answers.shift() ?? '');
    },
    makeReader: (address, token) => {
      addresses.push(address);
      tokens.push(token);
      return createClient({ address, token, fetch: fake.fetch });
    },
    runGit,
    aiGuide: AI_GUIDE,
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    ...opts,
  });
  return { code, out: out.join('\n'), err: err.join('\n'), asked, git, addresses, tokens };
};

test("homey.yml as init writes it is the defaults (every key a comment), with config.ts's keys", () => {
  assert.deepEqual(unwrap(parseConfig(unwrap(load(HOMEY_YML)))), defaultConfig);
  for (const key of ['secrets:', 'standardFlowFolder:', 'scriptsDir:'])
    assert.ok(HOMEY_YML.includes(`# ${key}`), key);
  assert.match(GITIGNORE, /^\.env$/m);
  assert.doesNotMatch(GITIGNORE, /\*\.env/); // a committed *.sops.env must not be ignored
});

test('next steps: the cd line is a shell word, quoted only when it needs to be', () => {
  assert.equal(shellWord('/home/u/my-homey'), '/home/u/my-homey');
  assert.equal(shellWord('/home/u/my homey'), "'/home/u/my homey'");
  assert.equal(shellWord("/home/u/it's"), "'/home/u/it'\\''s'");
  const lines = nextSteps({ dir: '/tmp/a b', address: 'http://192.0.2.10' });
  assert.ok(lines.includes("  cd '/tmp/a b'"));
  assert.ok(lines.includes('    export HOMEY_ADDRESS=http://192.0.2.10'));
  assert.ok(
    lines.includes(
      '    read -rs HOMEY_TOKEN && export HOMEY_TOKEN HOMEY_ADDRESS=http://192.0.2.10',
    ),
  );
  const text = lines.join('\n');
  assert.match(text, /export HOMEY_TOKEN=<the key>/);
  assert.match(text, /chmod 600 \.env/);
  assert.match(text, /set -a; \. \.\/\.env; set \+a/);
  assert.match(text, /in clear on disk/);
});

test('the assistant: --ai or the answer -> the file it reads', () => {
  assert.equal(unwrap(parseAiChoice('1')), 'claude');
  assert.equal(unwrap(parseAiChoice('2')), 'cursor');
  assert.equal(unwrap(parseAiChoice(' 3 ')), 'agents');
  assert.equal(unwrap(parseAiChoice('4')), 'none');
  assert.equal(unwrap(parseAiChoice('')), 'none');
  assert.equal(unwrap(parseAiChoice('Cursor')), 'cursor');
  assert.match(errorOf(parseAiChoice('5')), /not one of claude, cursor, agents, none/);
  assert.equal(aiTarget('claude'), 'CLAUDE.md');
  assert.equal(aiTarget('cursor'), '.cursor/rules/homeyform.mdc');
  assert.equal(aiTarget('agents'), 'AGENTS.md');
  assert.equal(aiTarget('none'), null);
});

test('the guide: a new file, or a pointer appended and AI_GUIDE.md -- never an overwrite', () => {
  const none = (): undefined => undefined;
  assert.deepEqual(aiWrites('none', 'G', none), []);
  assert.deepEqual(aiWrites('agents', 'G', none), [
    { path: 'AGENTS.md', text: 'G', mode: 'create' },
  ]);
  assert.deepEqual(
    aiWrites('claude', 'G', (p) => (p === 'CLAUDE.md' ? '# Mine' : undefined)),
    [
      { path: 'CLAUDE.md', text: POINTER_SECTION, mode: 'append' },
      { path: 'AI_GUIDE.md', text: 'G', mode: 'create' },
    ],
  );
  assert.deepEqual(
    aiWrites('claude', 'G', () => '# Mine'),
    [{ path: 'CLAUDE.md', text: POINTER_SECTION, mode: 'append' }],
  );
  assert.deepEqual(
    aiWrites('claude', 'G', () => `# Mine${POINTER_SECTION}`),
    [],
  );
  // The guide itself, written by an earlier run: left as it is.
  assert.deepEqual(
    aiWrites('agents', 'G', () => 'G'),
    [],
  );
  assert.match(POINTER_SECTION, /\[AI_GUIDE\.md\]\(AI_GUIDE\.md\)/);
});

test("the key advice: a read-only key for the assistant, and HomeyScript's caveat", () => {
  const text = aiKeyAdvice().join(' ');
  assert.match(text, /read-only key/);
  assert.match(text, /separate key that may write/);
  assert.match(text, /homey\.app\) even to read/);
  assert.match(text, /Without scripts, the read-only scopes suffice/);
});

test('writeAiGuide in a directory that has the file: appends the pointer, keeps what was there', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'homeyform-ai-'));
  await writeFile(join(dir, 'CLAUDE.md'), '# Mine\n');
  assert.deepEqual(await writeAiGuide(dir, 'claude', AI_GUIDE), [
    'appended to CLAUDE.md',
    'wrote   AI_GUIDE.md',
  ]);
  assert.equal(await readFile(join(dir, 'CLAUDE.md'), 'utf8'), `# Mine\n${POINTER_SECTION}`);
  assert.equal(await readFile(join(dir, 'AI_GUIDE.md'), 'utf8'), await readFile(AI_GUIDE, 'utf8'));
  // Again: nothing, the pointer is there and AI_GUIDE.md is left as it is.
  assert.deepEqual(await writeAiGuide(dir, 'claude', AI_GUIDE), []);
});

test('hidden input: Enter ends, backspace deletes, a paste is one chunk, Ctrl-C cancels', () => {
  const pasted = typeHidden(EMPTY_INPUT, 'abc-123\r');
  assert.deepEqual(pasted, { value: 'abc-123', done: true, cancelled: false });
  const typed = ['a', 'b', 'x', '\x7f', 'c', '\x1b[D', '\n'].reduce(typeHidden, EMPTY_INPUT);
  assert.equal(typed.value, 'abc');
  assert.ok(typed.done);
  assert.ok(typeHidden(EMPTY_INPUT, 'ab\x03').cancelled);
  assert.ok(typeHidden(EMPTY_INPUT, '\x04').cancelled);
  assert.ok(typeHidden(typeHidden(EMPTY_INPUT, 'k'), '\x04').done);
  assert.equal(typeHidden(EMPTY_INPUT, '\x1b[200~key\x1b[201~').value, 'key');
  assert.equal(typeHidden(typeHidden(EMPTY_INPUT, 'k\r'), 'more').value, 'k');
});

test('init without a terminal, from --address and HOMEY_TOKEN: files, export, git, plan "No changes"', async () => {
  const fake = fakeHomey(baseLists());
  const dir = await newDir();
  const r = await run(fake, { dir, address: '192.0.2.10/', token: KEY, git: true, ai: 'claude' });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.asked, []);
  assert.deepEqual(r.addresses, ['http://192.0.2.10']);
  assert.equal(await readFile(join(dir, 'homey.yml'), 'utf8'), HOMEY_YML);
  assert.equal(await readFile(join(dir, '.gitignore'), 'utf8'), GITIGNORE);
  assert.equal(await readFile(join(dir, 'CLAUDE.md'), 'utf8'), await readFile(AI_GUIDE, 'utf8'));
  assert.ok(!existsSync(join(dir, 'AI_GUIDE.md')));
  assert.match(r.out, /give it a read-only key/);
  assert.ok(existsSync(join(dir, 'zones.yml')));
  assert.ok(existsSync(join(dir, 'flows.lock.yml')));
  assert.match(r.out, /homey\.zone\.readonly/); // the scopes to tick
  assert.match(r.out, /^export\/plan: ready$/m); // the check's table
  assert.match(r.out, /No changes/);
  assert.match(r.out, /^Next steps:$/m);
  assert.match(
    r.out,
    /read -rs HOMEY_TOKEN && export HOMEY_TOKEN HOMEY_ADDRESS=http:\/\/192\.0\.2\.10/,
  );
  assert.deepEqual(r.git, [
    'init --quiet',
    'add --all',
    'commit --quiet -m First export (homeyform init)',
  ]);
  assert.deepEqual(fake.writes(), []);
  assert.ok(!`${r.out}\n${r.err}`.includes(KEY));
});

test('init asks on a terminal: the address, the key hidden, git (declined)', async () => {
  const fake = fakeHomey(baseLists());
  const dir = await newDir();
  const r = await run(fake, {
    dir,
    interactive: true,
    answers: ['192.0.2.10:8080', KEY, '5', '2', 'n'],
  });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.asked.length, 5);
  assert.match(r.asked[0] ?? '', /address/);
  assert.match(
    r.asked[1] ?? '',
    /^Step 3 of 4: paste the key here \(it is not shown as you type\)/,
  );
  assert.match(r.asked[2] ?? '', /AI assistant/);
  assert.match(r.asked[3] ?? '', /AI assistant/); // 5 is not an answer: asked again
  assert.match(r.asked[4] ?? '', /git/);
  assert.match(
    await readFile(join(dir, '.cursor', 'rules', 'homeyform.mdc'), 'utf8'),
    /^---\ndescription: .*\nalwaysApply: true\n---\n\n# Editing this Homey's files/,
  );
  assert.match(r.out, /HomeyScript needs the full Apps scope \(homey\.app\) even to read/);
  assert.match(r.err, /IP address is shown/);
  assert.deepEqual(r.addresses, ['http://192.0.2.10:8080']);
  assert.deepEqual(r.git, []);
  assert.ok(!`${r.out}\n${r.err}`.includes(KEY));
});

test('init asks again for an address that is not one, and warns on https', async () => {
  const fake = fakeHomey(baseLists());
  const r = await run(fake, {
    interactive: true,
    token: KEY,
    answers: ['http://192.0.2.10/api', 'https://192.0.2.10', '', '', 'n'],
  });
  assert.equal(r.code, 0, r.err);
  assert.match(r.asked[2] ?? '', /^HOMEY_TOKEN is set in this shell\. Use it\? \[Y\/n\] $/);
  assert.match(r.err, /no path/);
  assert.match(r.err, /warning: https usually fails/);
  assert.deepEqual(r.addresses, ['https://192.0.2.10']);
});

test('init refuses a directory that is not empty, before any question', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'homeyform-init-'));
  await writeFile(join(dir, 'notes.txt'), 'x');
  const fake = fakeHomey(baseLists());
  const r = await run(fake, { dir, interactive: true });
  assert.equal(r.code, 1);
  assert.match(r.err, /is not empty \(notes\.txt\): init continues only in a directory/);
  assert.deepEqual(r.asked, []);
  assert.deepEqual(fake.requests, []);
  const file = join(dir, 'notes.txt');
  assert.match((await run(fake, { dir: file, interactive: true })).err, /not a directory/);
});

test('init into an empty directory is fine', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'homeyform-init-'));
  const r = await run(fakeHomey(baseLists()), { dir, address: '192.0.2.10', token: KEY });
  assert.equal(r.code, 0, r.err);
  assert.ok(existsSync(join(dir, 'zones.yml')));
});

test('init without a terminal needs both --address and HOMEY_TOKEN; nothing is created', async () => {
  const dir = await newDir();
  const fake = fakeHomey(baseLists());
  const noKey = await run(fake, { dir, address: '192.0.2.10' });
  assert.equal(noKey.code, 1);
  assert.match(noKey.err, /no terminal to ask on/);
  const noAddress = await run(fake, { dir, token: KEY });
  assert.equal(noAddress.code, 1);
  assert.ok(!existsSync(dir));
  assert.deepEqual(fake.requests, []);
});

test('init stops before writing anything when the check fails', async () => {
  const dir = await newDir();
  const fake = fakeHomey(baseLists(), { forbid: (_m, p) => p.startsWith('manager/zones') });
  const r = await run(fake, { dir, address: '192.0.2.10', token: KEY });
  assert.equal(r.code, 1);
  assert.match(r.out, /refused \(403\): the key needs homey\.zone\.readonly/);
  assert.match(r.err, /nothing written/);
  assert.ok(!existsSync(dir));
  assert.deepEqual(fake.writes(), []);
});

test('init: HomeyScript refused, and Flows run scripts: the export is written, plan is not called a failed round trip', async () => {
  const fake = fakeHomey(baseLists(), {
    forbid: (_m, p) => p.startsWith('app/com.athom.homeyscript'),
  });
  const dir = await newDir();
  const r = await run(fake, { dir, address: '192.0.2.10', token: KEY });
  // The sample has a Flow whose condition runs a script.
  assert.equal(r.code, 1);
  assert.match(r.out, /a note: only to use HomeyScript/);
  assert.ok(existsSync(join(dir, 'zones.yml')));
  assert.match(r.err, /Give the key the Apps scope \(homey\.app\)/);
  assert.doesNotMatch(r.err, /open an issue/);
});

test('init: HomeyScript refused on a Homey whose Flows run no script is fine', async () => {
  const lists = baseLists();
  const flows = Object.fromEntries(
    Object.entries(lists.advancedflows ?? {}).filter(
      ([, f]) => !JSON.stringify(f).includes('homeyscript'),
    ),
  );
  const fake = fakeHomey(
    { ...lists, advancedflows: flows, scripts: {} },
    { forbid: (_m, p) => p.startsWith('app/com.athom.homeyscript') },
  );
  const r = await run(fake, { address: '192.0.2.10', token: KEY });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /No changes/);
});

test('init: a failed git commit (no identity) is a warning; the files stay staged', async () => {
  const r = await run(fakeHomey(baseLists()), {
    address: '192.0.2.10',
    token: KEY,
    git: true,
    gitFails: 'commit',
  });
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /git commit failed: Please tell me who you are/);
  assert.match(r.err, /commit them yourself/);
});

test('init without git on PATH skips it', async () => {
  const r = await run(fakeHomey(baseLists()), {
    address: '192.0.2.10',
    token: KEY,
    git: true,
    runGit: null,
  });
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /git is not on PATH/);
});

test('init on a terminal asks before it uses HOMEY_ADDRESS and HOMEY_TOKEN; yes skips the prompts', async () => {
  const fake = fakeHomey(baseLists());
  const r = await run(fake, {
    interactive: true,
    address: '192.0.2.10',
    addressFromEnv: true,
    token: KEY,
    answers: ['', 'y', '', 'n'],
  });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.asked.slice(0, 2), [
    'HOMEY_ADDRESS is set in this shell (http://192.0.2.10). Use it? [Y/n] ',
    'HOMEY_TOKEN is set in this shell. Use it? [Y/n] ',
  ]);
  assert.deepEqual(r.tokens, [KEY]);
  assert.doesNotMatch(r.out, /create an API key/);
  // The steps, in order.
  const steps = [...r.out.matchAll(/^Step (\d) of 4: /gm)].map((m) => m[1]);
  assert.deepEqual(steps, ['1', '2', '3', '4']);
  assert.ok(!`${r.out}\n${r.err}`.includes(KEY));
});

test('init on a terminal: "n" to HOMEY_ADDRESS and HOMEY_TOKEN asks for new ones', async () => {
  const fake = fakeHomey(baseLists());
  const typed = ['typed', 'key', '9'].join('-');
  const r = await run(fake, {
    interactive: true,
    address: '192.0.2.10',
    addressFromEnv: true,
    token: KEY,
    answers: ['n', '192.0.2.20', 'n', typed, '', 'n'],
  });
  assert.equal(r.code, 0, r.err);
  assert.match(r.asked[1] ?? '', /address \(http/);
  assert.match(r.asked[3] ?? '', /^Step 3 of 4: paste the key here/);
  assert.deepEqual(r.addresses, ['http://192.0.2.20']);
  assert.deepEqual(r.tokens, [typed]);
  assert.match(r.out, /^Step 2 of 4: create an API key$/m);
  assert.match(r.out, /Copy the key; you will paste it next\./);
});

test('init: --address is used without a question, even on a terminal', async () => {
  const r = await run(fakeHomey(baseLists()), {
    interactive: true,
    address: '192.0.2.10',
    answers: [KEY, '', 'n'],
  });
  assert.equal(r.code, 0, r.err);
  assert.match(r.asked[0] ?? '', /^Step 3 of 4: paste the key/);
});

test('init without a terminal uses HOMEY_ADDRESS and HOMEY_TOKEN as they are', async () => {
  const r = await run(fakeHomey(baseLists()), {
    address: '192.0.2.10',
    addressFromEnv: true,
    token: KEY,
  });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.asked, []);
  assert.match(r.out, /^Step 3 of 4: using the key in HOMEY_TOKEN \(not shown\)$/m);
});

test('init: a HOMEY_TOKEN the Homey refuses outright says so once, and how to replace it', async () => {
  const dir = await newDir();
  const fake = fakeHomey(baseLists(), { rejectKey: true });
  const r = await run(fake, { dir, address: '192.0.2.10', token: KEY });
  assert.equal(r.code, 1);
  assert.match(r.out, /The Homey did not accept the key \(401 on every request\)/);
  assert.match(r.out, /`unset HOMEY_TOKEN` and run again, or paste a new one/);
  assert.doesNotMatch(r.out, /or it needs/);
  assert.ok(!existsSync(dir));
  // A typed key that is refused: no word about HOMEY_TOKEN.
  const typed = await run(fakeHomey(baseLists(), { rejectKey: true }), {
    dir,
    interactive: true,
    address: '192.0.2.10',
    answers: [KEY],
  });
  assert.equal(typed.code, 1);
  assert.doesNotMatch(typed.out, /HOMEY_TOKEN/);
});

test('the short key instructions: where, the read-only boxes, Apps in one line; the full table is elsewhere', () => {
  const short = firstKeyInstructions().join('\n');
  assert.match(short, /Settings -> API keys -> New API key/);
  assert.match(short, /Tick these, each read-only: Zones, Devices, Flows, Logic, Alarms, Users\./);
  assert.equal(short.split('\n').filter((l) => /HomeyScript/.test(l)).length, 1);
  assert.match(short, /you will paste it next/);
  assert.match(short, /homeyform init --help/);
  assert.doesNotMatch(short, /homey\.zone/);
  const help = initHelp().join('\n');
  assert.match(help, /^usage: homeyform init/);
  assert.ok(help.includes(scopeInstructions().join('\n')));
});

test('the directory rule: new, an unfinished init (continue), or refused naming what is there', () => {
  const f = (name: string): DirEntry => ({ name, isDirectory: false });
  const d = (name: string): DirEntry => ({ name, isDirectory: true });
  assert.deepEqual(initDir(null), { kind: 'new' });
  assert.deepEqual(initDir([]), { kind: 'new' });
  assert.deepEqual(
    initDir([f('homey.yml'), f('.gitignore'), f('.env'), d('.git'), f('CLAUDE.md'), d('.cursor')]),
    { kind: 'continue', homeyYml: true },
  );
  assert.deepEqual(initDir([f('.git'), f('AGENTS.md'), f('AI_GUIDE.md'), f('.DS_Store')]), {
    kind: 'continue',
    homeyYml: false,
  });
  // An export's files, a homey.yml that is a directory, anything else: refused.
  assert.deepEqual(initDir([f('homey.yml'), f('zones.yml'), d('flows')]), {
    kind: 'refuse',
    unexpected: ['flows', 'zones.yml'],
  });
  assert.deepEqual(initDir([d('homey.yml')]), { kind: 'refuse', unexpected: ['homey.yml'] });
  assert.deepEqual(initDir([d('.env')]), { kind: 'refuse', unexpected: ['.env'] });
  const many = refusedDir('/x', ['a', 'b', 'c', 'd', 'e', 'f', 'g']);
  assert.match(many, /^\/x is not empty \(a, b, c, d, e, and 2 more\)/);
  assert.match(many, /run homeyform export there/);
});

test('init continues in a directory an earlier init left: homey.yml and .env kept, files skipped', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'homeyform-init-'));
  const mine = `${HOMEY_YML}\nstandardFlowFolder: Voice\n`;
  await writeFile(join(dir, 'homey.yml'), mine);
  await writeFile(join(dir, '.env'), 'export HOMEY_ADDRESS=http://192.0.2.10\n');
  await mkdir(join(dir, '.git'));
  const r = await run(fakeHomey(baseLists()), { dir, address: '192.0.2.10', token: KEY });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, new RegExp(`^continuing in ${dir} \\(homey\\.yml kept\\)$`, 'm'));
  assert.match(r.out, /^kept {4}homey\.yml$/m);
  assert.match(r.out, /^wrote {3}\.gitignore$/m);
  assert.equal(await readFile(join(dir, 'homey.yml'), 'utf8'), mine);
  assert.ok(existsSync(join(dir, 'zones.yml')));
});

test('init refuses an unfinished directory whose homey.yml does not parse, before any question', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'homeyform-init-'));
  await writeFile(join(dir, 'homey.yml'), 'secrets: [{ name: X, pattern: "(" }]\n');
  const fake = fakeHomey(baseLists());
  const r = await run(fake, { dir, interactive: true });
  assert.equal(r.code, 1);
  assert.match(r.err, /rule X/);
  assert.deepEqual(r.asked, []);
  assert.deepEqual(fake.requests, []);
});

test("init refuses a directory with an export's files, naming them", async () => {
  const dir = await mkdtemp(join(tmpdir(), 'homeyform-init-'));
  await writeFile(join(dir, 'homey.yml'), HOMEY_YML);
  await writeFile(join(dir, 'zones.yml'), '[]\n');
  const r = await run(fakeHomey(baseLists()), { dir, address: '192.0.2.10', token: KEY });
  assert.equal(r.code, 1);
  assert.match(r.err, /is not empty \(zones\.yml\)/);
});

test('init run twice with the same assistant: the guide is not appended to itself', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'homeyform-init-'));
  await writeFile(join(dir, 'CLAUDE.md'), await readFile(AI_GUIDE, 'utf8'));
  await writeFile(join(dir, 'homey.yml'), HOMEY_YML);
  const r = await run(fakeHomey(baseLists()), {
    dir,
    address: '192.0.2.10',
    token: KEY,
    ai: 'claude',
  });
  assert.equal(r.code, 0, r.err);
  assert.equal(await readFile(join(dir, 'CLAUDE.md'), 'utf8'), await readFile(AI_GUIDE, 'utf8'));
  assert.ok(!existsSync(join(dir, 'AI_GUIDE.md')));
});

/** The sample with a Logic variable holding a credential: export refuses it. */
const withSecret = (): ReturnType<typeof baseLists> => {
  const l = baseLists();
  return {
    ...l,
    variables: {
      ...l.variables,
      'var-hub-auth': { id: 'var-hub-auth', name: 'hubAuth', type: 'string', value: AUTH_VALUE },
    },
  };
};

test('init: a literal secret on the first export becomes a question; yes adds the rule and exports again', async () => {
  const dir = await newDir();
  const fake = fakeHomey(withSecret());
  const r = await run(fake, {
    dir,
    interactive: true,
    address: '192.0.2.10',
    token: KEY,
    answers: ['', '', '', 'n'], // the key from HOMEY_TOKEN, no assistant, add the rules, no git
  });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.asked[2], 'Add these rules to homey.yml? [Y/n] ');
  assert.match(r.err, /refusing to write anything: 1 literal secret/);
  assert.match(r.err, / {2}secrets:\n {4}- name: HUB_AUTH\n {6}variable: hubAuth/);
  assert.match(r.out, /added 1 secret rule\(s\) to homey\.yml/);
  const yml = await readFile(join(dir, 'homey.yml'), 'utf8');
  assert.ok(yml.startsWith(HOMEY_YML), 'the comments are kept');
  assert.deepEqual(unwrap(parseConfig(unwrap(load(yml)))).secrets, [
    { name: 'HUB_AUTH', variable: 'hubAuth' },
  ]);
  assert.match(await readFile(join(dir, 'variables.yml'), 'utf8'), /!secret HUB_AUTH/);
  assert.match(r.out, /No changes/);
  const all = `${r.out}\n${r.err}`;
  assert.ok(!all.includes(AUTH_VALUE) && !all.includes('x'.repeat(24)), 'never the value');
});

test('init: "n" to the secrets question stops, says init continues, and a rerun does', async () => {
  const dir = await newDir();
  const declined = await run(fakeHomey(withSecret()), {
    dir,
    interactive: true,
    address: '192.0.2.10',
    token: KEY,
    answers: ['', '', 'n'],
  });
  assert.equal(declined.code, 1);
  assert.match(declined.err, /Add the rules to homey\.yml yourself/);
  assert.match(declined.err, /run homeyform init .* again: it continues in that directory/);
  assert.equal(await readFile(join(dir, 'homey.yml'), 'utf8'), HOMEY_YML);
  assert.ok(!existsSync(join(dir, 'variables.yml')), 'export wrote nothing');
  // The user adds the rule by hand; the rerun continues and keeps it.
  const mine = `${HOMEY_YML}secrets:\n  - name: HUB_AUTH\n    variable: hubAuth\n`;
  await writeFile(join(dir, 'homey.yml'), mine);
  const again = await run(fakeHomey(withSecret()), { dir, address: '192.0.2.10', token: KEY });
  assert.equal(again.code, 0, again.err);
  assert.match(again.out, /continuing in .* \(homey\.yml kept\)/);
  assert.equal(await readFile(join(dir, 'homey.yml'), 'utf8'), mine);
});

test('init without a terminal: a literal secret stops with the instructions and the rerun hint', async () => {
  const dir = await newDir();
  const r = await run(fakeHomey(withSecret()), { dir, address: '192.0.2.10', token: KEY });
  assert.equal(r.code, 1);
  assert.deepEqual(r.asked, []);
  assert.match(r.err, /variable: hubAuth/);
  assert.match(r.err, /Add the rules above to homey\.yml/);
  assert.match(r.err, /it continues in that directory \(homey\.yml kept\)/);
  assert.equal(await readFile(join(dir, 'homey.yml'), 'utf8'), HOMEY_YML);
});

test('a kept .gitignore without .env gets it, so the first commit cannot hold the key', async () => {
  assert.equal(gitignoreAddition(GITIGNORE), null);
  assert.equal(gitignoreAddition('node_modules/\n/.env\n'), null);
  assert.match(gitignoreAddition('dist') ?? '', /^\n# Added by homeyform init.*\n\.env\n$/);
  assert.match(gitignoreAddition('.env.example\n') ?? '', /\n\.env\n$/);
  const dir = await mkdtemp(join(tmpdir(), 'homeyform-init-'));
  await writeFile(join(dir, '.gitignore'), 'dist/\n');
  await writeFile(join(dir, '.env'), 'export HOMEY_ADDRESS=http://192.0.2.10\n');
  await mkdir(join(dir, '.git'));
  const r = await run(fakeHomey(baseLists()), {
    dir,
    address: '192.0.2.10',
    token: KEY,
    git: true,
  });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^kept {4}\.gitignore$/m);
  assert.match(r.out, /^added \.env to \.gitignore$/m);
  const ignore = await readFile(join(dir, '.gitignore'), 'utf8');
  assert.ok(ignore.startsWith('dist/\n'));
  assert.match(ignore, /^\.env$/m);
  assert.ok(r.git.includes('add --all'));
});
