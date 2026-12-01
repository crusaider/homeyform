// The read client is read only: anything but a body-less GET is refused before the network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isHttpError } from '../src/shell/errors.js';
import {
  createClient,
  ENDPOINTS,
  readAll,
  readOnlyFetch,
  type Fetch,
} from '../src/shell/read-client.js';

interface Call {
  readonly url: string;
  readonly method: string | undefined;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

const fakeFetch = (routes: Readonly<Record<string, unknown>>): Fetch & { calls: Call[] } => {
  const calls: Call[] = [];
  const fn = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push({
      url,
      method: init?.method,
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body,
    });
    const path = new URL(url).pathname.replace(/^\/api\//, '');
    if (!(path in routes)) return Promise.resolve(new Response('not found', { status: 404 }));
    return Promise.resolve(
      new Response(JSON.stringify(routes[path]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  };
  return Object.assign(fn, { calls });
};

const refused = (e: unknown): boolean => e instanceof Error && e.name === 'WriteRefused';

test('readOnlyFetch refuses every method but GET, and any body', async () => {
  const inner = fakeFetch({ x: {} });
  const get = readOnlyFetch(inner);
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'post', 'OPTIONS', 'HEAD']) {
    assert.throws(() => get('http://h/api/x', { method }), refused, method);
  }
  assert.throws(() => get(new Request('http://h/api/x', { method: 'DELETE' })), refused);
  assert.throws(() => get('http://h/api/x', { method: 'GET', body: '{}' }), refused);
  assert.equal(inner.calls.length, 0, 'nothing reached the network');
  const res = await get('http://h/api/x');
  assert.equal(res.status, 200);
  assert.deepEqual(
    inner.calls.map((c) => c.method),
    ['GET'],
  );
});

test('createClient needs a token and sends it only as a header', async () => {
  assert.throws(() => createClient({ address: 'http://h', token: '' }), /HOMEY_TOKEN/);
  const f = fakeFetch({ 'manager/zones/zone/': {} });
  await createClient({ address: 'http://h:4859/', token: 'T0K', fetch: f }).get(
    'manager/zones/zone/',
  );
  assert.equal(f.calls[0]?.url, 'http://h:4859/api/manager/zones/zone/');
  assert.equal(f.calls[0]?.headers.Authorization, 'Bearer T0K');
  assert.ok(!f.calls[0]?.url.includes('T0K'));
});

test('readAll: only GETs; device data/settings and user avatars never leave the client', async () => {
  const routes: Record<string, unknown> = Object.fromEntries(
    Object.values(ENDPOINTS).map((p) => [p, {}]),
  );
  routes['manager/devices/device/'] = {
    d1: {
      id: 'd1',
      name: 'Lamp',
      zone: 'z',
      class: 'socket',
      driverId: 'homey:app:com.example.rf:x',
      driverUri: 'homey:app:com.example.rf',
      virtualClass: 'light',
      data: { address: 'SECRET-CODE' },
      settings: { host: 'SECRET-HOST.example' },
      capabilitiesObj: {},
    },
    g1: {
      id: 'g1',
      name: 'Group',
      zone: 'z',
      class: 'light',
      driverId: 'homey:virtualdrivergroup:driver',
      driverUri: 'homey:manager:vdevice',
      settings: { deviceIds: ['d1'], other: 'SECRET-SETTING' },
      data: { id: 'SECRET-CODE' },
    },
  };
  routes['manager/users/user/'] = {
    u1: { id: 'u1', name: 'Test User', athomId: 'abc', avatar: 'https://example.invalid/a' },
  };
  routes['app/com.athom.homeyscript/script/'] = {
    e: { id: 'e', name: 'example-hello-world' },
    s: { id: 's', name: 'My Script' },
  };
  routes['app/com.athom.homeyscript/script/s'] = { id: 's', name: 'My Script', code: 'log(1)\n' };
  const f = fakeFetch(routes);
  const raw = await readAll(createClient({ address: 'http://h', token: 't', fetch: f }));
  assert.ok(f.calls.every((c) => c.method === 'GET' && c.body == null));
  assert.equal(
    f.calls.length,
    Object.keys(ENDPOINTS).length + 1,
    'one extra GET, for the one non-example script',
  );
  assert.deepEqual(
    raw.devices,
    [
      {
        id: 'd1',
        name: 'Lamp',
        zone: 'z',
        class: 'socket',
        virtualClass: 'light',
        driverId: 'homey:app:com.example.rf:x',
        driverUri: 'homey:app:com.example.rf',
      },
      {
        id: 'g1',
        name: 'Group',
        zone: 'z',
        class: 'light',
        driverId: 'homey:virtualdrivergroup:driver',
        driverUri: 'homey:manager:vdevice',
        groupDeviceIds: ['d1'],
      },
    ],
    'a group keeps its members (settings.deviceIds) and nothing else of its settings',
  );
  const text = JSON.stringify(raw);
  for (const secret of ['SECRET-SETTING', 'SECRET-HOST', 'SECRET-CODE'])
    assert.ok(!text.includes(secret), secret);
  assert.deepEqual(raw.users, [{ id: 'u1', name: 'Test User' }]);
  assert.deepEqual(
    raw.scripts,
    [
      { id: 'e', name: 'example-hello-world' },
      { id: 's', name: 'My Script', code: 'log(1)\n' },
    ],
    'an example script stays in the list (a card may run it), without its code',
  );
});

test('an HTTP error stops the read', async () => {
  await assert.rejects(
    readAll(createClient({ address: 'http://h', token: 't', fetch: fakeFetch({}) })),
    /HTTP 404/,
  );
});

test('a 403 on HomeyScript skips scripts; a 403 elsewhere stops the read', async () => {
  const routes = Object.fromEntries(Object.values(ENDPOINTS).map((p) => [p, {}]));
  const forbid =
    (blocked: string): Fetch =>
    (input, init) =>
      (input instanceof Request ? input.url : input.toString()).endsWith(blocked)
        ? Promise.resolve(new Response('{}', { status: 403 }))
        : fakeFetch(routes)(input, init);
  const raw = await readAll(
    createClient({
      address: 'http://h',
      token: 't',
      fetch: forbid('app/com.athom.homeyscript/script/'),
    }),
  );
  assert.equal(raw.scripts, null);
  assert.deepEqual(raw.skipped, ['scripts']);
  await assert.rejects(
    readAll(
      createClient({ address: 'http://h', token: 't', fetch: forbid('manager/users/user/') }),
    ),
    (e) => isHttpError(e) && e.status === 403,
  );
});
