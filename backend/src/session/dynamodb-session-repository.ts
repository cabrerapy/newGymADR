import { GetItemCommand, PutItemCommand, TransactWriteItemsCommand } from '@aws-sdk/client-dynamodb';
import type {
  CreateSessionInput, SessionRecord, SessionRepository, SessionRevocation,
  SessionRotationInput, SessionTouchInput,
} from '../contracts/session.js';
import type { AuthenticatedIdentity } from '../contracts/identity.js';
import { LocalSessionDatabase, SESSION_LOCAL_TABLE } from '../infrastructure/session-dynamodb-local.js';
import {
  decodeSession, encodeSession, positiveVersion, sessionKey, sessionTtl, syntheticId, timestamp,
} from './session-item.js';
import { SessionRepositoryError } from './session-repository-error.js';

/** Metadata only, synthetic local labels only. NOT an authentication boundary. */
export class DynamoDBLocalSessionRepository implements SessionRepository {
  constructor(
    private readonly database: LocalSessionDatabase,
    private readonly clock: () => Date = () => new Date(),
  ) {
    if (!(database instanceof LocalSessionDatabase)) {
      throw new SessionRepositoryError('LOCAL_CONFIGURATION');
    }
  }

  private now(): Date {
    const now = this.clock();
    timestamp(now);
    return now;
  }

  private identity(identity: AuthenticatedIdentity, user: string, sub: string, gym: string): void {
    if (!identity) throw new SessionRepositoryError('INVALID_INPUT');
    for (const value of [identity.applicationUserId, identity.cognitoSub, identity.gymId]) syntheticId(value);
    // Synthetic fixture labels are deliberately equal; no hash/HMAC is computed or implied.
    if (identity.applicationUserId !== user || identity.cognitoSub !== sub || identity.gymId !== gym) {
      throw new SessionRepositoryError('IDENTITY_MISMATCH');
    }
  }

  private async read(id: string): Promise<SessionRecord | null> {
    const result = await this.database.send(new GetItemCommand({
      TableName: SESSION_LOCAL_TABLE, Key: sessionKey(id), ConsistentRead: true,
    }));
    if (!result.Item) return null;
    const record = decodeSession(result.Item, id);
    const now = this.now();
    if (record.createdAt > now || record.lastSeenAt > now ||
        (record.revocation && record.revocation.revokedAt > now)) {
      throw new SessionRepositoryError('INVALID_RECORD');
    }
    return record;
  }

  async get(id: string): Promise<SessionRecord | null> {
    const record = await this.read(id);
    if (!record || record.status === 'revoked') return record;
    const now = this.now();
    return record.expiration.effectiveExpiresAt <= now ||
      sessionTtl(record) <= Math.floor(now.getTime() / 1000)
      ? { ...record, status: 'expired' } : record;
  }

  private async current(id: string, expectedVersion: number, active: boolean): Promise<SessionRecord> {
    positiveVersion(expectedVersion);
    const record = await this.read(id);
    if (!record) throw new SessionRepositoryError('NOT_FOUND');
    if (record.version !== expectedVersion) throw new SessionRepositoryError('CONFLICT');
    if (active && (record.status !== 'active' || record.expiration.effectiveExpiresAt <= this.now() ||
        sessionTtl(record) <= Math.floor(this.now().getTime() / 1000))) {
      throw new SessionRepositoryError('INACTIVE');
    }
    return record;
  }

  async create(input: CreateSessionInput): Promise<SessionRecord> {
    syntheticId(input.sessionIdHash);
    syntheticId(input.cognitoSubHash);
    syntheticId(input.applicationUserId);
    if (!input.identity) throw new SessionRepositoryError('INVALID_INPUT');
    syntheticId(input.identity.gymId);
    this.identity(input.identity, input.applicationUserId, input.cognitoSubHash, input.identity.gymId);
    const created = timestamp(input.createdAt);
    const idle = timestamp(input.idleExpiresAt);
    const absolute = timestamp(input.absoluteExpiresAt);
    const now = timestamp(this.now());
    if (created > now || Math.min(idle, absolute) <= now || created >= Math.min(idle, absolute)) {
      throw new SessionRepositoryError('INVALID_INPUT');
    }
    const record: SessionRecord = {
      sessionIdHash: input.sessionIdHash, cognitoSubHash: input.cognitoSubHash,
      applicationUserId: input.applicationUserId, gymId: input.identity.gymId,
      status: 'active', version: 1, csrfVersion: 1,
      createdAt: new Date(created), lastSeenAt: new Date(created),
      expiration: {
        idleExpiresAt: new Date(idle), absoluteExpiresAt: new Date(absolute),
        effectiveExpiresAt: new Date(Math.min(idle, absolute)),
      },
    };
    await this.database.send(new PutItemCommand({
      TableName: SESSION_LOCAL_TABLE, Item: encodeSession(record),
      ConditionExpression: 'attribute_not_exists(PK)',
    }));
    return record;
  }

