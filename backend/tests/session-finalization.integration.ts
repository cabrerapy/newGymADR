import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, mock, test } from 'node:test';
import { DeleteItemCommand, GetItemCommand, PutItemCommand, TransactWriteItemsCommand, type AttributeValue } from '@aws-sdk/client-dynamodb';
import { LocalSessionDatabase, SESSION_LOCAL_ENDPOINT, SESSION_LOCAL_TABLE } from '../src/infrastructure/session-dynamodb-local.js';
import { DynamoDBLocalSessionRepository } from '../src/session/dynamodb-session-repository.js';
import { sessionKey } from '../src/session/session-item.js';
import { LocalPreauthenticationRepository } from '../src/preauthentication/repository.js';
import { preauthKey } from '../src/preauthentication/model.js';
import { oidcKey } from '../src/oidc-local/transaction.js';
import { LocalSidSessionAdapter } from '../src/session-finalization/sid-session-adapter.js';
import { LocalSyntheticSessionFinalizer } from '../src/session-finalization/coordinator.js';
import { encodeJ, jKey, userKey, identityFrom, FinalizationError } from '../src/session-finalization/model.js';
import { finalizationFixture, jEpoch, userAuthority } from './session-finalization-fixtures.js';

const namespace = randomUUID(), prefix = `synthetic-oidc-np0037c2j-${namespace}-`;
const db = new LocalSessionDatabase(), secondDb = new LocalSessionDatabase();
const owned = new Map<string, Record<string, AttributeValue>>();
const initial = Math.ceil(Date.now() / 1000) * 1000 + 86_400_000;
let now = initial, currentEpoch = jEpoch, counter = 0;
let f: Awaited<ReturnType<typeof finalizationFixture>>, otherPreauth: LocalPreauthenticationRepository;
let otherSid: LocalSidSessionAdapter, other: LocalSyntheticSessionFinalizer;
const hooks: Array<{ mock: { restore(): void } }> = [];
function own(key: Record<string, AttributeValue>) { owned.set(key.PK!.S!, key); }
async function raw(key: Record<string, AttributeValue>) {
  assert.ok(owned.has(key.PK!.S!));
  return (await db.send(new GetItemCommand({ TableName: SESSION_LOCAL_TABLE, Key: key, ConsistentRead: true }))).Item;
}
async function request(cookieHeader?: string) {
  const a = await f.input(`${prefix}${counter++}`, cookieHeader);
  own(oidcKey(a.staged.transactionRef)); own(preauthKey('VAULT', a.staged.transactionRef)); own(jKey('FENCE', a.staged.transactionRef));
  own(preauthKey('STATE', await f.c.locator.deriveOidcTransactionLocator(a.staged.stateIdentifier)));
  own(preauthKey('SLOT', await f.c.locator.deriveOidcBrowserSlot(a.staged.cookieHeader.split('=')[1]!)));
  return a;
}
function isFinalCommit(command: unknown): command is TransactWriteItemsCommand {
  return command instanceof TransactWriteItemsCommand && !!command.input.TransactItems?.some(i => i.Put?.Item?.PK?.S?.startsWith('SESSION#'));
}
async function replaceAuthority(version: number, status: 'active' | 'inactive' = 'active') {
  const a = { ...f.authority, version, user: { ...f.authority.user, status } };
  const id = userKey(a.user.id, a.user.gymId), item = encodeJ('USER', id, a);
  assert.ok(owned.has(item.PK!.S!));
  await secondDb.send(new PutItemCommand({ TableName: SESSION_LOCAL_TABLE, Item: item, ConditionExpression: 'attribute_exists(PK)' }));
}

