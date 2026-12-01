// The plan as text, and the changes apply would execute.
import type { Action, Change, Plan } from './types.js';

const SIGN: Readonly<Record<Action, string>> = {
  create: '+',
  update: '~',
  delete: '-',
  replace: '-/+',
};

const isApplicable =
  (prune: boolean) =>
  (c: Change): boolean =>
    !(c.action === 'delete' && (c.blocked || !prune));

/** The changes apply would execute: a delete only with --prune, and never a blocked one. */
export const applicable = (changes: readonly Change[], { prune = false } = {}): readonly Change[] =>
  changes.filter(isApplicable(prune));

const note = (c: Change, prune: boolean): string => {
  switch (c.action) {
    case 'replace':
      return `  (type change: replaces the ${c.replaces.kind} on the Homey -- delete + create)`;
    case 'delete':
      if (c.blocked) return `  (delete candidate, kept: ${c.blocked})`;
      return prune ? '  (delete: --prune)' : '  (delete candidate: only with --prune)';
    case 'create':
    case 'update':
      return '';
    default: {
      const never: never = c;
      return never;
    }
  }
};

/** The plan as text, grouped by file. Every value shown is the file's text (`!secret NAME`). */
export const renderPlan = ({ changes, warnings }: Plan, { prune = false } = {}): string => {
  const files = [...new Set(changes.map((c) => c.file))];
  const body = files.flatMap((file) => [
    file,
    ...changes
      .filter((c) => c.file === file)
      .flatMap((c) => [
        `  ${SIGN[c.action]} ${c.kind} ${c.name}${note(c, prune)}`,
        ...c.lines.map((l) => `      ${l}`),
      ]),
  ]);
  const count = (pred: (c: Change) => boolean): number => changes.filter(pred).length;
  const applies = isApplicable(prune);
  const kept = count((c) => c.action === 'delete' && !applies(c));
  const replaces = count((c) => c.action === 'replace');
  const summary = !changes.length
    ? 'No changes: the Homey matches the files.'
    : !count(applies)
      ? `Nothing to apply${prune ? '' : ' without --prune'}: ${count((c) => c.action === 'delete')} delete candidate(s) kept.`
      : `Plan: ${count((c) => applies(c) && c.action === 'create')} to create, ${count((c) => applies(c) && c.action === 'update')} to update, ${count((c) => applies(c) && c.action === 'delete')} to delete` +
        `${replaces ? `, ${replaces} type change(s) (delete + create)` : ''}` +
        `${kept ? `; ${kept} delete candidate(s) kept` : ''}.`;
  return [...body, ...warnings.map((w) => `warning: ${w}`), summary].join('\n');
};
