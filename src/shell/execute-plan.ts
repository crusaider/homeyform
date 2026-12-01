// `homeyform apply`, the writing part: a plan's changes against the Homey, through the write client
// only. Order: zones -> variables -> virtual devices -> groups -> alarms -> HomeyScript scripts ->
// flow folders -> the Flows other Flows start -> the rest (a type change creates the new Flow, then
// deletes the old one); deletes (with --prune) last, in about the reverse order (scripts right
// after the Flows that may run them). Every Flow body is resolved when it is written, against the
// Homey's lists as they are then, so a Flow created earlier in the same apply is resolvable by the
// next.
//
// This is sequential I/O with state that changes as the Homey does, so it is written as a plain
// sequence of awaits over a local state object.
import { lockEntryAfter, lockWithIds, orderFlows } from '../core/apply-order.js';
import { buildContext, type Context } from '../core/context.js';
import { GROUP_DRIVER, VIRTUAL_DRIVERS } from '../core/drivers.js';
import { importAdvancedFlow, importStandardFlow, standardWriteBody } from '../core/flows.js';
import { isRecord, values, type Obj, type Value, str } from '../core/json.js';
import { isFlowWrite, type Change } from '../core/plan/types.js';
import type { RawLists } from '../core/raw.js';
import type { Result } from '../core/result.js';
import { isSecretRef } from '../core/secret.js';
import { withDone } from './errors.js';
import { readAll, type Kind, type ReadClient } from './read-client.js';
import { writeLock } from './repo-files.js';
import type { WriteClient } from './write-client.js';

export type MakeWriter = (
  isVirtualDevice: (id: string) => boolean,
  isGroup: (id: string) => boolean,
) => WriteClient;

export interface ExecuteOptions {
  readonly raw: RawLists;
  readonly reader: ReadClient;
  readonly makeWriter: MakeWriter;
  /** `!secret` name -> value (from the environment, resolved by the caller). */
  readonly secrets: Readonly<Record<string, string>>;
  readonly dir: string;
  readonly lock: Obj;
  /** File path -> Homey id of every Flow the plan matched (Plan.flowIds). */
  readonly flowIds?: ReadonlyMap<string, string>;
  readonly log: (line: string) => void;
}

type ListKind =
  'zones' | 'devices' | 'variables' | 'flows' | 'advancedflows' | 'folders' | 'alarms' | 'users';
type State = { -readonly [K in ListKind]: readonly Obj[] } & {
  /** null: the key may not read HomeyScript (403). */
  scripts: readonly Obj[] | null;
};

const enc = encodeURIComponent;
// HomeyScript's own API (an app's, not a manager's; its routes measured on a Homey).
const SCRIPT_ROUTE = 'app/com.athom.homeyscript/script';
const ROUTE = { advancedflow: 'manager/flow/advancedflow', flow: 'manager/flow/flow' } as const;
const LIST = { advancedflow: 'advancedflows', flow: 'flows' } as const;
const LABEL = { advancedflow: 'Advanced Flow', flow: 'standard Flow' } as const;

const unwrap = <T>(r: Result<T>): T => {
  if (!r.ok) throw new Error(r.error);
  return r.value;
};

const idOf = (v: unknown): string | undefined =>
  isRecord(v) && typeof v.id === 'string' ? v.id : undefined;

