// The repository on disk: what export and plan read, what export and apply write.
import { mkdir, readdir, readFile, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { DEFAULT_SCRIPTS_DIR, parseConfig, type Config } from '../core/config.js';
import { HEADERS } from '../core/headers.js';
import { isScriptFile } from '../core/scripts.js';
import { byString, isRecord, type Obj, type Value } from '../core/json.js';
import { FLOW_FILE, type FlowFile, type Repo } from '../core/repo.js';
import { dump, load } from '../core/yaml.js';

const isMissing = (e: unknown): boolean => (e as NodeJS.ErrnoException | null)?.code === 'ENOENT';

export const readIfExists = async (path: string): Promise<string | null> => {
  try {
    return await readFile(path, 'utf8');
  } catch (e) {
    if (isMissing(e)) return null;
    throw e;
  }
};

/** Every file under `dir`, relative to it with "/" separators, sorted; none when it is missing. */
export const walk = async (dir: string, base: string = dir): Promise<readonly string[]> => {
  const entries = await readdir(dir, { withFileTypes: true }).catch((e: unknown) => {
    if (isMissing(e)) return [];
    throw e;
  });
  const nested = await Promise.all(
    entries.map(async (e) => {
      const p = join(dir, e.name);
      if (e.isDirectory()) return walk(p, base);
      return e.isFile() ? [relative(base, p).split(sep).join('/')] : [];
    }),
  );
  return nested.flat().toSorted(byString);
};

/** A YAML file as data; null when the file is missing; an error names the file. */
const readYaml = async (dir: string, rel: string): Promise<Value | null> => {
  const text = await readIfExists(join(dir, rel));
  if (text == null) return null;
  const r = load(text);
  if (!r.ok) throw new Error(`${rel}: ${r.error}`);
  return r.value;
};

export const readConfig = async (dir: string): Promise<Config> => {
  const r = parseConfig(await readYaml(dir, 'homey.yml'));
  if (!r.ok) throw new Error(r.error);
  return r.value;
};

/** The inputs export takes from the tree it is about to rewrite. */
export const readPrevious = async (
  outDir: string,
): Promise<{
  readonly config: Config;
  readonly previous: { readonly variables: Value; readonly flowsLock: Value };
}> => ({
  config: await readConfig(outDir),
  previous: {
    variables: (await readYaml(outDir, 'variables.yml')) ?? [],
    flowsLock: (await readYaml(outDir, 'flows.lock.yml')) ?? {},
  },
});

const isDirectory = (path: string): Promise<boolean> =>
  stat(path).then(
    (s) => s.isDirectory(),
    (e: unknown) => {
      if (isMissing(e)) return false;
      throw e;
    },
  );

/** The scripts directory's `*.js` (directly in it), path -> code; null when it is missing. */
const readScripts = async (
  dir: string,
  scriptsDir: string,
): Promise<ReadonlyMap<string, string> | null> => {
  if (!(await isDirectory(join(dir, scriptsDir)))) return null;
  const paths = (await walk(join(dir, scriptsDir)))
    .map((r) => `${scriptsDir}/${r}`)
    .filter((rel) => isScriptFile(scriptsDir, rel));
  const scripts = new Map<string, string>();
  for (const rel of paths) scripts.set(rel, await readFile(join(dir, rel), 'utf8'));
  return scripts;
};

/** The Flow files under flows/; null when flows/ is missing (Flows are then not managed). */
const readFlows = async (dir: string): Promise<readonly FlowFile[] | null> => {
  if (!(await isDirectory(join(dir, 'flows')))) return null;
  const paths = (await walk(join(dir, 'flows'))).map((r) => `flows/${r}`);
  const flows: FlowFile[] = [];
  for (const rel of paths) {
    const m = FLOW_FILE.exec(rel);
    if (!m) continue;
    const file = await readYaml(dir, rel);
    if (!isRecord(file) || typeof file.name !== 'string') throw new Error(`${rel}: no name`);
    flows.push({
      path: rel,
      folder: m[1] ?? '',
      type: m[2] === 'advancedflow' ? 'advanced' : 'standard',
      file,
    });
  }
  return flows;
};

/** The files plan reads. */
export const readRepo = async (dir: string): Promise<Repo> => {
  const flows = await readFlows(dir);
  const lock = await readYaml(dir, 'flows.lock.yml');
  const config = await readConfig(dir);
  return {
    config,
    zones: await readYaml(dir, 'zones.yml'),
    variables: await readYaml(dir, 'variables.yml'),
    devices: await readYaml(dir, 'devices.yml'),
    alarms: await readYaml(dir, 'alarms.yml'),
    lock: isRecord(lock) ? lock : {},
    hasLock: lock !== null,
    flows,
    scripts: await readScripts(dir, config.scriptsDir),
  };
};

/**
 * The files export owns under flows/ and the scripts directory (homey.yml's scriptsDir); anything
 * else there is left alone.
 */
const owned = (rel: string, scriptsDir: string): boolean =>
  /^flows\/.+\.(?:advanced)?flow\.yml$/.test(rel) || isScriptFile(scriptsDir, rel);

/**
 * Deletes the Flows and scripts that are gone, removes the directories those deletes emptied (up
 * to flows/ and the scripts directory, which stay), then writes the files whose content changed.
 * Deletes come first: on a case-insensitive file system (macOS, Windows) a Flow renamed only in
 * case is the same file under its old name, which writing first would keep and the delete would
 * then remove. `skip` names kinds the read skipped: `scripts` leaves the scripts directory alone;
 * `keep` names owned files left as they are (Flows export could not read).
 */
export const writeTree = async (
  outDir: string,
  files: ReadonlyMap<string, string>,
  {
    skip = [],
    scriptsDir = DEFAULT_SCRIPTS_DIR,
    keep = [],
  }: {
    readonly skip?: readonly string[];
    readonly scriptsDir?: string;
    readonly keep?: readonly string[];
  } = {},
): Promise<{ readonly written: readonly string[]; readonly deleted: readonly string[] }> => {
  const deleted: string[] = [];
  const scanned = ['flows', ...(skip.includes('scripts') ? [] : [scriptsDir])];
  for (const top of scanned) {
    for (const rel of (await walk(join(outDir, top))).map((r) => `${top}/${r}`)) {
      if (owned(rel, scriptsDir) && !files.has(rel) && !keep.includes(rel)) {
        await rm(join(outDir, rel));
        deleted.push(rel);
      }
    }
  }
  const tops = [join(outDir, 'flows'), join(outDir, scriptsDir)];
  for (const rel of deleted) {
    for (let d = dirname(join(outDir, rel)); !tops.includes(d); d = dirname(d)) {
      const removed = await rmdir(d).then(
        () => true,
        () => false,
      );
      if (!removed) break;
    }
  }
  const written: string[] = [];
  for (const [rel, text] of files) {
    const p = join(outDir, rel);
    if ((await readIfExists(p)) === text) continue;
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, text);
    written.push(rel);
  }
  return { written, deleted };
};

/** flows.lock.yml, written only when its text changed. */
export const writeLock = async (dir: string, lock: Obj): Promise<void> => {
  const sorted = Object.fromEntries(
    Object.keys(lock)
      .toSorted(byString)
      .map((k) => [k, lock[k]]),
  );
  const text = dump(sorted, { header: HEADERS['flows.lock.yml'] });
  const path = join(dir, 'flows.lock.yml');
  if ((await readIfExists(path)) !== text) await writeFile(path, text);
};
