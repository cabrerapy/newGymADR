import type { SessionRecord } from '../contracts/session.js';
import { boundedText } from '../crypto/encoding.js';
import { getEffectiveExpiresAt, isSessionActive } from '../session/session.js';
import { proofMac, sameProof, tokenBytes, type LocalTransportProofKey } from './local-proof.js';
import { OriginPolicy, validateOrigin } from './origin.js';
import { exactObject, LocalTransportError, time } from './transport-error.js';

export interface CsrfProofRecord {
  readonly formatVersion: 1;
  readonly keyId: string;
  readonly sessionIdHash: string;
  readonly applicationUserId: string;
  readonly gymId: string;
  readonly csrfVersion: number;
  readonly issuedAt: Date;
  readonly expiresAt: Date;
  readonly tokenMac: string;
}

/** Future authenticated JSON body, never a second cookie or the HttpOnly session value. */
export interface CsrfBootstrapContract {
  readonly csrfToken: string;
  readonly csrfVersion: number;
  readonly expiresAt: string;
}

function activeSession(session: SessionRecord, now: Date): number {
  const timestamp = time(now);
  if (!session || !isSessionActive(session, now) || session.revocation !== undefined ||
      !Number.isSafeInteger(session.version) || session.version < 1 ||
      !Number.isSafeInteger(session.csrfVersion) || session.csrfVersion < 1 ||
      time(session.createdAt) > time(session.lastSeenAt) || time(session.lastSeenAt) > timestamp) throw new Error();
  for (const value of [session.sessionIdHash, session.applicationUserId, session.gymId]) boundedText(value);
  return time(getEffectiveExpiresAt(session.expiration));
}

function mac(token: unknown, proof: CsrfProofRecord, key: LocalTransportProofKey, now: Date, write: boolean): string {
  let bytes: Buffer | undefined;
  try {
    if (proof.keyId !== key.keyId) throw new Error();
    bytes = tokenBytes(token);
    return proofMac('csrf-proof', key, time(now), [proof.sessionIdHash, proof.applicationUserId,
      proof.gymId, String(proof.csrfVersion), String(time(proof.issuedAt)), String(time(proof.expiresAt)), bytes], write);
  } finally { bytes?.fill(0); }
}

/** Deterministic proof for synthetic local inputs; no token issuance, storage or authentication. */
export function createLocalCsrfProof(input: {
  readonly token: string; readonly session: SessionRecord; readonly now: Date; readonly expiresAt: Date;
}, key: LocalTransportProofKey): CsrfProofRecord {
  try {
    const effective = activeSession(input.session, input.now);
    const issued = time(input.now);
    const expires = time(input.expiresAt);
    if (expires <= issued || expires > effective || expires > key.validUntil) throw new Error();
    const proof: CsrfProofRecord = {
      formatVersion: 1, keyId: key.keyId, sessionIdHash: input.session.sessionIdHash,
      applicationUserId: input.session.applicationUserId, gymId: input.session.gymId,
      csrfVersion: input.session.csrfVersion, issuedAt: new Date(issued), expiresAt: new Date(expires), tokenMac: '',
    };
    return Object.freeze({ ...proof, tokenMac: mac(input.token, proof, key, input.now, true) });
  } catch { throw new LocalTransportError('INVALID_PROOF'); }
}

export type MutationTransportDecision = { readonly allowed: true; readonly meaning: 'transport-only' } |
  { readonly allowed: false; readonly reason: 'invalid-method' | 'invalid-origin' | 'invalid-evidence' };

export function validateLocalMutation(input: {
  readonly method: unknown; readonly origin: unknown; readonly csrfToken: unknown;
  readonly session: SessionRecord; readonly proof: CsrfProofRecord; readonly now: Date;
}, originPolicy: OriginPolicy, key: LocalTransportProofKey): MutationTransportDecision {
  try {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(input.method as string)) return { allowed: false, reason: 'invalid-method' };
    if (!validateOrigin(originPolicy, input.origin, 'mutation', input.method)) return { allowed: false, reason: 'invalid-origin' };
    const effective = activeSession(input.session, input.now);
    const proof = input.proof;
    exactObject(proof, ['formatVersion', 'keyId', 'sessionIdHash', 'applicationUserId', 'gymId',
      'csrfVersion', 'issuedAt', 'expiresAt', 'tokenMac']);
    const issued = time(proof.issuedAt);
    const expires = time(proof.expiresAt);
    if (proof.formatVersion !== 1 || proof.sessionIdHash !== input.session.sessionIdHash ||
        proof.applicationUserId !== input.session.applicationUserId || proof.gymId !== input.session.gymId ||
        proof.csrfVersion !== input.session.csrfVersion || issued < time(input.session.createdAt) ||
        issued > time(input.now) || expires <= issued || time(input.now) >= expires || expires > effective ||
        !sameProof(proof.tokenMac, mac(input.csrfToken, proof, key, input.now, false))) throw new Error();
    return { allowed: true, meaning: 'transport-only' };
  } catch { return { allowed: false, reason: 'invalid-evidence' }; }
}

/** No implementation or change to SessionRepository; the future adapter must resolve verified state. */
export interface SessionTransportPort {
  resolveVerifiedSession(cookieIdentifier: string): Promise<SessionRecord | null>;
  readCsrfProof(sessionIdHash: string): Promise<CsrfProofRecord | null>;
  writeCsrfProof(proof: CsrfProofRecord, expectedCsrfVersion: number): Promise<void>;
}

/** CSRF tokens are reusable within their bound lifetime; business replay requires separate idempotency. */
export interface MutationReplayGuard {
  executeOnce<T>(scope: { readonly userId: string; readonly action: string; readonly requestKey: string },
    operation: () => Promise<T>): Promise<T>;
}
