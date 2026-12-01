// The Homey's objects as its local Web API returns them, as far as the core reads them. Every
// type keeps an index signature: the core passes on fields it does not know (an app's args, a
// card's colour) rather than dropping them.
import type { Obj, Value } from './json.js';

export type ListOf<T> = readonly T[] | Readonly<Record<string, T>> | null | undefined;

export interface RawZone extends Obj {
  readonly id: string;
  readonly name: string;
  readonly parent?: string | null;
  readonly sortIndex?: number | null;
  readonly icon?: string;
}

export interface RawDevice extends Obj {
  readonly id: string;
  readonly name: string;
  readonly zone: string;
  readonly class?: string;
  readonly virtualClass?: string | null;
  readonly driverId?: string;
  readonly driverUri?: string;
  /** A device group's members (its `settings.deviceIds`), kept by the read client. */
  readonly groupDeviceIds?: readonly string[];
}

export interface RawVariable extends Obj {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly value?: Value;
}

export interface RawFolder extends Obj {
  readonly id: string;
  readonly name: string;
  readonly parent?: string | null;
}

export interface RawUser extends Obj {
  readonly id: string;
  readonly name: string;
}

export interface RawAlarm extends Obj {
  readonly id: string;
  readonly name: string;
  readonly time?: string;
  readonly repetition?: Obj;
}

/** A HomeyScript script. The list has no code; an example-* script is kept without it. */
export interface RawScript {
  readonly id: string;
  readonly name: string;
  readonly code?: string | undefined;
}

export interface RawCard extends Obj {
  readonly id?: string;
  readonly type?: string;
  readonly args?: Obj;
  readonly droptoken?: Value;
  readonly x?: number;
  readonly y?: number;
}

export interface RawStandardFlow extends Obj {
  readonly id: string;
  readonly name: string;
  readonly folder?: string | null;
  readonly enabled?: boolean;
  readonly trigger?: RawCard;
  readonly conditions?: readonly RawCard[];
  readonly actions?: readonly RawCard[];
}

export interface RawAdvancedFlow extends Obj {
  readonly id: string;
  readonly name: string;
  readonly folder?: string | null;
  readonly enabled?: boolean;
  readonly cards?: Readonly<Record<string, RawCard>>;
}

export type RawFlow = RawStandardFlow | RawAdvancedFlow;

/** Everything the Homey is read for. A kind not read is absent; `scripts: null` was refused. */
export interface RawLists {
  readonly zones?: ListOf<RawZone>;
  readonly devices?: ListOf<RawDevice>;
  readonly variables?: ListOf<RawVariable>;
  readonly flows?: ListOf<RawStandardFlow>;
  readonly advancedflows?: ListOf<RawAdvancedFlow>;
  readonly folders?: ListOf<RawFolder>;
  readonly users?: ListOf<RawUser>;
  readonly alarms?: ListOf<RawAlarm>;
  readonly scripts?: ListOf<RawScript>;
  /** Kinds the read skipped (a 403 on HomeyScript). */
  readonly skipped?: readonly string[];
}
