// Devices: devices.yml (virtual devices and groups, which are configuration) and devices.lock.yml
// (every device: zone path + name -> id). Paired hardware is never written by apply.
import type { Context } from './context.js';
import { GROUP_DRIVER, isManagedDriver } from './drivers.js';
import { byString, values, type Obj, type Value, str } from './json.js';
import type { ListOf, RawDevice } from './raw.js';
import { andThen, err, map, ok, traverse, type Result } from './result.js';

interface Row {
  readonly d: RawDevice;
  readonly zone: string;
}

const deviceRows = (rawDevices: ListOf<RawDevice>, ctx: Context): Result<readonly Row[]> =>
  map(
    traverse(values(rawDevices), (d) => map(ctx.zonePath(d.zone), (zone) => ({ d, zone }))),
    (rows) =>
      rows.toSorted(
        (a, b) =>
          byString(a.zone, b.zone) || byString(a.d.name, b.d.name) || byString(a.d.id, b.d.id),
      ),
  );

/**
 * A group's members, ids -> names. Members are in the group's zone (the Homey's rule, and the
 * files name them by name in that zone): a member that is gone or elsewhere is an error.
 */
export const groupMemberNames = (
  group: RawDevice,
  zone: string,
  ctx: Context,
): Result<readonly string[]> => {
  const ids: unknown = group.groupDeviceIds ?? [];
  if (!Array.isArray(ids)) {
    return err(`group ${zone} / ${JSON.stringify(group.name)}: deviceIds is not a list`);
  }
  return map(
    traverse(ids as readonly string[], (id) =>
      andThen(ctx.deviceRef(id), (ref) =>
        ref.zone !== zone
          ? err(
              `group ${zone} / ${JSON.stringify(group.name)}: member ${JSON.stringify(ref.name)} is in ${ref.zone}, not in the group's zone`,
            )
          : ok(ref.name),
      ),
    ),
    (names) => names.toSorted(byString),
  );
};

/** devices.yml: the virtual devices and the groups. */
export const exportDevices = (
  rawDevices: ListOf<RawDevice>,
  ctx: Context,
): Result<readonly Obj[]> =>
  andThen(deviceRows(rawDevices, ctx), (rows) =>
    traverse(
      rows.filter(({ d }) => isManagedDriver(d.driverId)),
      ({ d, zone }) =>
        // A managed device that shares zone and name with another is an error.
        andThen(ctx.deviceRef(d.id), (): Result<Obj> => {
          if (d.driverId === GROUP_DRIVER) {
            return map(groupMemberNames(d, zone, ctx), (members) => ({
              name: d.name,
              zone,
              group: { class: d.class ?? null, members },
            }));
          }
          return ok({
            name: d.name,
            zone,
            driver: d.driverId ?? null,
            class: d.class ?? null,
            ...(d.virtualClass != null ? { virtualClass: d.virtualClass } : {}),
          });
        }),
    ),
  );

/** devices.lock.yml: every device, zone path + name -> id, class, driver. */
export const exportDevicesLock = (
  rawDevices: ListOf<RawDevice>,
  ctx: Context,
): Result<readonly Obj[]> =>
  map(deviceRows(rawDevices, ctx), (rows) =>
    rows.map(({ d, zone }) => ({
      zone,
      name: d.name,
      id: d.id,
      class: d.class ?? null,
      driver: d.driverId ?? null,
      ...(d.virtualClass != null ? { virtualClass: d.virtualClass } : {}),
    })),
  );

/** The inverse of devices.yml: what apply would create. */
export const importDevices = (list: Value, ctx: Context): Result<readonly Obj[]> =>
  traverse(Array.isArray(list) ? (list as readonly Obj[]) : [], (v): Result<Obj> => {
    const zonePath = str(v.zone);
    const group = v.group as Obj | undefined;
    if (group) {
      const members = Array.isArray(group.members) ? (group.members as readonly string[]) : [];
      return andThen(ctx.zoneId(zonePath), (zone) =>
        map(
          traverse(members, (name) => ctx.deviceId({ zone: zonePath, name })),
          (groupDeviceIds) => ({
            name: v.name,
            zone,
            driverId: GROUP_DRIVER,
            class: group.class,
            groupDeviceIds,
          }),
        ),
      );
    }
    return map(ctx.zoneId(zonePath), (zone) => ({
      name: v.name,
      zone,
      driverId: v.driver,
      class: v.class,
      ...('virtualClass' in v ? { virtualClass: v.virtualClass } : {}),
    }));
  });
