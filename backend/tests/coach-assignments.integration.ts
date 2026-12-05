import type { GymCommand } from "../src/persistence/gym-local/database.js";
import assert from "node:assert/strict";
import { test, mock } from "node:test";
import { TransactWriteItemsCommand } from "@aws-sdk/client-dynamodb";
import {
  run,
  command,
  paused,
  type CoachFixture,
} from "./coach-assignments-fixtures.js";
import { actor } from "./gym-domain-fixtures.js";
import { CoachAssignmentServices } from "../src/application/gym/coach-assignments.js";
import { administrativeKey } from "../src/persistence/gym-local/administrative.js";
import {
  entityKey,
  assignmentRows,
  stable,
} from "../src/persistence/gym-local/codec.js";
import {
  assignmentBucket,
  readBucket,
} from "../src/persistence/gym-local/intervals.js";
import {
  changeScheduleStatus,
  createOccurrence,
} from "../src/domain/gym/classes.js";
import { assignCoach } from "../src/domain/gym/assignments.js";
import { occurrenceRows } from "../src/persistence/gym-local/codec.js";
const evidence = (
  f: CoachFixture,
  kind: "assignment.create" | "assignment.extend" | "assignment.revoke",
  operationId = "synthetic-operation",
) => administrativeKey({ gymId: f.gym, kind, operationId });
function one(values: PromiseSettledResult<unknown>[]) {
  assert.equal(values.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(values.filter((r) => r.status === "rejected").length, 1);
}
/** Resource fixture only: no generation/activation service is introduced. */
async function occurrenceResource(f: CoachFixture) {
  const id = "synthetic-existing-class",
    link = assignCoach(
      {
        ...f.assignment(id, "synthetic-fixture-link"),
        targetKind: "occurrence",
      },
      f.coach,
      { id, gymId: f.gym, kind: "occurrence" },
      f.admin,
      f.now(),
    );
  const o = createOccurrence(
    {
      id,
      gymId: f.gym,
      title: "Clase fixture sintetica",
      localDate: f.date,
      startTime: "08:00",
      durationMinutes: 60,
      capacity: 10,
      coachUserId: f.coach.id,
    },
    f.admin,
    link,
    f.options.policy,
    f.now(),
    [],
  );
  for (const row of occurrenceRows(o, f.options.policy)) {
    f.own(row);
    await f.rawPut(row);
  }
  return o;
}
test("C2: existing occurrence accepts only its responsible coach with complete coverage", () =>
  run(async (f) => {
    const o = await occurrenceResource(f),
      v = { ...f.assignment(o.id), targetKind: "occurrence" as const };
    await f.a.createAssignment(command(v));
    assert.equal(
      (await f.b.getAssignment({ gymId: f.gym, id: v.id })).targetId,
      o.id,
    );
    assert.deepEqual(await f.repositories.occurrences.get(f.gym, o.id), o);
  }));
test("C2: occurrence assignment cannot substitute coach or cover only part of class", () =>
  run(async (f) => {
    const o = await occurrenceResource(f);
    for (const patch of [
      { coachUserId: f.coach2.id },
      { validUntil: o.startsAt },
    ]) {
      const v = {
        ...f.assignment(o.id),
        targetKind: "occurrence" as const,
        ...patch,
      };
      await assert.rejects(f.a.createAssignment(command(v)));
      assert.equal(await f.pa.assignments.get(f.gym, v.id), null);
    }
    assert.deepEqual(await f.repositories.occurrences.get(f.gym, o.id), o);
    assert.equal(await f.read(evidence(f, "assignment.create")), undefined);
  }));
test("C2: ADMIN creates and retrieves canonical assignment and minimal evidence", () =>
  run(async (f) => {
    const s = await f.resource(),
      v = f.assignment(s.id);
    assert.equal((await f.a.createAssignment(command(v))).version, 1);
    const saved = await f.b.getAssignment({ gymId: f.gym, id: v.id });
    assert.equal(saved.lifecycle, "effective");
    assert.equal(saved.coachUserId, v.coachUserId);
    assert.ok(await f.read(evidence(f, "assignment.create")));
    assert.equal((await f.pb.schedules.get(f.gym, s.id))!.status, "draft");
    assert.equal(
      (
        await f.repositories.occurrences.listByDate(f.gym, f.date, {
          limit: 20,
        })
      ).items.length,
      0,
    );
  }));
test("C2: non-ADMIN profiles and missing capability cannot assign", () =>
  run(async (f) => {
    const s = await f.resource(),
      v = f.assignment(s.id);
    for (const role of ["COACH", "STUDENT", "COMMUNITY_MANAGER"] as const) {
      const service = new CoachAssignmentServices(
        f.pa,
        { ...f.context, actor: actor(role, f.gym, f.auth.c.userRef) },
        f.directory,
      );
      await assert.rejects(service.createAssignment(command(v)), {
        code: "FORBIDDEN",
      });
    }
    const service = new CoachAssignmentServices(
      f.pa,
      {
        ...f.context,
        actor: {
          ...f.admin,
          identity: { ...f.admin.identity!, capabilities: [] },
        },
      },
      f.directory,
    );
    await assert.rejects(service.createAssignment(command(v)), {
      code: "FORBIDDEN",
    });
    assert.equal(await f.pa.assignments.get(f.gym, v.id), null);
  }));
test("C2: absent inactive non-COACH and foreign-gym directory identities reject", () =>
  run(async (f) => {
    const s = await f.resource();
    for (const user of [
      null,
      { ...f.coach, status: "inactive" as const },
      actor("STUDENT", f.gym, f.coach.id).user!,
      { ...f.coach, gymId: "synthetic-foreign" },
    ]) {
      f.users.delete(f.coach.id);
      if (user) f.users.set(f.coach.id, user);
      const v = f.assignment(s.id);
      await assert.rejects(f.a.createAssignment(command(v)));
      assert.equal(await f.pa.assignments.get(f.gym, v.id), null);
    }
  }));
test("C2: wrong gym rejects queries and commands", () =>
  run(async (f) => {
    const s = await f.resource();
    await assert.rejects(
      f.a.createAssignment(
        command({ ...f.assignment(s.id), gymId: "synthetic-foreign" }),
      ),
      { code: "FORBIDDEN" },
    );
    await assert.rejects(
      f.a.listAssignments({
        gymId: "synthetic-foreign",
        by: "coach",
        coachUserId: f.coach.id,
        page: { limit: 1 },
      }),
      { code: "FORBIDDEN" },
    );
  }));
test("C2: missing resource invalid kind archived schedule and missing occurrence reject", () =>
  run(async (f) => {
    const s = await f.resource();
    await f.repositories.schedules.replace(
      changeScheduleStatus(
        s,
        "archived",
        1,
        f.admin,
        f.options.policy,
        f.now(),
      ),
      1,
    );
    for (const v of [
      f.assignment(s.id),
      { ...f.assignment("synthetic-missing") },
      { ...f.assignment(s.id), targetKind: "gym" },
      { ...f.assignment("synthetic-missing"), targetKind: "occurrence" },
    ])
      await assert.rejects(f.a.createAssignment(command(v as never)));
    assert.equal(await f.read(evidence(f, "assignment.create")), undefined);
  }));
test("C2: malformed reversed expired and zero-length validity reject", () =>
  run(async (f) => {
    const s = await f.resource();
    for (const patch of [
      { validFrom: "invalid" },
      { validUntil: f.now() },
      { validFrom: f.after(4), validUntil: f.after(3) },
      { validUntil: "2020-01-01T00:00:00.000Z" },
    ])
      await assert.rejects(
        f.a.createAssignment(command({ ...f.assignment(s.id), ...patch })),
      );
    assert.equal(
      (
        await f.a.listAssignments({
          gymId: f.gym,
          by: "resource",
          targetKind: "schedule",
          targetId: s.id,
          page: { limit: 20 },
        })
      ).items.length,
      0,
    );
  }));
test("C2: duplicate identity with another command never overwrites", () =>
  run(async (f) => {
    const s = await f.resource(),
      v = f.assignment(s.id);
    await f.a.createAssignment(command(v));
    await assert.rejects(
      f.b.createAssignment(command(v, "synthetic-another")),
      { code: "DUPLICATE" },
    );
    assert.equal(
      (await f.b.getAssignment({ gymId: f.gym, id: v.id })).version,
      1,
    );
  }));
test("C2: concurrent overlapping administrative link has one winner", () =>
  run(async (f) => {
    const s = await f.resource(),
      a = f.assignment(s.id),
      b = f.assignment(s.id);
    one(
      await Promise.allSettled([
        f.a.createAssignment(command(a, "synthetic-a")),
        f.b.createAssignment(command(b, "synthetic-b")),
      ]),
    );
    const rows = await Promise.all([
      f.pa.assignments.get(f.gym, a.id),
      f.pb.assignments.get(f.gym, b.id),
    ]);
    assert.equal(rows.filter(Boolean).length, 1);
    const at = assignmentBucket(rows.find(Boolean)!);
    assert.equal(readBucket(await f.read(at), at).intervals.length, 1);
  }));
test("C2: distinct administrative resources coexist without reserving coach class time", () =>
  run(async (f) => {
    const p = await f.resource(),
      q = await f.resource();
    await Promise.all([
      f.a.createAssignment(command(f.assignment(p.id), "synthetic-a")),
      f.b.createAssignment(command(f.assignment(q.id), "synthetic-b")),
    ]);
    assert.equal(
      (
        await f.a.listAssignments({
          gymId: f.gym,
          by: "coach",
          coachUserId: f.coach.id,
          page: { limit: 20 },
        })
      ).items.length,
      2,
    );
    assert.equal(
      (
        await f.repositories.occurrences.listByDate(f.gym, f.date, {
          limit: 20,
        })
      ).items.length,
      0,
    );
  }));
test("C2: missing assignment is an explicit NOT_FOUND", () =>
  run(async (f) => {
    await assert.rejects(
      f.a.getAssignment({ gymId: f.gym, id: "synthetic-missing" }),
      { code: "NOT_FOUND" },
    );
  }));
test("C2: by-coach pagination includes future and revoked links in stable ID order", () =>
  run(async (f) => {
    const s = await f.resource();
    for (let i = 0; i < 3; i++) {
      const v = {
        ...f.assignment(s.id, `synthetic-${i}`),
        validFrom: f.after(1 + i * 3),
        validUntil: f.after(3 + i * 3),
      };
      await f.a.createAssignment(command(v, `synthetic-create-${i}`));
      if (i === 1)
        await f.a.revokeAssignment(
          command(
            { gymId: f.gym, id: v.id, expectedVersion: 1 },
            "synthetic-revoke",
          ),
        );
    }
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await f.b.listAssignments({
        gymId: f.gym,
        by: "coach",
        coachUserId: f.coach.id,
        page: { limit: 1, ...(cursor ? { cursor } : {}) },
      });
      ids.push(...page.items.map((v) => v.id));
      cursor = page.nextCursor;
    } while (cursor);
    assert.deepEqual(ids, ["synthetic-0", "synthetic-1", "synthetic-2"]);
    assert.equal(
      (await f.a.getAssignment({ gymId: f.gym, id: "synthetic-0" })).lifecycle,
      "upcoming",
    );
    assert.equal(
      (await f.a.getAssignment({ gymId: f.gym, id: "synthetic-1" })).lifecycle,
      "revoked",
    );
  }));
