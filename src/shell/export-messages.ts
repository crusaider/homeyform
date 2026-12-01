// What export says when it refuses to write: every literal secret, where it is, which rule found
// it, and the homey.yml rule that fixes it. Never the value, nor any part of it.
import type { ExportError } from '../core/export-tree.js';
import type { FindingLocation, FindingRule, SecretFinding } from '../core/literal-secrets.js';
import { suggestedName, suggestedRule } from '../core/secret-suggestions.js';

export { suggestSecretName } from '../core/secret-suggestions.js';

const where = (f: SecretFinding): string => {
  const l = f.location;
  switch (l.kind) {
    case 'variable':
      return `${f.file}, variable ${JSON.stringify(l.name)}`;
    case 'flow':
      return [
        `${f.file}, Flow ${JSON.stringify(l.flow)}`,
        ...(l.card ? [`card ${l.card}`] : []),
        ...(l.arg ? [`argument ${JSON.stringify(l.arg)}`] : []),
        ...(l.path ? [`at ${l.path}`] : []),
      ].join(', ');
    case 'path':
      return `${f.file}, at ${l.path}`;
    case 'line':
      return `${f.file}, line ${l.line}`;
    default: {
      const never: never = l;
      return never;
    }
  }
};

const why = (r: FindingRule): string => {
  switch (r.kind) {
    case 'builtin':
      return `looks like ${r.rule.looksLike} (built-in rule "${r.rule.id}")`;
    case 'pattern':
      return `matches the pattern of secret rule "${r.name}" in homey.yml, in text export cannot replace`;
    case 'value':
      return `holds the value of !secret ${r.name} in clear`;
    default: {
      const never: never = r;
      return never;
    }
  }
};

const rule = (name: string, key: 'variable' | 'pattern', value: string): readonly string[] => [
  'To fix it, add to homey.yml:',
  '  secrets:',
  `    - name: ${name}`,
  `      ${key}: ${value}`,
];

const then = (name: string): string =>
  `export then writes it as \`!secret ${name}\`, and apply reads it from the environment variable ${name}.`;

const fix = (f: SecretFinding): readonly string[] => {
  const l: FindingLocation = f.location;
  if (f.rule.kind === 'pattern') {
    return [
      `Change it in the Homey app, or narrow the pattern of rule "${f.rule.name}" so that it matches only the secret.`,
    ];
  }
  const name = suggestedName(f);
  if (name !== undefined && l.kind === 'variable')
    return [...rule(name, 'variable', l.name), then(name)];
  if (name !== undefined) {
    // The same rule init would add; a value with no built-in pattern needs one written by hand.
    const s = suggestedRule(f);
    const pattern = s ? `'${s.value}'` : "'<a regular expression that matches this value>'";
    return [
      ...rule(name, 'pattern', pattern),
      'The pattern (a JavaScript regular expression) is tested against every string the export writes;',
      'it must match the secret and nothing that should stay in clear.',
      then(name),
    ];
  }
  return [
    'export cannot replace text here: remove it in the Homey app (in a Flow, keep the secret in a Logic',
    'variable and hide that with a `variable:` rule in homey.yml).',
  ];
};

/** One finding as an indented block: where and why on the first line, the fix below. */
export const formatFinding = (f: SecretFinding): string =>
  [`  ${where(f)}: ${why(f.rule)}`, ...fix(f).map((l) => `    ${l}`)].join('\n');

/** The whole message of a refused export, without the `homeyform export:` prefix. */
export const formatExportError = (e: ExportError): string => {
  switch (e.kind) {
    case 'problem':
      return e.message;
    case 'literal-secrets':
      return [
        `refusing to write anything: ${e.findings.length} literal secret(s) in the files it would write (values not shown)`,
        ...e.findings.map(formatFinding),
      ].join('\n');
    default: {
      const never: never = e;
      return never;
    }
  }
};
