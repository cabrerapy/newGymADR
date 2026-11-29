import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OperationalSecurityError, recoveryTransition, advanceRecovery, requireCurrentEpoch, type RecoveryEvidence, type RecoveryEvent } from '../src/operational-security/epoch.js';
import { validateCacheLimits, validateKeyUse, type KeyRequest } from '../src/operational-security/key-custody.js';
import { assertLifecycleCommit, outcomeAction, cleanupEligible, effectivelyExpired, type MutationContext, type RetentionEvidence } from '../src/operational-security/lifecycle-retention.js';
import { TestEpochAuthority, TestKeyCustody } from './operational-security-fixtures.js';
import type { KeyProvider } from '../src/crypto/key-provider.js';
import type { SyntheticEpochAuthority } from '../src/session-finalization/model.js';
const request: KeyRequest = { purpose: 'session-lookup', version: 'k0001', kind: 'hmac-sha256', use: 'issue' };
const evidence: RecoveryEvidence = { independentAuthorityVerified: true, previousWritersFenced: true, oldContextsRejected: true, ownerAuthorized: true, checksPassed: true };
const retention: RetentionEvidence = { now: 100, effectiveExpiresAt: 50, retainUntil: 90, terminal: true, dependencyRetainUntil: [95], dependenciesComplete: true, writersFenced: true, replayWindowClosed: true, independentGenerationRetired: false, auditHold: false };
const context: MutationContext = { sessionRef: 'synthetic-session', familyRef: 'synthetic-family', userRef: 'synthetic-user', guard: { generation: 1, sessionVersion: 1, familyVersion: 1, userVersion: 1, tokenSetVersion: 1, csrfVersion: 1 }, active: true, absoluteExpiresAt: 200 };
const transport = { originValid: true, csrfValid: true };

