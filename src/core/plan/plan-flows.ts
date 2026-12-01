// Flows, standard and Advanced: matched by name and type. Only in the files: create; only on the
// Homey: a delete candidate. A name that is on the Homey as the other type only is a type change:
// Homey cannot convert a Flow, so apply creates the new one and deletes the old one in the same
// run (never a --prune matter).
//
// A Homey Flow that cannot be read in file form (a card's device gone, an ambiguous device name,
// an id left after normalisation) is not managed: export leaves its file as it is, so the file
// may be stale, and plan neither compares, writes, replaces nor deletes it -- it says so instead.
import { inStandardFlowFolder, type Config } from '../config.js';
import type { Context, FlowType } from '../context.js';
import { fileName } from '../file-name.js';
import { flowPath, type FlowKind } from '../flow-path.js';
import { isRecord, values, type Obj, type Value, str } from '../json.js';
import { exportAdvancedFlow, exportStandardFlow } from '../flows.js';
import type { RawFlow, RawLists } from '../raw.js';
import type { FlowFile, FlowsRepo } from '../repo.js';
import type { Projected, Step } from './step.js';
import type { FlowChange, Replaced } from './types.js';

const KIND: Readonly<Record<FlowType, FlowKind>> = { advanced: 'advancedflow', standard: 'flow' };

/** A Flow file matched against the Homey, before its references are resolved. */
export interface MatchedFlow {
  readonly f: FlowFile;
  readonly cur?: RawFlow | undefined;
  readonly replaces?: Replaced | undefined;
  readonly entry?: Value | undefined;
  readonly cardIds?: ReadonlyMap<string, string> | undefined;
  readonly oldLockPath?: string | undefined;
}

export interface FlowStep extends Step {
  readonly matched: readonly MatchedFlow[];
  /** Ids of Homey Flows that leave their folder in this plan (moved, replaced or deleted). */
  readonly leaving: ReadonlySet<string>;
  /** One Flow per name in the files: the file of each name. */
  readonly fileByName: ReadonlyMap<string, FlowFile>;
}

/** A Homey Flow plan cannot read in file form, and why. */
interface Unreadable {
  readonly cur: RawFlow;
  readonly kind: FlowKind;
  readonly reason: string;
}

/** Why the Homey's Flow cannot be read in file form (as export would write it); none if it can. */
const unreadableReason = (
  cur: RawFlow,
  kind: FlowKind,
  live: Context,
  repo: FlowsRepo,
): string | undefined => {
  const folder = live.folderPath(cur.folder ?? null);
  if (!folder.ok) return undefined; // reported where the folder is needed
  const path = flowPath(folder.value, cur.name, kind);
  const read =
    kind === 'advancedflow'
      ? exportAdvancedFlow(cur, live, {
          rules: repo.config.secrets,
          lock: path.ok ? repo.lock[path.value] : undefined,
        })
      : exportStandardFlow(cur, live, { rules: repo.config.secrets });
  return read.ok ? undefined : read.error;
};

const byName = (list: readonly RawFlow[]): ReadonlyMap<string, readonly RawFlow[]> => {
  const m = new Map<string, RawFlow[]>();
  for (const f of list) m.set(f.name, [...(m.get(f.name) ?? []), f]);
  return m;
};

