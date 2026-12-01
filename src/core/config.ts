// homey.yml: the optional settings of a repository. Every key is optional; a repository without
// the file gets the defaults.
//
//   secrets:                 # values written as `!secret NAME` (README, "Secrets")
//     - name: HUB_BASIC
//       pattern: 'Authorization:'
//   standardFlowFolder: Voice            # standard Flows outside this folder are warned about
//   scriptsDir: homeyscripts             # HomeyScript's files (default: scripts)
import { isRecord, type Value } from './json.js';
import { andThen, err, ok, type Result } from './result.js';
import { compileSecretRules, type SecretRule } from './secret-rules.js';

export interface Config {
  readonly secrets: readonly SecretRule[];
  /**
   * The flow folder (and its subfolders) standard Flows belong in; export and plan warn about a
   * standard Flow outside it. Unset: no warning.
   */
  readonly standardFlowFolder?: string | undefined;
  /**
   * The directory, relative to the repository's root, that holds HomeyScript's scripts as
   * `<name>.js`. Default `scripts`; a repository whose `scripts/` holds its own shell scripts
   * names another.
   */
  readonly scriptsDir: string;
}

export const DEFAULT_SCRIPTS_DIR = 'scripts';

export const defaultConfig: Config = { secrets: [], scriptsDir: DEFAULT_SCRIPTS_DIR };

/**
 * `secretsFile` was a setting once: apply decrypted that SOPS file itself. `!secret NAME` is now the
 * environment variable NAME, so a homey.yml that still names a file is an error rather than a
 * setting silently ignored (apply would then miss every value it used to find there).
 */
const SECRETS_FILE_GONE =
  "homey.yml: secretsFile is no longer a setting: `!secret NAME` is read from the environment variable NAME. Remove secretsFile and run apply with the values in its environment, e.g. sops exec-env secrets/homey.sops.env 'homeyform apply' (see homeyform's README, \"Secrets\")";

const optionalString = (v: Value | undefined, key: string): Result<string | undefined> =>
  v === undefined || v === null
    ? ok(undefined)
    : typeof v === 'string' && v !== ''
      ? ok(v)
      : err(`homey.yml: ${key} must be a non-empty string`);

/**
 * scriptsDir: a relative directory inside the repository (a trailing "/" is dropped), never the
 * root, never above it, never flows/ or inside it (export owns the Flow files there).
 */
const scriptsDirOf = (v: Value | undefined): Result<string> =>
  andThen(optionalString(v, 'scriptsDir'), (dir) => {
    if (dir === undefined) return ok(DEFAULT_SCRIPTS_DIR);
    const d = dir.replace(/\/+$/, '');
    const segments = d.split('/');
    if (
      d === '' ||
      d.startsWith('/') ||
      d.includes('\\') ||
      segments.some((s) => s === '' || s === '.' || s === '..') ||
      segments[0] === 'flows'
    ) {
      return err(
        `homey.yml: scriptsDir ${JSON.stringify(dir)} must be a relative directory inside the repository, not flows/ or under it`,
      );
    }
    return ok(d);
  });

export const parseConfig = (value: Value | null): Result<Config> => {
  if (value === null) return ok(defaultConfig);
  if (!isRecord(value)) return err('homey.yml: not a mapping');
  if ('secretsFile' in value) return err(SECRETS_FILE_GONE);
  return andThen(compileSecretRules(value.secrets ?? []), (secrets) =>
    andThen(optionalString(value.standardFlowFolder, 'standardFlowFolder'), (standardFlowFolder) =>
      andThen(scriptsDirOf(value.scriptsDir), (scriptsDir) =>
        ok({ secrets, standardFlowFolder, scriptsDir }),
      ),
    ),
  );
};

/** Is a standard Flow in `folder` where homey.yml wants standard Flows (always, when unset)? */
export const inStandardFlowFolder = (folder: string, config: Config): boolean => {
  const want = config.standardFlowFolder;
  return want === undefined || folder === want || folder.startsWith(`${want}/`);
};
