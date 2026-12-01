// The pure parts of apply: the order Flows are written in, the `!secret` values a plan needs, and
// a Flow's lock entry once it is written.
import { byKeyNumber, keyNumber, type LockEntry } from './card-keys.js';
import { isRecord, type Value } from './json.js';
import type { Change, FlowChange } from './plan/types.js';
import { err, ok, type Result } from './result.js';
import { secretNamesIn } from './secret-env.js';

type FlowWriteChange = Exclude<FlowChange, { readonly action: 'delete' }>;

/**
 * The Flow changes in write order: a Flow another Flow starts comes first. A cycle with a Flow
 * that gets a new id (created, or replaced by a type change) cannot be written (one of them would
 * hold an id that does not exist yet, or no longer): an error.
 */
export const orderFlows = (
  flowChanges: readonly FlowWriteChange[],
): Result<readonly FlowWriteChange[]> => {
  const byName = new Map(flowChanges.map((c) => [c.name, c] as const));
  // The depth-first walk's state, local to this call.
  const out: FlowWriteChange[] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (c: FlowWriteChange, stack: readonly string[]): string | undefined => {
    const s = state.get(c.name);
    if (s === 'done') return undefined;
    if (s === 'visiting') {
      const cycle = [...stack.slice(stack.indexOf(c.name)), c.name];
      const newId = cycle.some((n) => {
        const a = byName.get(n)?.action;
        return a === 'create' || a === 'replace';
      });
      return newId
        ? `Flows start each other in a cycle (${cycle.join(' -> ')}) and one of them gets a new id (new, or a type change): write one first by hand`
        : undefined;
    }
    state.set(c.name, 'visiting');
    for (const t of c.targets) {
      const target = byName.get(t);
      if (target && t !== c.name) {
        const problem = visit(target, [...stack, c.name]);
        if (problem) return problem;
      }
    }
    state.set(c.name, 'done');
    out.push(c);
    return undefined;
  };
  for (const c of flowChanges) {
    const problem = visit(c, []);
    if (problem) return err(problem);
  }
  return ok(out);
};

/** The `!secret` names the given changes need a value for, sorted. */
export const secretsNeeded = (changes: readonly Change[]): readonly string[] => {
  const used = changes.flatMap((c): readonly string[] => {
    if (c.kind === 'variable' && c.action === 'create') return secretNamesIn(c.initial);
    if ((c.kind === 'advancedflow' || c.kind === 'flow') && c.action !== 'delete') {
      return secretNamesIn(c.flowFile);
    }
    return [];
  });
  return [...new Set(used)].toSorted();
};

/** The flows.lock.yml entry after an Advanced Flow (Homey id `id`) was written with these card uuids. */
export const lockEntryAfter = (
  entry: Value | undefined,
  cardIds: ReadonlyMap<string, string>,
  id: string | undefined,
): LockEntry => {
  const cards = Object.fromEntries([...cardIds].toSorted(([a], [b]) => byKeyNumber(a, b)));
  const highest = Math.max(0, ...[...cardIds.keys()].map(keyNumber));
  const next = isRecord(entry) && typeof entry.next === 'number' ? entry.next : 1;
  return { ...(id !== undefined ? { id } : {}), next: Math.max(next, highest + 1), cards };
};

/**
 * The lock with each matched Flow's Homey id filled in (path -> id): a lock written before ids
 * were recorded gains them at the next apply. A standard Flow's entry is `{ id }` alone; an
 * Advanced Flow without an entry gets none here (it gets a whole one when it is written).
 */
export const lockWithIds = (
  lock: Readonly<Record<string, Value | undefined>>,
  ids: ReadonlyMap<string, string>,
): Readonly<Record<string, Value | undefined>> => ({
  ...lock,
  ...Object.fromEntries(
    [...ids].flatMap(([path, id]): (readonly [string, Value])[] => {
      const entry = lock[path];
      if (isRecord(entry)) {
        const { id: _old, ...rest } = entry;
        return entry.id === id ? [] : [[path, { id, ...rest }]];
      }
      return path.endsWith('.flow.yml') ? [[path, { id }]] : [];
    }),
  ),
});
