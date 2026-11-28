import { createHmac, timingSafeEqual, type KeyObject } from 'node:crypto';
import { assertSecretKey } from '../crypto/key-provider.js';
import { assertKeyId, decodeCanonicalBase64url, encodeDomain } from '../crypto/encoding.js';
import { LocalTransportError } from './transport-error.js';

export type TransportProofPurpose = 'csrf-proof' | 'oidc-proof';
export interface LocalTransportProofKey {
  readonly scope: 'local-test';
  readonly purpose: TransportProofPurpose;
  readonly keyId: string;
  readonly state: 'active' | 'read-only' | 'revoked' | 'unavailable';
  readonly validFrom: number;
  readonly validUntil: number;
  readonly key?: KeyObject;
}

/** Custody seam only. No implementation selects external services or reuses 2E lookup keys. */
export interface TransportProofKeyProvider {
  read(purpose: TransportProofPurpose, keyId: string): Promise<LocalTransportProofKey>;
  active(purpose: TransportProofPurpose): Promise<LocalTransportProofKey>;
}

export function proofMac(purpose: TransportProofPurpose, key: LocalTransportProofKey,
  now: number, fields: readonly (string | Buffer)[], write: boolean): string {
  let message: Buffer | undefined;
  try {
    if (!['csrf-proof', 'oidc-proof'].includes(purpose) || key.scope !== 'local-test' || key.purpose !== purpose ||
        !Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(key.validFrom) ||
        !Number.isSafeInteger(key.validUntil) || key.validFrom < 0 || key.validUntil <= key.validFrom ||
        now < key.validFrom || now >= key.validUntil ||
        (key.state !== 'active' && key.state !== 'read-only') || (write && key.state !== 'active')) throw new Error();
    assertKeyId(key.keyId);
    assertSecretKey(key.key);
    message = encodeDomain(['adr-cross', 'local-test', purpose, '1', key.keyId, ...fields]);
    return createHmac('sha256', key.key).update(message).digest('hex');
  } catch { throw new LocalTransportError('INVALID_PROOF'); }
  finally { message?.fill(0); }
}

export function tokenBytes(value: unknown): Buffer {
  try { return decodeCanonicalBase64url(value, 32, 32); }
  catch { throw new LocalTransportError('INVALID_PROOF'); }
}

export function sameProof(left: unknown, right: string): boolean {
  return typeof left === 'string' && /^[0-9a-f]{64}$/.test(left) && /^[0-9a-f]{64}$/.test(right) &&
    timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
}
