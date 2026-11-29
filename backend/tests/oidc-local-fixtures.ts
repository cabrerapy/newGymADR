import { randomUUID } from 'node:crypto';
import { oidcContractProof } from '../src/transport/oidc.js';
import { oidcFixture, now } from './transport-fixtures.js';

/** Fixture namespace and handles are public synthetic labels, never bearer credentials. */
export async function oidcLocalFixture(ref = `synthetic-oidc-${randomUUID()}`, at = now.getTime()) {
  const f = await oidcFixture();
  const key = { ...f.key, validFrom: at - 1_000, validUntil: at + 600_000 };
  const binding = { ...f.record, transactionRef: ref, verifierHandle: `synthetic-verifier-${randomUUID()}`,
    createdAt: new Date(at), expiresAt: new Date(at + 300_000) };
  const record = { ...binding,
    stateMac: oidcContractProof(binding, 'state', f.state, key, new Date(at)),
    nonceMac: oidcContractProof(binding, 'nonce', f.nonce, key, new Date(at)),
    browserBindingMac: oidcContractProof(binding, 'browser-binding', f.browserBinding, key, new Date(at)) };
  return { ...f, key, record, at, request: { transactionRef: ref, expectedVersion: 1,
    expectedAttemptVersion: 1, operationId: `synthetic-op-${randomUUID()}`, callback: f.input } };
}
