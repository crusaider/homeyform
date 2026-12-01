// The homey.yml rules for a refused export's findings, and adding them to homey.yml: the same
// rule export prints, appended without losing what the file holds (src/core/secret-suggestions.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig } from '../src/core/config.js';
import { HOMEY_YML } from '../src/core/init-files.js';
import { BUILTIN_RULES, type SecretFinding } from '../src/core/literal-secrets.js';
import {
  appendSecretRules,
  rulesToAdd,
  secretRulesText,
  suggestedRule,
  type SuggestedRule,
} from '../src/core/secret-suggestions.js';
import { load } from '../src/core/yaml.js';
import { errorOf, unwrap } from './support/helpers.js';

const header = BUILTIN_RULES[0];
if (header === undefined) throw new Error('no built-in rule');
const builtin = { kind: 'builtin', rule: header } as const;
const onVariable = (name: string): SecretFinding => ({
  file: 'variables.yml',
  location: { kind: 'variable', name },
  rule: builtin,
});
const onCard = (flow: string, arg: string): SecretFinding => ({
  file: `flows/${flow}.advancedflow.yml`,
  location: { kind: 'flow', flow, card: 'c1', arg },
  rule: builtin,
});
const inScript: SecretFinding = {
  file: 'scripts/Print It.js',
  location: { kind: 'line', line: 1 },
  rule: builtin,
};

const VAR: SuggestedRule = { name: 'HUB_AUTH', key: 'variable', value: 'hubAuth' };
const PAT: SuggestedRule = {
  name: 'STUDY_HEADERS',
  key: 'pattern',
  value: header.suggestedPattern,
};

const secretsIn = (text: string): unknown => (unwrap(load(text)) as { secrets?: unknown }).secrets;

test('suggestedRule: a variable, a Flow card with a built-in pattern; null where a rule cannot fix it', () => {
  assert.deepEqual(suggestedRule(onVariable('hubAuth')), VAR);
  assert.deepEqual(suggestedRule(onCard('Study', 'headers')), PAT);
  assert.equal(suggestedRule(inScript), null);
  const byPattern: SecretFinding = { ...onVariable('x'), rule: { kind: 'pattern', name: 'MINE' } };
  assert.equal(suggestedRule(byPattern), null);
  const valueInFlow: SecretFinding = {
    ...onCard('Study', 'h'),
    rule: { kind: 'value', name: 'V' },
  };
  assert.equal(suggestedRule(valueInFlow), null);
  const valueInVariable: SecretFinding = {
    ...onVariable('copy'),
    rule: { kind: 'value', name: 'V' },
  };
  assert.deepEqual(suggestedRule(valueInVariable), { name: 'V', key: 'variable', value: 'copy' });
});

test('rulesToAdd: once each, a taken name gets a suffix, the unfixable are listed', () => {
  const r = rulesToAdd(
    [onVariable('hubAuth'), onVariable('hubAuth'), onCard('Study', 'headers')],
    [],
  );
  assert.deepEqual(r, { rules: [VAR, PAT], unfixable: [] });
  // The same pattern from two Flows is one rule (the first name).
  assert.deepEqual(rulesToAdd([onCard('Study', 'headers'), onCard('Hall', 'headers')], []).rules, [
    PAT,
  ]);
  assert.deepEqual(
    rulesToAdd([onVariable('hubAuth'), onVariable('hub_auth')], ['HUB_AUTH']).rules,
    [
      { ...VAR, name: 'HUB_AUTH_2' },
      { name: 'HUB_AUTH_3', key: 'variable', value: 'hub_auth' },
    ],
  );
  assert.deepEqual(rulesToAdd([onVariable('hubAuth'), inScript], []).unfixable, [inScript]);
});

test("appendSecretRules: init's all-comment homey.yml gets a secrets block, its comments kept", () => {
  const text = unwrap(appendSecretRules(HOMEY_YML, [VAR, PAT]));
  assert.ok(text.startsWith(HOMEY_YML), 'the comments are as they were');
  assert.deepEqual(secretsIn(text), [
    { name: 'HUB_AUTH', variable: 'hubAuth' },
    { name: 'STUDY_HEADERS', pattern: header.suggestedPattern },
  ]);
  const config = unwrap(parseConfig(unwrap(load(text))));
  assert.equal(config.secrets[1]?.pattern?.source, header.suggestedPattern);
  assert.equal(secretRulesText([VAR]), 'secrets:\n  - name: HUB_AUTH\n    variable: hubAuth\n');
});

test('appendSecretRules: an existing list is extended; comments and other keys stay', () => {
  const mine = [
    '# my settings',
    'secrets:',
    '  # the hub',
    '  - name: HUB_BASIC',
    "    pattern: 'Authorization:'",
    '',
    '# the folder',
    'standardFlowFolder: Voice',
    '',
  ].join('\n');
  const text = unwrap(appendSecretRules(mine, [VAR]));
  for (const c of ['# my settings', '# the hub', '# the folder', 'standardFlowFolder: Voice'])
    assert.ok(text.includes(c), c);
  assert.deepEqual(secretsIn(text), [
    { name: 'HUB_BASIC', pattern: 'Authorization:' },
    { name: 'HUB_AUTH', variable: 'hubAuth' },
  ]);
});

test('appendSecretRules: `secrets: []`, `secrets:` alone, no trailing newline, an empty file', () => {
  assert.deepEqual(secretsIn(unwrap(appendSecretRules('secrets: []\n', [VAR]))), [
    { name: 'HUB_AUTH', variable: 'hubAuth' },
  ]);
  const alone = unwrap(appendSecretRules('secrets:\n#   - name: X\nscriptsDir: s\n', [VAR]));
  assert.deepEqual(secretsIn(alone), [{ name: 'HUB_AUTH', variable: 'hubAuth' }]);
  assert.match(alone, /# {3}- name: X/, 'the commented example stays');
  const noNewline = unwrap(appendSecretRules('scriptsDir: s', [VAR]));
  assert.equal((unwrap(load(noNewline)) as { scriptsDir: string }).scriptsDir, 's');
  assert.deepEqual(secretsIn(noNewline), [{ name: 'HUB_AUTH', variable: 'hubAuth' }]);
  assert.deepEqual(secretsIn(unwrap(appendSecretRules('', [VAR]))), [
    { name: 'HUB_AUTH', variable: 'hubAuth' },
  ]);
  assert.match(errorOf(appendSecretRules('secrets: nope\n', [VAR])), /not a list/);
  assert.match(errorOf(appendSecretRules('secrets: [\n', [VAR])), /^homey\.yml: /);
});
