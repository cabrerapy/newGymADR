import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import {
  CreateTableCommand, DescribeTableCommand, DescribeTimeToLiveCommand, GetItemCommand, PutItemCommand,
  TransactWriteItemsCommand, UpdateTimeToLiveCommand,
} from '@aws-sdk/client-dynamodb';
import {
  assertLocalSessionRequest, ensureLocalSessionTable, LocalSessionDatabase,
  SESSION_LOCAL_ENDPOINT, SESSION_LOCAL_TABLE, sessionLocalTableDefinition,
} from '../src/infrastructure/session-dynamodb-local.js';
import { DynamoDBLocalSessionRepository } from '../src/session/dynamodb-session-repository.js';
import { decodeSession, encodeSession, sessionTtl } from '../src/session/session-item.js';
import { SessionRepositoryError, toSessionStorageError } from '../src/session/session-repository-error.js';
import type { SessionRecord } from '../src/contracts/session.js';

function record(): SessionRecord {
  return {
    sessionIdHash: 'synthetic-unit-session', cognitoSubHash: 'synthetic-sub',
    applicationUserId: 'synthetic-user', gymId: 'synthetic-gym',
    status: 'active', version: 8, csrfVersion: 2,
    createdAt: new Date('2030-01-01T00:00:00Z'), lastSeenAt: new Date('2030-01-01T00:00:00Z'),
    expiration: {
      idleExpiresAt: new Date('2030-01-01T01:00:00Z'),
      absoluteExpiresAt: new Date('2030-01-01T02:00:00Z'),
      effectiveExpiresAt: new Date('2030-01-01T01:00:00Z'),
    },
  };
}

test('mapper roundtrips dates and independent versions without identity, tokens or claims', () => {
  const value = record();
  const item = encodeSession(value);
  assert.deepEqual(decodeSession(item, value.sessionIdHash), value);
  assert.equal(item.ttl?.N, String(sessionTtl(value)));
  for (const name of ['identity', 'roles', 'capabilities', 'tokens', 'cognitoSub']) {
    assert.equal(name in item, false);
  }
});

test('mapper rejects corrupt, unknown, mismatched and inconsistent attributes', () => {
  const value = record();
  for (const patch of [
    { version: { N: 'NaN' } }, { version: { N: '0' } }, { csrfVersion: { N: '1.2' } },
    { schemaVersion: { N: '2' } }, { status: { S: 'authenticated' } },
    { PK: { S: 'SESSION#synthetic-other' } }, { ttl: { N: '0' } },
    { effectiveExpiresAt: { N: '0' } }, { applicationUserId: { S: 'real-user' } },
    { lastSeenAt: { N: '9999999999999999999' } }, { tokens: { S: 'sensitive' } },
    { version: { N: '1', S: 'ambiguous' } }, { revocationVersion: { N: '8' } },
    { status: { S: 'revoked' } },
  ]) {
    assert.throws(() => decodeSession({ ...encodeSession(value), ...patch }, value.sessionIdHash),
      { code: 'INVALID_RECORD' });
  }
});

test('local guard refuses remote, alternate ports, hostnames and table names before I/O', async () => {
  assert.equal(SESSION_LOCAL_ENDPOINT, 'http://127.0.0.1:8001');
  assert.equal(SESSION_LOCAL_TABLE, 'adr-cross-auth-local');
  assert.throws(() => new DynamoDBLocalSessionRepository({ send: async () => ({}) } as LocalSessionDatabase),
    { code: 'LOCAL_CONFIGURATION' });
  const request = { hostname: '127.0.0.1', port: 8001, protocol: 'http:' };
  assert.doesNotThrow(() => assertLocalSessionRequest(request));
  for (const patch of [
    { hostname: 'dynamodb.us-east-1.amazonaws.com' }, { hostname: 'localhost' },
    { port: 8000 }, { protocol: 'https:' },
  ]) assert.throws(() => assertLocalSessionRequest({ ...request, ...patch }), { code: 'LOCAL_CONFIGURATION' });
  const database = new LocalSessionDatabase();
  try {
    await assert.rejects(database.send(new GetItemCommand({ TableName: 'adr-cross-main' })),
      { code: 'LOCAL_CONFIGURATION' });
    await assert.rejects(database.send(new TransactWriteItemsCommand({ TransactItems: [
      { Put: { TableName: 'adr-cross-main', Item: {} } },
    ] })), { code: 'LOCAL_CONFIGURATION' });
  } finally { database.close(); }
});