test('2L key resolves synthetic material and active immutable metadata', async () => {
  const p = new TestKeyCustody(); p.add('session-lookup');
  assert.equal((await p.active('session-lookup')).version, 'k0001');
  assert.equal(await p.withMaterial(request, async key => key.symmetricKeySize), 32); await p.dispose();
});
test('2L key rejects wrong purpose and AES/HMAC confusion', async () => {
  const p = new TestKeyCustody(); p.add('session-lookup');
  await assert.rejects(p.authorize({ ...request, purpose: 'oidc-lookup' }));
  await assert.rejects(p.authorize({ ...request, kind: 'aes-256-gcm' })); await p.dispose();
});
test('2L revoked material cannot be reused from a descriptor snapshot', async () => {
  const p = new TestKeyCustody(); p.add('session-lookup'); await p.authorize(request);
  await p.invalidate('session-lookup', 'k0001');
  await assert.rejects(p.withMaterial(request, async () => 'must-not-run'), { code: 'DENIED' });
});
test('2L absent key and unavailable provider fail closed without fallback', async () => {
  const p = new TestKeyCustody(); await assert.rejects(p.authorize(request), { code: 'DENIED' });
  p.add('session-lookup'); p.unavailable = true;
  await assert.rejects(p.authorize(request), { code: 'UNAVAILABLE' });
  await assert.rejects(p.active('session-lookup'), { code: 'UNAVAILABLE' }); await p.dispose();
});
test('2L read-only rotation and validity boundaries reject issuance and expiry', async () => {
  const p = new TestKeyCustody(); p.add('session-lookup', 'k0001', 'read-only');
  await p.authorize({ ...request, use: 'read' }); await assert.rejects(p.authorize(request));
  const d = await p.authorize({ ...request, use: 'read' });
  assert.throws(() => validateKeyUse({ ...request, use: 'read' }, d, 1000)); await p.dispose();
});
test('2L cache limits bounded; disposal rejects subsequent use', async () => {
  validateCacheLimits({ maxEntries: 2, maxBytes: 64, maxAgeMs: 100 });
  for (const c of [{ maxEntries: 33, maxBytes: 1056, maxAgeMs: 1 }, { maxEntries: 1, maxBytes: 31, maxAgeMs: 1 }, { maxEntries: 1, maxBytes: 32, maxAgeMs: 60001 }]) assert.throws(() => validateCacheLimits(c));
  const p = new TestKeyCustody(); p.add('token-envelope'); await p.dispose();
  await assert.rejects(p.authorize({ purpose: 'token-envelope', version: 'k0001', kind: 'aes-256-gcm', use: 'read' }));
});
test('2L current epoch accepted, old epoch rejected', async () => {
  const a = new TestEpochAuthority(); assert.equal((await requireCurrentEpoch(a, 1)).generation, 1);
  await assert.rejects(requireCurrentEpoch(a, 2), { code: 'DENIED' });
});
test('2L concurrent conditional epoch advance has one synthetic winner', async () => {
  const a = new TestEpochAuthority(); a.snapshot = { ...a.snapshot, mode: 'incident' };
  const results = await Promise.allSettled([advanceRecovery(a, a.snapshot, 'advance', evidence, 'synthetic-one'), advanceRecovery(a, a.snapshot, 'advance', evidence, 'synthetic-two')]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1); assert.equal(a.snapshot.generation, 2);
  await assert.rejects(requireCurrentEpoch(a, 1));
});
test('2L authority failure and uncertain write disclose no provider message', async () => {
  const a = new TestEpochAuthority(); a.unavailable = true;
  await assert.rejects(requireCurrentEpoch(a, 1), { code: 'UNAVAILABLE' });
  await assert.rejects(advanceRecovery(a, a.snapshot, 'block', evidence, 'synthetic-op'), { code: 'UNCERTAIN' });
});
test('2L all recovery phases deny authentication until authorized resume', async () => {
  const a = new TestEpochAuthority();
  for (const event of ['block', 'detect', 'advance', 'invalidate', 'authorize'] as RecoveryEvent[]) {
    await advanceRecovery(a, a.snapshot, event, evidence, 'synthetic-op'); await assert.rejects(requireCurrentEpoch(a, a.snapshot.generation));
  }
  await advanceRecovery(a, a.snapshot, 'resume', evidence, 'synthetic-op');
  assert.equal((await requireCurrentEpoch(a, 2)).mode, 'serving'); await assert.rejects(requireCurrentEpoch(a, 1));
});
test('2L missing recovery evidence and invalid transitions denied', () => {
  const a = new TestEpochAuthority();
  assert.throws(() => recoveryTransition(a.snapshot, 'resume', evidence));
  assert.throws(() => recoveryTransition({ ...a.snapshot, mode: 'incident' }, 'advance', { ...evidence, independentAuthorityVerified: false }));
  assert.throws(() => recoveryTransition({ ...a.snapshot, mode: 'authorized' }, 'resume', { ...evidence, ownerAuthorized: false }));
});
test('2L provider contract forbids generation rollback and revision reuse', async () => {
  const a = new TestEpochAuthority(); a.snapshot = { ...a.snapshot, generation: 2 };
  await assert.rejects(a.compareAndSet(a.snapshot, { ...a.snapshot, generation: 1, revision: 2 }));
  await assert.rejects(a.compareAndSet(a.snapshot, a.snapshot));
  assert.throws(() => recoveryTransition({ ...a.snapshot, revision: Number.MAX_SAFE_INTEGER }, 'block', evidence));
});
test('2L retention before safe limit denied and after all limits eligible', () => {
  assert.equal(cleanupEligible({ ...retention, now: 94 }), false); assert.equal(cleanupEligible(retention), true);
  assert.equal(cleanupEligible({ ...retention, now: 95 }), true);
});
test('2L receipt dependency, pending fence, audit hold and missing proof prevent cleanup', () => {
  for (const patch of [{ dependencyRetainUntil: [101] }, { dependenciesComplete: false }, { terminal: false }, { writersFenced: false }, { auditHold: true }, { replayWindowClosed: false }, { retainUntil: NaN }]) assert.equal(cleanupEligible({ ...retention, ...patch }), false);
  assert.equal(cleanupEligible({ ...retention, replayWindowClosed: false, independentGenerationRetired: true }), true);
});
test('2L effective expiration independent of eventual TTL', () => {
  assert.equal(effectivelyExpired(50, 50, 100), true); assert.equal(effectivelyExpired(50, 100, 50), true);
  assert.equal(effectivelyExpired(49, 50, 100), false); assert.throws(() => effectivelyExpired(NaN, 1, 2));
});
test('2L concurrent revocation fences every refresh activation dimension', () => {
  const a = new TestEpochAuthority(); assertLifecycleCommit(context, context, a.snapshot, 100, transport);
  for (const field of Object.keys(context.guard) as (keyof typeof context.guard)[]) assert.throws(() => assertLifecycleCommit(context, { ...context, guard: { ...context.guard, [field]: 2 } }, a.snapshot, 100, transport));
  assert.throws(() => assertLifecycleCommit(context, { ...context, active: false }, a.snapshot, 100, transport));
});
test('2L absolute expiry cannot extend and Origin/CSRF/recovery are mandatory', () => {
  const a = new TestEpochAuthority();
  assert.throws(() => assertLifecycleCommit(context, context, a.snapshot, 200, transport));
  assert.throws(() => assertLifecycleCommit(context, { ...context, absoluteExpiresAt: 300 }, a.snapshot, 100, transport));
  for (const t of [{ originValid: false, csrfValid: true }, { originValid: true, csrfValid: false }]) assert.throws(() => assertLifecycleCommit(context, context, a.snapshot, 100, t));
  assert.throws(() => assertLifecycleCommit(context, context, { ...a.snapshot, mode: 'blocked' }, 100, transport));
});
test('2L errors sanitize injected code and unknown provider secrets', async () => {
  const e = new OperationalSecurityError('synthetic-secret' as never); assert.equal(e.code, 'DENIED'); assert.ok(!JSON.stringify(e).includes('synthetic-secret'));
  const p = new TestKeyCustody(); p.add('session-lookup');
  await assert.rejects(p.withMaterial(request, async () => { throw new Error('synthetic-private-key'); }), err => !String(err).includes('synthetic-private-key') && !('cause' in (err as object))); await p.dispose();
});
test('2L additive scopes cannot silently replace 2E or 2J providers', () => {
  type Compatible<A, B> = A extends B ? true : false;
  const cryptoCompatible: Compatible<TestKeyCustody, KeyProvider> = false;
  const epochCompatible: Compatible<TestEpochAuthority, SyntheticEpochAuthority> = false;
  assert.equal(cryptoCompatible, false); assert.equal(epochCompatible, false);
});
test('2L lifecycle guards cannot cross session, family or user references', () => {
  const a = new TestEpochAuthority();
  for (const field of ['sessionRef', 'familyRef', 'userRef'] as const)
    assert.throws(() => assertLifecycleCommit(context, { ...context, [field]: 'synthetic-other' }, a.snapshot, 100, transport));
});
test('2L uncertain outcome permits reconciliation only, never replay or secret delivery', () => {
  assert.equal(outcomeAction('uncertain'), 'reconcile'); assert.equal(outcomeAction('closed'), 'restart');
  assert.equal(outcomeAction('committed'), 'complete'); assert.equal(outcomeAction('conflict'), 'restart');
  assert.throws(() => outcomeAction('synthetic-unknown' as never));
});
