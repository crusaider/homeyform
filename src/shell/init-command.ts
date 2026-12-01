// `homeyform init [dir]`: a new repository for a Homey, from nothing to a first export that plan
// says matches. The address, the scopes to tick, the key (never echoed, never written), check,
// homey.yml and .gitignore, export, git if wanted, plan. Every effect but the files is passed in
// (the prompts, the client, git), so the tests run it against the fake Homey.
import { appendFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  AI_QUESTION,
  aiKeyAdvice,
  aiTarget,
  aiWrites,
  parseAiChoice,
  type AiChoice,
} from '../core/ai-guide.js';
import { ADDRESS_HINT, normaliseAddress } from '../core/address.js';
import {
  addressFromEnvQuestion,
  GITIGNORE,
  gitignoreAddition,
  HOMEY_YML,
  initDir,
  KEY_PROMPT,
  nextSteps,
  refusedDir,
  resumeHint,
  SECRETS_QUESTION,
  step,
  TOKEN_FROM_ENV_QUESTION,
  type InitDir,
} from '../core/init-files.js';
import type { SecretFinding } from '../core/literal-secrets.js';
import { redactor } from '../core/redact.js';
import { appendSecretRules, rulesToAdd, secretRulesText } from '../core/secret-suggestions.js';
import { firstKeyInstructions, HOMEYSCRIPT_SCOPE, scopeInstructions } from '../core/scopes.js';
import { checkHomey, repoUsesScripts } from './check-command.js';
import { EXIT, runExport, runPlan } from './commands.js';
import type { ReadClient } from './read-client.js';
import { readConfig } from './repo-files.js';

type Print = (line: string) => void;

export interface GitResult {
  readonly ok: boolean;
  readonly output: string;
}

export interface InitCommand {
  /** The directory to create the repository in (resolved): new, empty, or an unfinished init's. */
  readonly dir: string;
  /** --address, or HOMEY_ADDRESS. */
  readonly address?: string | undefined;
  /** `address` is HOMEY_ADDRESS (not --address): on a terminal, init asks before it uses it. */
  readonly addressFromEnv?: boolean;
  /** HOMEY_TOKEN: the only way to give the key without the prompt; asked about on a terminal. */
  readonly token?: string | undefined;
  /** --ai: the assistant to write the guide for; asked on a terminal when not given. */
  readonly ai?: AiChoice | undefined;
  /** --git: git init and commit without asking. */
  readonly git?: boolean;
  /** stdin and stderr are a terminal. */
  readonly interactive: boolean;
  readonly ask: (question: string) => Promise<string>;
  readonly askHidden: (question: string) => Promise<string>;
  readonly makeReader: (address: string, token: string) => ReadClient;
  /** Runs git with these arguments in `cwd`; null when git is not on PATH. */
  readonly runGit: ((args: readonly string[], cwd: string) => Promise<GitResult>) | null;
  /** templates/AI_GUIDE.md of the installed package. */
  readonly aiGuide: string;
  readonly out: Print;
  readonly err: Print;
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    (e: unknown) => {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw e;
    },
  );

/**
 * The AI guide where `choice`'s assistant reads it (src/core/ai-guide.ts): a new file, or a
 * pointer appended to the assistant's file that is there and the guide as AI_GUIDE.md. Never
 * overwrites: a create fails if the file appeared meanwhile.
 * @returns the files written, as `wrote <path>` / `appended to <path>`
 */
export const writeAiGuide = async (
  dir: string,
  choice: AiChoice,
  guidePath: string,
): Promise<readonly string[]> => {
  const target = aiTarget(choice);
  if (target === null) return [];
  const guide = await readFile(guidePath, 'utf8');
  const texts = new Map(
    (
      await Promise.all(
        [target, 'AI_GUIDE.md'].map(async (p) =>
          (await exists(join(dir, p))) ? [[p, await readFile(join(dir, p), 'utf8')] as const] : [],
        ),
      )
    ).flat(),
  );
  const done: string[] = [];
  for (const w of aiWrites(choice, guide, (p) => texts.get(p))) {
    const path = join(dir, w.path);
    if (w.mode === 'append') {
      await appendFile(path, w.text);
      done.push(`appended to ${w.path}`);
    } else {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, w.text, { flag: 'wx' });
      done.push(`wrote   ${w.path}`);
    }
  }
  return done;
};

