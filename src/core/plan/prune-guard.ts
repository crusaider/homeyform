// What `apply --prune` refuses before it asks: pruning in a directory that is not homeyform's, and
// more deletes in one run than a hand edit plausibly means without `--prune-many`. Both catch the
// same accident -- the wrong --dir, a file emptied or a directory moved by mistake -- before it
// becomes a Homey with nothing left on it.
import { GROUP_DRIVER, VIRTUAL_DRIVERS } from '../drivers.js';
import { values } from '../json.js';
import type { RawLists } from '../raw.js';
import type { Repo } from '../repo.js';
import { isExampleScript } from '../scripts.js';
import { applicable } from './render.js';
import type { Change } from './types.js';

/** More deletes than this in one run need --prune-many. */
export const MANY_DELETES = 10;

/** How many of each kind the Homey has: what "a quarter of a kind" is a quarter of. */
const homeyCounts = (raw: RawLists): Readonly<Record<Change['kind'], number>> => {
  const devices = values(raw.devices);
  return {
    zone: values(raw.zones).length,
    variable: values(raw.variables).length,
    device: devices.filter((d) => d.driverId !== undefined && VIRTUAL_DRIVERS.has(d.driverId))
      .length,
    group: devices.filter((d) => d.driverId === GROUP_DRIVER).length,
    alarm: values(raw.alarms).length,
    script: values(raw.scripts).filter((s) => !isExampleScript(s.name)).length,
    folder: values(raw.folders).length,
    flow: values(raw.flows).length,
    advancedflow: values(raw.advancedflows).length,
  };
};

/**
 * Why `apply --prune` must not go on with these changes; none when it may. A single delete never
 * needs --prune-many; more than MANY_DELETES in all, or more than a quarter of a kind the Homey has
 * (two or more of them), does.
 */
export const pruneRefusals = (
  repo: Repo,
  raw: RawLists,
  changes: readonly Change[],
  { pruneMany = false }: { readonly pruneMany?: boolean } = {},
): readonly string[] => {
  const notOurs =
    repo.zones == null && !repo.hasLock
      ? [
          'this directory has neither zones.yml nor flows.lock.yml, so it is not a directory homeyform exported: --prune would delete what the Homey has and the files lack (check --dir)',
        ]
      : [];
  if (pruneMany) return notOurs;
  const deletes = applicable(changes, { prune: true }).filter((c) => c.action === 'delete');
  const counts = homeyCounts(raw);
  const byKind = new Map<Change['kind'], number>();
  for (const c of deletes) byKind.set(c.kind, (byKind.get(c.kind) ?? 0) + 1);
  const large = [...byKind]
    .filter(([kind, n]) => n > 1 && n * 4 > counts[kind])
    .map(([kind, n]) => `${n} of ${counts[kind]} ${kind}(s)`);
  const many =
    deletes.length > MANY_DELETES || large.length
      ? [
          `${deletes.length} delete(s) in one run${large.length ? `, ${large.join(', ')} on the Homey` : ''}: more than ${MANY_DELETES}, or more than a quarter of a kind, needs --prune-many as well (read the plan first)`,
        ]
      : [];
  return [...notOurs, ...many];
};
