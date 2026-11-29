import { integer, reference, requireSecurity, validateEpoch, type EpochSnapshot } from './epoch.js';
/** Trusted retention evidence is a future provider responsibility, never request data. */
export interface RetentionEvidence {
  readonly now: number; readonly effectiveExpiresAt: number; readonly retainUntil: number;
  readonly terminal: boolean; readonly dependencyRetainUntil: readonly number[];
  readonly dependenciesComplete: boolean; readonly writersFenced: boolean;
  readonly replayWindowClosed: boolean; readonly independentGenerationRetired: boolean;
  readonly auditHold: boolean;
}
export function effectivelyExpired(now: number, idle: number, absolute: number): boolean {
  [now, idle, absolute].forEach(integer); return now >= Math.min(idle, absolute);
}
/** Missing/undemonstrated evidence denies deletion. TTL is deliberately not an input. */
export function cleanupEligible(e: RetentionEvidence): boolean {
  if (!e || !Array.isArray(e.dependencyRetainUntil)) return false;
  try {
    [e.now, e.effectiveExpiresAt, e.retainUntil, ...e.dependencyRetainUntil].forEach(integer);
    return e.terminal === true && e.auditHold === false && e.dependenciesComplete === true && e.writersFenced === true &&
      (e.replayWindowClosed === true || e.independentGenerationRetired === true) &&
      e.now >= e.effectiveExpiresAt && e.now >= e.retainUntil && e.dependencyRetainUntil.every(t => e.now >= t);
  } catch { return false; }
}
export interface MutationGuard {
  readonly generation: number; readonly sessionVersion: number; readonly familyVersion: number;
  readonly userVersion: number; readonly tokenSetVersion: number; readonly csrfVersion: number;
}
export interface MutationContext {
  readonly sessionRef: string; readonly familyRef: string; readonly userRef: string;
  readonly guard: MutationGuard; readonly active: boolean; readonly absoluteExpiresAt: number;
}
/** Future adapter must fence all these values in the same activation transaction.
 * No refresh/logout implementation or persistence is supplied by this interface. */
export interface SessionLifecyclePort {
  reserveRefresh(expected: MutationContext, operationId: string): Promise<'reserved' | 'conflict' | 'uncertain'>;
  rotateSid(expected: MutationContext, operationId: string): Promise<'committed' | 'conflict' | 'uncertain'>;
  revokeSession(expected: MutationContext, operationId: string): Promise<'revoked' | 'conflict' | 'uncertain'>;
  revokeUser(expected: { readonly userRef: string; readonly userVersion: number; readonly generation: number }, operationId: string): Promise<'revoked' | 'conflict' | 'uncertain'>;
  reconcile(operationId: string): Promise<'committed' | 'closed' | 'uncertain'>; // metadata only; never SID/tokens
}
export function assertLifecycleCommit(expected: MutationContext, current: MutationContext, epoch: EpochSnapshot,
  now: number, transport: { readonly originValid: boolean; readonly csrfValid: boolean }): void {
  validateEpoch(epoch); integer(now); requireSecurity(!!expected && !!current && !!transport);
  requireSecurity(!!expected.guard && !!current.guard);
  for (const field of ['sessionRef', 'familyRef', 'userRef'] as const) {
    reference(expected[field]); reference(current[field]); requireSecurity(expected[field] === current[field], 'DENIED');
  }
  const keys = ['generation', 'sessionVersion', 'familyVersion', 'userVersion', 'tokenSetVersion', 'csrfVersion'] as const;
  for (const key of keys) {
    integer(expected.guard[key]); integer(current.guard[key]);
    requireSecurity(current.guard[key] > 0 && expected.guard[key] === current.guard[key], 'DENIED');
  }
  integer(expected.absoluteExpiresAt); integer(current.absoluteExpiresAt);
  requireSecurity(epoch.mode === 'serving' && epoch.generation === current.guard.generation && expected.active === true &&
    current.active === true && now < current.absoluteExpiresAt && expected.absoluteExpiresAt === current.absoluteExpiresAt &&
    transport.originValid === true && transport.csrfValid === true, 'DENIED');
}
/** External or DB ambiguity always requires metadata reconciliation, never automatic replay. */
export function outcomeAction(result: 'committed' | 'closed' | 'conflict' | 'uncertain'): 'complete' | 'restart' | 'reconcile' {
  requireSecurity(['committed', 'closed', 'conflict', 'uncertain'].includes(result));
  return result === 'committed' ? 'complete' : result === 'uncertain' ? 'reconcile' : 'restart';
}
