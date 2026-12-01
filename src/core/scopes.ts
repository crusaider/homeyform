// The API key scopes homeyform needs, one table for every place that names them: `check` and
// `init` (what to tick, what a refusal means), the write client's refusals (write-policy.ts), and
// README.md's "API key" table, which a test compares with this one.
//
// Scopes are per manager, each with a `.readonly` variant (homey-api's specification). Two facts
// were measured on a Homey: HomeyScript's API takes the full `homey.app` even to
// read, and a key with only the write scopes cannot read users, so apply's key keeps
// `homey.user.readonly`.

/** One scope as my.homey.app offers it: its name in the app, and the ids per level. */
export interface ScopeRow {
  /** The scope's name in the app's list. */
  readonly app: string;
  /** What export and plan need. */
  readonly read: string;
  /** What apply needs (a full scope includes reading). */
  readonly write: string;
  /** Only to manage HomeyScript's scripts: not needed by a Homey without them. */
  readonly homeyScriptOnly: boolean;
}

const ZONES: ScopeRow = {
  app: 'Zones',
  read: 'homey.zone.readonly',
  write: 'homey.zone',
  homeyScriptOnly: false,
};
const DEVICES: ScopeRow = {
  app: 'Devices',
  read: 'homey.device.readonly',
  write: 'homey.device',
  homeyScriptOnly: false,
};
const FLOWS: ScopeRow = {
  app: 'Flows',
  read: 'homey.flow.readonly',
  write: 'homey.flow',
  homeyScriptOnly: false,
};
const LOGIC: ScopeRow = {
  app: 'Logic',
  read: 'homey.logic.readonly',
  write: 'homey.logic',
  homeyScriptOnly: false,
};
const ALARMS: ScopeRow = {
  app: 'Alarms',
  read: 'homey.alarm.readonly',
  write: 'homey.alarm',
  homeyScriptOnly: false,
};
const USERS: ScopeRow = {
  app: 'Users',
  read: 'homey.user.readonly',
  write: 'homey.user.readonly',
  homeyScriptOnly: false,
};
const APPS: ScopeRow = {
  app: 'Apps',
  read: 'homey.app',
  write: 'homey.app',
  homeyScriptOnly: true,
};

export const SCOPE_ROWS: readonly ScopeRow[] = [ZONES, DEVICES, FLOWS, LOGIC, ALARMS, USERS, APPS];

/** What plan reads, by the read client's names for them. */
export type ReadKind =
  | 'zones'
  | 'devices'
  | 'flows'
  | 'advancedflows'
  | 'folders'
  | 'variables'
  | 'alarms'
  | 'users'
  | 'scripts';

/** Each kind plan reads: how `check` names it, and the scope row its GET needs. */
export const READ_KINDS: Readonly<
  Record<ReadKind, { readonly label: string; readonly scope: ScopeRow }>
> = {
  zones: { label: 'Zones', scope: ZONES },
  devices: { label: 'Devices', scope: DEVICES },
  flows: { label: 'Flows', scope: FLOWS },
  advancedflows: { label: 'Advanced Flows', scope: FLOWS },
  folders: { label: 'Flow folders', scope: FLOWS },
  variables: { label: 'Logic variables', scope: LOGIC },
  alarms: { label: 'Alarms', scope: ALARMS },
  users: { label: 'Users', scope: USERS },
  scripts: { label: 'HomeyScript scripts', scope: APPS },
};

/** The scope a write needs, by the API's manager (`manager/<name>/…`). */
export const WRITE_SCOPE_BY_MANAGER: Readonly<Record<string, string>> = {
  zones: ZONES.write,
  logic: LOGIC.write,
  alarms: ALARMS.write,
  flow: FLOWS.write,
  devices: DEVICES.write,
  drivers: DEVICES.write,
};

/** HomeyScript's API is an app's: it takes the full apps scope. */
export const HOMEYSCRIPT_SCOPE = APPS.write;

/** The scope ids of one level, HomeyScript's left out unless asked for. */
export const scopesFor = (
  level: 'read' | 'write',
  { homeyScript }: { readonly homeyScript: boolean },
): readonly string[] =>
  SCOPE_ROWS.filter((r) => homeyScript || !r.homeyScriptOnly).map((r) => r[level]);

const pad = (s: string, n: number): string => s + ' '.repeat(Math.max(0, n - s.length));

/**
 * What to tick in my.homey.app, as `init` prints it: the read-only key for export and plan, what
 * apply adds, and HomeyScript's scope on its own.
 */
export const scopeInstructions = (): readonly string[] => {
  const base = SCOPE_ROWS.filter((r) => !r.homeyScriptOnly);
  const width = Math.max(...base.map((r) => r.app.length)) + 2;
  const level = (r: ScopeRow, l: 'read' | 'write'): string =>
    r[l].endsWith('.readonly') ? 'read-only' : 'full';
  return [
    'The API key: in the Homey web app (my.homey.app), Settings -> API keys -> New API key.',
    '',
    'For export and plan (a key that cannot write -- the safe start), tick:',
    ...base.map((r) => `  ${pad(r.app, width)}${pad(level(r, 'read'), 11)}${r.read}`),
    '',
    'For apply as well, tick the full scopes instead:',
    ...base.map((r) => `  ${pad(r.app, width)}${pad(level(r, 'write'), 11)}${r.write}`),
    '',
    `Only if you use HomeyScript: Apps, full (${HOMEYSCRIPT_SCOPE}). It is needed even to read`,
    'scripts (the Homey refuses the read-only Apps scope for them), and it also lets the key run',
    'scripts and manage apps. Without it, export skips scripts and plan reports script files and',
    'Flows that run a script as errors.',
  ];
};

/**
 * What init shows before it asks for the key: only what a first run needs -- where to make the
 * key, the read-only boxes, HomeyScript's one exception. The full table (apply's scopes, why
 * Apps is a caveat) is scopeInstructions, shown after the check and by `init --help`.
 */
export const firstKeyInstructions = (): readonly string[] => [
  '  In the Homey web app (my.homey.app): Settings -> API keys -> New API key.',
  `  Tick these, each read-only: ${SCOPE_ROWS.filter((r) => !r.homeyScriptOnly)
    .map((r) => r.app)
    .join(', ')}.`,
  '  Such a key can export and plan, and cannot change anything: the safe start.',
  `  Only if you use HomeyScript, also tick ${APPS.app}, full (${HOMEYSCRIPT_SCOPE}): HomeyScript needs it even to read.`,
  '  Copy the key; you will paste it next.',
  '  (apply needs more scopes, later: homeyform init --help, or the README, "API key".)',
];
