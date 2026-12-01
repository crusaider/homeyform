// check's pure parts: the address, what an error means, and the verdict (src/core/address.ts,
// src/core/check.ts). The command itself, against the fake Homey, is in check-command.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normaliseAddress } from '../src/core/address.js';
import {
  ALL_401,
  checkReport,
  keyFromEnvAdvice,
  notTried,
  probeOf,
  renderCheck,
  type Probe,
} from '../src/core/check.js';
import type { ReadKind } from '../src/core/scopes.js';
import { errorOf, unwrap } from './support/helpers.js';

const ALL: readonly ReadKind[] = [
  'zones',
  'devices',
  'flows',
  'advancedflows',
  'folders',
  'variables',
  'alarms',
  'users',
  'scripts',
];
const allOk = (): Probe[] => ALL.map((kind) => ({ kind, outcome: 'ok' }));
const ADDRESS = 'http://192.0.2.10';

test('address: http is the default scheme, a trailing slash goes, the port stays', () => {
  assert.equal(unwrap(normaliseAddress(' 192.0.2.10 ')).address, 'http://192.0.2.10');
  assert.equal(unwrap(normaliseAddress('192.0.2.10:8080')).address, 'http://192.0.2.10:8080');
  assert.equal(unwrap(normaliseAddress('http://192.0.2.10/')).address, 'http://192.0.2.10');
  assert.equal(unwrap(normaliseAddress('HTTP://192.0.2.10:80')).address, 'http://192.0.2.10');
  assert.deepEqual(unwrap(normaliseAddress('http://192.0.2.10')).warnings, []);
});

test('address: https is accepted with a warning that names the http address', () => {
  const a = unwrap(normaliseAddress('https://192.0.2.10'));
  assert.equal(a.address, 'https://192.0.2.10');
  assert.match(a.warnings.join(), /certificate.*http:\/\/192\.0\.2\.10 /);
});

test('address: no path, no credentials, no other scheme, not empty', () => {
  assert.match(errorOf(normaliseAddress('http://192.0.2.10/api/')), /no path/);
  assert.match(errorOf(normaliseAddress('http://192.0.2.10/?x=1')), /no path/);
  assert.match(errorOf(normaliseAddress('http://u:p@192.0.2.10')), /user name or password/);
  assert.match(errorOf(normaliseAddress('ftp://192.0.2.10')), /http/);
  assert.match(errorOf(normaliseAddress('  ')), /IP address is shown/);
  assert.match(errorOf(normaliseAddress('http://')), /not an address/);
});

test('probeOf: 401/403 refused, other statuses failed, fetch errors unreachable', () => {
  assert.deepEqual(probeOf('zones', undefined), { kind: 'zones', outcome: 'ok' });
  assert.equal(
    probeOf('zones', { status: 403, name: 'HttpError', message: '' }).outcome,
    'refused',
  );
  assert.equal(
    probeOf('zones', { status: 401, name: 'HttpError', message: '' }).outcome,
    'refused',
  );
  assert.equal(probeOf('zones', { status: 500, name: 'HttpError', message: '' }).outcome, 'failed');
  // The shapes measured on Node 22 and 24.
  const tls = probeOf('zones', {
    name: 'TypeError',
    message: 'fetch failed',
    code: 'DEPTH_ZERO_SELF_SIGNED_CERT',
    detail: 'self-signed certificate',
  });
  assert.deepEqual(tls, {
    kind: 'zones',
    outcome: 'unreachable',
    reason: 'DEPTH_ZERO_SELF_SIGNED_CERT (self-signed certificate)',
    tls: true,
    notTried: false,
  });
  const altname = probeOf('zones', {
    name: 'TypeError',
    message: 'fetch failed',
    code: 'ERR_TLS_CERT_ALTNAME_INVALID',
  });
  assert.ok(altname.outcome === 'unreachable' && altname.tls);
  const refused = probeOf('zones', {
    name: 'TypeError',
    message: 'fetch failed',
    code: 'ECONNREFUSED',
    detail: 'connect ECONNREFUSED 192.0.2.10:80',
  });
  assert.ok(refused.outcome === 'unreachable' && !refused.tls);
  const timeout = probeOf('zones', { name: 'TimeoutError', message: 'aborted' });
  assert.ok(timeout.outcome === 'unreachable' && timeout.reason === 'no answer in time');
});

