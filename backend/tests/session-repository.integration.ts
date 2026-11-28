import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { DeleteItemCommand, GetItemCommand, PutItemCommand } from '@aws-sdk/client-dynamodb';
import {
  ensureLocalSessionTable, LocalSessionDatabase, SESSION_LOCAL_ENDPOINT, SESSION_LOCAL_TABLE,
} from '../src/infrastructure/session-dynamodb-local.js';
import { DynamoDBLocalSessionRepository } from '../src/session/dynamodb-session-repository.js';
import { encodeSession, sessionKey, sessionTtl } from '../src/session/session-item.js';
import type { CreateSessionInput, SessionRecord } from '../src/contracts/session.js';

// UUID is a fixture namespace, never an authentication credential.
const prefix = `synthetic-np0037c2c-${randomUUID()}-`;
const owned = new Set<string>();
const database = new LocalSessionDatabase();
// Logical clock remains in the future so TTL cleanup cannot race assertions.
const start = Math.ceil(Date.now() / 1000) * 1000 + 86_400_000;
let now = start;
const repo = new DynamoDBLocalSessionRepository(database, () => new Date(now));
const identity = {
  applicationUserId: 'synthetic-user', cognitoSub: 'synthetic-sub', gymId: 'synthetic-gym',
  roles: ['STUDENT'] as const, capabilities: [] as const,
};

function id(label: string): string {
  const key = `${prefix}${label}`;
  owned.add(key);
  return key;
}
function input(label: string, overrides: Partial<CreateSessionInput> = {}): CreateSessionInput {
  return {
    sessionIdHash: id(label), cognitoSubHash: identity.cognitoSub,
    applicationUserId: identity.applicationUserId, identity,
    createdAt: new Date(now), idleExpiresAt: new Date(now + 60_000),
    absoluteExpiresAt: new Date(now + 300_000), ...overrides,
  };
}
async function rawPut(record: SessionRecord) {
  assert.ok(record.sessionIdHash.startsWith(prefix) && owned.has(record.sessionIdHash));
  await database.send(new PutItemCommand({
    TableName: SESSION_LOCAL_TABLE, Item: encodeSession(record), ConditionExpression: 'attribute_not_exists(PK)',
  }));
}