test('table initialization creates only after absence and never repairs an existing TTL', async () => {
  for (const missing of [true, false]) {
    const database = new LocalSessionDatabase();
    const commands: string[] = [];
    let described = false;
    const stub = mock.method(database, 'send', async (command) => {
      assert.equal(command.input.TableName, SESSION_LOCAL_TABLE);
      commands.push(command.constructor.name);
      if (command instanceof DescribeTableCommand) {
        if (missing && !described) { described = true; return { missing: true }; }
        return { Table: { ...sessionLocalTableDefinition, TableStatus: 'ACTIVE' } };
      }
      if (command instanceof CreateTableCommand) {
        assert.equal(described, true);
        assert.deepEqual(command.input, sessionLocalTableDefinition);
        return {};
      }
      if (command instanceof UpdateTimeToLiveCommand) {
        assert.equal(missing, true);
        assert.deepEqual(command.input.TimeToLiveSpecification, { AttributeName: 'ttl', Enabled: true });
        return {};
      }
      if (command instanceof DescribeTimeToLiveCommand) return {
        TimeToLiveDescription: { AttributeName: missing ? 'ttl' : 'expiresAt', TimeToLiveStatus: 'ENABLED' },
      };
      throw new Error('Unexpected command');
    });
    try {
      if (missing) {
        await ensureLocalSessionTable(database);
        assert.deepEqual(commands, ['DescribeTableCommand', 'CreateTableCommand',
          'DescribeTableCommand', 'UpdateTimeToLiveCommand', 'DescribeTimeToLiveCommand']);
      } else {
        await assert.rejects(ensureLocalSessionTable(database), { code: 'LOCAL_CONFIGURATION' });
        assert.deepEqual(commands, ['DescribeTableCommand', 'DescribeTimeToLiveCommand']);
      }
    } finally { stub.mock.restore(); database.close(); }
  }
});

test('existing schema mismatch stops without writes; matching schema is only described', async () => {
  for (const compatible of [true, false]) {
    const database = new LocalSessionDatabase();
    const calls: string[] = [];
    const stub = mock.method(database, 'send', async (command) => {
      calls.push(command.constructor.name);
      if (command instanceof DescribeTableCommand) return { Table: {
        ...sessionLocalTableDefinition, TableStatus: 'ACTIVE',
        KeySchema: compatible ? sessionLocalTableDefinition.KeySchema : [],
      } };
      if (command instanceof DescribeTimeToLiveCommand) return {
        TimeToLiveDescription: { AttributeName: 'ttl', TimeToLiveStatus: 'ENABLED' },
      };
      throw new Error('Unexpected mutation');
    });
    try {
      if (compatible) await ensureLocalSessionTable(database);
      else await assert.rejects(ensureLocalSessionTable(database), { code: 'LOCAL_CONFIGURATION' });
      assert.ok(calls.every((name) => name.startsWith('Describe')));
    } finally { stub.mock.restore(); database.close(); }
  }
});