test('check: all readable is ready, exit-worthy; apply is never claimed', () => {
  const r = checkReport(allOk(), { address: ADDRESS, usesScripts: false });
  assert.ok(r.ready && r.exportReady);
  assert.equal(r.rows.length, 9);
  assert.ok(r.rows.every(([, v]) => v === 'OK'));
  assert.ok(r.lines.includes('export/plan: ready'));
  assert.match(
    r.lines.at(-1) ?? '',
    /^apply: cannot be checked without writing; it needs homey\.zone, /,
  );
  assert.match(r.lines.at(-1) ?? '', /homey\.user\.readonly/);
});

test('check: HomeyScript refused is a note, not a failure, unless the repository uses scripts', () => {
  const probes = allOk().map((p): Probe =>
    p.kind === 'scripts' ? { kind: 'scripts', outcome: 'refused', status: 403 } : p,
  );
  const free = checkReport(probes, { address: ADDRESS, usesScripts: false });
  assert.ok(free.ready);
  assert.match(free.rows.at(-1)?.[1] ?? '', /refused \(403\): the key needs homey\.app \(a note/);
  assert.ok(free.lines.some((l) => l.startsWith('note: the key cannot read HomeyScript')));
  assert.ok(free.exportReady);
  assert.ok(free.lines.includes('export/plan: ready'));
  // A repository that uses scripts: export still works (it skips them), plan does not.
  const used = checkReport(probes, { address: ADDRESS, usesScripts: true });
  assert.ok(!used.ready);
  assert.ok(used.exportReady);
  assert.ok(used.lines.includes('export: ready (it skips HomeyScript scripts)'));
  assert.ok(used.lines.includes('plan: not ready (missing: homey.app)'));
  assert.ok(!used.lines.some((l) => l.startsWith('export/plan:')));
});

test('check: HomeyScript refused besides another kind -- export lacks the other scope only', () => {
  const probes = allOk().map((p): Probe =>
    p.kind === 'scripts' || p.kind === 'zones'
      ? { kind: p.kind, outcome: 'refused', status: 403 }
      : p,
  );
  const used = checkReport(probes, { address: ADDRESS, usesScripts: true });
  assert.ok(!used.ready && !used.exportReady);
  assert.ok(used.lines.includes('export: not ready (missing: homey.zone.readonly)'));
  assert.ok(used.lines.includes('plan: not ready (missing: homey.zone.readonly, homey.app)'));
  // Without scripts in the repository the two agree again: one line.
  const free = checkReport(probes, { address: ADDRESS, usesScripts: false });
  assert.ok(free.lines.includes('export/plan: not ready (missing: homey.zone.readonly)'));
});

test('check: a scripts answer other than 403 stops export (as readAll does)', () => {
  const probes = allOk().map((p): Probe =>
    p.kind === 'scripts' ? { kind: 'scripts', outcome: 'failed', status: 404 } : p,
  );
  const r = checkReport(probes, { address: ADDRESS, usesScripts: false });
  assert.ok(!r.ready);
  assert.match(r.rows.at(-1)?.[1] ?? '', /HTTP 404.*HomeyScript app installed/);
  assert.ok(r.lines.includes('export/plan: not ready (HomeyScript scripts: HTTP 404)'));
});

test('check: refused kinds name their read scopes once each', () => {
  const probes = allOk().map((p): Probe =>
    ['flows', 'advancedflows', 'zones'].includes(p.kind)
      ? { kind: p.kind, outcome: 'refused', status: 403 }
      : p,
  );
  const r = checkReport(probes, { address: ADDRESS, usesScripts: false });
  assert.ok(!r.ready);
  assert.ok(
    r.lines.includes('export/plan: not ready (missing: homey.zone.readonly, homey.flow.readonly)'),
  );
});

test('check: every request 401 is one line about the key, not a scope per row', () => {
  const probes = ALL.map((kind): Probe => ({ kind, outcome: 'refused', status: 401 }));
  const r = checkReport(probes, { address: ADDRESS, usesScripts: false });
  assert.ok(!r.ready);
  assert.ok(r.rows.every(([, v]) => v === 'refused (401)'));
  assert.ok(r.lines.includes(ALL_401));
  assert.ok(r.lines.includes('export/plan: not ready (the key was not accepted)'));
  assert.ok(!r.lines.some((l) => /HOMEY_TOKEN|missing:/.test(l)));
  // From HOMEY_TOKEN: init can ask for another key, check can only be run again.
  const init = checkReport(probes, { address: ADDRESS, usesScripts: false, keyFromEnv: 'init' });
  assert.ok(init.lines.includes(keyFromEnvAdvice('init')));
  assert.match(keyFromEnvAdvice('init'), /`unset HOMEY_TOKEN` and run again, or paste a new one/);
  const check = checkReport(probes, { address: ADDRESS, usesScripts: false, keyFromEnv: 'check' });
  assert.ok(check.lines.includes(keyFromEnvAdvice('check')));
  assert.match(keyFromEnvAdvice('check'), /run check again/);
});

test('check: 401 and 403 mixed keep the detail per row', () => {
  const probes = allOk().map((p): Probe =>
    p.kind === 'zones'
      ? { kind: p.kind, outcome: 'refused', status: 401 }
      : p.kind === 'flows'
        ? { kind: p.kind, outcome: 'refused', status: 403 }
        : p,
  );
  const r = checkReport(probes, { address: ADDRESS, usesScripts: false, keyFromEnv: 'init' });
  assert.equal(
    r.rows[0]?.[1],
    'refused (401): the key was not accepted, or it needs homey.zone.readonly',
  );
  assert.equal(r.rows[2]?.[1], 'refused (403): the key needs homey.flow.readonly');
  assert.ok(!r.lines.includes(ALL_401));
  assert.ok(!r.lines.some((l) => l.includes('HOMEY_TOKEN')));
  assert.ok(
    r.lines.includes('export/plan: not ready (missing: homey.zone.readonly, homey.flow.readonly)'),
  );
});

test('check: unreachable over https with a certificate error hints at http://<ip>', () => {
  const first = probeOf('zones', {
    name: 'TypeError',
    message: 'fetch failed',
    code: 'DEPTH_ZERO_SELF_SIGNED_CERT',
  });
  const probes = [first, ...notTried(ALL.slice(1), first)];
  const r = checkReport(probes, { address: 'https://192.0.2.10', usesScripts: false });
  assert.ok(!r.ready);
  assert.equal(r.rows[1]?.[1], 'not tried: the Homey is not reachable');
  assert.ok(r.lines.some((l) => l.endsWith('use HOMEY_ADDRESS=http://192.0.2.10')));
  assert.ok(r.lines.includes('export/plan: not ready (the Homey is not reachable)'));
  // Over http, a refused connection gets no certificate hint.
  const plain = checkReport(
    [probeOf('zones', { name: 'TypeError', message: 'fetch failed', code: 'ECONNREFUSED' })],
    { address: ADDRESS, usesScripts: false },
  );
  assert.ok(!plain.lines.some((l) => l.startsWith('hint:')));
});

test('renderCheck: a table with a header, then the lines', () => {
  const text = renderCheck(checkReport(allOk(), { address: ADDRESS, usesScripts: false }));
  assert.match(text[0] ?? '', /^Kind +Result$/);
  assert.match(text[1] ?? '', /^Zones +OK$/);
  assert.ok(text.includes('export/plan: ready'));
});
