// The name <-> id tables a resolver needs: zones, devices, variables, Flows, flow folders, users,
// alarms, HomeyScript scripts. Built from the lists the Homey returns. Every lookup that cannot be
// answered exactly -- missing, or more than one match -- is an error: an unresolvable reference is
// never a guess.
import { fileName } from './file-name.js';
import { values } from './json.js';
import type { RawLists } from './raw.js';
import { andThen, err, map, ok, traverse, type Result } from './result.js';

export type FlowType = 'standard' | 'advanced';

// Type aliases rather than interfaces: they are plain values that go into files and bodies (Value).
export type FlowRef = { readonly id: string; readonly name: string; readonly type: FlowType };

export type DeviceRef = { readonly zone: string; readonly name: string };

export interface Context {
  readonly zonePath: (id: string) => Result<string>;
  readonly zoneId: (path: string) => Result<string>;
  readonly deviceRef: (id: string) => Result<DeviceRef>;
  readonly deviceId: (ref: unknown) => Result<string>;
  readonly variableName: (id: string) => Result<string>;
  readonly variableId: (name: string) => Result<string>;
  readonly flowName: (id: string) => Result<string>;
  readonly flowByName: (name: string) => Result<FlowRef>;
  readonly userName: (id: string) => Result<string>;
  readonly userId: (name: string) => Result<string>;
  readonly alarmName: (id: string) => Result<string>;
  readonly alarmId: (name: string) => Result<string>;
  readonly scriptName: (id: string) => Result<string>;
  readonly scriptId: (name: string) => Result<string>;
  /** HomeyScript could not be read (a 403): no script lookup can be answered. */
  readonly scriptsUnread: boolean;
  /** '' for the top level (no folder). */
  readonly folderPath: (id: string | null) => Result<string>;
  /** null for the top level (''). */
  readonly folderId: (path: string) => Result<string | null>;
  /** Every id of a kind the resolver replaces: a safety net for ids left in an output. */
  readonly knownIds: ReadonlySet<string>;
}

interface Named {
  readonly id: string;
  readonly name: string;
  readonly parent?: string | null | undefined;
}

const byId = <T extends { readonly id: string }>(list: readonly T[]): ReadonlyMap<string, T> =>
  new Map(list.map((x) => [x.id, x]));

const groupBy = <T>(
  items: readonly T[],
  keys: readonly string[],
): ReadonlyMap<string, readonly T[]> => {
  // A Map filled in a loop: local to this function, so the caller never sees it change.
  const m = new Map<string, T[]>();
  items.forEach((x, i) => {
    const k = keys[i] ?? '';
    m.set(k, [...(m.get(k) ?? []), x]);
  });
  return m;
};

const one = <T>(m: ReadonlyMap<string, readonly T[]>, key: string, what: string): Result<T> => {
  const hits = m.get(key) ?? [];
  const [first] = hits;
  if (first === undefined) return err(`${what}: not found`);
  if (hits.length > 1) return err(`${what}: ambiguous (${hits.length} match)`);
  return ok(first);
};

/** A path through `parent` links: segment names joined by "/", or an error. */
const treePath = (
  table: ReadonlyMap<string, Named>,
  id: string,
  kind: 'zone' | 'flow folder',
  segment: (node: Named) => Result<string>,
  seen: readonly string[] = [],
): Result<string> => {
  const node = table.get(id);
  if (!node) return err(`${kind} id ${id}: not found`);
  if (seen.includes(id)) return err(`${kind} ${node.name}: parent cycle`);
  return andThen(segment(node), (name) =>
    node.parent
      ? map(treePath(table, node.parent, kind, segment, [...seen, id]), (p) => `${p}/${name}`)
      : ok(name),
  );
};

const zoneSegment = (z: Named): Result<string> =>
  String(z.name).includes('/')
    ? err(`zone ${JSON.stringify(z.name)}: a "/" in a zone name breaks the path`)
    : ok(z.name);

const devKey = (zone: string, name: string): string => `${zone}\u0000${name}`;

const nameOf =
  <T extends Named>(
    table: ReadonlyMap<string, T>,
    byName: ReadonlyMap<string, readonly T[]>,
    kind: string,
  ) =>
  (id: string): Result<string> => {
    const x = table.get(id);
    if (!x) return err(`${kind} id ${id}: not found`);
    return map(one(byName, x.name, `${kind} ${JSON.stringify(x.name)}`), () => x.name);
  };

const idOf =
  <T extends Named>(byName: ReadonlyMap<string, readonly T[]>, kind: string) =>
  (name: string): Result<string> =>
    map(one(byName, name, `${kind} ${JSON.stringify(name)}`), (x) => x.id);

const byName = <T extends Named>(list: readonly T[]): ReadonlyMap<string, readonly T[]> =>
  groupBy(
    list,
    list.map((x) => x.name),
  );

