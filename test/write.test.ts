// The write client's list: paired hardware is never touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redactor } from '../src/core/redact.js';
import { checkWrite } from '../src/core/write-policy.js';
import { isHttpError } from '../src/shell/errors.js';
import { createWriteClient } from '../src/shell/write-client.js';
import { errorOf } from './support/helpers.js';

const SECRET = ['xyzzy', 'secret', 'välue', '0123456789'].join('-');
const notAllowed = (e: unknown): boolean => e instanceof Error && e.name === 'WriteNotAllowed';

test('the write client refuses any write to paired hardware before the network', async () => {
  const isVirtual = (id: string): boolean => id === 'virt';
  assert.ok(!checkWrite('PUT', 'manager/devices/device/paired', { zone: 'z' }, isVirtual).ok);
  assert.ok(!checkWrite('DELETE', 'manager/devices/device/paired', undefined, isVirtual).ok);
  assert.match(
    errorOf(checkWrite('PUT', 'manager/devices/device/virt', { name: 'New name' }, isVirtual)),
    /name is not apply's/,
  );
  assert.ok(
    !checkWrite('PUT', 'manager/devices/device/virt/capability/onoff', { value: true }, isVirtual)
      .ok,
  );
  assert.match(
    errorOf(
      checkWrite(
        'POST',
        'manager/drivers/pairsession',
        { type: 'pair', driverId: 'homey:app:com.example.rf:x' },
        isVirtual,
      ),
    ),
    /virtual driver/,
  );
  assert.match(
    errorOf(
      checkWrite('POST', 'manager/drivers/pairsession/p/emit', { event: 'add_device' }, isVirtual),
    ),
    /list_devices/,
  );
  assert.match(
    errorOf(checkWrite('PUT', 'manager/logic/variable/v', { value: 1 }, isVirtual)),
    /not a write apply makes/,
    'a value is never overwritten',
  );
  assert.ok(
    checkWrite(
      'PUT',
      'manager/devices/device/virt',
      { zone: 'z', virtualClass: 'light' },
      isVirtual,
    ).ok,
  );
  const calls: unknown[] = [];
  const w = createWriteClient({
    address: 'http://h',
    token: 't',
    fetch: (...a) => {
      calls.push(a);
      return Promise.resolve(new Response(''));
    },
    isVirtualDevice: isVirtual,
  });
  await assert.rejects(w.delete('manager/devices/device/paired'), notAllowed);
  assert.equal(calls.length, 0, 'nothing reached the network');
});

test('standard Flows: POST manager/flow/flow, PUT and DELETE manager/flow/flow/<id> -- nothing else of theirs', () => {
  const no = (): boolean => false;
  assert.ok(checkWrite('POST', 'manager/flow/flow', { name: 'x' }, no).ok);
  assert.ok(checkWrite('PUT', 'manager/flow/flow/abc', { name: 'x' }, no).ok);
  assert.ok(checkWrite('DELETE', 'manager/flow/flow/abc', undefined, no).ok);
  assert.ok(!checkWrite('POST', 'manager/flow/flow/abc/trigger', {}, no).ok, 'no run of a Flow');
  assert.ok(!checkWrite('PUT', 'manager/flow/flow', {}, no).ok);
  assert.ok(!checkWrite('POST', 'manager/flow/flow/abc', {}, no).ok);
});

test('a write answered 403 names the scope, never the body', async () => {
  const w = createWriteClient({
    address: 'http://h',
    token: 't',
    fetch: () => Promise.resolve(new Response('{}', { status: 403 })),
    isVirtualDevice: () => false,
  });
  await assert.rejects(
    w.post('manager/logic/variable', { name: 'x', type: 'string', value: SECRET }),
    (e: Error) =>
      isHttpError(e) &&
      e.status === 403 &&
      /the key may not do this: it needs the scope homey\.logic/.test(e.message) &&
      !e.message.includes(SECRET),
  );
});

test('createWriteClient needs the token', () => {
  assert.throws(
    () => createWriteClient({ address: 'http://h', token: '', isVirtualDevice: () => false }),
    /HOMEY_TOKEN/,
  );
});

test('redactor replaces every known value, longest first', () => {
  const r = redactor(['abcd', 'abcdefgh', 'xy']);
  assert.equal(r('1 abcdefgh 2 abcd 3 xy'), '1 <redacted> 2 <redacted> 3 xy');
});
