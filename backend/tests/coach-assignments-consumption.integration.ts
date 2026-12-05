import type { GymCommand } from "../src/persistence/gym-local/database.js";
import assert from "node:assert/strict";
import { test, mock } from "node:test";
import {
  TransactGetItemsCommand,
  TransactWriteItemsCommand,
} from "@aws-sdk/client-dynamodb";
import { run, command } from "./coach-assignments-fixtures.js";
test("C2: count real SDK requests actions and strong reads per administrative use case", async (t) =>
  run(async (f) => {
    const s = await f.resource(),
      v = f.assignment(s.id);
    let calls: { name: string; input: unknown }[] = [];
    const first = f.db.send.bind(f.db),
      second = f.other.send.bind(f.other),
      control = f.auth.controlDb.send.bind(f.auth.controlDb);
    const one = mock.method(f.db, "send", async (c: GymCommand) => {
      calls.push({ name: c.constructor.name, input: c.input });
      return first(c);
    });
    const two = mock.method(f.other, "send", async (c: GymCommand) => {
      calls.push({ name: c.constructor.name, input: c.input });
      return second(c);
    });
    const three = mock.method(
      f.auth.controlDb,
      "send",
      async (c: Parameters<typeof f.auth.controlDb.send>[0]) => {
        calls.push({ name: c.constructor.name, input: c.input });
        return control(c);
      },
    );
    async function measure(
      name: string,
      work: () => Promise<unknown>,
      expected: {
        get: number;
        query: number;
        tg: number;
        tw: number;
        puts: number;
        conditions: number;
      },
    ) {
      calls = [];
      await work();
      const get = calls.filter((c) => c.name === "GetItemCommand"),
        query = calls.filter((c) => c.name === "QueryCommand"),
        tg = calls.filter((c) => c.name === "TransactGetItemsCommand"),
        tw = calls.filter((c) => c.name === "TransactWriteItemsCommand");
      const actions = tw.flatMap(
        (c) =>
          (c.input as TransactWriteItemsCommand["input"]).TransactItems ?? [],
      );
      const actual = {
        get: get.length,
        query: query.length,
        tg: tg.length,
        tw: tw.length,
        puts: actions.filter((a) => a.Put).length,
        conditions: actions.filter((a) => a.ConditionCheck).length,
      };
      assert.deepEqual(actual, expected);
      for (const c of [...get, ...query])
        assert.equal(
          (c.input as { ConsistentRead?: boolean }).ConsistentRead,
          true,
        );
      assert.ok(actions.every((a) => !a.Update && !a.Delete));
      t.diagnostic(
        JSON.stringify({
          case: name,
          ...actual,
          tgItems: tg.reduce(
            (n, c) =>
              n +
              ((c.input as TransactGetItemsCommand["input"]).TransactItems
                ?.length ?? 0),
            0,
          ),
          actions: actions.length,
        }),
      );
    }
    try {
      await measure("create", () => f.a.createAssignment(command(v)), {
        get: 14,
        query: 0,
        tg: 4,
        tw: 1,
        puts: 5,
        conditions: 7,
      });
      await measure(
        "get",
        () => f.b.getAssignment({ gymId: f.gym, id: v.id }),
        { get: 3, query: 0, tg: 1, tw: 0, puts: 0, conditions: 0 },
      );
      await measure(
        "list-by-coach",
        () =>
          f.a.listAssignments({
            gymId: f.gym,
            by: "coach",
            coachUserId: f.coach.id,
            page: { limit: 20 },
          }),
        { get: 3, query: 1, tg: 1, tw: 0, puts: 0, conditions: 0 },
      );
      await measure(
        "extend",
        () =>
          f.a.extendAssignment(
            command({
              gymId: f.gym,
              id: v.id,
              expectedVersion: 1,
              changes: { validUntil: f.after(14) },
            }),
          ),
        { get: 14, query: 0, tg: 4, tw: 1, puts: 5, conditions: 7 },
      );
      await measure(
        "revoke",
        () =>
          f.a.revokeAssignment(
            command({ gymId: f.gym, id: v.id, expectedVersion: 2 }),
          ),
        { get: 10, query: 0, tg: 3, tw: 1, puts: 5, conditions: 6 },
      );
      await measure("replay", () => f.b.createAssignment(command(v)), {
        get: 3,
        query: 0,
        tg: 1,
        tw: 0,
        puts: 0,
        conditions: 0,
      });
      await measure(
        "list-by-resource",
        () =>
          f.a.listAssignments({
            gymId: f.gym,
            by: "resource",
            targetKind: "schedule",
            targetId: s.id,
            page: { limit: 20 },
          }),
        { get: 3, query: 1, tg: 1, tw: 0, puts: 0, conditions: 0 },
      );
    } finally {
      one.mock.restore();
      two.mock.restore();
      three.mock.restore();
    }
    assert.equal(
      (await f.a.getAssignment({ gymId: f.gym, id: v.id })).status,
      "revoked",
    );
  }));
