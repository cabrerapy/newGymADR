import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import { GetItemCommand, PutItemCommand, TransactWriteItemsCommand, DynamoDBClient, DescribeTableCommand, DescribeTimeToLiveCommand, CreateTableCommand } from '@aws-sdk/client-dynamodb';
import { LocalEpochDatabase, EPOCH_LOCAL_TABLE, localEpochKey, epochTableDefinition, ownerItem } from '../src/epoch-local/database.js';
import { PersistentLocalEpochAuthority } from '../src/epoch-local/authority.js';
import { encodeState, decodeState, encodeReceipt, assertReceipt, epochKey } from '../src/epoch-local/model.js';
import { recoveryEvidence } from './epoch-restore-fixtures.js';
const ns = 'synthetic-epoch-unit';
const blocked = { scope: 'local-contract' as const, generation: 1, revision: 1, mode: 'blocked' as const };
async function fixture() {
  const db = new LocalEpochDatabase(); const rows = new Map<string, Record<string, import('@aws-sdk/client-dynamodb').AttributeValue>>();
  const ready = mock.method(db,'ready',async () => {});
  const calls: unknown[] = [];
  const send = mock.method(db,'send',async (c: Parameters<LocalEpochDatabase['send']>[0]) => {
    calls.push(c);
    if(c instanceof GetItemCommand) { assert.equal(c.input.ConsistentRead,true); return { Item: rows.get(c.input.Key!.SK!.S!) }; }
    if(c instanceof PutItemCommand) { if(rows.has('META')) throw new Error('synthetic-conflict'); rows.set('META',c.input.Item!); return {}; }
    if(c instanceof TransactWriteItemsCommand) {
      const puts = c.input.TransactItems!.map(i => i.Put!); for(const p of puts) rows.set(p.Item!.SK!.S!,p.Item!); return {};
    }
    throw new Error('synthetic-private');
  });
  const a = await PersistentLocalEpochAuthority.connect(db,ns,recoveryEvidence);
  return { a,db,rows,calls, close() { ready.mock.restore(); send.mock.restore(); db.close(); } };
}
test('2N: codec is versioned, exact and rejects malformed or secret-bearing records', () => {
  const good = encodeState(ns,blocked); assert.deepEqual(decodeState(ns,good),blocked);
  for(const item of [{ ...good, token: { S: 'synthetic-private' } }, { ...good, payload: { S: '{' } },
    { ...good, payload: { S: JSON.stringify({ ...blocked, generation: 0 }) } }, { ...good, entity: { S: 'v2' } },
    { ...good, payload: { S: JSON.stringify({ ...blocked, mode: 'serving' }) } },
    { ...good, PK: { S: 'EPOCH#synthetic-other' } }]) assert.throws(() => decodeState(ns,item), { code: 'DENIED' });
});
test('2N: receipt binds namespace, operation and complete before/after snapshots', () => {
  const next = { ...blocked, mode: 'incident' as const, revision: 2 };
  const item = encodeReceipt(ns,'synthetic-op',blocked,next);
  assertReceipt(ns,'synthetic-op',blocked,next,item);
  assert.throws(() => assertReceipt(ns,'synthetic-other',blocked,next,item));
  assert.throws(() => assertReceipt(ns,'synthetic-op',blocked,{ ...next, generation: 2 },item));
});
test('2N: namespace guards reject real keys and other tables before I/O', async () => {
  const db = new LocalEpochDatabase();
  try {
    assert.throws(() => localEpochKey({ PK: { S: 'SESSION#real' }, SK: { S: 'META' } }));
    await assert.rejects(db.send(new GetItemCommand({ TableName: 'adr-cross-main', Key: epochKey(ns) })));
    await assert.rejects(db.send(new TransactWriteItemsCommand({ TransactItems: [] })));
  } finally { db.close(); }
});
test('2N: explicit bootstrap is blocked, reads are consistent and absence never bootstraps', async () => {
  const f = await fixture(); try {
    await assert.rejects(f.a.read(), { code: 'UNAVAILABLE' }); assert.equal(f.calls.length,1);
    await f.a.initializeSynthetic(); assert.deepEqual(await f.a.read(),blocked);
    await assert.rejects(f.a.verifyEpoch(1), { code: 'DENIED' });
  } finally { f.close(); }
});
test('2N: CAS publishes state and exact immutable receipt together', async () => {
  const f = await fixture(); try {
    await f.a.initializeSynthetic(); const next = await f.a.transition(blocked,'detect','synthetic-op');
    const tx = f.calls.find(c => c instanceof TransactWriteItemsCommand) as TransactWriteItemsCommand;
    assert.equal(tx.input.TransactItems?.length,2); assert.match(tx.input.TransactItems![0]!.Put!.ConditionExpression!, /payload/);
    assert.equal(tx.input.TransactItems![1]!.Put!.ConditionExpression,'attribute_not_exists(PK)');
    assert.equal((await f.a.reconcile(blocked,next,'synthetic-op')).outcome,'applied');
  } finally { f.close(); }
});
test('2N: authority rejects rollback, skip and unauthorized recovery evidence before writes', async () => {
  const f = await fixture(); try {
    await assert.rejects(f.a.compareAndSet(blocked,{ ...blocked, generation: 0 },'synthetic-op'));
    await assert.rejects(f.a.compareAndSet(blocked,{ ...blocked, generation: 2, mode: 'serving', revision: 2 },'synthetic-op'));
    assert.equal(f.calls.length,0);
    const no = await PersistentLocalEpochAuthority.connect(f.db,ns,{ ...recoveryEvidence, ownerAuthorized: false });
    const before = { ...blocked, mode: 'invalidated' as const, generation: 2, revision: 4 };
    await assert.rejects(no.transition(before,'authorize','synthetic-op'));
  } finally { f.close(); }
});
test('2N: unknown receipt and control/receipt restore mismatch fail closed', async () => {
  const f = await fixture(); try {
    await f.a.initializeSynthetic(); const next = await f.a.transition(blocked,'detect','synthetic-op');
    await assert.rejects(f.a.reconcile(blocked,next,'synthetic-unknown'), { code: 'UNCERTAIN' });
    f.rows.set('META',encodeState(ns,blocked));
    await assert.rejects(f.a.reconcile(blocked,next,'synthetic-op'), { code: 'UNCERTAIN' });
  } finally { f.close(); }
});
test('2N: every authentication integration remains blocked without atomic fencing', async () => {
  const f = await fixture(); try { await assert.rejects(f.a.requireAuthenticationFencing(), { code: 'DENIED' }); assert.equal(f.calls.length,0); }
  finally { f.close(); }
});
test('2N: existing unowned table is rejected without create, put or repair',async () => {
  const calls: unknown[]=[];
  const stub=mock.method(DynamoDBClient.prototype,'send',(async (c:unknown)=> {
    calls.push(c);
    if(c instanceof DescribeTableCommand) return {Table:{...epochTableDefinition,TableStatus:'ACTIVE'}};
    if(c instanceof GetItemCommand) return {};
    throw new Error('unexpected-mutation');
  }) as never);
  const db=new LocalEpochDatabase();
  try { await assert.rejects(db.ready(true),{code:'DENIED'}); assert.equal(calls.length,2);
    assert.ok(!calls.some(c=>c instanceof CreateTableCommand || c instanceof PutItemCommand));
  } finally {stub.mock.restore(); db.close();}
});
test('2N: existing TTL configuration is rejected, never repaired',async () => {
  const stub=mock.method(DynamoDBClient.prototype,'send',(async (c:unknown)=> {
    if(c instanceof DescribeTableCommand) return {Table:{...epochTableDefinition,TableStatus:'ACTIVE'}};
    if(c instanceof GetItemCommand) return {Item:ownerItem};
    if(c instanceof DescribeTimeToLiveCommand) return {TimeToLiveDescription:{TimeToLiveStatus:'ENABLED',AttributeName:'ttl'}};
    throw new Error('unexpected-mutation');
  }) as never);
  const db=new LocalEpochDatabase(); try {await assert.rejects(db.ready(true),{code:'DENIED'});} finally {stub.mock.restore(); db.close();}
});
