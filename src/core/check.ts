// `homeyform check`: one GET per kind plan reads, and what the answers mean for export, plan and
// apply. The shell makes the requests and turns each answer or error into a Probe; this module
// says what that means, as table rows, summary lines and whether export/plan would work.
//
// "Would work" mirrors readAll (src/shell/read-client.ts) exactly: every kind must be readable,
// except that a 403 on HomeyScript's scripts is skipped by export -- and by plan, unless the
// repository has script files or a Flow runs a script (`@script(…)`), where plan reports an
// error. Export and plan then get a line each: export works (it skips scripts), plan does not.
import { READ_KINDS, scopesFor, HOMEYSCRIPT_SCOPE, type ReadKind } from './scopes.js';
import { httpAddressOf } from './address.js';

/** A request's error as plain data: what the shell could read off it. */
export interface Failure {
  /** The HTTP status, when the Homey answered. */
  readonly status?: number | undefined;
  /** The error's name (`TypeError` for fetch's "fetch failed", `TimeoutError`, …). */
  readonly name: string;
  readonly message: string;
  /** The underlying error's code (fetch puts it on `cause`): `ECONNREFUSED`, a TLS code, … */
  readonly code?: string | undefined;
  /** The underlying error's message. */
  readonly detail?: string | undefined;
}

export type Probe =
  | { readonly kind: ReadKind; readonly outcome: 'ok' }
  /** 401 or 403. */
  | { readonly kind: ReadKind; readonly outcome: 'refused'; readonly status: number }
  /** Any other HTTP status. */
  | { readonly kind: ReadKind; readonly outcome: 'failed'; readonly status: number }
  /** No HTTP answer: refused connection, unknown host, TLS, timeout. */
  | {
      readonly kind: ReadKind;
      readonly outcome: 'unreachable';
      readonly reason: string;
      readonly tls: boolean;
      /** Not tried, because an earlier kind found the Homey unreachable. */
      readonly notTried: boolean;
    };

// Node's codes for a certificate it does not accept (measured on Node 22 and 24 with a
// self-signed certificate: TypeError "fetch failed", cause.code DEPTH_ZERO_SELF_SIGNED_CERT).
const TLS_CODE = /CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_(VERIFY|GET)/;

/** What one request's error means. */
export const probeOf = (kind: ReadKind, failure: Failure | undefined): Probe => {
  if (failure === undefined) return { kind, outcome: 'ok' };
  const { status } = failure;
  if (status !== undefined)
    return status === 401 || status === 403
      ? { kind, outcome: 'refused', status }
      : { kind, outcome: 'failed', status };
  const reason =
    failure.name === 'TimeoutError'
      ? 'no answer in time'
      : failure.code !== undefined
        ? `${failure.code}${failure.detail ? ` (${failure.detail})` : ''}`
        : (failure.detail ?? failure.message);
  const tls = TLS_CODE.test(failure.code ?? '') || /certificate/i.test(failure.detail ?? '');
  return { kind, outcome: 'unreachable', reason, tls, notTried: false };
};

/** The probes for the kinds not tried after `first` found the Homey unreachable. */
export const notTried = (kinds: readonly ReadKind[], first: Probe): readonly Probe[] =>
  first.outcome === 'unreachable' ? kinds.map((kind) => ({ ...first, kind, notTried: true })) : [];

export interface CheckReport {
  /** [kind, result] per kind, in the order checked. */
  readonly rows: readonly (readonly [string, string])[];
  /** Hints and notes, then the summary: export/plan (or export, then plan), and apply. */
  readonly lines: readonly string[];
  /** Would export and plan work with this address and key? (Plan needs all that export does.) */
  readonly ready: boolean;
  /** Would export work? It can while plan cannot: HomeyScript refused, in a repo that uses it. */
  readonly exportReady: boolean;
  /** HomeyScript answered 403: export skips scripts, and plan fails where a Flow runs one. */
  readonly scriptsRefused: boolean;
}

/** A probe that does not stop plan (export: as if the repository used no scripts). */
const tolerated = (p: Probe, usesScripts: boolean): boolean =>
  p.outcome === 'ok' ||
  (p.kind === 'scripts' && p.outcome === 'refused' && p.status === 403 && !usesScripts);

const resultText = (p: Probe, usesScripts: boolean, all401: boolean): string => {
  const scope = READ_KINDS[p.kind].scope.read;
  switch (p.outcome) {
    case 'ok':
      return 'OK';
    case 'refused':
      if (p.status === 401)
        return all401
          ? 'refused (401)'
          : `refused (401): the key was not accepted, or it needs ${scope}`;
      return tolerated(p, usesScripts)
        ? `refused (403): the key needs ${scope} (a note: only to use HomeyScript; export skips scripts)`
        : `refused (403): the key needs ${scope}`;
    case 'failed':
      return p.kind === 'scripts'
        ? `failed (HTTP ${p.status}): is the HomeyScript app installed?`
        : `failed (HTTP ${p.status})`;
    case 'unreachable':
      return p.notTried ? 'not tried: the Homey is not reachable' : `not reachable: ${p.reason}`;
  }
};

