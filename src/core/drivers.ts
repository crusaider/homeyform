// The drivers devices.yml manages. Everything else is paired hardware, which the files only refer
// to by zone and name and which apply never touches.

export const VIRTUAL_DRIVERS: ReadonlySet<string> = new Set([
  'homey:virtualdrivervirtualsocket:driver',
  'homey:virtualdrivervirtualbutton:driver',
]);

/**
 * Homey's built-in device groups: a device whose settings.deviceIds lists its members. Not a
 * virtual driver above -- a group is made by POST manager/devices/group, never by a pair session.
 */
export const GROUP_DRIVER = 'homey:virtualdrivergroup:driver';

/** The devices devices.yml manages: virtual devices and groups. */
export const isManagedDriver = (driverId: string | undefined): boolean =>
  driverId !== undefined && (VIRTUAL_DRIVERS.has(driverId) || driverId === GROUP_DRIVER);
