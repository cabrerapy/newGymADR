import { DescribeTableCommand, DescribeTimeToLiveCommand, GetItemCommand, PutItemCommand } from '@aws-sdk/client-dynamodb';
import { LocalSessionDatabase, SESSION_LOCAL_ENDPOINT, SESSION_LOCAL_TABLE } from '../infrastructure/session-dynamodb-local.js';
import { consumeOidcContract, type OidcTransactionContract, type OidcTransportConfiguration } from '../transport/oidc.js';
import type { LocalTransportProofKey } from '../transport/local-proof.js';
import { exactObject, time } from '../transport/transport-error.js';
import { decodeOidc, encodeOidc, oidcKey, OidcLocalError, OIDC_RETENTION_MS,
  operationRef, payload, syntheticRef, validateRecord, version,
  type OidcReceipt, type SyntheticOidcRecord } from './transaction.js';

export interface ConsumeSyntheticOidcInput {
  readonly transactionRef: string;
  readonly expectedVersion: number;
  readonly expectedAttemptVersion: number;
  readonly operationId: string;
  readonly callback: { readonly method: unknown; readonly state: unknown; readonly cookieHeader: unknown; readonly redirectUri: unknown };
}

/** Stronger local contract than 2F's persistence seam: no unchecked consume or early delete. */
export interface SyntheticOidcRepository {
  create(contract: OidcTransactionContract): Promise<SyntheticOidcRecord>;
  get(ref: string): Promise<OidcReadView | null>;
  consume(input: ConsumeSyntheticOidcInput, configuration: OidcTransportConfiguration,
    key: LocalTransportProofKey): Promise<OidcReceipt>;
  invalidate(ref: string, expectedVersion: number, operationId: string): Promise<OidcReceipt>;
  reconcile(ref: string, operationId: string): Promise<OidcReceipt>;
}

export interface OidcReadView {
  readonly record: SyntheticOidcRecord;
  readonly effectiveStatus: OidcTransactionContract['status'];
}

/** Describe only: never creates/repairs tables or changes TTL. */
export async function assertOidcLocalReady(database: LocalSessionDatabase): Promise<void> {
  try {
    if (!(database instanceof LocalSessionDatabase) || SESSION_LOCAL_ENDPOINT !== 'http://127.0.0.1:8001' ||
        SESSION_LOCAL_TABLE !== 'adr-cross-auth-local') throw new Error();
    const { Table: t } = await database.send(new DescribeTableCommand({ TableName: SESSION_LOCAL_TABLE }));
    const { TimeToLiveDescription: ttl } = await database.send(new DescribeTimeToLiveCommand({ TableName: SESSION_LOCAL_TABLE }));
    if (t?.TableName !== SESSION_LOCAL_TABLE || t.TableStatus !== 'ACTIVE' || t.KeySchema?.length !== 2 ||
        !t.KeySchema.some(k => k.AttributeName === 'PK' && k.KeyType === 'HASH') ||
        !t.KeySchema.some(k => k.AttributeName === 'SK' && k.KeyType === 'RANGE') ||
        t.AttributeDefinitions?.length !== 2 || !['PK', 'SK'].every(name =>
          t.AttributeDefinitions?.some(a => a.AttributeName === name && a.AttributeType === 'S')) ||
        (t.GlobalSecondaryIndexes?.length ?? 0) !== 0 || (t.LocalSecondaryIndexes?.length ?? 0) !== 0 ||
        ttl?.AttributeName !== 'ttl' || ttl.TimeToLiveStatus !== 'ENABLED') throw new Error();
  } catch { throw new OidcLocalError('LOCAL_CONFIGURATION'); }
}

export class DynamoDBLocalOidcRepository implements SyntheticOidcRepository {
  private constructor(private readonly database: LocalSessionDatabase, private readonly clock: () => Date) {}

  static async connect(database: LocalSessionDatabase, clock: () => Date = () => new Date()): Promise<DynamoDBLocalOidcRepository> {
    await assertOidcLocalReady(database);
    return new DynamoDBLocalOidcRepository(database, clock);
  }

  private now(): number {
    try { return time(this.clock()); } catch { throw new OidcLocalError('INVALID_INPUT'); }
  }

  private async read(ref: string): Promise<SyntheticOidcRecord | null> {
    syntheticRef(ref);
    let item;
    try {
      item = (await this.database.send(new GetItemCommand({
        TableName: SESSION_LOCAL_TABLE, Key: oidcKey(ref), ConsistentRead: true,
      }))).Item;
    } catch { throw new OidcLocalError('STORAGE_UNAVAILABLE'); }
    if (!item) return null;
    const record = decodeOidc(item, ref), now = this.now();
    if (time(record.contract.createdAt) > now || (record.closedAt ?? 0) > now) throw new OidcLocalError('INVALID_RECORD');
    return record;
  }

  async get(ref: string): Promise<OidcReadView | null> {
    const r = await this.read(ref);
    if (!r) return null;
    const now = this.now();
    // Derived expiry is not falsely reported as a persisted transition or version increment.
    return { record: r, effectiveStatus: r.contract.status === 'pending' && time(r.contract.expiresAt) <= now
      ? 'expired' : r.contract.status };
  }

