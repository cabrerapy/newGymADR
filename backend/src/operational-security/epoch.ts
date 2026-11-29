/** Additive local design contracts. No AWS provider, persistence or HTTP composition. */
export type SecurityCode = 'INVALID_INPUT' | 'DENIED' | 'UNAVAILABLE' | 'CONFLICT' | 'UNCERTAIN';
export class OperationalSecurityError extends Error {
  readonly code: SecurityCode;
  constructor(code: SecurityCode) {
    super('Operación de seguridad local rechazada.');
    this.name = 'OperationalSecurityError';
    this.code = ['INVALID_INPUT', 'DENIED', 'UNAVAILABLE', 'CONFLICT', 'UNCERTAIN'].includes(code) ? code : 'DENIED';
  }
}
export function requireSecurity(ok: unknown, code: SecurityCode = 'INVALID_INPUT'): asserts ok {
  if (!ok) throw new OperationalSecurityError(code);
}
export function integer(n: number): void { requireSecurity(Number.isSafeInteger(n) && n >= 0); }
export function reference(s: string): void { requireSecurity(typeof s === 'string' && /^synthetic-[a-z0-9-]{1,100}$/.test(s)); }
export type RecoveryMode = 'serving' | 'blocked' | 'incident' | 'advanced' | 'invalidated' | 'authorized';
export interface EpochSnapshot {
  readonly scope: 'local-contract'; readonly generation: number; readonly revision: number; readonly mode: RecoveryMode;
}
export function validateEpoch(s: EpochSnapshot): void {
  requireSecurity(!!s && s.scope === 'local-contract'); integer(s.generation); integer(s.revision);
  requireSecurity(s.generation > 0 && s.revision > 0 &&
    ['serving', 'blocked', 'incident', 'advanced', 'invalidated', 'authorized'].includes(s.mode));
}
/** Provider must durably CAS the entire expected snapshot; uncertain responses are not retry grants.
 * Production requires independent restore domain and atomic writer fencing, neither supplied here. */
export interface EpochAuthority {
  read(): Promise<EpochSnapshot>;
  compareAndSet(expected: EpochSnapshot, next: EpochSnapshot, operationId: string): Promise<EpochSnapshot>;
}
export type RecoveryEvent = 'block' | 'detect' | 'advance' | 'invalidate' | 'authorize' | 'resume';
export interface RecoveryEvidence {
  readonly independentAuthorityVerified: boolean; readonly previousWritersFenced: boolean;
  readonly oldContextsRejected: boolean; readonly ownerAuthorized: boolean; readonly checksPassed: boolean;
}
export function recoveryTransition(s: EpochSnapshot, event: RecoveryEvent, e: RecoveryEvidence): EpochSnapshot {
  validateEpoch(s); requireSecurity(!!e);
  const route: Record<RecoveryEvent, readonly [RecoveryMode, RecoveryMode]> = {
    block: ['serving', 'blocked'], detect: ['blocked', 'incident'], advance: ['incident', 'advanced'],
    invalidate: ['advanced', 'invalidated'], authorize: ['invalidated', 'authorized'], resume: ['authorized', 'serving'],
  };
  const r = Object.hasOwn(route, event) ? route[event] : undefined;
  requireSecurity(r && s.mode === r[0], 'DENIED');
  if (event === 'advance') requireSecurity(e.independentAuthorityVerified === true && e.previousWritersFenced === true, 'DENIED');
  if (event === 'invalidate') requireSecurity(e.oldContextsRejected === true && e.previousWritersFenced === true, 'DENIED');
  if (event === 'authorize' || event === 'resume') requireSecurity(Object.values(e).length === 5 &&
    e.independentAuthorityVerified === true && e.previousWritersFenced === true && e.oldContextsRejected === true &&
    e.ownerAuthorized === true && e.checksPassed === true, 'DENIED');
  const next = { ...s, generation: s.generation + (event === 'advance' ? 1 : 0), revision: s.revision + 1, mode: r[1] };
  validateEpoch(next); return Object.freeze(next);
}
export async function requireCurrentEpoch(a: EpochAuthority, generation: number): Promise<EpochSnapshot> {
  integer(generation);
  let s: EpochSnapshot;
  try { s = await a.read(); } catch { throw new OperationalSecurityError('UNAVAILABLE'); }
  validateEpoch(s); requireSecurity(s.mode === 'serving' && s.generation === generation, 'DENIED');
  return Object.freeze({ ...s });
}
export async function advanceRecovery(a: EpochAuthority, expected: EpochSnapshot, event: RecoveryEvent,
  evidence: RecoveryEvidence, operationId: string): Promise<EpochSnapshot> {
  reference(operationId); const next = recoveryTransition(expected, event, evidence);
  const before = Object.freeze({ ...expected });
  try {
    const actual = await a.compareAndSet(before, next, operationId); validateEpoch(actual);
    requireSecurity(actual.generation === next.generation && actual.revision === next.revision && actual.mode === next.mode, 'UNCERTAIN');
    return Object.freeze({ ...actual });
  } catch (err) {
    throw new OperationalSecurityError(err instanceof OperationalSecurityError ? err.code : 'UNCERTAIN');
  }
}
