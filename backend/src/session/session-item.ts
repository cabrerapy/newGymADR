import type { AttributeValue } from '@aws-sdk/client-dynamodb';
import type { SessionRecord, SessionRevocationReason } from '../contracts/session.js';
import { SessionRepositoryError } from './session-repository-error.js';

export type SessionItem = Record<string, AttributeValue>;
export const TTL_GRACE_SECONDS = 300;
const reasons: readonly SessionRevocationReason[] = [
  'logout', 'user-disabled', 'security-incident', 'administrator', 'rotation',
];
const fields = new Set([
  'PK', 'SK', 'schemaVersion', 'sessionIdHash', 'cognitoSubHash', 'applicationUserId',
  'gymId', 'status', 'version', 'csrfVersion', 'createdAt', 'lastSeenAt',
  'idleExpiresAt', 'absoluteExpiresAt', 'effectiveExpiresAt', 'ttl',
  'revocationReason', 'revokedAt', 'revocationVersion',
]);

export function syntheticId(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^synthetic-[A-Za-z0-9_-]{1,150}$/.test(value)) {
    throw new SessionRepositoryError('INVALID_INPUT');
  }
}

export function timestamp(value: Date): number {
  if (!(value instanceof Date) || !Number.isSafeInteger(value.getTime()) || value.getTime() < 0) {
    throw new SessionRepositoryError('INVALID_INPUT');
  }
  return value.getTime();
}

export function positiveVersion(value: number): void {
  if (!Number.isSafeInteger(value) || value < 1 || value >= Number.MAX_SAFE_INTEGER) {
    throw new SessionRepositoryError('INVALID_INPUT');
  }
}

export function sessionKey(id: string): SessionItem {
  syntheticId(id);
  return { PK: { S: `SESSION#${id}` }, SK: { S: 'META' } };
}

export function sessionTtl(record: SessionRecord): number {
  return Math.ceil(record.expiration.effectiveExpiresAt.getTime() / 1000) + TTL_GRACE_SECONDS;
}

export function encodeSession(record: SessionRecord): SessionItem {
  const item: SessionItem = { ...sessionKey(record.sessionIdHash) };
  const strings = {
    sessionIdHash: record.sessionIdHash, cognitoSubHash: record.cognitoSubHash,
    applicationUserId: record.applicationUserId, gymId: record.gymId, status: record.status,
  };
  const numbers = {
    schemaVersion: 1, version: record.version, csrfVersion: record.csrfVersion,
    createdAt: timestamp(record.createdAt), lastSeenAt: timestamp(record.lastSeenAt),
    idleExpiresAt: timestamp(record.expiration.idleExpiresAt),
    absoluteExpiresAt: timestamp(record.expiration.absoluteExpiresAt),
    effectiveExpiresAt: timestamp(record.expiration.effectiveExpiresAt), ttl: sessionTtl(record),
  };
  for (const [key, value] of Object.entries(strings)) item[key] = { S: value };
  for (const [key, value] of Object.entries(numbers)) item[key] = { N: String(value) };
  if (record.revocation) {
    item.revocationReason = { S: record.revocation.reason };
    item.revokedAt = { N: String(timestamp(record.revocation.revokedAt)) };
    item.revocationVersion = { N: String(record.revocation.version) };
  }
  decodeSession(item, record.sessionIdHash);
  return item;
}

/** SDK types do not validate persisted application data. Decode every attribute. */
export function decodeSession(item: SessionItem, expectedId: string): SessionRecord {
  try {
    if (Object.keys(item).some((key) => !fields.has(key))) throw new Error();
    const string = (key: string): string => {
      const attribute = item[key];
      if (!attribute || Object.keys(attribute).length !== 1 || typeof attribute.S !== 'string') {
        throw new Error();
      }
      return attribute.S;
    };
    const number = (key: string): number => {
      const attribute = item[key];
      if (!attribute || Object.keys(attribute).length !== 1 ||
          typeof attribute.N !== 'string' || !/^(0|[1-9][0-9]*)$/.test(attribute.N)) throw new Error();
      const value = Number(attribute.N);
      if (!Number.isSafeInteger(value)) throw new Error();
      return value;
    };
    const date = (key: string): Date => {
      const result = new Date(number(key));
      timestamp(result);
      return result;
    };
    const sessionIdHash = string('sessionIdHash');
    const cognitoSubHash = string('cognitoSubHash');
    const applicationUserId = string('applicationUserId');
    const gymId = string('gymId');
    for (const value of [sessionIdHash, cognitoSubHash, applicationUserId, gymId]) syntheticId(value);
    if (sessionIdHash !== expectedId || string('PK') !== `SESSION#${sessionIdHash}` ||
        string('SK') !== 'META' || number('schemaVersion') !== 1) throw new Error();
    const status = string('status');
    if (!['active', 'pending', 'expired', 'revoked'].includes(status)) throw new Error();
    const version = number('version');
    const csrfVersion = number('csrfVersion');
    positiveVersion(version);
    positiveVersion(csrfVersion);
    const createdAt = date('createdAt');
    const lastSeenAt = date('lastSeenAt');
    const idleExpiresAt = date('idleExpiresAt');
    const absoluteExpiresAt = date('absoluteExpiresAt');
    const effectiveExpiresAt = date('effectiveExpiresAt');
    if (lastSeenAt < createdAt || lastSeenAt >= idleExpiresAt || lastSeenAt >= absoluteExpiresAt ||
        effectiveExpiresAt.getTime() !== Math.min(idleExpiresAt.getTime(), absoluteExpiresAt.getTime())) {
      throw new Error();
    }
    const hasRevocation = ['revocationReason', 'revokedAt', 'revocationVersion'].some((key) => key in item);
    let revocation: SessionRecord['revocation'];
    if (status === 'revoked') {
      const reason = string('revocationReason') as SessionRevocationReason;
      const revokedAt = date('revokedAt');
      const revocationVersion = number('revocationVersion');
      if (!reasons.includes(reason) || revokedAt < lastSeenAt || revocationVersion !== version) throw new Error();
      revocation = { reason, revokedAt, version: revocationVersion };
    } else if (hasRevocation) throw new Error();
    const record: SessionRecord = {
      sessionIdHash, cognitoSubHash, applicationUserId, gymId,
      status: status as SessionRecord['status'], version, csrfVersion,
      createdAt, lastSeenAt, expiration: { idleExpiresAt, absoluteExpiresAt, effectiveExpiresAt },
      ...(revocation ? { revocation } : {}),
    };
    if (number('ttl') !== sessionTtl(record)) throw new Error();
    return record;
  } catch {
    throw new SessionRepositoryError('INVALID_RECORD');
  }
}