  async create(contract: OidcTransactionContract): Promise<SyntheticOidcRecord> {
    let r: SyntheticOidcRecord;
    try {
      r = { schemaVersion: 1, scope: 'local-synthetic', contract,
        retainUntil: time(contract.expiresAt) + OIDC_RETENTION_MS };
      validateRecord(r);
      if (contract.status !== 'pending' || time(contract.createdAt) !== this.now()) throw new Error();
      // Clone into canonical storage before any await; caller mutation cannot change the write/result.
      r = decodeOidc(encodeOidc(r), contract.transactionRef);
    } catch { throw new OidcLocalError('INVALID_INPUT'); }
    await this.put(r);
    return r;
  }

  private async put(next: SyntheticOidcRecord, previous?: SyntheticOidcRecord, live = false): Promise<void> {
    const now = this.now();
    const input = previous ? {
      ConditionExpression: 'attribute_exists(PK) AND #status = :pending AND #version = :version AND #payload = :previous' +
        (live ? ' AND #ttl > :seconds AND expiresAt > :now' : ''),
      ExpressionAttributeNames: { '#status': 'status', '#version': 'version', '#payload': 'payload', ...(live ? { '#ttl': 'ttl' } : {}) },
      ExpressionAttributeValues: { ':pending': { S: 'pending' }, ':version': { N: String(previous.contract.version) },
        ':previous': { S: payload(previous) },
        ...(live ? { ':seconds': { N: String(Math.floor(now / 1000)) }, ':now': { N: String(now) } } : {}) },
    } : { ConditionExpression: 'attribute_not_exists(PK)' };
    try {
      await this.database.send(new PutItemCommand({ TableName: SESSION_LOCAL_TABLE, Item: encodeOidc(next), ...input }));
    } catch (e) {
      if (e && typeof e === 'object' && 'code' in e && e.code === 'CONFLICT') throw new OidcLocalError('CONFLICT');
      // All other write failures are ambiguous, including a successful commit with lost response.
      throw new OidcLocalError('UNCERTAIN');
    }
  }

  async consume(input: ConsumeSyntheticOidcInput, configuration: OidcTransportConfiguration,
    key: LocalTransportProofKey): Promise<OidcReceipt> {
    let request: ConsumeSyntheticOidcInput;
    try {
      exactObject(input, ['transactionRef', 'expectedVersion', 'expectedAttemptVersion', 'operationId', 'callback']);
      exactObject(input.callback, ['method', 'state', 'cookieHeader', 'redirectUri']);
      syntheticRef(input.transactionRef); operationRef(input.operationId);
      version(input.expectedVersion); version(input.expectedAttemptVersion);
      request = { ...input, callback: { ...input.callback } };
      // Config is trusted composition data; take a data-only snapshot before I/O as well.
      exactObject(configuration, ['publicOrigin', 'issuer', 'clientId', 'redirectUri']);
      configuration = { ...configuration };
      key = { ...key };
    } catch { throw new OidcLocalError('INVALID_INPUT'); }
    const previous = await this.read(request.transactionRef);
    if (!previous) throw new OidcLocalError('NOT_FOUND');
    if (previous.contract.status !== 'pending' || previous.contract.version !== request.expectedVersion ||
        previous.contract.attemptVersion !== request.expectedAttemptVersion) throw new OidcLocalError('CONFLICT');
    const now = this.now();
    let contract: OidcTransactionContract;
    try {
      contract = consumeOidcContract(previous.contract, request.callback, configuration, key,
        new Date(now), previous.contract.attemptVersion);
    } catch { throw new OidcLocalError('REJECTED'); }
    await this.put({ ...previous, contract, closedAt: now, operationId: request.operationId }, previous, true);
    return { outcome: 'consumed', version: contract.version };
  }

  private async close(previous: SyntheticOidcRecord, operationId: string): Promise<OidcReceipt> {
    const now = this.now();
    const status = time(previous.contract.expiresAt) <= now ? 'expired' : 'failed';
    await this.put({ ...previous, contract: { ...previous.contract, status, version: 2 },
      closedAt: now, operationId }, previous);
    return { outcome: 'closed', version: 2 };
  }

  async invalidate(ref: string, expectedVersion: number, operationId: string): Promise<OidcReceipt> {
    syntheticRef(ref); version(expectedVersion); operationRef(operationId);
    const previous = await this.read(ref);
    if (!previous) throw new OidcLocalError('NOT_FOUND');
    if (previous.contract.status !== 'pending' || previous.contract.version !== expectedVersion) throw new OidcLocalError('CONFLICT');
    return this.close(previous, operationId);
  }

  async reconcile(ref: string, operationId: string): Promise<OidcReceipt> {
    syntheticRef(ref); operationRef(operationId);
    // Never retries consume, returns a contract, or authorizes a provider call.
    for (let attempt = 0; attempt < 2; attempt++) {
      const r = await this.read(ref);
      if (!r) return { outcome: 'restart-required' };
      if (r.contract.status !== 'pending') {
        if (this.now() >= r.retainUntil) return { outcome: 'restart-required' };
        return r.contract.status === 'consumed' && r.operationId === operationId
          ? { outcome: 'consumed', version: r.contract.version }
          : { outcome: 'closed', version: r.contract.version };
      }
      try { return await this.close(r, operationId); }
      catch (e) { if (!(e instanceof OidcLocalError) || e.code !== 'CONFLICT') throw e; }
    }
    // No permission to resume; authoritative closure could not be confirmed.
    throw new OidcLocalError('UNCERTAIN');
  }
}