export const buildContext = (lists: RawLists): Result<Context> => {
  const zones = byId(values(lists.zones));
  const zonePath = (id: string): Result<string> => treePath(zones, id, 'zone', zoneSegment);
  const zoneList = [...zones.values()];
  const devices = byId(values(lists.devices));
  const deviceList = [...devices.values()];
  const variables = byId(values(lists.variables));
  const flowList: readonly FlowRef[] = [
    ...values(lists.flows).map((f) => ({ id: f.id, name: f.name, type: 'standard' as const })),
    ...values(lists.advancedflows).map((f) => ({
      id: f.id,
      name: f.name,
      type: 'advanced' as const,
    })),
  ];
  const flows = byId(flowList);
  const users = byId(values(lists.users));
  const alarms = byId(values(lists.alarms));
  const scripts = byId(values(lists.scripts));
  const scriptsUnread = lists.scripts === null;
  const unread = (what: string): Result<string> =>
    err(`${what}: the key may not read HomeyScript (403), so no script can be resolved`);
  const folders = byId(values(lists.folders));
  const folderPath = (id: string | null): Result<string> =>
    id == null ? ok('') : treePath(folders, id, 'flow folder', (f) => fileName(f.name));

  // The tables keyed by path are built eagerly, so a broken zone or folder tree, or a device in a
  // zone that does not exist, fails here (in list order) rather than at some later lookup.
  return andThen(
    traverse(zoneList, (z) => zonePath(z.id)),
    (zonePaths) =>
      andThen(
        traverse(deviceList, (d) => map(zonePath(d.zone), (p) => devKey(p, d.name))),
        (devKeys) =>
          map(
            traverse([...folders.values()], (f) => folderPath(f.id)),
            (folderPaths): Context => {
              const zonesByPath = groupBy(zoneList, zonePaths);
              const devicesByRef = groupBy(deviceList, devKeys);
              const variablesByName = byName([...variables.values()]);
              const flowsByName = byName(flowList);
              const usersByName = byName([...users.values()]);
              const alarmsByName = byName([...alarms.values()]);
              const scriptsByName = byName([...scripts.values()]);
              const foldersByPath = groupBy([...folders.values()], folderPaths);
              return {
                zonePath,
                zoneId: (path) =>
                  map(one(zonesByPath, path, `zone ${JSON.stringify(path)}`), (z) => z.id),
                deviceRef: (id) => {
                  const d = devices.get(id);
                  if (!d) return err(`device id ${id}: not found`);
                  return andThen(zonePath(d.zone), (zone) => {
                    const same = devicesByRef.get(devKey(zone, d.name)) ?? [];
                    return same.length > 1
                      ? err(
                          `device ${zone} / ${JSON.stringify(d.name)}: ambiguous (${same.length} devices share zone and name)`,
                        )
                      : ok({ zone, name: d.name });
                  });
                },
                deviceId: (ref) => {
                  const r = ref as { zone?: unknown; name?: unknown } | null | undefined;
                  if (!r || typeof r.zone !== 'string' || typeof r.name !== 'string') {
                    return err(`device reference ${JSON.stringify(ref)}: needs zone and name`);
                  }
                  return map(
                    one(
                      devicesByRef,
                      devKey(r.zone, r.name),
                      `device ${r.zone} / ${JSON.stringify(r.name)}`,
                    ),
                    (d) => d.id,
                  );
                },
                variableName: nameOf(variables, variablesByName, 'variable'),
                variableId: idOf(variablesByName, 'variable'),
                flowName: nameOf(flows, flowsByName, 'Flow'),
                flowByName: (name) => one(flowsByName, name, `Flow ${JSON.stringify(name)}`),
                userName: nameOf(users, usersByName, 'user'),
                userId: idOf(usersByName, 'user'),
                alarmName: nameOf(alarms, alarmsByName, 'alarm'),
                alarmId: idOf(alarmsByName, 'alarm'),
                scriptName: (id) =>
                  scriptsUnread
                    ? unread(`script id ${id}`)
                    : nameOf(scripts, scriptsByName, 'script')(id),
                scriptId: (name) =>
                  scriptsUnread
                    ? unread(`script ${JSON.stringify(name)}`)
                    : idOf(scriptsByName, 'script')(name),
                scriptsUnread,
                folderPath,
                folderId: (path) =>
                  path
                    ? map(
                        one(foldersByPath, path, `flow folder ${JSON.stringify(path)}`),
                        (f) => f.id,
                      )
                    : ok(null),
                knownIds: new Set([
                  ...zones.keys(),
                  ...devices.keys(),
                  ...variables.keys(),
                  ...flows.keys(),
                  ...users.keys(),
                  ...folders.keys(),
                  ...alarms.keys(),
                  ...scripts.keys(),
                ]),
              };
            },
          ),
      ),
  );
};