export const planFlows = (
  repo: FlowsRepo,
  raw: RawLists,
  live: Context,
  sel: (rel: string) => boolean,
  projected: Projected,
  mintId: () => string,
): FlowStep => {
  const errors: string[] = [];
  const warnings: string[] = [];
  const changes: FlowChange[] = [];
  const matchedFlows: MatchedFlow[] = [];
  const matchedIds = new Set<string>();
  const leaving = new Set<string>();
  const dropped = new Set<string>();
  const added: { readonly type: FlowType; readonly name: string }[] = [];
  // The Homey's Flows that cannot be read in file form, by name: not managed.
  const unreadable = new Map<string, Unreadable[]>();
  const readable = <F extends RawFlow>(list: readonly F[], kind: FlowKind): readonly F[] =>
    list.filter((cur) => {
      const reason = unreadableReason(cur, kind, live, repo);
      if (reason === undefined) return true;
      unreadable.set(cur.name, [...(unreadable.get(cur.name) ?? []), { cur, kind, reason }]);
      return false;
    });
  const liveAdvanced = byName(readable(values(raw.advancedflows), 'advancedflow'));
  const liveStandard = byName(readable(values(raw.flows), 'flow'));
  const warned = new Set<string>();
  const warnUnreadable = (u: Unreadable): void => {
    if (warned.has(u.cur.id)) return;
    warned.add(u.cur.id);
    warnings.push(
      `${u.kind === 'flow' ? 'standard' : 'Advanced'} Flow ${JSON.stringify(u.cur.name)} on the Homey cannot be read in file form (${u.reason}): not managed -- not compared, written or deleted, even with --prune; fix it in the app, then export`,
    );
  };
  const folderOf = (where: string, f: RawFlow): string | undefined => {
    const p = live.folderPath(f.folder ?? null);
    if (!p.ok) errors.push(`${where}: ${p.error}`);
    return p.ok ? p.value : undefined;
  };
  const pathOf = (
    where: string,
    folder: string,
    name: string,
    kind: FlowKind,
  ): string | undefined => {
    const p = flowPath(folder, name, kind);
    if (!p.ok) errors.push(`${where}: ${p.error}`);
    return p.ok ? p.value : undefined;
  };

  // A Flow renamed in the Homey app since the last export: the lock holds its id under the file of
  // its old name. Matched by name, the file would be a new Flow and the renamed one a delete
  // candidate -- a prune would replace the Flow (new id, the app's edits lost). Export first.
  const homeyById = new Map<string, readonly [RawFlow, FlowKind]>([
    ...values(raw.advancedflows).map((f) => [f.id, [f, 'advancedflow']] as const),
    ...values(raw.flows).map((f) => [f.id, [f, 'flow']] as const),
  ]);
  for (const [path, entry] of Object.entries(repo.lock)) {
    const id = isRecord(entry) ? entry.id : undefined;
    const m = /^flows\/(?:.+\/)?([^/]+)\.(advancedflow|flow)\.yml$/.exec(path);
    const hit = typeof id === 'string' ? homeyById.get(id) : undefined;
    if (!m || !hit || hit[1] !== m[2]) continue;
    const [cur, kind] = hit;
    const now = fileName(cur.name);
    if (!now.ok || now.value === m[1]) continue;
    const folder = live.folderPath(cur.folder ?? null);
    const homeyPath = folder.ok ? flowPath(folder.value, cur.name, kind) : folder;
    if (!sel(path) && !(homeyPath.ok && sel(homeyPath.value))) continue;
    errors.push(
      `${path}: renamed in the Homey app to ${JSON.stringify(cur.name)} since the last export -- export first`,
    );
  }
  // Which Flows the lock has seen: only a lock that records every Flow's id can say a Flow is new.
  const lockEntries = Object.values(repo.lock);
  const seenIds = new Set(
    lockEntries.flatMap((e) => (isRecord(e) && typeof e.id === 'string' ? [e.id] : [])),
  );
  const lockKnowsIds = lockEntries.length > 0 && seenIds.size === lockEntries.length;

  // One Flow per name in the files, whatever its type: a name is how other Flows start it.
  const fileByName = new Map<string, FlowFile>();
  for (const f of repo.flows) {
    const name = str(f.file.name);
    const other = fileByName.get(name);
    if (other)
      errors.push(`${f.path}: ${JSON.stringify(name)} is also ${other.path} -- one Flow per name`);
    else fileByName.set(name, f);
  }

  for (const f of repo.flows.filter((x) => sel(x.path))) {
    const name = str(f.file.name);
    // A file whose name a Flow the Homey cannot read has (either type): its file may be stale, and
    // writing it would overwrite (or, as a type change, replace) a Flow no one has seen.
    const unread = unreadable.get(name);
    if (unread) {
      unread.forEach(warnUnreadable);
      continue;
    }
    const other: FlowType = f.type === 'advanced' ? 'standard' : 'advanced';
    const hits = (f.type === 'advanced' ? liveAdvanced : liveStandard).get(name) ?? [];
    const otherHits = (f.type === 'advanced' ? liveStandard : liveAdvanced).get(name) ?? [];
    if (hits.length > 1) {
      errors.push(
        `${f.path}: ${hits.length} ${f.type === 'advanced' ? 'Advanced' : 'standard'} Flows named ${JSON.stringify(name)} on the Homey`,
      );
      continue;
    }
    if (f.type === 'standard' && !inStandardFlowFolder(f.folder, repo.config)) {
      warnings.push(standardFlowWarning(f.path, repo.config));
    }
    const [cur] = hits;
    if (!cur && otherHits.length > 1) {
      errors.push(
        `${f.path}: ${otherHits.length} ${other === 'advanced' ? 'Advanced' : 'standard'} Flows named ${JSON.stringify(name)} on the Homey`,
      );
      continue;
    }
    const [old] = cur ? [] : otherHits;
    const replaces = ((): Replaced | undefined => {
      if (!old) return undefined;
      const oldFolder = folderOf(f.path, old);
      matchedIds.add(old.id);
      leaving.add(old.id);
      dropped.add(old.id);
      return {
        kind: KIND[other],
        type: other,
        id: old.id,
        file: oldFolder != null ? pathOf(f.path, oldFolder, old.name, KIND[other]) : undefined,
      };
    })();
    if (cur) matchedIds.add(cur.id);
    else added.push({ type: f.type, name });
    const curFolder = cur ? folderOf(f.path, cur) : undefined;
    if (cur && curFolder != null && curFolder !== f.folder) leaving.add(cur.id);
    if (f.type === 'standard') {
      // A standard Flow's cards are a list without uuids: its lock entry is its id alone. A type
      // change from an Advanced Flow, or a move to another folder, retires the old file's entry.
      const movedFrom =
        cur && curFolder != null ? pathOf(f.path, curFolder, cur.name, 'flow') : undefined;
      matchedFlows.push({
        f,
        cur,
        replaces,
        oldLockPath: replaces?.file ?? (movedFrom !== f.path ? movedFrom : undefined),
      });
      continue;
    }
    // A Flow whose file moved to another folder keeps its cards: the lock entry of the file it
    // had (the Homey's folder and name) stands in until apply writes the entry under the new path.
    const oldLockPath =
      cur && curFolder != null ? pathOf(f.path, curFolder, cur.name, 'advancedflow') : undefined;
    const entry = repo.lock[f.path] ?? (oldLockPath ? repo.lock[oldLockPath] : undefined);
    const lockedCards: Obj = isRecord(entry) && isRecord(entry.cards) ? entry.cards : {};
    const cardIds = new Map(
      Object.keys(isRecord(f.file.cards) ? f.file.cards : {}).map((k) => {
        const locked = lockedCards[k];
        return [k, typeof locked === 'string' ? locked : mintId()] as const;
      }),
    );
    matchedFlows.push({
      f,
      cur,
      replaces,
      entry,
      cardIds,
      // A type change from a standard Flow retires that file's entry (`{ id }`).
      oldLockPath: replaces?.file ?? (oldLockPath !== f.path ? oldLockPath : undefined),
    });
  }

  const unreadIds = new Set([...unreadable.values()].flat().map((u) => u.cur.id));
  for (const [list, kind] of [
    [values(raw.advancedflows), 'advancedflow'],
    [values(raw.flows), 'flow'],
  ] as const) {
    for (const cur of list) {
      if (matchedIds.has(cur.id)) continue;
      const where = `Homey Flow ${JSON.stringify(cur.name)}`;
      const folder = folderOf(where, cur);
      const path = folder != null ? pathOf(where, folder, cur.name, kind) : undefined;
      if (path == null || !sel(path)) continue;
      if (unreadIds.has(cur.id)) {
        for (const u of unreadable.get(cur.name) ?? []) if (u.cur.id === cur.id) warnUnreadable(u);
        continue;
      }
      leaving.add(cur.id);
      changes.push({
        kind,
        action: 'delete',
        file: path,
        name: cur.name,
        id: cur.id,
        lines:
          lockKnowsIds && !seenIds.has(cur.id)
            ? ['created in the Homey app since the last export (flows.lock.yml has never seen it)']
            : [],
      });
    }
  }

  const keep = <T extends { readonly id: string }>(list: readonly T[]): readonly T[] =>
    list.filter((x) => !dropped.has(x.id));
  const newOf = (type: FlowType) =>
    added.filter((a) => a.type === type).map((a) => ({ id: `new:flow:${a.name}`, name: a.name }));
  return {
    changes,
    errors,
    warnings,
    projected: {
      ...projected,
      advancedflows: [...keep(projected.advancedflows), ...newOf('advanced')],
      flows: [...keep(projected.flows), ...newOf('standard')],
    },
    matched: matchedFlows,
    leaving,
    fileByName,
  };
};

export const standardFlowWarning = (path: string, config: Config): string =>
  `${path}: a standard Flow outside "${config.standardFlowFolder ?? ''}" -- homey.yml's standardFlowFolder says standard Flows belong there`;
