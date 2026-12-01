// A Flow's diff in file form: the Homey's Flow goes through the export (with the lock and
// homey.yml's secret rules), so a `!secret` compares by name, cards by their sticky key and uuid,
// and a difference only in x/y is no difference (the layout belongs to the app).
import type { Context } from '../context.js';
import { exportAdvancedFlow, exportStandardFlow } from '../flows.js';
import { isRecord, type Obj, type Value, str } from '../json.js';
import { lockedUuids } from '../card-keys.js';
import type { RawAdvancedFlow, RawFlow, RawStandardFlow } from '../raw.js';
import { andThen, err, map, ok, type Result } from '../result.js';
import { checkHits, type SecretRule } from '../secret-rules.js';
import type { FlowFile } from '../repo.js';
import { dump, load } from '../yaml.js';
import { canon, cardLabel, indent, lineDiff, same, show, withoutXY, yamlLines } from './diff.js';

const listOf = (v: Value | undefined): readonly Value[] =>
  Array.isArray(v) ? (v as readonly Value[]) : [];
const cardOf = (v: Value | undefined): Obj => (isRecord(v) ? v : {});

/**
 * A standard Flow's trigger, conditions or actions, per card: the cards are a list without ids,
 * so cards are paired by position when the count is the same, else by a longest common
 * subsequence of whole cards (what is left over is added or removed).
 */
const standardCardDiff = (
  k: string,
  a: Value | undefined,
  b: Value | undefined,
): readonly string[] => {
  const label = (i: number, c: Value | undefined): string => {
    const card = cardOf(c);
    return `${k === 'trigger' ? k : `${k}[${i}]`} ${cardLabel('', card)}${card.group ? ` (${str(card.group)})` : ''}`;
  };
  const changed = (i: number, x: Value | undefined, y: Value | undefined): readonly string[] => [
    `~ ${label(i, y)}`,
    ...indent(
      lineDiff(yamlLines(x ?? null), yamlLines(y ?? null)).filter((l) => !l.startsWith('  ')),
    ),
  ];
  if (k === 'trigger' || !Array.isArray(a) || !Array.isArray(b)) return changed(0, a, b);
  const as = a as readonly Value[];
  const bs = b as readonly Value[];
  if (as.length === bs.length)
    return bs.flatMap((y, i) => (same(as[i], y) ? [] : changed(i, as[i], y)));
  // Walk the diff of whole cards with a cursor into each list.
  const at = { i: 0, j: 0 };
  return lineDiff(as.map(canon), bs.map(canon)).flatMap((l) => {
    if (l.startsWith('  ')) {
      at.i++;
      at.j++;
      return [];
    }
    if (l.startsWith('- ')) return [`- ${label(at.i, as[at.i++])}  (removed)`];
    const j = at.j++;
    return [`+ ${label(j, bs[j])}  (new card)`, ...indent(yamlLines(bs[j]).map((x) => `+ ${x}`))];
  });
};

interface Exported {
  readonly folder: string;
  readonly file: Obj;
  readonly cardIds?: ReadonlyMap<string, string>;
}

const exportCurrent = (
  cur: RawFlow,
  ctx: Context,
  rules: readonly SecretRule[],
  entry: Value | undefined,
  standard: boolean,
): Result<Exported> =>
  standard
    ? andThen(exportStandardFlow(cur as RawStandardFlow, ctx, { rules }), (x) =>
        map(checkHits(x.hits), () => x),
      )
    : andThen(exportAdvancedFlow(cur as RawAdvancedFlow, ctx, { rules, lock: entry }), (x) =>
        map(checkHits(x.hits), () => x),
      );

/**
 * The lines of a Flow's diff; none when the file and the Homey agree (positions ignored). An error
 * when the Homey's version cannot be read in file form (plan-flows leaves such a Flow not managed
 * before it gets here; never "apply writes the file's" over a Flow no one has seen).
 */
