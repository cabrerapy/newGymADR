import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import {
  GetItemCommand,
  TransactGetItemsCommand,
  TransactWriteItemsCommand,
} from '@aws-sdk/client-dynamodb';
import { LocalAcceptanceDatabase } from '../src/acceptance-local/database.js';
import {
  kinds,
  guard,
  guardRow,
  decodeGuard,
  input,
  receipt,
  result,
  digest,
  type AcceptanceInput,
} from '../src/acceptance-local/model.js';
const c: AcceptanceInput = {
  scope: 'synthetic-acceptance',
  namespace: 'synthetic-unit',
  userRef: 'synthetic-unit-user',
  familyRef: 'synthetic-unit-family',
  sessionRef: 'synthetic-unit-session',
  attemptRef: 'synthetic-unit-attempt',
  gymRef: 'synthetic-unit-gym',
  generation: 2,
  controlRevision: 6,
  userVersion: 1,
  familyVersion: 1,
  sessionAuthorityVersion: 1,
  attemptVersion: 1,
  sessionVersion: 1,
  operationId: 'synthetic-op',
};
test('2P unit: context is exact, bounded, synthetic and immutable; rejects client roles', () => {
  assert.ok(Object.isFrozen(input(c)));
  for (const bad of [
    { ...c, roles: ['ADMIN'] },
    { ...c, generation: 0 },
    { ...c, namespace: 'real' },
    { ...c, userRef: 'synthetic-other' },
    { ...c, controlRevision: NaN },
  ])
    assert.throws(() => input(bad as AcceptanceInput));
});
test('2P unit: versioned guard codec rejects unknown, corrupt, crossed or secret-bearing rows', () => {
  for (const kind of kinds) {
    const g = guard(c, kind, 10000),
      row = guardRow(c, g);
    assert.deepEqual(decodeGuard(c, kind, row), g);
    assert.throws(() => decodeGuard(c, kind, { ...row, token: { S: 'synthetic-private' } }));
    assert.throws(() => decodeGuard(c, kind, { ...row, payload: { S: '{' } }));
  }
});
test('2P unit: receipts bind operation and all context without credentials', () => {
  assert.notEqual(digest(c), digest({ ...c, familyVersion: 2 }));
  assert.notDeepEqual(
    receipt(c, 'accepted'),
    receipt({ ...c, operationId: 'synthetic-other' }, 'accepted'),
  );
  assert.notDeepEqual(receipt(c, 'closed'), receipt(c, 'accepted'));
  assert.equal(result(c).entity?.S, 'p-result-v1');
});
test('2P unit: client refuses other tables and namespaces before network', async () => {
  const d = new LocalAcceptanceDatabase(c.namespace);
  try {
    for (const table of ['adr-cross-main', 'other'])
      await assert.rejects(
        d.send(
          new GetItemCommand({
            TableName: table,
            Key: { PK: { S: 'P#synthetic-unit' }, SK: { S: 'ACCEPT#synthetic-op' } },
          }),
        ),
      );
    await assert.rejects(
      d.send(
        new GetItemCommand({
          TableName: 'adr-cross-epoch-test-local',
          Key: { PK: { S: 'P#synthetic-other' }, SK: { S: 'ACCEPT#synthetic-op' } },
        }),
      ),
    );
  } finally {
    d.close();
  }
});
test('2P unit: duplicate item actions and empty/oversized transactions reject without I/O', async () => {
  const d = new LocalAcceptanceDatabase(c.namespace);
  try {
    await assert.rejects(d.send(new TransactWriteItemsCommand({ TransactItems: [] })));
    const get = {
      Get: {
        TableName: 'adr-cross-epoch-test-local',
        Key: { PK: { S: 'P#synthetic-unit' }, SK: { S: 'ACCEPT#synthetic-op' } },
      },
    };
    await assert.rejects(d.send(new TransactGetItemsCommand({ TransactItems: [get, get] })));
    const puts = Array.from({ length: 13 }, (_, i) => ({
      Put: {
        TableName: 'adr-cross-epoch-test-local',
        Item: {
          PK: { S: 'P#synthetic-unit' },
          SK: { S: `ACCEPT#synthetic-op-${i}` },
        },
      },
    }));
    await assert.rejects(d.send(new TransactWriteItemsCommand({ TransactItems: puts })));
    await assert.rejects(
      d.send(
        new TransactWriteItemsCommand({
          TransactItems: [
            {
              Put: {
                ...puts[0]!.Put,
                Item: {
                  ...puts[0]!.Put.Item,
                  payload: { S: 'x'.repeat(65536) },
                },
              },
            },
          ],
        }),
      ),
    );
  } finally {
    d.close();
  }
});
