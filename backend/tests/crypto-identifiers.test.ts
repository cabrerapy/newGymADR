import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { inspect } from 'node:util';
import { test } from 'node:test';
import {
  CryptoBoundaryError, LocalStorageLocator, LocalTestKeyring, parseIdentifier,
  type KeyLease, type KeyProvider, type LocalKeyEntry,
} from '../src/crypto/index.js';
import { encodeDomain } from '../src/crypto/encoding.js';
import { entries, fixture, namespace, testTime } from './crypto-fixtures.js';

test('crypto: 256-bit identifiers are distinct and canonical with separate session/OIDC formats', async () => {
  const { locator } = fixture();
  const sessions = await Promise.all(Array.from({ length: 128 }, () => locator.generateSessionIdentifier()));
  const transactions = await Promise.all(Array.from({ length: 128 }, () => locator.generateOidcTransactionIdentifier()));
  assert.equal(new Set([...sessions, ...transactions]).size, 256);
  for (const [kind, values, prefix] of [
    ['session', sessions, 'v1'], ['oidc-transaction', transactions, 'tx1'],
  ] as const) for (const value of values) {
    assert.equal(value.length, prefix.length + 1 + 5 + 1 + 43);
    const parsed = parseIdentifier(value, kind);
    assert.equal(parsed.randomBytes.length, 32);
    assert.equal(parsed.randomBytes.toString('base64url'), value.split('.')[2]);
    parsed.randomBytes.fill(0);
  }
  assert.throws(() => parseIdentifier(sessions[0], 'oidc-transaction'), { code: 'INVALID_INPUT' });
  assert.throws(() => parseIdentifier(transactions[0], 'session'), { code: 'INVALID_INPUT' });
});

test('crypto: rejects malformed, oversized and noncanonical identifiers', async () => {
  const { locator } = fixture();
  const valid = await locator.generateSessionIdentifier();
  const parts = valid.split('.');
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const random = parts[2]!;
  // Change unused low bits in the final base64url character: same decoded bytes, noncanonical text.
  const noncanonical = random.slice(0, -1) + alphabet[alphabet.indexOf(random.at(-1)!) + 1];
  for (const value of [
    undefined, null, 42, '', 'synthetic-session', `${valid}=`, ` ${valid}`, `${valid}\n`,
    valid.replace('v1.', 'v2.'), valid.replace('k0001', '../secret'), valid.replace('.', '%2E'),
    `${valid}.extra`, `v1.k0001.${noncanonical}`, `v1.k0001.${'A'.repeat(42)}`, 'A'.repeat(100_000),
  ]) assert.throws(() => parseIdentifier(value, 'session'), { code: 'INVALID_INPUT' });
});

test('crypto: canonical HMAC matches independently framed protocol input and does not expose SID', async () => {
  const material = entries();
  const { locator } = fixture(material);
  const id = await locator.generateSessionIdentifier();
  const storage = await locator.deriveSessionLocator(id);
  const parsed = parseIdentifier(id, 'session');
  const key = material.find((entry) => entry.purpose === 'session-lookup') as KeyLease;
  const parts = ['ADR-CROSS-TLV1', 'adr-cross', 'local-test', 'session-lookup', '1', 'k0001']
    .map((part) => Buffer.from(part));
  parts.push(parsed.randomBytes);
  const framed = Buffer.concat(parts.map((part) => {
    const result = Buffer.alloc(4 + part.length);
    result.writeUInt32BE(part.length);
    part.copy(result, 4);
    return result;
  }));
  try {
    const expected = crypto.createHmac('sha256', key.key).update(framed).digest('hex');
    assert.equal(storage, `SESSION#v1#k0001#${expected}`);
    assert.equal(await locator.deriveSessionLocator(id), storage);
    assert.equal(await locator.verifySessionLocator(id, storage), true);
    assert.equal(storage.includes(id.split('.')[2]!), false);
    const changed = storage.slice(0, -1) + (storage.endsWith('0') ? '1' : '0');
    assert.equal(await locator.verifySessionLocator(id, changed), false);
  } finally { framed.fill(0); parsed.randomBytes.fill(0); }
});

