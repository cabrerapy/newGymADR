import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mock, test } from 'node:test';
import { DescribeTableCommand, DescribeTimeToLiveCommand, GetItemCommand, PutItemCommand, TransactWriteItemsCommand,
  type AttributeValue } from '@aws-sdk/client-dynamodb';
import { LocalSessionDatabase, sessionLocalTableDefinition } from '../src/infrastructure/session-dynamodb-local.js';
import { SessionRepositoryError } from '../src/session/session-repository-error.js';
import { LocalTestKeyring, LocalStorageLocator } from '../src/crypto/index.js';
import { LocalSidSessionAdapter, storageIdFromLocator } from '../src/session-finalization/sid-session-adapter.js';
import { LocalSyntheticSessionFinalizer } from '../src/session-finalization/coordinator.js';
import { decodeJ, encodeJ, jKey, userKey, FinalizationError } from '../src/session-finalization/model.js';
import { createLocalCsrfProof, validateLocalMutation } from '../src/transport/csrf.js';
import { authorize } from '../src/authorization/authorize.js';
import { proofKey, originPolicy, publicOrigin, token } from './transport-fixtures.js';
import { namespace, testTime } from './crypto-fixtures.js';
import { finalizationFixture, jEpoch, userAuthority } from './session-finalization-fixtures.js';

async function setup() {
  const db = new LocalSessionDatabase(), rows = new Map<string, Record<string, AttributeValue>>();
  let now = testTime, currentEpoch = jEpoch, loseCommit = false, dropCommit = false, failRead = false;
  const key = (item: Record<string, AttributeValue>) => item.PK!.S!;
  const commands: unknown[] = [];
  const stub = mock.method(db, 'send', async command => {
    commands.push(command);
    if (command instanceof DescribeTableCommand) return { Table: { ...sessionLocalTableDefinition, TableStatus: 'ACTIVE' } };
    if (command instanceof DescribeTimeToLiveCommand) return { TimeToLiveDescription: { AttributeName: 'ttl', TimeToLiveStatus: 'ENABLED' } };
    if (command instanceof GetItemCommand) {
      assert.equal(command.input.ConsistentRead, true); if (failRead) throw new Error('synthetic-private-read');
      return { Item: structuredClone(rows.get(key(command.input.Key!))) };
    }
    const puts = command instanceof PutItemCommand ? [command.input] : command instanceof TransactWriteItemsCommand
      ? command.input.TransactItems!.map(i => i.Put!) : [];
    if (!puts.length) throw new Error('Unexpected command');
    const finalCommit = command instanceof TransactWriteItemsCommand && puts.some(p => p.Item?.PK?.S?.startsWith('SESSION#'));
    if (finalCommit && dropCommit) throw new Error('synthetic-private-timeout');
    for (const p of puts) {
      const row = rows.get(key(p.Item!));
      if (p.ConditionExpression === 'attribute_not_exists(PK)' ? !!row : !row ||
          row.payload?.S !== (p.ExpressionAttributeValues?.[':old'] ?? p.ExpressionAttributeValues?.[':previous'])?.S) throw new SessionRepositoryError('CONFLICT');
    }
    for (const p of puts) rows.set(key(p.Item!), structuredClone(p.Item!));
    if (finalCommit && loseCommit) { loseCommit = false; throw new Error('synthetic-private-response-lost'); }
    return {};
  });
  const f = await finalizationFixture(db, now, () => new Date(now), userAuthority(),
    { scope: 'local-synthetic', current: async () => currentEpoch });
  rows.set(key(f.authorityItem), f.authorityItem);
  return { ...f, db, rows, commands, setNow: (v: number) => { now = v; }, setEpoch: (e: string) => { currentEpoch = e; },
    lose: () => { loseCommit = true; }, drop: (v: boolean) => { dropCommit = v; }, failReads: () => { failRead = true; },
    sessionRows: () => [...rows.keys()].filter(k => k.startsWith('SESSION#')),
    close: () => { stub.mock.restore(); db.close(); } };
}

