import crypto from 'node:crypto';
import type { SessionRecord } from '../src/contracts/session.js';
import { OriginPolicy, oidcContractProof, type LocalTransportProofKey,
  type OidcProofBinding, type OidcTransactionContract } from '../src/transport/index.js';
import { fixture, testTime } from './crypto-fixtures.js';

// Reserved .invalid names are fixtures only, never deployed hosts or network destinations.
export const publicOrigin = 'https://public.invalid';
export const crossOrigin = 'https://client.invalid';
export const originPolicy = new OriginPolicy({ publicOrigin });
export const now = new Date(testTime);

export function proofKey(purpose: 'csrf-proof' | 'oidc-proof'): LocalTransportProofKey {
  return { scope: 'local-test', purpose, keyId: 'k0001', state: 'active',
    validFrom: testTime - 1_000, validUntil: testTime + 600_000,
    key: crypto.generateKeySync('hmac', { length: 256 }) };
}

export function token(): string { return crypto.randomBytes(32).toString('base64url'); }

/** Plain data fixture only; no code authenticates or provisions a user. */
export function session(): SessionRecord {
  return { sessionIdHash: 'synthetic-session', applicationUserId: 'synthetic-user', cognitoSubHash: 'synthetic-sub',
    gymId: 'synthetic-gym', status: 'active', version: 1, csrfVersion: 3,
    createdAt: new Date(testTime), lastSeenAt: new Date(testTime), expiration: {
      idleExpiresAt: new Date(testTime + 600_000), absoluteExpiresAt: new Date(testTime + 3_600_000),
      effectiveExpiresAt: new Date(testTime + 600_000),
    } };
}

export async function cookieValues() {
  const { locator } = fixture();
  return { session: await locator.generateSessionIdentifier(), oidc: await locator.generateOidcTransactionIdentifier() };
}

export async function oidcFixture() {
  const { oidc: browserBinding } = await cookieValues();
  const state = token();
  const nonce = token();
  const verifier = token();
  const key = proofKey('oidc-proof');
  const configuration = { publicOrigin, issuer: 'https://issuer.invalid/pool', clientId: 'synthetic-client',
    redirectUri: publicOrigin + '/auth/callback' };
  const binding: OidcProofBinding = { ...configuration, transactionRef: 'synthetic-transaction', attemptVersion: 1,
    createdAt: new Date(testTime), expiresAt: new Date(testTime + 300_000),
    codeChallenge: crypto.createHash('sha256').update(verifier, 'ascii').digest('base64url'),
    verifierHandle: 'synthetic-encrypted-verifier-reference' };
  const record: OidcTransactionContract = { ...binding, keyId: key.keyId, status: 'pending', version: 1,
    stateMac: oidcContractProof(binding, 'state', state, key, now),
    browserBindingMac: oidcContractProof(binding, 'browser-binding', browserBinding, key, now),
    nonceMac: oidcContractProof(binding, 'nonce', nonce, key, now) };
  return { record, key, configuration, state, nonce, verifier, browserBinding,
    input: { method: 'GET', state, cookieHeader: `__Host-adr_oidc=${browserBinding}`, redirectUri: configuration.redirectUri } };
}