test("C2: elapsed finite link is expired in projection without rewriting its status", () =>
  run(async (f) => {
    const s = await f.resource(),
      v = {
        ...f.assignment(s.id),
        validUntil: new Date(Date.parse(f.now()) + 60000).toISOString(),
      };
    await f.a.createAssignment(command(v));
    f.setNow(new Date(Date.parse(f.now()) + 120000).toISOString());
    assert.equal(
      (await f.b.getAssignment({ gymId: f.gym, id: v.id })).lifecycle,
      "expired",
    );
    assert.equal((await f.pb.assignments.get(f.gym, v.id))!.status, "active");
    await assert.rejects(
      f.a.extendAssignment(
        command({
          gymId: f.gym,
          id: v.id,
          expectedVersion: 1,
          changes: { validUntil: f.after(10) },
        }),
      ),
      { code: "INVALID_TRANSITION" },
    );
  }));
test("C2: valid extension updates canonical edges registry and receipt atomically", () =>
  run(async (f) => {
    const s = await f.resource(),
      v = f.assignment(s.id);
    await f.a.createAssignment(command(v));
    const before = (await f.pa.assignments.get(f.gym, v.id))!,
      until = f.after(14);
    await f.a.extendAssignment(
      command({
        gymId: f.gym,
        id: v.id,
        expectedVersion: 1,
        changes: { validUntil: until },
      }),
    );
    const saved = (await f.pb.assignments.get(f.gym, v.id))!;
    assert.equal(saved.version, 2);
    assert.equal(saved.validUntil, until);
    assert.equal(saved.validFrom, before.validFrom);
    assert.equal(saved.createdAt, before.createdAt);
    for (const row of assignmentRows(saved, f.options.policy))
      assert.deepEqual(await f.read(row), row);
    const at = assignmentBucket(saved);
    assert.equal(readBucket(await f.read(at), at).intervals[0]!.endsAt, until);
    assert.ok(await f.read(evidence(f, "assignment.extend")));
  }));