test('2J: SID/HMAC mapping is canonical, purpose/versioned and rejects raw locators as bearers', async () => {
  const s = await setup();
  try {
    const candidate = await s.sid.issueSyntheticCandidate();
    assert.match(candidate.sid, /^v1\.k0001\.[A-Za-z0-9_-]{43}$/);
    assert.match(candidate.storageId, /^synthetic-sid-v1-k0001-[0-9a-f]{64}$/);
    assert.equal(await s.sid.deriveSyntheticStorageId(candidate.sid), candidate.storageId);
    assert.ok(!candidate.storageId.includes(candidate.sid));
    for (const bad of [candidate.storageId, candidate.sid + '\r\n', 'v2.k0001.' + 'A'.repeat(43), 'synthetic-old-session']) {
      await assert.rejects(s.sid.deriveSyntheticStorageId(bad), { code: 'CRYPTO_FAILURE' });
    }
    assert.throws(() => storageIdFromLocator('AUTH_TX#v1#k0001#' + '0'.repeat(64)), { code: 'CRYPTO_FAILURE' });
  } finally { s.close(); }
});

test('2J: SID key rotation permits old read-only lease and rejects revoked/absent keys', async () => {
  const s = await setup();
  try {
    const old = await s.sid.issueSyntheticCandidate();
    const oldEntries = s.c.entries.map(e => e.purpose === 'session-lookup' ? { ...e, state: 'read-only' as const } : e);
    const newEntry = { ...s.c.entries.find(e => e.purpose === 'session-lookup')!, keyId: 'k0002', key: crypto.generateKeySync('hmac', { length: 256 }) };
    const ring = new LocalTestKeyring({ mode: 'local-test', entries: [...oldEntries, newEntry] });
    const adapter = await LocalSidSessionAdapter.connect(s.db, new LocalStorageLocator(ring, namespace, () => new Date(testTime)),
      { scope: 'local-synthetic', current: async () => jEpoch }, () => new Date(testTime));
    assert.equal(await adapter.deriveSyntheticStorageId(old.sid), old.storageId);
    assert.match((await adapter.issueSyntheticCandidate()).sid, /^v1\.k0002\./);
    const blocked = new LocalTestKeyring({ mode: 'local-test', entries: s.c.entries.map(e => e.purpose === 'session-lookup'
      ? { purpose: e.purpose, keyId: e.keyId, state: 'revoked' as const } : e) });
    const denied = await LocalSidSessionAdapter.connect(s.db, new LocalStorageLocator(blocked, namespace, () => new Date(testTime)),
      { scope: 'local-synthetic', current: async () => jEpoch });
    await assert.rejects(denied.deriveSyntheticStorageId(old.sid), { code: 'CRYPTO_FAILURE' });
    await assert.rejects(denied.issueSyntheticCandidate(), { code: 'CRYPTO_FAILURE' });
  } finally { s.close(); }
});

test('2J: consumed verified synthetic attempt creates compatible 2C session and 2F/2B contexts', async () => {
  const s = await setup();
  try {
    const f = await s.input(); await s.consume(f);
    const result = await s.coordinator.finalizeSynthetic(f.request);
    assert.equal(result.scope, 'local-synthetic'); assert.equal(result.session.csrfVersion, 1);
    const resolved = (await s.sid.resolveSyntheticSid(result.sid))!;
    assert.deepEqual(resolved.session, result.session);
    const csrfToken = token(), key = proofKey('csrf-proof');
    const proof = createLocalCsrfProof({ token: csrfToken, session: resolved.session, now: new Date(testTime), expiresAt: new Date(testTime + 60_000) }, key);
    assert.equal(validateLocalMutation({ method: 'POST', origin: publicOrigin, csrfToken, session: resolved.session,
      proof, now: new Date(testTime) }, originPolicy, key).allowed, true);
    assert.equal(authorize({ identity: resolved.identity, user: resolved.user, requiredCapability: 'profile:read',
      resource: { gymId: resolved.user.gymId, ownerId: resolved.user.id } }).allowed, true);
    assert.equal(authorize({ identity: resolved.identity, user: resolved.user, requiredCapability: 'profile:read',
      resource: { gymId: 'synthetic-other-gym', ownerId: resolved.user.id } }).allowed, false);
    assert.ok(!JSON.stringify([...s.rows.values()]).includes(result.sid));
    const final = s.commands.filter(c => c instanceof TransactWriteItemsCommand).at(-1) as TransactWriteItemsCommand;
    assert.equal(final.input.TransactItems?.length, 8);
  } finally { s.close(); }
});

