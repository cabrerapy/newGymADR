import crypto from 'node:crypto';
import {
  LocalAesGcm, LocalStorageLocator, LocalTestKeyring,
  type CryptoPurpose, type KeyLease, type LocalKeyEntry, type SessionCryptoBinding,
} from '../src/crypto/index.js';

export const namespace = { application: 'adr-cross', environment: 'local-test' } as const;
export const testTime = Date.UTC(2030, 0, 1);
export const purposes: readonly CryptoPurpose[] = ['session-lookup', 'oidc-lookup', 'token-envelope'];

export function entries(keyId = 'k0001'): KeyLease[] {
  return purposes.map((purpose) => ({ purpose, keyId, state: 'active' as const,
    key: crypto.generateKeySync('hmac', { length: 256 }),
    validFrom: testTime - 1_000, validUntil: testTime + 60_000 }));
}

export function fixture(config: readonly LocalKeyEntry[] = entries(), clock = () => new Date(testTime)) {
  const keyring = new LocalTestKeyring({ mode: 'local-test', entries: config });
  return { keyring, locator: new LocalStorageLocator(keyring, namespace, clock),
    cipher: new LocalAesGcm(keyring, namespace, clock) };
}

export async function binding(locator: LocalStorageLocator): Promise<SessionCryptoBinding> {
  return {
    schemaVersion: 2,
    sessionLocator: await locator.deriveSessionLocator(await locator.generateSessionIdentifier()),
    applicationUserId: 'synthetic-user', gymId: 'synthetic-gym', issuer: 'synthetic-issuer',
    clientId: 'synthetic-client', tokenSetVersion: 1, csrfVersion: 3,
    absoluteExpiresAt: new Date(testTime + 3_600_000),
  };
}

export function payload(): Buffer {
  const suffix = crypto.randomBytes(16);
  try { return Buffer.from(`synthetic-private-payload-${suffix.toString('hex')}`, 'utf8'); }
  finally { suffix.fill(0); }
}
