// What a Flow still uses, so --prune never deletes it: a Logic variable, an alarm, a virtual
// device or group, a HomeyScript script. Two sources:
//
// - the Flow files, by name (`@var(…)`, `[[var:…]]`, `{ variable: … }`, `@alarm(…)`, a
//   `device: { zone, name }` mapping, `[[device:…|…|…]]`, `@script(…)`), all of them, selected or
//   not;
// - the Homey's Flows this plan does not write from a file (no file, a file outside the paths, a
//   Flow plan leaves alone because it cannot read it, or one to be deleted), by id: every string
//   in them, and every uuid inside a string. Such a Flow keeps running as it is on the Homey.
import { isRecord, type Value } from '../json.js';
import type { RawFlow } from '../raw.js';
import type { FlowFile } from '../repo.js';
import { UUID } from '../tokens.js';
import type { Change } from './types.js';

/** Kinds a Flow can use that --prune could delete. */
type UsedKind = 'variable' | 'alarm' | 'device' | 'script';

/** A device (or group) as a Flow file names it. */
export const deviceKey = (zone: string, name: string): string => `${zone}\u0000${name}`;

/** Every string in a value, with the key it stands under. */
const strings = (v: Value | undefined, key = ''): readonly (readonly [string, string])[] => {
  if (typeof v === 'string') return [[key, v]];
  if (Array.isArray(v)) return (v as readonly Value[]).flatMap((x) => strings(x, key));
  return isRecord(v) ? Object.entries(v).flatMap(([k, x]) => strings(x, k)) : [];
};

/** Every mapping in a value, with the key it stands under. */
const mappings = (v: Value | undefined, key = ''): readonly (readonly [string, Value])[] => {
  if (Array.isArray(v)) return (v as readonly Value[]).flatMap((x) => mappings(x, key));
  if (!isRecord(v)) return [];
  return [[key, v], ...Object.entries(v).flatMap(([k, x]) => mappings(x, k))];
};

const all = (s: string, re: RegExp): readonly RegExpExecArray[] => [...s.matchAll(re)];

/** What one Flow file names, per kind (a device as deviceKey). */
const namesIn = (file: Value): Readonly<Record<UsedKind, readonly string[]>> => {
  const ss = strings(file);
  const exact = (re: RegExp): readonly string[] =>
    ss.flatMap(([, s]) => {
      const m = re.exec(s);
      return m ? [m[1] ?? ''] : [];
    });
  const devices = [
    ...mappings(file).flatMap(([k, m]) =>
      k === 'device' && isRecord(m) && typeof m.zone === 'string' && typeof m.name === 'string'
        ? [deviceKey(m.zone, m.name)]
        : [],
    ),
    ...ss.flatMap(([, s]) =>
      all(s, /\[\[device:([^|\]]*)\|([^|\]]*)\|[^\]]*\]\]/g).map((m) =>
        deviceKey(m[1] ?? '', m[2] ?? ''),
      ),
    ),
  ];
  return {
    variable: [
      ...exact(/^@var\((.*)\)$/s),
      ...ss.flatMap(([, s]) => all(s, /\[\[var:([^\]]*)\]\]/g).map((m) => m[1] ?? '')),
      // A droptoken `{ variable: <name> }`.
      ...ss.flatMap(([k, s]) => (k === 'variable' && !s.startsWith('@var(') ? [s] : [])),
    ],
    alarm: exact(/^@alarm\((.*)\)$/s),
    device: devices,
    script: exact(/^@script\((.*)\)$/s),
  };
};

/** Every string in a raw Flow and every uuid inside one: the ids it holds. */
const idsIn = (raw: RawFlow): ReadonlySet<string> => {
  const re = new RegExp(UUID, 'gi');
  return new Set(
    strings(raw as unknown as Value).flatMap(([, s]) => [
      s,
      ...all(s, re).map((m) => m[0].toLowerCase()),
    ]),
  );
};

export interface Uses {
  /** The Flow files that name it, by kind and name (a device by deviceKey). */
  readonly files: (kind: UsedKind, name: string) => readonly string[];
  /** The Homey Flows (not written from a file) that hold the id. */
  readonly homey: (id: string) => readonly string[];
}

export const flowUses = (files: readonly FlowFile[], homeyFlows: readonly RawFlow[]): Uses => {
  const named = files.map((f) => ({ path: f.path, names: namesIn(f.file) }));
  const held = homeyFlows.map((f) => ({ name: f.name, ids: idsIn(f) }));
  return {
    files: (kind, name) => named.filter((f) => f.names[kind].includes(name)).map((f) => f.path),
    homey: (id) =>
      held.filter((f) => f.ids.has(id) || f.ids.has(id.toLowerCase())).map((f) => f.name),
  };
};

/** The kind a delete change is used as, for the kinds a Flow can use. */
export const usedKind = (c: Change): UsedKind | undefined => {
  switch (c.kind) {
    case 'variable':
    case 'alarm':
    case 'script':
      return c.kind;
    case 'device':
    case 'group':
      return 'device';
    default:
      return undefined;
  }
};
