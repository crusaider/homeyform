// `homeyform export`, the pure part: the Homey's lists -> the repository's files (path -> text).
// The shell reads the Homey and the current files, and writes what this returns.
import { inStandardFlowFolder, type Config, defaultConfig } from './config.js';
import { buildContext, type Context } from './context.js';
import { exportDevices, exportDevicesLock } from './devices.js';
import { exportAlarms } from './alarms.js';
import { fileKeyCollision } from './file-name.js';
import { flowPath } from './flow-path.js';
import { exportAdvancedFlow, exportStandardFlow } from './flows.js';
import { HEADERS } from './headers.js';
import { byString, isRecord, str, values, type Obj, type Value } from './json.js';
import {
  findLiteralSecrets,
  type FileSource,
  type ScannedFile,
  type SecretFinding,
} from './literal-secrets.js';
import type { RawFlow, RawLists } from './raw.js';
import { andThen, err, map, ok, traverse, type Result } from './result.js';
import { exportScripts } from './scripts.js';
import { checkHits, type Hit } from './secret-rules.js';
import { exportVariables } from './variables.js';
import { dump } from './yaml.js';
import { exportZones } from './zones.js';

export interface ExportOptions {
  readonly config?: Config;
  /** The current files the export carries forward: variables.yml (initial values), flows.lock.yml. */
  readonly previous?: { readonly variables?: Value | null; readonly flowsLock?: Value | null };
  /** --values: the variables' current values replace their `initial`. */
  readonly refreshValues?: boolean;
}

export interface ExportResult {
  readonly files: ReadonlyMap<string, string>;
  /** Files of Flows export could not read: neither written nor deleted. */
  readonly kept: readonly string[];
  readonly warnings: readonly string[];
}

/**
 * Why export wrote nothing: a problem (an unresolvable reference, a broken lock), or literal
 * secrets in the files it would have written -- each one located, never with its value.
 */
export type ExportError =
  | { readonly kind: 'problem'; readonly message: string }
  | { readonly kind: 'literal-secrets'; readonly findings: readonly SecretFinding[] };

interface Part {
  readonly files: readonly ScannedFile[];
  readonly hits: readonly Hit[];
  readonly warnings: readonly string[];
  /** Owned files left as they are: those of Flows export could not read. */
  readonly kept?: readonly string[];
  /** flows.lock.yml's entries, path -> entry. */
  readonly lock?: readonly (readonly [string, Value])[];
}

const part = (
  files: Part['files'],
  hits: readonly Hit[] = [],
  warnings: readonly string[] = [],
  kept: readonly string[] = [],
  lock: Part['lock'] = [],
): Part => ({
  files,
  hits,
  warnings,
  kept,
  lock,
});

/** The previous lock entries of the Flows export could not read: kept, so their keys stay. */
const keptEntries = (unread: readonly Unread[], previousLock: Obj): NonNullable<Part['lock']> =>
  unread.flatMap(({ path }) => {
    const entry = path === undefined ? undefined : previousLock[path];
    return path !== undefined && entry !== undefined ? [[path, entry] as const] : [];
  });

const yamlFile = (
  path: string,
  value: unknown,
  source: FileSource = { kind: 'yaml', value },
): ScannedFile => ({ path, text: dump(value, { header: HEADERS[path] }), source });

/** A Flow export could not read (a card's device gone, an ambiguous name, an id left). */
interface Unread {
  readonly name: string;
  /** Its file, when one can be named: left as it is. */
  readonly path: string | undefined;
  readonly reason: string;
}

/**
 * Each Flow of a list exported on its own: one that cannot be read is reported, and its file left
 * as it is, rather than failing the whole export (a Homey always has some Flow with a card whose
 * device was removed). plan and apply leave such a Flow alone too.
 */
const exportEach = <F extends RawFlow, X>(
  list: readonly F[],
  pathOf: (f: F) => Result<string>,
  exportOne: (f: F, path: string) => Result<X>,
): {
  readonly read: readonly { readonly f: F; readonly path: string; readonly x: X }[];
  readonly unread: readonly Unread[];
} => {
  const done = list.map((f) => {
    const path = pathOf(f);
    const x = andThen(path, (p) => exportOne(f, p));
    return { f, path: path.ok ? path.value : undefined, x };
  });
  return {
    read: done.flatMap(({ f, path, x }) =>
      x.ok && path !== undefined ? [{ f, path, x: x.value }] : [],
    ),
    unread: done.flatMap(({ f, path, x }) =>
      x.ok ? [] : [{ name: f.name, path, reason: x.error }],
    ),
  };
};

const unreadWarning = (what: string, u: Unread): string =>
  `${what} ${JSON.stringify(u.name)} not exported: ${u.reason}; ${u.path ? `${u.path} is left as it is` : 'it has no file'} -- plan and apply leave this Flow alone until it can be read (fix it in the app, then export)`;

const advancedFlows = (raw: RawLists, ctx: Context, config: Config, previousLock: Obj): Part => {
  const { read, unread } = exportEach(
    values(raw.advancedflows),
    (f) =>
      andThen(ctx.folderPath(f.folder ?? null), (folder) =>
        flowPath(folder, f.name, 'advancedflow'),
      ),
    (f, path) => exportAdvancedFlow(f, ctx, { rules: config.secrets, lock: previousLock[path] }),
  );
  // A Flow that is gone drops out of the lock with its keys; one that could not be read keeps
  // its entry, so its cards keep their keys once it can be.
  return part(
    read.map(({ path, x }) =>
      yamlFile(path, x.file, { kind: 'flow', flow: str(x.file.name), value: x.file }),
    ),
    read.flatMap(({ x }) => x.hits),
    unread.map((u) => unreadWarning('Advanced Flow', u)),
    unread.flatMap(({ path }) => (path === undefined ? [] : [path])),
    [
      ...read.map(({ f, path, x }) => [path, { id: f.id, ...x.lock }] as const),
      ...keptEntries(unread, previousLock),
    ],
  );
};

