// The sample house (test/fixtures/sample): invented from scratch, in the shapes a Homey's Web API
// returns -- four floors' worth of zones, paired devices, three virtual devices, five Advanced
// Flows (Start blocks, triggers, a disabled one, one that asks a HomeyScript script), the
// HomeyScript scripts (one of them Athom's example) and the seed of their lock. test/fixtures/expected
// is what export writes for it.
import { readFileSync } from 'node:fs';
import type { Value } from '../../src/core/json.js';
import type {
  RawAdvancedFlow,
  RawDevice,
  RawScript,
  RawVariable,
  RawZone,
} from '../../src/core/raw.js';
import { load } from '../../src/core/yaml.js';
import { fixture, unwrap } from './helpers.js';
import type { Mutable } from './synthetic.js';

const json = <T>(name: string): T =>
  JSON.parse(readFileSync(fixture(`sample/${name}.json`), 'utf8')) as T;

export interface SampleLists {
  zones: Record<string, Mutable<RawZone>>;
  devices: Record<string, Mutable<RawDevice>>;
  variables: Record<string, Mutable<RawVariable>>;
  advancedflows: Record<string, Mutable<RawAdvancedFlow>>;
  scripts: Record<string, Mutable<RawScript>>;
}

export const sampleLists = (): SampleLists => ({
  zones: json('zones'),
  devices: json('devices'),
  variables: json('variables'),
  advancedflows: json('advancedflows'),
  scripts: json('scripts'),
});

/** The seed lock: the card uuids the sample's Flows were written with. */
export const seedLock = (): Value =>
  unwrap(load(readFileSync(fixture('sample/flows.lock.yml'), 'utf8'))) ?? {};

/** The secret rule the sample's repository has (homey.yml). */
export const SAMPLE_SECRET_RULE = {
  name: 'DASHBOARD_AUTH_HEADER',
  variable: 'dashboardAuthHeader',
} as const;
