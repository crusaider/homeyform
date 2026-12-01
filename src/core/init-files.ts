// The files `homeyform init` writes besides the export, and what it prints at the end. Text only;
// the shell writes it.
import { AI_CHOICES, aiTarget } from './ai-guide.js';
import { scopeInstructions } from './scopes.js';

/**
 * homey.yml: every key commented out, so it parses as the defaults (an all-comment YAML document
 * is null). The keys are config.ts's; the examples use invented names.
 */
export const HOMEY_YML = `# homeyform's settings for this repository. Every key is optional; see homeyform's README,
# "homey.yml". Uncomment what you need.

# Values that must never be written to a file. export writes a match as \`!secret NAME\`, and
# apply reads its value from the environment variable NAME (see the README, "Secrets").
# secrets:
#   - name: HUB_BASIC
#     pattern: 'Authorization:'   # a JavaScript regular expression, tested against every string value
#   - name: HUB_TOKEN
#     variable: hubToken          # or: this Logic variable's value, whatever it is

# Warn about standard Flows outside this flow folder (unset: no warning).
# standardFlowFolder: Voice

# Where HomeyScript's scripts are kept, relative to this directory (default: scripts).
# scriptsDir: scripts
`;

/** .gitignore: a local .env (never committed) and an npm install of homeyform. */
export const GITIGNORE = `# Never commit the Homey's API key or a secret value: keep them in the environment.
.env
node_modules/
`;

/** An entry of the directory init is given. */
export interface DirEntry {
  readonly name: string;
  readonly isDirectory: boolean;
}

export type InitDir =
  | { readonly kind: 'new' }
  /** Only what an earlier init wrote (or .env/.git): go on, keeping every file that is there. */
  | { readonly kind: 'continue'; readonly homeyYml: boolean }
  | { readonly kind: 'refuse'; readonly unexpected: readonly string[] };

/**
 * The files a run of init writes before the export (an export that refused writes nothing), by
 * their top-level name: homey.yml, .gitignore, and where each assistant's guide goes.
 */
const INIT_FILES: ReadonlySet<string> = new Set([
  'homey.yml',
  '.gitignore',
  'AI_GUIDE.md',
  ...AI_CHOICES.flatMap((c) => {
    const t = aiTarget(c);
    return t === null || t.includes('/') ? [] : [t];
  }),
]);
const INIT_DIRS: ReadonlySet<string> = new Set(
  AI_CHOICES.flatMap((c) => {
    const t = aiTarget(c);
    return t?.includes('/') ? [t.slice(0, t.indexOf('/'))] : [];
  }),
);

/** Allowed besides: a local .env (gitignored), a .git (a fresh clone), Finder's .DS_Store. */
const allowed = ({ name, isDirectory }: DirEntry): boolean =>
  name === '.git' ||
  (isDirectory
    ? INIT_DIRS.has(name)
    : INIT_FILES.has(name) || name === '.env' || name === '.DS_Store');

/**
 * May init use this directory? A new or empty one; or one holding nothing but what an earlier,
 * unfinished init wrote (and .env, .git): init then continues, never overwriting a file -- so a
 * secrets rule added to homey.yml survives. Anything else (an export's files included: export
 * into an existing repository is `homeyform export`'s job) is refused, naming what is there.
 * @param entries the directory's entries; null when it does not exist
 */
export const initDir = (entries: readonly DirEntry[] | null): InitDir => {
  if (entries === null || entries.length === 0) return { kind: 'new' };
  const unexpected = entries.filter((e) => !allowed(e)).map((e) => e.name);
  if (unexpected.length) return { kind: 'refuse', unexpected: unexpected.toSorted() };
  return {
    kind: 'continue',
    homeyYml: entries.some((e) => e.name === 'homey.yml' && !e.isDirectory),
  };
};

/** Why init refuses a directory, naming (some of) what should not be there. */
export const refusedDir = (dir: string, unexpected: readonly string[]): string => {
  const shown = unexpected.slice(0, 5).join(', ');
  const more = unexpected.length > 5 ? `, and ${unexpected.length - 5} more` : '';
  return `${dir} is not empty (${shown}${more}): init continues only in a directory that holds nothing but the files it writes, .env and .git. To export into an existing repository, run homeyform export there.`;
};

/** init's steps, numbered as it prints them. */
export const INIT_STEPS = 4;

