// Zones: raw <-> zones.yml, a tree by name.
import type { Context } from './context.js';
import { byString, definedEntries, ordered, values, type Obj, type Value, str } from './json.js';
import type { ListOf, RawZone } from './raw.js';
import { andThen, err, map, ok, traverse, type Result } from './result.js';

const ZONE_RUNTIME: ReadonlySet<string> = new Set([
  'id',
  'parent',
  'active',
  'activeOrigins',
  'activeLastUpdated',
]);

const sortIndexOf = (z: RawZone): number => z.sortIndex ?? Infinity;

export const exportZones = (rawZones: ListOf<RawZone>): Result<readonly Obj[]> => {
  const list = values(rawZones);
  const ids = new Set(list.map((z) => z.id));
  const orphan = list.find((z) => z.parent != null && !ids.has(z.parent));
  if (orphan) {
    return err(`zone ${JSON.stringify(orphan.name)}: parent ${String(orphan.parent)} not found`);
  }
  const childrenOf = (parent: string | null): readonly RawZone[] =>
    list
      .filter((z) => (z.parent ?? null) === parent)
      .toSorted((a, b) => sortIndexOf(a) - sortIndexOf(b) || byString(a.name, b.name));
  const node = (z: RawZone): Result<Obj> =>
    map(level(z.id), (kids) =>
      ordered(
        {
          ...Object.fromEntries(
            definedEntries(z).filter(
              ([k, v]) =>
                !ZONE_RUNTIME.has(k) && k !== 'zones' && !(k === 'sortIndex' && v == null),
            ),
          ),
          ...(kids.length ? { zones: kids } : {}),
        },
        ['name', 'icon', 'sortIndex', 'zones'],
      ),
    );
  const level = (parent: string | null): Result<readonly Obj[]> => {
    const kids = childrenOf(parent);
    const problem = kids
      .map((k, i) =>
        String(k.name).includes('/')
          ? `zone ${JSON.stringify(k.name)}: a "/" in a zone name breaks the path`
          : kids.findIndex((x) => x.name === k.name) !== i
            ? `zone ${JSON.stringify(k.name)}: two siblings share the name`
            : undefined,
      )
      .find((p) => p !== undefined);
    return problem ? err(problem) : traverse(kids, node);
  };
  return level(null);
};

/** The inverse: the tree -> a list of raw zones (parent as id, through ctx for existing zones). */
export const importZones = (tree: Value, ctx: Context): Result<readonly Obj[]> => {
  const walk = (nodes: Value | undefined, parentPath: string): Result<readonly Obj[]> =>
    andThen(
      traverse(Array.isArray(nodes) ? (nodes as readonly Obj[]) : [], (n) => {
        const name = str(n.name);
        const path = parentPath ? `${parentPath}/${name}` : name;
        return andThen(parentPath ? ctx.zoneId(parentPath) : ok(null), (parent) =>
          map(walk(n.zones, path), (below) => [
            {
              ...Object.fromEntries(definedEntries(n).filter(([k]) => k !== 'zones')),
              parent,
              ...('sortIndex' in n ? {} : { sortIndex: null }),
            },
            ...below,
          ]),
        );
      }),
      (levels) => ok(levels.flat()),
    );
  return walk(tree, '');
};
