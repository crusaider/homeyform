// Flows and Advanced Flows: raw (what the Web API returns) <-> file. Both directions are pure
// functions of their inputs and a context; the inverse is exact for everything the export keeps.
import { assignCardKeys, byKeyNumber, type LockEntry } from './card-keys.js';
import { CARD_COMPUTED, exportCard, importCard, OUTPUTS } from './cards.js';
import type { Context } from './context.js';
import { snap } from './grid.js';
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
import { refKind } from './flow-values.js';
import type { RawAdvancedFlow, RawCard, RawStandardFlow } from './raw.js';
import { andThen, err, map, ok, traverse, type Result } from './result.js';
import { isSecretRef } from './secret.js';
import { exportValue, importValue } from './flow-values.js';
import type { Hit, SecretRule, WithHits } from './secret-rules.js';
import { UUID, type ExportEnv, type ImportEnv, type SecretLookup } from './tokens.js';

// Fields the Homey computes, dropped on export and not restored.
const FLOW_COMPUTED: ReadonlySet<string> = new Set(['id', 'uri', 'broken', 'triggerable']);
const FLOW_ORDER: readonly string[] = [
  'name',
  'enabled',
  'trigger',
  'conditions',
  'actions',
  'cards',
];
const UUID_RE = new RegExp(UUID, 'gi');

export interface ExportFlowOptions {
  readonly rules?: readonly SecretRule[];
  /** This flow's flows.lock.yml entry (Advanced Flows). */
  readonly lock?: unknown;
}

export interface ExportedStandardFlow {
  /** The folder path ('' = top level). */
  readonly folder: string;
  readonly file: Obj;
  readonly hits: readonly Hit[];
}

export interface ExportedAdvancedFlow extends ExportedStandardFlow {
  /** cN -> the card's uuid on the Homey. */
  readonly cardIds: ReadonlyMap<string, string>;
  /** The flow's new lock entry. */
  readonly lock: LockEntry;
}

/** The text a file is checked in for ids: JSON, with `!secret NAME` as text. */
export const jsonText = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) => (isSecretRef(x) ? `!secret ${x.name}` : x)) ?? '';

const checkNoIds = (
  file: Obj,
  ctx: Context,
  what: string,
  cardUuids: readonly string[] = [],
): Result<Obj> => {
  const text = jsonText(file);
  const leftId = [...text.matchAll(UUID_RE)].find(
    (m) => ctx.knownIds.has(m[0].toLowerCase()) || ctx.knownIds.has(m[0]),
  );
  if (leftId) return err(`${what}: an id is left after normalisation (${leftId[0]})`);
  const leftCard = cardUuids.find((uuid) => text.includes(uuid));
  if (leftCard) return err(`${what}: a card uuid is left after normalisation (${leftCard})`);
  if (/homey:(device|zone):[0-9a-f]{8}-/i.test(text)) {
    return err(`${what}: a device or zone id is left after normalisation`);
  }
  return ok(file);
};

/** The flow's own fields (name, enabled, anything else) around the cards in `own`. */
const exportFlowBody = (raw: Obj, env: ExportEnv, own: Obj): Result<WithHits<Obj>> =>
  map(
    traverse(
      definedEntries(raw).filter(([k]) => !FLOW_COMPUTED.has(k) && k !== 'folder' && !(k in own)),
      ([k, v]): Result<WithHits<readonly [string, Value]>> =>
        k === 'name' || k === 'enabled'
          ? ok({ value: [k, v] as const, hits: [] })
          : map(exportValue(v, env), (r) => ({
              value: [k, sortDeep(r.value)] as const,
              hits: r.hits,
            })),
    ),
    (fields) => ({
      value: ordered({ ...own, ...Object.fromEntries(fields.map((f) => f.value)) }, FLOW_ORDER),
      hits: fields.flatMap((f) => f.hits),
    }),
  );

const flowWhat = (kind: 'Advanced Flow' | 'standard Flow', name: string): string =>
  `${kind} ${JSON.stringify(name)}`;

