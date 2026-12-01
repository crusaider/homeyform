// HomeyScript: <scriptsDir>/<name>.js = its code (homey.yml's scriptsDir, default scripts).
// Athom's example-* scripts are left alone: never exported, never planned.
import { fileName } from './file-name.js';
import { values } from './json.js';
import type { ListOf, RawScript } from './raw.js';
import { andThen, err, map, ok, type Result } from './result.js';

/** The scripts the HomeyScript app ships; homeyform never exports, writes or deletes them. */
export const isExampleScript = (name: string): boolean => String(name).startsWith('example-');

/** The file of the script `name` in `dir`: its name as a file name, plus `.js`. */
export const scriptPath = (dir: string, name: string): Result<string> =>
  map(fileName(name), (n) => `${dir}/${n}.js`);

/** Is `rel` a script file of `dir` (directly in it, `*.js`)? */
export const isScriptFile = (dir: string, rel: string): boolean =>
  rel.startsWith(`${dir}/`) && !rel.slice(dir.length + 1).includes('/') && rel.endsWith('.js');

/** The script name a file stands for: its base name without `.js`. */
export const scriptNameOf = (dir: string, rel: string): string =>
  rel.slice(dir.length + 1, -'.js'.length);

export const exportScripts = (
  rawScripts: ListOf<RawScript>,
  dir: string,
): Result<ReadonlyMap<string, string>> =>
  values(rawScripts)
    .filter((s) => !isExampleScript(s.name))
    .reduce<Result<ReadonlyMap<string, string>>>(
      (acc, s) =>
        andThen(acc, (files) => {
          const code = s.code;
          if (typeof code !== 'string')
            return err(`script ${JSON.stringify(s.name)}: no code fetched`);
          return andThen(scriptPath(dir, s.name), (path) =>
            files.has(path)
              ? err(`script ${JSON.stringify(s.name)}: ${path} is taken by another script`)
              : ok(new Map(files).set(path, code)),
          );
        }),
      ok(new Map()),
    );
