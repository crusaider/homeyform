// Logic variables: raw <-> variables.yml (name, type, initial).
import { byString, isRecord, values, type Obj, type Value } from './json.js';
import type { ListOf, RawVariable } from './raw.js';
import { err, map, ok, traverse, type Result } from './result.js';
import { isSecretRef } from './secret.js';
import { joinHits, secretFor, withHits, type SecretRule, type WithHits } from './secret-rules.js';
import type { SecretLookup } from './tokens.js';

export interface ExportVariablesOptions {
  readonly rules?: readonly SecretRule[];
  /** The current variables.yml. */
  readonly previous?: Value | undefined;
  /** --values: write the Homey's current values instead of keeping `initial`. */
  readonly refreshValues?: boolean | undefined;
}

/**
 * variables.yml: name, type, initial. A value is runtime state: a variable already in `previous`
 * keeps its `initial` unless `refreshValues` (--values).
 */
export const exportVariables = (
  rawVariables: ListOf<RawVariable>,
  opts: ExportVariablesOptions = {},
): Result<WithHits<readonly Obj[]>> => {
  const rules = opts.rules ?? [];
  const previous = Array.isArray(opts.previous) ? (opts.previous as readonly Value[]) : [];
  const prev = new Map(previous.filter(isRecord).map((v) => [v.name, v] as const));
  const list = values(rawVariables).toSorted((a, b) => byString(a.name, b.name));
  const twin = list.find((v, i) => list.findIndex((x) => x.name === v.name) !== i);
  if (twin) return err(`variable ${JSON.stringify(twin.name)}: two variables share the name`);
  return ok(
    joinHits(
      list.map((v) => {
        const p = prev.get(v.name);
        const keep = !opts.refreshValues && p !== undefined && 'initial' in p && p.type === v.type;
        const initial: Value | undefined = keep ? p.initial : v.value;
        const shown =
          keep && isSecretRef(initial)
            ? withHits<Value | undefined>(initial)
            : secretFor(initial, rules, v.name);
        return withHits<Obj>({ name: v.name, type: v.type, initial: shown.value }, shown.hits);
      }),
    ),
  );
};

/** The inverse: what apply would create, `!secret` revealed. */
export const importVariables = (
  list: Value,
  opts: { readonly secrets?: SecretLookup | undefined } = {},
): Result<readonly Obj[]> =>
  traverse(Array.isArray(list) ? (list as readonly Obj[]) : [], (v) => {
    const initial = v.initial;
    if (!isSecretRef(initial)) return ok({ name: v.name, type: v.type, value: initial });
    const value = opts.secrets?.(initial.name);
    return value === undefined
      ? err(`!secret ${initial.name}: no value given`)
      : map(ok(value), (x) => ({ name: v.name, type: v.type, value: x }));
  });