test("C2: immutable fields shortening and open-ended window edits reject", () =>
  run(async (f) => {
    const s = await f.resource(),
      v = f.assignment(s.id);
    await f.a.createAssignment(command(v));
    for (const changes of [
      { coachUserId: f.coach2.id },
      { targetId: "synthetic-other" },
      { validFrom: f.after(1) },
      { status: "revoked" },
      { validUntil: f.after(3) },
    ])
      await assert.rejects(
        f.a.extendAssignment(
          command({
            gymId: f.gym,
            id: v.id,
            expectedVersion: 1,
            changes,
          } as never),
        ),
      );
    assert.equal(
      (await f.b.getAssignment({ gymId: f.gym, id: v.id })).version,
      1,
    );
  }));
test("C2: concurrent extensions have one CAS winner", () =>
  run(async (f) => {
    const s = await f.resource(),
      v = f.assignment(s.id);
    await f.a.createAssignment(command(v));
    const base = { gymId: f.gym, id: v.id, expectedVersion: 1 };
    one(
      await Promise.allSettled([
        f.a.extendAssignment(
          command(
            { ...base, changes: { validUntil: f.after(10) } },
            "synthetic-a",
          ),
        ),
        f.b.extendAssignment(
          command(
            { ...base, changes: { validUntil: f.after(14) } },
            "synthetic-b",
          ),
        ),
      ]),
    );
    assert.equal(
      (await f.b.getAssignment({ gymId: f.gym, id: v.id })).version,
      2,
    );
  }));
