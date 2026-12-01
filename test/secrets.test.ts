// `!secret NAME` from the environment: which names a repository uses, and their resolution.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultConfig } from '../src/core/config.js';
import type { Repo } from '../src/core/repo.js';
import { repoSecretNames, resolveSecrets, secretNamesIn } from '../src/core/secret-env.js';
import { load } from '../src/core/yaml.js';
import { errorOf, unwrap } from './support/helpers.js';

const yaml = (text: string) => unwrap(load(text));

test('secretNamesIn finds every !secret, nested, in order', () => {
  const v = yaml('a: !secret ONE\nb: [x, { c: !secret TWO }]\nd: plain\n');
  assert.deepEqual(secretNamesIn(v ?? undefined), ['ONE', 'TWO']);
});

test('repoSecretNames: the names of variables.yml and every Flow file, once each, sorted', () => {
  const repo: Repo = {
    config: defaultConfig,
    zones: null,
    variables: yaml('- name: a\n  type: string\n  initial: !secret B_KEY\n'),
    devices: null,
    alarms: null,
    scripts: null,
    lock: {},
    hasLock: true,
    flows: [
      {
        path: 'flows/x.flow.yml',
        folder: '',
        type: 'standard',
        file: { name: 'x', h: yaml('!secret A_KEY') },
      },
      {
        path: 'flows/y.flow.yml',
        folder: '',
        type: 'standard',
        file: { name: 'y', h: yaml('!secret B_KEY') },
      },
    ],
  };
  assert.deepEqual(repoSecretNames(repo), ['A_KEY', 'B_KEY']);
});

test('resolveSecrets: values from the lookup; unset, empty and reserved names are errors that list them all', () => {
  const env: Record<string, string> = { A_KEY: 'value-a', B_KEY: '' };
  const lookup = (n: string): string | undefined => env[n];
  assert.deepEqual(unwrap(resolveSecrets(['A_KEY'], lookup)), { A_KEY: 'value-a' });
  assert.deepEqual(unwrap(resolveSecrets([], lookup)), {});
  const missing = errorOf(resolveSecrets(['A_KEY', 'B_KEY', 'C_KEY', 'D_KEY'], lookup));
  assert.match(missing, /^!secret B_KEY, C_KEY, D_KEY: not set in the environment, or empty/);
  assert.ok(!missing.includes('value-a'), 'no value in the message');
  assert.match(
    errorOf(resolveSecrets(['HOMEY_TOKEN', 'A_KEY'], lookup)),
    /^!secret HOMEY_TOKEN: HOMEY_\* variables/,
  );
});
