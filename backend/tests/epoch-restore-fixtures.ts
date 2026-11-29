/** Two logical stores in memory. Test-only serialized scheduler, not a database or durable authority. */
import { OperationalSecurityError, advanceRecovery, recoveryTransition, validateEpoch, reference,
  requireSecurity, type EpochAuthority, type EpochSnapshot, type RecoveryEvent, type RecoveryEvidence } from '../src/operational-security/epoch.js';
export const recoveryEvidence: RecoveryEvidence = Object.freeze({ independentAuthorityVerified: true,
  previousWritersFenced: true, oldContextsRejected: true, ownerAuthorized: true, checksPassed: true });
const same = (a: EpochSnapshot, b: EpochSnapshot) => a.scope === b.scope && a.generation === b.generation && a.revision === b.revision && a.mode === b.mode;
export class SimulatedControl implements EpochAuthority {
  #state: EpochSnapshot = Object.freeze({ scope: 'local-contract', generation: 1, revision: 1, mode: 'serving' });
  #receipts = new Map<string, EpochSnapshot>();
  unavailable = false; loseNextResponse = false;
  current(): EpochSnapshot {
    if (this.unavailable) throw new OperationalSecurityError('UNAVAILABLE');
    return Object.freeze({ ...this.#state });
  }
  async read() { return this.current(); }
  async compareAndSet(expected: EpochSnapshot, next: EpochSnapshot, operationId: string) {
    reference(operationId); validateEpoch(expected); validateEpoch(next); this.current();
    requireSecurity(!this.#receipts.has(operationId), 'CONFLICT');
    requireSecurity(same(expected, this.#state), 'CONFLICT');
    const events: RecoveryEvent[] = ['block', 'detect', 'advance', 'invalidate', 'authorize', 'resume'];
    const legal = events.some(event => { try { return same(recoveryTransition(expected, event, recoveryEvidence), next); } catch { return false; } });
    requireSecurity(legal, 'DENIED');
    this.#state = Object.freeze({ ...next }); this.#receipts.set(operationId, this.#state);
    if (this.loseNextResponse) { this.loseNextResponse = false; throw new Error('synthetic-private-response'); }
    return this.current();
  }
  receipt(operationId: string): 'applied' | 'unknown' {
    reference(operationId); this.current(); return this.#receipts.has(operationId) ? 'applied' : 'unknown';
  }
}
export type SimulatedRow = Readonly<{ kind: 'session' | 'oidc' | 'receipt' | 'fence'; generation: number;
  version: number; status: 'active' | 'revoked' | 'pending' | 'consumed' | 'terminal' }>;
export type AuthCopy = ReadonlyMap<string, SimulatedRow>;
export class RestoreSimulation {
  readonly control = new SimulatedControl();
  #auth = new Map<string, SimulatedRow>();
  #uncertain = false; #uncertainOperation: string | undefined; #sequence = 0; #restoredAt = 0;
  coordinationAvailable = true;
  compromisedKeys = false;
  seed(id: string, kind: SimulatedRow['kind'], status: SimulatedRow['status']) {
    reference(id); const s = this.control.current(); requireSecurity(s.mode === 'serving', 'DENIED');
    this.#auth.set(id, Object.freeze({ kind, generation: s.generation, version: 1, status }));
  }
  copy(): AuthCopy { return new Map([...this.#auth].map(([id, row]) => [id, { ...row }])); }
  row(id: string) { const r = this.#auth.get(id); return r ? { ...r } : undefined; }
  restore(copy: AuthCopy, ids?: readonly string[]) {
    const s = this.control.current(); requireSecurity(s.mode === 'advanced', 'DENIED');
    requireSecurity(s.generation > this.#restoredAt, 'DENIED');
    // Restrict restore to old snapshots; no fixture can inject authority for the new generation.
    for (const [id, row] of copy) { reference(id); requireSecurity(row.generation < s.generation, 'DENIED'); }
    if (ids) { for (const id of ids) { const r = copy.get(id); if(r) this.#auth.set(id, Object.freeze({ ...r })); else this.#auth.delete(id); } }
    else this.#auth = new Map([...copy].map(([id, row]) => [id, Object.freeze({ ...row })]));
    this.#restoredAt = s.generation;
  }
  async transition(event: RecoveryEvent, e = recoveryEvidence, operationId = `synthetic-recovery-${++this.#sequence}`) {
    requireSecurity(!this.#uncertain, 'UNCERTAIN');
    if (event === 'authorize' || event === 'resume') requireSecurity(!this.compromisedKeys, 'DENIED');
    try { return await advanceRecovery(this.control, await this.control.read(), event, e, operationId); }
    catch (err) { if (err instanceof OperationalSecurityError && err.code === 'UNCERTAIN') { this.#uncertain = true; this.#uncertainOperation = operationId; } throw err; }
  }
  reconcile(operationId: string) {
    // Metadata only; no repeat CAS, SID, PKCE or token recovery.
    requireSecurity(this.#uncertain && this.#uncertainOperation === operationId, 'UNCERTAIN');
    const result = this.control.receipt(operationId);
    requireSecurity(result === 'applied', 'UNCERTAIN'); this.#uncertain = false; this.#uncertainOperation = undefined; return result;
  }
  capture() { requireSecurity(!this.#uncertain, 'UNCERTAIN'); return this.control.current(); }
  #gate(expected: EpochSnapshot) {
    requireSecurity(this.coordinationAvailable, 'DENIED'); requireSecurity(!this.#uncertain, 'UNCERTAIN');
    const now = this.control.current();
    requireSecurity(now.mode === 'serving' && same(now, expected), 'DENIED'); return now;
  }
  read(id: string, expected: EpochSnapshot) {
    // Check and read execute in one synchronous simulated scheduling step only.
    const s = this.#gate(expected); const r = this.#auth.get(id);
    requireSecurity(r && r.generation === s.generation && (r.status === 'active' || r.status === 'pending'), 'DENIED');
    return { ...r };
  }
  mutate(id: string, expected: EpochSnapshot, version: number, action: 'consume' | 'revoke' | 'refresh' | 'finalize', destination = 'synthetic-new-session') {
    const s = this.#gate(expected), row = this.#auth.get(id);
    requireSecurity(row && row.generation === s.generation && row.version === version, 'DENIED');
    requireSecurity(action === 'consume' ? row.kind === 'oidc' && row.status === 'pending' : action === 'finalize'
      ? row.kind === 'oidc' && row.status === 'consumed' : row.kind === 'session' && row.status === 'active', 'DENIED');
    if (action === 'finalize') {
      reference(destination); requireSecurity(!this.#auth.has(destination) && !this.#auth.has(`${id}-fence`), 'CONFLICT');
      this.#auth.set(destination, Object.freeze({ kind: 'session', status: 'active', generation: s.generation, version: 1 }));
      this.#auth.set(`${id}-fence`, Object.freeze({ kind: 'fence', status: 'terminal', generation: s.generation, version: 1 }));
    }
    this.#auth.set(id, Object.freeze({ ...row, version: row.version + 1,
      status: action === 'consume' ? 'consumed' : action === 'revoke' ? 'revoked' : action === 'finalize' ? 'terminal' : 'active' }));
  }
}
export async function recover(sim: RestoreSimulation, snapshot?: AuthCopy, ids?: readonly string[]) {
  await sim.transition('block'); await sim.transition('detect'); await sim.transition('advance');
  if(snapshot) sim.restore(snapshot, ids);
  await sim.transition('invalidate'); await sim.transition('authorize'); await sim.transition('resume');
}
