import { createSecretKey, randomBytes, type KeyObject } from 'node:crypto';
import { OperationalSecurityError, type EpochAuthority, type EpochSnapshot } from '../src/operational-security/epoch.js';
import { custodyBoundary, validateKeyRequest, validateKeyUse, validateCacheLimits,
  type KeyCustody, type KeyDescriptor, type KeyPurpose, type KeyRequest } from '../src/operational-security/key-custody.js';
/** Test-only authority; no durable or distributed atomicity claim. */
export class TestEpochAuthority implements EpochAuthority {
  snapshot: EpochSnapshot = Object.freeze({ scope: 'local-contract', generation: 1, revision: 1, mode: 'serving' });
  unavailable = false;
  async read() { if (this.unavailable) throw new Error('synthetic-private-authority'); return { ...this.snapshot }; }
  async compareAndSet(expected: EpochSnapshot, next: EpochSnapshot) {
    if (this.unavailable) throw new Error('synthetic-private-authority');
    if (JSON.stringify(expected) !== JSON.stringify(this.snapshot)) throw new OperationalSecurityError('CONFLICT');
    if (next.revision !== expected.revision + 1 || next.generation < expected.generation || next.generation > expected.generation + 1)
      throw new OperationalSecurityError('DENIED');
    this.snapshot = Object.freeze({ ...next }); return this.read();
  }
}
export class TestKeyCustody implements KeyCustody {
  readonly cacheLimits = { maxEntries: 0, maxBytes: 0, maxAgeMs: 0 };
  readonly entries = new Map<string, { descriptor: KeyDescriptor; key?: KeyObject }>();
  unavailable = false;
  constructor() { validateCacheLimits(this.cacheLimits); }
  add(purpose: KeyPurpose, version = 'k0001', state: KeyDescriptor['state'] = 'active') {
    const kind = ['pkce-envelope', 'token-envelope'].includes(purpose) ? 'aes-256-gcm' : 'hmac-sha256';
    const bytes = randomBytes(32);
    try { this.entries.set(`${purpose}:${version}`, { descriptor: { purpose, version, kind, state, notBefore: 0, notAfter: 1000, manifestRevision: 1 }, key: createSecretKey(bytes) }); }
    finally { bytes.fill(0); }
  }
  async active(purpose: KeyPurpose) {
    return custodyBoundary(async () => {
      if (this.unavailable) throw new Error('synthetic-private-key');
      const d = [...this.entries.values()].find(e => e.descriptor.purpose === purpose && e.descriptor.state === 'active')?.descriptor;
      if (!d) throw new OperationalSecurityError('DENIED'); return { ...d };
    });
  }
  async authorize(r: KeyRequest) {
    return custodyBoundary(async () => {
      validateKeyRequest(r); if (this.unavailable) throw new Error('synthetic-private-key');
      const e = this.entries.get(`${r.purpose}:${r.version}`); if (!e?.key) throw new OperationalSecurityError('DENIED');
      validateKeyUse(r, e.descriptor, 100); return { ...e.descriptor };
    });
  }
  async withMaterial<T>(r: KeyRequest, use: (k: KeyObject) => Promise<T>) {
    return custodyBoundary(async () => {
      await this.authorize(r);
      const e = this.entries.get(`${r.purpose}:${r.version}`)!;
      // Reauthorize after the async boundary; cached descriptor never grants use.
      validateKeyUse(r, e.descriptor, 100); if (!e.key) throw new OperationalSecurityError('DENIED');
      return use(e.key);
    });
  }
  async invalidate(p: KeyPurpose, v: string) { const e = this.entries.get(`${p}:${v}`); if(e) { e.descriptor = { ...e.descriptor, state: 'revoked' }; delete e.key; } }
  async dispose() { this.entries.clear(); }
}
