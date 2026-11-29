import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { DescribeTableCommand, DescribeTimeToLiveCommand, GetItemCommand, PutItemCommand,
  type AttributeValue } from '@aws-sdk/client-dynamodb';
import { LocalSessionDatabase, sessionLocalTableDefinition } from '../src/infrastructure/session-dynamodb-local.js';
import { SessionRepositoryError } from '../src/session/session-repository-error.js';
import { DynamoDBLocalOidcRepository, assertOidcLocalReady } from '../src/oidc-local/repository.js';
import { decodeOidc, encodeOidc, oidcKey, OidcLocalError, OIDC_RETENTION_MS } from '../src/oidc-local/transaction.js';
import { validatePkceS256, verifyConsumedOidcNonce } from '../src/transport/oidc.js';
import { oidcLocalFixture } from './oidc-local-fixtures.js';

/** Unit fake only tests control flow/uncertain outcomes. Actual CAS is integration-tested. */
async function setup() {
  const f = await oidcLocalFixture();
  const db = new LocalSessionDatabase();
  let now = f.at;
  let item: Record<string, AttributeValue> | undefined;
  let writes = 0, loseResponse = false, failRead = false, dropWrite = false;
  const commands: unknown[] = [];
  const stub = mock.method(db, 'send', async command => {
    commands.push(command);
    if (command instanceof DescribeTableCommand) return { Table: { ...sessionLocalTableDefinition, TableStatus: 'ACTIVE' } };
    if (command instanceof DescribeTimeToLiveCommand) return { TimeToLiveDescription: { AttributeName: 'ttl', TimeToLiveStatus: 'ENABLED' } };
    if (command instanceof GetItemCommand) {
      assert.equal(command.input.ConsistentRead, true);
      if (failRead) throw new Error(f.state);
      return { Item: item && structuredClone(item) };
    }
    if (command instanceof PutItemCommand) {
      writes++;
      if (dropWrite) throw new Error(f.state);
      if (command.input.ConditionExpression === 'attribute_not_exists(PK)' ? !!item :
        !item || item.payload?.S !== command.input.ExpressionAttributeValues?.[':previous']?.S) {
        throw new SessionRepositoryError('CONFLICT');
      }
      item = structuredClone(command.input.Item);
      if (loseResponse) { loseResponse = false; throw new Error(f.state); }
      return {};
    }
    throw new Error('Unexpected command');
  });
  const repo = await DynamoDBLocalOidcRepository.connect(db, () => new Date(now));
  return { f, db, repo, commands, setNow: (v: number) => { now = v; },
    raw: () => item!, corrupt: (patch: Record<string, AttributeValue>) => { item = { ...item, ...patch }; },
    lose: () => { loseResponse = true; }, drop: (v: boolean) => { dropWrite = v; },
    failReads: () => { failRead = true; }, writes: () => writes,
    close: () => { stub.mock.restore(); db.close(); } };
}

test('OIDC local: create/get uniquely roundtrip synthetic contract and fixed retention', async () => {
  const s = await setup();
  try {
    const r = await s.repo.create(s.f.record);
    assert.deepEqual((await s.repo.get(s.f.record.transactionRef))?.record, r);
    assert.equal(r.retainUntil, s.f.at + 300_000 + OIDC_RETENTION_MS);
    assert.equal(s.raw().PK?.S, `OIDC_TX#${s.f.record.transactionRef}`);
    assert.equal(s.raw().ttl?.N, String(Math.ceil(r.retainUntil / 1000)));
    assert.deepEqual(decodeOidc(encodeOidc(r), s.f.record.transactionRef), r);
    await assert.rejects(s.repo.create(s.f.record), { code: 'CONFLICT' });
  } finally { s.close(); }
});

test('OIDC local: absent is null and consume is NOT_FOUND', async () => {
  const s = await setup();
  try {
    assert.equal(await s.repo.get(s.f.record.transactionRef), null);
    await assert.rejects(s.repo.consume(s.f.request, s.f.configuration, s.f.key), { code: 'NOT_FOUND' });
  } finally { s.close(); }
});

test('OIDC local: malformed records, extra secret fields and live configuration reject before writes', async () => {
  const s = await setup();
  try {
    for (const patch of [ { transactionRef: 'real-id' }, { clientId: 'real-client' },
      { verifierHandle: s.f.verifier }, { publicOrigin: 'https://real.example' },
      { status: 'consumed' }, { version: 0 }, { code_verifier: s.f.verifier },
      { expiresAt: new Date(s.f.at + 300_001) }, { stateMac: 'bad' }, { createdAt: new Date(NaN) },
      { stateMac: 1 }, { attemptVersion: Number.MAX_SAFE_INTEGER } ]) {
      await assert.rejects(s.repo.create({ ...s.f.record, ...patch } as never), { code: 'INVALID_INPUT' });
    }
    assert.equal(s.writes(), 0);
  } finally { s.close(); }
});