/** The assistant: --ai, else asked on a terminal, else none. */
const theAssistant = async ({
  ai,
  interactive,
  ask,
  err,
}: Pick<InitCommand, 'ai' | 'interactive' | 'ask' | 'err'>): Promise<AiChoice> => {
  if (ai !== undefined || !interactive) return ai ?? 'none';
  for (let tries = 0; tries < 3; tries += 1) {
    const c = parseAiChoice(await ask(`\n${AI_QUESTION}`));
    if (c.ok) return c.value;
    err('answer 1, 2, 3 or 4');
  }
  return 'none';
};

/** What init may do with `dir` (core initDir), or why it cannot: it is not a directory. */
const inspectDir = async (dir: string): Promise<InitDir | string> => {
  const s = await stat(dir).catch((e: unknown) => {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  });
  if (s === null) return initDir(null);
  if (!s.isDirectory()) return `${dir} exists and is not a directory`;
  const entries = await readdir(dir, { withFileTypes: true });
  return initDir(entries.map((e) => ({ name: e.name, isDirectory: e.isDirectory() })));
};

/** Writes a file unless it is there. @returns whether it was written */
const writeNew = (path: string, text: string): Promise<boolean> =>
  writeFile(path, text, { flag: 'wx' }).then(
    () => true,
    (e: unknown) => {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw e;
    },
  );

/** The address asked for until it is one. */
const askAddress = async ({ ask, err }: Pick<InitCommand, 'ask' | 'err'>): Promise<string> => {
  err(ADDRESS_HINT);
  for (let tries = 0; tries < 3; tries += 1) {
    const n = normaliseAddress(await ask("The Homey's address (http://<IP address>[:port]): "));
    if (n.ok) {
      for (const w of n.value.warnings) err(`warning: ${w}`);
      return n.value.address;
    }
    err(n.error);
  }
  throw new Error('no usable address after three tries');
};

/**
 * The address: --address as given (normalised); HOMEY_ADDRESS the same without a terminal, and on
 * one only if the answer to "use it?" is yes; else asked for.
 */
const theAddress = async (opts: InitCommand): Promise<string> => {
  const { address: given, addressFromEnv, interactive, ask, err } = opts;
  if (given === undefined) {
    if (!interactive) throw new Error('no address (--address)');
    return askAddress(opts);
  }
  const n = normaliseAddress(given);
  const source = addressFromEnv ? 'HOMEY_ADDRESS' : '--address';
  if (!interactive || !addressFromEnv) {
    if (!n.ok) throw new Error(`the address (${source}): ${n.error}`);
    for (const w of n.value.warnings) err(`warning: ${w}`);
    return n.value.address;
  }
  if (!n.ok) {
    err(`HOMEY_ADDRESS is set in this shell, but it is not an address: ${n.error}`);
    return askAddress(opts);
  }
  if (!yes(await ask(addressFromEnvQuestion(n.value.address)), true)) return askAddress(opts);
  for (const w of n.value.warnings) err(`warning: ${w}`);
  return n.value.address;
};

/**
 * The key, steps 2 and 3: HOMEY_TOKEN without a terminal, and on one only if the answer to "use
 * it?" is yes; else the short instructions and the hidden prompt.
 * @returns the key ('' when none was given) and whether it came from HOMEY_TOKEN
 */
const theKey = async ({
  token,
  interactive,
  ask,
  askHidden,
  out,
}: InitCommand): Promise<{ readonly token: string; readonly fromEnv: boolean }> => {
  if (token) {
    out(step(2, 'an API key'));
    if (!interactive || yes(await ask(TOKEN_FROM_ENV_QUESTION), true)) {
      out(step(3, 'using the key in HOMEY_TOKEN (not shown)'));
      return { token, fromEnv: true };
    }
    out('');
  }
  out(step(2, 'create an API key'));
  for (const line of firstKeyInstructions()) out(line);
  out('');
  const typed = await askHidden(KEY_PROMPT)
    .then((t) => t.trim())
    .catch(() => '');
  return { token: typed, fromEnv: false };
};

