import crypto from 'node:crypto';
import { clockTimestamp, cryptoFailure, CryptoBoundaryError } from './crypto-error.js';
import { assertKeyId, decodeCanonicalBase64url, encodeDomain } from './encoding.js';
import {
  assertLease, assertLocalProvider, type KeyProvider, type LocalCryptoNamespace, type CryptoPurpose,
} from './key-provider.js';
import { encodeSessionBinding, type SessionCryptoBinding } from './session-crypto-port.js';
import { encodePreauthenticationBinding, type PreauthenticationBinding } from './preauthentication-binding.js';

export const MAX_LOCAL_PLAINTEXT_BYTES = 24_576;
export const MAX_LOCAL_NONCES_PER_KEY = 10_000;

export interface LocalTokenEnvelope {
  readonly version: 1;
  readonly algorithm: 'AES-256-GCM';
  readonly aadVersion: 1;
  readonly keyId: string;
  readonly nonce: string;
  readonly ciphertext: string;
  readonly tag: string;
}

function parseEnvelope(value: unknown): LocalTokenEnvelope {
  try {
    if (typeof value !== 'object' || value === null || Array.isArray(value) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new Error();
    const fields = ['version', 'algorithm', 'aadVersion', 'keyId', 'nonce', 'ciphertext', 'tag'];
    const descriptors = Object.getOwnPropertyDescriptors(value);
    if (Reflect.ownKeys(value).length !== fields.length ||
        fields.some((name) => !descriptors[name] || !('value' in descriptors[name]!))) throw new Error();
    const item = value as Record<string, unknown>;
    if (item.version !== 1 || item.aadVersion !== 1 || item.algorithm !== 'AES-256-GCM') throw new Error();
    assertKeyId(item.keyId);
    decodeCanonicalBase64url(item.nonce, 12, 12);
    decodeCanonicalBase64url(item.tag, 16, 16);
    decodeCanonicalBase64url(item.ciphertext, MAX_LOCAL_PLAINTEXT_BYTES);
    return Object.freeze({ version: 1, algorithm: 'AES-256-GCM', aadVersion: 1,
      keyId: item.keyId, nonce: item.nonce as string,
      ciphertext: item.ciphertext as string, tag: item.tag as string });
  } catch { throw new CryptoBoundaryError('INVALID_ENVELOPE'); }
}

/** Local tests only. This is NOT a KMS/envelope-encryption provider. */
export class LocalAesGcm {
  readonly #provider: KeyProvider;
  readonly #clock: () => Date;
  readonly #nonces = new Map<string, Set<string>>();

  constructor(provider: KeyProvider, namespace: LocalCryptoNamespace, clock: () => Date = () => new Date()) {
    assertLocalProvider(provider, namespace);
    this.#provider = provider;
    this.#clock = clock;
  }

  private nonce(keyId: string): Buffer {
    let used = this.#nonces.get(keyId);
    if (!used) {
      if (this.#nonces.size >= 32) throw new CryptoBoundaryError('NONCE_LIMIT');
      used = new Set();
      this.#nonces.set(keyId, used);
    }
    if (used.size >= MAX_LOCAL_NONCES_PER_KEY) throw new CryptoBoundaryError('NONCE_LIMIT');
    for (let attempt = 0; attempt < 3; attempt++) {
      const nonce = crypto.randomBytes(12);
      if (!Buffer.isBuffer(nonce) || nonce.length !== 12) {
        if (Buffer.isBuffer(nonce)) nonce.fill(0);
        throw new CryptoBoundaryError('CRYPTO_FAILURE');
      }
      const encoded = nonce.toString('base64url');
      if (!used.has(encoded)) { used.add(encoded); return nonce; }
      nonce.fill(0);
    }
    throw new CryptoBoundaryError('CRYPTO_FAILURE');
  }

  async seal(payload: Buffer, binding: SessionCryptoBinding): Promise<LocalTokenEnvelope> {
    return this.sealBound(payload, () => encodeSessionBinding(binding), 'local-token-envelope', 'token-envelope');
  }

  async sealPreauthentication(payload: Buffer, binding: PreauthenticationBinding): Promise<LocalTokenEnvelope> {
    return this.sealBound(payload, () => encodePreauthenticationBinding(binding), 'local-pkce-envelope', 'pkce-envelope');
  }

  private async sealBound(payload: Buffer, encode: () => Buffer, domain: string, purpose: CryptoPurpose): Promise<LocalTokenEnvelope> {
    let plaintext: Buffer | undefined;
    let nonce: Buffer | undefined;
    let bindingBytes: Buffer | undefined;
    let aad: Buffer | undefined;
    try {
      if (!Buffer.isBuffer(payload) || payload.length > MAX_LOCAL_PLAINTEXT_BYTES) {
        throw new CryptoBoundaryError('INVALID_INPUT');
      }
      plaintext = Buffer.from(payload);
      bindingBytes = encode();
      const lease = await this.#provider.getActiveKey(purpose, clockTimestamp(this.#clock));
      assertLease(lease, purpose, undefined, clockTimestamp(this.#clock), true);
      nonce = this.nonce(lease.keyId);
      aad = encodeDomain([domain, '1', 'AES-256-GCM', '1', lease.keyId, bindingBytes]);
      const cipher = crypto.createCipheriv('aes-256-gcm', lease.key, nonce, { authTagLength: 16 });
      cipher.setAAD(aad);
      const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      return Object.freeze({ version: 1, algorithm: 'AES-256-GCM', aadVersion: 1, keyId: lease.keyId,
        nonce: nonce.toString('base64url'), ciphertext: ciphertext.toString('base64url'),
        tag: cipher.getAuthTag().toString('base64url') });
    } catch (error) { throw cryptoFailure(error); }
    finally { plaintext?.fill(0); nonce?.fill(0); bindingBytes?.fill(0); aad?.fill(0); }
  }

  async open(value: unknown, expectedBinding: SessionCryptoBinding): Promise<Buffer> {
    return this.openBound(value, () => encodeSessionBinding(expectedBinding), 'local-token-envelope', 'token-envelope');
  }

  async openPreauthentication(value: unknown, expectedBinding: PreauthenticationBinding): Promise<Buffer> {
    return this.openBound(value, () => encodePreauthenticationBinding(expectedBinding), 'local-pkce-envelope', 'pkce-envelope');
  }

  private async openBound(value: unknown, encode: () => Buffer, domain: string, purpose: CryptoPurpose): Promise<Buffer> {
    let partial: Buffer | undefined;
    let tail: Buffer | undefined;
    let bindingBytes: Buffer | undefined;
    let aad: Buffer | undefined;
    try {
      const envelope = parseEnvelope(value);
      bindingBytes = encode();
      const lease = await this.#provider.getReadKey(purpose, envelope.keyId, clockTimestamp(this.#clock));
      assertLease(lease, purpose, envelope.keyId, clockTimestamp(this.#clock), false);
      aad = encodeDomain([domain, '1', 'AES-256-GCM', '1', envelope.keyId, bindingBytes]);
      const decipher = crypto.createDecipheriv('aes-256-gcm', lease.key,
        Buffer.from(envelope.nonce, 'base64url'), { authTagLength: 16 });
      decipher.setAAD(aad);
      decipher.setAuthTag(Buffer.from(envelope.tag, 'base64url'));
      partial = decipher.update(Buffer.from(envelope.ciphertext, 'base64url'));
      tail = decipher.final();
      // Nothing leaves the boundary until final() authenticates the complete message.
      return Buffer.concat([partial, tail]);
    } catch (error) { throw cryptoFailure(error); }
    finally { partial?.fill(0); tail?.fill(0); bindingBytes?.fill(0); aad?.fill(0); }
  }
}
