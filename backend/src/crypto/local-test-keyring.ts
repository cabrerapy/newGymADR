import { timingSafeEqual, type KeyObject } from 'node:crypto';
import { inspect } from 'node:util';
import { cryptoFailure, CryptoBoundaryError } from './crypto-error.js';
import { assertKeyId } from './encoding.js';
import {
  assertLease, assertPurpose, assertSecretKey,
  type CryptoPurpose, type KeyLease, type KeyProvider, type KeyState,
} from './key-provider.js';

export type LocalKeyEntry = {
  readonly purpose: CryptoPurpose;
  readonly keyId: string;
} & ({
  readonly state: 'active' | 'read-only';
  readonly key: KeyObject;
  readonly validFrom: number;
  readonly validUntil: number;
} | { readonly state: 'revoked' | 'unavailable' });

/** Test custody only. No default key, key generation, filesystem or AWS access. */
export class LocalTestKeyring implements KeyProvider {
  readonly scope = 'local-test' as const;
  readonly #entries = new Map<string, LocalKeyEntry>();

  constructor(options: { readonly mode: 'local-test'; readonly entries: readonly LocalKeyEntry[] }) {
    const material: Buffer[] = [];
    const activePurposes = new Set<CryptoPurpose>();
    try {
      if (!options || options.mode !== 'local-test' || !Array.isArray(options.entries) || options.entries.length > 32) {
        throw new CryptoBoundaryError('LOCAL_ONLY');
      }
      for (const entry of options.entries) {
        if (!entry) throw new CryptoBoundaryError('INVALID_KEY');
        assertPurpose(entry.purpose);
        assertKeyId(entry.keyId);
        const reference = `${entry.purpose}:${entry.keyId}`;
        if (this.#entries.has(reference) ||
            !['active', 'read-only', 'revoked', 'unavailable'].includes(entry.state)) {
          throw new CryptoBoundaryError('INVALID_KEY');
        }
        if (entry.state === 'active' || entry.state === 'read-only') {
          assertSecretKey(entry.key);
          if (!Number.isSafeInteger(entry.validFrom) || !Number.isSafeInteger(entry.validUntil) ||
              entry.validFrom < 0 || entry.validUntil <= entry.validFrom) {
            throw new CryptoBoundaryError('INVALID_KEY');
          }
          const bytes = entry.key.export();
          material.push(bytes);
          if (material.slice(0, -1).some((other) => timingSafeEqual(other, bytes))) {
            throw new CryptoBoundaryError('INVALID_KEY');
          }
          if (entry.state === 'active') {
            if (activePurposes.has(entry.purpose)) throw new CryptoBoundaryError('INVALID_KEY');
            activePurposes.add(entry.purpose);
          }
        } else if ('key' in entry) {
          throw new CryptoBoundaryError('INVALID_KEY');
        }
        this.#entries.set(reference, Object.freeze({ ...entry }));
      }
    } catch (error) { throw cryptoFailure(error); }
    finally { for (const bytes of material) bytes.fill(0); }
  }

  async getActiveKey(purpose: CryptoPurpose, at: number): Promise<KeyLease> {
    assertPurpose(purpose);
    const entry = [...this.#entries.values()].find((item) => item.purpose === purpose && item.state === 'active');
    if (!entry) throw new CryptoBoundaryError('KEY_UNAVAILABLE');
    return this.read(entry, at, true);
  }

  async getReadKey(purpose: CryptoPurpose, keyId: string, at: number): Promise<KeyLease> {
    assertPurpose(purpose);
    assertKeyId(keyId);
    const entry = this.#entries.get(`${purpose}:${keyId}`);
    if (!entry) throw new CryptoBoundaryError('KEY_UNAVAILABLE');
    return this.read(entry, at, false);
  }

  private read(entry: LocalKeyEntry, at: number, write: boolean): KeyLease {
    if (entry.state === 'revoked') throw new CryptoBoundaryError('KEY_NOT_ALLOWED');
    if (entry.state === 'unavailable') throw new CryptoBoundaryError('KEY_UNAVAILABLE');
    if (!('key' in entry)) throw new CryptoBoundaryError('INVALID_KEY');
    const lease: KeyLease = { ...entry };
    assertLease(lease, entry.purpose, entry.keyId, at, write);
    return Object.freeze(lease);
  }

  describe(): readonly { readonly purpose: CryptoPurpose; readonly keyId: string; readonly state: KeyState }[] {
    return [...this.#entries.values()].map(({ purpose, keyId, state }) => ({ purpose, keyId, state }));
  }

  toJSON(): object { return { scope: this.scope, keys: this.describe() }; }
  [inspect.custom](): string { return 'LocalTestKeyring { material: [REDACTED] }'; }
}
