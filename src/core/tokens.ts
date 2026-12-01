// References inside free text, and the environment the flow converters share.
//
// Inside free text the Homey writes `[[homey:device:<id>|<capability>]]` and
// `[[homey:manager:logic|<variable id>]]`; an Advanced Flow card's own tokens are
// `[[<kind>::<card uuid>::<token>]]` (kind: card, trigger). In a file they are
// `[[device:<zone path>|<device name>|<capability>]]`, `[[var:<name>]]` and `[[<kind>:cN:<token>]]`.
// Only text inside `[[…]]` is rewritten, so ordinary text that happens to look like a reference is
// left alone.
import type { Context } from './context.js';
import { andThen, err, map, ok, traverse, type Result } from './result.js';
import type { SecretRule } from './secret-rules.js';

export const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/** A `!secret` name -> its value, or undefined when there is none. */
export type SecretLookup = (name: string) => string | undefined;

/** What the raw -> file direction needs. `cardKeys`: card uuid -> cN (Advanced Flows only). */
export interface ExportEnv {
  readonly ctx: Context;
  readonly rules: readonly SecretRule[];
  readonly cardKeys?: ReadonlyMap<string, string>;
}

/** What the file -> raw direction needs. `cardIds`: cN -> card uuid (Advanced Flows only). */
export interface ImportEnv {
  readonly ctx: Context;
  readonly secrets?: SecretLookup | undefined;
  readonly cardIds?: ReadonlyMap<string, string>;
}

const RAW_DEVICE_TOKEN = new RegExp(`\\[\\[homey:device:(${UUID})\\|([^\\]]*)\\]\\]`, 'gi');
const RAW_VAR_TOKEN = new RegExp(`\\[\\[homey:manager:logic\\|(${UUID})\\]\\]`, 'gi');
const RAW_CARD_TOKEN = new RegExp(`\\[\\[([A-Za-z]+)::(${UUID})::([^\\]]*)\\]\\]`, 'gi');
const FILE_DEVICE_TOKEN = /\[\[device:([^|\]]*)\|([^|\]]*)\|([^\]]*)\]\]/g;
const FILE_VAR_TOKEN = /\[\[var:([^\]]*)\]\]/g;
const FILE_CARD_TOKEN = /\[\[([A-Za-z]+):(c\d+):([^\]]*)\]\]/g;

/**
 * `String.replace` with a replacement that can fail: every match is resolved in order (the first
 * failure is the error), then the string is put together.
 */
export const replaceAll = (
  s: string,
  re: RegExp,
  replace: (groups: readonly string[]) => Result<string>,
): Result<string> => {
  const matches = [...s.matchAll(re)];
  return map(
    traverse(matches, (m) => replace(m.slice(1).map((g) => g ?? ''))),
    (replacements) => {
      const joined = matches.reduce(
        (acc, m, i) => ({
          text: acc.text + s.slice(acc.at, m.index) + (replacements[i] ?? ''),
          at: m.index + m[0].length,
        }),
        { text: '', at: 0 },
      );
      return joined.text + s.slice(joined.at);
    },
  );
};

const tokenSafe = (s: string, what: string): Result<string> =>
  /[|\]]/.test(s)
    ? err(`${what} ${JSON.stringify(s)}: a "|" or "]" cannot stand in a [[…]] token`)
    : ok(s);

/** A card uuid -> its key in this Flow. */
export const cardKey = (uuid: string, env: ExportEnv, what: string): Result<string> => {
  if (!env.cardKeys) return err(`${what}: a card reference outside an Advanced Flow`);
  const key = env.cardKeys.get(uuid);
  return key ? ok(key) : err(`${what}: no such card in this Flow`);
};

/** A card key -> its uuid in this Flow. */
export const cardUuid = (key: string, env: ImportEnv, what: string): Result<string> => {
  if (!env.cardIds) return err(`${what}: a card reference outside an Advanced Flow`);
  const id = env.cardIds.get(key);
  return id ? ok(id) : err(`${what}: no such card in this Flow`);
};

export const exportString = (s: string, env: ExportEnv): Result<string> =>
  andThen(
    replaceAll(s, RAW_DEVICE_TOKEN, ([id = '', cap = '']) =>
      andThen(env.ctx.deviceRef(id), (ref) =>
        andThen(tokenSafe(ref.zone, 'zone path'), (zone) =>
          map(tokenSafe(ref.name, 'device name'), (name) => `[[device:${zone}|${name}|${cap}]]`),
        ),
      ),
    ),
    (s1) =>
      andThen(
        replaceAll(s1, RAW_VAR_TOKEN, ([id = '']) =>
          andThen(env.ctx.variableName(id), (name) =>
            map(tokenSafe(name, 'variable name'), (n) => `[[var:${n}]]`),
          ),
        ),
        (s2) =>
          replaceAll(s2, RAW_CARD_TOKEN, ([kind = '', uuid = '', tok = '']) =>
            map(cardKey(uuid, env, `token ${kind}::${uuid}`), (key) => `[[${kind}:${key}:${tok}]]`),
          ),
      ),
  );

export const importString = (s: string, env: ImportEnv): Result<string> =>
  andThen(
    replaceAll(s, FILE_DEVICE_TOKEN, ([zone = '', name = '', cap = '']) =>
      map(env.ctx.deviceId({ zone, name }), (id) => `[[homey:device:${id}|${cap}]]`),
    ),
    (s1) =>
      andThen(
        replaceAll(s1, FILE_VAR_TOKEN, ([name = '']) =>
          map(env.ctx.variableId(name), (id) => `[[homey:manager:logic|${id}]]`),
        ),
        (s2) =>
          replaceAll(s2, FILE_CARD_TOKEN, ([kind = '', key = '', tok = '']) =>
            map(cardUuid(key, env, `token ${kind}:${key}`), (id) => `[[${kind}::${id}::${tok}]]`),
          ),
      ),
  );
