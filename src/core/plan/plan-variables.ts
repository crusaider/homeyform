// Logic variables: matched by name; created with `initial`. An existing variable's value is
// runtime state and is never compared or written; a type difference is an error.
import { isRecord, values, type Value } from '../json.js';
import type { RawLists, RawVariable } from '../raw.js';
import { show } from './diff.js';
import { notAList, type Projected, type Step } from './step.js';
import type { VariableChange } from './types.js';

export const planVariables = (file: Value, raw: RawLists, projected: Projected): Step => {
  if (!Array.isArray(file)) return notAList('variables.yml', file, projected);
  const list = file as readonly Value[];
  const errors: string[] = [];
  const changes: VariableChange[] = [];
  const created: RawVariable[] = [];
  const byName = new Map<string, RawVariable>();
  for (const v of values(raw.variables)) {
    if (byName.has(v.name))
      errors.push(`Homey variables: two variables named ${JSON.stringify(v.name)}`);
    byName.set(v.name, v);
  }
  const names = new Set<string>();
  for (const v of list) {
    if (!isRecord(v) || typeof v.name !== 'string' || typeof v.type !== 'string') {
      errors.push(`variables.yml: ${show(v)}: needs name and type`);
      continue;
    }
    if (names.has(v.name)) errors.push(`variables.yml: ${JSON.stringify(v.name)} twice`);
    names.add(v.name);
    const cur = byName.get(v.name);
    if (!cur) {
      if (!('initial' in v)) {
        errors.push(
          `variables.yml: ${JSON.stringify(v.name)}: a new variable needs an initial value`,
        );
      }
      created.push({ id: `new:variable:${v.name}`, name: v.name, type: v.type });
      changes.push({
        kind: 'variable',
        action: 'create',
        file: 'variables.yml',
        name: v.name,
        type: v.type,
        initial: v.initial,
        lines: [`type: ${v.type}`, `initial: ${show(v.initial)}`],
      });
    } else if (cur.type !== v.type) {
      errors.push(
        `variables.yml: ${JSON.stringify(v.name)} is ${v.type} in the file, ${cur.type} on the Homey: a variable's type cannot be changed in place`,
      );
    }
  }
  const gone = new Set<string>();
  for (const [name, v] of byName) {
    if (!names.has(name)) {
      gone.add(v.id);
      changes.push({
        kind: 'variable',
        action: 'delete',
        file: 'variables.yml',
        name,
        id: v.id,
        lines: [],
      });
    }
  }
  return {
    changes,
    errors,
    warnings: [],
    // A delete candidate is not something a Flow file can name: a reference to it is an error,
    // never an id about to dangle.
    projected: {
      ...projected,
      variables: [...projected.variables.filter((v) => !gone.has(v.id)), ...created],
    },
  };
};