const yes = (answer: string, byDefault: boolean): boolean => {
  const a = answer.trim().toLowerCase();
  return a === '' ? byDefault : a === 'y' || a === 'yes';
};

/** @returns 0 a repository whose plan says "No changes", 1 anything else */
export const runInit = async (opts: InitCommand): Promise<number> => {
  const { dir, interactive, out, err } = opts;
  const fail = (why: string): number => {
    err(`homeyform init: ${why}`);
    return EXIT.error;
  };
  // Everything that can be refused without a question is refused before the first one.
  try {
    const found = await inspectDir(dir);
    if (typeof found === 'string') return fail(found);
    if (found.kind === 'refuse') return fail(refusedDir(dir, found.unexpected));
    if (found.kind === 'continue') {
      // A homey.yml that does not parse would stop the export: say so before the questions.
      if (found.homeyYml) await readConfig(dir);
      out(`continuing in ${dir}${found.homeyYml ? ' (homey.yml kept)' : ''}`);
      out('');
    }
  } catch (e) {
    return fail(message(e));
  }
  if (!interactive && (opts.address === undefined || !opts.token))
    return fail(
      'no terminal to ask on: give the address with --address (or HOMEY_ADDRESS) and the key in HOMEY_TOKEN',
    );

  out(step(1, "the Homey's address"));
  const address = await theAddress(opts).catch((e: unknown) => {
    err(`homeyform init: ${message(e)}`);
    return null;
  });
  if (address === null) return EXIT.error;
  out(`  ${address}`);
  out('');

  const { token, fromEnv } = await theKey(opts);
  if (!token) return fail('no API key: nothing written');
  // The key is in no file, no argument and no output: everything printed passes through redact.
  const redact = redactor([token]);
  const say: Print = (l) => out(redact(l));
  const warn: Print = (l) => err(redact(l));

  try {
    const reader = opts.makeReader(address, token);
    say('');
    say(step(4, 'check, export, plan'));
    say(`Checking ${address} ...`);
    const report = await checkHomey({
      reader,
      address,
      keyFromEnv: fromEnv ? 'init' : undefined,
      out: say,
    });
    if (!report.ready)
      return fail(
        'the check above says export would not work: nothing written. Fix the address or the key and run init again.',
      );

    await mkdir(dir, { recursive: true });
    say('');
    for (const [name, text] of [
      ['homey.yml', HOMEY_YML],
      ['.gitignore', GITIGNORE],
    ] as const)
      say((await writeNew(join(dir, name), text)) ? `wrote   ${name}` : `kept    ${name}`);
    // A kept .gitignore must still ignore .env before git add --all can run: the one exception
    // to "never change a file that is there", like the AI guide's pointer.
    const addition = gitignoreAddition(await readFile(join(dir, '.gitignore'), 'utf8'));
    if (addition !== null) {
      await appendFile(join(dir, '.gitignore'), addition);
      say('added .env to .gitignore');
    }
    const assistant = await theAssistant(opts);
    for (const line of await writeAiGuide(dir, assistant, opts.aiGuide)) say(line);
    if (assistant !== 'none') {
      say('');
      for (const line of aiKeyAdvice()) say(line);
    }

    say('\nExporting ...');
    if (!(await exportOrAsk(opts, reader, say, warn))) return EXIT.error;

    await commitFirst(opts, say, warn);

    // A key without HomeyScript's scope exports fine, but plan cannot resolve a Flow that runs a
    // script: say that, rather than call it a failed round trip.
    if (report.scriptsRefused && (await repoUsesScripts(dir)))
      return fail(
        `the export is written, but Flows here run HomeyScript scripts (@script(…)) and the key cannot read scripts, so plan cannot compare them. Give the key the Apps scope (${HOMEYSCRIPT_SCOPE}), then run homeyform export and homeyform plan in ${dir}.`,
      );

    say('\nPlanning (it must say "No changes") ...');
    const planned = await runPlan({ dir, reader, out: say, err: warn, redact });
    if (planned !== EXIT.ok)
      return fail(
        'plan does not say "No changes" right after the export: the files do not round-trip for this Homey. Please open an issue (see the README, "Contributing") and do not apply.',
      );
    say('');
    for (const line of scopeInstructions()) say(line);
    say('');
    for (const line of nextSteps({ dir, address })) say(line);
    return EXIT.ok;
  } catch (e) {
    return fail(redact(message(e)));
  }
};

