import { createHmac, timingSafeEqual } from 'node:crypto';
import { clockTimestamp, cryptoFailure, CryptoBoundaryError } from './crypto-error.js';
import { encodeDomain } from './encoding.js';
import { generateIdentifier, parseIdentifier, type IdentifierKind } from './identifiers.js';
import {
  assertLease, assertLocalProvider, type CryptoPurpose, type KeyProvider, type LocalCryptoNamespace,
} from './key-provider.js';

const purposes = { session: 'session-lookup', 'oidc-transaction': 'oidc-lookup' } as const;
const prefixes = { session: 'SESSION', 'oidc-transaction': 'AUTH_TX' } as const;

export function validateStorageLocator(value: unknown, kind: IdentifierKind): asserts value is string {
  if ((kind !== 'session' && kind !== 'oidc-transaction') || typeof value !== 'string' ||
      !new RegExp(`^${prefixes[kind]}#v1#k[0-9]{4}#[0-9a-f]{64}$`).test(value)) {
    throw new CryptoBoundaryError('INVALID_INPUT');
  }
}

/** Explicit local-only composition. No repository calls and no authentication grant. */
export class LocalStorageLocator {
  readonly #provider: KeyProvider;
  readonly #clock: () => Date;
  constructor(
    provider: KeyProvider,
    namespace: LocalCryptoNamespace,
    clock: () => Date = () => new Date(),
  ) {
    assertLocalProvider(provider, namespace);
    this.#provider = provider;
    this.#clock = clock;
  }

  private async issue(kind: IdentifierKind): Promise<string> {
    try {
      const purpose = purposes[kind];
      const lease = await this.#provider.getActiveKey(purpose, clockTimestamp(this.#clock));
      assertLease(lease, purpose, undefined, clockTimestamp(this.#clock), true);
      return generateIdentifier(kind, lease.keyId);
    } catch (error) { throw cryptoFailure(error); }
  }

  generateSessionIdentifier(): Promise<string> { return this.issue('session'); }
  generateOidcTransactionIdentifier(): Promise<string> { return this.issue('oidc-transaction'); }

  private async derive(value: string, kind: IdentifierKind): Promise<string> {
    let secret: Buffer | undefined;
    let message: Buffer | undefined;
    try {
      const parsed = parseIdentifier(value, kind);
      secret = parsed.randomBytes;
      const purpose: CryptoPurpose = purposes[kind];
      const lease = await this.#provider.getReadKey(purpose, parsed.keyId, clockTimestamp(this.#clock));
      assertLease(lease, purpose, parsed.keyId, clockTimestamp(this.#clock), false);
      message = encodeDomain(['adr-cross', 'local-test', purpose, '1', parsed.keyId, secret]);
      const digest = createHmac('sha256', lease.key).update(message).digest('hex');
      return `${prefixes[kind]}#v1#${parsed.keyId}#${digest}`;
    } catch (error) { throw cryptoFailure(error); }
    finally { secret?.fill(0); message?.fill(0); }
  }

  deriveSessionLocator(identifier: string): Promise<string> { return this.derive(identifier, 'session'); }
  deriveOidcTransactionLocator(identifier: string): Promise<string> { return this.derive(identifier, 'oidc-transaction'); }

  /** Independent key purpose and framing; browser cookie is never persisted. */
  async deriveOidcBrowserSlot(identifier: string): Promise<string> {
    let secret: Buffer | undefined, message: Buffer | undefined;
    try {
      const parsed = parseIdentifier(identifier, 'oidc-transaction');
      secret = parsed.randomBytes;
      const lease = await this.#provider.getReadKey('oidc-browser-slot', parsed.keyId, clockTimestamp(this.#clock));
      assertLease(lease, 'oidc-browser-slot', parsed.keyId, clockTimestamp(this.#clock), false);
      message = encodeDomain(['adr-cross', 'local-test', 'oidc-browser-slot', '1', parsed.keyId, secret]);
      return `BROWSER#v1#${parsed.keyId}#${createHmac('sha256', lease.key).update(message).digest('hex')}`;
    } catch (error) { throw cryptoFailure(error); }
    finally { secret?.fill(0); message?.fill(0); }
  }

  private async verify(identifier: string, locator: string, kind: IdentifierKind): Promise<boolean> {
    try {
      validateStorageLocator(locator, kind);
      const expected = await this.derive(identifier, kind);
      // Both inputs are canonical and have a fixed public prefix/length.
      return timingSafeEqual(Buffer.from(expected, 'ascii'), Buffer.from(locator, 'ascii'));
    } catch (error) { throw cryptoFailure(error); }
  }

  verifySessionLocator(identifier: string, locator: string): Promise<boolean> {
    return this.verify(identifier, locator, 'session');
  }
  verifyOidcTransactionLocator(identifier: string, locator: string): Promise<boolean> {
    return this.verify(identifier, locator, 'oidc-transaction');
  }
}
