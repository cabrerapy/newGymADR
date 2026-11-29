import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test, mock } from 'node:test';
import { DeleteItemCommand, GetItemCommand, PutItemCommand, TransactWriteItemsCommand, type AttributeValue } from '@aws-sdk/client-dynamodb';
import { LocalEpochDatabase, EPOCH_LOCAL_TABLE } from '../src/epoch-local/database.js';
import { PersistentLocalEpochAuthority } from '../src/epoch-local/authority.js';
import { epochKey, encodeState } from '../src/epoch-local/model.js';
import { recoveryTransition, type EpochSnapshot, type RecoveryEvent } from '../src/operational-security/epoch.js';
import { recoveryEvidence } from './epoch-restore-fixtures.js';
const db = new LocalEpochDatabase(), other = new LocalEpochDatabase();
const owned: Record<string, AttributeValue>[] = []; let counter = 0;
const prefix = `synthetic-2n-${randomUUID()}`;
before(async () => { await db.ready(true); await other.ready(); });
after(async () => {
  try { for(const key of owned) { await db.send(new DeleteItemCommand({ TableName:EPOCH_LOCAL_TABLE, Key:key }));
    assert.equal((await db.send(new GetItemCommand({ TableName:EPOCH_LOCAL_TABLE, Key:key, ConsistentRead:true }))).Item,undefined); } }
  finally { db.close(); other.close(); }
});
async function fixture() {
  const ns = `${prefix}-${counter++}`; owned.push(epochKey(ns));
  const a = await PersistentLocalEpochAuthority.connect(db,ns,recoveryEvidence);
  const b = await PersistentLocalEpochAuthority.connect(other,ns,recoveryEvidence);
  await a.initializeSynthetic();
  let seq=0;
  async function step(event: RecoveryEvent, expected?: EpochSnapshot) {
    const op = `synthetic-step-${seq++}`; owned.push(epochKey(ns,op));
    const before = expected ?? await a.read(); const next = recoveryTransition(before,event,recoveryEvidence);
    return { before,next,op, apply: () => a.compareAndSet(before,next,op) };
  }
  async function transition(event: RecoveryEvent) { return (await step(event)).apply(); }
  async function serving() { for(const e of ['detect','advance','invalidate','authorize','resume'] as const) await transition(e); }
  return {ns,a,b,step,transition,serving};
}
test('2N persistence: survives independent adapter/client reopening',async () => {
  const f=await fixture(); assert.equal((await f.b.read()).mode,'blocked');
  const fresh = new LocalEpochDatabase(); try {
    const reopened=await PersistentLocalEpochAuthority.connect(fresh,f.ns,recoveryEvidence);
    assert.deepEqual(await reopened.read(),await f.a.read()); await assert.rejects(reopened.initializeSynthetic(),{code:'CONFLICT'});
  } finally { fresh.close(); }
});
test('2N persistence: full recovery stays denied until resume, obsolete generation denied',async () => {
  const f=await fixture();
  for(const e of ['detect','advance','invalidate','authorize'] as const) { await f.transition(e); await assert.rejects(f.b.verifyEpoch(2)); }
  await f.transition('resume'); assert.equal((await f.b.verifyEpoch(2)).mode,'serving'); await assert.rejects(f.a.verifyEpoch(1));
});
test('2N persistence: concurrent conditional advances have one winner across clients',async () => {
  const f=await fixture(); await f.transition('detect'); const x=await f.step('advance'), y=await f.step('advance',x.before);
  const results=await Promise.allSettled([x.apply(),f.b.compareAndSet(y.before,y.next,y.op)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1); assert.equal((await f.a.read()).generation,2);
});
test('2N persistence: rollback and captured old CAS cannot change current authority',async () => {
  const f=await fixture(); const old=await f.a.read(); await f.serving();
  await assert.rejects(f.a.compareAndSet(await f.a.read(),old,'synthetic-rollback'));
  const stale=await f.step('detect',old); await assert.rejects(stale.apply(),{code:'CONFLICT'}); assert.equal((await f.b.read()).generation,2);
});
test('2N persistence: corrupt stored record fails closed without exposing payload',async () => {
  const f=await fixture(); await db.send(new PutItemCommand({TableName:EPOCH_LOCAL_TABLE,Item:{...epochKey(f.ns),entity:{S:'epoch-local-v1'},payload:{S:'synthetic-private-invalid'}}}));
  await assert.rejects(f.a.read(),e=> !String(e).includes('synthetic-private-invalid'));
  await assert.rejects(f.b.verifyEpoch(1));
});
test('2N persistence: applied advance with lost response reconciles only exact operation after reopen',async () => {
  const f=await fixture(); await f.transition('detect'); const s=await f.step('advance');
  const send=db.send.bind(db); let lost=false;
  const stub=mock.method(db,'send',async (c: Parameters<LocalEpochDatabase['send']>[0])=> {const out=await send(c); if(c instanceof TransactWriteItemsCommand && !lost){lost=true; throw new Error('synthetic-private-response');} return out;});
  try { await assert.rejects(s.apply()); } finally {stub.mock.restore();}
  const r=await f.b.reconcile(s.before,s.next,s.op); assert.equal(r.current.generation,2); assert.equal(r.current.mode,'advanced');
  await assert.rejects(f.b.reconcile(s.before,s.next,'synthetic-wrong'),{code:'UNCERTAIN'});
  await assert.rejects(s.apply(),{code:'CONFLICT'}); await assert.rejects(f.b.verifyEpoch(2));
});
test('2N persistence: unavailable control cannot authorize or reconcile',async () => {
  const f=await fixture(); const stub=mock.method(db,'send',async ()=> { throw new Error('synthetic-private-network'); });
  try { await assert.rejects(f.a.verifyEpoch(1),{code:'UNAVAILABLE'}); await assert.rejects(f.a.read()); }
  finally {stub.mock.restore();}
});
test('2N hybrid restore: partial and complete synthetic auth restore retain newer persistent control',async () => {
  for(const partial of [true,false]) {
    const f=await fixture(); await f.serving(); const old=await f.a.read();
    const auth=new Map([['session',{generation:old.generation,status:'active'}],['oidc',{generation:old.generation,status:'pending'}]]);
    const backup=structuredClone(auth); auth.set('session',{generation:old.generation,status:'revoked'});
    for(const e of ['block','detect','advance'] as const) await f.transition(e);
    if(partial) auth.set('session',backup.get('session')!); else {auth.clear(); for(const [k,v] of backup) auth.set(k,v);}
    for(const e of ['invalidate','authorize','resume'] as const) await f.transition(e);
    for(const row of auth.values()) await assert.rejects(f.b.verifyEpoch(row.generation),{code:'DENIED'});
    assert.equal((await f.b.read()).generation,3);
  }
});
test('2N persistence counterexample: restoring authority itself loses monotonic history',async () => {
  const f=await fixture(); await f.serving(); const backup=await f.a.read();
  const backupItem=(await db.send(new GetItemCommand({TableName:EPOCH_LOCAL_TABLE,Key:epochKey(f.ns),ConsistentRead:true}))).Item!;
  for(const e of ['block','detect','advance','invalidate','authorize','resume'] as const) await f.transition(e);
  // Own namespace only. This deliberately models a privileged restore, not an exposed authority API.
  await db.send(new PutItemCommand({TableName:EPOCH_LOCAL_TABLE,Item:backupItem}));
  assert.equal((await f.b.verifyEpoch(backup.generation)).generation,backup.generation);
  // Receipt left in the newer timeline conflicts with restored control; reconciliation denies.
});
test('2N persistence: late finalization and revocation remain blocked across domain boundary',async () => {
  const f=await fixture(); await f.serving(); const before=await f.a.read(); await f.transition('block');
  await assert.rejects(f.b.verifyEpoch(before.generation));
  await assert.rejects(f.b.requireAuthenticationFencing());
  const old=await f.step('block',before); await assert.rejects(old.apply(),{code:'CONFLICT'});
});
test('2N persistence: duplicate operation cannot publish another transition',async () => {
  const f=await fixture(); const op=await f.step('detect'); await op.apply();
  const before=await f.a.read(), next=recoveryTransition(before,'advance',recoveryEvidence);
  await assert.rejects(f.a.compareAndSet(before,next,op.op),{code:'CONFLICT'});
  assert.deepEqual(await f.b.read(),before);
});
test('2N persistence: state without its exact receipt cannot authorize or advance',async () => {
  const f=await fixture(); const op=await f.step('detect'); await op.apply();
  await db.send(new DeleteItemCommand({TableName:EPOCH_LOCAL_TABLE,Key:epochKey(f.ns,op.op)}));
  await assert.rejects(f.b.read(),{code:'UNCERTAIN'});
  await assert.rejects(f.b.compareAndSet(op.next,recoveryTransition(op.next,'advance',recoveryEvidence),'synthetic-missing-receipt'),{code:'UNCERTAIN'});
});
