import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLocalCsrfProof, validateLocalMutation, consumeOidcContract, verifyConsumedOidcNonce,
  validatePkceS256, oidcContractProof, parseExpectedCookie } from '../src/transport/index.js';
import { cookieValues, now, oidcFixture, originPolicy, proofKey, publicOrigin, session, token } from './transport-fixtures.js';

function csrfFixture() {
  const key = proofKey('csrf-proof');
  const record = session();
  const csrfToken = token();
  const proof = createLocalCsrfProof({ token: csrfToken, session: record, now,
    expiresAt: new Date(now.getTime() + 300_000) }, key);
  return { key, request: { method: 'POST', origin: publicOrigin, csrfToken, session: record, proof, now } };
}

test('transport: valid synthetic CSRF evidence passes only the transport gate without issuing identity', () => {
  const { key, request } = csrfFixture();
  assert.deepEqual(validateLocalMutation(request, originPolicy, key), { allowed: true, meaning: 'transport-only' });
  assert.equal(JSON.stringify(request.proof).includes(request.csrfToken), false);
  assert.equal('identity' in validateLocalMutation(request, originPolicy, key), false);
});

test('transport: mutable requests require exact Origin and a canonical valid CSRF token', () => {
  const { key, request } = csrfFixture();
  for (const csrfToken of [undefined, '', token(), request.csrfToken + '=', ['multiple'], 'synthetic-invalid']) {
    assert.equal(validateLocalMutation({ ...request, csrfToken }, originPolicy, key).allowed, false);
  }
  for (const origin of [undefined, 'null', 'https://unknown.invalid', [publicOrigin]]) {
    assert.equal(validateLocalMutation({ ...request, origin }, originPolicy, key).allowed, false);
  }
});

test('transport: CSRF cannot cross sessions, users, gyms or csrfVersion', () => {
  const { key, request } = csrfFixture();
  for (const patch of [{ sessionIdHash: 'synthetic-other-session' }, { applicationUserId: 'synthetic-other-user' },
    { gymId: 'synthetic-other-gym' }, { csrfVersion: 4 }]) {
    assert.equal(validateLocalMutation({ ...request, session: { ...request.session, ...patch } }, originPolicy, key).allowed, false);
  }
});

test('transport: concurrency version changes do not implicitly rotate csrfVersion', () => {
  const { key, request } = csrfFixture();
  const touched = { ...request.session, version: request.session.version + 1 };
  assert.equal(validateLocalMutation({ ...request, session: touched }, originPolicy, key).allowed, true);
  // Reuse is intentionally allowed for this bound token: business idempotency is a separate port.
  assert.equal(validateLocalMutation({ ...request, session: touched }, originPolicy, key).allowed, true);
});

test('transport: GET, OPTIONS, lowercase and unsupported methods never pass a mutation policy', () => {
  const { key, request } = csrfFixture();
  for (const method of ['GET', 'HEAD', 'OPTIONS', 'TRACE', 'CONNECT', 'post', undefined, ['POST']]) {
    assert.equal(validateLocalMutation({ ...request, method }, originPolicy, key).allowed, false);
  }
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    assert.equal(validateLocalMutation({ ...request, method }, originPolicy, key).allowed, true);
  }
});

test('transport: expired, future, corrupted and overextended CSRF evidence fails closed', () => {
  const { key, request } = csrfFixture();
  assert.equal(validateLocalMutation({ ...request, now: new Date(request.proof.expiresAt) }, originPolicy, key).allowed, false);
  for (const patch of [{ formatVersion: 2 }, { csrfVersion: NaN }, { tokenMac: '0'.repeat(64) },
    { issuedAt: new Date(now.getTime() + 1) }, { expiresAt: new Date(now.getTime() + 700_000) },
    { expiresAt: new Date(NaN) }, { unexpected: true }]) {
    assert.equal(validateLocalMutation({ ...request, proof: { ...request.proof, ...patch } as never }, originPolicy, key).allowed, false);
  }
  assert.throws(() => createLocalCsrfProof({ token: request.csrfToken, session: request.session, now,
    expiresAt: new Date(now.getTime() + 700_000) }, key), { code: 'INVALID_PROOF' });
});

