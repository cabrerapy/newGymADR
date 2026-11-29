import assert from 'node:assert/strict';
import { test } from 'node:test';
import { advanceRecovery, requireCurrentEpoch, recoveryTransition, type EpochAuthority } from '../src/operational-security/epoch.js';
import { RestoreSimulation, SimulatedControl, recoveryEvidence, recover } from './epoch-restore-fixtures.js';
const session = 'synthetic-session', oidc = 'synthetic-oidc';
function setup() { const s = new RestoreSimulation(); s.seed(session, 'session', 'active'); s.seed(oidc, 'oidc', 'pending'); return s; }

test('2M simulation: current epoch reads session and consumes once', () => {
  const s = setup(), ticket = s.capture(); assert.equal(s.read(session, ticket).status, 'active');
  s.mutate(oidc, ticket, 1, 'consume'); assert.throws(() => s.mutate(oidc, ticket, 1, 'consume'));
});
test('2M simulation: stale epoch denied even with current revision', async () => {
  const s = setup(); await recover(s); s.seed(session, 'session', 'active');
  assert.throws(() => s.read(session, { ...s.capture(), generation: 1 }), { code: 'DENIED' });
});
test('2M unit: conditional advance uses existing recovery contract', async () => {
  const a = new SimulatedControl(); let current = await a.read();
  for (const event of ['block', 'detect', 'advance'] as const) current = await advanceRecovery(a, current, event, recoveryEvidence, `synthetic-${event}`);
  assert.equal(current.generation, 2); assert.equal(current.mode, 'advanced');
});
test('2M simulation: two concurrent advances have exactly one local winner', async () => {
  const a = new SimulatedControl(); let current = await a.read();
  for (const e of ['block', 'detect'] as const) current = await advanceRecovery(a, current, e, recoveryEvidence, `synthetic-${e}`);
  const results = await Promise.allSettled(['synthetic-one', 'synthetic-two'].map(op => advanceRecovery(a, current, 'advance', recoveryEvidence, op)));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1); assert.equal((await a.read()).generation, 2);
});
test('2M simulation: unavailable authority fails read and mutation closed', () => {
  const s = setup(), t = s.capture(); s.control.unavailable = true;
  assert.throws(() => s.read(session, t), { code: 'UNAVAILABLE' }); assert.throws(() => s.mutate(oidc, t, 1, 'consume')); assert.equal(s.row(oidc)?.status, 'pending');
});
test('2M simulation: blocked mode denies ongoing operations and restore before advance', async () => {
  const s = setup(), t = s.capture(), copy = s.copy(); await s.transition('block');
  assert.throws(() => s.read(session, t)); assert.throws(() => s.restore(copy)); assert.throws(() => s.mutate(oidc, t, 1, 'consume'));
});
test('2M simulation: partial auth restore cannot revive revoked session', async () => {
  const s = setup(), copy = s.copy(); s.mutate(session, s.capture(), 1, 'revoke');
  await recover(s, copy, [session]); assert.equal(s.row(session)?.status, 'active');
  assert.throws(() => s.read(session, s.capture()));
});
test('2M simulation: complete auth restore preserves newer control and denies all old contexts', async () => {
  const s = setup(), copy = s.copy(); s.mutate(oidc, s.capture(), 1, 'consume');
  await recover(s, copy); assert.equal(s.capture().generation, 2);
  assert.throws(() => s.read(session, s.capture())); assert.throws(() => s.mutate(oidc, s.capture(), 1, 'consume'));
});
test('2M simulation: old request remains rejected after service resumes', async () => {
  const s = setup(), old = s.capture(); await recover(s); s.seed(session, 'session', 'active');
  assert.throws(() => s.mutate(session, old, 1, 'refresh')); assert.equal(s.read(session, s.capture()).generation, 2);
});
test('2M simulation: finalization started before block cannot activate after recovery', async () => {
  const s = setup(), old = s.capture(); s.mutate(oidc, old, 1, 'consume'); await recover(s);
  assert.throws(() => s.mutate(oidc, old, 2, 'finalize')); assert.equal(s.row('synthetic-new-session'), undefined);
});
test('2M simulation: old consumed OIDC plus restored receipts cannot finalize', async () => {
  const s = setup(); s.mutate(oidc, s.capture(), 1, 'consume'); s.seed('synthetic-receipt', 'receipt', 'terminal');
  const copy = s.copy(); await recover(s, copy);
  assert.throws(() => s.mutate(oidc, s.capture(), 2, 'finalize')); assert.throws(() => s.read('synthetic-receipt', s.capture()));
});
test('2M simulation: restored session with new request still has obsolete generation', async () => {
  const s = setup(), copy = s.copy(); await recover(s, copy);
  assert.throws(() => s.read(session, s.capture())); assert.throws(() => s.mutate(session, s.capture(), 1, 'refresh'));
});
test('2M simulation: revocation racing recovery cannot reenable old session', async () => {
  for (const revocationFirst of [true, false]) {
    const s = setup(), t = s.capture();
    if(revocationFirst) s.mutate(session, t, 1, 'revoke');
    await s.transition('block'); if(!revocationFirst) assert.throws(() => s.mutate(session, t, 1, 'revoke'));
    for (const event of ['detect', 'advance', 'invalidate', 'authorize', 'resume'] as const) await s.transition(event);
    assert.throws(() => s.read(session, s.capture()));
  }
});
test('2M simulation: lost advance response requires receipt reconciliation without second advance', async () => {
  const s = setup(); await s.transition('block'); await s.transition('detect'); s.control.loseNextResponse = true;
  await assert.rejects(s.transition('advance', recoveryEvidence, 'synthetic-lost'), { code: 'UNCERTAIN' });
  assert.equal(s.control.current().generation, 2); await assert.rejects(s.transition('invalidate'), { code: 'UNCERTAIN' });
  assert.throws(() => s.reconcile('synthetic-unknown')); assert.throws(() => s.reconcile('synthetic-recovery-1')); assert.equal(s.reconcile('synthetic-lost'), 'applied');
  await s.transition('invalidate'); assert.equal(s.control.current().generation, 2);
});
test('2M unit: rollback and skipping recovery steps denied by authority', async () => {
  const a = new SimulatedControl(), current = a.current();
  await assert.rejects(a.compareAndSet(current, { ...current, generation: 0, revision: 2 }, 'synthetic-bad'));
  await assert.rejects(a.compareAndSet(current, { ...current, generation: 2, revision: 2 }, 'synthetic-skip'));
  assert.equal(a.current().generation, 1);
});
test('2M unit: errors contain no private cause or synthetic response details', async () => {
  const a = new SimulatedControl(); a.loseNextResponse = true;
  await assert.rejects(advanceRecovery(a, a.current(), 'block', recoveryEvidence, 'synthetic-lost'), e =>
    !String(e).includes('synthetic-private-response') && !('cause' in (e as object)));
});
test('2M unit: authority implements 2L and recovery needs explicit evidence', async () => {
  const a: EpochAuthority = new SimulatedControl(); assert.equal((await requireCurrentEpoch(a, 1)).generation, 1);
  assert.throws(() => recoveryTransition({ ...new SimulatedControl().current(), mode: 'authorized' }, 'resume', { ...recoveryEvidence, ownerAuthorized: false }));
});
test('2M simulation: independent stores without coordination reject activation', () => {
  const s = setup(), t = s.capture(); s.coordinationAvailable = false;
  assert.throws(() => s.mutate(oidc, t, 1, 'consume'), { code: 'DENIED' });
  assert.equal(s.row(oidc)?.status, 'pending'); assert.throws(() => s.read(session, t));
});
test('2M simulation: compromised keys prevent reenable until separate remediation', async () => {
  const s = setup(); s.compromisedKeys = true;
  for (const event of ['block', 'detect', 'advance', 'invalidate'] as const) await s.transition(event);
  await assert.rejects(s.transition('authorize')); assert.equal(s.control.current().mode, 'invalidated');
});
test('2M simulation: check-before-await alone does not fence a delayed write', async () => {
  const s = setup(), t = s.capture(); await requireCurrentEpoch(s.control, 1); await s.transition('block');
  assert.equal(t.mode, 'serving'); // cached observation is still serving, authority is not
  assert.throws(() => s.mutate(oidc, t, 1, 'consume')); assert.equal(s.row(oidc)?.status, 'pending');
});
