import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, mock, test } from 'node:test';
import { DeleteItemCommand, GetItemCommand, PutItemCommand } from '@aws-sdk/client-dynamodb';
import { LocalSessionDatabase, SESSION_LOCAL_ENDPOINT, SESSION_LOCAL_TABLE } from '../src/infrastructure/session-dynamodb-local.js';
import { DynamoDBLocalOidcRepository, assertOidcLocalReady } from '../src/oidc-local/repository.js';
import { encodeOidc, oidcKey } from '../src/oidc-local/transaction.js';
import { oidcLocalFixture } from './oidc-local-fixtures.js';

const prefix = `synthetic-oidc-np0037c2g-${randomUUID()}-`;
const owned = new Set<string>();
const db = new LocalSessionDatabase(), secondDb = new LocalSessionDatabase();
const start = Math.ceil(Date.now() / 1000) * 1000 + 86_400_000;
let now = start;
let repo: DynamoDBLocalOidcRepository, second: DynamoDBLocalOidcRepository;
async function fixture() {
  const ref = `${prefix}${owned.size}`;
  owned.add(ref);
  return oidcLocalFixture(ref, now);
}

describe('NP-003.7C.2G synthetic OIDC local persistence', { concurrency: 1 }, () => {
  let ready = false;
  before(async () => {
    assert.equal(SESSION_LOCAL_ENDPOINT, 'http://127.0.0.1:8001');
    assert.equal(SESSION_LOCAL_TABLE, 'adr-cross-auth-local');
    // This suite never invokes ensureLocalSessionTable or any infrastructure initializer.
    await assertOidcLocalReady(db);
    repo = await DynamoDBLocalOidcRepository.connect(db, () => new Date(now));
    second = await DynamoDBLocalOidcRepository.connect(secondDb, () => new Date(now));
    ready = true;
  });
  after(async () => {
    try {
      if (ready) for (const ref of owned) {
        assert.ok(ref.startsWith(prefix));
        await db.send(new DeleteItemCommand({ TableName: SESSION_LOCAL_TABLE, Key: oidcKey(ref),
          ConditionExpression: 'attribute_not_exists(PK) OR begins_with(PK, :prefix)',
          ExpressionAttributeValues: { ':prefix': { S: `OIDC_TX#${prefix}` } } }));
        assert.equal((await db.send(new GetItemCommand({ TableName: SESSION_LOCAL_TABLE,
          Key: oidcKey(ref), ConsistentRead: true }))).Item, undefined);
      }
    } finally { db.close(); secondDb.close(); }
  });

  test('create persists isolated synthetic entity across independent clients', async () => {
    const f = await fixture();
    const r = await repo.create(f.record);
    assert.deepEqual((await second.get(f.record.transactionRef))?.record, r);
    assert.equal((await second.get(f.record.transactionRef))?.effectiveStatus, 'pending');
  });

  test('duplicate identifier cannot overwrite pending context', async () => {
    const f = await fixture();
    const r = await repo.create(f.record);
    await assert.rejects(second.create(f.record), { code: 'CONFLICT' });
    assert.deepEqual((await repo.get(f.record.transactionRef))?.record, r);
  });

  test('missing transaction has no receipt or consumable state', async () => {
    const f = await fixture();
    assert.equal(await repo.get(f.record.transactionRef), null);
    await assert.rejects(repo.consume(f.request, f.configuration, f.key), { code: 'NOT_FOUND' });
    assert.deepEqual(await repo.reconcile(f.record.transactionRef, f.request.operationId), { outcome: 'restart-required' });
  });

  test('malformed entity rejects without returning stored payload', async () => {
    const f = await fixture();
    await db.send(new PutItemCommand({ TableName: SESSION_LOCAL_TABLE,
      Item: { ...oidcKey(f.record.transactionRef), payload: { S: '{"secret":"synthetic-sensitive"}' } },
      ConditionExpression: 'attribute_not_exists(PK)' }));
    await assert.rejects(repo.get(f.record.transactionRef), { code: 'INVALID_RECORD' });
  });

  test('expiry rejects consume while physical item remains before TTL', async () => {
    const f = await fixture(); await repo.create(f.record);
    const saved = now; now = f.record.expiresAt.getTime();
    try {
      assert.equal((await repo.get(f.record.transactionRef))?.effectiveStatus, 'expired');
      assert.equal((await db.send(new GetItemCommand({ TableName: SESSION_LOCAL_TABLE,
        Key: oidcKey(f.record.transactionRef), ConsistentRead: true }))).Item?.status?.S, 'pending');
      await assert.rejects(repo.consume(f.request, f.configuration, f.key), { code: 'REJECTED' });
      await repo.invalidate(f.record.transactionRef, 1, f.request.operationId);
      assert.equal((await repo.get(f.record.transactionRef))?.record.contract.status, 'expired');
    } finally { now = saved; }
  });

  test('correct consumption increments version and persists consumed marker', async () => {
    const f = await fixture(); await repo.create(f.record);
    assert.deepEqual(await repo.consume(f.request, f.configuration, f.key), { outcome: 'consumed', version: 2 });
    const view = (await second.get(f.record.transactionRef))!;
    assert.equal(view.effectiveStatus, 'consumed');
    assert.equal(view.record.closedAt, now);
    assert.equal(view.record.contract.consumedAt?.getTime(), now);
  });

  test('replay rejects old and current versions and preserves terminal retention', async () => {
    const f = await fixture(); const created = await repo.create(f.record);
    await repo.consume(f.request, f.configuration, f.key);
    for (const expectedVersion of [1, 2]) await assert.rejects(second.consume({ ...f.request, expectedVersion }, f.configuration, f.key), { code: 'CONFLICT' });
    assert.equal((await repo.get(f.record.transactionRef))?.record.retainUntil, created.retainUntil);
    await assert.rejects(repo.create(f.record), { code: 'CONFLICT' });
  });

  test('two independent clients have exactly one authoritative CAS winner', async () => {
    const f = await fixture(); await repo.create(f.record);
    const outcomes = await Promise.allSettled([repo, second].map((r, i) => r.consume({ ...f.request,
      operationId: `synthetic-op-race-${i}` }, f.configuration, f.key)));
    assert.equal(outcomes.filter(r => r.status === 'fulfilled').length, 1);
    const loser = outcomes.find(r => r.status === 'rejected');
    assert.equal(loser?.status === 'rejected' && loser.reason.code, 'CONFLICT');
    assert.equal((await repo.get(f.record.transactionRef))?.record.contract.version, 2);
  });

  test('wrong expected concurrency or attempt versions cannot consume', async () => {
    const f = await fixture(); await repo.create(f.record);
    for (const patch of [{ expectedVersion: 2 }, { expectedAttemptVersion: 2 }]) {
      await assert.rejects(repo.consume({ ...f.request, ...patch }, f.configuration, f.key), { code: 'CONFLICT' });
    }
    assert.equal((await repo.get(f.record.transactionRef))?.effectiveStatus, 'pending');
  });

  test('incorrect or absent initiating-browser binding rejects', async () => {
    const f = await fixture(), other = await fixture(); await repo.create(f.record);
    for (const cookieHeader of [undefined, other.input.cookieHeader]) await assert.rejects(repo.consume({ ...f.request,
      callback: { ...f.input, cookieHeader } }, f.configuration, f.key), { code: 'REJECTED' });
  });

  test('incorrect state and cross-transaction proof cannot consume either record', async () => {
    const f = await fixture(), other = await fixture(); await repo.create(f.record); await repo.create(other.record);
    await assert.rejects(repo.consume({ ...f.request, callback: other.input }, f.configuration, f.key), { code: 'REJECTED' });
    await assert.rejects(repo.consume({ ...other.request, callback: f.input }, other.configuration, other.key), { code: 'REJECTED' });
    assert.equal((await repo.get(f.record.transactionRef))?.effectiveStatus, 'pending');
    assert.equal((await repo.get(other.record.transactionRef))?.effectiveStatus, 'pending');
  });

  test('invalidation is persisted and races safely against consumption', async () => {
    const f = await fixture(); await repo.create(f.record);
    const outcomes = await Promise.allSettled([
      repo.consume(f.request, f.configuration, f.key),
      second.invalidate(f.record.transactionRef, 1, 'synthetic-op-invalidate'),
    ]);
    assert.equal(outcomes.filter(r => r.status === 'fulfilled').length, 1);
    assert.notEqual((await repo.get(f.record.transactionRef))?.effectiveStatus, 'pending');
    await assert.rejects(repo.consume(f.request, f.configuration, f.key), { code: 'CONFLICT' });
  });

  test('lost successful response reconciles by operation receipt without a second write', async () => {
    const f = await fixture(); await repo.create(f.record);
    const send = db.send.bind(db);
    const stub = mock.method(db, 'send', async command => {
      const result = await send(command);
      if (command instanceof PutItemCommand) throw new Error('synthetic-lost-response');
      return result;
    });
    try { await assert.rejects(repo.consume(f.request, f.configuration, f.key), { code: 'UNCERTAIN' }); }
    finally { stub.mock.restore(); }
    assert.deepEqual(await second.reconcile(f.record.transactionRef, f.request.operationId), { outcome: 'consumed', version: 2 });
    await assert.rejects(repo.consume(f.request, f.configuration, f.key), { code: 'CONFLICT' });
  });

  test('unapplied uncertain consume is closed and a delayed CAS cannot overwrite it', async () => {
    const f = await fixture(); await repo.create(f.record);
    const send = db.send.bind(db);
    let delayed: PutItemCommand | undefined;
    const stub = mock.method(db, 'send', async command => {
      if (command instanceof PutItemCommand) { delayed = command; throw new Error('synthetic-timeout'); }
      return send(command);
    });
    try { await assert.rejects(repo.consume(f.request, f.configuration, f.key), { code: 'UNCERTAIN' }); }
    finally { stub.mock.restore(); }
    assert.deepEqual(await second.reconcile(f.record.transactionRef, f.request.operationId), { outcome: 'closed', version: 2 });
    assert.ok(delayed);
    await assert.rejects(send(delayed), { code: 'CONFLICT' });
    assert.equal((await repo.get(f.record.transactionRef))?.effectiveStatus, 'failed');
  });

  test('reconciliation and late consume cannot both establish conflicting terminal states', async () => {
    const f = await fixture(); await repo.create(f.record);
    const outcomes = await Promise.allSettled([
      repo.consume(f.request, f.configuration, f.key),
      second.reconcile(f.record.transactionRef, f.request.operationId),
    ]);
    assert.equal(outcomes[1]?.status, 'fulfilled');
    const record = (await repo.get(f.record.transactionRef))!.record;
    assert.equal(record.contract.version, 2);
    assert.ok(['consumed', 'failed'].includes(record.contract.status));
    assert.deepEqual(await repo.reconcile(f.record.transactionRef, 'synthetic-op-unrelated'), { outcome: 'closed', version: 2 });
  });

  test('terminal receipt retention ends without revival even when TTL has not deleted item', async () => {
    const f = await fixture(); const r = await repo.create(f.record);
    await repo.consume(f.request, f.configuration, f.key);
    const saved = now; now = r.retainUntil;
    try {
      assert.deepEqual(await second.reconcile(f.record.transactionRef, f.request.operationId), { outcome: 'restart-required' });
      await assert.rejects(repo.consume(f.request, f.configuration, f.key), { code: 'CONFLICT' });
      assert.equal((await repo.get(f.record.transactionRef))?.effectiveStatus, 'consumed');
    } finally { now = saved; }
  });

  test('pending item surviving retention is closed before an old delayed CAS can arrive', async () => {
    const f = await fixture(); const r = await repo.create(f.record);
    const send = db.send.bind(db);
    let delayed: PutItemCommand | undefined;
    const stub = mock.method(db, 'send', async command => {
      if (command instanceof PutItemCommand) { delayed = command; throw new Error('synthetic-delay'); }
      return send(command);
    });
    try { await assert.rejects(repo.consume(f.request, f.configuration, f.key), { code: 'UNCERTAIN' }); }
    finally { stub.mock.restore(); }
    const saved = now; now = r.retainUntil;
    try {
      assert.deepEqual(await second.reconcile(f.record.transactionRef, f.request.operationId), { outcome: 'closed', version: 2 });
      assert.ok(delayed); await assert.rejects(send(delayed), { code: 'CONFLICT' });
      assert.equal((await repo.get(f.record.transactionRef))?.effectiveStatus, 'expired');
    } finally { now = saved; }
  });

  test('immutable context change between read and CAS cannot be overwritten', async () => {
    const f = await fixture(); const r = await repo.create(f.record);
    const send = db.send.bind(db);
    const stub = mock.method(db, 'send', async command => {
      if (command instanceof PutItemCommand) {
        await secondDb.send(new PutItemCommand({ TableName: SESSION_LOCAL_TABLE,
          Item: encodeOidc({ ...r, contract: { ...r.contract, nonceMac: '0'.repeat(64) } }),
          ConditionExpression: 'attribute_exists(PK)' }));
      }
      return send(command);
    });
    try { await assert.rejects(repo.consume(f.request, f.configuration, f.key), { code: 'CONFLICT' }); }
    finally { stub.mock.restore(); }
    assert.equal((await repo.get(f.record.transactionRef))?.effectiveStatus, 'pending');
  });
});
