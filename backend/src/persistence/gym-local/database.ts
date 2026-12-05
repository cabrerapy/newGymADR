import {
  DynamoDBClient,
  GetItemCommand,
  QueryCommand,
  PutItemCommand,
  DeleteItemCommand,
  DescribeTableCommand,
  DescribeTimeToLiveCommand,
  TransactGetItemsCommand,
  TransactWriteItemsCommand,
  type AttributeValue,
} from "@aws-sdk/client-dynamodb";
import {
  SESSION_LOCAL_ENDPOINT,
  SESSION_LOCAL_TABLE,
  assertLocalSessionRequest,
} from "../../infrastructure/session-dynamodb-local.js";
import {
  EPOCH_LOCAL_TABLE,
  LocalEpochDatabase,
} from "../../epoch-local/database.js";
import { localTableDefinition } from "../../infrastructure/dynamodb-local.js";
import { demand, id } from "../../domain/gym/validation.js";
export const GYM_TABLE = "adr-cross-main";
export type Row = Record<string, AttributeValue>;
export type StorageCode =
  | "INVALID_RECORD"
  | "CONFLICT"
  | "UNCERTAIN"
  | "UNAVAILABLE"
  | "LIMIT"
  | "INVALID_CURSOR";
export class GymStorageError extends Error {
  constructor(readonly code: StorageCode) {
    super("La persistencia local de dominio no pudo completarse.");
    this.name = "GymStorageError";
  }
}
export type GymCommand =
  | GetItemCommand
  | PutItemCommand
  | DeleteItemCommand
  | QueryCommand
  | TransactGetItemsCommand
  | TransactWriteItemsCommand;
