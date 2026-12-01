// The data the core works on: what the Homey's Web API returns and what the YAML files hold,
// both plain JSON-like values (plus `!secret` references in files). Small helpers that every
// module uses.
import { isSecretRef, type SecretRef } from './secret.js';

export type Scalar = string | number | boolean | null;
export type Value = Scalar | SecretRef | readonly Value[] | Obj;
export interface Obj {
  readonly [key: string]: Value | undefined;
}

/** A mapping (not an array, not null, not a `!secret`). */
export const isRecord = (v: unknown): v is Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && !isSecretRef(v);

export const isEmptyObject = (v: unknown): boolean => isRecord(v) && Object.keys(v).length === 0;

/** The Homey returns its lists as objects keyed by id, sometimes as arrays: either as an array. */
export const values = <T>(
  x: readonly T[] | Readonly<Record<string, T>> | null | undefined,
): readonly T[] => (x == null ? [] : Array.isArray(x) ? (x as readonly T[]) : Object.values(x));

/** Code-unit order: deterministic and locale-free ("Zebra" < "Äpple", "Stand" < "Stöd"). */
export const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const entries = (o: Obj): readonly (readonly [string, Value])[] =>
  Object.entries(o).flatMap(([k, v]) => (v === undefined ? [] : [[k, v] as const]));

/** The defined entries of a mapping. */
export const definedEntries = entries;

/** Keys in `order` first, in that order; any other key after them, sorted. */
export const ordered = (obj: Obj, order: readonly string[]): Obj =>
  Object.fromEntries([
    ...order.flatMap((k) => (obj[k] !== undefined ? [[k, obj[k]] as const] : [])),
    ...entries(obj)
      .filter(([k]) => !order.includes(k))
      .toSorted(([a], [b]) => byString(a, b)),
  ]);

/** Plain-data mappings sorted by key, all the way down (args and other app-defined content). */
export const sortDeep = (v: Value): Value => {
  if (Array.isArray(v)) return (v as readonly Value[]).map(sortDeep);
  if (isRecord(v)) {
    return Object.fromEntries(
      entries(v)
        .toSorted(([a], [b]) => byString(a, b))
        .map(([k, x]) => [k, sortDeep(x)]),
    );
  }
  return v;
};

/** A copy of `obj` without the given keys. */
export const omit = (obj: Obj, keys: readonly string[]): Obj =>
  Object.fromEntries(entries(obj).filter(([k]) => !keys.includes(k)));

/**
 * A value as text, the way String() makes it: the Homey's data (and a hand-edited file) is not
 * always of the type it should be, and a message or an id built from it must not fail.
 */
export const str = (v: unknown): string => String(v);

export const asString = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
