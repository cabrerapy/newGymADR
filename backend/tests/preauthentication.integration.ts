import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, after, describe, test, mock } from 'node:test';
import { DeleteItemCommand, GetItemCommand, PutItemCommand, TransactWriteItemsCommand, type AttributeValue } from '@aws-sdk/client-dynamodb';
import { LocalSessionDatabase, SESSION_LOCAL_TABLE, SESSION_LOCAL_ENDPOINT } from '../src/infrastructure/session-dynamodb-local.js';
import { LocalPreauthenticationRepository } from '../src/preauthentication/repository.js';
import { decodePreauth, encodePreauth, preauthKey, type PkceVault } from '../src/preauthentication/model.js';
import { oidcKey } from '../src/oidc-local/transaction.js';
import { preauthCrypto, preauthInput } from './preauthentication-fixtures.js';

const prefix = `synthetic-oidc-np0037c2h-${randomUUID()}-`;
const db = new LocalSessionDatabase(), otherDb = new LocalSessionDatabase();
const owned = new Map<string, Record<string, AttributeValue>>();
const start = Math.ceil(Date.now() / 1000) * 1000 + 86_400_000;
let now = start, counter = 0;
const c = preauthCrypto(start, () => new Date(now));
let repo: LocalPreauthenticationRepository, other: LocalPreauthenticationRepository;
function own(key: Record<string, AttributeValue>) { owned.set(key.PK!.S!, key); }
async function fixture(cookieHeader?: string) {
  const f = await preauthInput(c, `${prefix}${counter++}`, cookieHeader);
  const state = await c.locator.deriveOidcTransactionLocator(f.stateIdentifier);
  const slot = await c.locator.deriveOidcBrowserSlot(f.cookieHeader.split('=')[1]!);
  own(preauthKey('STATE', state)); own(preauthKey('SLOT', slot));
  own(preauthKey('VAULT', f.transactionRef)); own(oidcKey(f.transactionRef));
  return f;
}
async function raw(key: Record<string, AttributeValue>) {
  assert.ok(owned.has(key.PK!.S!));
  return (await db.send(new GetItemCommand({ TableName: SESSION_LOCAL_TABLE, Key: key, ConsistentRead: true }))).Item;
}
async function replace(item: Record<string, AttributeValue>) {
  assert.ok(owned.has(item.PK!.S!));
  await db.send(new PutItemCommand({ TableName: SESSION_LOCAL_TABLE, Item: item, ConditionExpression: 'attribute_exists(PK)' }));
}

