import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { DescribeTableCommand, DescribeTimeToLiveCommand, GetItemCommand, TransactWriteItemsCommand,
  type AttributeValue } from '@aws-sdk/client-dynamodb';
import { LocalAesGcm, LocalStorageLocator, LocalTestKeyring } from '../src/crypto/index.js';
import { LocalSessionDatabase, sessionLocalTableDefinition } from '../src/infrastructure/session-dynamodb-local.js';
import { SessionRepositoryError } from '../src/session/session-repository-error.js';
import { LocalPreauthenticationRepository } from '../src/preauthentication/repository.js';
import { decodePreauth, encodePreauth, preauthKey, type BrowserSlot } from '../src/preauthentication/model.js';
import { oidcKey } from '../src/oidc-local/transaction.js';
import { testTime, namespace, binding } from './crypto-fixtures.js';
import { preauthCrypto, preauthInput, preauthBinding } from './preauthentication-fixtures.js';

async function setup() {
  let now = testTime;
  const crypto = preauthCrypto(now, () => new Date(now));
  const db = new LocalSessionDatabase();
  const rows = new Map<string, Record<string, AttributeValue>>();
  let failRead = false, lose = false, drop = false;
  const key = (v: Record<string, AttributeValue>) => v.PK!.S!;
  const stub = mock.method(db, 'send', async command => {
    if (command instanceof DescribeTableCommand) return { Table: { ...sessionLocalTableDefinition, TableStatus: 'ACTIVE' } };
    if (command instanceof DescribeTimeToLiveCommand) return { TimeToLiveDescription: { AttributeName: 'ttl', TimeToLiveStatus: 'ENABLED' } };
    if (command instanceof GetItemCommand) {
      assert.equal(command.input.ConsistentRead, true);
      if (failRead) throw new Error('synthetic-private-read');
      return { Item: structuredClone(rows.get(key(command.input.Key!))) };
    }
    if (command instanceof TransactWriteItemsCommand) {
      if (drop) throw new Error('synthetic-private-timeout');
      const puts = command.input.TransactItems!.map(i => i.Put!);
      for (const p of puts) {
        const r = rows.get(key(p.Item!));
        if (p.ConditionExpression === 'attribute_not_exists(PK)' ? !!r : !r || r.payload?.S !== p.ExpressionAttributeValues?.[':old']?.S) {
          throw new SessionRepositoryError('CONFLICT');
        }
      }
      for (const p of puts) rows.set(key(p.Item!), structuredClone(p.Item!));
      if (lose) { lose = false; throw new Error('synthetic-private-lost-response'); }
      return {};
    }
    throw new Error('Unexpected command');
  });
  const repo = await LocalPreauthenticationRepository.connect(db, crypto.locator, crypto.cipher, crypto.key,
    crypto.config, 'synthetic-epoch-unit', () => new Date(now));
  return { crypto, db, rows, repo, setNow: (v: number) => { now = v; },
    failRead: () => { failRead = true; }, lose: () => { lose = true; }, drop: (v: boolean) => { drop = v; },
    close: () => { stub.mock.restore(); db.close(); } };
}

test('preauth: PKCE roundtrip uses independent purpose and preauth AAD without user/gym', async () => {
  const c = preauthCrypto(), b = await preauthBinding(c), clear = Buffer.from('synthetic-pkce-test');
  const envelope = await c.cipher.sealPreauthentication(clear, b);
  const opened = await c.cipher.openPreauthentication(envelope, b);
  try { assert.deepEqual(opened, clear); assert.ok(!JSON.stringify(envelope).includes(clear.toString())); }
  finally { opened.fill(0); clear.fill(0); }
  await assert.rejects(c.cipher.open(envelope, await binding(c.locator)));
});

test('preauth: every stable AAD field and ciphertext/tag manipulation rejects', async () => {
  const c = preauthCrypto(), b = await preauthBinding(c), clear = Buffer.from('synthetic-only');
  const e = await c.cipher.sealPreauthentication(clear, b); clear.fill(0);
  for (const patch of [{ epoch: 'synthetic-epoch-other' }, { attemptVersion: 2 }, { expiresAt: b.expiresAt + 1 },
    { transactionLocator: b.transactionLocator.slice(0, -1) + (b.transactionLocator.endsWith('0') ? '1' : '0') },
    { browserSlot: b.browserSlot.slice(0, -1) + (b.browserSlot.endsWith('0') ? '1' : '0') },
    { clientId: 'synthetic-other' }, { redirectUri: b.redirectUri + '/other' }, { purpose: 'session' },
    { schemaVersion: 2 }, { gymId: 'synthetic-gym' }]) {
    await assert.rejects(c.cipher.openPreauthentication(e, { ...b, ...patch } as never));
  }
  for (const field of ['ciphertext', 'tag', 'nonce'] as const) {
    const bytes = Buffer.from(e[field], 'base64url'); bytes[0] = bytes[0]! ^ 1;
    await assert.rejects(c.cipher.openPreauthentication({ ...e, [field]: bytes.toString('base64url') }, b));
  }
});

