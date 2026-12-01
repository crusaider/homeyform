// Alarms: raw <-> alarms.yml (name, time, weekdays). Shape per homey-api's AlarmsManager: id,
// name, time ("HH:MM"), enabled, repetition { monday … sunday: boolean }, nextOccurrence.
// `enabled` is runtime state, switched in the app: never exported, never sent.
import {
  byString,
  definedEntries,
  isRecord,
  ordered,
  sortDeep,
  values,
  type Obj,
  type Value,
} from './json.js';
import type { ListOf, RawAlarm } from './raw.js';
import { err, traverse, ok, type Result } from './result.js';

export const WEEKDAYS: readonly string[] = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
];
const ALARM_RUNTIME: ReadonlySet<string> = new Set([
  'id',
  'uri',
  'enabled',
  'nextOccurrence',
  'nextOccurance',
]);

export const exportAlarms = (rawAlarms: ListOf<RawAlarm>): Result<readonly Obj[]> => {
  const list = values(rawAlarms).toSorted((a, b) => byString(a.name, b.name));
  return traverse(list, (a, i): Result<Obj> => {
    if (list.findIndex((x) => x.name === a.name) !== i) {
      return err(`alarm ${JSON.stringify(a.name)}: two alarms share the name`);
    }
    const fields = definedEntries(a).filter(([k]) => !ALARM_RUNTIME.has(k));
    const repetition = fields.find(([k, v]) => k === 'repetition' && isRecord(v))?.[1] as
      Obj | undefined;
    const unknown = repetition ? Object.keys(repetition).filter((d) => !WEEKDAYS.includes(d)) : [];
    if (unknown.length) {
      return err(`alarm ${JSON.stringify(a.name)}: repetition has ${unknown.join(', ')}`);
    }
    return ok(
      ordered(
        Object.fromEntries(
          fields.map(([k, v]) =>
            k === 'repetition' && isRecord(v)
              ? ['weekdays', WEEKDAYS.filter((d) => Boolean(v[d]))]
              : [k, sortDeep(v)],
          ),
        ),
        ['name', 'time', 'weekdays'],
      ),
    );
  });
};

/** The inverse: alarms.yml -> the bodies apply sends (`repetition` per weekday). */
export const importAlarms = (list: Value): readonly Obj[] =>
  (Array.isArray(list) ? (list as readonly Obj[]) : []).map((a) =>
    Object.fromEntries(
      definedEntries(a).map(([k, v]) =>
        k === 'weekdays'
          ? [
              'repetition',
              Object.fromEntries(
                WEEKDAYS.map((d) => [d, Array.isArray(v) && (v as readonly Value[]).includes(d)]),
              ),
            ]
          : [k, v],
      ),
    ),
  );
