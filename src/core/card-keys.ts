// Sticky card keys (flows.lock.yml). An Advanced Flow's cards are keyed by uuid on the Homey; a
// file names them c1, c2, … so that diffs stay readable.
import { byString, isRecord, str, values } from './json.js';
import { snap } from './grid.js';
import type { RawCard } from './raw.js';
import { andThen, err, ok, type Result } from './result.js';

export const KEY_RE = /^c([1-9]\d*)$/;

/** The number of a card key (c12 -> 12); 0 for anything that is not a key. */
export const keyNumber = (key: string): number => Number(KEY_RE.exec(key)?.[1] ?? 0);

export const byKeyNumber = (a: string, b: string): number => keyNumber(a) - keyNumber(b);

/** An Advanced Flow's entry in flows.lock.yml (`id` is the Flow's on the Homey, when known). */
export interface LockEntry {
  readonly id?: string;
  readonly next: number;
  readonly cards: Readonly<Record<string, string>>;
}

/** The order of an Advanced Flow's cards: type, then y, then x (both on the grid), then uuid. */
export const cardOrder = (cards: Readonly<Record<string, RawCard>>): readonly string[] =>
  Object.entries(cards)
    .map(([uuid, c]) => ({
      uuid,
      type: String(c.type ?? ''),
      y: snap(c.y ?? 0),
      x: snap(c.x ?? 0),
    }))
    .toSorted(
      (a, b) => byString(a.type, b.type) || a.y - b.y || a.x - b.x || (a.uuid < b.uuid ? -1 : 1),
    )
    .map((c) => c.uuid);

/** The lock's cards as written: keys in numeric order (c2 before c10). */
export const lockCards = (keys: ReadonlyMap<string, string>): Readonly<Record<string, string>> =>
  Object.fromEntries(
    [...keys].map(([uuid, key]) => [key, uuid] as const).toSorted(([a], [b]) => byKeyNumber(a, b)),
  );

interface Seed {
  readonly next: number;
  readonly keys: ReadonlyMap<string, string>;
  readonly uuids: ReadonlySet<string>;
}

/** The keys a lock entry keeps for the cards still there, and its high-water mark. */
const fromEntry = (cards: Readonly<Record<string, RawCard>>, entry: unknown): Result<Seed> => {
  const empty: Seed = { next: 1, keys: new Map(), uuids: new Set() };
  if (!isRecord(entry)) return ok(empty);
  const next = entry.next;
  if (next != null && !(Number.isInteger(next) && (next as number) >= 1)) {
    return err(`flows.lock.yml: next ${JSON.stringify(next)} is not a positive integer`);
  }
  const lockCardsOf = isRecord(entry.cards) ? entry.cards : {};
  return Object.entries(lockCardsOf).reduce<Result<Seed>>(
    (acc, [key, uuidValue]) =>
      andThen(acc, (s) => {
        const uuid = str(uuidValue);
        if (!KEY_RE.test(key))
          return err(`flows.lock.yml: card key ${JSON.stringify(key)} is not cN`);
        if (s.uuids.has(uuid)) return err(`flows.lock.yml: card ${uuid} has two keys`);
        return ok({
          next: Math.max(s.next, keyNumber(key) + 1),
          keys: uuid in cards ? new Map(s.keys).set(uuid, key) : s.keys,
          uuids: new Set(s.uuids).add(uuid),
        });
      }),
    ok({ ...empty, next: (next as number | null | undefined) ?? 1 }),
  );
};

/**
 * A card whose uuid is in the flow's lock entry keeps its key; new cards get the next numbers
 * after the highest ever used (`next`), among themselves in (type, y, x) order; a removed card's
 * key is retired with it and never handed out again. Without an entry (the first export) every
 * card is new, which is the plain (type, y, x) order.
 * @returns keys: uuid -> key; lock: the entry to write back.
 */
export const assignCardKeys = (
  cards: Readonly<Record<string, RawCard>>,
  entry: unknown,
): Result<{ readonly keys: ReadonlyMap<string, string>; readonly lock: LockEntry }> =>
  andThen(fromEntry(cards, entry), (seed) => {
    const fresh = cardOrder(cards).filter((uuid) => !seed.keys.has(uuid));
    const keys = new Map([
      ...seed.keys,
      ...fresh.map((uuid, i) => [uuid, `c${seed.next + i}`] as const),
    ]);
    return ok({ keys, lock: { next: seed.next + fresh.length, cards: lockCards(keys) } });
  });

/** The uuid of every key of a lock entry. */
export const lockedUuids = (entry: unknown): readonly string[] =>
  isRecord(entry) && isRecord(entry.cards) ? values(entry.cards).map(String) : [];
