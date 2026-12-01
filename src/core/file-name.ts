import { err, ok, type Result } from './result.js';

// Windows refuses these as a file's name, also before an extension (`CON.flow.yml`).
const RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?=\.|$)/i;

/**
 * A name as it may stand in a file name or directory on Linux, macOS and Windows alike: `/`, `\`,
 * control characters and Windows' `:*?"<>|` become `_`; leading spaces and trailing spaces and
 * dots are trimmed; a name Windows reserves (`CON`, `COM1`, …) gets a `_` after it. The exact
 * name stays in the file (a Flow's `name:`); two names that come out alike, also when compared
 * as the file system does (`fileKey`), are an error upstream.
 */
export const fileName = (name: string): Result<string> => {
  const s = String(name)
    // eslint-disable-next-line no-control-regex -- control characters are what this removes
    .replace(/[/\\\x00-\x1f\x7f:*?"<>|]/g, '_')
    .replace(/[\s.]+$/, '')
    .replace(/^\s+/, '')
    .replace(RESERVED, '$1_');
  return !s || s === '.' || s === '..'
    ? err(`name ${JSON.stringify(name)} gives no file name`)
    : ok(s);
};

/**
 * A path as a case-insensitive, normalisation-insensitive file system (macOS, Windows) sees it:
 * two paths with the same key are one file there.
 */
export const fileKey = (path: string): string =>
  path.normalize('NFC').toLowerCase().normalize('NFC');

/** Every directory a path lies in (`a/b/c.yml` -> `a`, `a/b`). */
const directoriesOf = (path: string): readonly string[] =>
  path
    .split('/')
    .slice(0, -1)
    .map((_, i, parts) => parts.slice(0, i + 1).join('/'));

/**
 * The first two paths (or directories they lie in) that are different but one on a case- or
 * normalisation-insensitive file system; none when there are none.
 */
export const fileKeyCollision = (
  paths: readonly string[],
): readonly [string, string] | undefined => {
  const all = [...new Set(paths.flatMap((p) => [...directoriesOf(p), p]))];
  const seen = new Map<string, string>();
  for (const p of all) {
    const twin = seen.get(fileKey(p));
    if (twin !== undefined) return [twin, p];
    seen.set(fileKey(p), p);
  }
  return undefined;
};
