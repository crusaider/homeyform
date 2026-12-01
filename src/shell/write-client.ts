// The write client: the only code in homeyform that changes the Homey, used only by `apply`. It
// is separate from the read client (GET only) and refuses, before the network, every request that
// is not on the write policy's list (src/core/write-policy.ts). Bodies follow homey-api's
// specification (HomeyAPIV3Local: every body is the object itself).
import { checkWrite, scopeFor, type Method } from '../core/write-policy.js';
import { httpError, namedError, type HttpError } from './errors.js';
import type { Fetch } from './read-client.js';

/**
 * Homey's own reason for a refused write: the `error` (or `message`) of its JSON answer, one line,
 * at most 200 characters. Only that field, never the raw answer, so nothing else it echoes is
 * printed.
 */
const homeyReason = async (res: Response): Promise<string> => {
  try {
    const j = JSON.parse(await res.text()) as { error?: unknown; message?: unknown } | null;
    const r =
      typeof j?.error === 'string' ? j.error : typeof j?.message === 'string' ? j.message : '';
    return r.replace(/\s+/g, ' ').slice(0, 200);
  } catch {
    return '';
  }
};

/** A non-2xx answer to a write. The body of the request is never in the message. */
export const writeHttpError = (
  method: string,
  path: string,
  status: number,
  reason = '',
): HttpError => {
  const hint =
    status === 401 || status === 403
      ? ` -- the key may not do this: it needs the scope ${scopeFor(path)}`
      : '';
  return httpError(
    'WriteHttpError',
    `${method} /api/${path}: HTTP ${status}${reason ? ` (${reason})` : ''}${hint}`,
    status,
  );
};

export interface WriteClient {
  readonly post: (path: string, body: unknown) => Promise<unknown>;
  readonly put: (path: string, body: unknown) => Promise<unknown>;
  readonly delete: (path: string) => Promise<unknown>;
}

export const createWriteClient = ({
  address,
  token,
  fetch = globalThis.fetch,
  timeoutMs = 20000,
  isVirtualDevice,
  isGroup = () => false,
}: {
  readonly address: string;
  readonly token: string | undefined;
  readonly fetch?: Fetch;
  readonly timeoutMs?: number;
  readonly isVirtualDevice: (id: string) => boolean;
  readonly isGroup?: (id: string) => boolean;
}): WriteClient => {
  if (!token) throw new Error('HOMEY_TOKEN is not set');
  const base = address.replace(/\/+$/, '');
  const request = async (method: Method, path: string, body: unknown): Promise<unknown> => {
    const allowed = checkWrite(method, path, body, isVirtualDevice, isGroup);
    if (!allowed.ok) throw namedError('WriteNotAllowed', allowed.error);
    const res = await fetch(`${base}/api/${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw writeHttpError(method, path, res.status, await homeyReason(res));
    const text = await res.text();
    return text ? (JSON.parse(text) as unknown) : null;
  };
  return {
    post: (path, body) => request('POST', path, body),
    put: (path, body) => request('PUT', path, body),
    delete: (path) => request('DELETE', path, undefined),
  };
};