export const compareFlow = (
  f: FlowFile,
  cur: RawFlow,
  ctx: Context,
  opts: {
    readonly rules: readonly SecretRule[];
    readonly entry: Value | undefined;
    readonly cardIds: ReadonlyMap<string, string> | undefined;
    readonly standard: boolean;
  },
): Result<readonly string[]> => {
  const exp = exportCurrent(cur, ctx, opts.rules, opts.entry, opts.standard);
  if (!exp.ok) return err(`the Homey's version cannot be read in file form: ${exp.error}`);
  const reloaded = load(dump(exp.value.file));
  const curFile: Obj = reloaded.ok && isRecord(reloaded.value) ? reloaded.value : {};
  const keys = [...new Set([...Object.keys(f.file), ...Object.keys(curFile)])].filter(
    (k) => k !== 'cards',
  );
  const fieldLines = keys.flatMap((k): readonly string[] => {
    if (same(f.file[k], curFile[k])) return [];
    if (opts.standard && ['trigger', 'conditions', 'actions'].includes(k)) {
      return standardCardDiff(k, curFile[k], f.file[k]);
    }
    return [`${k}: ${show(curFile[k])} → ${show(f.file[k])}`];
  });
  const folderLines =
    exp.value.folder !== f.folder
      ? [`folder: ${exp.value.folder || '(top level)'} → ${f.folder || '(top level)'}`]
      : [];
  if (opts.standard) return ok([...fieldLines, ...folderLines]);
  const curKeyOf = new Map(
    [...(exp.value.cardIds ?? [])].map(([key, uuid]) => [uuid, key] as const),
  );
  const curCards = cardOf(curFile.cards);
  const fileCards = Object.entries(cardOf(f.file.cards));
  const wanted = new Set(fileCards.map(([k]) => opts.cardIds?.get(k)));
  const cardLines = fileCards.flatMap(([k, card]): readonly string[] => {
    const curKey = curKeyOf.get(opts.cardIds?.get(k) ?? '');
    if (!curKey) {
      return [
        `+ ${cardLabel(k, cardOf(card))}  (new card)`,
        ...indent(yamlLines(withoutXY(card)).map((l) => `+ ${l}`)),
      ];
    }
    const a = withoutXY(curCards[curKey]);
    const b = withoutXY(card);
    return same(a, b)
      ? []
      : [
          `~ ${cardLabel(k, cardOf(card))}`,
          ...indent(lineDiff(yamlLines(a), yamlLines(b)).filter((l) => !l.startsWith('  '))),
        ];
  });
  const locked = lockedUuids(opts.entry);
  const removedLines = [...curKeyOf]
    .filter(([uuid]) => !wanted.has(uuid))
    .map(
      ([uuid, key]) =>
        `- ${cardLabel(locked.includes(uuid) ? key : '', cardOf(curCards[key]))}  (card on the Homey, not in the file: removed)`,
    );
  return ok([...fieldLines, ...folderLines, ...cardLines, ...removedLines]);
};

/** Names of the Flows a Flow file starts (`args.flow` of a manager card), either type. */
export const flowTargets = (file: Obj): readonly string[] => {
  const cards = [
    ...Object.values(cardOf(file.cards)),
    file.trigger,
    ...listOf(file.conditions),
    ...listOf(file.actions),
  ];
  return [
    ...new Set(
      cards.flatMap((c) => {
        const card = cardOf(c);
        const flow = cardOf(card.args).flow;
        return str(card.card ?? '').startsWith('homey:manager:') && typeof flow === 'string'
          ? [flow]
          : [];
      }),
    ),
  ];
};

/** The ids of the Flows a raw Flow starts (`args.flow.id` of a manager card), either type. */
export const startedIds = (raw: RawFlow): readonly string[] => {
  const cards = [
    ...Object.values(cardOf(raw.cards)),
    raw.trigger,
    ...listOf(raw.conditions),
    ...listOf(raw.actions),
  ];
  return cards.flatMap((c) => {
    const card = cardOf(c);
    const flow = cardOf(cardOf(card.args).flow);
    return str(card.id ?? '').startsWith('homey:manager:') && typeof flow.id === 'string'
      ? [flow.id]
      : [];
  });
};
