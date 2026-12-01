// Comparing values and showing differences, in the files' terms (`!secret NAME`, never a value).
import { isRecord, type Obj, type Value, str } from '../json.js';
import { isSecretRef } from '../secret.js';
import { dump } from '../yaml.js';

/** Canonical text of a value: keys sorted, `!secret NAME` by name. */
export const canon = (v: unknown): string => {
  const walk = (x: unknown): unknown => {
    if (isSecretRef(x)) return { '!secret': x.name };
    if (Array.isArray(x)) return x.map(walk);
    if (isRecord(x)) {
      return Object.fromEntries(
        Object.keys(x)
          .toSorted()
          .map((k) => [k, walk(x[k])]),
      );
    }
    return x;
  };
  return JSON.stringify(walk(v)) ?? 'undefined';
};

export const same = (a: unknown, b: unknown): boolean => canon(a) === canon(b);

/** One value on one line, as the files write it (`!secret NAME`, never a value behind it). */
export const show = (v: unknown): string => {
  if (v === undefined) return '(none)';
  if (isSecretRef(v)) return `!secret ${v.name}`;
  return JSON.stringify(v, (_k, x: unknown) => (isSecretRef(x) ? `!secret ${x.name}` : x));
};

export const yamlLines = (v: unknown): readonly string[] => dump(v).trimEnd().split('\n');

export const indent = (lines: readonly string[]): readonly string[] => lines.map((l) => `    ${l}`);

/** A line diff (longest common subsequence): '  ' kept, '- ' removed, '+ ' added. */
export const lineDiff = (a: readonly string[], b: readonly string[]): readonly string[] => {
  const n = a.length;
  const m = b.length;
  // L[i][j]: the length of the longest common subsequence of a[i..] and b[j..], built from the
  // last row up.
  const rows = Array.from({ length: n }, (_, k) => n - 1 - k).reduce<
    readonly (readonly number[])[]
  >(
    (below, i) => {
      const next = below[0] ?? [];
      const row = Array.from({ length: m + 1 }, () => 0);
      for (const j of Array.from({ length: m }, (_, k) => m - 1 - k)) {
        row[j] = a[i] === b[j] ? (next[j + 1] ?? 0) + 1 : Math.max(next[j] ?? 0, row[j + 1] ?? 0);
      }
      return [row, ...below];
    },
    [Array.from({ length: m + 1 }, () => 0)],
  );
  const L = (i: number, j: number): number => rows[i]?.[j] ?? 0;
  // The walk through the table, with a cursor local to this call.
  const out: string[] = [];
  const at = { i: 0, j: 0 };
  while (at.i < n || at.j < m) {
    const { i, j } = at;
    if (i < n && j < m && a[i] === b[j]) {
      out.push(`  ${a[i] ?? ''}`);
      at.i++;
      at.j++;
    } else if (i < n && (j === m || L(i + 1, j) >= L(i, j + 1))) {
      out.push(`- ${a[i] ?? ''}`);
      at.i++;
    } else {
      out.push(`+ ${b[j] ?? ''}`);
      at.j++;
    }
  }
  return out;
};

export const withoutXY = (card: Value | undefined): Obj => {
  const { x: _x, y: _y, ...rest } = isRecord(card) ? card : {};
  return rest;
};

/** A card as one line of a plan: key, type, card id, and the device or zone it belongs to. */
export const cardLabel = (key: string, c: Obj): string => {
  const what = [c.type, c.card].filter(Boolean).map(String).join(' ');
  const device = isRecord(c.device) ? c.device : undefined;
  const dev = device
    ? ` (${str(device.zone)} / ${str(device.name)})`
    : c.zone
      ? ` (${str(c.zone)})`
      : '';
  return `${key ? `${key} ` : ''}${what}${dev}`;
};
