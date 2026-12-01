// `homeyform plan`, the pure part: the repository's files against the Homey's lists. Nothing here
// talks to a Homey or needs a secret's value.
//
// - Match by name within a kind: zone path, variable name, device zone path + name, alarm name,
//   script name (its file), Flow name + type. Only in the files: create; only on the Homey: a
//   delete candidate (executed only with --prune); both: compared.
// - Every reference in the selected files is resolved first, against the Homey's lists *plus*
//   what this plan creates (placeholder ids), so a Flow may use a variable or an alarm, or start a
//   Flow, the same apply creates. Anything unresolvable or ambiguous is one error listing every
//   problem.
// - Variable values and alarms' `enabled` are never changed: they are runtime state.
import { buildContext, type Context } from '../context.js';
import { fileName } from '../file-name.js';
import { scriptNameOf } from '../scripts.js';
import { values } from '../json.js';
import type { RawFlow, RawLists } from '../raw.js';
import type { Repo } from '../repo.js';
import { err, ok, type Result } from '../result.js';
import { planAlarms } from './plan-alarms.js';
import { planDevices } from './plan-devices.js';
import { planFlows, type FlowStep } from './plan-flows.js';
import { planFolders } from './plan-folders.js';
import { planScripts, scriptsRun } from './plan-scripts.js';
import { liveZonesByPath, planZones } from './plan-zones.js';
import { planVariables } from './plan-variables.js';
import { resolveFlows, resolveProjection } from './resolve-flows.js';
import { checkPaths, selector } from './selector.js';
import { unchanged, type Projected, type Step } from './step.js';
import type { Change, Plan } from './types.js';
import { deviceKey, flowUses, usedKind } from './references.js';

export interface PlanOptions {
  /** Files or directories relative to the repository's root; none: everything. */
  readonly paths?: readonly string[];
  /** A fresh card uuid, for a card the lock does not know (the shell passes randomUUID). */
  readonly mintId: () => string;
}

/**
 * The delete candidates a Flow still uses, kept: named in a Flow file outside the paths, or held by a Homey Flow this plan does not write from a file. A
 * Flow file among the paths that names one is an error: the object is on the Homey but not in its
 * file, so the reference cannot resolve (variables, alarms, devices and groups are not projected
 * once they are candidates).
 */
const keepUsed = (
  changes: readonly Change[],
  flowChanges: readonly Change[],
  repo: Repo,
  raw: RawLists,
  live: Context,
  sel: (rel: string) => boolean,
): { readonly changes: readonly Change[]; readonly errors: readonly string[] } => {
  const rewritten = new Set(
    flowChanges.flatMap((c) =>
      c.action === 'update' ? [c.id] : c.action === 'replace' ? [c.replaces.id] : [],
    ),
  );
  const homeyFlows: readonly RawFlow[] = [
    ...values(raw.advancedflows),
    ...values(raw.flows),
  ].filter((f) => !rewritten.has(f.id));
  const uses = flowUses(repo.flows ?? [], homeyFlows);
  const errors: string[] = [];
  const kept = changes.map((c): Change => {
    const kind = c.action === 'delete' && !c.blocked ? usedKind(c) : undefined;
    if (c.action !== 'delete' || kind === undefined) return c;
    const ref = kind === 'device' ? live.deviceRef(c.id) : undefined;
    const name = ref?.ok ? deviceKey(ref.value.zone, ref.value.name) : c.name;
    const files = uses.files(kind, name);
    if (kind !== 'script') {
      for (const path of files.filter(sel)) {
        errors.push(
          `${path}: uses ${c.kind} ${JSON.stringify(c.name)}, which is on the Homey but not in ${c.file} (a delete candidate) -- add it to ${c.file}, or remove the reference`,
        );
      }
    }
    const homey = uses.homey(c.id);
    const more = (n: number): string => (n > 1 ? ` and ${n - 1} more` : '');
    const blocked = files[0]
      ? `a Flow file uses it (${files[0]}${more(files.length)})`
      : homey[0]
        ? `the Homey's Flow ${JSON.stringify(homey[0])}${more(homey.length)} uses it, and no file rewrites it in this apply`
        : undefined;
    return blocked ? { ...c, blocked } : c;
  });
  return { changes: kept, errors };
};

/** flows.lock.yml missing while Advanced Flow files exist: every card would get a new uuid. */
const lockWarning = (repo: Repo): readonly string[] =>
  !repo.hasLock && (repo.flows ?? []).some((f) => f.type === 'advanced')
    ? [
        'flows.lock.yml is missing but there are Advanced Flow files: every card is new to plan, and apply would give each one a new uuid (restore flows.lock.yml from git, or export first)',
      ]
    : [];

