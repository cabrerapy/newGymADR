import { CreateTableCommand, DeleteItemCommand, DescribeTableCommand, DescribeTimeToLiveCommand,
  DynamoDBClient, GetItemCommand, PutItemCommand, TransactWriteItemsCommand,
  type AttributeValue, type TableDescription } from '@aws-sdk/client-dynamodb';
import { OperationalSecurityError, requireSecurity } from '../operational-security/epoch.js';
import { assertLocalSessionRequest, SESSION_LOCAL_ENDPOINT } from '../infrastructure/session-dynamodb-local.js';
export const EPOCH_LOCAL_TABLE = 'adr-cross-epoch-test-local';
export const epochTableDefinition = { TableName: EPOCH_LOCAL_TABLE, BillingMode: 'PAY_PER_REQUEST' as const,
  KeySchema: [{ AttributeName: 'PK', KeyType: 'HASH' as const }, { AttributeName: 'SK', KeyType: 'RANGE' as const }],
  AttributeDefinitions: [{ AttributeName: 'PK', AttributeType: 'S' as const }, { AttributeName: 'SK', AttributeType: 'S' as const }] };
export const ownerItem = { PK: { S: 'ADR_CROSS_EPOCH_OWNER' }, SK: { S: 'META' }, owner: { S: 'adr-cross-2n-local-test-v1' } };
type Command = GetItemCommand | PutItemCommand | DeleteItemCommand | TransactWriteItemsCommand;
export function localEpochKey(key: Record<string, AttributeValue> | undefined): void {
  requireSecurity(key && typeof key.PK?.S === 'string' && /^EPOCH#synthetic-[a-z0-9-]{1,100}$/.test(key.PK.S) &&
    typeof key.SK?.S === 'string' && (key.SK.S === 'META' || /^OP#synthetic-[a-z0-9-]{1,100}$/.test(key.SK.S)));
}
/** Fixed local endpoint/table; no env credentials, scans, table deletion or auth-table access. */
export class LocalEpochDatabase {
  readonly #client = new DynamoDBClient({ endpoint: SESSION_LOCAL_ENDPOINT, region: 'us-east-1',
    credentials: { accessKeyId: 'local', secretAccessKey: 'local' }, ignoreConfiguredEndpointUrls: true,
    maxAttempts: 1, requestHandler: { connectionTimeout: 1000, requestTimeout: 3000 } });
  constructor() {
    this.#client.middlewareStack.add(next => async args => {
      try { assertLocalSessionRequest(args.request); } catch { throw new OperationalSecurityError('DENIED'); }
      return next(args);
    }, { step: 'finalizeRequest', priority: 'high', name: 'adrEpochLocalOnly' });
  }
  async send(command: Command): Promise<{ Item?: Record<string, AttributeValue>; $metadata?: object }> {
    if (command instanceof TransactWriteItemsCommand) {
      requireSecurity(command.input.TransactItems?.length === 2);
      for (const i of command.input.TransactItems) {
        requireSecurity(i.Put && i.Put.TableName === EPOCH_LOCAL_TABLE && !i.Delete && !i.Update && !i.ConditionCheck);
        localEpochKey(i.Put.Item);
      }
    } else {
      requireSecurity(command.input.TableName === EPOCH_LOCAL_TABLE);
      if(command instanceof PutItemCommand) localEpochKey(command.input.Item);
      else if(command instanceof GetItemCommand || command instanceof DeleteItemCommand) localEpochKey(command.input.Key);
      else throw new OperationalSecurityError('DENIED');
    }
    try {
      if(command instanceof GetItemCommand) return await this.#client.send(command);
      if(command instanceof PutItemCommand) return await this.#client.send(command);
      if(command instanceof DeleteItemCommand) return await this.#client.send(command);
      if(command instanceof TransactWriteItemsCommand) return await this.#client.send(command);
      throw new Error();
    } catch(e) {
      const n = e instanceof Error ? e.name : '';
      if(n === 'ConditionalCheckFailedException') throw new OperationalSecurityError('CONFLICT');
      if(n === 'TransactionCanceledException' && e && typeof e === 'object' && 'CancellationReasons' in e &&
        Array.isArray(e.CancellationReasons) && e.CancellationReasons.some(r => r?.Code === 'ConditionalCheckFailed')) throw new OperationalSecurityError('CONFLICT');
      throw new OperationalSecurityError(command instanceof GetItemCommand ? 'UNAVAILABLE' : 'UNCERTAIN');
    }
  }
  async ready(createIfMissing = false): Promise<void> {
    try {
      let table: TableDescription | undefined;
      try { table = (await this.#client.send(new DescribeTableCommand({ TableName: EPOCH_LOCAL_TABLE }))).Table; }
      catch(e) {
        if(!(e instanceof Error) || e.name !== 'ResourceNotFoundException' || !createIfMissing) throw e;
        await this.#client.send(new CreateTableCommand(epochTableDefinition));
        // Only the creator writes ownership. Never adopt an existing unmarked table.
        await this.#client.send(new PutItemCommand({ TableName: EPOCH_LOCAL_TABLE, Item: ownerItem, ConditionExpression: 'attribute_not_exists(PK)' }));
        table = (await this.#client.send(new DescribeTableCommand({ TableName: EPOCH_LOCAL_TABLE }))).Table;
      }
      requireSecurity(table?.TableName === EPOCH_LOCAL_TABLE && table.TableStatus === 'ACTIVE' &&
        table.KeySchema?.length === 2 && table.AttributeDefinitions?.length === 2 &&
        epochTableDefinition.KeySchema.every(k => table!.KeySchema!.some(a => a.AttributeName === k.AttributeName && a.KeyType === k.KeyType)) &&
        table.AttributeDefinitions.every(a => ['PK', 'SK'].includes(a.AttributeName ?? '') && a.AttributeType === 'S') &&
        !table.GlobalSecondaryIndexes?.length && !table.LocalSecondaryIndexes?.length, 'DENIED');
      const owner = (await this.#client.send(new GetItemCommand({ TableName: EPOCH_LOCAL_TABLE,
        Key: { PK: ownerItem.PK, SK: ownerItem.SK }, ConsistentRead: true }))).Item;
      requireSecurity(JSON.stringify(owner) === JSON.stringify(ownerItem) || !!owner && Object.keys(owner).length === 3 &&
        owner.PK?.S === ownerItem.PK.S && owner.SK?.S === 'META' && owner.owner?.S === ownerItem.owner.S, 'DENIED');
      const ttl = (await this.#client.send(new DescribeTimeToLiveCommand({ TableName: EPOCH_LOCAL_TABLE }))).TimeToLiveDescription;
      requireSecurity(ttl?.TimeToLiveStatus === 'DISABLED', 'DENIED');
    } catch(e) { throw new OperationalSecurityError(e instanceof OperationalSecurityError ? e.code : 'UNAVAILABLE'); }
  }
  close() { this.#client.destroy(); }
}
