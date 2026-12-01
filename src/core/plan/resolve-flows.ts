// The last step of a plan: every reference in the selected Flow files is resolved against the
// projected lists (the Homey's plus what this plan creates), and each Flow becomes a create, an
// update with its diff, or a type change. A Flow on the Homey that starts a Flow whose type
// changes is written again, re-resolved to the new id and type.
import { buildContext, type Context } from '../context.js';
import { importAdvancedFlow, importStandardFlow } from '../flows.js';
import { isRecord, values, str } from '../json.js';
import type { RawFlow, RawLists } from '../raw.js';
import type { SecretRule } from '../secret-rules.js';
import { cardLabel, yamlLines } from './diff.js';
import { compareFlow, flowTargets, startedIds } from './compare-flow.js';
import type { MatchedFlow } from './plan-flows.js';
import { PENDING, type Projected } from './step.js';
import type { Change, FlowChange, FlowWrite } from './types.js';
import type { FlowFile } from '../repo.js';

/** A placeholder for every `!secret`: plan resolves references, it never needs a value. */
const placeholderSecret = (name: string): string => `\u0000secret:${name}`;

/** The projection with every pending device zone resolved; a zone that is not there is an error. */
export const resolveProjection = (
  projected: Projected,
): { readonly projected: Projected; readonly errors: readonly string[] } => {
  const errors: string[] = [];
  const zoneCtx = buildContext({ zones: projected.zones });
  if (!zoneCtx.ok) errors.push(`zones: ${zoneCtx.error}`);
  const devices = projected.devices.flatMap((d) => {
    if (!d.zone.startsWith(PENDING)) return [d];
    const path = d.zone.slice(PENDING.length);
    if (!zoneCtx.ok) return [];
    const id = zoneCtx.value.zoneId(path);
    if (!id.ok) {
      errors.push(`devices.yml: ${path} / ${JSON.stringify(d.name)}: ${id.error}`);
      return [];
    }
    return [{ ...d, zone: id.value }];
  });
  return { projected: { ...projected, devices }, errors };
};

const what = (t: 'advanced' | 'standard'): string =>
  t === 'advanced' ? 'Advanced Flow' : 'standard Flow';

export const resolveFlows = (
  matched: readonly MatchedFlow[],
  raw: RawLists,
  live: Context,
  projected: Projected,
  rules: readonly SecretRule[],
  fileByName: ReadonlyMap<string, FlowFile>,
): { readonly changes: readonly Change[]; readonly errors: readonly string[] } => {
  const errors: string[] = [];
  const ctx = buildContext(projected);
  if (!ctx.ok) return { changes: [], errors: [`the projected lists: ${ctx.error}`] };
  const changes: FlowChange[] = [];
  // Every Homey Flow with a file in this plan, by id: a Flow that starts a replaced one is written
  // again even when its file has no difference (its card holds the old id and type).
  const updated = new Map<string, FlowChange>();
  const unchanged = new Map<string, FlowChange>();
  for (const fc of matched) {
    const { f, cur, replaces } = fc;
    const standard = f.type === 'standard';
    const resolved = standard
      ? importStandardFlow(f.file, f.folder, ctx.value, { secrets: placeholderSecret })
      : importAdvancedFlow(f.file, f.folder, ctx.value, {
          secrets: placeholderSecret,
          mintId: (k) => fc.cardIds?.get(k) ?? '',
        });
    if (!resolved.ok) {
      errors.push(`${f.path}: ${resolved.error}`);
      continue;
    }
    const base: FlowWrite = {
      kind: standard ? 'flow' : 'advancedflow',
      file: f.path,
      name: str(f.file.name),
      flowFile: f.file,
      folder: f.folder,
      cardIds: fc.cardIds,
      entry: fc.entry,
      oldLockPath: fc.oldLockPath,
      targets: flowTargets(f.file),
      lines: [],
    };
    const newLines = (): readonly string[] =>
      standard
        ? yamlLines(f.file).map((l) => `+ ${l}`)
        : Object.entries(isRecord(f.file.cards) ? f.file.cards : {}).map(
            ([k, c]) => `+ ${cardLabel(k, isRecord(c) ? c : {})}`,
          );
    if (replaces) {
      changes.push({
        ...base,
        action: 'replace',
        replaces,
        lines: [
          `type change ${replaces.type} → ${f.type}: Homey cannot convert a Flow in place -- apply creates the ${what(f.type)}, then deletes the ${what(replaces.type)} (its id changes; Flows that start it are written again)`,
          ...newLines(),
        ],
      });
      continue;
    }
    if (!cur) {
      changes.push({ ...base, action: 'create', lines: newLines() });
      continue;
    }
    // The Homey's version is read against the Homey's own lists: it holds only the Homey's ids.
    const compared = compareFlow(f, cur, live, {
      rules,
      entry: fc.entry,
      cardIds: fc.cardIds,
      standard,
    });
    if (!compared.ok) {
      errors.push(`${f.path}: ${compared.error}`);
      continue;
    }
    const lines = compared.value;
    const c: FlowChange = { ...base, action: 'update', id: cur.id, current: cur, lines };
    if (lines.length) {
      changes.push(c);
      updated.set(cur.id, c);
    } else unchanged.set(cur.id, c);
  }

  // Homey Flows that start a Flow this plan replaces: written again, resolved to the new id and type.
  const replaced = new Map(
    changes.flatMap((c) => (c.action === 'replace' ? [[c.replaces.id, c] as const] : [])),
  );
  const notes = new Map<string, readonly string[]>();
  const appended: string[] = [];
  if (replaced.size) {
    for (const [list, type] of [
      [values(raw.advancedflows) as readonly RawFlow[], 'advanced'],
      [values(raw.flows) as readonly RawFlow[], 'standard'],
    ] as const) {
      for (const cur of list) {
        if (replaced.has(cur.id)) continue; // replaced itself: written from its file
        const starts = [...new Set(startedIds(cur).filter((id) => replaced.has(id)))].flatMap(
          (id) => {
            const r = replaced.get(id);
            return r ? [r] : [];
          },
        );
        if (!starts.length) continue;
        if (!updated.has(cur.id) && !unchanged.has(cur.id)) {
          const f = fileByName.get(cur.name);
          const noFile = !f || f.type !== type;
          errors.push(
            `${what(type)} ${JSON.stringify(cur.name)} on the Homey starts ${starts.map((r) => JSON.stringify(r.name)).join(', ')}, whose type changes, but ${noFile ? 'it has no file' : 'its file is not among the paths'}: it would keep the deleted id -- ${noFile ? 'export it first' : 'add its file to the paths'}`,
          );
          continue;
        }
        notes.set(cur.id, [
          ...(notes.get(cur.id) ?? []),
          ...starts.map(
            (r) =>
              `args.flow ${r.name}: re-resolved to the new ${r.kind === 'flow' ? 'standard' : 'Advanced'} Flow (type change)`,
          ),
        ]);
        if (!updated.has(cur.id) && !appended.includes(cur.id)) appended.push(cur.id);
      }
    }
  }
  const withNotes = (c: FlowChange): FlowChange =>
    c.action === 'update' && notes.has(c.id)
      ? { ...c, lines: [...c.lines, ...(notes.get(c.id) ?? [])] }
      : c;
  return {
    changes: [
      ...changes.map(withNotes),
      ...appended.flatMap((id) => {
        const c = unchanged.get(id);
        return c ? [withNotes(c)] : [];
      }),
    ],
    errors,
  };
};
