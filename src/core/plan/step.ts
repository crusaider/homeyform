// What every step of computePlan returns, and the lists it projects: the Homey's lists plus
// placeholders for what the plan creates, so that a later reference to a new object resolves.
import type {
  RawAdvancedFlow,
  RawAlarm,
  RawDevice,
  RawFolder,
  RawScript,
  RawStandardFlow,
  RawUser,
  RawVariable,
  RawZone,
} from '../raw.js';
import type { Change } from './types.js';

/** A device to create has no zone id yet: `pending:<zone path>` until the zones are projected. */
export const PENDING = 'pending:';

export interface Projected {
  readonly zones: readonly RawZone[];
  readonly devices: readonly RawDevice[];
  readonly variables: readonly RawVariable[];
  readonly flows: readonly RawStandardFlow[];
  readonly advancedflows: readonly RawAdvancedFlow[];
  readonly folders: readonly RawFolder[];
  readonly users: readonly RawUser[];
  readonly alarms: readonly RawAlarm[];
  /** null: the key may not read HomeyScript (403), so no script reference resolves. */
  readonly scripts: readonly RawScript[] | null;
}

export interface Step {
  readonly changes: readonly Change[];
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
  readonly projected: Projected;
}

/** A step that changes nothing. */
export const unchanged = (projected: Projected): Step => ({
  changes: [],
  errors: [],
  warnings: [],
  projected,
});

/**
 * A kind's file that is not a list: an error, never "none". (A missing or empty file is null, which
 * computePlan reads as "not managed"; `[]` is "none". Anything else -- a mapping, a string --
 * would otherwise read as an empty list and make every object of the kind a delete candidate.)
 */
export const notAList = (file: string, value: unknown, projected: Projected): Step => ({
  changes: [],
  errors: [
    `${file}: not a list (it is ${value === null ? 'null' : Array.isArray(value) ? 'a list' : typeof value === 'object' ? 'a mapping' : typeof value}) -- \`[]\` means none; delete the file to leave the kind not managed`,
  ],
  warnings: [],
  projected,
});
