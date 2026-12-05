import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import { GetItemCommand, TransactWriteItemsCommand } from '@aws-sdk/client-dynamodb';
import { acceptanceFixture } from './acceptance-local-fixtures.js';
import {
  kinds,
  guardKey,
  opKey,
  resultKey,
  type AcceptanceInput,
} from '../src/acceptance-local/model.js';
import { LocalAcceptanceDatabase } from '../src/acceptance-local/database.js';
import { SESSION_LOCAL_TABLE } from '../src/infrastructure/session-dynamodb-local.js';
import { EPOCH_LOCAL_TABLE } from '../src/epoch-local/database.js';
import { sessionKey } from '../src/session/session-item.js';
type F = Awaited<ReturnType<typeof acceptanceFixture>>;
async function run(fn: (f: F) => Promise<void>) {
  const f = await acceptanceFixture();
  try {
    await fn(f);
  } finally {
    await f.close();
  }
}
async function noResult(f: F) {
  assert.equal(await f.read(SESSION_LOCAL_TABLE, resultKey(f.c)), undefined);
  assert.equal(await f.read(EPOCH_LOCAL_TABLE, opKey(f.c)), undefined);
}
async function paused(f: F) {
  const ticket = await f.a.prepare(f.c),
    send = f.db.send.bind(f.db);
  let entered!: () => void, release!: () => void;
  const enteredPromise = new Promise<void>((r) => {
      entered = r;
    }),
    gate = new Promise<void>((r) => {
      release = r;
    });
  const stub = mock.method(
    f.db,
    'send',
    async (c: Parameters<LocalAcceptanceDatabase['send']>[0]) => {
      if (c instanceof TransactWriteItemsCommand) {
        entered();
        await gate;
      }
      return send(c);
    },
  );
  const outcome = f.a.commit(ticket).then(
    (value) => ({ ok: true, value, error: undefined }),
    (error) => ({ ok: false, value: undefined, error }),
  );
  await enteredPromise;
  return { outcome, release, restore: () => stub.mock.restore() };
}
test('2P persistent: valid synthetic acceptance atomically publishes A result and B receipt', () =>
  run(async (f) => {
    assert.equal((await f.a.accept(f.c)).outcome, 'accepted');
    assert.ok(await f.read(SESSION_LOCAL_TABLE, resultKey(f.c)));
    assert.ok(await f.read(EPOCH_LOCAL_TABLE, opKey(f.c)));
    assert.equal((await f.b.reconcile(f.c)).outcome, 'applied');
  }));
test('2P persistent: obsolete generation and context version reject without writes', () =>
  run(async (f) => {
    for (const c of [
      { ...f.c, generation: 1 },
      { ...f.c, userVersion: 2 },
      { ...f.c, sessionVersion: 2 },
    ])
      await assert.rejects(f.a.accept(c));
    await noResult(f);
  }));
test('2P persistent: blocked state denies acceptance', () =>
  run(async (f) => {
    await f.transition('block');
    await assert.rejects(f.a.accept(f.c));
    await noResult(f);
  }));
for (const kind of ['session', 'family', 'user'] as const)
  test(`2P persistent: confirmed ${kind} revocation prevents later acceptance`, () =>
    run(async (f) => {
      await f.revoke(kind);
      await assert.rejects(f.b.accept(f.c));
      await noResult(f);
    }));
test('2P persistent: global recovery generation cannot accept old contexts after resume', () =>
  run(async (f) => {
    for (const e of ['block', 'detect', 'advance', 'invalidate', 'authorize', 'resume'] as const)
      await f.transition(e);
    await assert.rejects(f.a.accept(f.c));
    await noResult(f);
  }));
test('2P persistent: substituted OIDC authority denies old attempt', () =>
  run(async (f) => {
    await f.revoke('attempt');
    await assert.rejects(f.a.accept(f.c));
    await noResult(f);
  }));
test('2P persistent: revoke confirmed while acceptance is paused before commit wins the fence', () =>
  run(async (f) => {
    const p = await paused(f);
    try {
      await f.revoke('session', f.b);
      p.release();
      const r = await p.outcome;
      assert.equal(r.ok, false);
      assert.equal(r.error.code, 'CONFLICT');
      await noResult(f);
    } finally {
      p.release();
      p.restore();
    }
  }));
test('2P persistent: global advance confirmed during paused acceptance leaves no partial result', () =>
  run(async (f) => {
    const p = await paused(f);
    try {
      for (const e of ['block', 'detect', 'advance'] as const) await f.transition(e);
      p.release();
      assert.equal((await p.outcome).ok, false);
      await noResult(f);
    } finally {
      p.release();
      p.restore();
    }
  }));
test('2P persistent: independent clients racing duplicated acceptance have one winner', () =>
  run(async (f) => {
    const [a, b] = await Promise.all([f.a.prepare(f.c), f.b.prepare(f.c)]);
    const r = await Promise.allSettled([f.a.commit(a), f.b.commit(b)]);
    assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
    assert.equal((await f.a.reconcile(f.c)).outcome, 'applied');
  }));