export const exportAdvancedFlow = (
  raw: RawAdvancedFlow,
  ctx: Context,
  opts: ExportFlowOptions = {},
): Result<ExportedAdvancedFlow> => {
  const rawCards = raw.cards ?? {};
  return andThen(assignCardKeys(rawCards, opts.lock), ({ keys, lock }) => {
    const env: ExportEnv = { ctx, rules: opts.rules ?? [], cardKeys: keys };
    const byKey = [...keys].toSorted(([, a], [, b]) => byKeyNumber(a, b));
    return andThen(
      traverse(byKey, ([uuid, key]) =>
        map(exportCard(rawCards[uuid] ?? {}, env, { advanced: true }), (c) => ({ key, c })),
      ),
      (cards) =>
        andThen(
          exportFlowBody(raw, env, {
            cards: Object.fromEntries(cards.map(({ key, c }) => [key, c.value])),
          }),
          (body) =>
            andThen(
              checkNoIds(body.value, ctx, flowWhat('Advanced Flow', raw.name), [...keys.keys()]),
              (file) =>
                map(ctx.folderPath(raw.folder ?? null), (folder) => ({
                  folder,
                  file,
                  cardIds: new Map([...keys].map(([uuid, key]) => [key, uuid] as const)),
                  lock,
                  hits: [...cards.flatMap(({ c }) => c.hits), ...body.hits],
                })),
            ),
        ),
    );
  });
};

export const exportStandardFlow = (
  raw: RawStandardFlow,
  ctx: Context,
  opts: ExportFlowOptions = {},
): Result<ExportedStandardFlow> => {
  const env: ExportEnv = { ctx, rules: opts.rules ?? [] };
  const card = (c: RawCard): Result<WithHits<Obj>> => exportCard(c, env, { advanced: false });
  const list = (
    k: 'conditions' | 'actions',
  ): Result<readonly (readonly [string, WithHits<Value>])[]> =>
    Array.isArray(raw[k])
      ? map(traverse(raw[k], card), (cs) => [
          [k, { value: cs.map((c) => c.value), hits: cs.flatMap((c) => c.hits) }] as const,
        ])
      : ok([]);
  const trigger: Result<readonly (readonly [string, WithHits<Value>])[]> = raw.trigger
    ? map(card(raw.trigger), (c) => [['trigger', c] as const])
    : ok([]);
  return andThen(
    traverse([trigger, list('conditions'), list('actions')], (r) => r),
    (parts) => {
      const own = parts.flat();
      return andThen(
        exportFlowBody(raw, env, Object.fromEntries(own.map(([k, c]) => [k, c.value]))),
        (body) =>
          andThen(checkNoIds(body.value, ctx, flowWhat('standard Flow', raw.name)), (file) =>
            map(ctx.folderPath(raw.folder ?? null), (folder) => ({
              folder,
              file,
              hits: [...own.flatMap(([, c]) => c.hits), ...body.hits],
            })),
          ),
      );
    },
  );
};

export interface ImportFlowOptions {
  /** The value of a `!secret` (plan passes a placeholder; apply the environment's values). */
  readonly secrets?: SecretLookup | undefined;
}

const importFlowBody = (file: Obj, folder: string, env: ImportEnv, own: Obj): Result<Obj> =>
  andThen(env.ctx.folderId(folder), (folderId) =>
    map(
      traverse(
        definedEntries(file).filter(([k]) => !(k in own)),
        ([k, v]): Result<readonly [string, Value]> =>
          k === 'name' || k === 'enabled'
            ? ok([k, v])
            : map(importValue(v, env), (x) => [k, x] as const),
      ),
      (fields) => ({ ...own, folder: folderId, ...Object.fromEntries(fields) }),
    ),
  );

/**
 * The inverse: a flow file (and its folder path) -> the raw flow, without the computed fields.
 * `mintId` gives each card key its uuid: the lock's for an existing card, a fresh one for a new
 * card (the shell's random uuids, or a test's fixed ones).
 */
export const importAdvancedFlow = (
  file: Obj,
  folder: string,
  ctx: Context,
  opts: ImportFlowOptions & { readonly mintId: (key: string) => string },
): Result<Obj> => {
  const fileCards = isRecord(file.cards) ? file.cards : {};
  const keys = Object.keys(fileCards);
  const cardIds = new Map(keys.map((k) => [k, opts.mintId(k)] as const));
  const env: ImportEnv = { ctx, secrets: opts.secrets, cardIds };
  return andThen(
    traverse(keys, (k) =>
      map(
        importCard(isRecord(fileCards[k]) ? fileCards[k] : {}, env, { advanced: true }),
        (c) => [cardIds.get(k) ?? '', c] as const,
      ),
    ),
    (cards) => importFlowBody(file, folder, env, { cards: Object.fromEntries(cards) }),
  );
};

