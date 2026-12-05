import {
  GetItemCommand,
  QueryCommand,
  TransactWriteItemsCommand,
  type TransactWriteItem,
} from "@aws-sdk/client-dynamodb";
import { demand, whole, id } from "../../domain/gym/validation.js";

import type { PageRequest, Page } from "../../domain/gym/repositories.js";
import type { PortalCapability } from "../../contracts/identity.js";
import {
  sendGym,
  LocalGymDatabase,
  GYM_TABLE,
  GymStorageError,
  type Row,
} from "./database.js";
import { GymContext, type GymPersistenceContext } from "./context.js";
import {
  entityKey,
  decode,
  stable,
  check,
  cursor,
  nextCursor,
  type Kind,
  type Entities,
} from "./codec.js";
import { readBucket, assignmentBucket } from "./intervals.js";
export class GymStore {
  readonly ctx: GymContext;
  constructor(
    readonly db: LocalGymDatabase,
    options: GymPersistenceContext,
    private readonly evidence?: (
      writes: readonly TransactWriteItem[],
    ) => TransactWriteItem[],
  ) {
    this.ctx = new GymContext(db, options);
  }
  async raw(at: Row) {
    return (
      await sendGym(
        this.db,
        new GetItemCommand({
          TableName: GYM_TABLE,
          Key: at,
          ConsistentRead: true,
        }),
      )
    ).Item;
  }
  async load<K extends Kind>(
    kind: K,
    gym: string,
    ref: string,
    cap: PortalCapability,
  ) {
    this.ctx.authorize(gym, cap);
    id(ref);
    const at = entityKey(kind, gym, ref);
    const { conditions, items } = await this.ctx.snapshot(cap, [
      { table: GYM_TABLE, key: at },
    ]);
    const row = items[0];
    return {
      row,
      value: row ? decode(kind, gym, ref, row, this.ctx.policy) : null,
      conditions,
    };
  }
  async get<K extends Kind>(
    kind: K,
    gym: string,
    ref: string,
    cap: PortalCapability,
  ) {
    return (await this.load(kind, gym, ref, cap)).value;
  }
  async commit(writes: TransactWriteItem[], conditions: TransactWriteItem[]) {
    this.ctx.atCommit(conditions);
    const joined = [
      ...conditions,
      ...writes,
      ...(this.evidence?.(writes) ?? []),
    ];
    const seen = new Map<string, TransactWriteItem>();
    for (const op of joined) {
      const part = op.Put ?? op.Delete ?? op.ConditionCheck!;
      const at = op.Put?.Item ?? ("Key" in part ? part.Key : undefined);
      demand(at);
      const ref = `${part.TableName}:${at.PK!.S}:${at.SK!.S}`;
      const old = seen.get(ref);
      if (old) {
        demand(
          old.ConditionCheck && op.ConditionCheck && stable(old) === stable(op),
        );
        continue;
      }
      seen.set(ref, op);
    }
    await sendGym(
      this.db,
      new TransactWriteItemsCommand({ TransactItems: [...seen.values()] }),
    );
  }
  async page<K extends Kind>(
    kind: K,
    gym: string,
    pk: string,
    prefix: string,
    scope: string,
    request: PageRequest,
    cap: PortalCapability,
    filter: (v: Entities[K]) => boolean = () => true,
  ): Promise<Page<Entities[K]>> {
    this.ctx.authorize(gym, cap);
    whole(request.limit, 1, 20);
    const start = cursor(pk, prefix, scope, request.cursor);
    const result = await sendGym(
      this.db,
      new QueryCommand({
        TableName: GYM_TABLE,
        KeyConditionExpression: "PK = :pk AND begins_with(SK, :prefix)",
        ExpressionAttributeValues: {
          ":pk": { S: pk },
          ":prefix": { S: prefix },
        },
        ConsistentRead: true,
        Limit: request.limit,
        ...(start ? { ExclusiveStartKey: start } : {}),
      }),
    );
    const rows = result.Items ?? [];
    const refs = rows.map((r) => {
      try {
        const v = JSON.parse(r.payload!.S!);
        const at = { PK: r.PK!, SK: r.SK! };
        return decode(kind, gym, v.id, r, this.ctx.policy, at);
      } catch {
        throw new GymStorageError("INVALID_RECORD");
      }
    });
    // Query is discovery, not authorization. Re-read canonical rows with the auth snapshot.
    const { items } = await this.ctx.snapshot(
      cap,
      refs.map((v) => ({ table: GYM_TABLE, key: entityKey(kind, gym, v.id) })),
    );
    const output: Entities[K][] = [];
    for (let i = 0; i < refs.length; i++) {
      if (!items[i]) throw new GymStorageError("INVALID_RECORD");
      const value = decode(kind, gym, refs[i]!.id, items[i], this.ctx.policy);
      if (value.version === refs[i]!.version && filter(value))
        output.push(value);
    }
    const next = nextCursor(result.LastEvaluatedKey, scope);
    return { items: output, ...(next ? { nextCursor: next } : {}) };
  }
  /** Canonical assignment guarded in the eventual transaction; registry never authorizes by itself. */
  async assignment(
    targetKind: "schedule" | "occurrence",
    targetId: string,
    coachId: string,
    startsAt?: string,
    endsAt?: string,
  ) {
    const probe = {
      id: "probe",
      gymId: this.db.gymId,
      coachUserId: coachId,
      targetKind,
      targetId,
      validFrom: "2000-01-01T00:00:00.000Z",
      status: "active" as const,
      createdAt: "2000-01-01T00:00:00.000Z",
      updatedAt: "2000-01-01T00:00:00.000Z",
      version: 1,
    };
    const at = assignmentBucket(probe),
      registry = readBucket(await this.raw(at), at);
    const now = this.ctx.now();
    for (const i of registry.intervals) {
      if (
        startsAt
          ? !(i.startsAt <= startsAt && i.endsAt >= endsAt!)
          : i.endsAt <= now
      )
        continue;
      const row = await this.raw(entityKey("assignment", this.db.gymId, i.id));
      const a = decode("assignment", this.db.gymId, i.id, row, this.ctx.policy);
      demand(
        a.status === "active" &&
          a.targetId === targetId &&
          a.targetKind === targetKind &&
          a.coachUserId === coachId,
        "UNASSIGNED",
      );
      demand(
        a.validFrom === i.startsAt &&
          (a.validUntil ?? "9999-12-31T23:59:59.999Z") === i.endsAt,
        "UNASSIGNED",
      );
      return { value: a, row: row!, condition: check(GYM_TABLE, row!) };
    }
    demand(false, "UNASSIGNED");
  }
}