test('2P persistent: lost applied response reconciles metadata without repeating acceptance', () =>
  run(async (f) => {
    const send = f.db.send.bind(f.db);
    let lost = false;
    const stub = mock.method(
      f.db,
      'send',
      async (c: Parameters<LocalAcceptanceDatabase['send']>[0]) => {
        const r = await send(c);
        if (c instanceof TransactWriteItemsCommand && !lost) {
          lost = true;
          throw new Error('synthetic-private-response');
        }
        return r;
      },
    );
    try {
      await assert.rejects(f.a.accept(f.c), { code: 'UNCERTAIN' });
    } finally {
      stub.mock.restore();
    }
    assert.deepEqual(await f.b.reconcile(f.c), { outcome: 'applied' });
    await assert.rejects(f.b.accept(f.c));
  }));
test('2P persistent: missing and wrong-context receipts never authorize retries', () =>
  run(async (f) => {
    await assert.rejects(f.a.reconcile(f.c), { code: 'UNCERTAIN' });
    await f.a.accept(f.c);
    await assert.rejects(f.b.reconcile({ ...f.c, familyVersion: 2 }), { code: 'UNCERTAIN' });
  }));
test('2P persistent: malformed authority is rejected with secret-free error', () =>
  run(async (f) => {
    const key = guardKey(f.c, 'user'),
      old = (await f.read(EPOCH_LOCAL_TABLE, key))!;
    await f.rawPut(EPOCH_LOCAL_TABLE, { ...old, payload: { S: 'synthetic-private-corrupt' } });
    await assert.rejects(f.a.accept(f.c), (e) => !String(e).includes('synthetic-private-corrupt'));
    await noResult(f);
  }));
test('2P persistent: unavailable authority is not authorization', () =>
  run(async (f) => {
    const stub = mock.method(f.epoch, 'read', async () => {
      throw new Error('synthetic-private-authority');
    });
    try {
      await assert.rejects(
        f.a.accept(f.c),
        (e) => !String(e).includes('synthetic-private-authority'),
      );
    } finally {
      stub.mock.restore();
    }
    await noResult(f);
  }));
test('2P persistent: restoring revoked A session does not erase revocation preserved in B', () =>
  run(async (f) => {
    const copy = await f.backup();
    await f.revoke('session');
    await f.restore(copy, SESSION_LOCAL_TABLE);
    await assert.rejects(f.b.accept(f.c));
    await noResult(f);
  }));
test('2P persistent: full auth restore with newer B generation rejects old session', () =>
  run(async (f) => {
    const copy = await f.backup();
    for (const e of ['block', 'detect', 'advance'] as const) await f.transition(e);
    await f.restore(copy, SESSION_LOCAL_TABLE);
    for (const e of ['invalidate', 'authorize', 'resume'] as const) await f.transition(e);
    await assert.rejects(f.a.accept(f.c));
    await noResult(f);
  }));
test('2P persistent counterexample: restoring A and all owned B history reopens old acceptance', () =>
  run(async (f) => {
    const copy = await f.backup();
    await f.a.accept(f.c);
    await f.revoke('user');
    for (const e of ['block', 'detect', 'advance', 'invalidate', 'authorize', 'resume'] as const)
      await f.transition(e);
    await f.restore(copy);
    assert.equal((await f.b.accept(f.c)).outcome, 'accepted');
  }));
test('2P persistent: acceptance before revocation is historical and not a reusable grant', () =>
  run(async (f) => {
    const ticket = await f.a.prepare(f.c);
    await f.a.commit(ticket);
    await f.revoke('family');
    assert.equal((await f.b.reconcile(f.c)).outcome, 'applied');
    await assert.rejects(f.a.commit(ticket));
  }));
test('2P persistent: terminal close races a delayed transaction without allowing it to apply', () =>
  run(async (f) => {
    const p = await paused(f);
    try {
      await f.b.closeUncertain(f.c);
      p.release();
      assert.equal((await p.outcome).ok, false);
      assert.equal((await f.b.reconcile(f.c)).outcome, 'closed');
      assert.equal(await f.read(SESSION_LOCAL_TABLE, resultKey(f.c)), undefined);
    } finally {
      p.release();
      p.restore();
    }
  }));
test('2P persistent: restore deleting A result cannot replay consumed attempt or preserved B receipt', () =>
  run(async (f) => {
    const copy = await f.backup();
    const ticket = await f.a.prepare(f.c);
    await f.a.commit(ticket);
    await f.restore(copy, SESSION_LOCAL_TABLE);
    assert.equal((await f.b.reconcile(f.c)).outcome, 'historical-only');
    await assert.rejects(f.a.commit(ticket));
  }));
test('2P persistent: a different op cannot reuse the same already consumed attempt', () =>
  run(async (f) => {
    await f.a.accept(f.c);
    const other = { ...f.c, operationId: 'synthetic-other' };
    f.ownAcceptance(other);
    await assert.rejects(f.b.accept(other));
    assert.equal(await f.read(SESSION_LOCAL_TABLE, resultKey(other)), undefined);
  }));
test('2P persistent: expired synthetic session and unknown ticket cannot commit', () =>
  run(async (f) => {
    const ticket = await f.a.prepare(f.c);
    f.clock(f.now() + 600001);
    await assert.rejects(f.a.commit(ticket));
    await assert.rejects(f.b.commit(ticket));
    await noResult(f);
  }));
