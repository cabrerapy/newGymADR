import type { AttributeValue } from '@aws-sdk/client-dynamodb';
import type { LocalTokenEnvelope } from '../crypto/local-aes-gcm.js';
import type { PreauthenticationBinding } from '../crypto/preauthentication-binding.js';
import { validateStorageLocator } from '../crypto/storage-locator.js';
import { exactObject } from '../transport/transport-error.js';
import { OidcLocalError, operationRef, syntheticRef, version, OIDC_RETENTION_MS,
  type SyntheticOidcRecord } from '../oidc-local/transaction.js';

export interface StateIndex {
  readonly epoch: string;
  readonly locator: string;
  readonly slot: string;
  readonly ref: string;
  readonly attemptVersion: number;
  readonly expiresAt: number;
  readonly retainUntil: number;
}
export interface BrowserSlot {
  readonly epoch: string;
  readonly slot: string;
  readonly ref: string;
  readonly attemptVersion: number;
  readonly status: 'pending' | 'closed';
  readonly expiresAt: number;
  readonly retainUntil: number;
}
export interface PkceVault extends StateIndex {
  readonly status: 'pending' | 'closed';
  readonly envelope?: LocalTokenEnvelope;
  readonly operationId?: string;
}
export type PreauthKind = 'STATE' | 'SLOT' | 'VAULT';
export type PreauthData = StateIndex | BrowserSlot | PkceVault;

export function preauthKey(kind: PreauthKind, id: string): Record<string, AttributeValue> {
  if (kind === 'STATE') validateStorageLocator(id, 'oidc-transaction');
  else if (kind === 'VAULT') syntheticRef(id);
  else if (kind !== 'SLOT' || !/^BROWSER#v1#k[0-9]{4}#[0-9a-f]{64}$/.test(id)) throw new OidcLocalError('INVALID_INPUT');
  return { PK: { S: `PREAUTH_${kind}#${id}` }, SK: { S: 'META' } };
}

export function validatePreauth(kind: PreauthKind, data: PreauthData, epoch: string): void {
  try {
    const d = data as PkceVault & BrowserSlot;
    const fields = ['epoch', ...(kind === 'SLOT' ? [] : ['locator']), 'slot', 'ref', 'attemptVersion',
      ...(kind === 'STATE' ? [] : ['status']), 'expiresAt', 'retainUntil',
      ...(kind === 'VAULT' ? [d.status === 'pending' ? 'envelope' : 'operationId'] : [])];
    exactObject(d, fields);
    syntheticRef(d.ref); version(d.attemptVersion);
    if (d.epoch !== epoch || !/^synthetic-epoch-[a-z0-9-]{1,60}$/.test(epoch) ||
        !/^BROWSER#v1#k[0-9]{4}#[0-9a-f]{64}$/.test(d.slot) ||
        !Number.isSafeInteger(d.expiresAt) || d.expiresAt < 300_000 ||
        !Number.isSafeInteger(d.retainUntil) || d.retainUntil < d.expiresAt + OIDC_RETENTION_MS) throw new Error();
    if (kind !== 'SLOT') {
      validateStorageLocator(d.locator, 'oidc-transaction');
      if (d.retainUntil !== d.expiresAt + OIDC_RETENTION_MS) throw new Error();
    }
    if (kind !== 'STATE' && !['pending', 'closed'].includes(d.status)) throw new Error();
    if (kind === 'VAULT') {
      if (d.status === 'closed') operationRef(d.operationId);
      else {
        exactObject(d.envelope, ['version', 'algorithm', 'aadVersion', 'keyId', 'nonce', 'ciphertext', 'tag']);
        if (JSON.stringify(d.envelope).length > 2048) throw new Error();
      }
    }
  } catch { throw new OidcLocalError('INVALID_RECORD'); }
}

export function encodePreauth(kind: PreauthKind, id: string, data: PreauthData): Record<string, AttributeValue> {
  validatePreauth(kind, data, data.epoch);
  const d = data as PkceVault & BrowserSlot;
  // Stable order is part of this local storage format, never used as cryptographic framing.
  const ordered = { epoch: d.epoch, ...(kind === 'SLOT' ? {} : { locator: d.locator }), slot: d.slot,
    ref: d.ref, attemptVersion: d.attemptVersion, ...(kind === 'STATE' ? {} : { status: d.status }),
    expiresAt: d.expiresAt, retainUntil: d.retainUntil, ...(kind === 'VAULT'
      ? d.status === 'pending' ? { envelope: d.envelope } : { operationId: d.operationId } : {}) };
  return { ...preauthKey(kind, id), entity: { S: `PREAUTH_${kind}_SYNTHETIC_V1` },
    payload: { S: JSON.stringify(ordered) }, ttl: { N: String(Math.ceil(data.retainUntil / 1000)) } };
}

export function decodePreauth<T extends PreauthData>(kind: PreauthKind, id: string,
  item: Record<string, AttributeValue>, epoch: string): T {
  try {
    if (typeof item.payload?.S !== 'string' || item.payload.S.length > 4096) throw new Error();
    const d = JSON.parse(item.payload.S);
    validatePreauth(kind, d, epoch);
    if ((kind === 'STATE' ? d.locator : kind === 'SLOT' ? d.slot : d.ref) !== id) throw new Error();
    const expected = encodePreauth(kind, id, d);
    if (Object.keys(item).length !== Object.keys(expected).length || Object.entries(expected).some(([k, v]) =>
      !item[k] || Object.keys(item[k]!).length !== 1 || item[k]!.S !== v.S || item[k]!.N !== v.N)) throw new Error();
    return d;
  } catch { throw new OidcLocalError('INVALID_RECORD'); }
}

export function pkceBinding(index: StateIndex, record: SyntheticOidcRecord): PreauthenticationBinding {
  const c = record.contract;
  if (index.ref !== c.transactionRef || index.attemptVersion !== c.attemptVersion ||
      index.expiresAt !== c.expiresAt.getTime() || index.retainUntil !== record.retainUntil) throw new OidcLocalError('REJECTED');
  return { schemaVersion: 1, purpose: 'pkce', epoch: index.epoch, transactionLocator: index.locator,
    browserSlot: index.slot, attemptVersion: index.attemptVersion, publicOrigin: c.publicOrigin,
    issuer: c.issuer, clientId: c.clientId, redirectUri: c.redirectUri, codeChallenge: c.codeChallenge,
    expiresAt: index.expiresAt };
}
