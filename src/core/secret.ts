// `!secret NAME` in a file: a reference to a value kept outside the repository (apply reads it
// from the environment variable NAME), the one custom YAML tag. A SecretRef is plain data branded with a symbol, so that no value an app
// defines (an object with a `name`) can be taken for one.
import { err, ok, type Result } from './result.js';

const SECRET = Symbol.for('homeyform.secret');

export interface SecretRef {
  readonly [SECRET]: true;
  readonly name: string;
}

export const SECRET_NAME = /^[A-Z][A-Z0-9_]*$/;

export const secretRef = (name: string): Result<SecretRef> =>
  SECRET_NAME.test(name)
    ? ok(Object.freeze({ [SECRET]: true as const, name }))
    : err(`!secret: bad name ${JSON.stringify(name)}`);

export const isSecretRef = (v: unknown): v is SecretRef =>
  typeof v === 'object' && v !== null && (v as { [SECRET]?: unknown })[SECRET] === true;
