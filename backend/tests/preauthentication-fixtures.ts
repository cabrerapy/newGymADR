import crypto from 'node:crypto';
import { LocalAesGcm, LocalStorageLocator, LocalTestKeyring, type CryptoPurpose,
  type PreauthenticationBinding } from '../src/crypto/index.js';
import { proofKey, publicOrigin, token } from './transport-fixtures.js';
import { namespace, testTime } from './crypto-fixtures.js';

export function preauthCrypto(at = testTime, clock = () => new Date(at)) {
  const purposes: CryptoPurpose[] = ['session-lookup', 'oidc-lookup', 'token-envelope', 'oidc-browser-slot', 'pkce-envelope'];
  const entries = purposes.map(purpose => ({ purpose, keyId: 'k0001', state: 'active' as const,
    key: crypto.generateKeySync('hmac', { length: 256 }), validFrom: at - 1000, validUntil: at + 172_800_000 }));
  const keyring = new LocalTestKeyring({ mode: 'local-test', entries });
  const key = { ...proofKey('oidc-proof'), validFrom: at - 1000, validUntil: at + 172_800_000 };
  const config = { publicOrigin, issuer: 'https://issuer.invalid/pool', clientId: 'synthetic-client', redirectUri: publicOrigin + '/auth/callback' };
  return { entries, keyring, key, config, locator: new LocalStorageLocator(keyring, namespace, clock),
    cipher: new LocalAesGcm(keyring, namespace, clock) };
}

export async function preauthInput(c: ReturnType<typeof preauthCrypto>, ref = `synthetic-oidc-${crypto.randomUUID()}`, cookieHeader?: string) {
  const browser = await c.locator.generateOidcTransactionIdentifier();
  return { transactionRef: ref, stateIdentifier: await c.locator.generateOidcTransactionIdentifier(),
    nonce: token(), cookieHeader: cookieHeader ?? `__Host-adr_oidc=${browser}`,
    verifier: Buffer.from(token(), 'ascii'), operationId: `synthetic-op-${crypto.randomUUID()}` };
}

export async function preauthBinding(c: ReturnType<typeof preauthCrypto>, at = testTime): Promise<PreauthenticationBinding> {
  return { schemaVersion: 1, purpose: 'pkce', epoch: 'synthetic-epoch-unit',
    transactionLocator: await c.locator.deriveOidcTransactionLocator(await c.locator.generateOidcTransactionIdentifier()),
    browserSlot: await c.locator.deriveOidcBrowserSlot(await c.locator.generateOidcTransactionIdentifier()),
    attemptVersion: 1, ...c.config, codeChallenge: crypto.createHash('sha256').update('synthetic-challenge').digest('base64url'), expiresAt: at + 300_000 };
}
