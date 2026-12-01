// Expected failures as values. Every function of the core that can fail on its input (a reference
// that does not resolve, a file it cannot read back, a lock entry that is broken) returns a
// Result instead of throwing; the shell turns an error into a message and an exit code.

export type Result<T, E = string> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
export const err = <E = string>(error: E): Result<never, E> => ({ ok: false, error });

export const map = <T, U, E>(r: Result<T, E>, f: (value: T) => U): Result<U, E> =>
  r.ok ? ok(f(r.value)) : r;

export const andThen = <T, U, E>(r: Result<T, E>, f: (value: T) => Result<U, E>): Result<U, E> =>
  r.ok ? f(r.value) : r;

export const mapError = <T, E, F>(r: Result<T, E>, f: (error: E) => F): Result<T, F> =>
  r.ok ? r : err(f(r.error));

/**
 * Applies `f` to each item in order and stops at the first error, so the error reported is the
 * one the items' order meets first (what a loop that throws would report).
 */
export const traverse = <T, U, E>(
  items: readonly T[],
  f: (item: T, index: number) => Result<U, E>,
): Result<readonly U[], E> =>
  items.reduce<Result<readonly U[], E>>(
    (acc, item, i) => andThen(acc, (done) => map(f(item, i), (v) => [...done, v])),
    ok([]),
  );

/** All values, or the first error in order. */
export const all = <T, E>(results: readonly Result<T, E>[]): Result<readonly T[], E> =>
  traverse(results, (r) => r);

/** The error of every failed result, in order. */
export const errors = <E>(results: readonly Result<unknown, E>[]): readonly E[] =>
  results.flatMap((r) => (r.ok ? [] : [r.error]));

/** The value, or `fallback` for an error. */
export const unwrapOr = <T, U>(r: Result<T, unknown>, fallback: U): T | U =>
  r.ok ? r.value : fallback;