test('transport: revoked, pending, expired or malformed 2C sessions cannot pass CSRF', () => {
  const { key, request } = csrfFixture();
  for (const status of ['revoked', 'pending', 'expired'] as const) {
    assert.equal(validateLocalMutation({ ...request, session: { ...request.session, status } }, originPolicy, key).allowed, false);
  }
  assert.equal(validateLocalMutation({ ...request, session: { ...request.session,
    expiration: { ...request.session.expiration, idleExpiresAt: now } } }, originPolicy, key).allowed, false);
  assert.equal(validateLocalMutation({ ...request, now: new Date(NaN) }, originPolicy, key).allowed, false);
});

test('transport: proof key purpose, availability, revocation and version are mandatory', () => {
  const { key, request } = csrfFixture();
  for (const patch of [{ state: 'revoked' }, { state: 'unavailable' }, { scope: 'production' },
    { purpose: 'oidc-proof' }, { keyId: 'k0002' }, { key: undefined }, { validUntil: now.getTime() }]) {
    assert.equal(validateLocalMutation(request, originPolicy, { ...key, ...patch } as never).allowed, false);
  }
  assert.equal(validateLocalMutation(request, originPolicy, proofKey('csrf-proof')).allowed, false);
  assert.equal(validateLocalMutation(request, originPolicy, { ...key, state: 'read-only' }).allowed, true);
  assert.throws(() => createLocalCsrfProof({ token: request.csrfToken, session: request.session, now,
    expiresAt: request.proof.expiresAt }, { ...key, state: 'read-only' }), { code: 'INVALID_PROOF' });
});

test('transport: OIDC transition consumes only a bound pending GET contract and validates nonce separately', async () => {
  const f = await oidcFixture();
  const result = consumeOidcContract(f.record, f.input, f.configuration, f.key, now, 1);
  assert.equal(result.status, 'consumed');
  assert.equal(result.version, 2);
  assert.equal(f.record.status, 'pending');
  assert.equal(verifyConsumedOidcNonce(result, f.nonce, f.configuration, f.key, now, 1), true);
  assert.equal(verifyConsumedOidcNonce(f.record, f.nonce, f.configuration, f.key, now, 1), false);
  assert.equal(verifyConsumedOidcNonce(result, token(), f.configuration, f.key, now, 1), false);
});

test('transport: expired and future OIDC transactions reject without extending their lifetime', async () => {
  const f = await oidcFixture();
  for (const timestamp of [f.record.expiresAt, new Date(now.getTime() - 1), new Date(NaN)]) {
    assert.throws(() => consumeOidcContract(f.record, f.input, f.configuration, f.key, timestamp, 1), { code: 'OIDC_REJECTED' });
  }
  assert.throws(() => oidcContractProof({ ...f.record, expiresAt: new Date(now.getTime() + 300_001) },
    'state', f.state, f.key, now), { code: 'OIDC_REJECTED' });
});

test('transport: missing/incorrect state or browser binding rejects callback even with the other valid proof', async () => {
  const f = await oidcFixture();
  const wrong = await cookieValues();
  for (const patch of [{ state: undefined }, { state: token() }, { state: f.state + '=' },
    { cookieHeader: undefined }, { cookieHeader: `__Host-adr_oidc=${wrong.oidc}` },
    { cookieHeader: `__Host-adr_session=${wrong.session}` }, { method: 'POST' },
    { cookieHeader: `${f.input.cookieHeader}; ${f.input.cookieHeader}` }]) {
    assert.throws(() => consumeOidcContract(f.record, { ...f.input, ...patch }, f.configuration, f.key, now, 1),
      { code: 'OIDC_REJECTED' });
  }
});