test("C2: extension cannot overlap a later administrative window", () =>
  run(async (f) => {
    const s = await f.resource(),
      v = f.assignment(s.id);
    await f.a.createAssignment(command(v));
    await f.a.createAssignment(
      command(
        {
          ...f.assignment(s.id),
          validFrom: f.after(7),
          validUntil: f.after(14),
        },
        "synthetic-later",
      ),
    );
    await assert.rejects(
      f.a.extendAssignment(
        command({
          gymId: f.gym,
          id: v.id,
          expectedVersion: 1,
          changes: { validUntil: f.after(10) },
        }),
      ),
    );
    assert.equal(
      (await f.b.getAssignment({ gymId: f.gym, id: v.id })).validUntil,
      v.validUntil,
    );
    assert.equal(await f.read(evidence(f, "assignment.extend")), undefined);
  }));
test("C2: revoke preserves history and does not revoke global user permissions", () =>
  run(async (f) => {
    const s = await f.resource(),
      v = f.assignment(s.id);
    await f.a.createAssignment(command(v));
    const userBefore = stable(f.users.get(f.coach.id));
    await f.a.revokeAssignment(
      command({ gymId: f.gym, id: v.id, expectedVersion: 1 }),
    );
    const saved = await f.b.getAssignment({ gymId: f.gym, id: v.id });
    assert.equal(saved.status, "revoked");
    assert.equal(saved.validFrom, v.validFrom);
    assert.equal(saved.validUntil, v.validUntil);
    assert.equal(stable(f.users.get(f.coach.id)), userBefore);
    assert.ok(await f.read(evidence(f, "assignment.create")));
    assert.ok(await f.read(evidence(f, "assignment.revoke")));
  }));
