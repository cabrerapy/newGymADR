import type { AuthenticatedIdentity } from './identity.js';

export type SessionStatus = 'pending' | 'active' | 'expired' | 'revoked';

export type SessionUiStatus =
  | 'loading'
  | 'unauthenticated'
  | 'authenticated'
  | 'denied'
  | 'expired'
  | 'revoked'
  | 'unavailable'
  | 'error';

export type SessionRecordStatus = SessionStatus;

export interface SessionExpiration {
  readonly idleExpiresAt: Date;
  readonly absoluteExpiresAt: Date;
  readonly effectiveExpiresAt: Date;
}

export type SessionRevocationReason =
  | 'logout'
  | 'user-disabled'
  | 'security-incident'
  | 'rotation'
  | 'administrator';

export interface SessionRevocation {
  readonly reason: SessionRevocationReason;
  readonly revokedAt: Date;
  readonly version: number;
}

export interface SessionContext {
  readonly sessionIdHash: string;
  readonly status: SessionStatus;
  readonly identity?: AuthenticatedIdentity;
  readonly expiration: SessionExpiration;
  readonly revocation?: SessionRevocation;
  readonly version: number;
  readonly csrfVersion: number;
}

export interface SessionRecord {
  readonly sessionIdHash: string;
  readonly cognitoSubHash: string;
  readonly applicationUserId: string;
  /** Verified binding; never taken from a browser request. */
  readonly gymId: string;
  /** Independent of optimistic concurrency: activity must not rotate CSRF. */
  readonly csrfVersion: number;
  readonly status: SessionRecordStatus;
  readonly version: number;
  readonly createdAt: Date;
  readonly lastSeenAt: Date;
  readonly expiration: SessionExpiration;
  readonly revocation?: SessionRevocation;
}

export interface CreateSessionInput {
  readonly sessionIdHash: string;
  readonly cognitoSubHash: string;
  readonly applicationUserId: string;
  readonly identity: AuthenticatedIdentity;
  readonly createdAt: Date;
  readonly idleExpiresAt: Date;
  readonly absoluteExpiresAt: Date;
}

export interface SessionTouchInput {
  readonly lastSeenAt: Date;
  readonly idleExpiresAt: Date;
}

export interface SessionRotationInput {
  readonly newSessionIdHash: string;
  readonly identity: AuthenticatedIdentity;
  readonly rotatedAt: Date;
}

export interface SessionRepository {
  /** Creates uniquely at version=1, csrfVersion=1. No upsert on collision. */
  create(input: CreateSessionInput): Promise<SessionRecord>;

  /** Consistent metadata read; null means absent. Invalid data/storage errors reject. */
  get(sessionIdHash: string): Promise<SessionRecord | null>;

  /** Active, unexpired sessions only. Advances version, preserves CSRF and absolute limit. */
  touch(
    sessionIdHash: string,
    expectedVersion: number,
    input: SessionTouchInput,
  ): Promise<SessionRecord>;

  /** Advances both versions; exact repeat at current revoked version is a no-op. */
  revoke(
    sessionIdHash: string,
    expectedVersion: number,
    revocation: SessionRevocation,
  ): Promise<SessionRecord>;

  /** Atomic old-revoke/new-create; bound identity and absolute limit must not change. */
  rotate(
    sessionIdHash: string,
    expectedVersion: number,
    input: SessionRotationInput,
  ): Promise<{
    readonly previousSession: SessionRecord;
    readonly rotatedSession: SessionRecord;
  }>;
}