export const step = (n: number, title: string): string => `Step ${n} of ${INIT_STEPS}: ${title}`;

/** The question for an address found in HOMEY_ADDRESS: it is shown, it is not a secret. */
export const addressFromEnvQuestion = (address: string): string =>
  `HOMEY_ADDRESS is set in this shell (${address}). Use it? [Y/n] `;

/** The question for a key found in HOMEY_TOKEN: never the key, nor any part of it. */
export const TOKEN_FROM_ENV_QUESTION = 'HOMEY_TOKEN is set in this shell. Use it? [Y/n] ';

/** The prompt for the key: says plainly to paste it, and that nothing will show. */
export const KEY_PROMPT = step(
  3,
  'paste the key here (it is not shown as you type), then press Enter: ',
);

/**
 * What to append to a .gitignore init kept (a continued directory, or the user's own) so that a
 * local .env is never committed: init's `git add --all` must not stage the key. Null when it is
 * ignored already. Only `.env` itself is looked for, as a line of its own.
 */
export const gitignoreAddition = (text: string): string | null =>
  text.split(/\r?\n/).some((l) => ['.env', '/.env'].includes(l.trim()))
    ? null
    : `${text === '' || text.endsWith('\n') ? '' : '\n'}# Added by homeyform init: never commit the Homey's API key.\n.env\n`;

/** A path as a POSIX shell word: as it is when it is safe, else in single quotes. */
export const shellWord = (s: string): string =>
  /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;

/** The question when the first export refused literal secrets and rules can fix them all. */
export const SECRETS_QUESTION = 'Add these rules to homey.yml? [Y/n] ';

/** After a refused export: init can be run again in the same directory, and continues. */
export const resumeHint = (dir: string): string =>
  `Then run homeyform init ${shellWord(dir)} again: it continues in that directory (homey.yml kept).`;

/** What to do after init, and how to give later runs the key without storing it here. */
export const nextSteps = ({
  dir,
  address,
}: {
  readonly dir: string;
  readonly address: string;
}): readonly string[] => [
  'Next steps:',
  `  cd ${shellWord(dir)}`,
  '  For later runs, homeyform reads the address and the key from the environment; init never',
  '  writes the key. Either, in this shell (paste the key, then Enter; it is not shown, and not',
  '  in the shell history):',
  `    read -rs HOMEY_TOKEN && export HOMEY_TOKEN HOMEY_ADDRESS=${shellWord(address)}`,
  '  or in a file .env here (.gitignore keeps it out of git) with these two lines:',
  `    export HOMEY_ADDRESS=${shellWord(address)}`,
  '    export HOMEY_TOKEN=<the key>',
  '  then chmod 600 .env, and load it before a run with: . ./.env',
  '  (each line needs export; a file without it loads with: set -a; . ./.env; set +a).',
  '  The key is then in clear on disk: whoever can read the file can use it.',
  '  Or let a password manager put it there for one command, e.g.',
  '    op run --env-file=homey.env -- homeyform plan    # homey.env holds only a reference',
  '  homeyform export    after a change in the Homey app; git diff shows what changed',
  '  homeyform plan      after editing a file: what apply would write',
  '  homeyform apply     needs a key with the full scopes listed above; read the README,',
  '                      "A safe first run", and make a backup of the Homey first',
  '  homeyform check     when something stops working: the address and the key, per kind',
];

/** `homeyform init --help`: what init does, its options, and the full scope table. */
export const initHelp = (): readonly string[] => [
  'usage: homeyform init [dir] [--address URL] [--ai claude|cursor|agents|none] [--git] [--help]',
  '',
  'A new repository for a Homey, in steps: the address, an API key (made in the Homey web app,',
  'pasted here without echo; never a flag, never written to a file), then check, homey.yml and',
  '.gitignore, the first export, a git commit if wanted, and plan, which must say "No changes".',
  'A directory that holds only files init writes (and .env, .git) is continued, not refused.',
  '',
  '  --address URL   the address (else HOMEY_ADDRESS, or asked)',
  '  --ai NAME       write the AI guide where that assistant reads it (else asked)',
  '  --git           git init and commit without asking',
  'On a terminal, init asks before it uses HOMEY_ADDRESS or HOMEY_TOKEN from the shell; without',
  'one it needs both (the address may be --address).',
  '',
  ...scopeInstructions(),
];