test("C2: independent concurrent revocations with distinct operations have one winner", () =>
  run(async (f) => {
    const s = await f.resource(),
      v = f.assignment(s.id);
    await f.a.createAssignment(command(v));
    const input = { gymId: f.gym, id: v.id, expectedVersion: 1 };
    one(
      await Promise.allSettled([
        f.a.revokeAssignment(command(input, "synthetic-a")),
        f.b.revokeAssignment(command(input, "synthetic-b")),
      ]),
    );
    assert.equal(
      (await f.a.getAssignment({ gymId: f.gym, id: v.id })).version,
      2,
    );
    assert.equal(
      (await f.a.getAssignment({ gymId: f.gym, id: v.id })).status,
      "revoked",
    );
  }));
test("C2: extension racing revocation cannot overwrite the winner", () =>
  run(async (f) => {
    const s = await f.resource(),
      v = f.assignment(s.id);
    await f.a.createAssignment(command(v));
    one(
      await Promise.allSettled([
        f.a.extendAssignment(
          command(
            {
              gymId: f.gym,
              id: v.id,
              expectedVersion: 1,
              changes: { validUntil: f.after(14) },
            },
            "synthetic-extend",
          ),
        ),
        f.b.revokeAssignment(
          command(
            { gymId: f.gym, id: v.id, expectedVersion: 1 },
            "synthetic-revoke",
          ),
        ),
      ]),
    );
    const saved = (await f.pa.assignments.get(f.gym, v.id))!;
    assert.equal(saved.version, 2);
    assert.ok(saved.status === "revoked" || saved.validUntil === f.after(14));
  }));
test("C2: revocation fences a schedule activation prepared with old assignment", () =>
  run(async (f) => {
    const s = await f.resource(),
      v = f.assignment(s.id);
    await f.a.createAssignment(command(v));
    const a = (await f.pa.assignments.get(f.gym, v.id))!,
      next = changeScheduleStatus(
        s,
        "active",
        1,
        f.admin,
        f.options.policy,
        f.now(),
        a,
      );
    const result = await paused(
      f,
      () => f.repositories.schedules.replace(next, 1),
      () =>
        f.b.revokeAssignment(
          command({ gymId: f.gym, id: v.id, expectedVersion: 1 }),
        ),
    );
    assert.equal(result.ok, false);
    assert.equal((await f.pb.schedules.get(f.gym, s.id))!.status, "draft");
  }));
test("C2: resource archived after validation invalidates prepared assignment write", () =>
  run(async (f) => {
    const s = await f.resource(),
      v = f.assignment(s.id);
    const result = await paused(
      f,
      () => f.a.createAssignment(command(v)),
      () =>
        f.otherRepositories.schedules.replace(
          changeScheduleStatus(
            s,
            "archived",
            1,
            f.admin,
            f.options.policy,
            f.now(),
          ),
          1,
        ),
    );
    assert.equal(result.ok, false);
    assert.equal(await f.pa.assignments.get(f.gym, v.id), null);
    assert.equal(await f.read(evidence(f, "assignment.create")), undefined);
  }));
