import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { test } from 'node:test';
import {
  LocalAesGcm, LocalStorageLocator, MAX_LOCAL_NONCES_PER_KEY, MAX_LOCAL_PLAINTEXT_BYTES,
  type KeyLease, type KeyProvider,
} from '../src/crypto/index.js';
import { binding, entries, fixture, namespace, payload, testTime } from './crypto-fixtures.js';

function flip(value: string): string {
  const bytes = Buffer.from(value, 'base64url');
  bytes[0] = bytes[0]! ^ 1;
  return bytes.toString('base64url');
}

test('crypto: AES-256-GCM roundtrip uses a versioned 96-bit nonce and 128-bit tag', async () => {
  const { cipher, locator } = fixture();
  const context = await binding(locator);
  const plaintext = payload();
  try {
    const envelope = await cipher.seal(plaintext, context);
    assert.equal(envelope.version, 1);
    assert.equal(envelope.algorithm, 'AES-256-GCM');
    assert.equal(envelope.aadVersion, 1);
    assert.equal(envelope.keyId, 'k0001');
    assert.equal(Buffer.from(envelope.nonce, 'base64url').length, 12);
    assert.equal(Buffer.from(envelope.tag, 'base64url').length, 16);
    assert.equal(JSON.stringify(envelope).includes(plaintext.toString('utf8')), false);
    const opened = await cipher.open(JSON.parse(JSON.stringify(envelope)), context);
    try { assert.deepEqual(opened, plaintext); } finally { opened.fill(0); }
    assert.equal(plaintext.toString('utf8').startsWith('synthetic-private-payload-'), true);
    const second = await cipher.seal(plaintext, context);
    assert.notEqual(second.nonce, envelope.nonce);
    assert.notEqual(second.ciphertext, envelope.ciphertext);
  } finally { plaintext.fill(0); }
});

for (const field of ['ciphertext', 'nonce', 'tag'] as const) {
  test(`crypto: altered ${field} cannot release plaintext`, async () => {
    const { cipher, locator } = fixture();
    const context = await binding(locator);
    const plaintext = payload();
    try {
      const envelope = await cipher.seal(plaintext, context);
      await assert.rejects(cipher.open({ ...envelope, [field]: flip(envelope[field]) }, context),
        { code: 'CRYPTO_FAILURE' });
    } finally { plaintext.fill(0); }
  });
}

test('crypto: every session AAD binding rejects cross-user/gym/session/version/deadline swaps', async () => {
  const { cipher, locator } = fixture();
  const context = await binding(locator);
  const other = await binding(locator);
  const plaintext = payload();
  try {
    const envelope = await cipher.seal(plaintext, context);
    for (const patch of [
      { applicationUserId: 'synthetic-other-user' }, { gymId: 'synthetic-other-gym' },
      { issuer: 'synthetic-other-issuer' }, { clientId: 'synthetic-other-client' },
      { sessionLocator: other.sessionLocator }, { csrfVersion: 4 }, { tokenSetVersion: 2 },
      { absoluteExpiresAt: new Date(context.absoluteExpiresAt.getTime() + 1) },
    ]) await assert.rejects(cipher.open(envelope, { ...context, ...patch }), { code: 'CRYPTO_FAILURE' });
  } finally { plaintext.fill(0); }
});

test('crypto: schema-1 synthetic sessions and malformed contexts cannot be reinterpreted', async () => {
  const { cipher, locator } = fixture();
  const context = await binding(locator);
  const plaintext = payload();
  try {
    for (const patch of [
      { schemaVersion: 1 }, { sessionLocator: 'synthetic-session' }, { csrfVersion: 0 },
      { tokenSetVersion: NaN }, { absoluteExpiresAt: new Date(NaN) },
      { gymId: '' }, { gymId: '\u0000' }, { gymId: '\ud800' }, { clientId: 'x'.repeat(257) },
      { unexpected: 'field' },
    ]) await assert.rejects(cipher.seal(plaintext, { ...context, ...patch } as never), { code: 'INVALID_CONTEXT' });
  } finally { plaintext.fill(0); }
});

test('crypto: malformed envelopes and unknown versions/algorithms are rejected before decrypt', async () => {
  const { cipher, locator } = fixture();
  const context = await binding(locator);
  const plaintext = payload();
  try {
    const envelope = await cipher.seal(plaintext, context);
    for (const value of [
      null, [], 'serialized-but-not-parsed', {}, { ...envelope, version: 2 },
      { ...envelope, aadVersion: 2 }, { ...envelope, algorithm: 'aes-256-cbc' },
      { ...envelope, keyId: 'arn:untrusted' }, { ...envelope, nonce: 'short' },
      { ...envelope, tag: envelope.tag + '=' }, { ...envelope, ciphertext: 'not valid' },
      { ...envelope, ciphertext: 'A'.repeat(40_000) }, { ...envelope, unexpected: 'field' },
      Object.assign(Object.create({ inherited: true }), envelope),
    ]) await assert.rejects(cipher.open(value, context), { code: 'INVALID_ENVELOPE' });
    const getter = { ...envelope };
    Object.defineProperty(getter, 'nonce', { get() { throw new Error('synthetic-sensitive-getter'); } });
    await assert.rejects(cipher.open(getter, context), { code: 'INVALID_ENVELOPE' });
  } finally { plaintext.fill(0); }
});

