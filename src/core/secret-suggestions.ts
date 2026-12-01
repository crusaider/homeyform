// The homey.yml rule that fixes a literal secret export found, as data: export's message prints
// it (src/shell/export-messages.ts), and init can append it to homey.yml when the user says yes.
// One function for both, so the rule shown and the rule written cannot differ. Never a value.
import { isMap, isScalar, isSeq, parseDocument, stringify } from 'yaml';
import { parseConfig } from './config.js';
import type { SecretFinding } from './literal-secrets.js';
import { err, ok, type Result } from './result.js';
import { load } from './yaml.js';

/** A `!secret` name suggested from a variable's or a Flow argument's name: UPPER_SNAKE_CASE. */
export const suggestSecretName = (...parts: readonly string[]): string => {
  const words = parts
    .join(' ')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  const name = words.join('_').toUpperCase();
  return /^[A-Z]/.test(name) ? name : `SECRET_${name || 'VALUE'}`;
};

/** A rule for homey.yml's `secrets:`: `{ name, variable }` or `{ name, pattern }`. */
export interface SuggestedRule {
  readonly name: string;
  readonly key: 'variable' | 'pattern';
  readonly value: string;
}

/**
 * The name a finding's rule would get: the existing rule's, when the finding is a value a rule
 * already hides elsewhere; else one made from where it is. Undefined where no rule can fix it.
 */
export const suggestedName = (f: SecretFinding): string | undefined => {
  const l = f.location;
  if (f.rule.kind === 'pattern') return undefined;
  if (l.kind === 'variable')
    return f.rule.kind === 'value' ? f.rule.name : suggestSecretName(l.name);
  if (l.kind === 'flow' && l.card)
    return f.rule.kind === 'value' ? f.rule.name : suggestSecretName(l.flow, l.arg ?? l.card);
  return undefined;
};

/**
 * The complete rule that fixes a finding, or null: a homey.yml pattern that matched (narrow it by
 * hand), a value in a Flow with no built-in pattern for it (a pattern must be written by hand),
 * text export cannot replace (a script, a key).
 */
export const suggestedRule = (f: SecretFinding): SuggestedRule | null => {
  const name = suggestedName(f);
  const l = f.location;
  if (name === undefined) return null;
  if (l.kind === 'variable') return { name, key: 'variable', value: l.name };
  return f.rule.kind === 'builtin'
    ? { name, key: 'pattern', value: f.rule.rule.suggestedPattern }
    : null;
};

const sameRule = (a: SuggestedRule, b: SuggestedRule): boolean =>
  a.key === b.key && a.value === b.value;

/**
 * The rules for a refused export's findings, once each: a pattern or variable already suggested
 * is not repeated, and a new name already used (in homey.yml, or by another rule here) gets a
 * suffix, so no name stands for two values by accident.
 * @param taken the names homey.yml's rules already have
 * @returns the rules, and the findings no rule can fix (when there are any, the user must act)
 */
export const rulesToAdd = (
  findings: readonly SecretFinding[],
  taken: readonly string[],
): { readonly rules: readonly SuggestedRule[]; readonly unfixable: readonly SecretFinding[] } => {
  const unfixable = findings.filter((f) => suggestedRule(f) === null);
  const rules = findings.reduce<readonly SuggestedRule[]>((acc, f) => {
    const r = suggestedRule(f);
    if (r === null || acc.some((a) => sameRule(a, r))) return acc;
    // A value-rule's name is meant to be the existing one: the same secret, somewhere else.
    if (f.rule.kind === 'value') return [...acc, r];
    const used = new Set([...taken, ...acc.map((a) => a.name)]);
    const free = [r.name, ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${r.name}_${n}`)].find(
      (n) => !used.has(n),
    );
    return [...acc, { ...r, name: free ?? `${r.name}_${acc.length + 10}` }];
  }, []);
  return { rules, unfixable };
};

const asItem = (r: SuggestedRule): Record<string, string> => ({ name: r.name, [r.key]: r.value });

/** The rules as a `secrets:` block of homey.yml, as init shows them before it asks. */
export const secretRulesText = (rules: readonly SuggestedRule[]): string =>
  stringify({ secrets: rules.map(asItem) }, { lineWidth: 0 });

const secretsOf = (text: string): Result<readonly unknown[]> => {
  const v = load(text);
  if (!v.ok) return err(`homey.yml: ${v.error}`);
  const doc = v.value;
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) return ok([]);
  const s = (doc as Record<string, unknown>).secrets;
  return ok(Array.isArray(s) ? s : []);
};

/**
 * homey.yml's text with `rules` added to its `secrets:` list, comments and the rest kept: a new
 * `secrets:` block appended when there is none (the file init writes is all comments), else the
 * items added to the list that is there. The result is read back: it must parse as a valid
 * homey.yml whose rules are the old ones followed by these, or it is an error.
 */
export const appendSecretRules = (
  text: string,
  rules: readonly SuggestedRule[],
): Result<string> => {
  const before = secretsOf(text);
  if (!before.ok) return before;
  const doc = parseDocument(text);
  const contents = doc.contents;
  const current = isMap(contents) ? contents.get('secrets', true) : undefined;
  const items = rules.map(asItem);
  const appended = (): string => {
    const gap = text === '' ? '' : text.endsWith('\n') ? '\n' : '\n\n';
    return `${text}${gap}${secretRulesText(rules)}`;
  };
  const edited = (): Result<string> => {
    if (isSeq(current)) {
      for (const item of items) current.items.push(doc.createNode(item));
      current.flow = false;
      return ok(doc.toString({ lineWidth: 0 }));
    }
    if (isMap(contents) && isScalar(current) && current.value === null) {
      // `secrets:` with nothing after it (perhaps commented-out examples): the list replaces the
      // empty value, and takes over its comments.
      const list = doc.createNode(items);
      list.commentBefore = current.commentBefore ?? current.comment ?? null;
      doc.set('secrets', list);
      return ok(doc.toString({ lineWidth: 0 }));
    }
    return err('homey.yml: secrets is not a list');
  };
  const result =
    contents === null || (isMap(contents) && current === undefined) ? ok(appended()) : edited();
  if (!result.ok) return result;
  const after = secretsOf(result.value);
  const config = load(result.value);
  if (
    !after.ok ||
    !config.ok ||
    !parseConfig(config.value).ok ||
    JSON.stringify(after.value) !== JSON.stringify([...before.value, ...items])
  )
    return err('homey.yml: the rules could not be added safely; add them by hand');
  return result;
};
