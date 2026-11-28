import { createHash } from 'node:crypto';
import { assertKeyId, boundedText } from '../crypto/encoding.js';
import { parseIdentifier } from '../crypto/identifiers.js';
import { parseExpectedCookie } from './cookies.js';
import { proofMac, sameProof, tokenBytes, type LocalTransportProofKey } from './local-proof.js';
import { canonicalHttpsOrigin, exactHttpsUri } from './origin.js';
import { exactObject, LocalTransportError, time } from './transport-error.js';

export interface OidcTransportConfiguration {
  readonly publicOrigin: string;
  readonly issuer: string;
  readonly clientId: string;
  readonly redirectUri: string;
}

export interface OidcProofBinding extends OidcTransportConfiguration {
  readonly transactionRef: string;
  readonly attemptVersion: number;
  readonly createdAt: Date;
  readonly expiresAt: Date;
  readonly codeChallenge: string;
  /** Opaque handle for a future encrypted verifier store, NEVER a plaintext verifier. */
  readonly verifierHandle: string;
}

export interface OidcTransactionContract extends OidcProofBinding {
  readonly keyId: string;
  readonly status: 'pending' | 'consumed' | 'expired' | 'failed';
  readonly version: number;
  readonly stateMac: string;
  readonly browserBindingMac: string;
  readonly nonceMac: string;
  readonly consumedAt?: Date;
}

function validateConfiguration(config: OidcTransportConfiguration): void {
  canonicalHttpsOrigin(config.publicOrigin);
  exactHttpsUri(config.issuer);
  exactHttpsUri(config.redirectUri);
  boundedText(config.clientId);
  if (new URL(config.issuer).search || new URL(config.redirectUri).origin !== config.publicOrigin) throw new Error();
}

function bindingFields(binding: OidcProofBinding): string[] {
  validateConfiguration(binding);
  boundedText(binding.transactionRef);
  boundedText(binding.verifierHandle);
  if (!Number.isSafeInteger(binding.attemptVersion) || binding.attemptVersion < 1 ||
      time(binding.expiresAt) <= time(binding.createdAt) || time(binding.expiresAt) - time(binding.createdAt) > 300_000) {
    throw new Error();
  }
  tokenBytes(binding.codeChallenge).fill(0);
  return [binding.transactionRef, String(binding.attemptVersion), String(time(binding.createdAt)),
    String(time(binding.expiresAt)), binding.publicOrigin, binding.issuer, binding.clientId,
    binding.redirectUri, binding.codeChallenge, binding.verifierHandle];
}

/** Proof creation only. No transaction persistence, random generation, login or provider exchange. */
export function oidcContractProof(binding: OidcProofBinding, kind: 'state' | 'browser-binding' | 'nonce',
  value: unknown, key: LocalTransportProofKey, now: Date, write = true): string {
  let bytes: Buffer | undefined;
  let framedValue: Buffer | undefined;
  let randomPart: Buffer | undefined;
  try {
    const fields = bindingFields(binding);
    if (time(now) < time(binding.createdAt) || time(now) >= time(binding.expiresAt)) throw new Error();
    if (!['state', 'browser-binding', 'nonce'].includes(kind)) throw new Error();
    if (kind === 'browser-binding') {
      const parsed = parseIdentifier(value, 'oidc-transaction');
      randomPart = parsed.randomBytes;
      framedValue = Buffer.from(`${parsed.keyId}.`, 'ascii');
      bytes = Buffer.concat([framedValue, randomPart]);
    } else bytes = tokenBytes(value);
    return proofMac('oidc-proof', key, time(now), [kind, ...fields, bytes], write);
  } catch { throw new LocalTransportError('OIDC_REJECTED'); }
  finally { bytes?.fill(0); framedValue?.fill(0); randomPart?.fill(0); }
}

