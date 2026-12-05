import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { GetItemCommand, PutItemCommand, DeleteItemCommand } from '@aws-sdk/client-dynamodb';
import { LocalAcceptanceDatabase } from '../src/acceptance-local/database.js';
import { LocalTransactionalAcceptance } from '../src/acceptance-local/acceptance.js';
import {
  kinds,
  guard,
  guardRow,
  guardKey,
  resultKey,
  opKey,
  pKey,
  input,
  type AcceptanceInput,
  type Row,
} from '../src/acceptance-local/model.js';
import { LocalEpochDatabase, EPOCH_LOCAL_TABLE } from '../src/epoch-local/database.js';
import { PersistentLocalEpochAuthority } from '../src/epoch-local/authority.js';
import { epochKey } from '../src/epoch-local/model.js';
import { SESSION_LOCAL_TABLE } from '../src/infrastructure/session-dynamodb-local.js';
import { encodeSession, sessionKey } from '../src/session/session-item.js';
import { recoveryEvidence } from './epoch-restore-fixtures.js';
import type { RecoveryEvent } from '../src/operational-security/epoch.js';
export async function acceptanceFixture() {
  const ns = `synthetic-p-${randomUUID()}`,
    db = new LocalAcceptanceDatabase(ns),
    other = new LocalAcceptanceDatabase(ns),
    controlDb = new LocalEpochDatabase();
  await db.ready();
  const epoch = await PersistentLocalEpochAuthority.connect(controlDb, ns, recoveryEvidence);
  let n = 0,
    now = Date.now();
  const owned = new Map<string, { table: string; key: Row }>();
  const own = (table: string, key: Row) => {
    owned.set(`${table}:${key.PK!.S}:${key.SK!.S}`, { table, key });
  };
  const read = async (table: string, key: Row) => {
    if (key.PK?.S?.startsWith('EPOCH#'))
      return (
        await controlDb.send(
          new GetItemCommand({ TableName: table, Key: key, ConsistentRead: true }),
        )
      ).Item;
    return (await db.send(new GetItemCommand({ TableName: table, Key: key, ConsistentRead: true })))
      .Item;
  };
  const rawPut = async (table: string, item: Row) => {
    const key = { PK: item.PK!, SK: item.SK! };
    assert.ok(owned.has(`${table}:${key.PK.S}:${key.SK.S}`));
    const cmd = new PutItemCommand({ TableName: table, Item: item });
    if (item.PK!.S!.startsWith('EPOCH#')) await controlDb.send(cmd);
    else await db.send(cmd);
  };
  own(EPOCH_LOCAL_TABLE, epochKey(ns));
  await epoch.initializeSynthetic();
  async function transition(event: RecoveryEvent) {
    const op = `synthetic-control-${n++}`;
    own(EPOCH_LOCAL_TABLE, epochKey(ns, op));
    return epoch.transition(await epoch.read(), event, op);
  }
  for (const e of ['detect', 'advance', 'invalidate', 'authorize', 'resume'] as const)
    await transition(e);
  const s = await epoch.read();
  const c = input({
    scope: 'synthetic-acceptance',
    namespace: ns,
    userRef: `${ns}-user`,
    familyRef: `${ns}-family`,
    sessionRef: `${ns}-session`,
    attemptRef: `${ns}-attempt`,
    gymRef: `${ns}-gym`,
    generation: s.generation,
    controlRevision: s.revision,
    userVersion: 1,
    familyVersion: 1,
    sessionAuthorityVersion: 1,
    attemptVersion: 1,
    sessionVersion: 1,
    operationId: 'synthetic-accept',
  });
  for (const kind of kinds) {
    const item = guardRow(c, guard(c, kind, now + 600000));
    own(EPOCH_LOCAL_TABLE, guardKey(c, kind));
    await db.send(
      new PutItemCommand({
        TableName: EPOCH_LOCAL_TABLE,
        Item: item,
        ConditionExpression: 'attribute_not_exists(PK)',
      }),
    );
  }
  const session = encodeSession({
    sessionIdHash: c.sessionRef,
    cognitoSubHash: `${ns}-sub`,
    applicationUserId: c.userRef,
    gymId: c.gymRef,
    status: 'active',
    version: 1,
    csrfVersion: 1,
    createdAt: new Date(now),
    lastSeenAt: new Date(now),
    expiration: {
      idleExpiresAt: new Date(now + 600000),
      absoluteExpiresAt: new Date(now + 600000),
      effectiveExpiresAt: new Date(now + 600000),
    },
  });
  own(SESSION_LOCAL_TABLE, sessionKey(c.sessionRef));
  await db.send(
    new PutItemCommand({
      TableName: SESSION_LOCAL_TABLE,
      Item: session,
      ConditionExpression: 'attribute_not_exists(PK)',
    }),
  );
  const a = await LocalTransactionalAcceptance.connect(db, epoch, () => now),
    b = await LocalTransactionalAcceptance.connect(other, epoch, () => now);
  function ownAcceptance(context = c) {
    own(SESSION_LOCAL_TABLE, resultKey(context));
    own(EPOCH_LOCAL_TABLE, opKey(context));
  }
  ownAcceptance();
  async function revoke(kind: (typeof kinds)[number], adapter = a) {
    const op = `synthetic-revoke-${n++}`;
    own(EPOCH_LOCAL_TABLE, pKey(ns, `REVOKE#${op}`));
    return adapter.revoke(c, kind, 1, op);
  }
  async function backup() {
    const rows = new Map<string, Row>();
    for (const [k, v] of owned) {
      const item = await read(v.table, v.key);
      if (item) rows.set(k, structuredClone(item));
    }
    return rows;
  }
  async function restore(copy: Map<string, Row>, table?: string) {
    for (const [key, v] of owned) {
      if (table && v.table !== table) continue;
      const item = copy.get(key);
      if (item) await rawPut(v.table, item);
      else {
        const cmd = new DeleteItemCommand({ TableName: v.table, Key: v.key });
        if (v.key.PK!.S!.startsWith('EPOCH#')) await controlDb.send(cmd);
        else await db.send(cmd);
      }
    }
  }
  async function close() {
    try {
      for (const v of owned.values()) {
        const cmd = new DeleteItemCommand({ TableName: v.table, Key: v.key });
        if (v.key.PK!.S!.startsWith('EPOCH#')) await controlDb.send(cmd);
        else await db.send(cmd);
        assert.equal(await read(v.table, v.key), undefined);
      }
    } finally {
      db.close();
      other.close();
      controlDb.close();
    }
  }
  return {
    ns,
    c,
    db,
    other,
    controlDb,
    epoch,
    a,
    b,
    transition,
    revoke,
    backup,
    restore,
    rawPut,
    read,
    ownAcceptance,
    close,
    clock: (t: number) => {
      now = t;
    },
    now: () => now,
  };
}
