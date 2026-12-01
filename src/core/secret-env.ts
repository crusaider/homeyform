// `!secret NAME` at apply time: the value of the environment variable NAME. homeyform does not know
// where the values come from -- `sops exec-env <file> 'homeyform apply'`, `op run -- homeyform
// apply`, a CI secret or a shell export all put them in the environment. export and plan never need
// a value (plan resolves references with a placeholder).
import { isRecord, type Value } from './json.js';
import type { Repo } from './repo.js';
import { err, ok, type Result } from './result.js';
import { isSecretRef } from './secret.js';

/** homeyform's own variables (HOMEY_ADDRESS, HOMEY_TOKEN): never a `!secret` value. */
export const RESERVED_PREFIX = 'HOMEY_';

/** Every `!secret` name in a value, in order of appearance. */
export const secretNamesIn = (v: Value | undefined): readonly string[] => {
  if (isSecretRef(v)) return [v.name];
  if (Array.isArray(v)) return (v as readonly Value[]).flatMap(secretNamesIn);
  if (isRecord(v)) return Object.values(v).flatMap(secretNamesIn);
  return [];
};

/** Every `!secret` name the repository's files use (variables and Flows), sorted. */
export const repoSecretNames = (repo: Repo): readonly string[] =>
  [
    ...new Set([
      ...secretNamesIn(repo.variables ?? undefined),
      ...(repo.flows ?? []).flatMap((f) => secretNamesIn(f.file)),
    ]),
  ].toSorted();

const list = (names: readonly string[]): string => names.join(', ');

/**
 * The values of the given `!secret` names from `lookup` (the environment), or one error naming
 * every name that is reserved, not set, or set to the empty string. An empty value is refused: a
 * variable exported without a value (a failed `$(…)`, an empty line of a dotenv file) would
 * otherwise write an empty credential to the Homey.
 */
export const resolveSecrets = (
  names: readonly string[],
  lookup: (name: string) => string | undefined,
): Result<Readonly<Record<string, string>>> => {
  const reserved = names.filter((n) => n.startsWith(RESERVED_PREFIX));
  if (reserved.length) {
    return err(
      `!secret ${list(reserved)}: ${RESERVED_PREFIX}* variables are homeyform's own (the Homey's address and key), never a !secret value -- rename the secret`,
    );
  }
  const missing = names.filter((n) => !lookup(n));
  if (missing.length) {
    return err(
      `!secret ${list(missing)}: not set in the environment, or empty -- apply reads \`!secret NAME\` from the environment variable NAME (homeyform's README, "Secrets")`,
    );
  }
  return ok(Object.fromEntries(names.map((n) => [n, lookup(n) ?? ''])));
};