test('OIDC local: corrupt storage and crossed key fail closed', async () => {
  const s = await setup();
  try {
    const r = await s.repo.create(s.f.record), base = encodeOidc(r);
    for (const patch of [{ version: { N: '2' } }, { ttl: { N: '0' } }, { entity: { S: 'SESSION' } },
      { payload: { S: '{}' } }, { status: { S: 'pending', N: '1' } }, { extra: { S: 'secret' } }]) {
      assert.throws(() => decodeOidc({ ...base, ...patch }, s.f.record.transactionRef), { code: 'INVALID_RECORD' });
    }
    assert.throws(() => decodeOidc(base, 'synthetic-oidc-other'), { code: 'INVALID_RECORD' });
    s.corrupt({ version: { N: '2' } });
    await assert.rejects(s.repo.get(s.f.record.transactionRef), { code: 'INVALID_RECORD' });
  } finally { s.close(); }
});

test('OIDC local: consume requires state, initiating browser, context, version and attempt', async () => {
  const s = await setup();
  try {
    await s.repo.create(s.f.record);
    const other = await oidcLocalFixture();
    for (const callback of [{ ...s.f.input, state: other.state }, { ...s.f.input, cookieHeader: other.input.cookieHeader },
      { ...s.f.input, cookieHeader: undefined }, { ...s.f.input, method: 'POST' },
      { ...s.f.input, redirectUri: 'https://public.invalid/other' }]) {
      await assert.rejects(s.repo.consume({ ...s.f.request, callback }, s.f.configuration, s.f.key), { code: 'REJECTED' });
    }
    for (const patch of [{ expectedVersion: 2 }, { expectedAttemptVersion: 2 }]) {
      await assert.rejects(s.repo.consume({ ...s.f.request, ...patch }, s.f.configuration, s.f.key), { code: 'CONFLICT' });
    }
    await assert.rejects(s.repo.consume(s.f.request, { ...s.f.configuration, clientId: 'synthetic-other' }, s.f.key), { code: 'REJECTED' });
    assert.equal(s.writes(), 1);
  } finally { s.close(); }
});

