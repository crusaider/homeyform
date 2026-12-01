// Virtual devices and device groups of devices.yml. A virtual device is matched by zone path +
// name, created through a pair session, and only its virtualClass is ever updated. A group is
// matched the same way; its members are compared as a set, and changed by one PUT of the full list;
// its class and name are never changed. Paired hardware is never touched: an entry at its zone and
// name is an error.
import type { Context } from '../context.js';
import { GROUP_DRIVER, VIRTUAL_DRIVERS } from '../drivers.js';
import { byString, isRecord, str, values, type Obj, type Value } from '../json.js';
import type { RawDevice, RawLists } from '../raw.js';
import { show } from './diff.js';
import { notAList, PENDING, type Projected, type Step } from './step.js';
import type { DeviceChange, GroupChange } from './types.js';

export const planDevices = (
  file: Value,
  raw: RawLists,
  live: Context,
  projected: Projected,
): Step => {
  if (!Array.isArray(file)) return notAList('devices.yml', file, projected);
  const list = file as readonly Value[];
  const errors: string[] = [];
  const warnings: string[] = [];
  const changes: (DeviceChange | GroupChange)[] = [];
  const devices: RawDevice[] = [...projected.devices];
  const matched = new Set<string>();
  const seenRefs = new Set<string>();
  const groupEntries: Obj[] = [];
  const zoneOfLive = (d: RawDevice): string | undefined => {
    const p = live.zonePath(d.zone);
    if (!p.ok) errors.push(`Homey devices: ${p.error}`);
    return p.ok ? p.value : undefined;
  };
  const onHomey = (zone: string, name: string): readonly RawDevice[] =>
    values(raw.devices).filter((d) => d.name === name && zoneOfLive(d) === zone);

  for (const e of list) {
    const entry = isRecord(e) ? e : undefined;
    const label = `${str(entry?.zone)} / ${JSON.stringify(entry?.name)}`;
    if (!entry || typeof entry.name !== 'string' || typeof entry.zone !== 'string') {
      errors.push(`devices.yml: ${show(e)}: needs name and zone`);
      continue;
    }
    const { name, zone } = entry;
    if (seenRefs.has(`${zone}\u0000${name}`)) {
      errors.push(`devices.yml: ${label} twice`);
      continue;
    }
    seenRefs.add(`${zone}\u0000${name}`);
    if ('group' in entry) {
      if ('driver' in entry || 'class' in entry || 'virtualClass' in entry) {
        errors.push(
          `devices.yml: ${label}: a group has \`group: { class, members }\` and no driver, class or virtualClass of its own`,
        );
        continue;
      }
      groupEntries.push(entry);
      continue;
    }
    const driver = entry.driver;
    if (typeof driver !== 'string' || !VIRTUAL_DRIVERS.has(driver)) {
      errors.push(
        `devices.yml: ${label}: driver ${show(driver)} is not a virtual driver (${[...VIRTUAL_DRIVERS].join(', ')}); a group is \`group: { class, members }\``,
      );
      continue;
    }
    const virtualClass = typeof entry.virtualClass === 'string' ? entry.virtualClass : undefined;
    const hits = onHomey(zone, name);
    if (hits.length > 1) {
      errors.push(
        `devices.yml: ${label}: ambiguous (${hits.length} devices on the Homey share zone and name)`,
      );
      continue;
    }
    const [d] = hits;
    if (!d) {
      devices.push({
        id: `new:device:${zone}/${name}`,
        name,
        zone: `${PENDING}${zone}`,
        driverId: driver,
        ...(typeof entry.class === 'string' ? { class: entry.class } : {}),
        virtualClass: virtualClass ?? null,
      });
      changes.push({
        kind: 'device',
        action: 'create',
        file: 'devices.yml',
        name: `${zone} / ${name}`,
        zonePath: zone,
        deviceName: name,
        driver,
        virtualClass,
        lines: [
          `driver: ${driver}`,
          ...(virtualClass != null ? [`virtualClass: ${virtualClass}`] : []),
        ],
      });
      continue;
    }
    matched.add(d.id);
    if (d.driverId !== driver) {
      // A device of another driver at that zone and name is not apply's.
      const why =
        d.driverId === GROUP_DRIVER
          ? 'a group cannot become a virtual device in place: remove the group from devices.yml and apply --prune first'
          : 'apply never touches paired hardware';
      errors.push(
        `devices.yml: ${label}: the device on the Homey has driver ${str(d.driverId)}, not ${driver} -- ${why}`,
      );
      continue;
    }
    if (entry.class != null && entry.class !== d.class) {
      errors.push(
        `devices.yml: ${label}: class ${str(entry.class)} in the file, ${str(d.class)} on the Homey: a device's class is its driver's`,
      );
    }
    const want = virtualClass ?? null;
    const have = d.virtualClass ?? null;
    if (want !== have) {
      if (want == null) {
        warnings.push(
          `devices.yml: ${label}: virtualClass ${str(have)} on the Homey, none in the file -- remove it in the app (apply does not clear it)`,
        );
      } else {
        changes.push({
          kind: 'device',
          action: 'update',
          file: 'devices.yml',
          name: `${zone} / ${name}`,
          id: d.id,
          virtualClass: want,
          lines: [`virtualClass: ${show(have ?? undefined)} → ${show(want)}`],
        });
      }
    }
  }

  // A virtual device on the Homey that devices.yml lacks is a delete candidate: not a member a
  // group can name (an error, never a member about to be deleted).
  const isVirtual = (d: RawDevice): boolean =>
    d.driverId !== undefined && VIRTUAL_DRIVERS.has(d.driverId);
  const leavingVirtual = new Set(
    values(raw.devices)
      .filter((d) => isVirtual(d) && !matched.has(d.id))
      .map((d) => d.id),
  );
  const candidates = devices.filter((d) => leavingVirtual.has(d.id));
  const keptDevices = devices.filter((d) => !leavingVirtual.has(d.id));
  // Groups: members by name in the group's zone, against the Homey plus the virtual devices
  // created above. A member's class must be the group's, or its virtualClass (the Homey refuses
  // others).
  const zoneOf = (d: RawDevice): string | undefined =>
    d.zone.startsWith(PENDING) ? d.zone.slice(PENDING.length) : zoneOfLive(d);
  for (const e of groupEntries) {
    const zone = str(e.zone);
    const name = str(e.name);
    const label = `${zone} / ${JSON.stringify(name)}`;
    const g = e.group;
    if (
      !isRecord(g) ||
      typeof g.class !== 'string' ||
      !Array.isArray(g.members) ||
      (g.members as readonly Value[]).some((m) => typeof m !== 'string')
    ) {
      errors.push(
        `devices.yml: ${label}: group needs class (a string) and members (a list of device names)`,
      );
      continue;
    }
    const groupClass = g.class;
    const listed = g.members as readonly string[];
    const memberErrors: string[] = [];
    const dup = listed.filter((m, i) => listed.indexOf(m) !== i);
    if (dup.length)
      memberErrors.push(
        `member ${[...new Set(dup)].map((m) => JSON.stringify(m)).join(', ')} twice`,
      );
    const members: { readonly name: string; readonly id: string }[] = [];
    for (const m of new Set(listed)) {
      const named = keptDevices.filter((d) => d.name === m && d.driverId !== GROUP_DRIVER);
      const here = named.filter((d) => zoneOf(d) === zone);
      const [d] = here;
      if (here.length > 1)
        memberErrors.push(
          `member ${JSON.stringify(m)}: ambiguous (${here.length} devices in ${zone})`,
        );
      else if (d) {
        if (d.class !== groupClass && d.virtualClass !== groupClass) {
          memberErrors.push(
            `member ${JSON.stringify(m)}: class ${str(d.class)}${d.virtualClass ? `, virtualClass ${d.virtualClass}` : ''} -- a ${groupClass} group takes class ${groupClass} or virtualClass ${groupClass}`,
          );
        } else members.push({ name: m, id: d.id });
      } else if (named.length) {
        memberErrors.push(
          `member ${JSON.stringify(m)}: not in ${zone} but in ${[...new Set(named.map(zoneOf))].join(', ')} -- a group's members are in its zone`,
        );
      } else if (candidates.some((d) => d.name === m && zoneOf(d) === zone)) {
        memberErrors.push(
          `member ${JSON.stringify(m)}: a virtual device on the Homey that devices.yml lacks (a delete candidate) -- add it to devices.yml`,
        );
      } else memberErrors.push(`member ${JSON.stringify(m)}: not found`);
    }
    if (memberErrors.length) {
      for (const me of memberErrors) errors.push(`devices.yml: group ${label}: ${me}`);
      continue;
    }
    const hits = onHomey(zone, name);
    if (hits.length > 1) {
      errors.push(
        `devices.yml: group ${label}: ambiguous (${hits.length} devices on the Homey share zone and name)`,
      );
      continue;
    }
    const names = members.map((x) => x.name).toSorted(byString);
    const [d] = hits;
    if (!d) {
      devices.push({
        id: `new:device:${zone}/${name}`,
        name,
        zone: `${PENDING}${zone}`,
        driverId: GROUP_DRIVER,
        class: groupClass,
      });
      changes.push({
        kind: 'group',
        action: 'create',
        file: 'devices.yml',
        name: `${zone} / ${name}`,
        zonePath: zone,
        deviceName: name,
        groupClass,
        members: names,
        lines: [`class: ${groupClass}`, ...names.map((n) => `+ member ${n}`)],
      });
      continue;
    }
    matched.add(d.id);
    if (d.driverId !== GROUP_DRIVER) {
      // A kind change at the same zone and name is two steps, never one: the old device goes
      // first (by --prune, if it is a virtual device), then the group is created.
      const why =
        d.driverId !== undefined && VIRTUAL_DRIVERS.has(d.driverId)
          ? 'a virtual device cannot become a group in place: remove it from devices.yml and apply --prune first, then apply the group'
          : 'that is paired hardware, never touched by apply: give the group another name';
      errors.push(
        `devices.yml: group ${label}: the device on the Homey has driver ${str(d.driverId)} -- ${why}`,
      );
      continue;
    }
    if (d.class !== groupClass) {
      errors.push(
        `devices.yml: group ${label}: class ${groupClass} in the file, ${str(d.class)} on the Homey -- a group's class is set when it is created (delete it with --prune, then create it)`,
      );
      continue;
    }
    const have = new Map(
      (d.groupDeviceIds ?? []).map((id) => {
        const ref = live.deviceRef(id);
        if (!ref.ok) errors.push(`Homey group ${label}: ${ref.error}`);
        return [id, ref.ok ? ref.value.name : id] as const;
      }),
    );
    const want = new Set(members.map((x) => x.id));
    const added = members
      .filter((x) => !have.has(x.id))
      .map((x) => x.name)
      .toSorted(byString);
    const removed = [...have]
      .filter(([id]) => !want.has(id))
      .map(([, n]) => n)
      .toSorted(byString);
    if (added.length || removed.length) {
      changes.push({
        kind: 'group',
        action: 'update',
        file: 'devices.yml',
        name: `${zone} / ${name}`,
        id: d.id,
        zonePath: zone,
        members: names,
        lines: [...added.map((n) => `+ member ${n}`), ...removed.map((n) => `- member ${n}`)],
      });
    }
  }

  // Only virtual devices and groups can ever be delete candidates.
  const gone = new Set<string>();
  for (const d of values(raw.devices)) {
    if (matched.has(d.id)) continue;
    const isGroup = d.driverId === GROUP_DRIVER;
    if (!isGroup && !isVirtual(d)) continue;
    gone.add(d.id);
    const zone = zoneOfLive(d) ?? '?';
    changes.push({
      kind: isGroup ? 'group' : 'device',
      action: 'delete',
      file: 'devices.yml',
      name: `${zone} / ${d.name}`,
      id: d.id,
      lines: [],
    });
  }
  // A delete candidate is not something a Flow file can name (see plan-variables).
  return {
    changes,
    errors,
    warnings,
    projected: { ...projected, devices: devices.filter((d) => !gone.has(d.id)) },
  };
};
