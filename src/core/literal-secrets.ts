// Credentials in clear: refused by export, redacted from the text plan prints.
//
// export writes nothing when any file it is about to write still holds a literal secret. Where
// and why is returned as data (SecretFinding), never the value: the shell turns each finding into
// a message that names the location, the rule, and the homey.yml rule that fixes it.
import { isRecord, type Value } from './json.js';
import { isSecretRef } from './secret.js';
import type { SecretRule } from './secret-rules.js';

/** A rule that is always on, whatever homey.yml says: a credential in clear. */
export interface BuiltinRule {
  readonly id: string;
  /** What a match looks like, for a person. */
  readonly looksLike: string;
  readonly re: RegExp;
  /** A homey.yml `pattern:` that would turn such a value into `!secret`. */
  readonly suggestedPattern: string;
}

export const BUILTIN_RULES: readonly BuiltinRule[] = [
  {
    id: 'authorization-header',
    looksLike: 'an Authorization header with a credential',
    re: /Authorization:\s*(?:Basic|Bearer)\s+[A-Za-z0-9+/=._~-]{8,}/i,
    suggestedPattern: 'Authorization:\\s*(Basic|Bearer)',
  },
  {
    id: 'bearer-token',
    looksLike: 'a bearer token',
    re: /\bBearer\s+[A-Za-z0-9+/=._~-]{20,}/,
    suggestedPattern: 'Bearer\\s',
  },
];

/** Always refused, whatever homey.yml says: a credential in clear. */
export const BUILTIN_SECRET_PATTERNS: readonly RegExp[] = BUILTIN_RULES.map((r) => r.re);

/** Which rule matched: a built-in one, a homey.yml rule's pattern, or the value of a `!secret`. */
export type FindingRule =
  | { readonly kind: 'builtin'; readonly rule: BuiltinRule }
  | { readonly kind: 'pattern'; readonly name: string }
  | { readonly kind: 'value'; readonly name: string };

/** Where in a file. */
export type FindingLocation =
  | { readonly kind: 'variable'; readonly name: string }
  | {
      readonly kind: 'flow';
      readonly flow: string;
      /** cN of an Advanced Flow, `actions[2]` of a standard one; absent for the Flow's own fields. */
      readonly card?: string | undefined;
      readonly arg?: string | undefined;
      /** The rest of the path below the card (or arg), when there is one. */
      readonly path?: string | undefined;
    }
  | { readonly kind: 'path'; readonly path: string }
  | { readonly kind: 'line'; readonly line: number };

export interface SecretFinding {
  readonly file: string;
  readonly location: FindingLocation;
  readonly rule: FindingRule;
}

/** What a file was made from, so a match can be located in terms a reader knows. */
export type FileSource =
  | { readonly kind: 'variables'; readonly value: unknown }
  | { readonly kind: 'flow'; readonly flow: string; readonly value: unknown }
  | { readonly kind: 'yaml'; readonly value: unknown }
  | { readonly kind: 'text' };

export interface ScannedFile {
  readonly path: string;
  readonly text: string;
  readonly source: FileSource;
}

type PathKey = string | number;

interface Leaf {
  readonly path: readonly PathKey[];
  /** The string itself, and `key: value` (a header written as a mapping is matched as a line). */
  readonly texts: readonly string[];
  /** The string is a mapping's key (the last element of `path`), not a value. */
  readonly isKey?: true;
}

const leaves = (v: unknown, path: readonly PathKey[] = []): readonly Leaf[] => {
  if (typeof v === 'string') {
    const key = path.at(-1);
    return [{ path, texts: typeof key === 'string' ? [v, `${key}: ${v}`] : [v] }];
  }
  if (isSecretRef(v)) return [];
  if (Array.isArray(v)) return (v as readonly Value[]).flatMap((x, i) => leaves(x, [...path, i]));
  if (isRecord(v)) {
    return Object.entries(v).flatMap(([k, x]) => [
      { path: [...path, k], texts: [k], isKey: true as const },
      ...leaves(x, [...path, k]),
    ]);
  }
  return [];
};

const yamlPath = (path: readonly PathKey[]): string =>
  path.map((k, i) => (typeof k === 'number' ? `[${k}]` : i === 0 ? k : `.${k}`)).join('') ||
  '(top)';

