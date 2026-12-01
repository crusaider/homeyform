// An in-memory Homey for plan/apply tests: answers the read client's GETs and the write client's
// writes, and records every request in order ({ method, path, body }). Ids it hands out are made
// up; a virtual device's pair data is a made-up id (no hardware, no code).
import { ENDPOINTS, type Fetch, type Kind } from '../../src/shell/read-client.js';

type Rec = Record<string, unknown>;
type Store = Record<Kind, Record<string, Rec>>;

export interface Request {
  readonly method: string;
  readonly path: string;
  readonly body: Rec | undefined;
  readonly url: string;
  readonly headers: Record<string, string>;
}

export interface FakeHomey {
  readonly fetch: Fetch;
  readonly requests: Request[];
  readonly store: Store;
  readonly writes: () => readonly Request[];
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v ?? {})) as T;

/** @param lists zones, devices, variables, flows, advancedflows, folders, alarms, users, scripts */
export const fakeHomey = (
  lists: Partial<Record<Kind, unknown>>,
  opts: {
    readonly forbid?: (method: string, path: string) => boolean;
    /** Every request answered 401, as for a key the Homey does not know. */
    readonly rejectKey?: boolean;
  } = {},
): FakeHomey => {
  const store = Object.fromEntries(
    (Object.keys(ENDPOINTS) as Kind[]).map((kind) => {
      const l = lists[kind];
      const asObject = Array.isArray(l)
        ? Object.fromEntries((l as Rec[]).map((x) => [String(x.id), x]))
        : l;
      return [kind, clone(asObject ?? {}) as Record<string, Rec>];
    }),
  ) as Store;
  const counter = { n: 0 };
  const newId = (): string => `f0000000-0000-4000-8000-${String(++counter.n).padStart(12, '0')}`;
  const requests: Request[] = [];
  const sessions = new Map<string, string>();
  const json = (v: unknown, status = 200): Response =>
    new Response(v === undefined ? '' : JSON.stringify(v), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  const KIND_BY_PATH: Readonly<Record<string, Kind>> = {
    'manager/zones/zone': 'zones',
    'manager/logic/variable': 'variables',
    'manager/alarms/alarm': 'alarms',
    'manager/flow/advancedflow': 'advancedflows',
    'manager/flow/flow': 'flows',
    'manager/devices/device': 'devices',
    'manager/flow/flowfolder': 'folders',
  };

  const handle = (method: string, path: string, body: Rec | undefined): Response => {
    const script = /^app\/com\.athom\.homeyscript\/script\/?([^/]*)$/.exec(path);
    if (method === 'GET' && script) {
      // Like HomeyScript: the list without code, one script (with its code) by id.
      const sid = script[1];
      if (!sid) {
        return json(
          Object.fromEntries(
            Object.entries(store.scripts).map(([k, { code: _code, ...rest }]) => [k, rest]),
          ),
        );
      }
      const one = store.scripts[sid];
      return one ? json(one) : json({ error: 'not found' }, 404);
    }
    if (script) {
      // HomeyScript's writes as homeyform sends them (measured on a Homey: create, update, delete).
      const sid = script[1];
      if (method === 'POST' && !sid) {
        const nid = newId();
        store.scripts[nid] = { id: nid, name: body?.name, code: body?.code, version: 1 };
        return json(store.scripts[nid]);
      }
      const one = sid ? store.scripts[sid] : undefined;
      if (!sid || !one) return json({ error: 'not found' }, 404);
      if (method === 'PUT') {
        store.scripts[sid] = { ...one, ...body, version: Number(one.version ?? 0) + 1 };
        return json(store.scripts[sid]);
      }
      if (method === 'DELETE') {
        delete store.scripts[sid];
        return json(undefined);
      }
    }
    if (method === 'GET') {
      const kind = (Object.keys(ENDPOINTS) as Kind[]).find(
        (k) => ENDPOINTS[k] === path || ENDPOINTS[k] === `${path}/`,
      );
      return kind ? json(store[kind]) : json({ error: 'not found' }, 404);
    }
    const pair = /^manager\/drivers\/pairsession(?:\/([^/]+)(?:\/(emit|device))?)?$/.exec(path);
    if (pair) {
      const [, sid, sub] = pair;
      if (method === 'POST' && !sid) {
        const id = `ps-${++counter.n}`;
        sessions.set(id, String(body?.driverId));
        return json({ id, type: body?.type, driverId: body?.driverId });
      }
      if (!sid || !sessions.has(sid)) return json({ error: 'no session' }, 404);
      if (method === 'POST' && sub === 'emit')
        return json([{ name: 'Virtual socket', data: { id: `virtual-${counter.n}` } }]);
      if (method === 'POST' && sub === 'device') {
        const id = newId();
        const root = Object.values(store.zones).find((z) => z.parent == null);
        store.devices[id] = {
          id,
          name: body?.name,
          zone: root?.id,
          class: 'socket',
          driverId: sessions.get(sid),
          driverUri: 'homey:virtualdrivervirtualsocket',
          virtualClass: null,
        };
        return json(store.devices[id]);
      }
      if (method === 'DELETE' && !sub) {
        sessions.delete(sid);
        return json(undefined);
      }
    }
    const group = /^manager\/devices\/group(?:\/([^/]+))?$/.exec(path);
    if (group) {
      // Homey's device groups: a device of the group driver, its members in settings.deviceIds.
      // Like the Homey, members must exist and be in the group's zone (else 400).
      const [, gid] = group;
      const ids = (body?.deviceIds ?? []) as string[];
      const zoneOk = (zone: unknown): boolean =>
        ids.every((id) => store.devices[id]?.zone === zone);
      if (method === 'POST' && !gid) {
        if (!zoneOk(body?.zoneId)) return json({ error: 'members must be in the group zone' }, 400);
        const id = newId();
        store.devices[id] = {
          id,
          name: body?.name,
          zone: body?.zoneId,
          class: body?.class,
          driverId: 'homey:virtualdrivergroup:driver',
          driverUri: 'homey:manager:vdevice',
          virtualClass: null,
          settings: { deviceIds: [...ids] },
        };
        return json(store.devices[id]);
      }
      const g = gid ? store.devices[gid] : undefined;
      if (method === 'PUT' && g?.driverId === 'homey:virtualdrivergroup:driver') {
        if (!zoneOk(g.zone)) return json({ error: 'members must be in the group zone' }, 400);
        g.settings = { ...(g.settings as Rec), deviceIds: [...ids] };
        return json(g);
      }
      return json({ error: 'not found' }, 404);
    }
    const m = /^(manager\/[a-z]+\/[a-z]+)(?:\/([^/]+))?$/.exec(path);
    const kind = m ? KIND_BY_PATH[m[1] ?? ''] : undefined;
    if (!m || !kind) return json({ error: 'not found' }, 404);
    const id = m[2];
    if (method === 'POST' && !id && kind !== 'devices') {
      const nid = newId();
      store[kind][nid] =
        kind === 'folders' ? { parent: null, ...body, id: nid } : { ...body, id: nid };
      return json(store[kind][nid]);
    }
    if (!id || !(id in store[kind])) return json({ error: 'not found' }, 404);
    if (method === 'PUT') {
      store[kind][id] =
        kind === 'advancedflows' || kind === 'flows'
          ? { ...body, id }
          : { ...store[kind][id], ...body, id };
      return json(store[kind][id]);
    }
    if (method === 'DELETE') {
      // The fake's own store, keyed by id: a delete is what the Homey would do.

      delete store[kind][id];
      return json(undefined);
    }
    return json({ error: 'not found' }, 404);
  };

  const fetch: Fetch = (input, init = {}) => {
    const url = input instanceof Request ? input.url : input.toString();
    const method = String(init.method ?? 'GET').toUpperCase();
    const path = decodeURI(new URL(url).pathname.replace(/^\/api\//, ''));
    const body = init.body == null ? undefined : (JSON.parse(String(init.body as string)) as Rec);
    requests.push({
      method,
      path,
      body,
      url,
      headers: (init.headers ?? {}) as Record<string, string>,
    });
    if (opts.rejectKey) return Promise.resolve(json({ error: 'Invalid token' }, 401));
    if (opts.forbid?.(method, path)) return Promise.resolve(json({ error: 'Missing Scopes' }, 403));
    return Promise.resolve(handle(method, path, body));
  };
  return { fetch, requests, store, writes: () => requests.filter((r) => r.method !== 'GET') };
};