test('transport: replay of consumed/failed contracts and stale attempts is rejected', async () => {
  const f = await oidcFixture();
  const consumed = consumeOidcContract(f.record, f.input, f.configuration, f.key, now, 1);
  assert.throws(() => consumeOidcContract(consumed, f.input, f.configuration, f.key, now, 1), { code: 'OIDC_REJECTED' });
  for (const status of ['failed', 'expired'] as const) {
    assert.throws(() => consumeOidcContract({ ...f.record, status }, f.input, f.configuration, f.key, now, 1), { code: 'OIDC_REJECTED' });
  }
  assert.throws(() => consumeOidcContract(f.record, f.input, f.configuration, f.key, now, 2), { code: 'OIDC_REJECTED' });
  assert.equal(verifyConsumedOidcNonce(consumed, f.nonce, f.configuration, f.key, now, 2), false);
});

test('transport: pure OIDC transition cannot replace a persistence CAS across pending snapshots', async () => {
  const f = await oidcFixture();
  const first = consumeOidcContract(f.record, f.input, f.configuration, f.key, now, 1);
  const second = consumeOidcContract({ ...f.record }, f.input, f.configuration, f.key, now, 1);
  assert.equal(first.status, 'consumed');
  assert.equal(second.status, 'consumed');
  assert.equal(first.version, second.version);
  // An authoritative OidcTransactionPort must reject the second write of expected version 1.
  assert.equal(f.record.status, 'pending');
});

test('transport: exact configured redirect, issuer/client and immutable OIDC metadata cannot be replaced', async () => {
  const f = await oidcFixture();
  for (const redirectUri of [f.configuration.redirectUri + '/', 'https://unknown.invalid/callback',
    f.configuration.redirectUri + '?returnTo=elsewhere']) {
    assert.throws(() => consumeOidcContract(f.record, { ...f.input, redirectUri }, f.configuration, f.key, now, 1), { code: 'OIDC_REJECTED' });
  }
  for (const patch of [{ issuer: 'https://issuer.invalid/other' }, { clientId: 'synthetic-other-client' },
    { codeChallenge: token() }, { verifierHandle: 'synthetic-other-handle' }, { transactionRef: 'synthetic-other' }]) {
    assert.throws(() => consumeOidcContract({ ...f.record, ...patch }, f.input, f.configuration, f.key, now, 1), { code: 'OIDC_REJECTED' });
  }
  assert.throws(() => consumeOidcContract(f.record, f.input, f.configuration, { ...f.key, state: 'revoked' }, now, 1), { code: 'OIDC_REJECTED' });
});

test('transport: PKCE S256 validates format and challenge without storing verifier in cookie/record', async () => {
  const f = await oidcFixture();
  assert.equal(validatePkceS256(f.verifier, f.record.codeChallenge), true);
  for (const verifier of [token(), '', 'x'.repeat(42), 'x'.repeat(129), f.verifier + '\r\n', null]) {
    assert.equal(validatePkceS256(verifier, f.record.codeChallenge), false);
  }
  assert.equal(validatePkceS256(f.verifier, f.record.codeChallenge + '='), false);
  assert.equal(JSON.stringify(f.record).includes(f.verifier), false);
  assert.equal(parseExpectedCookie(f.input.cookieHeader, 'oidc'), f.browserBinding);
  assert.equal(f.input.cookieHeader.includes(f.verifier), false);
});

test('transport: invalid headers, tokens and OIDC errors never log or expose synthetic secrets', async (context) => {
  const f = await oidcFixture();
  const { key, request } = csrfFixture();
  const logs: unknown[] = [];
  for (const method of ['log', 'error', 'warn'] as const) context.mock.method(console, method, (...args) => { logs.push(args); });
  for (const operation of [
    () => parseExpectedCookie(f.input.cookieHeader + '\r\n' + f.verifier, 'oidc'),
    () => consumeOidcContract(f.record, { ...f.input, state: f.verifier }, f.configuration, f.key, now, 1),
  ]) {
    assert.throws(operation, (error: Error) => {
      const serialized = `${error.stack} ${JSON.stringify(error)}`;
      for (const secret of [f.verifier, f.state, f.nonce, f.browserBinding, request.csrfToken]) assert.equal(serialized.includes(secret), false);
      assert.equal('cause' in error, false);
      return true;
    });
  }
  assert.equal(validateLocalMutation({ ...request, csrfToken: f.verifier }, originPolicy, key).allowed, false);
  assert.deepEqual(logs, []);
});
