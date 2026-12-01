// `homeyform check`: can this address and key export and plan? One GET per kind plan reads,
// through the read client (so nothing but GET can be sent), and src/core/check.ts says what the
// answers mean. Never a write: apply's scopes cannot be checked without one, and check says so.
import { join } from 'node:path';
import {
  checkReport,
  notTried,
  probeOf,
  renderCheck,
  type CheckReport,
  type Failure,
  type KeyFromEnv,
  type Probe,
} from '../core/check.js';
import { isScriptFile } from '../core/scripts.js';
import { isHttpError } from './errors.js';
import { ENDPOINTS, type ReadClient } from './read-client.js';
import { PLAN_KINDS } from './commands.js';
import { readConfig, readIfExists, walk } from './repo-files.js';

type Print = (line: string) => void;

/** A thrown request error as data; fetch puts the reason (a code, a TLS error) on `cause`. */
export const failureOf = (e: unknown): Failure => {
  if (isHttpError(e)) return { status: e.status, name: e.name, message: e.message };
  const error = e instanceof Error ? e : new Error(String(e));
  const cause = (error as { cause?: unknown }).cause;
  const c = cause instanceof Error ? (cause as NodeJS.ErrnoException) : undefined;
  return {
    name: error.name,
    message: error.message,
    code: typeof c?.code === 'string' ? c.code : undefined,
    detail: c?.message,
  };
};

/**
 * One GET per kind, in plan's order. After the first kind that finds the Homey unreachable the
 * rest are not tried: each would wait for the same timeout.
 */
export const probeAll = async (reader: ReadClient): Promise<readonly Probe[]> => {
  const probes: Probe[] = [];
  for (const [i, kind] of PLAN_KINDS.entries()) {
    const probe = await reader.get(ENDPOINTS[kind]).then(
      () => probeOf(kind, undefined),
      (e: unknown) => probeOf(kind, failureOf(e)),
    );
    probes.push(probe);
    if (probe.outcome === 'unreachable')
      return [...probes, ...notTried(PLAN_KINDS.slice(i + 1), probe)];
  }
  return probes;
};

/** Does the repository in `dir` use HomeyScript: a script file, or `@script(` in a Flow file? */
export const repoUsesScripts = async (dir: string): Promise<boolean> => {
  const { scriptsDir } = await readConfig(dir);
  const scripts = (await walk(join(dir, scriptsDir))).map((r) => `${scriptsDir}/${r}`);
  if (scripts.some((rel) => isScriptFile(scriptsDir, rel))) return true;
  for (const rel of await walk(join(dir, 'flows'))) {
    if ((await readIfExists(join(dir, 'flows', rel)))?.includes('@script(')) return true;
  }
  return false;
};

export interface CheckCommand {
  readonly reader: ReadClient;
  /** The address the reader uses (for the https hint). */
  readonly address: string;
  /** --dir: a repository whose use of HomeyScript decides whether scripts are needed. */
  readonly dir?: string | undefined;
  /** The key was HOMEY_TOKEN (and who asks): a key the Homey refuses outright says so. */
  readonly keyFromEnv?: KeyFromEnv | undefined;
  readonly out: Print;
  readonly redact?: (text: string) => string;
}

/** The probes and their report, printed. */
export const checkHomey = async ({
  reader,
  address,
  dir,
  keyFromEnv,
  out,
  redact = (s) => s,
}: CheckCommand): Promise<CheckReport> => {
  const usesScripts = dir === undefined ? false : await repoUsesScripts(dir);
  const report = checkReport(await probeAll(reader), { address, usesScripts, keyFromEnv });
  for (const line of renderCheck(report)) out(redact(line));
  return report;
};