test('2J: pending, replaced, expired and wrong-binding attempts cannot finalize', async () => {
  const s = await setup();
  try {
    const f = await s.input(); await s.preauth.stageSynthetic(f.staged);
    await assert.rejects(s.coordinator.finalizeSynthetic(f.request), { code: 'REJECTED' });
    const p = await s.preauth.consumeSynthetic(f.staged.stateIdentifier, f.staged.cookieHeader, f.staged.operationId); p.fill(0); f.staged.verifier.fill(0);
    await assert.rejects(s.coordinator.finalizeSynthetic({ ...f.request, cookieHeader: '' }), { code: 'REJECTED' });
    const other = await s.input(undefined, f.staged.cookieHeader); await s.preauth.stageSynthetic(other.staged); other.staged.verifier.fill(0);
    await assert.rejects(s.coordinator.finalizeSynthetic(f.request), { code: 'REJECTED' });
    const expired = await s.input(); await s.consume(expired); s.setNow(testTime + 300_000);
    await assert.rejects(s.coordinator.finalizeSynthetic(expired.request), { code: 'REJECTED' });
    assert.equal(s.sessionRows().length, 0);
  } finally { s.close(); }
});

test('2J: incorrect epoch and inactive authority cannot create a session', async () => {
  const s = await setup();
  try {
    const f = await s.input(); await s.consume(f); s.setEpoch('synthetic-epoch-stale');
    await assert.rejects(s.coordinator.finalizeSynthetic(f.request), { code: 'REJECTED' });
    s.setEpoch(jEpoch);
    const a = { ...s.authority, user: { ...s.authority.user, status: 'inactive' as const } };
    const item = encodeJ('USER', userKey(a.user.id, a.user.gymId), a); s.rows.set(item.PK!.S!, item);
    await assert.rejects(s.coordinator.finalizeSynthetic(f.request), { code: 'REJECTED' });
    assert.equal(s.sessionRows().length, 0);
  } finally { s.close(); }
});

test('2J: untrusted identity scope, nonce, transaction and injected roles/capabilities reject', async () => {
  const s = await setup();
  try {
    const f = await s.input(); await s.consume(f); const original = s.claims.get(f.staged.transactionRef)!;
    for (const patch of [{ scope: 'authenticated' }, { nonce: token() }, { gymId: 'synthetic-other-gym' },
      { subject: 'synthetic-other-sub' }, { ref: 'synthetic-oidc-other' }, { attemptVersion: 2 },
      { roles: ['ADMIN'] }, { capabilities: ['payments:manage'] }]) {
      s.claims.set(f.staged.transactionRef, { ...original, ...patch } as never);
      await assert.rejects(s.coordinator.finalizeSynthetic(f.request), { code: 'REJECTED' });
    }
    await assert.rejects(LocalSyntheticSessionFinalizer.connect(s.db, s.preauth, s.sid, { scope: 'browser' } as never), { code: 'LOCAL_CONFIGURATION' });
    assert.equal(s.sessionRows().length, 0);
  } finally { s.close(); }
});

