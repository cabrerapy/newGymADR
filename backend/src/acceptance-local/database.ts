import {
  DynamoDBClient,
  GetItemCommand,
  PutItemCommand,
  DeleteItemCommand,
  TransactGetItemsCommand,
  TransactWriteItemsCommand,
  type AttributeValue,
} from '@aws-sdk/client-dynamodb';
import {
  LocalSessionDatabase,
  SESSION_LOCAL_ENDPOINT,
  SESSION_LOCAL_TABLE,
  assertLocalSessionRequest,
} from '../infrastructure/session-dynamodb-local.js';
import { assertOidcLocalReady } from '../oidc-local/repository.js';
import { LocalEpochDatabase, EPOCH_LOCAL_TABLE } from '../epoch-local/database.js';
import {
  OperationalSecurityError,
  reference,
  requireSecurity,
} from '../operational-security/epoch.js';
export type AcceptanceCommand =
  | GetItemCommand
  | PutItemCommand
  | DeleteItemCommand
  | TransactGetItemsCommand
  | TransactWriteItemsCommand;
/** Explicit two-table, fixture-namespace client. Does not relax either existing client's guards. */
export class LocalAcceptanceDatabase {
  readonly #client = new DynamoDBClient({
    endpoint: SESSION_LOCAL_ENDPOINT,
    region: 'us-east-1',
    credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
    ignoreConfiguredEndpointUrls: true,
    maxAttempts: 1,
    requestHandler: { connectionTimeout: 1000, requestTimeout: 3000 },
  });
  constructor(readonly namespace: string) {
    reference(namespace);
    this.#client.middlewareStack.add(
      (next) => async (args) => {
        try {
          assertLocalSessionRequest(args.request);
        } catch {
          throw new OperationalSecurityError('DENIED');
        }
        return next(args);
      },
      { step: 'finalizeRequest', priority: 'high', name: 'adrAcceptanceLocalOnly' },
    );
  }
  async ready() {
    const a = new LocalSessionDatabase(),
      b = new LocalEpochDatabase();
    try {
      await assertOidcLocalReady(a);
      await b.ready();
    } finally {
      a.close();
      b.close();
    }
  }
  private key(table: unknown, key: Record<string, AttributeValue> | undefined, write: boolean) {
    requireSecurity(key && typeof key.PK?.S === 'string' && typeof key.SK?.S === 'string');
    const { S: pk } = key.PK!,
      { S: sk } = key.SK!;
    const p =
      pk === `P#${this.namespace}` &&
      /^(GUARD#(user|family|session|attempt)#synthetic-[a-z0-9-]{1,100}|ACCEPT#synthetic-[a-z0-9-]{1,100}|REVOKE#synthetic-[a-z0-9-]{1,100})$/.test(
        sk!,
      );
    const result =
      pk === `P_ACCEPT#${this.namespace}` && /^OP#synthetic-[a-z0-9-]{1,100}$/.test(sk!);
    const session = pk!.startsWith(`SESSION#${this.namespace}-`) && sk === 'META';
    const control =
      !write &&
      pk === `EPOCH#${this.namespace}` &&
      (sk === 'META' || /^OP#synthetic-[a-z0-9-]{1,100}$/.test(sk!));
    requireSecurity(
      table === EPOCH_LOCAL_TABLE
        ? p || control
        : table === SESSION_LOCAL_TABLE && (result || session),
      'DENIED',
    );
    return `${table}:${pk}:${sk}`;
  }
  async send(
    command: AcceptanceCommand,
  ): Promise<{
    Item?: Record<string, AttributeValue>;
    Responses?: { Item?: Record<string, AttributeValue> }[];
    $metadata?: object;
  }> {
    const seen = new Set<string>();
    const check = (t: unknown, k: Record<string, AttributeValue> | undefined, w: boolean) => {
      const id = this.key(t, k, w);
      requireSecurity(!seen.has(id), 'DENIED');
      seen.add(id);
    };
    if (command instanceof TransactWriteItemsCommand) {
      requireSecurity(
        command.input.TransactItems &&
          command.input.TransactItems.length > 0 &&
          command.input.TransactItems.length <= 12,
      );
      for (const i of command.input.TransactItems) {
        requireSecurity(Object.keys(i).length === 1 && !i.Update && !i.Delete);
        if (i.Put) check(i.Put.TableName, i.Put.Item, true);
        else if (i.ConditionCheck) check(i.ConditionCheck.TableName, i.ConditionCheck.Key, false);
        else throw new OperationalSecurityError('DENIED');
      }
      requireSecurity(JSON.stringify(command.input).length < 65536);
    } else if (command instanceof TransactGetItemsCommand) {
      requireSecurity(
        command.input.TransactItems?.length && command.input.TransactItems.length <= 10,
      );
      for (const i of command.input.TransactItems) check(i.Get?.TableName, i.Get?.Key, false);
    } else if (command instanceof PutItemCommand)
      check(command.input.TableName, command.input.Item, true);
    else if (command instanceof GetItemCommand || command instanceof DeleteItemCommand)
      check(command.input.TableName, command.input.Key, command instanceof DeleteItemCommand);
    else throw new OperationalSecurityError('DENIED');
    try {
      if (command instanceof GetItemCommand) return await this.#client.send(command);
      if (command instanceof PutItemCommand) return await this.#client.send(command);
      if (command instanceof DeleteItemCommand) return await this.#client.send(command);
      if (command instanceof TransactGetItemsCommand) return await this.#client.send(command);
      if (command instanceof TransactWriteItemsCommand) return await this.#client.send(command);
      throw new Error();
    } catch (e) {
      const n = e instanceof Error ? e.name : '';
      if (
        n === 'ConditionalCheckFailedException' ||
        (n === 'TransactionCanceledException' &&
          e &&
          typeof e === 'object' &&
          'CancellationReasons' in e &&
          Array.isArray(e.CancellationReasons) &&
          e.CancellationReasons.some((r) => r?.Code === 'ConditionalCheckFailed'))
      )
        throw new OperationalSecurityError('CONFLICT');
      throw new OperationalSecurityError(
        command instanceof GetItemCommand || command instanceof TransactGetItemsCommand
          ? 'UNAVAILABLE'
          : 'UNCERTAIN',
      );
    }
  }
  close() {
    this.#client.destroy();
  }
}