/** A mint for importAdvancedFlow from a lock entry: its uuid for a known key, else `fresh()`. */
export const mintFromLock =
  (entry: unknown, fresh: () => string) =>
  (key: string): string => {
    const cards = isRecord(entry) && isRecord(entry.cards) ? entry.cards : {};
    const locked = cards[key];
    return typeof locked === 'string' ? locked : fresh();
  };

export const importStandardFlow = (
  file: Obj,
  folder: string,
  ctx: Context,
  opts: ImportFlowOptions = {},
): Result<Obj> => {
  const env: ImportEnv = { ctx, secrets: opts.secrets };
  const card = (c: Value): Result<Obj> =>
    importCard(isRecord(c) ? c : {}, env, { advanced: false });
  const trigger: Result<Obj> = file.trigger
    ? map(card(file.trigger), (t) => ({ trigger: t }))
    : ok({});
  const list = (k: 'conditions' | 'actions'): Result<Obj> =>
    Array.isArray(file[k])
      ? map(traverse(file[k] as readonly Value[], card), (cs) => ({ [k]: cs }))
      : ok({});
  return andThen(
    traverse([trigger, list('conditions'), list('actions')], (r) => r),
    (parts) => importFlowBody(file, folder, env, Object.assign({}, ...parts) as Obj),
  );
};

/**
 * A standard Flow as apply sends it: every card with `args` (empty ones were dropped on export)
 * and every condition with `inverted`, as homey-api's FlowCard objects have them. `conditions`
 * and `actions` are always sent: the Homey answers HTTP 400 to a standard Flow without them.
 */
export const standardWriteBody = (raw: Obj): Obj => {
  const card = (c: Value, condition: boolean): Obj => {
    const o = isRecord(c) ? c : {};
    return { ...o, args: o.args ?? {}, ...(condition ? { inverted: o.inverted ?? false } : {}) };
  };
  const listOf = (v: Value | undefined): readonly Value[] =>
    Array.isArray(v) ? (v as readonly Value[]) : [];
  return {
    ...raw,
    ...(raw.trigger ? { trigger: card(raw.trigger, false) } : {}),
    conditions: listOf(raw.conditions).map((c) => card(c, true)),
    actions: listOf(raw.actions).map((c) => card(c, false)),
  };
};

/**
 * What a raw flow is once the export's deliberate losses are applied: the computed fields
 * dropped, empty args and outputs dropped, positions on the grid, users, alarms and scripts as
 * { id, name }. raw -> file -> raw equals this (tests).
 */
export const withoutComputed = (raw: Obj): Obj => {
  const card = (c: Value, advanced: boolean): Obj => {
    const o = isRecord(c) ? c : {};
    const cardId = str(o.id ?? '');
    // A user, an alarm and a script keep only { id, name }: what the file names and apply sends.
    const slim = (a: string, x: Value): Value =>
      isRecord(x) && ['user', 'alarm', 'script'].includes(refKind(cardId, a) ?? '')
        ? { id: x.id, name: x.name }
        : x;
    return Object.fromEntries(
      definedEntries(o).flatMap(([k, v]): (readonly [string, Value])[] => {
        if (CARD_COMPUTED.has(k)) return [];
        if (k === 'args' && isEmptyObject(v)) return [];
        if (!advanced && k === 'inverted' && v === false) return [];
        if (advanced && OUTPUTS.includes(k) && Array.isArray(v) && v.length === 0) return [];
        if (advanced && (k === 'x' || k === 'y')) return [[k, snap(v)]];
        if (k === 'args' && isRecord(v)) {
          return [[k, Object.fromEntries(definedEntries(v).map(([a, x]) => [a, slim(a, x)]))]];
        }
        return [[k, v]];
      }),
    );
  };
  const base = Object.fromEntries(definedEntries(raw).filter(([k]) => !FLOW_COMPUTED.has(k)));
  const cards = isRecord(raw.cards)
    ? { cards: Object.fromEntries(definedEntries(raw.cards).map(([id, c]) => [id, card(c, true)])) }
    : {};
  const lists = Object.fromEntries(
    (['conditions', 'actions'] as const).flatMap((k) =>
      Array.isArray(raw[k]) ? [[k, (raw[k] as readonly Value[]).map((c) => card(c, false))]] : [],
    ),
  );
  return {
    ...base,
    ...('folder' in base ? {} : { folder: null }),
    ...cards,
    ...(raw.trigger ? { trigger: card(raw.trigger, false) } : {}),
    ...lists,
  };
};
