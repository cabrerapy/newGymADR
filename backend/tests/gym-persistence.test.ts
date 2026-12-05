import assert from "node:assert/strict";
import { test } from "node:test";
import {
  GetItemCommand,
  PutItemCommand,
  QueryCommand,
  TransactWriteItemsCommand,
} from "@aws-sdk/client-dynamodb";
import {
  LocalGymDatabase,
  GYM_TABLE,
  sendGym,
} from "../src/persistence/gym-local/database.js";
import {
  cursor,
  nextCursor,
  key,
  record,
  decode,
  encode,
} from "../src/persistence/gym-local/codec.js";
import {
  readBucket,
  MAX_INTERVALS,
} from "../src/persistence/gym-local/intervals.js";
import { registerStudent } from "../src/domain/gym/students.js";
import { admin, gym, now, policy } from "./gym-domain-fixtures.js";
const value = registerStudent(
  {
    id: "synthetic-student",
    gymId: gym,
    givenName: "Persona",
    familyName: "Sintetica",
  },
  admin,
  now,
  { byId: null, byUser: null },
);
test("004B: codec rejects extra attributes, schema and version mismatch", () => {
  const row = encode("student", value, policy);
  for (const invalid of [
    { ...row, unexpected: { S: "x" } },
    { ...row, schemaVersion: { N: "2" } },
    { ...row, version: { N: "2" } },
  ])
    assert.throws(() => decode("student", gym, value.id, invalid, policy), {
      code: "INVALID_RECORD",
    });
});
test("004B: codec rejects an identity moved to a different key or gym", () => {
  const row = encode("student", value, policy);
  assert.throws(() => decode("student", gym, "synthetic-other", row, policy), {
    code: "INVALID_RECORD",
  });
  assert.throws(
    () => decode("student", "synthetic-other", value.id, row, policy),
    { code: "INVALID_RECORD" },
  );
});
test("004B: cursor cannot change tenant, prefix or filter scope", () => {
  const at = key(gym, "STUDENT#synthetic-a"),
    token = nextCursor(at, "students:all")!;
  assert.deepEqual(cursor(at.PK!.S!, "STUDENT#", "students:all", token), at);
  for (const args of [
    ["GYM#synthetic-other", "STUDENT#", "students:all"],
    [at.PK!.S!, "SCHEDULE#", "students:all"],
    [at.PK!.S!, "STUDENT#", "students:inactive"],
  ])
    assert.throws(() => cursor(args[0]!, args[1]!, args[2]!, token), {
      code: "INVALID_CURSOR",
    });
});
test("004B: malformed cursors rejected without reflecting input", () => {
  for (const token of [
    "@@",
    "a".repeat(4096),
    Buffer.from('{"v":1}').toString("base64url"),
  ])
    assert.throws(() => cursor("GYM#synthetic-x", "STUDENT#", "all", token), {
      code: "INVALID_CURSOR",
    });
});
test("004B: interval registry rejects duplicate IDs and invalid dates", () => {
  const at = key(gym, "META"),
    i = {
      id: "synthetic-a",
      startsAt: now,
      endsAt: "2026-01-02T00:00:00.000Z",
    };
  for (const intervals of [
    [i, i],
    [{ ...i, endsAt: now }],
    [{ ...i, startsAt: "invalid" }],
    Array.from({ length: MAX_INTERVALS + 1 }, (_, n) => ({
      ...i,
      id: `synthetic-${n}`,
    })),
  ])
    assert.throws(
      () => readBucket(record(at, "gym-intervals-v1", { intervals }, 1), at),
      { code: "INVALID_RECORD" },
    );
});
test("004B: payload size has an explicit local limit", () =>
  assert.throws(
    () => record(key(gym, "META"), "test", { data: "x".repeat(65537) }, 1),
    { code: "LIMIT" },
  ));
async function guarded(fn: (db: LocalGymDatabase) => Promise<void>) {
  const db = new LocalGymDatabase(
    "synthetic-gym",
    "synthetic-ns",
    "synthetic-session",
  );
  try {
    await fn(db);
  } finally {
    db.close();
  }
}
test("004B: adapter rejects cross-tenant requests before network", () =>
  guarded(async (db) => {
    await assert.rejects(
      db.send(
        new GetItemCommand({
          TableName: GYM_TABLE,
          Key: key("synthetic-other", "META"),
        }),
      ),
    );
    await assert.rejects(
      db.send(
        new PutItemCommand({
          TableName: "other-table",
          Item: key("synthetic-gym", "META"),
        }),
      ),
    );
  }));
test("004B: adapter rejects GSI authority and cross-table mutation", () =>
  guarded(async (db) => {
    await assert.rejects(
      db.send(
        new QueryCommand({
          TableName: GYM_TABLE,
          IndexName: "gsi-by-class-date",
        }),
      ),
    );
    await assert.rejects(
      db.send(
        new TransactWriteItemsCommand({
          TransactItems: [
            {
              Put: {
                TableName: "adr-cross-auth-local",
                Item: key("synthetic-gym", "META"),
              },
            },
          ],
        }),
      ),
    );
  }));
test("004B: adapter rejects duplicate transaction keys and excessive actions", () =>
  guarded(async (db) => {
    const p = {
      Put: { TableName: GYM_TABLE, Item: key("synthetic-gym", "META") },
    };
    await assert.rejects(
      db.send(new TransactWriteItemsCommand({ TransactItems: [p, p] })),
    );
    await assert.rejects(
      db.send(
        new TransactWriteItemsCommand({ TransactItems: Array(26).fill(p) }),
      ),
    );
  }));
test("004B: synthetic-only construction prevents operational reuse", () =>
  assert.throws(
    () => new LocalGymDatabase("real-gym", "synthetic-ns", "synthetic-session"),
  ));
test("004B: unknown transport errors expose no sensitive text", () =>
  guarded(async (db) => {
    db.send = async () => {
      throw new Error("sensitive transport details");
    };
    for (const command of [
      new GetItemCommand({ TableName: GYM_TABLE, Key: key(gym, "META") }),
      new PutItemCommand({ TableName: GYM_TABLE, Item: key(gym, "META") }),
    ])
      await assert.rejects(sendGym(db, command), (e: unknown) => {
        assert.ok(e instanceof Error);
        assert.ok(!e.message.includes("sensitive"));
        return true;
      });
  }));
