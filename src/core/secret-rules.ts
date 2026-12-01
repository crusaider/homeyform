// Secret rules (homey.yml `secrets:`): { name, pattern?, variable? }. A string value matching a
// rule is written as `!secret NAME`. Every replacement is reported as a hit (NAME, value), so the
// caller can check that one name never stands for two different values, and can refuse an export
// that still holds such a value in clear somewhere else.
import { isRecord, type Value } from './json.js';
import { andThen, err, ok, traverse, type Result } from './result.js';
import { secretRef, type SecretRef } from './secret.js';

export interface SecretRule {
  readonly name: string;
  readonly variable?: string | undefined;
  readonly pattern?: RegExp | undefined;
}

/** A value a rule replaced: the rule's name and the literal value. */
export type Hit = readonly [name: string, value: string];

/** A value with the secret hits its making produced. */
export interface WithHits<T> {
  readonly value: T;
  readonly hits: readonly Hit[];
}

export const withHits = <T>(value: T, hits: readonly Hit[] = []): WithHits<T> => ({ value, hits });

/** Several WithHits as one: their values in order, all their hits. */
export const joinHits = <T>(items: readonly WithHits<T>[]): WithHits<readonly T[]> => ({
  value: items.map((i) => i.value),
  hits: items.flatMap((i) => i.hits),
});

const compilePattern = (name: string, source: string): Result<RegExp> => {
  try {
    return ok(new RegExp(source));
  } catch (e) {
    return err(`homey.yml secrets: rule ${name}: ${(e as Error).message}`);
  }
};

export const compileSecretRules = (rules: unknown): Result<readonly SecretRule[]> =>
  traverse(Array.isArray(rules) ? (rules as unknown[]) : [], (r) => {
    if (!isRecord(r) || typeof r.name !== 'string') {
      return err('homey.yml secrets: every rule needs a name');
    }
    const name = r.name;
    const variable = typeof r.variable === 'string' ? r.variable : undefined;
    return andThen(secretRef(name), () =>
      typeof r.pattern === 'string' && r.pattern
        ? andThen(compilePattern(name, r.pattern), (pattern) => ok({ name, variable, pattern }))
        : ok({ name, variable }),
    );
  });

/** `value` as the file writes it: `!secret NAME` when a rule matches, else as it is. */
export const secretFor = <V extends Value | undefined>(
  value: V,
  rules: readonly SecretRule[],
  variableName?: string,
): WithHits<V | SecretRef> => {
  if (typeof value !== 'string') return withHits<V | SecretRef>(value);
  const rule = rules.find(
    (r) => (variableName != null && r.variable === variableName) || r.pattern?.test(value),
  );
  if (!rule) return withHits<V | SecretRef>(value);
  const ref = secretRef(rule.name);
  // compileSecretRules has checked the name, so this is always a SecretRef.
  return ref.ok
    ? withHits<V | SecretRef>(ref.value, [[rule.name, value]])
    : withHits<V | SecretRef>(value);
};

/** NAME -> value of the hits, or an error when one name stood for two different values. */
export const checkHits = (hits: readonly Hit[]): Result<ReadonlyMap<string, string>> =>
  hits.reduce<Result<ReadonlyMap<string, string>>>(
    (acc, [name, value]) =>
      andThen(acc, (seen) => {
        const prev = seen.get(name);
        if (prev !== undefined && prev !== value) {
          return err(`!secret ${name}: matches two different values; give each its own rule`);
        }
        return ok(new Map(seen).set(name, value));
      }),
    ok(new Map()),
  );