test('crypto: plaintext limits and empty authenticated messages have defined behavior', async () => {
  const { cipher, locator } = fixture();
  const context = await binding(locator);
  await assert.rejects(cipher.seal('not-a-buffer' as never, context), { code: 'INVALID_INPUT' });
  await assert.rejects(cipher.seal(Buffer.alloc(MAX_LOCAL_PLAINTEXT_BYTES + 1), context), { code: 'INVALID_INPUT' });
  const empty = await cipher.seal(Buffer.alloc(0), context);
  assert.equal((await cipher.open(empty, context)).length, 0);
});

test('crypto: wrong AES key and missing/revoked/expired key versions never decrypt', async () => {
  const first = fixture();
  const context = await binding(first.locator);
  const plaintext = payload();
  try {
    const envelope = await first.cipher.seal(plaintext, context);
    await assert.rejects(fixture().cipher.open(envelope, context), { code: 'CRYPTO_FAILURE' });
    for (const state of ['revoked', 'unavailable'] as const) {
      const target = fixture([{ purpose: 'token-envelope', keyId: 'k0001', state }]);
      await assert.rejects(target.cipher.open(envelope, context),
        { code: state === 'revoked' ? 'KEY_NOT_ALLOWED' : 'KEY_UNAVAILABLE' });
    }
    await assert.rejects(first.cipher.open({ ...envelope, keyId: 'k9999' }, context), { code: 'KEY_UNAVAILABLE' });
  } finally { plaintext.fill(0); }
});

test('crypto: rotation decrypts with a permitted previous key but always seals with active version', async () => {
  const old = entries();
  const first = fixture(old);
  const context = await binding(first.locator);
  const plaintext = payload();
  let now = testTime;
  try {
    const original = await first.cipher.seal(plaintext, context);
    const target = fixture([
      ...old.map((entry) => ({ ...entry, state: 'read-only' as const })), ...entries('k0002'),
    ], () => new Date(now));
    const result = await target.cipher.open(original, context);
    try { assert.deepEqual(result, plaintext); } finally { result.fill(0); }
    assert.equal((await target.cipher.seal(plaintext, context)).keyId, 'k0002');
    now += 60_000;
    await assert.rejects(target.cipher.open(original, context), { code: 'KEY_NOT_ALLOWED' });
  } finally { plaintext.fill(0); }
});

test('crypto: repeated nonces are detected and never reused by one local instance', async (context) => {
  const { cipher, locator } = fixture();
  const aad = await binding(locator);
  const repeated = crypto.randomBytes(12);
  const plaintext = payload();
  context.mock.method(crypto, 'randomBytes', () => Buffer.from(repeated));
  try {
    const original = await cipher.seal(plaintext, aad);
    await assert.rejects(cipher.seal(plaintext, aad), { code: 'CRYPTO_FAILURE' });
    const opened = await cipher.open(original, aad);
    opened.fill(0);
  } finally { plaintext.fill(0); repeated.fill(0); }
});

test('crypto: local nonce registry has a strict per-key operation limit', async () => {
  const { cipher, locator } = fixture();
  const aad = await binding(locator);
  for (let index = 0; index < MAX_LOCAL_NONCES_PER_KEY; index++) await cipher.seal(Buffer.alloc(0), aad);
  await assert.rejects(cipher.seal(Buffer.alloc(0), aad), { code: 'NONCE_LIMIT' });
});

test('crypto: caller mutation during an awaited key lookup cannot change plaintext or AAD', async () => {
  const { cipher, locator } = fixture();
  const aad = await binding(locator);
  const originalBinding = { ...aad, absoluteExpiresAt: new Date(aad.absoluteExpiresAt) };
  const plaintext = payload();
  const expected = Buffer.from(plaintext);
  try {
    const promise = cipher.seal(plaintext, aad);
    plaintext.fill(0);
    (aad as { gymId: string }).gymId = 'synthetic-changed-after-call';
    const envelope = await promise;
    const result = await cipher.open(envelope, originalBinding);
    try { assert.deepEqual(result, expected); } finally { result.fill(0); }
  } finally { plaintext.fill(0); expected.fill(0); }
});

test('crypto: native encryption/provider errors omit plaintext, keys, causes and logs', async (context) => {
  const config = entries();
  const { cipher, locator } = fixture(config);
  const aad = await binding(locator);
  const plaintext = payload();
  const key = (config.find((entry) => entry.purpose === 'token-envelope') as KeyLease).key.export();
  const marker = `${plaintext.toString('utf8')} ${key.toString('hex')}`;
  const logs: unknown[] = [];
  for (const method of ['log', 'warn', 'error'] as const) context.mock.method(console, method, (...args) => { logs.push(args); });
  const check = (error: Error) => {
    assert.equal((error as Error & { code: string }).code, 'CRYPTO_FAILURE');
    assert.equal('cause' in error, false);
    const serialized = `${error.stack} ${JSON.stringify(error)}`;
    assert.equal(serialized.includes(plaintext.toString('utf8')), false);
    assert.equal(serialized.includes(key.toString('hex')), false);
    return true;
  };
  try {
    context.mock.method(crypto, 'createCipheriv', () => { throw new Error(marker); });
    await assert.rejects(cipher.seal(plaintext, aad), check);
    const provider: KeyProvider = { scope: 'local-test',
      getActiveKey: async () => { throw new Error(marker); }, getReadKey: async () => { throw new Error(marker); } };
    await assert.rejects(new LocalAesGcm(provider, namespace).seal(plaintext, aad), check);
    await assert.rejects(new LocalStorageLocator(provider, namespace).generateSessionIdentifier(), check);
    assert.deepEqual(logs, []);
  } finally { plaintext.fill(0); key.fill(0); }
});