describe('NP-003.7C.2J synthetic session finalization', { concurrency: 1 }, () => {
  let ready = false;
  before(async () => {
    assert.equal(SESSION_LOCAL_ENDPOINT, 'http://127.0.0.1:8001'); assert.equal(SESSION_LOCAL_TABLE, 'adr-cross-auth-local');
    const authority = userAuthority(`synthetic-j-${namespace}`, `synthetic-gym-${namespace}`);
    const epochs = { scope: 'local-synthetic' as const, current: async () => currentEpoch };
    f = await finalizationFixture(db, now, () => new Date(now), authority, epochs);
    otherPreauth = await LocalPreauthenticationRepository.connect(secondDb, f.c.locator, f.c.cipher, f.c.key, f.c.config, jEpoch, () => new Date(now));
    otherSid = await LocalSidSessionAdapter.connect(secondDb, f.c.locator, epochs, () => new Date(now));
    other = await LocalSyntheticSessionFinalizer.connect(secondDb, otherPreauth, otherSid, f.identities, () => new Date(now));
    own(jKey('USER', userKey(authority.user.id, authority.user.gymId)));
    await db.send(new PutItemCommand({ TableName: SESSION_LOCAL_TABLE, Item: f.authorityItem, ConditionExpression: 'attribute_not_exists(PK)' }));
    // Ownership instrumentation only; cryptography and database operations remain real.
    for (const adapter of [f.sid, otherSid]) {
      const issue = adapter.issueSyntheticCandidate.bind(adapter);
      hooks.push(mock.method(adapter, 'issueSyntheticCandidate', async () => {
        const c = await issue(); own(sessionKey(c.storageId)); own(jKey('BINDING', c.storageId)); return c;
      }));
    }
    ready = true;
  });
  after(async () => {
    try {
      for (const h of hooks) h.mock.restore();
      if (ready) for (const [pk, key] of owned) {
        assert.equal(pk, key.PK!.S!);
        await db.send(new DeleteItemCommand({ TableName: SESSION_LOCAL_TABLE, Key: key,
          ConditionExpression: 'attribute_not_exists(PK) OR PK = :owned', ExpressionAttributeValues: { ':owned': { S: pk } } }));
        assert.equal(await raw(key), undefined);
      }
    } finally { db.close(); secondDb.close(); }
  });

  test('initial finalization persists schema-1 session and resolves cryptographic SID across clients', async () => {
    const a = await request(); await f.consume(a);
    const r = await f.coordinator.finalizeSynthetic(a.request);
    const resolved = (await otherSid.resolveSyntheticSid(r.sid))!;
    assert.deepEqual(resolved.session, r.session); assert.equal(resolved.user.id, f.authority.user.id);
    const legacy = new DynamoDBLocalSessionRepository(secondDb, () => new Date(now));
    assert.deepEqual(await legacy.get(r.session.sessionIdHash), r.session);
    assert.equal((await raw(sessionKey(r.session.sessionIdHash)))?.schemaVersion?.N, '1');
    for (const key of [sessionKey(r.session.sessionIdHash), jKey('BINDING', r.session.sessionIdHash), jKey('FENCE', a.staged.transactionRef)]) {
      assert.ok(!JSON.stringify(await raw(key)).includes(r.sid));
    }
  });

  test('wrong binding or unconsumed attempt never reserves a finalization', async () => {
    const a = await request(); await f.preauth.stageSynthetic(a.staged);
    await assert.rejects(f.coordinator.finalizeSynthetic(a.request), { code: 'REJECTED' });
    const p = await f.preauth.consumeSynthetic(a.staged.stateIdentifier, a.staged.cookieHeader, a.staged.operationId); p.fill(0); a.staged.verifier.fill(0);
    await assert.rejects(f.coordinator.finalizeSynthetic({ ...a.request, cookieHeader: '' }), { code: 'REJECTED' });
    assert.equal(await raw(jKey('FENCE', a.staged.transactionRef)), undefined);
  });

  test('attempt replaced after consumption cannot finalize a late provider result', async () => {
    const a = await request(); await f.consume(a); const b = await request(a.staged.cookieHeader);
    await otherPreauth.stageSynthetic(b.staged); b.staged.verifier.fill(0);
    await assert.rejects(f.coordinator.finalizeSynthetic(a.request), { code: 'REJECTED' });
    assert.equal(await raw(jKey('FENCE', a.staged.transactionRef)), undefined);
  });

  test('expired and wrong-epoch consumed attempts reject', async () => {
    const a = await request(); await f.consume(a); now += 300_000;
    try { await assert.rejects(f.coordinator.finalizeSynthetic(a.request), { code: 'REJECTED' }); } finally { now = initial; }
    const b = await request(); await f.consume(b); currentEpoch = 'synthetic-epoch-new';
    try { await assert.rejects(f.coordinator.finalizeSynthetic(b.request), { code: 'REJECTED' }); } finally { currentEpoch = jEpoch; }
  });

  test('inactive user, wrong nonce and assertion for another gym cannot create session', async () => {
    const a = await request(); await f.consume(a);
    await replaceAuthority(2, 'inactive');
    try { await assert.rejects(f.coordinator.finalizeSynthetic(a.request), { code: 'REJECTED' }); }
    finally { await replaceAuthority(1); }
    const assertion = f.claims.get(a.staged.transactionRef)!;
    f.claims.set(a.staged.transactionRef, { ...assertion, gymId: 'synthetic-other-gym' });
    await assert.rejects(f.coordinator.finalizeSynthetic(a.request), { code: 'REJECTED' });
    f.claims.set(a.staged.transactionRef, { ...assertion, nonce: 'A'.repeat(43) });
    await assert.rejects(f.coordinator.finalizeSynthetic(a.request), { code: 'REJECTED' });
    assert.equal(await raw(jKey('FENCE', a.staged.transactionRef)), undefined);
  });

  test('two independent finalizers have exactly one SID recipient and terminal receipt', async () => {
    const a = await request(); await f.consume(a);
    const results = await Promise.allSettled([f.coordinator, other].map(c => c.finalizeSynthetic(a.request)));
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    const loser = results.find(r => r.status === 'rejected'); assert.equal(loser?.status === 'rejected' && loser.reason.code, 'CONFLICT');
    assert.deepEqual(await other.reconcileSynthetic(a.staged.transactionRef, a.request.operationId), { outcome: 'finalized', version: 2 });
  });

  test('collision with existing SID rolls back all finalization writes and preserves original session', async () => {
    const a = await request(); await f.consume(a); const original = await f.coordinator.finalizeSynthetic(a.request);
    const b = await request(); await f.consume(b);
    const stub = mock.method(f.sid, 'issueSyntheticCandidate', async () => ({ sid: original.sid, storageId: original.session.sessionIdHash }));
    try { await assert.rejects(f.coordinator.finalizeSynthetic(b.request), { code: 'CONFLICT' }); } finally { stub.mock.restore(); }
    assert.deepEqual((await otherSid.resolveSyntheticSid(original.sid))?.session, original.session);
    assert.ok((await raw(jKey('FENCE', b.staged.transactionRef)))?.payload?.S?.includes('pending'));
    await f.coordinator.reconcileSynthetic(b.staged.transactionRef, b.request.operationId);
  });

  test('user revocation winning before commit prevents any session creation', async () => {
    const a = await request(); await f.consume(a); const send = db.send.bind(db);
    let candidate: string | undefined;
    const stub = mock.method(db, 'send', async command => {
      if (isFinalCommit(command)) {
        candidate = command.input.TransactItems!.find(i => i.Put?.Item?.PK?.S?.startsWith('SESSION#'))!.Put!.Item!.sessionIdHash!.S!;
        await replaceAuthority(2, 'inactive');
      }
      return send(command);
    });
    try { await assert.rejects(f.coordinator.finalizeSynthetic(a.request), { code: 'CONFLICT' }); }
    finally { stub.mock.restore(); await replaceAuthority(1); }
    assert.ok(candidate); assert.equal(await raw(sessionKey(candidate)), undefined);
    assert.equal(await raw(jKey('BINDING', candidate)), undefined);
    await f.coordinator.reconcileSynthetic(a.staged.transactionRef, a.request.operationId);
  });

  test('new attempt installed between finalization reads and commit wins the slot fence', async () => {
    const a = await request(); await f.consume(a); const b = await request(a.staged.cookieHeader);
    const send = db.send.bind(db); let candidate: string | undefined;
    const stub = mock.method(db, 'send', async command => {
      if (isFinalCommit(command)) {
        candidate = command.input.TransactItems!.find(i => i.Put?.Item?.PK?.S?.startsWith('SESSION#'))!.Put!.Item!.sessionIdHash!.S!;
        await otherPreauth.stageSynthetic(b.staged);
      }
      return send(command);
    });
    try { await assert.rejects(f.coordinator.finalizeSynthetic(a.request), { code: 'CONFLICT' }); }
    finally { stub.mock.restore(); b.staged.verifier.fill(0); }
    assert.ok(candidate); assert.equal(await raw(sessionKey(candidate)), undefined);
    await f.coordinator.reconcileSynthetic(a.staged.transactionRef, a.request.operationId);
  });

  test('lost applied commit response reconciles metadata without redelivering SID', async () => {
    const a = await request(); await f.consume(a); const send = db.send.bind(db);
    const stub = mock.method(db, 'send', async command => {
      const result = await send(command); if (isFinalCommit(command)) throw new Error('synthetic-private-lost-response'); return result;
    });
    try { await assert.rejects(f.coordinator.finalizeSynthetic(a.request), { code: 'UNCERTAIN' }); } finally { stub.mock.restore(); }
    const receipt = await other.reconcileSynthetic(a.staged.transactionRef, a.request.operationId);
    assert.deepEqual(receipt, { outcome: 'finalized', version: 2 });
    assert.equal('sid' in receipt, false);
    await assert.rejects(other.finalizeSynthetic(a.request), { code: 'CONFLICT' });
  });

  test('unapplied commit is fenced by abandonment, including the captured late transaction', async () => {
    const a = await request(); await f.consume(a); const send = db.send.bind(db);
    let delayed: TransactWriteItemsCommand | undefined, candidate: string | undefined;
    const stub = mock.method(db, 'send', async command => {
      if (isFinalCommit(command)) {
        delayed = command; candidate = command.input.TransactItems!.find(i => i.Put?.Item?.PK?.S?.startsWith('SESSION#'))!.Put!.Item!.sessionIdHash!.S!;
        throw new Error('synthetic-private-timeout');
      }
      return send(command);
    });
    try { await assert.rejects(f.coordinator.finalizeSynthetic(a.request), { code: 'UNCERTAIN' }); } finally { stub.mock.restore(); }
    assert.deepEqual(await other.reconcileSynthetic(a.staged.transactionRef, a.request.operationId), { outcome: 'restart-required', version: 2 });
    assert.ok(delayed && candidate); await assert.rejects(send(delayed), { code: 'CONFLICT' });
    assert.equal(await raw(sessionKey(candidate)), undefined);
    assert.equal((await raw(jKey('FENCE', a.staged.transactionRef)))?.ttl, undefined);
  });

  test('lost unapplied reservation cannot overwrite an abandoned fence or mint another SID', async () => {
    const a = await request(); await f.consume(a); const send = db.send.bind(db); let delayed: PutItemCommand | undefined;
    const stub = mock.method(db, 'send', async command => {
      if (command instanceof PutItemCommand && command.input.Item?.PK?.S?.startsWith('J_FENCE#')) { delayed = command; throw new Error('synthetic-reservation-timeout'); }
      return send(command);
    });
    try { await assert.rejects(f.coordinator.finalizeSynthetic(a.request), { code: 'UNCERTAIN' }); } finally { stub.mock.restore(); }
    await other.reconcileSynthetic(a.staged.transactionRef, a.request.operationId);
    assert.ok(delayed); await assert.rejects(send(delayed), { code: 'CONFLICT' });
    await assert.rejects(f.coordinator.finalizeSynthetic(a.request), { code: 'CONFLICT' });
  });

  test('crypto failure after reservation grants nothing and reconciles to abandoned', async () => {
    const a = await request(); await f.consume(a);
    const stub = mock.method(f.sid, 'issueSyntheticCandidate', async () => { throw new FinalizationError('CRYPTO_FAILURE'); });
    try { await assert.rejects(f.coordinator.finalizeSynthetic(a.request), { code: 'CRYPTO_FAILURE' }); } finally { stub.mock.restore(); }
    assert.deepEqual(await other.reconcileSynthetic(a.staged.transactionRef, a.request.operationId), { outcome: 'restart-required', version: 2 });
  });

  test('2C revocation is respected by SID resolution and cannot be undone by finalization replay', async () => {
    const a = await request(); await f.consume(a); const r = await f.coordinator.finalizeSynthetic(a.request);
    const sessions = new DynamoDBLocalSessionRepository(secondDb, () => new Date(now));
    await sessions.revoke(r.session.sessionIdHash, 1, { reason: 'logout', version: 2, revokedAt: new Date(now) });
    assert.equal(await f.sid.resolveSyntheticSid(r.sid), null);
    assert.deepEqual(await other.reconcileSynthetic(a.staged.transactionRef, a.request.operationId), { outcome: 'closed', version: 2 });
    await assert.rejects(f.coordinator.finalizeSynthetic(a.request), { code: 'CONFLICT' });
    assert.equal((await sessions.get(r.session.sessionIdHash))?.status, 'revoked');
  });

  test('authority version or external epoch changing after commit denies subsequent resolution', async () => {
    const a = await request(); await f.consume(a); const r = await f.coordinator.finalizeSynthetic(a.request);
    await replaceAuthority(2);
    try { assert.equal(await otherSid.resolveSyntheticSid(r.sid), null); } finally { await replaceAuthority(1); }
    currentEpoch = 'synthetic-epoch-changed';
    try { assert.equal(await otherSid.resolveSyntheticSid(r.sid), null); } finally { currentEpoch = jEpoch; }
  });

  test('legacy 2C rows remain compatible but cannot be promoted to bearer sessions', async () => {
    const id = `synthetic-legacy-${namespace}`; own(sessionKey(id));
    const repo = new DynamoDBLocalSessionRepository(db, () => new Date(now));
    const identity = identityFrom(f.authority.user);
    const r = await repo.create({ sessionIdHash: id, cognitoSubHash: identity.cognitoSub, applicationUserId: identity.applicationUserId,
      identity, createdAt: new Date(now), idleExpiresAt: new Date(now + 60_000), absoluteExpiresAt: new Date(now + 120_000) });
    assert.deepEqual(await repo.get(id), r);
    await assert.rejects(f.sid.resolveSyntheticSid(id), { code: 'CRYPTO_FAILURE' });
  });

  test('corrupt finalization metadata fails closed and never returns raw material', async () => {
    const a = await request(); await f.consume(a); const r = await f.coordinator.finalizeSynthetic(a.request);
    const key = jKey('BINDING', r.session.sessionIdHash), original = (await raw(key))!;
    await db.send(new PutItemCommand({ TableName: SESSION_LOCAL_TABLE, Item: { ...original, extra: { S: 'synthetic-private' } }, ConditionExpression: 'attribute_exists(PK)' }));
    await assert.rejects(otherSid.resolveSyntheticSid(r.sid), { code: 'INVALID_RECORD' });
    await assert.rejects(other.reconcileSynthetic(a.staged.transactionRef, a.request.operationId), { code: 'INVALID_RECORD' });
  });
});
