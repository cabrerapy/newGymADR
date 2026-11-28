import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clearCookie, cookiePolicy, corsHeaders, OriginPolicy, parseExpectedCookie,
  PRIVATE_NO_STORE_HEADERS, serializeCookie, validateCookiePolicy, validateOrigin } from '../src/transport/index.js';
import { cookieValues, crossOrigin, now, originPolicy, publicOrigin } from './transport-fixtures.js';

test('transport: session cookie has immutable Host/Secure/HttpOnly/Strict/Path policy without Domain', async () => {
  const values = await cookieValues();
  const result = serializeCookie({ kind: 'session', identifier: values.session, now,
    expiresAt: new Date(now.getTime() + 60_000), trustedTransport: 'https' });
  assert.match(result, /^__Host-adr_session=v1\./);
  assert.match(result, /; Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=60; Expires=/);
  assert.doesNotMatch(result, /Domain=|SameSite=None/i);
  validateCookiePolicy('session', cookiePolicy('session'));
  for (const patch of [{ secure: false }, { httpOnly: false }, { path: '/auth' }, { sameSite: 'Lax' },
    { name: 'adr_session' }, { domain: 'public.invalid' }]) {
    assert.throws(() => validateCookiePolicy('session', { ...cookiePolicy('session'), ...patch }), { code: 'INVALID_COOKIE' });
  }
});

test('transport: OIDC cookie is separate, Lax and limited to five minutes', async () => {
  const values = await cookieValues();
  const result = serializeCookie({ kind: 'oidc', identifier: values.oidc, now,
    expiresAt: new Date(now.getTime() + 300_000), trustedTransport: 'https' });
  assert.match(result, /^__Host-adr_oidc=tx1\./);
  assert.match(result, /SameSite=Lax; Max-Age=300/);
  assert.throws(() => serializeCookie({ kind: 'oidc', identifier: values.oidc, now,
    expiresAt: new Date(now.getTime() + 300_001), trustedTransport: 'https' }), { code: 'INVALID_COOKIE' });
  assert.throws(() => serializeCookie({ kind: 'session', identifier: values.oidc, now,
    expiresAt: new Date(now.getTime() + 60_000), trustedTransport: 'https' }), { code: 'INVALID_COOKIE' });
});

test('transport: cookie expiry, deletion and transport cannot silently weaken policy', async () => {
  const values = await cookieValues();
  const input = { kind: 'session' as const, identifier: values.session, now,
    expiresAt: new Date(now.getTime() + 60_000), trustedTransport: 'https' as const };
  for (const patch of [{ trustedTransport: 'http' }, { expiresAt: now }, { expiresAt: new Date(NaN) },
    { Domain: 'public.invalid' }, { kind: 'custom' }]) {
    assert.throws(() => serializeCookie({ ...input, ...patch } as never), { code: 'INVALID_COOKIE' });
  }
  const unusualDate = new Date(input.expiresAt);
  unusualDate.toUTCString = () => 'injected\r\nX-Injected: yes';
  assert.doesNotMatch(serializeCookie({ ...input, expiresAt: unusualDate }), /injected|\r|\n/);
  for (const kind of ['session', 'oidc'] as const) {
    const deleted = clearCookie(kind);
    assert.match(deleted, /Path=\/; HttpOnly; Secure; SameSite=(Strict|Lax); Max-Age=0; Expires=Thu, 01 Jan 1970/);
    assert.doesNotMatch(deleted, /Domain=/);
  }
});

test('transport: cookie parser selects exact names, ignores ordinary cookies and preserves opaque values', async () => {
  const values = await cookieValues();
  const header = `ordinary=value; __Host-adr_session=${values.session}; __Host-adr_oidc=${values.oidc}`;
  assert.equal(parseExpectedCookie(header, 'session'), values.session);
  assert.equal(parseExpectedCookie(header, 'oidc'), values.oidc);
  assert.equal(parseExpectedCookie(undefined, 'session'), null);
  assert.equal(parseExpectedCookie('ordinary=value', 'session'), null);
});

test('transport: malformed, duplicate and injected cookie headers fail closed without decoding', async () => {
  const values = await cookieValues();
  for (const header of [
    [`__Host-adr_session=${values.session}`], null, 1, '__Host-adr_session=synthetic-session',
    `__Host-adr_session=${values.session}; __Host-adr_session=${values.session}`,
    `__host-adr_session=${values.session}`, `__Host-adr_session="${values.session}"`,
    `__Host-adr_session=${values.session}%0d%0a`, `__Host-adr_session=${values.session}\r\nX: value`,
    `__Host-adr_session=${values.session},x=y`, 'bad name=value', 'missingequals',
    `__Host-adr_session=${values.session};`, 'x=' + 'a'.repeat(8192),
  ]) assert.throws(() => parseExpectedCookie(header, 'session'), { code: 'INVALID_COOKIE' });
  for (const value of [values.session + '; Domain=public.invalid', values.session + '\n', 'synthetic-session']) {
    assert.throws(() => serializeCookie({ kind: 'session', identifier: value, now,
      expiresAt: new Date(now.getTime() + 60_000), trustedTransport: 'https' }), { code: 'INVALID_COOKIE' });
  }
});