function validTransaction(record: OidcTransactionContract, configuration: OidcTransportConfiguration,
  key: LocalTransportProofKey, now: Date, latestAttemptVersion: number): void {
  exactObject(record, ['publicOrigin', 'issuer', 'clientId', 'redirectUri', 'transactionRef', 'attemptVersion',
    'createdAt', 'expiresAt', 'codeChallenge', 'verifierHandle', 'keyId', 'status', 'version',
    'stateMac', 'browserBindingMac', 'nonceMac', ...(record?.status === 'consumed' ? ['consumedAt'] : [])]);
  validateConfiguration(configuration);
  bindingFields(record);
  assertKeyId(record.keyId);
  if (record.keyId !== key.keyId || time(record.createdAt) > time(now) || time(now) >= time(record.expiresAt) ||
      !Number.isSafeInteger(latestAttemptVersion) || latestAttemptVersion < 1 || record.attemptVersion !== latestAttemptVersion ||
      !Number.isSafeInteger(record.version) || record.version < 1 || record.version >= Number.MAX_SAFE_INTEGER ||
      Object.keys(configuration).length !== 4 || Object.entries(configuration).some(([field, value]) =>
        record[field as keyof OidcTransportConfiguration] !== value) ||
      [record.stateMac, record.browserBindingMac, record.nonceMac].some((proof) => !/^[0-9a-f]{64}$/.test(proof))) throw new Error();
}

/** Pure transition. The persistence port MUST enforce CAS before any future token exchange. */
export function consumeOidcContract(record: OidcTransactionContract, input: {
  readonly method: unknown; readonly state: unknown; readonly cookieHeader: unknown; readonly redirectUri: unknown;
}, configuration: OidcTransportConfiguration, key: LocalTransportProofKey, now: Date,
latestAttemptVersion: number): OidcTransactionContract {
  try {
    validTransaction(record, configuration, key, now, latestAttemptVersion);
    const browserBinding = parseExpectedCookie(input.cookieHeader, 'oidc');
    if (record.status !== 'pending' || input.method !== 'GET' || !browserBinding || input.redirectUri !== configuration.redirectUri ||
        !sameProof(record.stateMac, oidcContractProof(record, 'state', input.state, key, now, false)) ||
        !sameProof(record.browserBindingMac, oidcContractProof(record, 'browser-binding', browserBinding, key, now, false))) throw new Error();
    return Object.freeze({ ...record, status: 'consumed', version: record.version + 1, consumedAt: new Date(time(now)) });
  } catch { throw new LocalTransportError('OIDC_REJECTED'); }
}

/** Only a future JWT verifier may supply the nonce; query parameters are not verified tokens. */
export function verifyConsumedOidcNonce(record: OidcTransactionContract, nonceFromVerifiedToken: unknown,
  configuration: OidcTransportConfiguration, key: LocalTransportProofKey, now: Date, latestAttemptVersion: number): boolean {
  try {
    validTransaction(record, configuration, key, now, latestAttemptVersion);
    return record.status === 'consumed' && !!record.consumedAt && time(record.consumedAt) >= time(record.createdAt) &&
      time(record.consumedAt) <= time(now) && sameProof(record.nonceMac,
        oidcContractProof(record, 'nonce', nonceFromVerifiedToken, key, now, false));
  } catch { return false; }
}

export function validatePkceS256(verifier: unknown, challenge: unknown): boolean {
  let expected: Buffer | undefined;
  try {
    if (typeof verifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
    expected = tokenBytes(challenge);
    const calculated = createHash('sha256').update(verifier, 'ascii').digest('hex');
    return sameProof(expected.toString('hex'), calculated);
  } catch { return false; }
  finally { expected?.fill(0); }
}

/** No implementation; uniqueness/CAS, latest-attempt invalidation and cleanup require authoritative storage. */
export interface OidcTransactionPort {
  findByStateLocator(stateLocator: string): Promise<OidcTransactionContract | null>;
  consumeAtomically(transactionRef: string, expectedVersion: number, expectedAttemptVersion: number,
    consumedAt: Date): Promise<OidcTransactionContract>;
  invalidatePreviousAttempt(attemptSlot: string, expectedAttemptVersion: number): Promise<void>;
  removeConsumed(transactionRef: string, expectedVersion: number): Promise<void>;
}