const unique = (xs: readonly string[]): readonly string[] => [...new Set(xs)];

/** Every request refused with 401: the key itself, not a scope. */
const everyOne401 = (probes: readonly Probe[]): boolean =>
  probes.length > 0 && probes.every((p) => p.outcome === 'refused' && p.status === 401);

export const ALL_401 =
  'The Homey did not accept the key (401 on every request): it is mistyped, deleted, or expired.';

/**
 * Where the key came from, when it was HOMEY_TOKEN: what to do about a key the Homey does not
 * accept. init can ask for another one; check can only be run again.
 */
export type KeyFromEnv = 'init' | 'check';

export const keyFromEnvAdvice = (from: KeyFromEnv): string =>
  from === 'init'
    ? 'It came from HOMEY_TOKEN in this shell: `unset HOMEY_TOKEN` and run again, or paste a new one.'
    : 'It came from HOMEY_TOKEN in this shell: set it to a new key (`read -rs HOMEY_TOKEN && export HOMEY_TOKEN`) and run check again.';

/**
 * What the probes mean.
 * @param address the address the probes used (for the https hint)
 * @param usesScripts the repository has script files or a Flow that runs a script
 */
export const checkReport = (
  probes: readonly Probe[],
  {
    address,
    usesScripts,
    keyFromEnv,
  }: {
    readonly address: string;
    readonly usesScripts: boolean;
    /** The key was HOMEY_TOKEN: said when the Homey accepts none of the requests. */
    readonly keyFromEnv?: KeyFromEnv | undefined;
  },
): CheckReport => {
  const all401 = everyOne401(probes);
  const rows = probes.map(
    (p) => [READ_KINDS[p.kind].label, resultText(p, usesScripts, all401)] as const,
  );
  const blocking = probes.filter((p) => !tolerated(p, usesScripts));
  const exportBlocking = probes.filter((p) => !tolerated(p, false));
  const ready = blocking.length === 0;
  const exportReady = exportBlocking.length === 0;
  const why = (stopping: readonly Probe[]): string => {
    // A key the Homey does not accept at all lacks no scope in particular.
    if (all401) return 'the key was not accepted';
    const missing = unique(
      stopping.flatMap((p) => (p.outcome === 'refused' ? [READ_KINDS[p.kind].scope.read] : [])),
    );
    const failed = stopping.flatMap((p) =>
      p.outcome === 'failed' ? [`${READ_KINDS[p.kind].label}: HTTP ${p.status}`] : [],
    );
    return [
      ...(stopping.some((p) => p.outcome === 'unreachable') ? ['the Homey is not reachable'] : []),
      ...(missing.length ? [`missing: ${missing.join(', ')}`] : []),
      ...failed,
    ].join('; ');
  };
  // One line while export and plan agree; a line each when only HomeyScript tells them apart.
  const summary =
    exportBlocking.length === blocking.length
      ? [ready ? 'export/plan: ready' : `export/plan: not ready (${why(blocking)})`]
      : [
          exportReady
            ? 'export: ready (it skips HomeyScript scripts)'
            : `export: not ready (${why(exportBlocking)})`,
          `plan: not ready (${why(blocking)})`,
        ];
  const tlsHint =
    /^https:/i.test(address) && probes.some((p) => p.outcome === 'unreachable' && p.tls)
      ? [
          `hint: the Homey's certificate is not valid for its IP address, and homeyform does not turn certificate checks off: use HOMEY_ADDRESS=${httpAddressOf(address)}`,
        ]
      : [];
  const notAccepted = all401
    ? [ALL_401, ...(keyFromEnv === undefined ? [] : [keyFromEnvAdvice(keyFromEnv)])]
    : [];
  const scriptsRefused = probes.some(
    (p) => p.kind === 'scripts' && p.outcome === 'refused' && p.status === 403,
  );
  const scriptsNote = scriptsRefused
    ? usesScripts
      ? [
          `note: this repository has HomeyScript scripts (script files or @script(…) in a Flow), and the key cannot read them: plan needs ${HOMEYSCRIPT_SCOPE}`,
        ]
      : [
          `note: the key cannot read HomeyScript scripts (${HOMEYSCRIPT_SCOPE}): fine unless you use HomeyScript; export then skips scripts`,
        ]
    : [];
  const writeScopes = scopesFor('write', { homeyScript: usesScripts });
  return {
    rows,
    lines: [
      ...tlsHint,
      ...notAccepted,
      ...scriptsNote,
      ...summary,
      `apply: cannot be checked without writing; it needs ${writeScopes.join(', ')}${usesScripts ? '' : `, and ${HOMEYSCRIPT_SCOPE} to manage HomeyScript scripts`}`,
    ],
    ready,
    exportReady,
    scriptsRefused,
  };
};

/** The report as text: a two-column table, then its lines. */
export const renderCheck = (report: CheckReport): readonly string[] => {
  const head = ['Kind', 'Result'] as const;
  const width = Math.max(head[0].length, ...report.rows.map(([k]) => k.length)) + 2;
  const line = ([k, r]: readonly [string, string]): string => `${k.padEnd(width)}${r}`;
  return [line(head), ...report.rows.map(line), '', ...report.lines];
};
