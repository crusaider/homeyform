// Values inside a flow: any value (strings with tokens, `!secret`), a card's args (references to
// variables, users, alarms, HomeyScript scripts and other Flows) and its droptoken. Both
// directions.
import { definedEntries, isRecord, sortDeep, type Obj, type Value, str } from './json.js';
import { andThen, err, map, ok, traverse, type Result } from './result.js';
import { isSecretRef } from './secret.js';
import { joinHits, secretFor, withHits, type WithHits } from './secret-rules.js';
import {
  cardKey,
  cardUuid,
  exportString,
  importString,
  UUID,
  type ExportEnv,
  type ImportEnv,
} from './tokens.js';

type RefKind = 'var' | 'flow' | 'user' | 'alarm' | 'script';

const REF_ARGS: Readonly<Record<string, RefKind>> = { variable: 'var', flow: 'flow', user: 'user' };
const FILE_REF = /^@(var|user|alarm|script)\((.*)\)$/s;
// An alarm is an autocomplete arg `alarm` of the alarms manager's cards only
// (specific_alarm_is_due, specific_alarm_offset_is_due): `{ id, name, … }` <-> `@alarm(<name>)`.
const ALARM_CARD = 'homey:manager:alarms:';
// A script is the autocomplete arg `script` of HomeyScript's cards that run a script by name
// (`run`, `runWithArg`; the same ids for the condition and the action): `{ id, name, … }` <->
// `@script(<name>)`. The `runCode*` cards hold their code inline and are left as they are.
const SCRIPT_CARDS: ReadonlySet<string> = new Set([
  'homey:app:com.athom.homeyscript:run',
  'homey:app:com.athom.homeyscript:runWithArg',
]);

/** The reference kind of arg `k` of card `cardId` (var, flow, user, alarm, script), or undefined. */
export const refKind = (cardId: string, k: string): RefKind | undefined => {
  if (k === 'alarm') return cardId.startsWith(ALARM_CARD) ? 'alarm' : undefined;
  if (k === 'script') return SCRIPT_CARDS.has(cardId) ? 'script' : undefined;
  return cardId.startsWith('homey:manager:') ? REF_ARGS[k] : undefined;
};

const refName = (kind: Exclude<RefKind, 'flow'>, id: string, env: ExportEnv): Result<string> => {
  switch (kind) {
    case 'var':
      return env.ctx.variableName(id);
    case 'user':
      return env.ctx.userName(id);
    case 'alarm':
      return env.ctx.alarmName(id);
    case 'script':
      return env.ctx.scriptName(id);
    default: {
      const never: never = kind;
      return never;
    }
  }
};

const refId = (kind: Exclude<RefKind, 'flow'>, name: string, env: ImportEnv): Result<string> => {
  switch (kind) {
    case 'var':
      return env.ctx.variableId(name);
    case 'user':
      return env.ctx.userId(name);
    case 'alarm':
      return env.ctx.alarmId(name);
    case 'script':
      return env.ctx.scriptId(name);
    default: {
      const never: never = kind;
      return never;
    }
  }
};

/** Raw -> file: tokens rewritten, a value a secret rule matches as `!secret NAME`. */
export const exportValue = (v: Value, env: ExportEnv): Result<WithHits<Value>> => {
  if (typeof v === 'string') {
    return map(exportString(v, env), (s) => secretFor(s, env.rules));
  }
  if (Array.isArray(v)) {
    return map(
      traverse(v as readonly Value[], (x) => exportValue(x, env)),
      (items) => joinHits(items),
    );
  }
  if (isRecord(v)) return exportObject(v, (x) => exportValue(x, env));
  return ok(withHits(v));
};

const exportObject = (
  o: Obj,
  f: (v: Value, k: string) => Result<WithHits<Value>>,
): Result<WithHits<Obj>> =>
  map(
    traverse(definedEntries(o), ([k, x]) => map(f(x, k), (r) => ({ k, r }))),
    (items) => ({
      value: Object.fromEntries(items.map(({ k, r }) => [k, r.value])),
      hits: items.flatMap(({ r }) => r.hits),
    }),
  );

/** File -> raw: tokens resolved, `!secret NAME` revealed. */
export const importValue = (v: Value, env: ImportEnv): Result<Value> => {
  if (isSecretRef(v)) {
    const value = env.secrets?.(v.name);
    return value === undefined ? err(`!secret ${v.name}: no value given`) : ok(value);
  }
  if (typeof v === 'string') return importString(v, env);
  if (Array.isArray(v)) return traverse(v as readonly Value[], (x) => importValue(x, env));
  if (isRecord(v)) return importObject(v, (x) => importValue(x, env));
  return ok(v);
};

const importObject = (o: Obj, f: (v: Value, k: string) => Result<Value>): Result<Obj> =>
  map(
    traverse(definedEntries(o), ([k, x]) => map(f(x, k), (r) => [k, r] as const)),
    (items) => Object.fromEntries(items),
  );