/**
 * A folder directory or script file whose name export would not write: folders and scripts are
 * matched by path, so plan would create a second folder or script named after the file and offer
 * the Homey's for deletion. (0.2.0 kept `:*?"<>|` and names like CON; export renames them once.)
 */
const unexportedNames = (repo: Repo): readonly string[] => {
  const unchanged = (n: string): boolean => {
    const f = fileName(n);
    return f.ok && f.value === n;
  };
  const folders = [
    ...new Set((repo.flows ?? []).flatMap((f) => (f.folder ? [f.folder] : []))),
  ].filter((folder) => !folder.split('/').every(unchanged));
  const scripts = [...(repo.scripts?.keys() ?? [])].filter(
    (p) => !unchanged(scriptNameOf(repo.config.scriptsDir, p)),
  );
  return [...folders.map((f) => `flows/${f}/`), ...scripts].map(
    (p) =>
      `${p}: a name export no longer writes (it maps :*?"<>| and names like CON to _) -- run export first, or rename it`,
  );
};

export const computePlan = (repo: Repo, raw: RawLists, opts: PlanOptions): Result<Plan> => {
  const paths = opts.paths ?? [];
  const sel = selector(paths);
  const liveCtx = buildContext(raw);
  if (!liveCtx.ok) return err(liveCtx.error);
  const live = liveCtx.value;
  const checked = checkPaths(repo, raw, live, paths);
  if (!checked.ok) return checked;

  const start: Projected = {
    zones: values(raw.zones),
    devices: values(raw.devices),
    variables: values(raw.variables),
    flows: values(raw.flows),
    advancedflows: values(raw.advancedflows),
    folders: values(raw.folders),
    users: values(raw.users),
    alarms: values(raw.alarms),
    scripts: raw.scripts === null ? null : values(raw.scripts),
  };
  const liveZones = liveZonesByPath(raw, live);
  const zones =
    repo.zones != null && sel('zones.yml')
      ? planZones(repo.zones, raw, liveZones.byPath, start)
      : unchanged(start);
  const variables =
    repo.variables != null && sel('variables.yml')
      ? planVariables(repo.variables, raw, zones.projected)
      : unchanged(zones.projected);
  const devices =
    repo.devices != null && sel('devices.yml')
      ? planDevices(repo.devices, raw, live, variables.projected)
      : unchanged(variables.projected);
  const alarms =
    repo.alarms != null && sel('alarms.yml')
      ? planAlarms(repo.alarms, raw, devices.projected)
      : unchanged(devices.projected);
  const scripts =
    repo.scripts != null
      ? planScripts(
          repo.scripts,
          raw,
          repo.config.scriptsDir,
          sel,
          alarms.projected,
          scriptsRun((repo.flows ?? []).map((f) => f.file)),
        )
      : unchanged(alarms.projected);
  // Without flows/, Flows and flow folders are not managed: nothing created, nothing deleted.
  const flowsRepo = repo.flows ? { ...repo, flows: repo.flows } : undefined;
  const flows: FlowStep = flowsRepo
    ? planFlows(flowsRepo, raw, live, sel, scripts.projected, opts.mintId)
    : { ...unchanged(scripts.projected), matched: [], leaving: new Set(), fileByName: new Map() };
  const folders = flowsRepo
    ? planFolders(flowsRepo, raw, live, sel, flows.leaving, flows.projected)
    : unchanged(flows.projected);
  const projection = resolveProjection(folders.projected);
  const resolved = resolveFlows(
    flows.matched,
    raw,
    live,
    projection.projected,
    repo.config.secrets,
    flows.fileByName,
  );

  const steps: readonly Step[] = [zones, variables, devices, alarms, scripts, flows, folders];
  const used = keepUsed(
    steps.flatMap((s) => s.changes),
    resolved.changes,
    repo,
    raw,
    live,
    sel,
  );
  const errors = [
    ...unexportedNames(repo),
    ...liveZones.errors,
    ...steps.flatMap((s) => s.errors),
    ...projection.errors,
    ...resolved.errors,
    ...used.errors,
  ];
  if (errors.length) {
    return err(
      `${errors.length} problem(s) in the files, nothing compared further:\n${errors.map((e) => `  ${e}`).join('\n')}`,
    );
  }
  return ok({
    changes: [...used.changes, ...resolved.changes],
    warnings: [...lockWarning(repo), ...steps.flatMap((s) => s.warnings)],
    flowIds: new Map(flows.matched.flatMap((m) => (m.cur ? [[m.f.path, m.cur.id] as const] : []))),
  });
};
