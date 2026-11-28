import { parseIdentifier } from '../crypto/identifiers.js';
import { exactObject, LocalTransportError, time } from './transport-error.js';

export type CookieKind = 'session' | 'oidc';
export interface CookiePolicy {
  readonly name: '__Host-adr_session' | '__Host-adr_oidc';
  readonly httpOnly: true;
  readonly secure: true;
  readonly sameSite: 'Strict' | 'Lax';
  readonly path: '/';
}
const policies = {
  session: Object.freeze({ name: '__Host-adr_session', httpOnly: true, secure: true, sameSite: 'Strict', path: '/' }),
  oidc: Object.freeze({ name: '__Host-adr_oidc', httpOnly: true, secure: true, sameSite: 'Lax', path: '/' }),
} as const;

export function cookiePolicy(kind: CookieKind): CookiePolicy {
  if (kind !== 'session' && kind !== 'oidc') throw new LocalTransportError('INVALID_COOKIE');
  return policies[kind];
}

export function validateCookiePolicy(kind: CookieKind, value: unknown): void {
  try {
    exactObject(value, ['name', 'httpOnly', 'secure', 'sameSite', 'path']);
    const expected = cookiePolicy(kind);
    if (Object.entries(expected).some(([key, entry]) => value[key] !== entry)) throw new Error();
  } catch { throw new LocalTransportError('INVALID_COOKIE'); }
}

function validateValue(kind: CookieKind, value: unknown): asserts value is string {
  try { parseIdentifier(value, kind === 'session' ? 'session' : 'oidc-transaction').randomBytes.fill(0); }
  catch { throw new LocalTransportError('INVALID_COOKIE'); }
}

function attributes(policy: CookiePolicy): string {
  return `Path=/; HttpOnly; Secure; SameSite=${policy.sameSite}`;
}

/** Returns a string only. There is no response writer or browser integration. */
export function serializeCookie(input: {
  readonly kind: CookieKind; readonly identifier: string; readonly now: Date;
  readonly expiresAt: Date; readonly trustedTransport: 'https';
}): string {
  try {
    exactObject(input, ['kind', 'identifier', 'now', 'expiresAt', 'trustedTransport']);
    const policy = cookiePolicy(input.kind);
    if (input.trustedTransport !== 'https') throw new Error();
    validateValue(input.kind, input.identifier);
    const now = time(input.now);
    const expires = time(input.expiresAt);
    const expiresDate = new Date(expires);
    const maxAge = Math.floor((expires - now) / 1_000);
    if (maxAge < 1 || expiresDate.getUTCFullYear() > 9999 ||
        (input.kind === 'oidc' && expires - now > 300_000)) throw new Error();
    return `${policy.name}=${input.identifier}; ${attributes(policy)}; Max-Age=${maxAge}; Expires=${expiresDate.toUTCString()}`;
  } catch { throw new LocalTransportError('INVALID_COOKIE'); }
}

export function clearCookie(kind: CookieKind): string {
  const policy = cookiePolicy(kind);
  return `${policy.name}=; ${attributes(policy)}; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
}

/** No decoding, quoted credentials, multiple Cookie headers or ambiguous duplicate names. */
export function parseExpectedCookie(header: unknown, kind: CookieKind): string | null {
  try {
    const policy = cookiePolicy(kind);
    if (header === undefined || header === '') return null;
    if (typeof header !== 'string' || header.length > 8192 || /[^\x20-\x7e]/.test(header)) throw new Error();
    const names = new Set<string>();
    let found: string | null = null;
    for (const segment of header.split(';')) {
      const pair = segment.trim();
      const separator = pair.indexOf('=');
      if (separator < 1) throw new Error();
      const name = pair.slice(0, separator);
      const value = pair.slice(separator + 1);
      if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name) ||
          !/^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]*$/.test(value) || names.has(name)) throw new Error();
      names.add(name);
      if (name.toLowerCase() === policy.name.toLowerCase() && name !== policy.name) throw new Error();
      if (name === policy.name) { validateValue(kind, value); found = value; }
    }
    return found;
  } catch { throw new LocalTransportError('INVALID_COOKIE'); }
}