export const exportArgs = (args: Obj, cardId: string, env: ExportEnv): Result<WithHits<Value>> =>
  map(
    exportObject(args, (v, k) => {
      const kind = refKind(cardId, k);
      if (kind) {
        if (typeof v === 'string' && (kind === 'flow' || FILE_REF.test(v))) {
          return err(`arg ${k} ${JSON.stringify(v)}: a literal that reads as a reference`);
        }
        if (isRecord(v) && typeof v.id === 'string') {
          // A key that may not read HomeyScript (403) cannot look a script up by id: the card's
          // own `name` stands in, so export still works with a read-only key.
          if (kind === 'script' && env.ctx.scriptsUnread && typeof v.name === 'string') {
            return ok(withHits(`@script(${v.name})`));
          }
          // A Flow to start is its bare name; a variable, user, alarm or script is
          // @var(…)/@user(…)/@alarm(…)/@script(…).
          return kind === 'flow'
            ? map(env.ctx.flowName(v.id), (name) => withHits(name))
            : map(refName(kind, v.id, env), (name) => withHits(`@${kind}(${name})`));
        }
      }
      return exportValue(v, env);
    }),
    (r) => withHits(sortDeep(r.value), r.hits),
  );

export const importArgs = (args: Obj, cardId: string, env: ImportEnv): Result<Obj> =>
  importObject(args, (v, k) => {
    const kind = refKind(cardId, k);
    if (kind === 'flow' && typeof v === 'string') {
      return map(env.ctx.flowByName(v), (f) => ({ id: f.id, name: f.name, type: f.type }));
    }
    const m = kind && kind !== 'flow' && typeof v === 'string' ? FILE_REF.exec(v) : null;
    if (m && kind && kind !== 'flow' && m[1] === kind) {
      const name = m[2] ?? '';
      return map(refId(kind, name, env), (id) => ({ id, name }));
    }
    return importValue(v, env);
  });

// The same card reference as a whole droptoken: `trigger::<uuid>::tag` <-> `trigger:cN:tag`.
const RAW_CARD_DROPTOKEN = new RegExp(`^([A-Za-z]+)::(${UUID})::(.*)$`, 'is');
const FILE_CARD_DROPTOKEN = /^([A-Za-z]+):(c\d+):(.*)$/s;
const RAW_DEVICE_DROPTOKEN = new RegExp(`^homey:device:(${UUID})\\|(.*)$`, 'is');
const RAW_VAR_DROPTOKEN = new RegExp(`^homey:manager:logic\\|(${UUID})$`, 'i');

/**
 * A droptoken (the value a condition tests) is structured, so a reference is a mapping:
 * `homey:device:<id>|<cap>` -> `{ device: { zone, name }, capability }`,
 * `homey:manager:logic|<id>` -> `{ variable: <name> }`; a card's `trigger::<uuid>::tag` ->
 * `trigger:cN:tag`.
 */
export const exportDroptoken = (d: Value, env: ExportEnv): Result<WithHits<Value>> => {
  if (typeof d !== 'string') return exportValue(d, env);
  const dev = RAW_DEVICE_DROPTOKEN.exec(d);
  if (dev) {
    return map(env.ctx.deviceRef(dev[1] ?? ''), (ref) =>
      withHits({ device: ref, capability: dev[2] ?? '' }),
    );
  }
  const v = RAW_VAR_DROPTOKEN.exec(d);
  if (v) return map(env.ctx.variableName(v[1] ?? ''), (name) => withHits({ variable: name }));
  const c = RAW_CARD_DROPTOKEN.exec(d);
  if (c) {
    const [, kind = '', uuid = '', rest = ''] = c;
    return map(cardKey(uuid, env, `droptoken ${kind}::${uuid}`), (key) =>
      withHits(`${kind}:${key}:${rest}`),
    );
  }
  return map(exportString(d, env), (s) => withHits(s));
};

export const importDroptoken = (d: Value, env: ImportEnv): Result<Value> => {
  if (typeof d === 'string') {
    const m = FILE_CARD_DROPTOKEN.exec(d);
    if (m) {
      const [, kind = '', key = '', rest = ''] = m;
      return map(cardUuid(key, env, `droptoken ${kind}:${key}`), (id) => `${kind}::${id}::${rest}`);
    }
    return importString(d, env);
  }
  if (isRecord(d) && d.device && 'capability' in d) {
    return andThen(env.ctx.deviceId(d.device), (id) =>
      ok(`homey:device:${id}|${str(d.capability)}`),
    );
  }
  if (isRecord(d) && typeof d.variable === 'string') {
    return map(env.ctx.variableId(d.variable), (id) => `homey:manager:logic|${id}`);
  }
  return err(`droptoken ${JSON.stringify(d)}: not understood`);
};
