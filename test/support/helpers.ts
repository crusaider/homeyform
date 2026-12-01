// Small helpers the tests share.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import type { ExportError } from '../../src/core/export-tree.js';
import type { Result } from '../../src/core/result.js';
import { formatExportError } from '../../src/shell/export-messages.js';

/**
 * A path under test/fixtures. Tests run from dist/test/, and tsc copies no data files, so the
 * fixtures are read from the source tree: dist/test/support -> the package root.
 */
export const fixture = (p: string): string =>
  fileURLToPath(new URL(`../../../test/fixtures/${p}`, import.meta.url));

/** The value of a result the test expects to succeed. */
export const unwrap = <T, E = string>(r: Result<T, E>): T => {
  if (!r.ok) assert.fail(`expected a value, got the error: ${messageOf(r.error)}`);
  return r.value;
};

/** The error of a result the test expects to fail. */
export const errorOf = <E = string>(r: Result<unknown, E>): string => {
  if (r.ok) assert.fail('expected an error, got a value');
  return messageOf(r.error);
};

/** An error as text: a string as it is, an export's error as the CLI would print it. */
const messageOf = (e: unknown): string =>
  typeof e === 'string' ? e : formatExportError(e as ExportError);