const standardFlows = (raw: RawLists, ctx: Context, config: Config, previousLock: Obj): Part => {
  const { read, unread } = exportEach(
    values(raw.flows),
    (f) => andThen(ctx.folderPath(f.folder ?? null), (folder) => flowPath(folder, f.name, 'flow')),
    (f) => exportStandardFlow(f, ctx, { rules: config.secrets }),
  );
  return part(
    read.map(({ x, path }) => ({
      path,
      text: dump(x.file),
      source: { kind: 'flow', flow: str(x.file.name), value: x.file } as const,
    })),
    read.flatMap(({ x }) => x.hits),
    [
      ...read
        .filter(({ x }) => !inStandardFlowFolder(x.folder, config))
        .map(
          ({ f }) =>
            `standard Flow ${JSON.stringify(f.name)} on the Homey outside "${config.standardFlowFolder ?? ''}": homey.yml's standardFlowFolder says standard Flows belong there`,
        ),
      ...unread.map((u) => unreadWarning('standard Flow', u)),
    ],
    unread.flatMap(({ path }) => (path === undefined ? [] : [path])),
    // A standard Flow's entry is its id alone: its cards are a list without uuids.
    [
      ...read.map(({ f, path }) => [path, { id: f.id }] as const),
      ...keptEntries(unread, previousLock),
    ],
  );
};

const scripts = (raw: RawLists, dir: string): Result<Part> =>
  raw.scripts === null
    ? ok(
        part(
          [],
          [],
          [
            `scripts skipped: the key may not read HomeyScript (403); ${dir}/ left as it is, and a card's @script(…) is the name the card holds`,
          ],
        ),
      )
    : map(exportScripts(raw.scripts, dir), (files) =>
        part([...files].map(([path, text]) => ({ path, text, source: { kind: 'text' } as const }))),
      );

/**
 * Two entries for one path: an error (two Flows or scripts whose names sanitise alike). So are two
 * paths, or two folders, that differ only in case or Unicode normalisation: on macOS and Windows
 * they are one file, and one would overwrite the other.
 */
const uniqueFiles = (
  entries: readonly ScannedFile[],
  kept: readonly string[],
): Result<ReadonlyMap<string, string>> => {
  const paths = [...entries.map((e) => e.path), ...kept];
  const twin = paths.find((p, i) => paths.indexOf(p) !== i);
  if (twin) return err(`${twin}: two Flows (or scripts) map to the same file`);
  const alike = fileKeyCollision(paths);
  return alike
    ? err(
        `${alike[0]} and ${alike[1]}: differ only in case or Unicode normalisation, which is one file on macOS and Windows -- rename one of the Flows, folders or scripts on the Homey`,
      )
    : ok(new Map(entries.map((e) => [e.path, e.text])));
};

/**
 * The repository's files for the Homey's lists. The export mirrors the Homey: what exists only in
 * the files is not in the output. Nothing is returned (so nothing is written) when a file would
 * hold a literal secret.
 */
export const exportTree = (
  raw: RawLists,
  opts: ExportOptions = {},
): Result<ExportResult, ExportError> => {
  const problem = (message: string): ExportError => ({ kind: 'problem', message });
  const config = opts.config ?? defaultConfig;
  const previousLock = opts.previous?.flowsLock ?? {};
  if (!isRecord(previousLock)) return err(problem('flows.lock.yml: not a mapping'));
  const built = andThen(buildContext(raw), (ctx) => {
    const fixed = andThen(exportZones(raw.zones), (zones) =>
      andThen(exportDevices(raw.devices, ctx), (devices) =>
        andThen(exportDevicesLock(raw.devices, ctx), (lock) =>
          andThen(
            exportVariables(raw.variables, {
              rules: config.secrets,
              previous: opts.previous?.variables ?? undefined,
              refreshValues: opts.refreshValues,
            }),
            (variables) =>
              map(exportAlarms(raw.alarms), (alarms) =>
                part(
                  [
                    yamlFile('zones.yml', zones),
                    yamlFile('devices.yml', devices),
                    yamlFile('devices.lock.yml', lock),
                    yamlFile('variables.yml', variables.value, {
                      kind: 'variables',
                      value: variables.value,
                    }),
                    yamlFile('alarms.yml', alarms),
                  ],
                  variables.hits,
                ),
              ),
          ),
        ),
      ),
    );
    const parts = traverse(
      [
        () => fixed,
        () => ok(advancedFlows(raw, ctx, config, previousLock)),
        () => ok(standardFlows(raw, ctx, config, previousLock)),
        () => scripts(raw, config.scriptsDir),
      ],
      (f) => f(),
    );
    return andThen(parts, (ps) => {
      const lock = Object.fromEntries(
        ps.flatMap((p) => p.lock ?? []).toSorted(([a], [b]) => byString(a, b)),
      );
      const scanned = [...ps.flatMap((p) => p.files), yamlFile('flows.lock.yml', lock)];
      const kept = ps.flatMap((p) => p.kept ?? []);
      return andThen(uniqueFiles(scanned, kept), (files) =>
        map(checkHits(ps.flatMap((p) => p.hits)), (seen) => ({
          files,
          kept,
          findings: findLiteralSecrets(scanned, config.secrets, seen),
          warnings: ps.flatMap((p) => p.warnings),
        })),
      );
    });
  });
  if (!built.ok) return err(problem(built.error));
  const { files, kept, findings, warnings } = built.value;
  return findings.length
    ? err({ kind: 'literal-secrets', findings })
    : ok({ files, kept, warnings });
};
