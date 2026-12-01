#!/usr/bin/env node
// homeyform export [--out DIR] [--values]
// homeyform plan   [--dir DIR] [paths…] [--prune] [--prune-many]
// homeyform apply  [--dir DIR] [paths…] [--yes] [--prune] [--prune-many]
// homeyform check  [--dir DIR]
// homeyform init   [dir] [--address URL] [--ai claude|cursor|agents|none] [--git]
// From the environment: HOMEY_ADDRESS (the Homey's local Web API, e.g. http://<its IP address>; https fails on
// the Homey's certificate) and
// HOMEY_TOKEN (an API key of the Homey). The key is only ever sent as a header. apply reads each
// `!secret NAME` the files use from the environment variable NAME.
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { hasScheme, normaliseAddress } from '../core/address.js';
import { parseAiChoice } from '../core/ai-guide.js';
import { initHelp } from '../core/init-files.js';
import { redactor } from '../core/redact.js';
import { checkHomey } from './check-command.js';
import { EXIT, runApply, runExport, runPlan } from './commands.js';
import { createClient } from './read-client.js';
import { createWriteClient } from './write-client.js';
import { runInit, type GitResult } from './init-command.js';
import { ask, askHidden } from './prompt.js';

const USAGE = [
  'usage: homeyform export [--out DIR] [--values]',
  '       homeyform plan   [--dir DIR] [paths…] [--prune] [--prune-many]   exit 2 when apply (same flags) would write, 0 not, 1 error',
  '       homeyform apply  [--dir DIR] [paths…] [--yes] [--prune] [--prune-many]   exit 0 applied, 3 declined, 1 error',
  '       homeyform check  [--dir DIR]   can this address and key export and plan? exit 0 yes, 1 no',
  '       homeyform init   [dir] [--address URL] [--ai claude|cursor|agents|none] [--git] [--help]   a new repository: check, export, plan (the key from HOMEY_TOKEN or asked, never a flag)',
  '       --prune-many: --prune, also when it deletes more than 10, or more than a quarter of a kind',
  'environment: HOMEY_ADDRESS (the Homey, e.g. http://<its IP address>), HOMEY_TOKEN (an API key)',
].join('\n');

const out = (s: string): void => console.log(s);
const err = (s: string): void => console.error(s);

/** The Homey's address and key from the environment, or a message saying what is missing. */
const connection = (
  command: string,
): { readonly address: string; readonly token: string } | string => {
  const address = process.env.HOMEY_ADDRESS;
  const token = process.env.HOMEY_TOKEN;
  if (!address)
    return `homeyform ${command}: HOMEY_ADDRESS is not set (the Homey's local address, e.g. http://<its IP address> -- http, not https)`;
  if (!token)
    return `homeyform ${command}: HOMEY_TOKEN is not set (an API key of the Homey; see homeyform's README, "API key")`;
  return { address, token };
};

const exportCommand = async (rest: readonly string[]): Promise<number> => {
  const { values: opts } = parseArgs({
    args: [...rest],
    options: { out: { type: 'string', default: '.' }, values: { type: 'boolean', default: false } },
  });
  const conn = connection('export');
  if (typeof conn === 'string') {
    err(conn);
    return EXIT.error;
  }
  const reader = createClient(conn);
  return runExport({ outDir: opts.out, reader, refreshValues: opts.values, out, err });
};

const planCommand = async (rest: readonly string[]): Promise<number> => {
  const { values: opts, positionals } = parseArgs({
    args: [...rest],
    allowPositionals: true,
    options: {
      dir: { type: 'string', default: '.' },
      prune: { type: 'boolean', default: false },
      'prune-many': { type: 'boolean', default: false },
    },
  });
  const conn = connection('plan');
  if (typeof conn === 'string') {
    err(conn);
    return EXIT.error;
  }
  const reader = createClient(conn);
  return runPlan({
    dir: resolve(opts.dir),
    paths: positionals,
    prune: opts.prune,
    pruneMany: opts['prune-many'],
    reader,
    out,
    err,
    redact: redactor([conn.token]),
  });
};

const applyCommand = async (rest: readonly string[]): Promise<number> => {
  const { values: opts, positionals } = parseArgs({
    args: [...rest],
    allowPositionals: true,
    options: {
      dir: { type: 'string', default: '.' },
      yes: { type: 'boolean', default: false },
      prune: { type: 'boolean', default: false },
      'prune-many': { type: 'boolean', default: false },
    },
  });
  const conn = connection('apply');
  if (typeof conn === 'string') {
    err(conn);
    return EXIT.error;
  }
  const dir = resolve(opts.dir);
  const confirm = async (question: string): Promise<boolean> => {
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    try {
      return (await rl.question(question)).trim() === 'yes';
    } finally {
      rl.close();
    }
  };
  // Two clients with the one key: every read goes through the GET-only client, every write
  // through the allow-listed write client.
  return runApply({
    dir,
    paths: positionals,
    yes: opts.yes,
    prune: opts.prune,
    pruneMany: opts['prune-many'],
    reader: createClient(conn),
    makeWriter: (isVirtualDevice, isGroup) =>
      createWriteClient({ ...conn, isVirtualDevice, isGroup }),
    // `!secret NAME` is the environment variable NAME: how it got there (sops exec-env, op run,
    // a CI secret) is the user's choice.
    env: (name) => process.env[name],
    confirm,
    interactive: Boolean(process.stdin.isTTY),
    out,
    err,
    redact: redactor([conn.token]),
  });
};