test('preauth: missing PKCE key never falls back to session key or plaintext', async () => {
  const c = preauthCrypto(), b = await preauthBinding(c);
  const ring = new LocalTestKeyring({ mode: 'local-test', entries: c.entries.filter(e => e.purpose !== 'pkce-envelope') });
  const cipher = new LocalAesGcm(ring, namespace, () => new Date(testTime));
  await assert.rejects(cipher.sealPreauthentication(Buffer.from('synthetic'), b), { code: 'KEY_UNAVAILABLE' });
  const e = await c.cipher.sealPreauthentication(Buffer.from('synthetic'), b);
  await assert.rejects(cipher.openPreauthentication(e, b), { code: 'KEY_UNAVAILABLE' });
});

test('preauth: state and browser lookups have independent keyed purposes and bounded formats', async () => {
  const c = preauthCrypto(), input = await preauthInput(c), id = input.stateIdentifier;
  const state = await c.locator.deriveOidcTransactionLocator(id), slot = await c.locator.deriveOidcBrowserSlot(id);
  assert.match(state, /^AUTH_TX#v1#k0001#[0-9a-f]{64}$/); assert.match(slot, /^BROWSER#v1#k0001#[0-9a-f]{64}$/);
  assert.notEqual(state.split('#').at(-1), slot.split('#').at(-1));
  assert.ok(!state.includes(id));
  for (const bad of ['synthetic-state', 'tx1.k9999.' + 'A'.repeat(43), id + '\r\n', 'STATE#arbitrary']) {
    await assert.rejects(c.locator.deriveOidcTransactionLocator(bad));
  }
  const ring = new LocalTestKeyring({ mode: 'local-test', entries: c.entries.filter(e => e.purpose !== 'oidc-browser-slot') });
  await assert.rejects(new LocalStorageLocator(ring, namespace, () => new Date(testTime)).deriveOidcBrowserSlot(id));
  input.verifier.fill(0);
});

test('preauth: initial consume returns verifier once, atomically removes envelope, never reconciles material', async () => {
  const s = await setup(); const f = await preauthInput(s.crypto);
  try {
    await s.repo.stageSynthetic(f);
    const raw = JSON.stringify([...s.rows.values()]);
    for (const secret of [f.stateIdentifier, f.nonce, f.verifier.toString(), f.cookieHeader.split('=')[1]!]) assert.ok(!raw.includes(secret));
    const recovered = await s.repo.consumeSynthetic(f.stateIdentifier, f.cookieHeader, f.operationId);
    try { assert.deepEqual(recovered, f.verifier); } finally { recovered.fill(0); }
    await assert.rejects(s.repo.consumeSynthetic(f.stateIdentifier, f.cookieHeader, f.operationId), { code: 'REJECTED' });
    assert.deepEqual(await s.repo.reconcileSynthetic(f.transactionRef, f.operationId), { outcome: 'consumed', version: 2 });
    assert.ok(!JSON.stringify([...s.rows.values()]).includes('ciphertext'));
  } finally { f.verifier.fill(0); s.close(); }
});

test('preauth: substituted attempt cannot lookup or consume after authoritative slot advances', async () => {
  const s = await setup(); const a = await preauthInput(s.crypto), b = await preauthInput(s.crypto, undefined, a.cookieHeader);
  try {
    assert.equal((await s.repo.stageSynthetic(a)).attemptVersion, 1);
    assert.equal((await s.repo.stageSynthetic(b)).attemptVersion, 2);
    await assert.rejects(s.repo.lookup(a.stateIdentifier, a.cookieHeader), { code: 'REJECTED' });
    const recovered = await s.repo.consumeSynthetic(b.stateIdentifier, b.cookieHeader, b.operationId); recovered.fill(0);
    assert.deepEqual(await s.repo.reconcileSynthetic(a.transactionRef, a.operationId), { outcome: 'closed', version: 2 });
  } finally { a.verifier.fill(0); b.verifier.fill(0); s.close(); }
});

test('preauth: malformed, nonexistent, altered state and wrong browser fail before disclosure', async () => {
  const s = await setup(); const a = await preauthInput(s.crypto), b = await preauthInput(s.crypto);
  try {
    await s.repo.stageSynthetic(a);
    for (const state of ['invalid', b.stateIdentifier, a.stateIdentifier.slice(0, -1) + '!']) {
      await assert.rejects(s.repo.lookup(state, a.cookieHeader), { code: 'REJECTED' });
    }
    for (const header of [undefined, b.cookieHeader, a.cookieHeader + '; ' + a.cookieHeader, '__Host-adr_session=invalid']) {
      await assert.rejects(s.repo.lookup(a.stateIdentifier, header), { code: 'REJECTED' });
    }
    await assert.rejects(s.repo.stageSynthetic({ ...a, verifier: Buffer.from('bad') }), { code: 'INVALID_INPUT' });
  } finally { a.verifier.fill(0); b.verifier.fill(0); s.close(); }
});

test('preauth: expired material is never recovered, closure retains only metadata', async () => {
  const s = await setup(), f = await preauthInput(s.crypto);
  try {
    await s.repo.stageSynthetic(f); s.setNow(testTime + 300_000);
    await assert.rejects(s.repo.consumeSynthetic(f.stateIdentifier, f.cookieHeader, f.operationId), { code: 'REJECTED' });
    assert.deepEqual(await s.repo.reconcileSynthetic(f.transactionRef, f.operationId), { outcome: 'closed', version: 2 });
    assert.ok(!JSON.stringify([...s.rows.values()]).includes('ciphertext'));
    s.setNow(testTime + 300_000 + 86_400_000);
    assert.deepEqual(await s.repo.reconcileSynthetic(f.transactionRef, f.operationId), { outcome: 'restart-required' });
  } finally { f.verifier.fill(0); s.close(); }
});

test('preauth: applied response loss cannot return verifier on retry or reconciliation', async () => {
  const s = await setup(), f = await preauthInput(s.crypto);
  try {
    await s.repo.stageSynthetic(f); s.lose();
    await assert.rejects(s.repo.consumeSynthetic(f.stateIdentifier, f.cookieHeader, f.operationId), { code: 'UNCERTAIN' });
    assert.deepEqual(await s.repo.reconcileSynthetic(f.transactionRef, f.operationId), { outcome: 'consumed', version: 2 });
    await assert.rejects(s.repo.consumeSynthetic(f.stateIdentifier, f.cookieHeader, f.operationId), { code: 'REJECTED' });
  } finally { f.verifier.fill(0); s.close(); }
});

test('preauth: unapplied timeout and lost staging response close conservatively', async () => {
  const s = await setup(), f = await preauthInput(s.crypto);
  try {
    s.lose(); await assert.rejects(s.repo.stageSynthetic(f), { code: 'UNCERTAIN' });
    s.drop(true); await assert.rejects(s.repo.consumeSynthetic(f.stateIdentifier, f.cookieHeader, f.operationId), { code: 'UNCERTAIN' });
    s.drop(false); assert.deepEqual(await s.repo.reconcileSynthetic(f.transactionRef, f.operationId), { outcome: 'closed', version: 2 });
    await assert.rejects(s.repo.consumeSynthetic(f.stateIdentifier, f.cookieHeader, f.operationId), { code: 'REJECTED' });
  } finally { f.verifier.fill(0); s.close(); }
});

test('preauth: corrupt records, storage failures and native errors omit secrets and logs', async t => {
  const s = await setup(), f = await preauthInput(s.crypto), logs: unknown[] = [];
  for (const method of ['log', 'warn', 'error'] as const) t.mock.method(console, method, (...v) => { logs.push(v); });
  try {
    await s.repo.stageSynthetic(f);
    const state = await s.crypto.locator.deriveOidcTransactionLocator(f.stateIdentifier);
    const k = preauthKey('STATE', state).PK!.S!, item = s.rows.get(k)!;
    s.rows.set(k, { ...item, unexpected: { S: 'synthetic-private-value' } });
    await assert.rejects(s.repo.lookup(f.stateIdentifier, f.cookieHeader), { code: 'INVALID_RECORD' });
    s.failRead();
    await assert.rejects(s.repo.lookup(f.stateIdentifier, f.cookieHeader), (e: any) => {
      assert.equal(e.code, 'STORAGE_UNAVAILABLE');
      assert.ok(!`${e.stack} ${JSON.stringify(e)}`.includes('synthetic-private')); assert.equal('cause' in e, false); return true;
    });
    assert.deepEqual(logs, []);
  } finally { f.verifier.fill(0); s.close(); }
});

test('preauth: partial restore of consumed 2G record is blocked by vault and slot authorities', async () => {
  const s = await setup(), f = await preauthInput(s.crypto);
  try {
    await s.repo.stageSynthetic(f);
    const key = oidcKey(f.transactionRef).PK!.S!, snapshot = structuredClone(s.rows.get(key)!);
    const p = await s.repo.consumeSynthetic(f.stateIdentifier, f.cookieHeader, f.operationId); p.fill(0);
    s.rows.set(key, snapshot);
    await assert.rejects(s.repo.consumeSynthetic(f.stateIdentifier, f.cookieHeader, f.operationId), { code: 'REJECTED' });
  } finally { f.verifier.fill(0); s.close(); }
});

test('preauth: deployment epoch mismatch rejects restored records; mapper refuses user/gym authority', async () => {
  const s = await setup(), f = await preauthInput(s.crypto);
  try {
    await s.repo.stageSynthetic(f);
    const other = await LocalPreauthenticationRepository.connect(s.db, s.crypto.locator, s.crypto.cipher, s.crypto.key,
      s.crypto.config, 'synthetic-epoch-next', () => new Date(testTime));
    await assert.rejects(other.lookup(f.stateIdentifier, f.cookieHeader), { code: 'INVALID_RECORD' });
    const slotId = await s.crypto.locator.deriveOidcBrowserSlot(f.cookieHeader.split('=')[1]!);
    const raw = s.rows.get(preauthKey('SLOT', slotId).PK!.S!)!;
    const slot = decodePreauth<BrowserSlot>('SLOT', slotId, raw, 'synthetic-epoch-unit');
    assert.throws(() => encodePreauth('SLOT', slotId, { ...slot, gymId: 'synthetic-gym' } as never), { code: 'INVALID_RECORD' });
  } finally { f.verifier.fill(0); s.close(); }
});

test('preauth: absent uncertain staging restarts; partial restore cannot produce a false terminal receipt', async () => {
  const s = await setup(), f = await preauthInput(s.crypto);
  try {
    assert.deepEqual(await s.repo.reconcileSynthetic(f.transactionRef, f.operationId), { outcome: 'restart-required' });
    await s.repo.stageSynthetic(f);
    const key = oidcKey(f.transactionRef).PK!.S!, snapshot = structuredClone(s.rows.get(key)!);
    const recovered = await s.repo.consumeSynthetic(f.stateIdentifier, f.cookieHeader, f.operationId); recovered.fill(0);
    s.rows.set(key, snapshot);
    await assert.rejects(s.repo.reconcileSynthetic(f.transactionRef, f.operationId), { code: 'REJECTED' });
  } finally { f.verifier.fill(0); s.close(); }
});

test('preauth: expiry of the PKCE key and unavailable storage fail closed without releasing material', async () => {
  const s = await setup(), f = await preauthInput(s.crypto);
  try {
    await s.repo.stageSynthetic(f);
    const ring = new LocalTestKeyring({ mode: 'local-test', entries: s.crypto.entries.map(e =>
      e.purpose === 'pkce-envelope' ? { purpose: e.purpose, keyId: e.keyId, state: 'revoked' as const } : e) });
    const cipher = new LocalAesGcm(ring, namespace, () => new Date(testTime));
    const other = await LocalPreauthenticationRepository.connect(s.db, s.crypto.locator, cipher, s.crypto.key,
      s.crypto.config, 'synthetic-epoch-unit', () => new Date(testTime));
    await assert.rejects(other.consumeSynthetic(f.stateIdentifier, f.cookieHeader, f.operationId), { code: 'REJECTED' });
    assert.equal((await s.repo.lookup(f.stateIdentifier, f.cookieHeader)).attemptVersion, 1);
    s.drop(true);
    await assert.rejects(s.repo.reconcileSynthetic(f.transactionRef, f.operationId), { code: 'UNCERTAIN' });
  } finally { f.verifier.fill(0); s.close(); }
});