describe('NP-003.7C.2H synthetic preauthentication', { concurrency: 1 }, () => {
  let ready = false;
  before(async () => {
    assert.equal(SESSION_LOCAL_ENDPOINT, 'http://127.0.0.1:8001');
    assert.equal(SESSION_LOCAL_TABLE, 'adr-cross-auth-local');
    repo = await LocalPreauthenticationRepository.connect(db, c.locator, c.cipher, c.key, c.config,
      'synthetic-epoch-integration', () => new Date(now));
    other = await LocalPreauthenticationRepository.connect(otherDb, c.locator, c.cipher, c.key, c.config,
      'synthetic-epoch-integration', () => new Date(now));
    ready = true;
  });
  after(async () => {
    try {
      if (ready) for (const [pk, key] of owned) {
        assert.equal(pk, key.PK!.S!);
        assert.ok(pk.startsWith(`OIDC_TX#${prefix}`) || pk.startsWith(`PREAUTH_VAULT#${prefix}`) ||
          /^PREAUTH_(STATE#AUTH_TX|SLOT#BROWSER)#v1#k0001#[0-9a-f]{64}$/.test(pk));
        // HMAC keys cannot carry the UUID prefix: exact per-run ownership and equality are required.
        await db.send(new DeleteItemCommand({ TableName: SESSION_LOCAL_TABLE, Key: key,
          ConditionExpression: 'attribute_not_exists(PK) OR PK = :owned', ExpressionAttributeValues: { ':owned': { S: pk } } }));
        assert.equal(await raw(key), undefined);
      }
    } finally { db.close(); otherDb.close(); }
  });

  test('encrypted PKCE persists, lookup is keyed, first authorized consume alone recovers', async () => {
    const f = await fixture();
    try {
      assert.equal((await repo.stageSynthetic(f)).attemptVersion, 1);
      assert.equal((await other.lookup(f.stateIdentifier, f.cookieHeader)).attemptVersion, 1);
      const vaultKey = preauthKey('VAULT', f.transactionRef), before = JSON.stringify(await raw(vaultKey));
      for (const value of [f.verifier.toString(), f.stateIdentifier, f.nonce, f.cookieHeader.split('=')[1]!]) assert.ok(!before.includes(value));
      const p = await other.consumeSynthetic(f.stateIdentifier, f.cookieHeader, f.operationId);
      try { assert.deepEqual(p, f.verifier); } finally { p.fill(0); }
      assert.ok(!JSON.stringify(await raw(vaultKey)).includes('ciphertext'));
      await assert.rejects(repo.consumeSynthetic(f.stateIdentifier, f.cookieHeader, f.operationId), { code: 'REJECTED' });
    } finally { f.verifier.fill(0); }
  });

  test('unknown and altered state, malformed cookies and incorrect browser reject', async () => {
    const f = await fixture(), wrong = await fixture();
    try {
      await repo.stageSynthetic(f);
      for (const [state, header] of [[wrong.stateIdentifier, f.cookieHeader], [f.stateIdentifier, wrong.cookieHeader],
        [f.stateIdentifier + '\r\n', f.cookieHeader], [f.stateIdentifier, f.cookieHeader + '; ' + f.cookieHeader]]) {
        await assert.rejects(repo.lookup(state, header), { code: 'REJECTED' });
      }
    } finally { f.verifier.fill(0); wrong.verifier.fill(0); }
  });

  test('ciphertext alteration or AAD context swap cannot release PKCE', async () => {
    const a = await fixture(), b = await fixture();
    try {
      await repo.stageSynthetic(a); await repo.stageSynthetic(b);
      const key = preauthKey('VAULT', a.transactionRef);
      const va = decodePreauth<PkceVault>('VAULT', a.transactionRef, (await raw(key))!, 'synthetic-epoch-integration');
      const vb = decodePreauth<PkceVault>('VAULT', b.transactionRef, (await raw(preauthKey('VAULT', b.transactionRef)))!, 'synthetic-epoch-integration');
      await replace(encodePreauth('VAULT', a.transactionRef, { ...va, envelope: vb.envelope }));
      await assert.rejects(repo.consumeSynthetic(a.stateIdentifier, a.cookieHeader, a.operationId), { code: 'REJECTED' });
      const ciphertext = Buffer.from(va.envelope!.ciphertext, 'base64url'); ciphertext[0] = ciphertext[0]! ^ 1;
      await replace(encodePreauth('VAULT', a.transactionRef, { ...va, envelope: { ...va.envelope!, ciphertext: ciphertext.toString('base64url') } }));
      await assert.rejects(repo.consumeSynthetic(a.stateIdentifier, a.cookieHeader, a.operationId), { code: 'REJECTED' });
    } finally { a.verifier.fill(0); b.verifier.fill(0); }
  });

  test('consecutive attempts replace prior transaction and remove its ciphertext atomically', async () => {
    const a = await fixture(), b = await fixture(a.cookieHeader);
    try {
      await repo.stageSynthetic(a); assert.equal((await other.stageSynthetic(b)).attemptVersion, 2);
      await assert.rejects(repo.consumeSynthetic(a.stateIdentifier, a.cookieHeader, a.operationId), { code: 'REJECTED' });
      assert.equal((await raw(oidcKey(a.transactionRef)))?.status?.S, 'failed');
      assert.ok(!JSON.stringify(await raw(preauthKey('VAULT', a.transactionRef))).includes('ciphertext'));
      const p = await repo.consumeSynthetic(b.stateIdentifier, b.cookieHeader, b.operationId); p.fill(0);
    } finally { a.verifier.fill(0); b.verifier.fill(0); }
  });

  test('simultaneous tabs cannot both install the same slot version', { timeout: 15_000 }, async () => {
    const a = await fixture(), b = await fixture(a.cookieHeader);
    const sendA = db.send.bind(db), sendB = otherDb.send.bind(otherDb);
    let arrivals = 0; let release!: () => void;
    const both = new Promise<void>(resolve => { release = resolve; });
    const gate = (send: typeof sendA) => async (command: any) => {
      if (command instanceof TransactWriteItemsCommand) { if (++arrivals === 2) release(); await both; }
      return send(command);
    };
    const sa = mock.method(db, 'send', gate(sendA)), sb = mock.method(otherDb, 'send', gate(sendB));
    try {
      const results = await Promise.allSettled([repo.stageSynthetic(a), other.stageSynthetic(b)]);
      assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
      const rejected = results.find(r => r.status === 'rejected'); assert.equal(rejected?.status === 'rejected' && rejected.reason.code, 'CONFLICT');
      const loser = results[0]!.status === 'rejected' ? a : b;
      assert.equal(await raw(oidcKey(loser.transactionRef)), undefined);
    } finally { sa.mock.restore(); sb.mock.restore(); a.verifier.fill(0); b.verifier.fill(0); }
  });

  test('two independent callbacks have exactly one verifier recipient', async () => {
    const f = await fixture();
    try {
      await repo.stageSynthetic(f);
      const results = await Promise.allSettled([repo, other].map(r => r.consumeSynthetic(f.stateIdentifier, f.cookieHeader, f.operationId)));
      assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
      for (const r of results) if (r.status === 'fulfilled') { assert.deepEqual(r.value, f.verifier); r.value.fill(0); }
      const rejected = results.find(r => r.status === 'rejected');
      assert.ok(rejected?.status === 'rejected' && ['CONFLICT', 'REJECTED'].includes(rejected.reason.code));
    } finally { f.verifier.fill(0); }
  });

  test('replacement and old callback race cannot restore the old pending state', async () => {
    const a = await fixture(), b = await fixture(a.cookieHeader);
    try {
      await repo.stageSynthetic(a);
      const results = await Promise.allSettled([repo.consumeSynthetic(a.stateIdentifier, a.cookieHeader, a.operationId), other.stageSynthetic(b)]);
      for (const r of results) if (r.status === 'fulfilled' && Buffer.isBuffer(r.value)) r.value.fill(0);
      assert.notEqual((await raw(oidcKey(a.transactionRef)))?.status?.S, 'pending');
      await assert.rejects(repo.consumeSynthetic(a.stateIdentifier, a.cookieHeader, a.operationId));
    } finally { a.verifier.fill(0); b.verifier.fill(0); }
  });

  test('lost consume response leaves only a receipt, no verifier retrieval on retry', async () => {
    const f = await fixture();
    try {
      await repo.stageSynthetic(f);
      const send = db.send.bind(db);
      const stub = mock.method(db, 'send', async command => {
        const result = await send(command);
        if (command instanceof TransactWriteItemsCommand) throw new Error('synthetic-private-lost-response');
        return result;
      });
      try { await assert.rejects(repo.consumeSynthetic(f.stateIdentifier, f.cookieHeader, f.operationId), { code: 'UNCERTAIN' }); }
      finally { stub.mock.restore(); }
      assert.deepEqual(await other.reconcileSynthetic(f.transactionRef, f.operationId), { outcome: 'consumed', version: 2 });
      await assert.rejects(repo.consumeSynthetic(f.stateIdentifier, f.cookieHeader, f.operationId), { code: 'REJECTED' });
    } finally { f.verifier.fill(0); }
  });

  test('unapplied timeout closes atomically and fences the captured delayed transaction', async () => {
    const f = await fixture();
    try {
      await repo.stageSynthetic(f);
      const send = db.send.bind(db); let delayed: TransactWriteItemsCommand | undefined;
      const stub = mock.method(db, 'send', async command => {
        if (command instanceof TransactWriteItemsCommand) { delayed = command; throw new Error('synthetic-timeout'); }
        return send(command);
      });
      try { await assert.rejects(repo.consumeSynthetic(f.stateIdentifier, f.cookieHeader, f.operationId), { code: 'UNCERTAIN' }); }
      finally { stub.mock.restore(); }
      assert.deepEqual(await other.reconcileSynthetic(f.transactionRef, f.operationId), { outcome: 'closed', version: 2 });
      assert.ok(delayed); await assert.rejects(send(delayed), { code: 'CONFLICT' });
      assert.ok(!JSON.stringify(await raw(preauthKey('VAULT', f.transactionRef))).includes('ciphertext'));
    } finally { f.verifier.fill(0); }
  });

  test('lost staging response is reconciled without repeating installation', async () => {
    const f = await fixture();
    try {
      const send = db.send.bind(db);
      const stub = mock.method(db, 'send', async command => {
        const r = await send(command); if (command instanceof TransactWriteItemsCommand) throw new Error('synthetic-lost-stage'); return r;
      });
      try { await assert.rejects(repo.stageSynthetic(f), { code: 'UNCERTAIN' }); }
      finally { stub.mock.restore(); }
      assert.deepEqual(await other.reconcileSynthetic(f.transactionRef, f.operationId), { outcome: 'closed', version: 2 });
      await assert.rejects(repo.stageSynthetic(f), { code: 'CONFLICT' });
    } finally { f.verifier.fill(0); }
  });

  test('expiry and retained tombstones reject callback independent of TTL deletion', async () => {
    const f = await fixture();
    try {
      await repo.stageSynthetic(f); const saved = now; now += 300_000;
      try {
        await assert.rejects(repo.consumeSynthetic(f.stateIdentifier, f.cookieHeader, f.operationId), { code: 'REJECTED' });
        await other.reconcileSynthetic(f.transactionRef, f.operationId);
        assert.equal((await raw(oidcKey(f.transactionRef)))?.status?.S, 'expired');
        assert.ok(!JSON.stringify(await raw(preauthKey('VAULT', f.transactionRef))).includes('ciphertext'));
      } finally { now = saved; }
    } finally { f.verifier.fill(0); }
  });

  test('corrupt entity and forged state proof reject without consuming or exposing secrets', async () => {
    const f = await fixture();
    try {
      await repo.stageSynthetic(f);
      const key = oidcKey(f.transactionRef), original = (await raw(key))!;
      const payload = JSON.parse(original.payload!.S!); payload.contract.stateMac = '0'.repeat(64);
      await replace({ ...original, payload: { S: JSON.stringify(payload) } });
      await assert.rejects(repo.consumeSynthetic(f.stateIdentifier, f.cookieHeader, f.operationId), { code: 'REJECTED' });
      await replace({ ...original, extra: { S: 'synthetic-private-extra' } });
      await assert.rejects(repo.lookup(f.stateIdentifier, f.cookieHeader), { code: 'INVALID_RECORD' });
    } finally { f.verifier.fill(0); }
  });

  test('partial restore of consumed 2G row cannot bypass closed vault and browser slot', async () => {
    const f = await fixture();
    try {
      await repo.stageSynthetic(f); const old = (await raw(oidcKey(f.transactionRef)))!;
      const p = await repo.consumeSynthetic(f.stateIdentifier, f.cookieHeader, f.operationId); p.fill(0);
      await replace(old);
      await assert.rejects(other.consumeSynthetic(f.stateIdentifier, f.cookieHeader, f.operationId), { code: 'REJECTED' });
    } finally { f.verifier.fill(0); }
  });

  test('changing trusted deployment epoch blocks old rows without migration', async () => {
    const f = await fixture();
    try {
      await repo.stageSynthetic(f);
      const next = await LocalPreauthenticationRepository.connect(otherDb, c.locator, c.cipher, c.key, c.config,
        'synthetic-epoch-after-restore', () => new Date(now));
      await assert.rejects(next.lookup(f.stateIdentifier, f.cookieHeader), { code: 'INVALID_RECORD' });
    } finally { f.verifier.fill(0); }
  });
});
