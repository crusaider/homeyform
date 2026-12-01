// HomeyScript scripts: <scriptsDir>/<name>.js, matched by file -- a Homey script's name as a file
// name, so identity is the name. Only in the files: create (named after the file); both: the code
// compared; only on the Homey: a delete candidate. Athom's example-* scripts are never compared,
// created or deleted.
//
// When the key may not read HomeyScript (a 403), nothing about scripts can be compared: script
// files among the selected paths are an error rather than silently "no changes".
import { fileKey } from '../file-name.js';
import { isRecord, values, type Value } from '../json.js';
import type { RawLists, RawScript } from '../raw.js';
import { isExampleScript, scriptNameOf, scriptPath } from '../scripts.js';
import { lineDiff } from './diff.js';
import type { Projected, Step } from './step.js';
import type { ScriptChange } from './types.js';

/** The names every `@script(…)` in these values (Flow files) names. */
export const scriptsRun = (files: readonly Value[]): ReadonlySet<string> => {
  const walk = (v: Value): readonly string[] => {
    if (typeof v === 'string') {
      const m = /^@script\((.*)\)$/s.exec(v);
      return m ? [m[1] ?? ''] : [];
    }
    if (Array.isArray(v)) return (v as readonly Value[]).flatMap(walk);
    return isRecord(v) ? Object.values(v).flatMap((x) => (x === undefined ? [] : walk(x))) : [];
  };
  return new Set(files.flatMap(walk));
};

/** A script's code as plan lines (a final line break is not a line of its own). */
const codeLines = (code: string): readonly string[] => code.replace(/\n$/, '').split('\n');

export const planScripts = (
  files: ReadonlyMap<string, string>,
  raw: RawLists,
  dir: string,
  sel: (rel: string) => boolean,
  projected: Projected,
  /** Scripts a Flow file runs (`@script(…)`): never deleted, even with --prune. */
  run: ReadonlySet<string> = new Set(),
): Step => {
  const selected = [...files].filter(([path]) => sel(path));
  if (raw.scripts === null) {
    return selected.length
      ? {
          changes: [],
          errors: [
            `${dir}/: the key may not read HomeyScript (403), so ${selected.length} script file(s) cannot be compared -- give the key homey.app, or leave ${dir}/ out of the paths`,
          ],
          warnings: [],
          projected,
        }
      : {
          changes: [],
          errors: [],
          warnings: [
            `scripts not compared: the key may not read HomeyScript (403); a script on the Homey that ${dir}/ lacks is not seen`,
          ],
          projected,
        };
  }
  const errors: string[] = [];
  const changes: ScriptChange[] = [];
  const created: RawScript[] = [];
  const byPath = new Map<string, RawScript>();
  // Keyed as macOS and Windows see a file name: two scripts that differ only in case are one file.
  const byKey = new Map<string, RawScript>();
  for (const s of values(raw.scripts).filter((x) => !isExampleScript(x.name))) {
    const path = scriptPath(dir, s.name);
    if (!path.ok) {
      errors.push(`Homey script ${JSON.stringify(s.name)}: ${path.error}`);
      continue;
    }
    const twin = byKey.get(fileKey(path.value));
    if (twin) {
      errors.push(
        `Homey scripts ${JSON.stringify(twin.name)} and ${JSON.stringify(s.name)} both map to ${path.value}`,
      );
      continue;
    }
    byPath.set(path.value, s);
    byKey.set(fileKey(path.value), s);
  }
  for (const [path, code] of selected) {
    const name = scriptNameOf(dir, path);
    if (isExampleScript(name)) {
      errors.push(`${path}: example-* scripts are HomeyScript's own; homeyform leaves them alone`);
      continue;
    }
    const cur = byPath.get(path);
    if (!cur) {
      created.push({ id: `new:script:${name}`, name });
      changes.push({
        kind: 'script',
        action: 'create',
        file: path,
        name,
        code,
        lines: codeLines(code).map((l) => `+ ${l}`),
      });
      continue;
    }
    if (typeof cur.code !== 'string') {
      errors.push(`${path}: the Homey's script ${JSON.stringify(cur.name)} came without its code`);
      continue;
    }
    if (cur.code !== code) {
      changes.push({
        kind: 'script',
        action: 'update',
        file: path,
        name: cur.name,
        id: cur.id,
        code,
        lines: lineDiff(codeLines(cur.code), codeLines(code)),
      });
    }
  }
  for (const [path, s] of byPath) {
    if (!files.has(path) && sel(path)) {
      changes.push({
        kind: 'script',
        action: 'delete',
        file: path,
        name: s.name,
        id: s.id,
        lines: [],
        blocked: run.has(s.name) ? 'a Flow file runs it (@script)' : undefined,
      });
    }
  }
  return {
    changes,
    errors,
    warnings: [],
    projected: { ...projected, scripts: [...(projected.scripts ?? []), ...created] },
  };
};