test('OIDC local: CAS fences full context, state, version, expiry and retention; replay rejects', async () => {
  const s = await setup();
  try {
    await s.repo.create(s.f.record);
    assert.deepEqual(await s.repo.consume(s.f.request, s.f.configuration, s.f.key), { outcome: 'consumed', version: 2 });
    const put = s.commands.filter(c => c instanceof PutItemCommand).at(-1) as PutItemCommand;
    assert.match(put.input.ConditionExpression!, /attribute_exists\(PK\).*#status = :pending.*#version = :version.*#payload = :previous.*#ttl > :seconds.*expiresAt > :now/);
    assert.equal(put.input.ExpressionAttributeValues?.[':version']?.N, '1');
    await assert.rejects(s.repo.consume(s.f.request, s.f.configuration, s.f.key), { code: 'CONFLICT' });
    await assert.rejects(s.repo.consume({ ...s.f.request, expectedVersion: 2 }, s.f.configuration, s.f.key), { code: 'CONFLICT' });
    const terminal = (await s.repo.get(s.f.record.transactionRef))!.record;
    assert.equal(verifyConsumedOidcNonce(terminal.contract, s.f.nonce, s.f.configuration, s.f.key, new Date(s.f.at), 1), true);
    assert.equal(verifyConsumedOidcNonce(terminal.contract, s.f.state, s.f.configuration, s.f.key, new Date(s.f.at), 1), false);
    assert.equal(validatePkceS256(s.f.verifier, terminal.contract.codeChallenge), true);
    assert.equal(validatePkceS256(s.f.state, terminal.contract.codeChallenge), false);
    assert.doesNotMatch(JSON.stringify(s.raw()), new RegExp([s.f.state, s.f.nonce, s.f.verifier, s.f.browserBinding].join('|')));
  } finally { s.close(); }
});

test('OIDC local: expiry effective before TTL deletion, persisted expiration is terminal', async () => {
  const s = await setup();
  try {
    await s.repo.create(s.f.record);
    s.setNow(s.f.at + 300_000);
    assert.equal((await s.repo.get(s.f.record.transactionRef))?.effectiveStatus, 'expired');
    assert.equal(s.raw().status?.S, 'pending');
    await assert.rejects(s.repo.consume(s.f.request, s.f.configuration, s.f.key), { code: 'REJECTED' });
    assert.deepEqual(await s.repo.invalidate(s.f.record.transactionRef, 1, s.f.request.operationId), { outcome: 'closed', version: 2 });
    assert.equal(s.raw().status?.S, 'expired');
    await assert.rejects(s.repo.invalidate(s.f.record.transactionRef, 2, s.f.request.operationId), { code: 'CONFLICT' });
  } finally { s.close(); }
});

test('OIDC local: invalidation cannot be reversed or bypassed by retry', async () => {
  const s = await setup();
  try {
    await s.repo.create(s.f.record);
    await s.repo.invalidate(s.f.record.transactionRef, 1, s.f.request.operationId);
    assert.equal((await s.repo.get(s.f.record.transactionRef))?.effectiveStatus, 'failed');
    await assert.rejects(s.repo.consume(s.f.request, s.f.configuration, s.f.key), { code: 'CONFLICT' });
    await assert.rejects(s.repo.create(s.f.record), { code: 'CONFLICT' });
  } finally { s.close(); }
});

test('OIDC local: applied write with lost response reconciles receipt without consuming again', async () => {
  const s = await setup();
  try {
    await s.repo.create(s.f.record); s.lose();
    await assert.rejects(s.repo.consume(s.f.request, s.f.configuration, s.f.key), { code: 'UNCERTAIN' });
    const writes = s.writes();
    const receipt = await s.repo.reconcile(s.f.record.transactionRef, s.f.request.operationId);
    assert.deepEqual(receipt, { outcome: 'consumed', version: 2 });
    assert.equal(s.writes(), writes);
    assert.deepEqual(await s.repo.reconcile(s.f.record.transactionRef, 'synthetic-op-other'), { outcome: 'closed', version: 2 });
    await assert.rejects(s.repo.consume(s.f.request, s.f.configuration, s.f.key), { code: 'CONFLICT' });
  } finally { s.close(); }
});

test('OIDC local: unapplied uncertain write closes pending before a late retry', async () => {
  const s = await setup();
  try {
    await s.repo.create(s.f.record); s.drop(true);
    await assert.rejects(s.repo.consume(s.f.request, s.f.configuration, s.f.key), { code: 'UNCERTAIN' });
    s.drop(false);
    assert.deepEqual(await s.repo.reconcile(s.f.record.transactionRef, s.f.request.operationId), { outcome: 'closed', version: 2 });
    await assert.rejects(s.repo.consume(s.f.request, s.f.configuration, s.f.key), { code: 'CONFLICT' });
  } finally { s.close(); }
});

test('OIDC local: unavailable reconciliation fails closed without secret errors or logs', async t => {
  const s = await setup();
  const logs: unknown[] = [];
  for (const method of ['log', 'warn', 'error'] as const) t.mock.method(console, method, (...v) => { logs.push(v); });
  try {
    await s.repo.create(s.f.record); s.drop(true);
    await assert.rejects(s.repo.consume(s.f.request, s.f.configuration, s.f.key), (e: unknown) => {
      assert.ok(e instanceof OidcLocalError); assert.equal(e.code, 'UNCERTAIN');
      assert.equal('cause' in e, false); assert.ok(!`${e.stack} ${JSON.stringify(e)}`.includes(s.f.state)); return true;
    });
    await assert.rejects(s.repo.reconcile(s.f.record.transactionRef, s.f.request.operationId), { code: 'UNCERTAIN' });
    s.failReads();
    await assert.rejects(s.repo.get(s.f.record.transactionRef), { code: 'STORAGE_UNAVAILABLE' });
    await assert.rejects(s.repo.reconcile(s.f.record.transactionRef, s.f.request.operationId), { code: 'STORAGE_UNAVAILABLE' });
    assert.deepEqual(logs, []);
  } finally { s.close(); }
});

test('OIDC local: missing/retention-ended reconciliation never grants permission', async () => {
  const s = await setup();
  try {
    assert.deepEqual(await s.repo.reconcile(s.f.record.transactionRef, s.f.request.operationId), { outcome: 'restart-required' });
    const r = await s.repo.create(s.f.record);
    s.setNow(r.retainUntil);
    assert.deepEqual(await s.repo.reconcile(s.f.record.transactionRef, s.f.request.operationId), { outcome: 'closed', version: 2 });
    assert.equal(s.raw().status?.S, 'expired');
    await assert.rejects(s.repo.consume(s.f.request, s.f.configuration, s.f.key), { code: 'CONFLICT' });
  } finally { s.close(); }
});

test('OIDC local: malformed consume and clock reject without leaking native exceptions', async () => {
  const s = await setup();
  try {
    for (const input of [null, { ...s.f.request, operationId: s.f.state },
      { ...s.f.request, expectedVersion: 0 }, { ...s.f.request, callback: null },
      { ...s.f.request, callback: { ...s.f.input, extra: 'secret' } }]) {
      await assert.rejects(s.repo.consume(input as never, s.f.configuration, s.f.key), { code: 'INVALID_INPUT' });
    }
    assert.throws(() => oidcKey('SESSION#other'), { code: 'INVALID_INPUT' });
    s.setNow(NaN);
    await assert.rejects(s.repo.create(s.f.record), { code: 'INVALID_INPUT' });
  } finally { s.close(); }
});

test('OIDC local: preflight describes only and rejects absent/wrong table, indexes or TTL', async () => {
  for (const patch of [{ missing: true }, { Table: { ...sessionLocalTableDefinition, TableStatus: 'ACTIVE', GlobalSecondaryIndexes: [{}] } },
    { Table: { ...sessionLocalTableDefinition, TableStatus: 'ACTIVE', TableName: 'wrong' } },
    { Table: { ...sessionLocalTableDefinition, TableStatus: 'ACTIVE', KeySchema: [] } }]) {
    const db = new LocalSessionDatabase();
    const stub = mock.method(db, 'send', async command => {
      assert.ok(command instanceof DescribeTableCommand || command instanceof DescribeTimeToLiveCommand);
      return command instanceof DescribeTableCommand ? patch : { TimeToLiveDescription: { AttributeName: 'ttl', TimeToLiveStatus: 'ENABLED' } };
    });
    try { await assert.rejects(assertOidcLocalReady(db), { code: 'LOCAL_CONFIGURATION' }); }
    finally { stub.mock.restore(); db.close(); }
  }
  await assert.rejects(assertOidcLocalReady({} as LocalSessionDatabase), { code: 'LOCAL_CONFIGURATION' });
});

test('OIDC local: key state and purpose failures cannot reach the conditional write', async () => {
  const s = await setup();
  try {
    await s.repo.create(s.f.record);
    for (const patch of [{ state: 'revoked' }, { state: 'unavailable' }, { purpose: 'csrf-proof' },
      { keyId: 'k9999' }, { key: undefined }, { validUntil: s.f.at }]) {
      await assert.rejects(s.repo.consume(s.f.request, s.f.configuration, { ...s.f.key, ...patch } as never), { code: 'REJECTED' });
    }
    assert.equal(s.writes(), 1);
  } finally { s.close(); }
});

test('OIDC local: asynchronous caller mutation cannot replace state, redirect or operation ID', async () => {
  const s = await setup();
  try {
    await s.repo.create(s.f.record);
    const input = { ...s.f.request, callback: { ...s.f.input } };
    const config = { ...s.f.configuration };
    const pending = s.repo.consume(input, config, s.f.key);
    input.callback.state = 'invalid'; input.operationId = 'synthetic-op-mutated';
    config.redirectUri = 'https://public.invalid/changed';
    assert.deepEqual(await pending, { outcome: 'consumed', version: 2 });
    assert.equal((await s.repo.get(s.f.record.transactionRef))?.record.operationId, s.f.request.operationId);
  } finally { s.close(); }
});

test('OIDC local: future persisted metadata and wrong TTL configuration fail closed', async () => {
  const s = await setup();
  try {
    await s.repo.create(s.f.record); s.setNow(s.f.at - 1);
    await assert.rejects(s.repo.get(s.f.record.transactionRef), { code: 'INVALID_RECORD' });
    const db = new LocalSessionDatabase();
    const stub = mock.method(db, 'send', async c => c instanceof DescribeTableCommand
      ? { Table: { ...sessionLocalTableDefinition, TableStatus: 'ACTIVE' } }
      : { TimeToLiveDescription: { AttributeName: 'expiresAt', TimeToLiveStatus: 'ENABLED' } });
    try { await assert.rejects(assertOidcLocalReady(db), { code: 'LOCAL_CONFIGURATION' }); }
    finally { stub.mock.restore(); db.close(); }
  } finally { s.close(); }
});
