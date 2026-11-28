import { CryptoBoundaryError } from './crypto-error.js';
import { boundedText, encodeDomain } from './encoding.js';
import { validateStorageLocator } from './storage-locator.js';
import type { LocalTokenEnvelope } from './local-aes-gcm.js';

/** Future binding only; deliberately NOT a mapper for schema-1 synthetic sessions. */
export interface SessionCryptoBinding {
  readonly schemaVersion: 2;
  readonly sessionLocator: string;
  readonly applicationUserId: string;
  readonly gymId: string;
  readonly issuer: string;
  readonly clientId: string;
  readonly tokenSetVersion: number;
  readonly csrfVersion: number;
  readonly absoluteExpiresAt: Date;
}

/** Integration seam, no implementation of persistence or user authentication. */
export interface SessionCryptoPort {
  deriveSessionLocator(identifier: string): Promise<string>;
  seal(payload: Buffer, binding: SessionCryptoBinding): Promise<LocalTokenEnvelope>;
  open(envelope: unknown, expectedBinding: SessionCryptoBinding): Promise<Buffer>;
}

export function encodeSessionBinding(binding: SessionCryptoBinding): Buffer {
  try {
    const expected = ['schemaVersion', 'sessionLocator', 'applicationUserId', 'gymId', 'issuer',
      'clientId', 'tokenSetVersion', 'csrfVersion', 'absoluteExpiresAt'];
    if (!binding || ![Object.prototype, null].includes(Object.getPrototypeOf(binding)) ||
        Reflect.ownKeys(binding).length !== expected.length ||
        Object.keys(binding).some((key) => !expected.includes(key)) ||
        expected.some((key) => !('value' in (Object.getOwnPropertyDescriptor(binding, key) ?? {}))) ||
        binding.schemaVersion !== 2) {
      throw new Error();
    }
    validateStorageLocator(binding.sessionLocator, 'session');
    for (const value of [binding.applicationUserId, binding.gymId, binding.issuer, binding.clientId]) {
      boundedText(value);
    }
    for (const version of [binding.tokenSetVersion, binding.csrfVersion]) {
      if (!Number.isSafeInteger(version) || version < 1) throw new Error();
    }
    if (!(binding.absoluteExpiresAt instanceof Date) || !Number.isSafeInteger(binding.absoluteExpiresAt.getTime()) ||
        binding.absoluteExpiresAt.getTime() < 0) throw new Error();
    return encodeDomain(['adr-cross', 'local-test', 'session-binding', '1', '2', binding.sessionLocator,
      binding.applicationUserId, binding.gymId, binding.issuer, binding.clientId,
      String(binding.tokenSetVersion), String(binding.csrfVersion), String(binding.absoluteExpiresAt.getTime())]);
  } catch { throw new CryptoBoundaryError('INVALID_CONTEXT'); }
}