  private replacement(previous: SessionRecord, next: SessionRecord, active: boolean) {
    const now = timestamp(this.now());
    return {
      TableName: SESSION_LOCAL_TABLE, Item: encodeSession(next),
      ConditionExpression: '#version = :version AND #status = :status' +
        (active ? ' AND effectiveExpiresAt > :now AND #ttl > :seconds' : ''),
      ExpressionAttributeNames: { '#version': 'version', '#status': 'status', ...(active ? { '#ttl': 'ttl' } : {}) },
      ExpressionAttributeValues: {
        ':version': { N: String(previous.version) }, ':status': { S: previous.status },
        ...(active ? { ':now': { N: String(now) }, ':seconds': { N: String(Math.floor(now / 1000)) } } : {}),
      },
    };
  }

  async touch(id: string, expectedVersion: number, input: SessionTouchInput): Promise<SessionRecord> {
    const previous = await this.current(id, expectedVersion, true);
    const seen = timestamp(input.lastSeenAt);
    const idle = timestamp(input.idleExpiresAt);
    if (seen < previous.lastSeenAt.getTime() || seen > timestamp(this.now()) ||
        idle < previous.expiration.idleExpiresAt.getTime() || idle <= timestamp(this.now())) {
      throw new SessionRepositoryError('INVALID_INPUT');
    }
    const next: SessionRecord = {
      ...previous, version: previous.version + 1, lastSeenAt: new Date(seen),
      expiration: { ...previous.expiration, idleExpiresAt: new Date(idle),
        effectiveExpiresAt: new Date(Math.min(idle, previous.expiration.absoluteExpiresAt.getTime())) },
    };
    await this.database.send(new PutItemCommand(this.replacement(previous, next, true)));
    return next;
  }

  async revoke(id: string, expectedVersion: number, revocation: SessionRevocation): Promise<SessionRecord> {
    const previous = await this.current(id, expectedVersion, false);
    const revoked = timestamp(revocation.revokedAt);
    positiveVersion(revocation.version);
    if (previous.status === 'revoked') {
      if (previous.revocation?.reason === revocation.reason &&
          previous.revocation.revokedAt.getTime() === revoked && revocation.version === previous.version) {
        return previous;
      }
      throw new SessionRepositoryError('CONFLICT');
    }
    if (revocation.version !== previous.version + 1 || revoked < previous.lastSeenAt.getTime() ||
        revoked > timestamp(this.now()) || revocation.reason === 'rotation') {
      throw new SessionRepositoryError('INVALID_INPUT');
    }
    const next: SessionRecord = {
      ...previous, status: 'revoked', version: previous.version + 1,
      csrfVersion: previous.csrfVersion + 1,
      revocation: { ...revocation, revokedAt: new Date(revoked) },
    };
    await this.database.send(new PutItemCommand(this.replacement(previous, next, false)));
    return next;
  }

  async rotate(id: string, expectedVersion: number, input: SessionRotationInput) {
    syntheticId(input.newSessionIdHash);
    if (id === input.newSessionIdHash) throw new SessionRepositoryError('INVALID_INPUT');
    const previous = await this.current(id, expectedVersion, true);
    this.identity(input.identity, previous.applicationUserId, previous.cognitoSubHash, previous.gymId);
    const rotated = timestamp(input.rotatedAt);
    if (rotated < previous.lastSeenAt.getTime() || rotated > timestamp(this.now())) {
      throw new SessionRepositoryError('INVALID_INPUT');
    }
    const previousSession: SessionRecord = {
      ...previous, status: 'revoked', version: previous.version + 1, csrfVersion: previous.csrfVersion + 1,
      revocation: { reason: 'rotation', revokedAt: new Date(rotated), version: previous.version + 1 },
    };
    const rotatedSession: SessionRecord = {
      ...previous, sessionIdHash: input.newSessionIdHash, version: 1,
      csrfVersion: previous.csrfVersion + 1, lastSeenAt: new Date(rotated),
    };
    await this.database.send(new TransactWriteItemsCommand({ TransactItems: [
      { Put: this.replacement(previous, previousSession, true) },
      { Put: { TableName: SESSION_LOCAL_TABLE, Item: encodeSession(rotatedSession),
        ConditionExpression: 'attribute_not_exists(PK)' } },
    ] }));
    return { previousSession, rotatedSession };
  }
}
