import {
  GetItemCommand,
  PutItemCommand,
  TransactGetItemsCommand,
  TransactWriteItemsCommand,
  type TransactWriteItem,
  type ConditionCheck,
} from '@aws-sdk/client-dynamodb';
import { PersistentLocalEpochAuthority } from '../epoch-local/authority.js';
import { decodeState, epochKey, same, assertReceipt } from '../epoch-local/model.js';
import { EPOCH_LOCAL_TABLE } from '../epoch-local/database.js';
import { SESSION_LOCAL_TABLE } from '../infrastructure/session-dynamodb-local.js';
import { decodeSession, sessionKey } from '../session/session-item.js';
import { isSessionActive } from '../session/session.js';
import {
  OperationalSecurityError,
  requireSecurity,
  integer,
  reference,
} from '../operational-security/epoch.js';
import { LocalAcceptanceDatabase, type AcceptanceCommand } from './database.js';
import {
  input,
  kinds,
  guard,
  decodeGuard,
  guardRow,
  opKey,
  resultKey,
  pKey,
  receipt,
  result,
  equalRow,
  row,
  guardKey,
  type AcceptanceInput,
  type Kind,
  type Row,
} from './model.js';
export interface AcceptanceTicket {
  readonly scope: 'local-synthetic-ticket';
  readonly operationId: string;
}
interface Plan {
  c: AcceptanceInput;
  checks: { table: string; item: Row }[];
  attempt: ReturnType<typeof decodeGuard>;
}
function condition(table: string, item: Row): ConditionCheck {
  const names: Record<string, string> = {},
    values: Row = {};
  const parts: string[] = [];
  Object.keys(item)
    .filter((k) => k !== 'PK' && k !== 'SK')
    .sort()
    .forEach((key, i) => {
      names[`#a${i}`] = key;
      values[`:a${i}`] = item[key]!;
      parts.push(`#a${i} = :a${i}`);
    });
  return {
    TableName: table,
    Key: { PK: item.PK!, SK: item.SK! },
    ConditionExpression: parts.join(' AND '),
    ExpressionAttributeNames: names,
    ExpressionAttributeValues: values,
  };
}
/** One local acceptance gate; receipts prove history only, never authenticate a user or emit credentials. */
export class LocalTransactionalAcceptance {
  readonly #plans = new WeakMap<AcceptanceTicket, Plan>();
  private constructor(
    private readonly db: LocalAcceptanceDatabase,
    private readonly epoch: PersistentLocalEpochAuthority,
    private readonly clock: () => number,
  ) {}
  static async connect(
    db: LocalAcceptanceDatabase,
    epoch: PersistentLocalEpochAuthority,
    clock: () => number = () => Date.now(),
  ) {
    requireSecurity(
      db instanceof LocalAcceptanceDatabase && epoch instanceof PersistentLocalEpochAuthority,
    );
    await db.ready();
    return new LocalTransactionalAcceptance(db, epoch, clock);
  }
  private async io(c: AcceptanceCommand) {
    try {
      return await this.db.send(c);
    } catch (e) {
      throw new OperationalSecurityError(
        e instanceof OperationalSecurityError
          ? e.code
          : c instanceof GetItemCommand || c instanceof TransactGetItemsCommand
            ? 'UNAVAILABLE'
            : 'UNCERTAIN',
      );
    }
  }
  private async control() {
    try {
      return await this.epoch.read();
    } catch (e) {
      throw new OperationalSecurityError(
        e instanceof OperationalSecurityError ? e.code : 'UNAVAILABLE',
      );
    }
  }
  private now() {
    try {
      const n = this.clock();
      integer(n);
      return n;
    } catch {
      throw new OperationalSecurityError('INVALID_INPUT');
    }
  }
  async prepare(value: AcceptanceInput): Promise<AcceptanceTicket> {
    const c = input(value);
    requireSecurity(c.namespace === this.db.namespace);
    const current = await this.control();
    requireSecurity(
      current.mode === 'serving' &&
        current.generation === c.generation &&
        current.revision === c.controlRevision,
      'DENIED',
    );
    const control = (
      await this.io(
        new GetItemCommand({
          TableName: EPOCH_LOCAL_TABLE,
          Key: epochKey(c.namespace),
          ConsistentRead: true,
        }),
      )
    ).Item;
    const snapshot = decodeState(c.namespace, control);
    requireSecurity(same(snapshot, current), 'CONFLICT');
    const targets = [
      { table: EPOCH_LOCAL_TABLE, key: epochKey(c.namespace) },
      { table: EPOCH_LOCAL_TABLE, key: epochKey(c.namespace, control!.operationId!.S!) },
      ...kinds.map((kind) => ({ table: EPOCH_LOCAL_TABLE, key: guardKey(c, kind) })),
      { table: SESSION_LOCAL_TABLE, key: sessionKey(c.sessionRef) },
    ];
    const out = await this.io(
      new TransactGetItemsCommand({
        TransactItems: targets.map((t) => ({ Get: { TableName: t.table, Key: t.key } })),
      }),
    );
    requireSecurity(out.Responses?.length === targets.length, 'DENIED');
    const items = out.Responses.map((r) => r.Item);
    requireSecurity(equalRow(items[0], control!), 'CONFLICT');
    // Reuse 2N's persisted receipt validation and ensure its control observation is the same.
    requireSecurity(same(await this.control(), current), 'CONFLICT');
    const receiptRow = items[1];
    requireSecurity(
      receiptRow &&
        receiptRow.entity?.S === 'epoch-receipt-local-v1' &&
        typeof receiptRow.payload?.S === 'string' &&
        receiptRow.payload.S.length < 2000,
      'DENIED',
    );
    try {
      const parsed = JSON.parse(receiptRow.payload.S);
      assertReceipt(c.namespace, control!.operationId!.S!, parsed.before, current, receiptRow);
    } catch {
      throw new OperationalSecurityError('DENIED');
    }
    const checks = items.map((item, i) => {
      requireSecurity(item, 'DENIED');
      return { table: targets[i]!.table, item: structuredClone(item) };
    });
    const now = this.now();
    let attempt: Plan['attempt'] | undefined;
    kinds.forEach((kind, i) => {
      const g = decodeGuard(c, kind, items[i + 2]);
      const expected = guard(c, kind, g.expiresAt);
      requireSecurity(
        JSON.stringify(g) === JSON.stringify(expected) && g.expiresAt > now,
        'DENIED',
      );
      if (kind === 'attempt') attempt = g;
    });
    const session = decodeSession(items[6]!, c.sessionRef);
    requireSecurity(
      isSessionActive(session, new Date(now)) &&
        session.createdAt.getTime() <= now &&
        session.lastSeenAt.getTime() <= now &&
        session.applicationUserId === c.userRef &&
        session.gymId === c.gymRef &&
        session.version === c.sessionVersion,
      'DENIED',
    );
    const ticket = Object.freeze({
      scope: 'local-synthetic-ticket' as const,
      operationId: c.operationId,
    });
    this.#plans.set(ticket, { c, checks, attempt: attempt! });
    return ticket;
  }
  async commit(
    ticket: AcceptanceTicket,
  ): Promise<{ outcome: 'accepted'; scope: 'local-synthetic' }> {
    const p = this.#plans.get(ticket);
    requireSecurity(p, 'DENIED');
    const now = this.now();
    requireSecurity(p.attempt.expiresAt > now, 'DENIED');
    const writes: TransactWriteItem[] = p.checks.map((t) => ({
      ConditionCheck: condition(t.table, t.item),
    }));
    // Replace the attempt check with a conditional consumed-state write: one winner per attempt.
    const old = p.checks[5]!,
      cond = condition(old.table, old.item);
    const { Key: attemptKey, ...attemptCondition } = cond;
    writes[5] = {
      Put: {
        ...attemptCondition,
        Item: guardRow(p.c, {
          ...p.attempt,
          status: 'consumed',
          version: p.attempt.version + 1,
          operationId: p.c.operationId,
        }),
      },
    };
    const sessionCondition = writes[6]!.ConditionCheck!;
    sessionCondition.ConditionExpression +=
      ' AND effectiveExpiresAt > :now AND attribute_not_exists(revokedAt)';
    sessionCondition.ExpressionAttributeValues![':now'] = { N: String(now) };
    for (let i = 2; i <= 4; i++)
      requireSecurity(decodeGuard(p.c, kinds[i - 2]!, p.checks[i]!.item).expiresAt > now, 'DENIED');
    writes.push(
      {
        Put: {
          TableName: SESSION_LOCAL_TABLE,
          Item: result(p.c),
          ConditionExpression: 'attribute_not_exists(PK)',
        },
      },
      {
        Put: {
          TableName: EPOCH_LOCAL_TABLE,
          Item: receipt(p.c, 'accepted'),
          ConditionExpression: 'attribute_not_exists(PK)',
        },
      },
    );
    await this.io(new TransactWriteItemsCommand({ TransactItems: writes }));
    return { outcome: 'accepted', scope: 'local-synthetic' };
  }
  async accept(c: AcceptanceInput) {
    return this.commit(await this.prepare(c));
  }
  /** Revocation fixture API only; all writes conditional and namespaced. No identity/roles accepted. */
  async revoke(value: AcceptanceInput, kind: Kind, expectedVersion: number, operationId: string) {
    const c = input(value);
    requireSecurity(c.namespace === this.db.namespace && kinds.includes(kind));
    integer(expectedVersion);
    reference(operationId);
    const control = await this.control();
    const raw = (
      await this.io(
        new GetItemCommand({
          TableName: EPOCH_LOCAL_TABLE,
          Key: epochKey(c.namespace),
          ConsistentRead: true,
        }),
      )
    ).Item!;
    requireSecurity(same(decodeState(c.namespace, raw), control), 'CONFLICT');
    const item = (
      await this.io(
        new GetItemCommand({
          TableName: EPOCH_LOCAL_TABLE,
          Key: guardKey(c, kind),
          ConsistentRead: true,
        }),
      )
    ).Item;
    const g = decodeGuard(c, kind, item);
    requireSecurity(g.version === expectedVersion && g.status === 'active', 'CONFLICT');
    const cond = condition(EPOCH_LOCAL_TABLE, item!);
    const { Key: unused, ...put } = cond;
    await this.io(
      new TransactWriteItemsCommand({
        TransactItems: [
          { ConditionCheck: condition(EPOCH_LOCAL_TABLE, raw) },
          {
            Put: {
              ...put,
              Item: guardRow(c, {
                ...g,
                version: g.version + 1,
                status: kind === 'attempt' ? 'superseded' : 'revoked',
                operationId,
              }),
            },
          },
          {
            Put: {
              TableName: EPOCH_LOCAL_TABLE,
              Item: row(pKey(c.namespace, `REVOKE#${operationId}`), 'p-revocation-v1', {
                kind,
                ref: g.ref,
                version: g.version + 1,
                operationId,
              }),
              ConditionExpression: 'attribute_not_exists(PK)',
            },
          },
        ],
      }),
    );
  }
  /** Unique terminal guard races safely with a delayed commit; absence is never a retry grant. */
  async closeUncertain(value: AcceptanceInput) {
    const c = input(value);
    requireSecurity(c.namespace === this.db.namespace);
    await this.io(
      new PutItemCommand({
        TableName: EPOCH_LOCAL_TABLE,
        Item: receipt(c, 'closed'),
        ConditionExpression: 'attribute_not_exists(PK)',
      }),
    );
    return { outcome: 'closed' as const };
  }
  async reconcile(
    value: AcceptanceInput,
  ): Promise<{ outcome: 'applied' | 'closed' | 'historical-only' }> {
    const c = input(value);
    requireSecurity(c.namespace === this.db.namespace);
    await this.control();
    const out = await this.io(
      new TransactGetItemsCommand({
        TransactItems: [
          { Get: { TableName: EPOCH_LOCAL_TABLE, Key: opKey(c) } },
          { Get: { TableName: SESSION_LOCAL_TABLE, Key: resultKey(c) } },
        ],
      }),
    );
    const b = out.Responses?.[0]?.Item,
      a = out.Responses?.[1]?.Item;
    if (equalRow(b, receipt(c, 'closed'))) {
      requireSecurity(!a, 'UNCERTAIN');
      return { outcome: 'closed' };
    }
    requireSecurity(equalRow(b, receipt(c, 'accepted')), 'UNCERTAIN');
    if (!a) return { outcome: 'historical-only' };
    requireSecurity(equalRow(a, result(c)), 'UNCERTAIN');
    return { outcome: 'applied' };
  }
}