test('touch uses CAS, state and expiry conditions, extends idle but preserves absolute and CSRF', async () => {
  const database = new LocalSessionDatabase();
  const original = record();
  let write: PutItemCommand | undefined;
  const stub = mock.method(database, 'send', async (command) => {
    if (command instanceof GetItemCommand) {
      assert.equal(command.input.ConsistentRead, true);
      return { Item: encodeSession(original) };
    }
    if (command instanceof PutItemCommand) { write = command; return {}; }
    throw new Error('Unexpected command');
  });
  try {
    const repo = new DynamoDBLocalSessionRepository(database, () => new Date('2030-01-01T00:30:00Z'));
    const result = await repo.touch(original.sessionIdHash, 8, {
      lastSeenAt: new Date('2030-01-01T00:30:00Z'), idleExpiresAt: new Date('2030-01-01T03:00:00Z'),
    });
    assert.equal(result.version, 9);
    assert.equal(result.csrfVersion, 2);
    assert.equal(result.expiration.absoluteExpiresAt.getTime(), original.expiration.absoluteExpiresAt.getTime());
    assert.equal(result.expiration.effectiveExpiresAt.getTime(), original.expiration.absoluteExpiresAt.getTime());
    assert.match(write!.input.ConditionExpression!, /#version = :version AND #status = :status/);
    assert.match(write!.input.ConditionExpression!, /effectiveExpiresAt > :now AND #ttl > :seconds/);
    assert.equal(write!.input.ExpressionAttributeValues?.[':version']?.N, '8');
  } finally { stub.mock.restore(); database.close(); }
});

test('repository does not retry a failed write or swallow storage failures', async () => {
  const database = new LocalSessionDatabase();
  let reads = 0;
  let writes = 0;
  const stub = mock.method(database, 'send', async (command) => {
    if (command instanceof GetItemCommand) { reads++; return { Item: encodeSession(record()) }; }
    writes++;
    throw new SessionRepositoryError('STORAGE_UNAVAILABLE');
  });
  try {
    const repo = new DynamoDBLocalSessionRepository(database, () => new Date('2030-01-01T00:30:00Z'));
    await assert.rejects(repo.touch('synthetic-unit-session', 8, {
      lastSeenAt: new Date('2030-01-01T00:30:00Z'), idleExpiresAt: new Date('2030-01-01T01:30:00Z'),
    }), { code: 'STORAGE_UNAVAILABLE' });
    assert.equal(reads, 1);
    assert.equal(writes, 1);
  } finally { stub.mock.restore(); database.close(); }
});

test('repository errors contain only a stable code and generic message', () => {
  const error = new SessionRepositoryError('STORAGE_UNAVAILABLE');
  assert.equal('cause' in error, false);
  assert.doesNotMatch(`${JSON.stringify(error)} ${String(error)} ${error.stack}`,
    /synthetic-unit-session|Bearer|refresh-token|@|adr-cross-auth-local/);
});

test('SDK exceptions and transaction cancellations are sanitized without logging secrets', (context) => {
  const logs: unknown[] = [];
  context.mock.method(console, 'log', (...args) => { logs.push(args); });
  context.mock.method(console, 'error', (...args) => { logs.push(args); });
  context.mock.method(console, 'warn', (...args) => { logs.push(args); });
  const secret = 'Bearer synthetic-secret user@example.test';
  for (const [source, code] of [
    [{ name: 'ConditionalCheckFailedException', message: secret }, 'CONFLICT'],
    [{ name: 'TransactionConflictException', message: secret }, 'CONFLICT'],
    [{ name: 'TransactionCanceledException', message: secret,
      CancellationReasons: [{ Code: 'None' }, { Code: 'ConditionalCheckFailed' }] }, 'CONFLICT'],
    [{ name: 'TransactionCanceledException', message: secret,
      CancellationReasons: [null, { Code: 'ValidationError' }] }, 'STORAGE_UNAVAILABLE'],
    [new Error(secret), 'STORAGE_UNAVAILABLE'],
  ] as const) {
    const error = toSessionStorageError(source);
    assert.equal(error.code, code);
    assert.equal('cause' in error, false);
    assert.doesNotMatch(`${JSON.stringify(error)} ${error.stack}`, /synthetic-secret|example\.test/);
  }
  assert.deepEqual(logs, []);
});

test('storage read failure cannot become a missing or active session', async () => {
  const database = new LocalSessionDatabase();
  const stub = mock.method(database, 'send', async () => {
    throw new SessionRepositoryError('STORAGE_UNAVAILABLE');
  });
  try {
    const repo = new DynamoDBLocalSessionRepository(database);
    await assert.rejects(repo.get('synthetic-unit-session'), { code: 'STORAGE_UNAVAILABLE' });
  } finally { stub.mock.restore(); database.close(); }
});

test('future persisted activity is rejected rather than accepted as a live session', async () => {
  const database = new LocalSessionDatabase();
  const stub = mock.method(database, 'send', async () => ({ Item: encodeSession(record()) }));
  try {
    const repo = new DynamoDBLocalSessionRepository(database, () => new Date('2029-12-31T23:59:59Z'));
    await assert.rejects(repo.get('synthetic-unit-session'), { code: 'INVALID_RECORD' });
  } finally { stub.mock.restore(); database.close(); }
});