test('crypto: purposes and key versions separate locators; wrong key cannot verify', async () => {
  const first = fixture();
  const second = fixture();
  const versioned = fixture(entries('k0002'));
  const id = await first.locator.generateSessionIdentifier();
  const storage = await first.locator.deriveSessionLocator(id);
  assert.equal(await second.locator.verifySessionLocator(id, storage), false);
  const oidcId = id.replace('v1.', 'tx1.');
  const oidc = await first.locator.deriveOidcTransactionLocator(oidcId);
  assert.notEqual(oidc.split('#')[3], storage.split('#')[3]);
  assert.equal(await first.locator.verifyOidcTransactionLocator(oidcId, oidc), true);
  const other = await versioned.locator.deriveSessionLocator(id.replace('k0001', 'k0002'));
  assert.match(other, /^SESSION#v1#k0002#[0-9a-f]{64}$/);
  assert.notEqual(other.split('#')[3], storage.split('#')[3]);
});

test('crypto: canonical framing distinguishes ambiguous concatenations', () => {
  assert.equal(encodeDomain(['ab', 'c']).equals(encodeDomain(['a', 'bc'])), false);
});

test('crypto: old authorized keys verify only within their explicit window; emission uses active kid', async () => {
  const old = entries();
  const first = fixture(old);
  const id = await first.locator.generateSessionIdentifier();
  const storage = await first.locator.deriveSessionLocator(id);
  let now = testTime;
  const rotated = fixture([
    ...old.map((entry) => ({ ...entry, state: 'read-only' as const })), ...entries('k0002'),
  ], () => new Date(now));
  assert.match(await rotated.locator.generateSessionIdentifier(), /^v1\.k0002\./);
  assert.equal(await rotated.locator.verifySessionLocator(id, storage), true);
  now = testTime + 60_000;
  await assert.rejects(rotated.locator.deriveSessionLocator(id), { code: 'KEY_NOT_ALLOWED' });
});

for (const state of ['revoked', 'unavailable'] as const) {
  test(`crypto: ${state} and absent keys never fall back to another key`, async () => {
    const first = fixture();
    const id = await first.locator.generateSessionIdentifier();
    const target = fixture([{ purpose: 'session-lookup', keyId: 'k0001', state }, ...entries('k0002')]);
    await assert.rejects(target.locator.deriveSessionLocator(id),
      { code: state === 'revoked' ? 'KEY_NOT_ALLOWED' : 'KEY_UNAVAILABLE' });
    await assert.rejects(target.locator.deriveSessionLocator(id.replace('k0001', 'k9999')),
      { code: 'KEY_UNAVAILABLE' });
  });
}

test('crypto: keyring rejects duplicate, reused, malformed and non-256-bit key material', () => {
  const original = entries()[0]!;
  const active = original as KeyLease;
  const invalid: readonly LocalKeyEntry[][] = [
    [original, original],
    [original, { ...active, purpose: 'oidc-lookup' }],
    [original, { ...active, keyId: 'k0002', key: crypto.generateKeySync('hmac', { length: 256 }) }],
    [{ ...active, key: crypto.generateKeySync('hmac', { length: 128 }) }],
    [{ ...active, key: undefined } as unknown as LocalKeyEntry],
    [{ ...active, validUntil: active.validFrom }],
  ];
  for (const config of invalid) assert.throws(() => fixture(config), { code: 'INVALID_KEY' });
  assert.throws(() => fixture([{ ...active, keyId: 'arn:untrusted' }]), { code: 'INVALID_INPUT' });
  assert.throws(() => new LocalTestKeyring({ mode: 'production', entries: [] } as never), { code: 'LOCAL_ONLY' });
});

test('crypto: read-only key cannot issue, and clocks/windows fail closed', async () => {
  const old = entries().map((entry) => ({ ...entry, state: 'read-only' as const }));
  await assert.rejects(fixture(old).locator.generateSessionIdentifier(), { code: 'KEY_UNAVAILABLE' });
  await assert.rejects(fixture(entries(), () => new Date(testTime - 2_000)).locator.generateSessionIdentifier(),
    { code: 'KEY_NOT_ALLOWED' });
  await assert.rejects(fixture(entries(), () => new Date(NaN)).locator.generateSessionIdentifier(),
    { code: 'INVALID_CONTEXT' });
});

test('crypto: external provider cannot choose a different kid, purpose or read-only emission key', async () => {
  const { keyring } = fixture();
  const lease = await keyring.getActiveKey('session-lookup', testTime);
  const id = await fixture().locator.generateSessionIdentifier();
  for (const patch of [
    { purpose: 'token-envelope' }, { keyId: 'k0002' }, { state: 'revoked' }, { key: undefined },
  ]) {
    const provider: KeyProvider = { scope: 'local-test',
      getActiveKey: async () => ({ ...lease, ...patch } as KeyLease),
      getReadKey: async () => ({ ...lease, ...patch } as KeyLease) };
    await assert.rejects(new LocalStorageLocator(provider, namespace, () => new Date(testTime)).deriveSessionLocator(id));
  }
  const provider: KeyProvider = { scope: 'local-test',
    getActiveKey: async () => ({ ...lease, state: 'read-only' }), getReadKey: async () => lease };
  await assert.rejects(new LocalStorageLocator(provider, namespace, () => new Date(testTime)).generateSessionIdentifier(),
    { code: 'KEY_NOT_ALLOWED' });
});

test('crypto: provider is explicit and keyring serialization does not include material', () => {
  const config = entries();
  const { keyring } = fixture(config);
  const secret = (config[0] as KeyLease).key.export();
  try {
    for (const serialized of [JSON.stringify(keyring), inspect(keyring), inspect(keyring, { customInspect: false })]) {
      assert.equal(serialized.includes(secret.toString('hex')), false);
      assert.equal(serialized.includes(secret.toString('base64')), false);
    }
    assert.throws(() => new LocalStorageLocator(undefined as never, namespace), { code: 'LOCAL_ONLY' });
    assert.throws(() => new LocalStorageLocator(keyring, { ...namespace, environment: 'production' } as never),
      { code: 'LOCAL_ONLY' });
  } finally { secret.fill(0); }
});

test('crypto: validity is rechecked after an asynchronous provider resolves', async () => {
  const { keyring } = fixture();
  let now = testTime;
  const lease = await keyring.getActiveKey('session-lookup', now);
  const provider: KeyProvider = { scope: 'local-test',
    getActiveKey: async () => { now = lease.validUntil; return lease; }, getReadKey: async () => lease };
  await assert.rejects(new LocalStorageLocator(provider, namespace, () => new Date(now)).generateSessionIdentifier(),
    { code: 'KEY_NOT_ALLOWED' });
});

test('crypto: native key-export errors are sanitized during keyring construction', () => {
  const config = entries();
  const key = config[0]!.key;
  Object.defineProperty(key, 'export', { value: () => { throw new Error('synthetic-private-export-error'); } });
  assert.throws(() => fixture(config), (error: Error) => {
    assert.equal((error as Error & { code: string }).code, 'CRYPTO_FAILURE');
    assert.equal(`${error.stack}`.includes('synthetic-private-export-error'), false);
    return true;
  });
});

test('crypto: RNG/native/provider failures have generic errors and no logs', async (context) => {
  const { locator } = fixture();
  const marker = `synthetic-private-${crypto.randomBytes(8).toString('hex')}`;
  const logs: unknown[] = [];
  for (const method of ['log', 'warn', 'error'] as const) context.mock.method(console, method, (...args) => { logs.push(args); });
  context.mock.method(crypto, 'randomBytes', () => { throw new Error(marker); });
  await assert.rejects(locator.generateSessionIdentifier(), (error: Error) => {
    assert.equal((error as Error & { code: string }).code, 'CRYPTO_FAILURE');
    assert.equal('cause' in error, false);
    assert.equal(`${error.stack} ${JSON.stringify(error)}`.includes(marker), false);
    return true;
  });
  assert.deepEqual(logs, []);
});

test('crypto: typed provider errors are rebuilt without contaminated messages or extra fields', async () => {
  const marker = `synthetic-sensitive-${crypto.randomBytes(8).toString('hex')}`;
  const source = new CryptoBoundaryError('KEY_UNAVAILABLE');
  Object.assign(source, { message: marker, stack: marker, cause: new Error(marker), sensitive: marker });
  const provider: KeyProvider = { scope: 'local-test',
    getActiveKey: async () => { throw source; }, getReadKey: async () => { throw source; } };
  await assert.rejects(new LocalStorageLocator(provider, namespace).generateSessionIdentifier(), (error: Error) => {
    assert.notEqual(error, source);
    assert.equal((error as CryptoBoundaryError).code, 'KEY_UNAVAILABLE');
    assert.equal('cause' in error, false);
    assert.equal(`${error.stack} ${JSON.stringify(error)}`.includes(marker), false);
    return true;
  });
  assert.equal(new CryptoBoundaryError(marker as never).code, 'CRYPTO_FAILURE');
});
