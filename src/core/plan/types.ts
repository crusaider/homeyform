// A plan: the changes apply would make, one per object, as a discriminated union on kind and
// action. Every change names its file (for grouping the printed plan) and carries the lines that
// describe it.
import type { FlowType } from '../context.js';
import type { FlowKind } from '../flow-path.js';
import type { Obj, Value } from '../json.js';
import type { RawFlow } from '../raw.js';

interface Base {
  readonly file: string;
  readonly name: string;
  readonly lines: readonly string[];
}

/** Why a delete candidate is kept even with --prune. */
interface Deletion extends Base {
  readonly action: 'delete';
  readonly id: string;
  readonly blocked?: string | undefined;
}

export type ZoneChange =
  | (Base & {
      readonly kind: 'zone';
      readonly action: 'create';
      readonly path: string;
      readonly parentPath: string;
      readonly zoneName: string;
      readonly icon: Value;
    })
  | (Base & {
      readonly kind: 'zone';
      readonly action: 'update';
      readonly id: string;
      readonly icon: Value;
    })
  | (Deletion & { readonly kind: 'zone' });

export type VariableChange =
  | (Base & {
      readonly kind: 'variable';
      readonly action: 'create';
      readonly type: string;
      readonly initial: Value | undefined;
    })
  | (Deletion & { readonly kind: 'variable' });

export type DeviceChange =
  | (Base & {
      readonly kind: 'device';
      readonly action: 'create';
      readonly zonePath: string;
      readonly deviceName: string;
      readonly driver: string;
      readonly virtualClass?: string | undefined;
    })
  | (Base & {
      readonly kind: 'device';
      readonly action: 'update';
      readonly id: string;
      readonly virtualClass: string;
    })
  | (Deletion & { readonly kind: 'device' });

export type GroupChange =
  | (Base & {
      readonly kind: 'group';
      readonly action: 'create';
      readonly zonePath: string;
      readonly deviceName: string;
      readonly groupClass: string;
      readonly members: readonly string[];
    })
  | (Base & {
      readonly kind: 'group';
      readonly action: 'update';
      readonly id: string;
      readonly zonePath: string;
      readonly members: readonly string[];
    })
  | (Deletion & { readonly kind: 'group' });

export type AlarmChange =
  | (Base & { readonly kind: 'alarm'; readonly action: 'create'; readonly body: Obj })
  | (Base & {
      readonly kind: 'alarm';
      readonly action: 'update';
      readonly id: string;
      readonly body: Obj;
    })
  | (Deletion & { readonly kind: 'alarm' });

/** A HomeyScript script: created with its name and code; an update sends the code only. */
export type ScriptChange =
  | (Base & { readonly kind: 'script'; readonly action: 'create'; readonly code: string })
  | (Base & {
      readonly kind: 'script';
      readonly action: 'update';
      readonly id: string;
      readonly code: string;
    })
  | (Deletion & { readonly kind: 'script' });

export type FolderChange =
  | (Base & {
      readonly kind: 'folder';
      readonly action: 'create';
      readonly path: string;
      readonly parentPath: string;
      readonly folderName: string;
    })
  | (Deletion & { readonly kind: 'folder' });

/** The Flow a type change replaces on the Homey. */
export interface Replaced {
  readonly kind: FlowKind;
  readonly type: FlowType;
  readonly id: string;
  /** The file the old Flow had (its lock entry is retired), when it can be named. */
  readonly file?: string | undefined;
}

/** What a Flow write needs: the file, and for an Advanced Flow its cards' uuids and lock entry. */
export interface FlowWrite extends Base {
  readonly kind: FlowKind;
  readonly flowFile: Obj;
  readonly folder: string;
  /** cN -> uuid on the Homey (the lock's, or a fresh one); Advanced Flows only. */
  readonly cardIds?: ReadonlyMap<string, string> | undefined;
  /** The lock entry the cards came from. */
  readonly entry?: Value | undefined;
  /** A lock entry to retire when this Flow is written (it moved, or is no longer Advanced). */
  readonly oldLockPath?: string | undefined;
  /** Names of the Flows this Flow starts. */
  readonly targets: readonly string[];
}

export type FlowChange =
  | (FlowWrite & { readonly action: 'create' })
  | (FlowWrite & { readonly action: 'update'; readonly id: string; readonly current: RawFlow })
  | (FlowWrite & { readonly action: 'replace'; readonly replaces: Replaced })
  | (Deletion & { readonly kind: FlowKind });

export type Change =
  | ZoneChange
  | VariableChange
  | DeviceChange
  | GroupChange
  | AlarmChange
  | ScriptChange
  | FolderChange
  | FlowChange;

export type Action = Change['action'];

export interface Plan {
  readonly changes: readonly Change[];
  readonly warnings: readonly string[];
  /** File path -> Homey id of each selected Flow file matched to a Flow on the Homey. */
  readonly flowIds?: ReadonlyMap<string, string>;
}

/** A Flow change that writes a Flow (not a delete). */
export const isFlowWrite = (c: Change): c is Exclude<FlowChange, { readonly action: 'delete' }> =>
  (c.kind === 'flow' || c.kind === 'advancedflow') && c.action !== 'delete';
