import type { AttributeValue } from '@aws-sdk/client-dynamodb';
import { assertKeyId } from '../crypto/encoding.js';
import { tokenBytes } from '../transport/local-proof.js';
import { canonicalHttpsOrigin, exactHttpsUri } from '../transport/origin.js';
import { exactObject, time } from '../transport/transport-error.js';
import type { OidcTransactionContract } from '../transport/oidc.js';

export type OidcLocalErrorCode = 'INVALID_INPUT' | 'INVALID_RECORD' | 'NOT_FOUND' |
  'CONFLICT' | 'REJECTED' | 'UNCERTAIN' | 'STORAGE_UNAVAILABLE' | 'LOCAL_CONFIGURATION';

/** Never retains native errors, input, identifiers or a cause. */
export class OidcLocalError extends Error {
  constructor(readonly code: OidcLocalErrorCode) {
    super('La operación OIDC local no pudo completarse.');
    this.name = 'OidcLocalError';
  }
}

export const OIDC_RETENTION_MS = 86_400_000;
export interface SyntheticOidcRecord {
  readonly schemaVersion: 1;
  readonly scope: 'local-synthetic';
  readonly contract: OidcTransactionContract;
  readonly retainUntil: number;
  readonly closedAt?: number;
  readonly operationId?: string;
}

/** Synthetic metadata receipt only. It never authorizes an external effect. */
export interface OidcReceipt {
  readonly outcome: 'consumed' | 'closed' | 'restart-required';
  readonly version?: number;
}

export function syntheticRef(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^synthetic-oidc-[a-z0-9-]{1,100}$/.test(value)) {
    throw new OidcLocalError('INVALID_INPUT');
  }
}
export function operationRef(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^synthetic-op-[a-z0-9-]{1,100}$/.test(value)) {
    throw new OidcLocalError('INVALID_INPUT');
  }
}
export function version(value: unknown): asserts value is number {
  if (!Number.isSafeInteger(value) || (value as number) < 1 || (value as number) >= Number.MAX_SAFE_INTEGER) {
    throw new OidcLocalError('INVALID_INPUT');
  }
}
export function oidcKey(ref: string): Record<string, AttributeValue> {
  syntheticRef(ref);
  return { PK: { S: `OIDC_TX#${ref}` }, SK: { S: 'META' } };
}

const contractFields = ['publicOrigin', 'issuer', 'clientId', 'redirectUri', 'transactionRef',
  'attemptVersion', 'createdAt', 'expiresAt', 'codeChallenge', 'verifierHandle', 'keyId', 'status',
  'version', 'stateMac', 'browserBindingMac', 'nonceMac'];

/** Runtime boundary: no real verifier, cookie, raw state, nonce, token or user fields. */
export function validateRecord(record: SyntheticOidcRecord): void {
  try {
    const terminal = record?.contract?.status !== 'pending';
    exactObject(record, ['schemaVersion', 'scope', 'contract', 'retainUntil',
      ...(terminal ? ['closedAt', 'operationId'] : [])]);
    const c = record.contract;
    exactObject(c, [...contractFields, ...(c.status === 'consumed' ? ['consumedAt'] : [])]);
    syntheticRef(c.transactionRef);
    if (record.schemaVersion !== 1 || record.scope !== 'local-synthetic') throw new Error();
    version(c.version); version(c.attemptVersion);
    assertKeyId(c.keyId);
    canonicalHttpsOrigin(c.publicOrigin); exactHttpsUri(c.issuer); exactHttpsUri(c.redirectUri);
    if (new URL(c.publicOrigin).hostname !== 'public.invalid' ||
        new URL(c.issuer).hostname !== 'issuer.invalid' || new URL(c.issuer).search ||
        new URL(c.redirectUri).origin !== c.publicOrigin ||
        !/^synthetic-[a-z0-9-]{1,80}$/.test(c.clientId) ||
        !/^synthetic-verifier-[a-z0-9-]{1,100}$/.test(c.verifierHandle)) throw new Error();
    tokenBytes(c.codeChallenge).fill(0);
    if ([c.stateMac, c.browserBindingMac, c.nonceMac].some(v => typeof v !== 'string' || !/^[0-9a-f]{64}$/.test(v))) throw new Error();
    const created = time(c.createdAt), expires = time(c.expiresAt);
    if (expires <= created || expires - created > 300_000 ||
        !Number.isSafeInteger(record.retainUntil) || record.retainUntil !== expires + OIDC_RETENTION_MS ||
        !Number.isSafeInteger(Math.ceil(record.retainUntil / 1000))) throw new Error();
    if (!['pending', 'consumed', 'expired', 'failed'].includes(c.status)) throw new Error();
    if (!terminal) {
      if (c.version !== 1) throw new Error();
    } else {
      operationRef(record.operationId);
      if (c.version !== 2 || !Number.isSafeInteger(record.closedAt) || record.closedAt! < created ||
          (c.status !== 'expired' && record.closedAt! >= record.retainUntil)) throw new Error();
      if (c.status === 'consumed' && (time(c.consumedAt!) !== record.closedAt || record.closedAt! >= expires)) throw new Error();
      if (c.status === 'expired' && record.closedAt! < expires) throw new Error();
    }
  } catch { throw new OidcLocalError('INVALID_RECORD'); }
}

/** Canonical serialized snapshot is also an immutable-context CAS fence, not a MAC. */
export function payload(record: SyntheticOidcRecord): string {
  validateRecord(record);
  const c = record.contract;
  const normalized = Object.fromEntries(contractFields.map(field => [field,
    field === 'createdAt' || field === 'expiresAt' ? time(c[field]) : c[field as keyof OidcTransactionContract]]));
  if (c.status === 'consumed') normalized.consumedAt = time(c.consumedAt!);
  return JSON.stringify({ schemaVersion: 1, scope: 'local-synthetic', contract: normalized,
    retainUntil: record.retainUntil, ...(c.status !== 'pending' ? {
      closedAt: record.closedAt, operationId: record.operationId,
    } : {}) });
}

export function encodeOidc(record: SyntheticOidcRecord): Record<string, AttributeValue> {
  const value = payload(record), c = record.contract;
  return { ...oidcKey(c.transactionRef), entity: { S: 'OIDC_TX_SYNTHETIC' },
    schemaVersion: { N: '1' }, payload: { S: value }, status: { S: c.status },
    version: { N: String(c.version) }, expiresAt: { N: String(time(c.expiresAt)) },
    ttl: { N: String(Math.ceil(record.retainUntil / 1000)) } };
}

export function decodeOidc(item: Record<string, AttributeValue>, ref: string): SyntheticOidcRecord {
  try {
    if (typeof item.payload?.S !== 'string' || item.payload.S.length > 8192) throw new Error();
    const raw = JSON.parse(item.payload.S);
    raw.contract.createdAt = new Date(raw.contract.createdAt);
    raw.contract.expiresAt = new Date(raw.contract.expiresAt);
    if ('consumedAt' in raw.contract) raw.contract.consumedAt = new Date(raw.contract.consumedAt);
    validateRecord(raw);
    if (raw.contract.transactionRef !== ref) throw new Error();
    const expected = encodeOidc(raw);
    if (Object.keys(item).length !== Object.keys(expected).length || Object.entries(expected).some(([k, v]) => {
      const actual = item[k];
      return !actual || Object.keys(actual).length !== 1 || actual.S !== v.S || actual.N !== v.N;
    })) throw new Error();
    return raw;
  } catch { throw new OidcLocalError('INVALID_RECORD'); }
}
