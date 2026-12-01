// One flow card, raw (what the Web API returns) <-> file.
import {
  definedEntries,
  isEmptyObject,
  isRecord,
  ordered,
  sortDeep,
  type Obj,
  type Value,
  str,
} from './json.js';
import { snap } from './grid.js';
import type { RawCard } from './raw.js';
import { andThen, err, map, ok, traverse, type Result } from './result.js';
import { withHits, type WithHits } from './secret-rules.js';
import {
  exportArgs,
  exportDroptoken,
  exportValue,
  importArgs,
  importDroptoken,
  importValue,
} from './flow-values.js';
import { cardKey, cardUuid, UUID, type ExportEnv, type ImportEnv } from './tokens.js';

// Fields the Homey computes, dropped on export and not restored.
export const CARD_COMPUTED: ReadonlySet<string> = new Set(['uri', 'ownerUri']);
export const OUTPUTS: readonly string[] = [
  'outputSuccess',
  'outputTrue',
  'outputFalse',
  'outputError',
];

export const CARD_ORDER: readonly string[] = [
  'type',
  'card',
  'device',
  'zone',
  'group',
  'inverted',
  'droptoken',
  'input',
  'args',
  'delay',
  'duration',
  'color',
  'value',
  'x',
  'y',
  ...OUTPUTS,
];

const OWNER_RE = new RegExp(`^homey:(device|zone):(${UUID}):(.+)$`, 'i');
// An `all` card's inputs: `<uuid>::outputSuccess` <-> `cN::outputSuccess`.
const RAW_INPUT = new RegExp(`^(${UUID})::(.+)$`, 'i');
const FILE_INPUT = /^(c\d+)::(.+)$/;

export interface CardShape {
  readonly advanced: boolean;
}

type Fields = readonly (readonly [string, Value])[];

const strings = (v: Value): readonly Value[] => (Array.isArray(v) ? (v as readonly Value[]) : []);

/** The fields one raw entry becomes in the file (none, when it is dropped). */
const exportField = (
  raw: RawCard,
  k: string,
  v: Value,
  env: ExportEnv,
  { advanced }: CardShape,
): Result<WithHits<Fields>> => {
  const none = ok(withHits<Fields>([]));
  const one = (value: Value): Result<WithHits<Fields>> => ok(withHits<Fields>([[k, value]]));
  if (CARD_COMPUTED.has(k)) return none;
  if (k === 'id' && typeof v === 'string') {
    const m = OWNER_RE.exec(v);
    const [, owner, id = '', card = ''] = m ?? [];
    if (owner === 'device') {
      return map(env.ctx.deviceRef(id), (ref) =>
        withHits<Fields>([
          ['card', card],
          ['device', ref],
        ]),
      );
    }
    if (owner) {
      return map(env.ctx.zonePath(id), (zone) =>
        withHits<Fields>([
          ['card', card],
          ['zone', zone],
        ]),
      );
    }
    return ok(withHits<Fields>([['card', v]]));
  }
  if (k === 'args') {
    if (isEmptyObject(v)) return none;
    return map(exportArgs(isRecord(v) ? v : {}, raw.id ?? '', env), (r) =>
      withHits<Fields>([['args', r.value]], r.hits),
    );
  }
  if (k === 'droptoken') {
    return map(exportDroptoken(v, env), (r) => withHits<Fields>([['droptoken', r.value]], r.hits));
  }
  // A standard Flow's condition that is not inverted: noise, like empty args (apply sends it).
  if (!advanced && k === 'inverted' && v === false) return none;
  if (advanced && OUTPUTS.includes(k)) {
    const list = strings(v);
    if (!list.length) return none;
    return map(
      traverse(list, (uuid) => {
        const key = env.cardKeys?.get(str(uuid));
        return key ? ok(key) : err(`${k} -> ${str(uuid)}: no such card in this Flow`);
      }),
      (keys) => withHits<Fields>([[k, keys]]),
    );
  }
  if (advanced && (k === 'x' || k === 'y')) return one(snap(v));
  if (advanced && k === 'input' && Array.isArray(v)) {
    return map(
      traverse(strings(v), (i) => {
        const m = typeof i === 'string' ? RAW_INPUT.exec(i) : null;
        return m
          ? map(cardKey(m[1] ?? '', env, `input ${str(i)}`), (key) => `${key}::${m[2] ?? ''}`)
          : ok(i);
      }),
      (input) => withHits<Fields>([['input', input]]),
    );
  }
  return map(exportValue(v, env), (r) => withHits<Fields>([[k, sortDeep(r.value)]], r.hits));
};

export const exportCard = (raw: RawCard, env: ExportEnv, shape: CardShape): Result<WithHits<Obj>> =>
  map(
    traverse(definedEntries(raw), ([k, v]) => exportField(raw, k, v, env, shape)),
    (fields) =>
      withHits(
        ordered(Object.fromEntries(fields.flatMap((f) => f.value)), CARD_ORDER),
        fields.flatMap((f) => f.hits),
      ),
  );

/** The card id of a file's card: a device's or zone's card carries the owner's id. */
export const cardIdOf = (file: Obj, env: ImportEnv): Result<string> => {
  if (!('card' in file)) return ok('');
  const card = str(file.card);
  if (file.device) return map(env.ctx.deviceId(file.device), (id) => `homey:device:${id}:${card}`);
  if (file.zone) return map(env.ctx.zoneId(str(file.zone)), (id) => `homey:zone:${id}:${card}`);
  return ok(card);
};

const importField = (
  file: Obj,
  k: string,
  v: Value,
  env: ImportEnv,
  { advanced }: CardShape,
): Result<Fields> => {
  if (k === 'card' || k === 'device' || k === 'zone') return ok([]);
  const one = (r: Result<Value>): Result<Fields> => map(r, (value) => [[k, value]]);
  if (k === 'args') {
    return one(andThen(cardIdOf(file, env), (id) => importArgs(isRecord(v) ? v : {}, id, env)));
  }
  if (k === 'droptoken') return one(importDroptoken(v, env));
  if (advanced && OUTPUTS.includes(k)) {
    return one(
      traverse(strings(v), (key) => {
        const id = env.cardIds?.get(str(key));
        return id ? ok(id) : err(`${k} -> ${str(key)}: no such card in this Flow`);
      }),
    );
  }
  if (advanced && k === 'input' && Array.isArray(v)) {
    return one(
      traverse(strings(v), (i) => {
        const m = typeof i === 'string' ? FILE_INPUT.exec(i) : null;
        return m
          ? map(cardUuid(m[1] ?? '', env, `input ${str(i)}`), (id) => `${id}::${m[2] ?? ''}`)
          : ok(i);
      }),
    );
  }
  return one(importValue(v, env));
};

export const importCard = (file: Obj, env: ImportEnv, shape: CardShape): Result<Obj> =>
  andThen(
    traverse(definedEntries(file), ([k, v]) => importField(file, k, v, env, shape)),
    (fields) => {
      const body = Object.fromEntries(fields.flat());
      return 'card' in file ? map(cardIdOf(file, env), (id) => ({ ...body, id })) : ok(body);
    },
  );