test('2J: applied finalization with lost response yields no SID on reconcile or retry', async () => {
  const s = await setup();
  try {
    const f = await s.input(); await s.consume(f); s.lose();
    await assert.rejects(s.coordinator.finalizeSynthetic(f.request), { code: 'UNCERTAIN' });
    const receipt = await s.coordinator.reconcileSynthetic(f.staged.transactionRef, f.request.operationId);
    assert.deepEqual(receipt, { outcome: 'finalized', version: 2 }); assert.equal(s.sessionRows().length, 1);
    await assert.rejects(s.coordinator.finalizeSynthetic(f.request), { code: 'CONFLICT' });
    assert.deepEqual(await s.coordinator.reconcileSynthetic(f.staged.transactionRef, f.request.operationId), receipt);
    assert.ok(!JSON.stringify(receipt).includes('sid'));
  } finally { s.close(); }
});

test('2J: unapplied transaction is abandoned and cannot be resumed by another request', async () => {
  const s = await setup();
  try {
    const f = await s.input(); await s.consume(f); s.drop(true);
    await assert.rejects(s.coordinator.finalizeSynthetic(f.request), { code: 'UNCERTAIN' });
    s.drop(false);
    assert.deepEqual(await s.coordinator.reconcileSynthetic(f.staged.transactionRef, f.request.operationId), { outcome: 'restart-required', version: 2 });
    await assert.rejects(s.coordinator.finalizeSynthetic(f.request), { code: 'CONFLICT' });
    assert.equal(s.sessionRows().length, 0);
    assert.equal(s.rows.get(jKey('FENCE', f.staged.transactionRef).PK!.S!)?.ttl, undefined);
  } finally { s.close(); }
});

test('2J: absent reconciliation installs a terminal fence without manufacturing a session', async () => {
  const s = await setup();
  try {
    const ref = 'synthetic-oidc-absent', op = 'synthetic-op-absent';
    assert.deepEqual(await s.coordinator.reconcileSynthetic(ref, op), { outcome: 'restart-required', version: 2 });
    assert.deepEqual(await s.coordinator.reconcileSynthetic(ref, op), { outcome: 'closed', version: 2 });
    assert.equal(s.sessionRows().length, 0);
  } finally { s.close(); }
});

test('2J: epoch or user revocation after creation makes SID resolution deny', async () => {
  const s = await setup();
  try {
    const f = await s.input(); await s.consume(f); const r = await s.coordinator.finalizeSynthetic(f.request);
    s.setEpoch('synthetic-epoch-revoked'); assert.equal(await s.sid.resolveSyntheticSid(r.sid), null); s.setEpoch(jEpoch);
    const a = { ...s.authority, version: 2 };
    const item = encodeJ('USER', userKey(a.user.id, a.user.gymId), a); s.rows.set(item.PK!.S!, item);
    assert.equal(await s.sid.resolveSyntheticSid(r.sid), null);
    assert.deepEqual(await s.coordinator.reconcileSynthetic(f.staged.transactionRef, f.request.operationId), { outcome: 'closed', version: 2 });
  } finally { s.close(); }
});

test('2J: malformed persisted data and extra request identity cannot be accepted', async () => {
  const s = await setup();
  try {
    const f = await s.input(); await s.consume(f);
    for (const input of [null, { ...f.request, identity: {} }, { ...f.request, operationId: 'raw-secret' }]) {
      await assert.rejects(s.coordinator.finalizeSynthetic(input as never), { code: 'REJECTED' });
    }
    const item = s.authorityItem;
    assert.throws(() => decodeJ('USER', userKey(s.authority.user.id, s.authority.user.gymId), { ...item, extra: { S: 'sensitive' } }), { code: 'INVALID_RECORD' });
    s.rows.set(item.PK!.S!, { ...item, payload: { S: '{}' } });
    await assert.rejects(s.coordinator.finalizeSynthetic(f.request), { code: 'INVALID_RECORD' });
  } finally { s.close(); }
});