for (const event of ["revoke", "epoch"] as const)
  test(`C2: ${event} fences entity edges registry and evidence`, () =>
    run(async (f) => {
      const s = await f.resource(),
        v = f.assignment(s.id);
      const result = await paused(
        f,
        () => f.a.createAssignment(command(v)),
        () =>
          event === "revoke"
            ? f.auth.revoke("user")
            : f.auth.transition("block"),
      );
      assert.equal(result.ok, false);
      assert.equal(
        await f.read(entityKey("assignment", f.gym, v.id)),
        undefined,
      );
      assert.equal(
        await f.read(
          assignmentBucket({
            ...v,
            status: "active",
            version: 1,
            createdAt: f.now(),
            updatedAt: f.now(),
          }),
        ),
        undefined,
      );
      assert.equal(await f.read(evidence(f, "assignment.create")), undefined);
    }));
test("C2: equivalent command replay and incompatible key reuse preserve evidence", () =>
  run(async (f) => {
    const s = await f.resource(),
      v = f.assignment(s.id);
    await f.a.createAssignment(command(v));
    assert.equal((await f.b.createAssignment(command(v))).replayed, true);
    await assert.rejects(
      f.b.createAssignment(command({ ...v, validUntil: f.after(14) })),
      { code: "IDEMPOTENCY_CONFLICT" },
    );
    assert.equal(
      (await f.a.getAssignment({ gymId: f.gym, id: v.id })).version,
      1,
    );
  }));
test("C2: concurrent identical command converges to one evidence and one mutation", () =>
  run(async (f) => {
    const s = await f.resource(),
      v = f.assignment(s.id);
    const values = await Promise.all([
      f.a.createAssignment(command(v)),
      f.b.createAssignment(command(v)),
    ]);
    assert.deepEqual(values.map((r) => r.replayed).sort(), [false, true]);
    assert.equal(
      (await f.a.getAssignment({ gymId: f.gym, id: v.id })).version,
      1,
    );
  }));
test("C2: receipt collision leaves no partial entity edge or registry", () =>
  run(async (f) => {
    const s = await f.resource(),
      v = f.assignment(s.id),
      at = evidence(f, "assignment.create");
    f.own(at);
    const result = await paused(
      f,
      () => f.a.createAssignment(command(v)),
      () => f.rawPut({ ...at, corrupt: { S: "synthetic-corrupt" } }),
    );
    assert.equal(result.ok, false);
    const candidate = {
      ...v,
      status: "active" as const,
      version: 1,
      createdAt: f.now(),
      updatedAt: f.now(),
    };
    for (const row of assignmentRows(candidate, f.options.policy))
      assert.equal(await f.read(row), undefined);
    assert.equal(await f.read(assignmentBucket(candidate)), undefined);
  }));
test("C2: applied response loss reconciles without duplicating history", () =>
  run(async (f) => {
    const s = await f.resource(),
      v = f.assignment(s.id),
      send = f.db.send.bind(f.db);
    let lost = false;
    const stub = mock.method(f.db, "send", async (c: GymCommand) => {
      const result = await send(c);
      if (c instanceof TransactWriteItemsCommand && !lost) {
        lost = true;
        throw new Error("private detail");
      }
      return result;
    });
    try {
      await assert.rejects(f.a.createAssignment(command(v)), {
        code: "UNCERTAIN",
      });
    } finally {
      stub.mock.restore();
    }
    assert.equal((await f.b.createAssignment(command(v))).replayed, true);
    assert.equal(
      (await f.a.getAssignment({ gymId: f.gym, id: v.id })).version,
      1,
    );
  }));
test("C2: historical create replay does not reactivate revoked assignment", () =>
  run(async (f) => {
    const s = await f.resource(),
      v = f.assignment(s.id);
    await f.a.createAssignment(command(v));
    await f.a.revokeAssignment(
      command({ gymId: f.gym, id: v.id, expectedVersion: 1 }),
    );
    assert.equal((await f.b.createAssignment(command(v))).version, 1);
    assert.equal(
      (await f.b.getAssignment({ gymId: f.gym, id: v.id })).status,
      "revoked",
    );
  }));
