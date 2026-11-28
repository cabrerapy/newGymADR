import {
  CreateTableCommand, DeleteItemCommand, DescribeTableCommand, DescribeTimeToLiveCommand,
  DynamoDBClient, GetItemCommand, PutItemCommand, TransactWriteItemsCommand,
  UpdateTimeToLiveCommand,
  type TableDescription, type TimeToLiveDescription,
} from '@aws-sdk/client-dynamodb';
import { errorName, SessionRepositoryError, toSessionStorageError } from '../session/session-repository-error.js';

export const SESSION_LOCAL_ENDPOINT = 'http://127.0.0.1:8001';
export const SESSION_LOCAL_TABLE = 'adr-cross-auth-local';
export const sessionLocalTableDefinition = {
  TableName: SESSION_LOCAL_TABLE,
  BillingMode: 'PAY_PER_REQUEST' as const,
  AttributeDefinitions: [
    { AttributeName: 'PK', AttributeType: 'S' as const },
    { AttributeName: 'SK', AttributeType: 'S' as const },
  ],
  KeySchema: [
    { AttributeName: 'PK', KeyType: 'HASH' as const },
    { AttributeName: 'SK', KeyType: 'RANGE' as const },
  ],
};

export type LocalSessionCommand = CreateTableCommand | DescribeTableCommand |
  DescribeTimeToLiveCommand | UpdateTimeToLiveCommand | GetItemCommand |
  PutItemCommand | TransactWriteItemsCommand | DeleteItemCommand;

export interface LocalSessionResult {
  readonly Item?: import('@aws-sdk/client-dynamodb').GetItemCommandOutput['Item'];
  readonly Table?: TableDescription;
  readonly TimeToLiveDescription?: TimeToLiveDescription;
  readonly missing?: boolean;
  readonly $metadata?: object;
}

export function assertLocalSessionRequest(request: unknown): void {
  if (typeof request !== 'object' || request === null ||
      !('hostname' in request) || request.hostname !== '127.0.0.1' ||
      !('port' in request) || request.port !== 8001 ||
      !('protocol' in request) || request.protocol !== 'http:') {
    throw new SessionRepositoryError('LOCAL_CONFIGURATION');
  }
}

/** No configurable endpoint, region, credentials, logger or fallback provider. */
export class LocalSessionDatabase {
  readonly #client = new DynamoDBClient({
    endpoint: SESSION_LOCAL_ENDPOINT,
    region: 'us-east-1',
    credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
    ignoreConfiguredEndpointUrls: true,
    maxAttempts: 1,
    requestHandler: { connectionTimeout: 1_000, requestTimeout: 3_000 },
  });

  constructor() {
    this.#client.middlewareStack.add((next) => async (args) => {
      assertLocalSessionRequest(args.request);
      return next(args);
    }, { step: 'finalizeRequest', name: 'adrCrossSessionLocalOnly', priority: 'high' });
  }

  async send(command: LocalSessionCommand): Promise<LocalSessionResult> {
    if (command instanceof TransactWriteItemsCommand) {
      if (!command.input.TransactItems?.length || command.input.TransactItems.some((entry) =>
        !entry.Put || entry.Put.TableName !== SESSION_LOCAL_TABLE ||
        entry.Delete || entry.Update || entry.ConditionCheck)) {
        throw new SessionRepositoryError('LOCAL_CONFIGURATION');
      }
    } else if (command.input.TableName !== SESSION_LOCAL_TABLE) {
      throw new SessionRepositoryError('LOCAL_CONFIGURATION');
    }
    try {
      // Narrow commands individually to retain the SDK's operation-specific types.
      if (command instanceof GetItemCommand) return await this.#client.send(command);
      if (command instanceof PutItemCommand) return await this.#client.send(command);
      if (command instanceof TransactWriteItemsCommand) return await this.#client.send(command);
      if (command instanceof DescribeTableCommand) return await this.#client.send(command);
      if (command instanceof CreateTableCommand) return await this.#client.send(command);
      if (command instanceof DescribeTimeToLiveCommand) return await this.#client.send(command);
      if (command instanceof UpdateTimeToLiveCommand) return await this.#client.send(command);
      if (command instanceof DeleteItemCommand) return await this.#client.send(command);
      throw new SessionRepositoryError('LOCAL_CONFIGURATION');
    } catch (error) {
      if (error instanceof SessionRepositoryError) throw error;
      const name = errorName(error);
      if (command instanceof DescribeTableCommand && name === 'ResourceNotFoundException') {
        return { missing: true };
      }
      throw toSessionStorageError(error);
    }
  }

  close(): void { this.#client.destroy(); }
}

function assertSessionTable(table: TableDescription | undefined): void {
  const keys = table?.KeySchema;
  const attributes = table?.AttributeDefinitions;
  if (table?.TableName !== SESSION_LOCAL_TABLE || table.TableStatus !== 'ACTIVE' ||
      keys?.length !== 2 || attributes?.length !== 2 ||
      !keys.some((key) => key.AttributeName === 'PK' && key.KeyType === 'HASH') ||
      !keys.some((key) => key.AttributeName === 'SK' && key.KeyType === 'RANGE') ||
      !attributes.some((attribute) => attribute.AttributeName === 'PK' && attribute.AttributeType === 'S') ||
      !attributes.some((attribute) => attribute.AttributeName === 'SK' && attribute.AttributeType === 'S') ||
      (table.GlobalSecondaryIndexes?.length ?? 0) !== 0 ||
      (table.LocalSecondaryIndexes?.length ?? 0) !== 0) {
    throw new SessionRepositoryError('LOCAL_CONFIGURATION');
  }
}

/** Describe first. Never repairs, deletes or changes an existing table. */
export async function ensureLocalSessionTable(database: LocalSessionDatabase): Promise<void> {
  const existing = await database.send(new DescribeTableCommand({ TableName: SESSION_LOCAL_TABLE }));
  if (existing.missing) {
    await database.send(new CreateTableCommand(sessionLocalTableDefinition));
    let table: TableDescription | undefined;
    for (let attempt = 0; attempt < 20; attempt++) {
      table = (await database.send(new DescribeTableCommand({ TableName: SESSION_LOCAL_TABLE }))).Table;
      if (table?.TableStatus === 'ACTIVE') break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assertSessionTable(table);
    await database.send(new UpdateTimeToLiveCommand({
      TableName: SESSION_LOCAL_TABLE,
      TimeToLiveSpecification: { AttributeName: 'ttl', Enabled: true },
    }));
  } else {
    assertSessionTable(existing.Table);
  }
  const ttl = (await database.send(new DescribeTimeToLiveCommand({ TableName: SESSION_LOCAL_TABLE })))
    .TimeToLiveDescription;
  if (ttl?.AttributeName !== 'ttl' || ttl.TimeToLiveStatus !== 'ENABLED') {
    throw new SessionRepositoryError('LOCAL_CONFIGURATION');
  }
}
