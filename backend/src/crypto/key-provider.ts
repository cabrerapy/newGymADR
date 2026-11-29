import { KeyObject } from 'node:crypto';
import { CryptoBoundaryError } from './crypto-error.js';
import { assertKeyId } from './encoding.js';

export type CryptoPurpose = 'session-lookup' | 'oidc-lookup' | 'token-envelope' | 'oidc-browser-slot' | 'pkce-envelope';
export type KeyState = 'active' | 'read-only' | 'revoked' | 'unavailable';

export interface KeyLease {
  readonly purpose: CryptoPurpose;
  readonly keyId: string;
  readonly state: 'active' | 'read-only';
  readonly validFrom: number;
  readonly validUntil: number;
  readonly key: KeyObject;
}

/** External custody can implement this contract later; no provider is selected implicitly. */
export interface KeyProvider {
  readonly scope: 'local-test';
  getActiveKey(purpose: CryptoPurpose, at: number): Promise<KeyLease>;
  getReadKey(purpose: CryptoPurpose, keyId: string, at: number): Promise<KeyLease>;
}

export interface LocalCryptoNamespace {
  readonly application: 'adr-cross';
  readonly environment: 'local-test';
}

export function assertPurpose(purpose: unknown): asserts purpose is CryptoPurpose {
  if (typeof purpose !== 'string' || !['session-lookup', 'oidc-lookup', 'token-envelope', 'oidc-browser-slot', 'pkce-envelope'].includes(purpose)) {
    throw new CryptoBoundaryError('INVALID_KEY');
  }
}

export function assertLocalProvider(provider: KeyProvider, namespace: LocalCryptoNamespace): void {
  if (!provider || provider.scope !== 'local-test' ||
      typeof provider.getActiveKey !== 'function' || typeof provider.getReadKey !== 'function' ||
      !namespace || namespace.application !== 'adr-cross' || namespace.environment !== 'local-test') {
    throw new CryptoBoundaryError('LOCAL_ONLY');
  }
}

export function assertSecretKey(key: unknown): asserts key is KeyObject {
  if (!(key instanceof KeyObject) || key.type !== 'secret' || key.symmetricKeySize !== 32) {
    throw new CryptoBoundaryError('INVALID_KEY');
  }
}

export function assertLease(
  lease: KeyLease, purpose: CryptoPurpose, keyId: string | undefined, at: number, write: boolean,
): void {
  if (!lease || lease.purpose !== purpose || (keyId !== undefined && lease.keyId !== keyId)) {
    throw new CryptoBoundaryError('INVALID_KEY');
  }
  assertKeyId(lease.keyId);
  assertSecretKey(lease.key);
  if (!Number.isSafeInteger(at) || at < 0 || !Number.isSafeInteger(lease.validFrom) ||
      !Number.isSafeInteger(lease.validUntil) || lease.validFrom < 0 ||
      lease.validUntil <= lease.validFrom || at < lease.validFrom || at >= lease.validUntil ||
      (lease.state !== 'active' && lease.state !== 'read-only') || (write && lease.state !== 'active')) {
    throw new CryptoBoundaryError('KEY_NOT_ALLOWED');
  }
}
