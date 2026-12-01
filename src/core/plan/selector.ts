// The paths a plan is limited to (relative to the repository's root): files or directories.
import type { Context } from '../context.js';
import { flowPath } from '../flow-path.js';
import { values } from '../json.js';
import type { RawLists } from '../raw.js';
import type { Repo } from '../repo.js';
import { err, ok, type Result } from '../result.js';
import { isExampleScript, scriptPath } from '../scripts.js';

/** paths -> does a file fall inside them? None given: everything. */
export const selector = (paths: readonly string[] = []): ((rel: string) => boolean) => {
  const norm = paths.map((p) => p.replace(/^\.\//, '').replace(/\/+$/, '')).filter((p) => p !== '');
  if (!norm.length || norm.includes('.')) return () => true;
  return (rel) => norm.some((p) => rel === p || rel.startsWith(`${p}/`));
};

/**
 * A path that selects nothing is an error, not "no changes": a typo, or a path given relative to
 * the wrong directory, must not pass as an all-clear. A path counts when it holds a file plan
 * reads, or the file a Flow on the Homey would have (so "delete the file, then apply <it>
 * --prune" works).
 */
export const checkPaths = (
  repo: Repo,
  raw: RawLists,
  ctx: Context,
  paths: readonly string[],
): Result<void> => {
  if (!paths.length) return ok(undefined);
  const kindFiles = (['zones', 'variables', 'devices', 'alarms'] as const)
    .filter((k) => repo[k] != null)
    .map((k) => `${k}.yml`);
  // A folder or Flow whose path cannot be made is reported where it is compared.
  const folderFiles = values(raw.folders).flatMap((fo) => {
    const p = ctx.folderPath(fo.id);
    return p.ok ? [`flows/${p.value}`] : [];
  });
  const flowFiles = [
    ...values(raw.advancedflows).map((f) => [f, 'advancedflow'] as const),
    ...values(raw.flows).map((f) => [f, 'flow'] as const),
  ].flatMap(([f, kind]) => {
    const folder = ctx.folderPath(f.folder ?? null);
    const p = folder.ok ? flowPath(folder.value, f.name, kind) : folder;
    return p.ok ? [p.value] : [];
  });
  // Scripts count only when they are managed (the scripts directory exists).
  const scriptFiles = [
    ...(repo.scripts?.keys() ?? []),
    ...values(repo.scripts ? raw.scripts : []).flatMap((s) => {
      const p = scriptPath(repo.config.scriptsDir, s.name);
      return p.ok && !isExampleScript(s.name) ? [p.value] : [];
    }),
  ];
  const known = [
    ...kindFiles,
    // The Homey's Flows and folders count only when Flows are managed (flows/ exists).
    ...(repo.flows ? [...repo.flows.map((f) => f.path), ...folderFiles, ...flowFiles] : []),
    ...scriptFiles,
  ];
  const bad = paths.filter((p) => !known.some(selector([p])));
  return bad.length
    ? err(
        `${bad.map((p) => JSON.stringify(p)).join(', ')}: no file plan reads and no Flow on the Homey (paths are relative to --dir, the repository's root)`,
      )
    : ok(undefined);
};