const locate = (source: FileSource, path: readonly PathKey[]): FindingLocation => {
  switch (source.kind) {
    case 'variables': {
      const [i] = path;
      const list = Array.isArray(source.value) ? (source.value as readonly unknown[]) : [];
      const entry = typeof i === 'number' ? list[i] : undefined;
      return isRecord(entry) && typeof entry.name === 'string'
        ? { kind: 'variable', name: entry.name }
        : { kind: 'path', path: yamlPath(path) };
    }
    case 'flow': {
      // Advanced: cards.cN.…; standard: trigger.…, conditions[i].…, actions[i].…
      const [first, second, ...below] = path;
      const card =
        first === 'cards' && typeof second === 'string'
          ? { card: second, rest: below }
          : first === 'trigger'
            ? { card: 'trigger', rest: path.slice(1) }
            : (first === 'conditions' || first === 'actions') && typeof second === 'number'
              ? { card: `${first}[${second}]`, rest: below }
              : undefined;
      if (!card) return { kind: 'flow', flow: source.flow, path: yamlPath(path) };
      const [field, arg, ...deeper] = card.rest;
      if (field === 'args' && typeof arg === 'string') {
        return {
          kind: 'flow',
          flow: source.flow,
          card: card.card,
          arg,
          ...(deeper.length ? { path: yamlPath(deeper) } : {}),
        };
      }
      return {
        kind: 'flow',
        flow: source.flow,
        card: card.card,
        ...(card.rest.length ? { path: yamlPath(card.rest) } : {}),
      };
    }
    case 'yaml':
    case 'text':
      return { kind: 'path', path: yamlPath(path) };
    default: {
      const never: never = source;
      return never;
    }
  }
};

interface Matcher {
  readonly rule: FindingRule;
  readonly test: (text: string) => boolean;
  /** Where in the file's text it matches (for the line fallback), or -1. */
  readonly indexIn: (text: string) => number;
}

const ruleKey = (r: FindingRule): string =>
  r.kind === 'builtin' ? `builtin:${r.rule.id}` : `${r.kind}:${r.name}`;

/**
 * Every literal secret in the files export is about to write: a match of a homey.yml rule's pattern
 * (in text export cannot replace), of a built-in rule, or a value a rule has turned into `!secret`
 * elsewhere (`seen`, NAME -> value; values shorter than 8 characters are not searched for).
 *
 * The files' values are scanned, so a finding names the variable, Flow, card and argument; the
 * written text is scanned as well, and a match there that no value accounts for is reported by
 * line, so the guard is never weaker than a scan of the text alone.
 */
export const findLiteralSecrets = (
  files: readonly ScannedFile[],
  rules: readonly SecretRule[],
  seen: ReadonlyMap<string, string> = new Map(),
): readonly SecretFinding[] => {
  const byPattern = (rule: FindingRule, re: RegExp): Matcher => ({
    rule,
    test: (t) => re.test(t),
    indexIn: (t) => t.search(re),
  });
  const matchers: readonly Matcher[] = [
    ...[...seen]
      .filter(([, v]) => v.length >= 8)
      .map(([name, v]): Matcher => {
        // In the text, the value may stand JSON-escaped (a double-quoted YAML string).
        const forms = [...new Set([v, JSON.stringify(v).slice(1, -1)])];
        return {
          rule: { kind: 'value', name },
          test: (t) => t.includes(v),
          indexIn: (t) => Math.max(-1, ...forms.map((f) => t.indexOf(f))),
        };
      }),
    ...rules.flatMap((r) =>
      r.pattern ? [byPattern({ kind: 'pattern', name: r.name }, r.pattern)] : [],
    ),
    ...BUILTIN_RULES.map((rule) => byPattern({ kind: 'builtin', rule }, rule.re)),
  ];
  return files.flatMap((file) => {
    const fromValues =
      file.source.kind === 'text'
        ? []
        : leaves(file.source.value).flatMap((leaf) =>
            matchers
              .filter((m) => leaf.texts.some((t) => m.test(t)))
              .map((m) => ({
                file: file.path,
                location: leaf.isKey
                  ? ({ kind: 'path', path: `${yamlPath(leaf.path)} (a key)` } as const)
                  : locate(file.source, leaf.path),
                rule: m.rule,
              })),
          );
    const accounted = new Set(fromValues.map((f) => ruleKey(f.rule)));
    const fromText = matchers.flatMap((m) => {
      if (accounted.has(ruleKey(m.rule))) return [];
      const at = m.indexIn(file.text);
      if (at < 0) return [];
      const line = file.text.slice(0, at).split('\n').length;
      return [{ file: file.path, location: { kind: 'line', line } as const, rule: m.rule }];
    });
    const all = [...fromValues, ...fromText];
    // One finding per location, with the first rule that matched there (the matchers are in order:
    // a `!secret`'s value, homey.yml's patterns, the built-in rules), so one value gives one fix.
    const at = (f: SecretFinding): string => JSON.stringify(f.location);
    return all.filter((f, i) => all.findIndex((g) => at(g) === at(f)) === i);
  });
};

const global = (re: RegExp): RegExp =>
  new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);

/**
 * The plan's text with every literal credential replaced: the Homey's side of a diff is shown in
 * file form, and a value typed into a Flow in the app is a `!secret` only when a homey.yml rule
 * says so. The built-in patterns and the rules' patterns are redacted, as export refuses them.
 */
export const scrubSecrets = (text: string, rules: readonly SecretRule[]): string =>
  [...BUILTIN_SECRET_PATTERNS, ...rules.flatMap((r) => (r.pattern ? [r.pattern] : []))].reduce(
    (out, re) => out.replace(global(re), '<redacted: a literal secret>'),
    text,
  );
