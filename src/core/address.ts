// The Homey's address as `init` asks for it and `check` reads it: `http://<IP address>[:port]`,
// nothing else. The Homey's local Web API answers on http; on https it presents a certificate
// that is not valid for its IP address, and homeyform never turns certificate checks off.
import { err, ok, type Result } from './result.js';

/** Where a user finds the address, for a prompt and an error. */
export const ADDRESS_HINT =
  "The Homey's IP address is shown in the Homey app's settings, or in your router's list of connected devices.";

export interface Address {
  /** `http(s)://host[:port]`, no trailing slash: what HOMEY_ADDRESS should hold. */
  readonly address: string;
  readonly warnings: readonly string[];
}

const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

/** Does the address name its scheme? Without one, fetch cannot use it. */
export const hasScheme = (address: string): boolean => SCHEME.test(address.trim());

/** The http address of the same host (the port dropped: the Homey's http is on 80). */
export const httpAddressOf = (address: string): string => {
  const url = URL.canParse(address) ? new URL(address) : undefined;
  return url ? `http://${url.hostname}` : address.replace(/^https:/i, 'http:');
};

/**
 * An address as typed -- `192.0.2.10`, `192.0.2.10:8080`, `http://192.0.2.10/` -- as the one form
 * homeyform uses. http is the default scheme; https is accepted with a warning; a path, a query,
 * or a user name or password in it is an error.
 */
export const normaliseAddress = (input: string): Result<Address> => {
  const typed = input.trim();
  if (typed === '') return err(`no address given. ${ADDRESS_HINT}`);
  const withScheme = SCHEME.test(typed) ? typed : `http://${typed}`;
  if (!URL.canParse(withScheme)) return err(`${JSON.stringify(typed)} is not an address`);
  const url = new URL(withScheme);
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    return err(`${JSON.stringify(typed)}: the address must be http:// (or https://)`);
  if (url.username !== '' || url.password !== '')
    return err('the address must not hold a user name or password');
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '')
    return err(
      `${JSON.stringify(typed)}: give the address alone (http://<IP address>[:port]), no path: homeyform adds /api/ itself`,
    );
  const address = `${url.protocol}//${url.host}`;
  const warnings =
    url.protocol === 'https:'
      ? [
          `https usually fails: the Homey's certificate is not valid for its IP address. Use ${httpAddressOf(address)} unless you know your https works.`,
        ]
      : [];
  return ok({ address, warnings });
};
