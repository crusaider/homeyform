// Zones: matched by path; only the icon is updated (zones are rename-free), and a new top-level
// zone cannot be made. The root zone is never a delete candidate, and a zone that still holds a
// device, or a subzone that stays, is never deleted.
import type { Context } from '../context.js';
import { isRecord, str, values, type Value } from '../json.js';
import type { RawLists, RawZone } from '../raw.js';
import { show } from './diff.js';
import { notAList, type Projected, type Step } from './step.js';
import type { ZoneChange } from './types.js';

/** The Homey's zones by path; a path twice is an error. */
export const liveZonesByPath = (
  raw: RawLists,
  live: Context,
): { readonly byPath: ReadonlyMap<string, RawZone>; readonly errors: readonly string[] } => {
  const byPath = new Map<string, RawZone>();
  const errors: string[] = [];
  for (const z of values(raw.zones)) {
    const path = live.zonePath(z.id);
    if (!path.ok) {
      errors.push(`Homey zones: ${path.error}`);
      continue;
    }
    if (byPath.has(path.value)) errors.push(`Homey zones: two zones at ${path.value}`);
    byPath.set(path.value, z);
  }
  return { byPath, errors };
};

interface Row {
  readonly path: string;
  readonly parentPath: string;
  readonly name: string;
  readonly icon: Value | undefined;
}

export const planZones = (
  tree: Value,
  raw: RawLists,
  liveZones: ReadonlyMap<string, RawZone>,
  projected: Projected,
): Step => {
  if (!Array.isArray(tree)) return notAList('zones.yml', tree, projected);
  const errors: string[] = [];
  const rows: Row[] = [];
  const flatten = (nodes: readonly Value[], parentPath: string): void => {
    for (const n of nodes) {
      if (!isRecord(n) || typeof n.name !== 'string') {
        errors.push('zones.yml: a zone without a name');
        continue;
      }
      const path = parentPath ? `${parentPath}/${n.name}` : n.name;
      rows.push({ path, parentPath, name: n.name, icon: n.icon });
      if (n.zones == null) continue;
      if (!Array.isArray(n.zones)) {
        // Not "no subzones": that would make every zone under it a delete candidate.
        errors.push(`zones.yml: ${path}: zones is not a list`);
        continue;
      }
      flatten(n.zones as readonly Value[], path);
    }
  };
  flatten(tree as readonly Value[], '');
  const changes: ZoneChange[] = [];
  const newZones: RawZone[] = [];
  const filePaths = new Set<string>();
  for (const r of rows) {
    if (filePaths.has(r.path)) errors.push(`zones.yml: ${r.path} twice`);
    filePaths.add(r.path);
    const z = liveZones.get(r.path);
    if (!z) {
      if (!r.parentPath) {
        errors.push(`zones.yml: ${r.path}: a second top-level zone cannot be created`);
        continue;
      }
      const icon: Value = r.icon ?? 'default';
      const parent = liveZones.get(r.parentPath)?.id ?? `new:zone:${r.parentPath}`;
      newZones.push({
        id: `new:zone:${r.path}`,
        name: r.name,
        parent,
        ...(typeof r.icon === 'string' ? { icon: r.icon } : {}),
      });
      changes.push({
        kind: 'zone',
        action: 'create',
        file: 'zones.yml',
        name: r.path,
        path: r.path,
        parentPath: r.parentPath,
        zoneName: r.name,
        icon,
        lines: [`icon: ${str(icon)}`],
      });
    } else if (r.icon !== undefined && r.icon !== z.icon) {
      changes.push({
        kind: 'zone',
        action: 'update',
        file: 'zones.yml',
        name: r.path,
        id: z.id,
        icon: r.icon,
        lines: [`icon: ${show(z.icon)} → ${show(r.icon)}`],
      });
    }
  }
  // Deletes, deepest first, so a zone's subzones are decided before it: a zone that still holds
  // devices, or a subzone that stays, is never deleted. The root zone (no parent) is never a
  // candidate: the Homey has exactly one.
  const gone = new Set<string>();
  const candidates = [...liveZones]
    .filter(([p, z]) => !filePaths.has(p) && z.parent != null)
    .toSorted((a, b) => b[0].split('/').length - a[0].split('/').length || (a[0] < b[0] ? -1 : 1));
  for (const [path, z] of candidates) {
    const n = values(raw.devices).filter((d) => d.zone === z.id).length;
    const sub = values(raw.zones).filter((x) => x.parent === z.id && !gone.has(x.id)).length;
    const blocked = [n ? `${n} device(s)` : '', sub ? `${sub} subzone(s) that stay` : '']
      .filter(Boolean)
      .join(' and ');
    if (!blocked) gone.add(z.id);
    changes.push({
      kind: 'zone',
      action: 'delete',
      file: 'zones.yml',
      name: path,
      id: z.id,
      blocked: blocked ? `holds ${blocked}` : undefined,
      lines: [],
    });
  }
  return {
    changes,
    errors,
    warnings: [],
    projected: { ...projected, zones: [...projected.zones, ...newZones] },
  };
};