test('transport: Origin accepts exact trusted HTTPS origin and rejects lookalikes or malformed input', () => {
  assert.equal(validateOrigin(originPolicy, publicOrigin, 'mutation', 'POST'), true);
  for (const value of [undefined, 'null', '*', [publicOrigin], crossOrigin, publicOrigin + '/',
    'https://public.invalid.attacker.invalid', 'http://public.invalid', publicOrigin + ':444',
    'https://user@public.invalid', publicOrigin + ', ' + publicOrigin, publicOrigin + '\r\nX: yes']) {
    assert.equal(validateOrigin(originPolicy, value, 'mutation', 'POST'), false);
  }
  assert.throws(() => new OriginPolicy({ publicOrigin: '*' }), { code: 'INVALID_CONFIGURATION' });
  assert.throws(() => new OriginPolicy({ publicOrigin: 'http://localhost' }), { code: 'INVALID_CONFIGURATION' });
});

test('transport: missing Origin is allowed only for explicit safe reads or GET OIDC navigation', () => {
  assert.equal(validateOrigin(originPolicy, undefined, 'read', 'GET'), true);
  assert.equal(validateOrigin(originPolicy, undefined, 'oidc-callback', 'GET'), true);
  assert.equal(validateOrigin(originPolicy, undefined, 'oidc-callback', 'POST'), false);
  assert.equal(validateOrigin(originPolicy, undefined, 'mutation', 'POST'), false);
  assert.equal(validateOrigin(originPolicy, undefined, 'read', 'DELETE'), false);
});

test('transport: CORS credentials require explicit exact cross-origin authorization, never wildcard', () => {
  assert.throws(() => new OriginPolicy({ publicOrigin, crossOrigins: [crossOrigin] }), { code: 'INVALID_CONFIGURATION' });
  const policy = new OriginPolicy({ publicOrigin, crossOrigins: [crossOrigin], allowCrossOriginCredentials: true });
  assert.deepEqual(corsHeaders(policy, publicOrigin), { Vary: 'Origin' });
  const headers = corsHeaders(policy, crossOrigin, { requestedMethod: 'POST', requestedHeaders: 'Content-Type, X-CSRF-Token' });
  assert.equal(headers['Access-Control-Allow-Origin'], crossOrigin);
  assert.equal(headers['Access-Control-Allow-Credentials'], 'true');
  assert.equal(Object.values(headers).includes('*'), false);
  assert.equal(PRIVATE_NO_STORE_HEADERS['Cache-Control'], 'no-store');
  for (const origin of ['*', 'https://unknown.invalid', undefined]) {
    assert.throws(() => corsHeaders(policy, origin), { code: 'ORIGIN_DENIED' });
  }
  for (const preflight of [{ requestedMethod: 'TRACE' }, { requestedMethod: 'POST', requestedHeaders: 'Cookie' },
    { requestedMethod: 'POST', requestedHeaders: 'x-csrf-token, X-CSRF-Token' },
    { requestedMethod: 'POST', requestedHeaders: 'x-csrf-token\u2028' },
    { requestedMethod: 'POST', requestedHeaders: 'X-CSRF-Token\r\nX: yes' }]) {
    assert.throws(() => corsHeaders(policy, crossOrigin, preflight), { code: 'INVALID_REQUEST' });
  }
});

test('transport: malformed preflight objects cannot leak property errors or obtain headers', () => {
  const policy = new OriginPolicy({ publicOrigin, crossOrigins: [crossOrigin], allowCrossOriginCredentials: true });
  const marker = 'synthetic-sensitive-preflight';
  const accessor = { get requestedMethod() { throw new Error(marker); } };
  for (const preflight of [null, [], {}, { requestedMethod: 'POST', extra: true }, accessor]) {
    assert.throws(() => corsHeaders(policy, crossOrigin, preflight as never), (error: Error) => {
      assert.equal((error as Error & { code: string }).code, 'INVALID_REQUEST');
      assert.equal(`${error.stack} ${JSON.stringify(error)}`.includes(marker), false);
      assert.equal('cause' in error, false);
      return true;
    });
  }
});
