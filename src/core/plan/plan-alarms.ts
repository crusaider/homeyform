// Alarms: matched by name; name, time and weekdays compared. `enabled` is runtime state: never
// compared, never sent.
import { exportAlarms, importAlarms } from '../alarms.js';
import { isRecord, values, type Obj, type Value } from '../json.js';
import type { RawLists } from '../raw.js';
import { lineDiff, same, show, yamlLines } from './diff.js';
import { notAList, type Projected, type Step } from './step.js';
import type { AlarmChange } from './types.js';

export const planAlarms = (file: Value, raw: RawLists, projected: Projected): Step => {
  if (!Array.isArray(file)) return notAList('alarms.yml', file, projected);
  const list = file as readonly Value[];
  const errors: string[] = [];
  const changes: AlarmChange[] = [];
  const created: { id: string; name: string }[] = [];
  const exported = exportAlarms(raw.alarms);
  if (!exported.ok) errors.push(`Homey alarms: ${exported.error}`);
  const current = exported.ok ? exported.value : [];
  const curByName = new Map(current.map((a) => [a.name, a] as const));
  const idByName = new Map(values(raw.alarms).map((a) => [a.name, a.id] as const));
  const names = new Set<string>();
  for (const a of list) {
    if (!isRecord(a) || typeof a.name !== 'string') {
      errors.push(`alarms.yml: ${show(a)}: needs a name`);
      continue;
    }
    if (names.has(a.name)) errors.push(`alarms.yml: ${JSON.stringify(a.name)} twice`);
    names.add(a.name);
    const body: Obj = importAlarms([a])[0] ?? {};
    const cur = curByName.get(a.name);
    if (!cur) {
      created.push({ id: `new:alarm:${a.name}`, name: a.name });
      changes.push({
        kind: 'alarm',
        action: 'create',
        file: 'alarms.yml',
        name: a.name,
        body,
        lines: yamlLines(a),
      });
    } else if (!same(a, cur)) {
      changes.push({
        kind: 'alarm',
        action: 'update',
        file: 'alarms.yml',
        name: a.name,
        id: idByName.get(a.name) ?? '',
        body,
        lines: lineDiff(yamlLines(cur), yamlLines(a)),
      });
    }
  }
  const gone = new Set<string>();
  for (const [name, id] of idByName) {
    if (names.has(name)) continue;
    gone.add(id);
    changes.push({ kind: 'alarm', action: 'delete', file: 'alarms.yml', name, id, lines: [] });
  }
  return {
    changes,
    errors,
    warnings: [],
    // A delete candidate is not something a Flow file can name (see plan-variables).
    projected: {
      ...projected,
      alarms: [...projected.alarms.filter((a) => !gone.has(a.id)), ...created],
    },
  };
};
