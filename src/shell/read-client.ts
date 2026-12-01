// Reading the Homey over its local Web API. Read only, by construction: every request goes
// through readOnlyFetch, which refuses anything but a body-less GET before it reaches the network.
// plan and export never need more, so a key with write scopes cannot change the Homey through
// this client.
import { GROUP_DRIVER } from '../core/drivers.js';
import { isRecord, str, values, type Obj } from '../core/json.js';
import type { RawDevice, RawLists, RawScript, RawUser } from '../core/raw.js';
import { isExampleScript } from '../core/scripts.js';
import { httpError, isHttpError, namedError } from './errors.js';

export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** Wraps a fetch so that only GET (no body) passes. */
export const readOnlyFetch =
  (fetchImpl: Fetch = globalThis.fetch): Fetch =>
  (input, init = {}) => {
    const req = input instanceof Request ? input : undefined;
    const method = String(init.method ?? req?.method ?? 'GET').toUpperCase();
    const refused = (what: string): Error =>
      namedError('WriteRefused', `refused: ${what} -- the read client only reads (GET)`);
    if (method !== 'GET') throw refused(method);
    if (init.body != null || req?.body != null) throw refused(`${method} with a body`);
    return fetchImpl(input, { ...init, method: 'GET' });
  };

// What is read, and only those fields of a device and a user: a device's `data` and `settings`
// can hold radio codes, local keys and addresses, a user's an avatar and Athom id. The one
// exception: a device *group*'s `settings.deviceIds` (its members, nothing else), kept as
// `groupDeviceIds` -- only for a device of the group driver, never another device's settings.
export const ENDPOINTS = {
  zones: 'manager/zones/zone/',
  devices: 'manager/devices/device/',
  flows: 'manager/flow/flow/',
  advancedflows: 'manager/flow/advancedflow/',
  folders: 'manager/flow/flowfolder/',
  variables: 'manager/logic/variable/',
  alarms: 'manager/alarms/alarm/',
  users: 'manager/users/user/',
  scripts: 'app/com.athom.homeyscript/script/',
} as const;

export type Kind = keyof typeof ENDPOINTS;
export const KINDS = Object.keys(ENDPOINTS) as readonly Kind[];

const DEVICE_FIELDS = ['id', 'name', 'zone', 'class', 'virtualClass', 'driverId', 'driverUri'];
const USER_FIELDS = ['id', 'name'];
const pick = (o: Obj, fields: readonly string[]): Obj =>
  Object.fromEntries(fields.filter((f) => f in o).map((f) => [f, o[f]]));
const pickDevice = (d: Obj): RawDevice => {
  const out = pick(d, DEVICE_FIELDS) as RawDevice;
  if (d.driverId !== GROUP_DRIVER) return out;
  const ids = isRecord(d.settings) ? d.settings.deviceIds : undefined;
  return {
    ...out,
    groupDeviceIds: Array.isArray(ids) ? ids.filter((x) => typeof x === 'string') : [],
  };
};

export interface ReadClient {
  readonly get: (path: string) => Promise<unknown>;
}

export const createClient = ({
  address,
  token,
  fetch = globalThis.fetch,
  timeoutMs = 20000,
}: {
  readonly address: string;
  readonly token: string | undefined;
  readonly fetch?: Fetch;
  readonly timeoutMs?: number;
}): ReadClient => {
  if (!token) throw new Error('HOMEY_TOKEN is not set');
  const get = readOnlyFetch(fetch);
  const base = address.replace(/\/+$/, '');
  return {
    get: async (path) => {
      const res = await get(`${base}/api/${path}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw httpError('HttpError', `GET /api/${path}: HTTP ${res.status}`, res.status);
      return res.json();
    },
  };
};

type Listed = readonly Obj[] | Readonly<Record<string, Obj>> | null | undefined;

/**
 * The Homey's lists (the API's shapes are taken as they come: what is read is passed on, and the
 * core checks what it uses). HomeyScript's list has no code: one GET per script (none for an
 * example-* script).
 */
export const readAll = async (
  client: ReadClient,
  { kinds = KINDS }: { readonly kinds?: readonly Kind[] } = {},
): Promise<RawLists> => {
  const raw: Partial<Record<Kind, unknown>> = {};
  const skipped: string[] = [];
  for (const kind of KINDS.filter((k) => kinds.includes(k))) {
    try {
      raw[kind] = await client.get(ENDPOINTS[kind]);
    } catch (e) {
      // HomeyScript's API is an app's, and reading it takes more than a read-only key should
      // have (it can run scripts). A 403 there skips scripts -- export leaves scripts/ alone --
      // instead of failing the whole export. Any other kind, or any other error, stops it.
      if (kind === 'scripts' && isHttpError(e) && e.status === 403) {
        skipped.push('scripts');
        raw.scripts = null;
        continue;
      }
      throw e;
    }
  }
  const scripts =
    raw.scripts === undefined || raw.scripts === null
      ? raw.scripts
      : await readScripts(client, raw.scripts as Listed);
  return {
    ...(raw as RawLists),
    devices: values(raw.devices as Listed).map(pickDevice),
    users: values(raw.users as Listed).map((u) => pick(u, USER_FIELDS) as RawUser),
    ...(scripts !== undefined ? { scripts } : {}),
    skipped,
  };
};

const readScripts = async (client: ReadClient, list: Listed): Promise<readonly RawScript[]> => {
  const out: RawScript[] = [];
  for (const s of values(list)) {
    const name = str(s.name);
    const id = str(s.id);
    // Athom's example-* scripts are never exported or planned: no code is fetched, but they stay
    // in the list so a Flow card that runs one still resolves (@script(example-…)).
    if (isExampleScript(name)) {
      out.push({ id, name });
      continue;
    }
    const full = (await client.get(`${ENDPOINTS.scripts}${encodeURIComponent(id)}`)) as Obj;
    out.push({
      id,
      name: typeof full.name === 'string' ? full.name : name,
      code: full.code as string | undefined,
    });
  }
  return out;
};