test('2J: storage/native errors and unknown codes expose no secrets or logs', async t => {
  const s = await setup(); const logs: unknown[] = [];
  for (const m of ['log', 'warn', 'error'] as const) t.mock.method(console, m, (...a) => { logs.push(a); });
  try {
    const f = await s.input(); await s.consume(f); s.failReads();
    await assert.rejects(s.coordinator.finalizeSynthetic(f.request), (e: any) => {
      assert.equal(e.code, 'STORAGE_UNAVAILABLE'); assert.ok(!`${e.stack} ${JSON.stringify(e)}`.includes(f.staged.stateIdentifier));
      assert.ok(!String(e).includes('synthetic-private')); assert.equal('cause' in e, false); return true;
    });
    assert.equal(new FinalizationError('private-value' as never).code, 'REJECTED');
    assert.deepEqual(logs, []);
  } finally { s.close(); }
});

test('2J: missing session key cannot mint SID and epoch change immediately after commit withholds result', async () => {
  const s = await setup();
  try {
    const ring = new LocalTestKeyring({ mode: 'local-test', entries: s.c.entries.filter(e => e.purpose !== 'session-lookup') });
    const adapter = await LocalSidSessionAdapter.connect(s.db, new LocalStorageLocator(ring, namespace, () => new Date(testTime)),
      { scope: 'local-synthetic', current: async () => jEpoch }, () => new Date(testTime));
    await assert.rejects(adapter.issueSyntheticCandidate(), { code: 'CRYPTO_FAILURE' });
    const a = await s.input(); await s.consume(a);
    const denied = await LocalSyntheticSessionFinalizer.connect(s.db, s.preauth, adapter, s.identities, () => new Date(testTime));
    await assert.rejects(denied.finalizeSynthetic(a.request), { code: 'CRYPTO_FAILURE' });
    await s.coordinator.reconcileSynthetic(a.staged.transactionRef, a.request.operationId);
    assert.equal(s.sessionRows().length, 0);
    const b = await s.input(); await s.consume(b); const send = s.db.send.bind(s.db);
    const stub = mock.method(s.db, 'send', async command => {
      const r = await send(command);
      if (command instanceof TransactWriteItemsCommand && command.input.TransactItems?.some(i => i.Put?.Item?.PK?.S?.startsWith('SESSION#'))) s.setEpoch('synthetic-epoch-changed');
      return r;
    });
    try { await assert.rejects(s.coordinator.finalizeSynthetic(b.request), { code: 'UNCERTAIN' }); }
    finally { stub.mock.restore(); }
    assert.deepEqual(await s.coordinator.reconcileSynthetic(b.staged.transactionRef, b.request.operationId), { outcome: 'closed', version: 2 });
    assert.equal(s.sessionRows().length, 1); // Metadata exists; no SID was returned by finalization.
  } finally { s.close(); }
});

test('2J: contaminated typed identity-provider errors are rebuilt without details', async t => {
  const s = await setup(), logs: unknown[] = [];
  for (const m of ['log', 'warn', 'error'] as const) t.mock.method(console, m, (...a) => { logs.push(a); });
  try {
    const a = await s.input(); await s.consume(a);
    const poisoned = new FinalizationError('REJECTED'); poisoned.message = a.staged.nonce;
    const stub = mock.method(s.identities, 'resolve', async () => { throw poisoned; });
    try {
      await assert.rejects(s.coordinator.finalizeSynthetic(a.request), (e: any) => {
        assert.equal(e.code, 'REJECTED'); assert.ok(!`${e.stack} ${JSON.stringify(e)}`.includes(a.staged.nonce)); return true;
      });
    } finally { stub.mock.restore(); }
    assert.equal(s.sessionRows().length, 0); assert.deepEqual(logs, []);
  } finally { s.close(); }
});
