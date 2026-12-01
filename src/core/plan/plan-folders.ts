// Flow folders: a directory under flows/ is a folder path. Missing folders are created, parents
// first; a folder on the Homey with no file under it is a delete candidate, deleted (with
// --prune, children first) only when nothing is left in it after this apply. No rename: a
// renamed directory is a new folder, the Flows move, and the old one is pruned.
import type { Context } from '../context.js';
import { values } from '../json.js';
import type { RawFolder, RawLists } from '../raw.js';
import type { FlowsRepo } from '../repo.js';
import type { Projected, Step } from './step.js';
import type { FolderChange } from './types.js';

const parentOf = (p: string): string => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const depth = (p: string): number => p.split('/').length;

/** Every folder path and all its ancestors. */
const withParents = (folders: readonly string[]): ReadonlySet<string> => {
  const ancestors = (p: string): readonly string[] => (p ? [p, ...ancestors(parentOf(p))] : []);
  return new Set(folders.flatMap(ancestors));
};

export const planFolders = (
  repo: FlowsRepo,
  raw: RawLists,
  live: Context,
  sel: (rel: string) => boolean,
  leaving: ReadonlySet<string>,
  projected: Projected,
): Step => {
  const errors: string[] = [];
  const changes: FolderChange[] = [];
  const created: RawFolder[] = [];
  const liveFolders = new Map<string, RawFolder>();
  for (const fo of values(raw.folders)) {
    const p = live.folderPath(fo.id);
    if (!p.ok) {
      errors.push(`Homey flow folders: ${p.error}`);
      continue;
    }
    if (liveFolders.has(p.value)) errors.push(`Homey flow folders: two folders at ${p.value}`);
    liveFolders.set(p.value, fo);
  }
  const wantedHere = withParents(repo.flows.filter((x) => sel(x.path)).map((x) => x.folder));
  const wantedAll = withParents(repo.flows.map((x) => x.folder));
  for (const p of [...wantedHere].toSorted((a, b) => depth(a) - depth(b) || (a < b ? -1 : 1))) {
    if (liveFolders.has(p)) continue;
    const parentPath = parentOf(p);
    const name = p.slice(parentPath ? parentPath.length + 1 : 0);
    created.push({
      id: `new:folder:${p}`,
      name,
      parent: parentPath ? (liveFolders.get(parentPath)?.id ?? `new:folder:${parentPath}`) : null,
    });
    changes.push({
      kind: 'folder',
      action: 'create',
      file: `flows/${p}`,
      name: p,
      path: p,
      parentPath,
      folderName: name,
      lines: [],
    });
  }
  const gone = new Set<string>();
  const candidates = [...liveFolders]
    .filter(([p]) => !wantedAll.has(p) && sel(`flows/${p}`))
    .toSorted((a, b) => depth(b[0]) - depth(a[0]) || (a[0] < b[0] ? -1 : 1));
  for (const [p, fo] of candidates) {
    const flowsLeft = [...values(raw.advancedflows), ...values(raw.flows)].filter(
      (f) => (f.folder ?? null) === fo.id && !leaving.has(f.id),
    ).length;
    const subLeft = values(raw.folders).filter((x) => x.parent === fo.id && !gone.has(x.id)).length;
    const blocked = [
      flowsLeft ? `${flowsLeft} Flow(s)` : '',
      subLeft ? `${subLeft} subfolder(s)` : '',
    ]
      .filter(Boolean)
      .join(' and ');
    if (!blocked) gone.add(fo.id);
    changes.push({
      kind: 'folder',
      action: 'delete',
      file: `flows/${p}`,
      name: p,
      id: fo.id,
      blocked: blocked ? `holds ${blocked} on the Homey after this apply` : undefined,
      lines: [],
    });
  }
  return {
    changes,
    errors,
    warnings: [],
    projected: { ...projected, folders: [...projected.folders, ...created] },
  };
};
