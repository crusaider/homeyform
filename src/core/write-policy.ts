// The write client's list: every write apply may make, and nothing else. Checked before a request
// reaches the network:
// - the kinds apply manages: zones, Logic variables (create and delete -- never a value update,
//   values are runtime state), alarms, flow folders (create and delete -- no rename), Advanced
//   Flows, standard Flows;
// - devices only through a pair session of a virtual driver, and a PUT (zone, virtualClass --
//   never a name) or DELETE only of a device `isVirtualDevice` says is one. Paired hardware is
//   never renamed, moved, deleted or controlled: there is no route for a capability at all;
// - device groups only by their own routes: POST manager/devices/group {name, class, zoneId,
//   deviceIds}, PUT manager/devices/group/<id> {deviceIds} -- never a name -- and DELETE
//   manager/devices/device/<id>, each only for a device `isGroup` says is a group;
// - HomeyScript's scripts by the app's API: POST …/script {name, code}, PUT …/script/<id> {code}
//   -- never a name -- and DELETE …/script/<id>. No route that runs a script.
import { VIRTUAL_DRIVERS } from './drivers.js';
import { isRecord } from './json.js';
import { err, ok, type Result } from './result.js';
import { HOMEYSCRIPT_SCOPE, WRITE_SCOPE_BY_MANAGER } from './scopes.js';

export type Method = 'POST' | 'PUT' | 'DELETE';

const ID = '[^/]+';
const ROUTES: readonly (readonly [Method, RegExp])[] = [
  ['POST', /^manager\/zones\/zone$/],
  ['PUT', new RegExp(`^manager/zones/zone/${ID}$`)],
  ['DELETE', new RegExp(`^manager/zones/zone/${ID}$`)],
  ['POST', /^manager\/logic\/variable$/],
  ['DELETE', new RegExp(`^manager/logic/variable/${ID}$`)],
  ['POST', /^manager\/alarms\/alarm$/],
  ['PUT', new RegExp(`^manager/alarms/alarm/${ID}$`)],
  ['DELETE', new RegExp(`^manager/alarms/alarm/${ID}$`)],
  ['POST', /^manager\/flow\/flowfolder$/],
  ['DELETE', new RegExp(`^manager/flow/flowfolder/${ID}$`)],
  ['POST', /^manager\/flow\/advancedflow$/],
  ['PUT', new RegExp(`^manager/flow/advancedflow/${ID}$`)],
  ['DELETE', new RegExp(`^manager/flow/advancedflow/${ID}$`)],
  ['POST', /^manager\/flow\/flow$/],
  ['PUT', new RegExp(`^manager/flow/flow/${ID}$`)],
  ['DELETE', new RegExp(`^manager/flow/flow/${ID}$`)],
  ['POST', /^manager\/drivers\/pairsession$/],
  ['POST', new RegExp(`^manager/drivers/pairsession/${ID}/emit$`)],
  ['POST', new RegExp(`^manager/drivers/pairsession/${ID}/device$`)],
  ['DELETE', new RegExp(`^manager/drivers/pairsession/${ID}$`)],
  ['POST', /^manager\/devices\/group$/],
  ['PUT', new RegExp(`^manager/devices/group/(${ID})$`)],
  ['PUT', new RegExp(`^manager/devices/device/(${ID})$`)],
  ['DELETE', new RegExp(`^manager/devices/device/(${ID})$`)],
  ['POST', /^app\/com\.athom\.homeyscript\/script$/],
  ['PUT', new RegExp(`^app/com\\.athom\\.homeyscript/script/${ID}$`)],
  ['DELETE', new RegExp(`^app/com\\.athom\\.homeyscript/script/${ID}$`)],
];
const SCRIPTS = 'app/com.athom.homeyscript/script';
const DEVICE_PUT_FIELDS: ReadonlySet<string> = new Set(['zone', 'virtualClass']);
const GROUP_POST_FIELDS: ReadonlySet<string> = new Set(['name', 'class', 'zoneId', 'deviceIds']);

/** The message of a refused write. */
export const refusal = (method: string, path: string, why?: string): string =>
  `refused: ${method} /api/${path}${why ? ` -- ${why}` : ''}`;

const keysOf = (body: unknown): readonly string[] => (isRecord(body) ? Object.keys(body) : []);

/** Ok when the request is on the list and passes the device rules; else why not. */
export const checkWrite = (
  method: string,
  path: string,
  body: unknown,
  isVirtualDevice: (id: string) => boolean,
  isGroup: (id: string) => boolean = () => false,
): Result<void> => {
  const no = (why: string): Result<void> => err(refusal(method, path, why));
  const b = isRecord(body) ? body : undefined;
  if (!ROUTES.some(([m, re]) => m === method && re.test(path)))
    return no('not a write apply makes');
  if (path === 'manager/drivers/pairsession') {
    if (b?.type !== 'pair' || typeof b.driverId !== 'string' || !VIRTUAL_DRIVERS.has(b.driverId)) {
      return no(`only a pair session of a virtual driver (${[...VIRTUAL_DRIVERS].join(', ')})`);
    }
  }
  if (path.endsWith('/emit') && b?.event !== 'list_devices') return no('only list_devices');
  if (path === 'manager/devices/group') {
    const extra = keysOf(body).filter((k) => !GROUP_POST_FIELDS.has(k));
    if (extra.length) return no(`a group's ${extra.join(', ')} is not apply's to set`);
    if (!Array.isArray(b?.deviceIds)) return no('a group needs deviceIds');
  }
  const group = /^manager\/devices\/group\/([^/]+)$/.exec(path);
  if (group) {
    if (!isGroup(decodeURIComponent(group[1] ?? ''))) return no('not a device group');
    const keys = keysOf(body);
    if (keys.length !== 1 || keys[0] !== 'deviceIds' || !Array.isArray(b?.deviceIds)) {
      return no('a group update sends deviceIds only (never a name)');
    }
  }
  if (path.startsWith(SCRIPTS) && method !== 'DELETE') {
    const want = method === 'POST' ? ['code', 'name'] : ['code'];
    const keys = keysOf(body).toSorted();
    if (keys.join() !== want.join() || want.some((k) => typeof b?.[k] !== 'string')) {
      return no(
        `a script ${method === 'POST' ? 'create' : 'update'} sends ${want.join(' and ')} only`,
      );
    }
  }
  const device = /^manager\/devices\/device\/([^/]+)$/.exec(path);
  if (device) {
    const id = decodeURIComponent(device[1] ?? '');
    if (method === 'DELETE' && isGroup(id)) return ok(undefined);
    if (!isVirtualDevice(id)) {
      return no('not a virtual device of devices.yml: apply never touches paired hardware');
    }
    if (method === 'PUT') {
      const extra = keysOf(body).filter((k) => !DEVICE_PUT_FIELDS.has(k));
      if (extra.length) return no(`a device's ${extra.join(', ')} is not apply's to change`);
    }
  }
  return ok(undefined);
};

/** The API key scope a write to `path` needs (by its manager). */
export const scopeFor = (path: string): string =>
  path.startsWith('app/com.athom.homeyscript/')
    ? HOMEYSCRIPT_SCOPE
    : (WRITE_SCOPE_BY_MANAGER[/^manager\/([^/]+)\//.exec(path)?.[1] ?? ''] ?? '(unknown)');
