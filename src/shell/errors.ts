// The shell's errors: plain Error objects with a name (and an HTTP status), no classes. They are
// thrown only here, at the edge, and turned into a message and an exit code by the commands.

export interface HttpError extends Error {
  readonly status: number;
}

export const namedError = (name: string, message: string): Error =>
  Object.assign(new Error(message), { name });

export const httpError = (name: string, message: string, status: number): HttpError =>
  Object.assign(new Error(message), { name, status });

export const isHttpError = (e: unknown): e is HttpError =>
  e instanceof Error && typeof (e as Partial<HttpError>).status === 'number';

/** An error that carries how much of a sequence was done before it (apply's progress). */
export const withDone = (
  e: unknown,
  done: readonly string[],
): Error & { readonly done: readonly string[] } =>
  Object.assign(e instanceof Error ? e : new Error(String(e)), { done });