/** @returns what was done; on a failure the error carries `done`. */
export const executePlan = async (
  changes: readonly Change[],
  opts: ExecuteOptions,
): Promise<readonly string[]> => {
  const { raw, reader, makeWriter, secrets, dir, log } = opts;
  const state: State = {
    zones: values(raw.zones),
    devices: values(raw.devices),
    variables: values(raw.variables),
    flows: values(raw.flows),
    advancedflows: values(raw.advancedflows),
    folders: values(raw.folders),
    alarms: values(raw.alarms),
    users: values(raw.users),
    scripts: raw.scripts === null ? null : (values(raw.scripts) as unknown as readonly Obj[]),
  };
  const refresh = async (kind: ListKind & Kind): Promise<void> => {
    state[kind] = values(
      (await readAll(reader, { kinds: [kind] }))[kind] as readonly Obj[] | undefined,
    );
  };
  const refreshScripts = async (): Promise<void> => {
    const read = (await readAll(reader, { kinds: ['scripts'] })).scripts;
    state.scripts = read === null ? null : (values(read) as unknown as readonly Obj[]);
  };
  const ctx = (lists: Partial<State> = state): Context => unwrap(buildContext(lists as RawLists));
  // Enforced by the write client: only a virtual device or a group may be written.
  const isVirtualDevice = (id: string): boolean =>
    state.devices.some(
      (d) => d.id === id && typeof d.driverId === 'string' && VIRTUAL_DRIVERS.has(d.driverId),
    );
  const isGroup = (id: string): boolean =>
    state.devices.some((d) => d.id === id && d.driverId === GROUP_DRIVER);
  const writer = makeWriter(isVirtualDevice, isGroup);
  const done: string[] = [];
  const did = (line: string): void => {
    done.push(line);
    log(line);
  };
  // The lock as apply leaves it: the Homey ids of the Flows the plan matched filled in (a lock
  // written before ids were recorded gains them), then each Flow's entry as it is written.
  const lockNow: Record<string, Value | undefined> = {
    ...lockWithIds(opts.lock, opts.flowIds ?? new Map()),
  };
  const lockFilled = JSON.stringify(lockNow) !== JSON.stringify(opts.lock);
  const of = <K extends Change['kind'], A extends Change['action']>(kind: K, action: A) =>
    changes.filter(
      (c): c is Extract<Change, { action: A }> & { kind: K } =>
        c.kind === kind && c.action === action,
    );
  const reveal = (v: Value | undefined): Value | undefined => {
    if (!isSecretRef(v)) return v;
    const value = secrets[v.name];
    if (value === undefined) throw new Error(`!secret ${v.name}: not set in the environment`);
    return value;
  };
  const secretLookup = (name: string): string | undefined => secrets[name];

  try {
    // ---- zones (tree order: a parent before its children)
    for (const c of of('zone', 'create')) {
      const parent = unwrap(ctx({ zones: state.zones }).zoneId(c.parentPath));
      await writer.post('manager/zones/zone', { name: c.zoneName, icon: c.icon, parent });
      await refresh('zones');
      did(`created zone ${c.name}`);
    }
    for (const c of of('zone', 'update')) {
      await writer.put(`manager/zones/zone/${enc(c.id)}`, { icon: c.icon });
      did(`updated zone ${c.name} (icon)`);
    }

    // ---- variables: created with their initial value; an existing one is never written
    for (const c of of('variable', 'create')) {
      await writer.post('manager/logic/variable', {
        name: c.name,
        type: c.type,
        value: reveal(c.initial),
      });
      did(`created variable ${c.name}`);
    }
    if (of('variable', 'create').length) await refresh('variables');

    // ---- virtual devices, through a pair session of their driver
    for (const c of of('device', 'create')) {
      const sid = idOf(
        await writer.post('manager/drivers/pairsession', { type: 'pair', driverId: c.driver }),
      );
      if (sid === undefined) throw new Error(`pair session for ${c.driver}: no id in the answer`);
      try {
        const listed = await writer.post(`manager/drivers/pairsession/${enc(sid)}/emit`, {
          event: 'list_devices',
          data: {},
        });
        const list: readonly unknown[] = Array.isArray(listed)
          ? listed
          : isRecord(listed) && Array.isArray(listed.result)
            ? listed.result
            : values(listed as Readonly<Record<string, unknown>> | null);
        const template = list[0];
        if (!isRecord(template) || template.data == null) {
          throw new Error(`pair session for ${c.driver}: list_devices offered no device`);
        }
        const before = new Set(state.devices.map((d) => d.id));
        const created = await writer.post(`manager/drivers/pairsession/${enc(sid)}/device`, {
          data: template.data,
          name: c.deviceName,
        });
        await refresh('devices');
        const createdId = idOf(created);
        const byId =
          createdId !== undefined ? state.devices.find((d) => d.id === createdId) : undefined;
        const fresh = state.devices.filter(
          (d) => !before.has(d.id) && d.driverId === c.driver && d.name === c.deviceName,
        );
        const dev = byId ?? (fresh.length === 1 ? fresh[0] : undefined);
        if (!dev)
          throw new Error(
            `device ${c.name}: created, but ${fresh.length} new devices match it -- check the Homey`,
          );
        const devId = str(dev.id);
        const zone = unwrap(ctx({ zones: state.zones }).zoneId(c.zonePath));
        await writer.put(`manager/devices/device/${enc(devId)}`, { zone });
        if (c.virtualClass != null) {
          await writer.put(`manager/devices/device/${enc(devId)}`, {
            virtualClass: c.virtualClass,
          });
        }
        await refresh('devices');
        did(`created device ${c.name}`);
      } finally {
        try {
          await writer.delete(`manager/drivers/pairsession/${enc(sid)}`);
        } catch (e) {
          log(`warning: closing pair session failed: ${(e as Error).message}`);
        }
      }
    }
    for (const c of of('device', 'update')) {
      await writer.put(`manager/devices/device/${enc(c.id)}`, { virtualClass: c.virtualClass });
      did(`updated device ${c.name} (virtualClass)`);
    }

    // ---- groups: after the devices they contain, before the Flows that use them. Members are
    // resolved now, by name in the group's zone, so a virtual device created above is one.
    const memberIds = (zonePath: string, members: readonly string[]): readonly string[] => {
      const memberCtx = ctx({
        zones: state.zones,
        devices: state.devices.filter((d) => d.driverId !== GROUP_DRIVER),
      });
      return members.map((name) => unwrap(memberCtx.deviceId({ zone: zonePath, name })));
    };
    for (const c of of('group', 'create')) {
      const zoneId = unwrap(ctx({ zones: state.zones }).zoneId(c.zonePath));
      await writer.post('manager/devices/group', {
        name: c.deviceName,
        class: c.groupClass,
        zoneId,
        deviceIds: memberIds(c.zonePath, c.members),
      });
      await refresh('devices');
      did(`created group ${c.name}`);
    }
    for (const c of of('group', 'update')) {
      await writer.put(`manager/devices/group/${enc(c.id)}`, {
        deviceIds: memberIds(c.zonePath, c.members),
      });
      did(`updated group ${c.name} (members)`);
    }
    if (of('group', 'update').length) await refresh('devices');

    // ---- alarms (`enabled` is runtime: never sent)
    for (const c of of('alarm', 'create')) {
      await writer.post('manager/alarms/alarm', c.body);
      did(`created alarm ${c.name}`);
    }
    // A Flow below may name an alarm created here (@alarm(…)): its id is the Homey's, so read them again.
    if (of('alarm', 'create').length) await refresh('alarms');
    for (const c of of('alarm', 'update')) {
      await writer.put(`manager/alarms/alarm/${enc(c.id)}`, c.body);
      did(`updated alarm ${c.name}`);
    }

    // ---- HomeyScript scripts, before the Flows that run them. A new script's id is the Homey's:
    // read the scripts again (by name -- what the create answers is not relied on), so a Flow's
    // @script(…) below resolves to it.
    for (const c of of('script', 'create')) {
      await writer.post(SCRIPT_ROUTE, { name: c.name, code: c.code });
      did(`created script ${c.name}`);
    }
    if (of('script', 'create').length) {
      await refreshScripts();
      for (const c of of('script', 'create')) {
        if (!(state.scripts ?? []).some((s) => s.name === c.name))
          throw new Error(`script ${c.name}: created, but HomeyScript does not list it`);
      }
    }
    for (const c of of('script', 'update')) {
      await writer.put(`${SCRIPT_ROUTE}/${enc(c.id)}`, { code: c.code });
      did(`updated script ${c.name}`);
    }

    // ---- flow folders, parents first, before the Flows that go into them
    for (const c of of('folder', 'create')) {
      const parent = c.parentPath
        ? unwrap(ctx({ folders: state.folders }).folderId(c.parentPath))
        : null;
      await writer.post(
        'manager/flow/flowfolder',
        parent ? { name: c.folderName, parent } : { name: c.folderName },
      );
      await refresh('folders');
      did(`created flow folder ${c.name}`);
    }

    // ---- Flows, standard and Advanced: the started ones first
    for (const c of unwrap(orderFlows(changes.filter(isFlowWrite)))) {
      const now = ctx();
      const imported =
        c.kind === 'flow'
          ? standardWriteBody(
              unwrap(importStandardFlow(c.flowFile, c.folder, now, { secrets: secretLookup })),
            )
          : unwrap(
              importAdvancedFlow(c.flowFile, c.folder, now, {
                secrets: secretLookup,
                mintId: (k) => c.cardIds?.get(k) ?? '',
              }),
            );
      if (c.action === 'update') {
        // The layout belongs to the app: an existing card keeps the Homey's position; only a new
        // card gets the file's.
        const curCards = isRecord(c.current.cards) ? c.current.cards : {};
        const body =
          c.kind === 'advancedflow' && isRecord(imported.cards)
            ? {
                ...imported,
                cards: Object.fromEntries(
                  Object.entries(imported.cards).map(([uuid, card]) => {
                    const cur = curCards[uuid];
                    if (!isRecord(cur) || !isRecord(card)) return [uuid, card];
                    const { x: _x, y: _y, ...rest } = card;
                    return [
                      uuid,
                      {
                        ...rest,
                        ...('x' in cur ? { x: cur.x } : {}),
                        ...('y' in cur ? { y: cur.y } : {}),
                      },
                    ];
                  }),
                ),
              }
            : imported;
        await writer.put(`${ROUTE[c.kind]}/${enc(c.id)}`, body);
      } else {
        // create, or a type change's create: the new Flow first, so a failure leaves the old one.
        await writer.post(ROUTE[c.kind], imported);
        await refresh(LIST[c.kind]);
      }
      // The Flow's id on the Homey, for its lock entry: a new Flow's is found by name (names are
      // unique per type in the files), as the answer to the create is not relied on.
      const named = state[LIST[c.kind]].filter((f) => f.name === c.name);
      const flowId = c.action === 'update' ? c.id : named.length === 1 ? idOf(named[0]) : undefined;
      if (c.action === 'replace') {
        const old = c.replaces;
        await writer.delete(`${ROUTE[old.kind]}/${enc(old.id)}`);
        state[LIST[old.kind]] = state[LIST[old.kind]].filter((f) => f.id !== old.id);
      }
      // The lock records the Flow's id and every card's uuid, a new card's too, once the write
      // succeeded. A standard Flow's entry is its id alone (its cards are a list, no uuids).
      if (c.kind === 'advancedflow')
        lockNow[c.file] = lockEntryAfter(
          c.entry,
          c.cardIds ?? new Map(),
          flowId,
        ) as unknown as Value;
      else if (flowId !== undefined) lockNow[c.file] = { id: flowId };
      if (c.oldLockPath && c.oldLockPath !== c.file && c.oldLockPath in lockNow)
        delete lockNow[c.oldLockPath];
      await writeLock(dir, lockNow);
      if (c.action === 'replace') {
        did(
          `replaced ${LABEL[c.replaces.kind]} ${c.name} by a ${LABEL[c.kind]} (created, then the old one deleted)`,
        );
      } else did(`${c.action === 'create' ? 'created' : 'updated'} ${LABEL[c.kind]} ${c.name}`);
    }

    // ---- deletes (only those the caller passed: --prune)
    for (const c of of('advancedflow', 'delete')) {
      await writer.delete(`manager/flow/advancedflow/${enc(c.id)}`);
      if (c.file in lockNow) {
        delete lockNow[c.file];
        await writeLock(dir, lockNow);
      }
      did(`deleted Advanced Flow ${c.name}`);
    }
    for (const c of of('flow', 'delete')) {
      await writer.delete(`manager/flow/flow/${enc(c.id)}`);
      if (c.file in lockNow) {
        delete lockNow[c.file];
        await writeLock(dir, lockNow);
      }
      did(`deleted standard Flow ${c.name}`);
    }
    // Scripts after the Flows: a Flow deleted above may have run one.
    for (const c of of('script', 'delete')) {
      await writer.delete(`${SCRIPT_ROUTE}/${enc(c.id)}`);
      did(`deleted script ${c.name}`);
    }
    if (of('folder', 'delete').length) {
      // Children first (the plan's order); each one checked empty again against the Homey as it is now.
      await refresh('folders');
      await refresh('advancedflows');
      await refresh('flows');
      for (const c of of('folder', 'delete')) {
        const flowsIn = [...state.advancedflows, ...state.flows].filter(
          (f) => (f.folder ?? null) === c.id,
        ).length;
        const subIn = state.folders.filter((f) => f.parent === c.id).length;
        if (flowsIn || subIn) {
          log(
            `warning: flow folder ${c.name} is not empty on the Homey (${flowsIn} Flow(s), ${subIn} subfolder(s)): kept`,
          );
          continue;
        }
        await writer.delete(`manager/flow/flowfolder/${enc(c.id)}`);
        state.folders = state.folders.filter((f) => f.id !== c.id);
        did(`deleted flow folder ${c.name}`);
      }
    }
    for (const c of of('alarm', 'delete')) {
      await writer.delete(`manager/alarms/alarm/${enc(c.id)}`);
      did(`deleted alarm ${c.name}`);
    }
    for (const c of of('group', 'delete')) {
      await writer.delete(`manager/devices/device/${enc(c.id)}`);
      state.devices = state.devices.filter((d) => d.id !== c.id);
      did(`deleted group ${c.name}`);
    }
    for (const c of of('device', 'delete')) {
      await writer.delete(`manager/devices/device/${enc(c.id)}`);
      did(`deleted device ${c.name}`);
    }
    for (const c of of('variable', 'delete')) {
      await writer.delete(`manager/logic/variable/${enc(c.id)}`);
      did(`deleted variable ${c.name}`);
    }
    for (const c of of('zone', 'delete')) {
      await writer.delete(`manager/zones/zone/${enc(c.id)}`);
      did(`deleted zone ${c.name}`);
    }
    // The ids filled in, also when no Flow was written.
    if (lockFilled) await writeLock(dir, lockNow);
  } catch (e) {
    throw withDone(e, done);
  }
  return done;
};