const checkCommand = async (rest: readonly string[]): Promise<number> => {
  const { values: opts } = parseArgs({ args: [...rest], options: { dir: { type: 'string' } } });
  const conn = connection('check');
  if (typeof conn === 'string') {
    err(conn);
    return EXIT.error;
  }
  if (!hasScheme(conn.address)) {
    const n = normaliseAddress(conn.address);
    err(
      `homeyform check: HOMEY_ADDRESS has no scheme${n.ok ? `: set HOMEY_ADDRESS=${n.value.address}` : ''}`,
    );
    return EXIT.error;
  }
  const typed = normaliseAddress(conn.address);
  if (!typed.ok) {
    err(`homeyform check: HOMEY_ADDRESS: ${typed.error}`);
    return EXIT.error;
  }
  for (const w of typed.value.warnings) err(`warning: ${w}`);
  const redact = redactor([conn.token]);
  try {
    // A shorter timeout than export's: an address that does not answer is the likely question.
    const report = await checkHomey({
      reader: createClient({ address: typed.value.address, token: conn.token, timeoutMs: 10000 }),
      address: typed.value.address,
      dir: opts.dir === undefined ? undefined : resolve(opts.dir),
      keyFromEnv: 'check',
      out,
      redact,
    });
    return report.ready ? EXIT.ok : EXIT.error;
  } catch (e) {
    err(redact(`homeyform check: ${e instanceof Error ? e.message : String(e)}`));
    return EXIT.error;
  }
};

/** git, without a shell; null when it is not on PATH. */
const gitRunner = async (): Promise<
  ((args: readonly string[], cwd: string) => Promise<GitResult>) | null
> => {
  const run = (args: readonly string[], cwd: string): Promise<GitResult> =>
    new Promise((done) => {
      execFile('git', [...args], { cwd }, (e, stdout, stderr) =>
        done({ ok: e === null, output: `${stdout}${stderr}` }),
      );
    });
  const probe = await run(['--version'], process.cwd());
  return probe.ok ? run : null;
};

const initCommand = async (rest: readonly string[]): Promise<number> => {
  if (rest.some((a) => /^--(token|key)\b/.test(a))) {
    err(
      'homeyform init: the API key is never a command-line flag (it would be in your shell history and the process list): set HOMEY_TOKEN, or let init ask for it',
    );
    return EXIT.usage;
  }
  const { values: opts, positionals } = parseArgs({
    args: [...rest],
    allowPositionals: true,
    options: {
      address: { type: 'string' },
      ai: { type: 'string' },
      git: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (opts.help) {
    for (const line of initHelp()) out(line);
    return EXIT.ok;
  }
  const ai = opts.ai === undefined ? undefined : parseAiChoice(opts.ai);
  if (positionals.length > 1 || (ai !== undefined && !ai.ok)) {
    err(ai !== undefined && !ai.ok ? `homeyform init: ${ai.error}` : USAGE);
    return EXIT.usage;
  }
  return runInit({
    dir: resolve(positionals[0] ?? '.'),
    address: opts.address ?? (process.env.HOMEY_ADDRESS || undefined),
    addressFromEnv: opts.address === undefined && Boolean(process.env.HOMEY_ADDRESS),
    token: process.env.HOMEY_TOKEN || undefined,
    ai: ai?.ok ? ai.value : undefined,
    git: opts.git,
    interactive: Boolean(process.stdin.isTTY && process.stderr.isTTY),
    ask,
    askHidden,
    makeReader: (address, token) => createClient({ address, token }),
    runGit: await gitRunner(),
    // templates/ ships in the package: dist/src/shell/ -> the package's root.
    aiGuide: fileURLToPath(new URL('../../../templates/AI_GUIDE.md', import.meta.url)),
    out,
    err,
  });
};

const main = async (argv: readonly string[]): Promise<number> => {
  const [command, ...rest] = argv;
  switch (command) {
    case 'export':
      return exportCommand(rest);
    case 'plan':
      return planCommand(rest);
    case 'apply':
      return applyCommand(rest);
    case 'check':
      return checkCommand(rest);
    case 'init':
      return initCommand(rest);
    default:
      err(USAGE);
      return EXIT.usage;
  }
};

// The one place an exception ends the program: anything not handled above is a message and exit 1.
main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e: unknown) => {
    err(`homeyform: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(EXIT.error);
  },
);
