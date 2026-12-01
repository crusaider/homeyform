import { fileName } from './file-name.js';
import { map, type Result } from './result.js';

export type FlowKind = 'flow' | 'advancedflow';

/** A Flow's file: its folder path, its name made a file name, its type. */
export const flowPath = (folder: string, name: string, kind: FlowKind): Result<string> =>
  map(fileName(name), (n) => `${folder ? `flows/${folder}` : 'flows'}/${n}.${kind}.yml`);