describe('NP-003.7C.2C local session persistence', { concurrency: 1 }, () => {
  let ready = false;
  before(async () => {
    // Assert allowlist before the first network operation. No Docker or ListTables.
    assert.equal(SESSION_LOCAL_ENDPOINT, 'http://127.0.0.1:8001');
    assert.equal(SESSION_LOCAL_TABLE, 'adr-cross-auth-local');
    await ensureLocalSessionTable(database);
    ready = true;
  });
  after(async () => {
    try {
      if (ready) for (const key of owned) {
        assert.ok(key.startsWith(prefix));
        await database.send(new DeleteItemCommand({
          TableName: SESSION_LOCAL_TABLE, Key: sessionKey(key),
          ConditionExpression: 'attribute_not_exists(PK) OR begins_with(PK, :prefix)',
          ExpressionAttributeValues: { ':prefix': { S: `SESSION#${prefix}` } },
        }));
        const remaining = await database.send(new GetItemCommand({
          TableName: SESSION_LOCAL_TABLE, Key: sessionKey(key), ConsistentRead: true,
        }));
        assert.equal(remaining.Item, undefined);
      }
    } finally { database.close(); }
  });

  test('missing session returns null, including repeated reads', async () => {
    const key = id('absent');
    assert.equal(await repo.get(key), null);
    assert.equal(await repo.get(key), null);
  });

  test('synthetic session persists across independent clients with numeric TTL', async () => {
    const created = await repo.create(input('roundtrip'));
    const secondDatabase = new LocalSessionDatabase();
    try {
      const second = new DynamoDBLocalSessionRepository(secondDatabase, () => new Date(now));
      assert.deepEqual(await second.get(created.sessionIdHash), created);
      const raw = await database.send(new GetItemCommand({
        TableName: SESSION_LOCAL_TABLE, Key: sessionKey(created.sessionIdHash), ConsistentRead: true,
      }));
      assert.equal(raw.Item?.ttl?.N, String(sessionTtl(created)));
    } finally { secondDatabase.close(); }
  });

  test('duplicate creation and caller retry fail conditionally without overwriting', async () => {
    const request = input('duplicate');
    const created = await repo.create(request);
    await assert.rejects(repo.create(request), { code: 'CONFLICT' });
    assert.deepEqual(await repo.get(request.sessionIdHash), created);
  });

  for (const expiry of ['idle', 'absolute', 'ttl'] as const) {
    test(`${expiry} expiry rejects access and mutation before physical deletion`, async () => {
      const created = await repo.create(input(`expiry-${expiry}`, expiry === 'absolute' ? {
        idleExpiresAt: new Date(now + 600_000), absoluteExpiresAt: new Date(now + 30_000),
      } : {}));
      const saved = now;
      now = expiry === 'ttl' ? sessionTtl(created) * 1000 : created.expiration.effectiveExpiresAt.getTime();
      try {
        assert.equal((await repo.get(created.sessionIdHash))?.status, 'expired');
        await assert.rejects(repo.touch(created.sessionIdHash, 1, {
          lastSeenAt: new Date(now), idleExpiresAt: new Date(now + 60_000),
        }), { code: 'INACTIVE' });
        await assert.rejects(repo.rotate(created.sessionIdHash, 1, {
          newSessionIdHash: id(`expiry-target-${expiry}`), identity, rotatedAt: new Date(now),
        }), { code: 'INACTIVE' });
      } finally { now = saved; }
    });
  }

  test('touch advances idle and version while preserving absolute and CSRF', async () => {
    const created = await repo.create(input('touch'));
    const updated = await repo.touch(created.sessionIdHash, 1, {
      lastSeenAt: new Date(now), idleExpiresAt: new Date(now + 900_000),
    });
    assert.equal(updated.version, 2);
    assert.equal(updated.csrfVersion, 1);
    assert.deepEqual(updated.expiration.absoluteExpiresAt, created.expiration.absoluteExpiresAt);
    assert.deepEqual(updated.expiration.effectiveExpiresAt, created.expiration.absoluteExpiresAt);
    await assert.rejects(repo.touch(created.sessionIdHash, 1, {
      lastSeenAt: new Date(now), idleExpiresAt: new Date(now + 900_000),
    }), { code: 'CONFLICT' });
  });

  test('revocation is terminal; exact repeat at current version is idempotent', async () => {
    const created = await repo.create(input('revoke'));
    const request = { reason: 'logout' as const, revokedAt: new Date(now), version: 2 };
    const revoked = await repo.revoke(created.sessionIdHash, 1, request);
    assert.equal(revoked.csrfVersion, 2);
    assert.deepEqual(await repo.revoke(created.sessionIdHash, 2, request), revoked);
    await assert.rejects(repo.revoke(created.sessionIdHash, 1, request), { code: 'CONFLICT' });
    await assert.rejects(repo.touch(created.sessionIdHash, 2, {
      lastSeenAt: new Date(now), idleExpiresAt: new Date(now + 100_000),
    }), { code: 'INACTIVE' });
    await assert.rejects(repo.rotate(created.sessionIdHash, 2, {
      newSessionIdHash: id('revoked-target'), identity, rotatedAt: new Date(now),
    }), { code: 'INACTIVE' });
  });

  test('different user, gym or subject cannot rotate a session', async () => {
    const created = await repo.create(input('identity'));
    for (const patch of [
      { applicationUserId: 'synthetic-other-user' }, { gymId: 'synthetic-other-gym' },
      { cognitoSub: 'synthetic-other-sub' },
    ]) await assert.rejects(repo.rotate(created.sessionIdHash, 1, {
      newSessionIdHash: id(`identity-${Object.keys(patch)[0]}`),
      identity: { ...identity, ...patch }, rotatedAt: new Date(now),
    }), { code: 'IDENTITY_MISMATCH' });
    assert.deepEqual(await repo.get(created.sessionIdHash), created);
  });

  test('corrupt record is rejected without exposing attributes', async () => {
    const key = id('corrupt');
    await database.send(new PutItemCommand({
      TableName: SESSION_LOCAL_TABLE, Item: { ...sessionKey(key), version: { S: 'corrupt' } },
      ConditionExpression: 'attribute_not_exists(PK)',
    }));
    await assert.rejects(repo.get(key), { code: 'INVALID_RECORD' });
  });

  test('atomic rotation invalidates old session, preserves deadline, prevents retry replay', async () => {
    const created = await repo.create(input('rotate'));
    const destination = id('rotate-target');
    const request = { newSessionIdHash: destination, identity, rotatedAt: new Date(now) };
    const result = await repo.rotate(created.sessionIdHash, 1, request);
    assert.equal(result.previousSession.status, 'revoked');
    assert.equal(result.rotatedSession.status, 'active');
    assert.equal(result.rotatedSession.version, 1);
    assert.equal(result.rotatedSession.csrfVersion, 2);
    assert.deepEqual(result.rotatedSession.expiration, created.expiration);
    assert.deepEqual(await repo.get(created.sessionIdHash), result.previousSession);
    assert.deepEqual(await repo.get(destination), result.rotatedSession);
    await assert.rejects(repo.rotate(created.sessionIdHash, 1, request), { code: 'CONFLICT' });
  });

  test('destination collision rolls back the entire rotation', async () => {
    const original = await repo.create(input('collision-source'));
    const destination = await repo.create(input('collision-destination'));
    await assert.rejects(repo.rotate(original.sessionIdHash, 1, {
      newSessionIdHash: destination.sessionIdHash, identity, rotatedAt: new Date(now),
    }), { code: 'CONFLICT' });
    assert.deepEqual(await repo.get(original.sessionIdHash), original);
    assert.deepEqual(await repo.get(destination.sessionIdHash), destination);
  });

  test('concurrent writes have exactly one winner', async () => {
    const created = await repo.create(input('concurrent'));
    const results = await Promise.allSettled([1, 2].map(() => repo.touch(created.sessionIdHash, 1, {
      lastSeenAt: new Date(now), idleExpiresAt: new Date(now + 120_000),
    })));
    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
    const rejected = results.find((result) => result.status === 'rejected');
    assert.equal(rejected?.status === 'rejected' && rejected.reason.code, 'CONFLICT');
    assert.equal((await repo.get(created.sessionIdHash))?.version, 2);
  });

  test('pending and explicitly expired states cannot be reactivated', async () => {
    const seed = await repo.create(input('seed'));
    for (const status of ['pending', 'expired'] as const) {
      const key = id(status);
      await rawPut({ ...seed, sessionIdHash: key, status });
      await assert.rejects(repo.touch(key, 1, {
        lastSeenAt: new Date(now), idleExpiresAt: new Date(now + 100_000),
      }), { code: 'INACTIVE' });
    }
  });

  test('independent clients cannot rotate the same source into two active destinations', async () => {
    const original = await repo.create(input('rotate-race'));
    const destinations = [id('rotate-race-a'), id('rotate-race-b')];
    const secondDatabase = new LocalSessionDatabase();
    try {
      const second = new DynamoDBLocalSessionRepository(secondDatabase, () => new Date(now));
      const results = await Promise.allSettled([repo, second].map((repository, index) =>
        repository.rotate(original.sessionIdHash, 1, {
          newSessionIdHash: destinations[index]!, identity, rotatedAt: new Date(now),
        })));
      assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
      const rejected = results.find((result) => result.status === 'rejected');
      assert.equal(rejected?.status === 'rejected' && rejected.reason.code, 'CONFLICT');
      assert.equal((await repo.get(original.sessionIdHash))?.status, 'revoked');
      const records = await Promise.all(destinations.map((key) => repo.get(key)));
      assert.equal(records.filter((record) => record?.status === 'active').length, 1);
      assert.equal(records.filter((record) => record === null).length, 1);
    } finally { secondDatabase.close(); }
  });

  test('fixture namespaces isolate independent runs and reject real identifiers', async () => {
    const other = `synthetic-other-run-${randomUUID()}`;
    assert.ok(!other.startsWith(prefix));
    assert.equal(await repo.get(other), null);
    await assert.rejects(repo.get('opaque-real-session'), { code: 'INVALID_INPUT' });
    await assert.rejects(repo.create(input('mismatch', { applicationUserId: 'synthetic-different' })),
      { code: 'IDENTITY_MISMATCH' });
  });
});