/** Three existing ADR tables; writes only main within the configured synthetic gym. */
export class LocalGymDatabase {
  readonly #client = new DynamoDBClient({
    endpoint: SESSION_LOCAL_ENDPOINT,
    region: "us-east-1",
    credentials: { accessKeyId: "local", secretAccessKey: "local" },
    ignoreConfiguredEndpointUrls: true,
    maxAttempts: 1,
    requestHandler: { connectionTimeout: 1000, requestTimeout: 3000 },
  });
  constructor(
    readonly gymId: string,
    readonly epochNamespace: string,
    readonly sessionRef: string,
  ) {
    for (const r of [gymId, epochNamespace, sessionRef]) {
      id(r);
      demand(r.startsWith("synthetic-"));
    }
    this.#client.middlewareStack.add(
      (next) => async (args) => {
        assertLocalSessionRequest(args.request);
        return next(args);
      },
      { step: "finalizeRequest", priority: "high", name: "adrGymLocalOnly" },
    );
  }
  private ownsPk(pk: unknown) {
    return (
      typeof pk === "string" &&
      (pk === `GYM#${this.gymId}` || pk.startsWith(`GYM#${this.gymId}#`))
    );
  }
  private key(table: unknown, key: Row | undefined, write: boolean) {
    demand(
      key && typeof key.PK?.S === "string" && typeof key.SK?.S === "string",
    );
    const pk = key.PK.S,
      sk = key.SK.S;
    const main =
      table === GYM_TABLE &&
      this.ownsPk(pk) &&
      sk.length > 0 &&
      sk.length < 1024;
    const b =
      !write &&
      table === EPOCH_LOCAL_TABLE &&
      ((pk === `EPOCH#${this.epochNamespace}` &&
        (sk === "META" || sk.startsWith("OP#synthetic-"))) ||
        (pk === `P#${this.epochNamespace}` && sk.startsWith("GUARD#")));
    const a =
      !write &&
      table === SESSION_LOCAL_TABLE &&
      pk === `SESSION#${this.sessionRef}` &&
      sk === "META";
    demand(main || b || a, "FORBIDDEN");
    return `${table}:${pk}:${sk}`;
  }
  async ready() {
    try {
      const { Table: t } = await this.#client.send(
        new DescribeTableCommand({ TableName: GYM_TABLE }),
      );
      demand(
        t?.TableName === GYM_TABLE &&
          t.TableStatus === "ACTIVE" &&
          t.KeySchema?.length === 2 &&
          t.KeySchema.some(
            (k) => k.AttributeName === "PK" && k.KeyType === "HASH",
          ) &&
          t.KeySchema.some(
            (k) => k.AttributeName === "SK" && k.KeyType === "RANGE",
          ),
      );
      for (const expected of localTableDefinition.GlobalSecondaryIndexes)
        demand(
          t.GlobalSecondaryIndexes?.some(
            (i) =>
              i.IndexName === expected.IndexName && i.IndexStatus === "ACTIVE",
          ),
        );
      const ttl = (
        await this.#client.send(
          new DescribeTimeToLiveCommand({ TableName: GYM_TABLE }),
        )
      ).TimeToLiveDescription;
      demand(
        ttl?.AttributeName === "expiresAt" &&
          ttl.TimeToLiveStatus === "ENABLED",
      );
      const b = new LocalEpochDatabase();
      try {
        await b.ready();
      } finally {
        b.close();
      }
    } catch {
      throw new GymStorageError("UNAVAILABLE");
    }
  }
  async send(command: GymCommand): Promise<{
    Item?: Row;
    Items?: Row[];
    LastEvaluatedKey?: Row;
    Responses?: { Item?: Row }[];
    $metadata?: object;
  }> {
    const seen = new Set<string>(),
      check = (t: unknown, k: Row | undefined, w: boolean) => {
        const key = this.key(t, k, w);
        demand(!seen.has(key));
        seen.add(key);
      };
    if (command instanceof TransactWriteItemsCommand) {
      demand(
        command.input.TransactItems?.length &&
          command.input.TransactItems.length <= 25,
      );
      for (const i of command.input.TransactItems) {
        demand(Object.keys(i).length === 1 && !i.Update);
        if (i.Put) check(i.Put.TableName, i.Put.Item, true);
        else if (i.Delete) check(i.Delete.TableName, i.Delete.Key, true);
        else if (i.ConditionCheck)
          check(i.ConditionCheck.TableName, i.ConditionCheck.Key, false);
        else demand(false);
      }
      if (JSON.stringify(command.input).length > 262144)
        throw new GymStorageError("LIMIT");
    } else if (command instanceof TransactGetItemsCommand) {
      demand(
        command.input.TransactItems?.length &&
          command.input.TransactItems.length <= 32,
      );
      for (const i of command.input.TransactItems)
        check(i.Get?.TableName, i.Get?.Key, false);
    } else if (command instanceof QueryCommand) {
      demand(
        command.input.TableName === GYM_TABLE &&
          !command.input.IndexName &&
          command.input.ConsistentRead === true &&
          command.input.KeyConditionExpression ===
            "PK = :pk AND begins_with(SK, :prefix)" &&
          this.ownsPk(command.input.ExpressionAttributeValues?.[":pk"]?.S),
      );
      if (command.input.ExclusiveStartKey)
        check(GYM_TABLE, command.input.ExclusiveStartKey, false);
    } else if (command instanceof PutItemCommand)
      check(command.input.TableName, command.input.Item, true);
    else if (
      command instanceof GetItemCommand ||
      command instanceof DeleteItemCommand
    )
      check(
        command.input.TableName,
        command.input.Key,
        command instanceof DeleteItemCommand,
      );
    else demand(false);
    try {
      if (command instanceof GetItemCommand)
        return await this.#client.send(command);
      if (command instanceof QueryCommand)
        return await this.#client.send(command);
      if (command instanceof PutItemCommand)
        return await this.#client.send(command);
      if (command instanceof DeleteItemCommand)
        return await this.#client.send(command);
      if (command instanceof TransactGetItemsCommand)
        return await this.#client.send(command);
      if (command instanceof TransactWriteItemsCommand)
        return await this.#client.send(command);
      throw new Error();
    } catch (e) {
      const name = e instanceof Error ? e.name : "";
      if (
        name === "ConditionalCheckFailedException" ||
        (name === "TransactionCanceledException" &&
          e &&
          typeof e === "object" &&
          "CancellationReasons" in e &&
          Array.isArray(e.CancellationReasons) &&
          e.CancellationReasons.some(
            (r) => r?.Code === "ConditionalCheckFailed",
          ))
      )
        throw new GymStorageError("CONFLICT");
      throw new GymStorageError(
        command instanceof GetItemCommand ||
          command instanceof QueryCommand ||
          command instanceof TransactGetItemsCommand
          ? "UNAVAILABLE"
          : "UNCERTAIN",
      );
    }
  }
  close() {
    this.#client.destroy();
  }
}

/** Preserve safe codes even when a transport/test seam throws a native error. */
export async function sendGym(
  db: Pick<LocalGymDatabase, "send">,
  command: GymCommand,
) {
  try {
    return await db.send(command);
  } catch (e) {
    if (e instanceof GymStorageError) throw new GymStorageError(e.code);
    if (
      e &&
      typeof e === "object" &&
      "name" in e &&
      e.name === "GymDomainError"
    )
      throw e;
    throw new GymStorageError(
      command instanceof GetItemCommand ||
        command instanceof QueryCommand ||
        command instanceof TransactGetItemsCommand
        ? "UNAVAILABLE"
        : "UNCERTAIN",
    );
  }
}
