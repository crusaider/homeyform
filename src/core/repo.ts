// The repository's files as plan reads them. A kind whose file is missing is not managed (null:
// no creates, no deletes); an empty file (`[]`) means "none". The same for Flows and flow folders:
// without a flows/ directory they are not managed.
import type { Config } from './config.js';
import type { FlowType } from './context.js';
import type { Obj, Value } from './json.js';

export interface FlowFile {
  /** Relative to the repository's root: flows/<folder path>/<name>.<type>.yml. */
  readonly path: string;
  /** The folder path ('' = top level). */
  readonly folder: string;
  readonly type: FlowType;
  readonly file: Obj;
}

export interface Repo {
  readonly config: Config;
  readonly zones: Value | null;
  readonly variables: Value | null;
  readonly devices: Value | null;
  readonly alarms: Value | null;
  /**
   * HomeyScript: path (`<scriptsDir>/<name>.js`) -> code. null when the directory is missing:
   * scripts are then not managed (no creates, no deletes); an empty directory means "none".
   */
  readonly scripts: ReadonlyMap<string, string> | null;
  /** flows.lock.yml ({} when it is missing: see hasLock). */
  readonly lock: Obj;
  /** Whether flows.lock.yml exists (with `zones.yml`, what marks a directory as homeyform's). */
  readonly hasLock: boolean;
  /**
   * The Flow files; null when flows/ is missing: Flows and flow folders are then not managed (no
   * creates, no deletes). An empty flows/ means "no Flows".
   */
  readonly flows: readonly FlowFile[] | null;
}

/** A repository whose Flows are managed (flows/ exists). */
export type FlowsRepo = Repo & { readonly flows: readonly FlowFile[] };

export const FLOW_FILE = /^flows\/(?:(.+)\/)?[^/]+\.(advancedflow|flow)\.yml$/;