/**
 * The first export. When it refuses literal secrets and a homey.yml rule can fix every one, a
 * terminal is asked whether to add the rules (shown, never a value) and export again, once.
 * @returns whether the export is written
 */
const exportOrAsk = async (
  opts: InitCommand,
  reader: ReadClient,
  say: Print,
  warn: Print,
): Promise<boolean> => {
  const { dir } = opts;
  const refused: { findings?: readonly SecretFinding[] } = {};
  const first = await runExport({
    outDir: dir,
    reader,
    out: say,
    err: warn,
    onLiteralSecrets: (f) => {
      refused.findings = f;
    },
  });
  if (first === EXIT.ok) return true;
  if (refused.findings === undefined) return false;
  const stop = (why?: string): false => {
    warn('');
    if (why !== undefined) warn(why);
    warn(resumeHint(dir));
    return false;
  };
  if (!opts.interactive)
    return stop('Add the rules above to homey.yml (or fix the values in the Homey app).');
  const ymlPath = join(dir, 'homey.yml');
  const text = await readFile(ymlPath, 'utf8');
  const { secrets } = await readConfig(dir);
  const { rules, unfixable } = rulesToAdd(
    refused.findings,
    secrets.map((r) => r.name),
  );
  if (unfixable.length > 0 || rules.length === 0)
    return stop(
      `${unfixable.length} of them cannot be fixed by a rule init can write: fix them as said above.`,
    );
  const edited = appendSecretRules(text, rules);
  if (!edited.ok) return stop(`${edited.error}.`);
  warn('');
  warn(
    'These rules hide the values: export writes `!secret NAME`, and apply reads NAME from the environment.',
  );
  for (const line of secretRulesText(rules).trimEnd().split('\n')) warn(`  ${line}`);
  if (!yes(await opts.ask(SECRETS_QUESTION), true))
    return stop('Add the rules to homey.yml yourself, or fix the values in the Homey app.');
  await writeFile(ymlPath, edited.value);
  say(`added ${rules.length} secret rule(s) to homey.yml`);
  say('\nExporting again ...');
  if ((await runExport({ outDir: dir, reader, out: say, err: warn })) === EXIT.ok) return true;
  return stop('The export still refuses: change homey.yml as the message says.');
};

/** git init and a first commit, when wanted and git is there. Never sets an identity. */
const commitFirst = async (opts: InitCommand, say: Print, warn: Print): Promise<void> => {
  const { runGit, dir } = opts;
  if (runGit === null) {
    if (opts.git) warn('warning: git is not on PATH: no repository initialised');
    return;
  }
  const want =
    opts.git === true ||
    (opts.interactive &&
      yes(await opts.ask('\nInitialise a git repository and commit the export? [Y/n] '), true));
  if (!want) return;
  for (const args of [
    ['init', '--quiet'],
    ['add', '--all'],
  ]) {
    const r = await runGit(args, dir);
    if (!r.ok) {
      warn(`warning: git ${args.join(' ')} failed: ${r.output.trim()}`);
      return;
    }
  }
  const c = await runGit(['commit', '--quiet', '-m', 'First export (homeyform init)'], dir);
  if (!c.ok) {
    warn(`warning: git commit failed: ${c.output.trim()}`);
    warn(
      'The files are staged; commit them yourself (git config user.name / user.email first, if git asks).',
    );
    return;
  }
  say('git: initialised, and the export committed');
};
