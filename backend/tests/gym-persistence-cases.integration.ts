import assert from "node:assert/strict";
import { test, mock } from "node:test";
import { TransactWriteItemsCommand } from "@aws-sdk/client-dynamodb";
import {
  persistenceFixture,
  condition,
  type PersistenceFixture,
} from "./gym-persistence-fixtures.js";
import { actor } from "./gym-domain-fixtures.js";
import { changeStudentStatus } from "../src/domain/gym/students.js";
import {
  reviseSchedule,
  reviseOccurrence,
  transitionOccurrence,
  createOccurrence,
} from "../src/domain/gym/classes.js";
import {
  assignCoach,
  revokeAssignment,
} from "../src/domain/gym/assignments.js";
import { businessTime, businessDate, addDays } from "../src/domain/gym/time.js";
import { connectGymRepositories } from "../src/persistence/gym-local/repositories.js";
import {
  entityKey,
  occurrenceRows,
  encode,
} from "../src/persistence/gym-local/codec.js";
import {
  coachDays,
  readBucket,
} from "../src/persistence/gym-local/intervals.js";
import type { GymCommand } from "../src/persistence/gym-local/database.js";
import type {
  ClassOccurrence,
  CoachAssignment,
  OccurrenceChanges,
} from "../src/domain/gym/models.js";
async function run(fn: (f: PersistenceFixture) => Promise<void>) {
  const f = await persistenceFixture();
  try {
    await fn(f);
  } finally {
    await f.close();
  }
}
test("004B: expiry during dependency resolution rejects before commit", () =>
  run(async (f) => {
    const linked = actor("STUDENT", f.gym, "synthetic-linked").user!;
    f.users.set(linked.id, linked);
    const student = f.student("synthetic-late", linked.id);
    const repos = await connectGymRepositories(f.db, {
      ...f.options,
      resolveUser: async () => {
        f.setNow(new Date(Date.parse(f.now()) + 660000).toISOString());
        return linked;
      },
    });
    await assert.rejects(repos.students.createUnique(student));
    assert.equal(
      await f.read(entityKey("student", f.gym, student.id)),
      undefined,
    );
  }));
test("004B: identical retry requires the original predecessor version", () =>
  run(async (f) => {
    const s = f.student();
    await f.a.students.createUnique(s);
    const next = changeStudentStatus(s, "inactive", 1, f.admin, f.now());
    await f.a.students.replace(next, 1);
    assert.deepEqual(await f.b.students.replace(next, 1), next);
    await assert.rejects(f.b.students.replace(next, 0));
    await assert.rejects(f.b.students.replace(next, 2));
    assert.deepEqual(await f.b.students.get(f.gym, s.id), next);
  }));
test("004B: completing an ended occurrence preserves immutable history", () =>
  run(async (f) => {
    const id = "synthetic-short-class",
      start = new Date(Date.parse(f.now()) + 120000).toISOString();
    const a = assignCoach(
      {
        id: "synthetic-short-assignment",
        gymId: f.gym,
        coachUserId: f.coach.id,
        targetKind: "occurrence",
        targetId: id,
        validFrom: f.now(),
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
        title: "Clase sintetica",
        localDate: businessDate(start),
        startTime: businessTime(start),
        durationMinutes: 1,
        capacity: 10,
        coachUserId: f.coach.id,
      },
      f.admin,
      a,
      f.options.policy,
      f.now(),
      [],
    );
    await f.a.occurrences.createWithAssignment(o, a);
    f.setNow(new Date(Date.parse(o.endsAt) + 1000).toISOString());
    const completed = transitionOccurrence(
      o,
      "completed",
      1,
      f.admin,
      f.options.policy,
      f.now(),
    );
    await f.a.occurrences.replace(completed, condition(o));
    await assert.rejects(
      f.b.occurrences.replace(
        { ...completed, status: "scheduled", version: 3 },
        condition(completed),
      ),
    );
    assert.deepEqual(await f.b.occurrences.get(f.gym, id), completed);
  }));
function one(results: PromiseSettledResult<unknown>[]) {
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.filter((r) => r.status === "rejected").length, 1);
}
function revise(
  f: PersistenceFixture,
  o: ClassOccurrence,
  a: CoachAssignment,
  changes: OccurrenceChanges,
) {
  return reviseOccurrence(
    o,
    changes,
    o.version,
    f.admin,
    a,
    f.options.policy,
    f.now(),
    [],
  );
}
// Timing interception only: competing writes and final conditions execute in DynamoDB Local.
async function paused(
  f: PersistenceFixture,
  operation: () => Promise<unknown>,
  compete: () => Promise<unknown>,
) {
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((r) => (release = r)),
    ready = new Promise<void>((r) => (entered = r));
  const send = f.db.send.bind(f.db);
  let intercepted = false;
  const stub = mock.method(f.db, "send", async (c: GymCommand) => {
    if (c instanceof TransactWriteItemsCommand && !intercepted) {
      intercepted = true;
      entered();
      await gate;
    }
    return send(c);
  });
  const result = operation().then(
    (value) => ({ ok: true, value }),
    (error) => ({ ok: false, error }),
  );
  try {
    await Promise.race([
      ready,
      result.then(() => {
        throw new Error("Operation ended before transaction");
      }),
    ]);
    await compete();
  } finally {
    release();
  }
  try {
    return await result;
  } finally {
    stub.mock.restore();
  }
}
test("004B: codecs roundtrip all four entities across independent clients", () =>
  run(async (f) => {
    const s = f.student();
    await f.a.students.createUnique(s);
    assert.deepEqual(await f.b.students.get(f.gym, s.id), s);
    const p = await f.schedule(),
      o = p.occurrence();
    await f.a.occurrences.createUnique(o);
    assert.deepEqual(await f.b.schedules.get(f.gym, p.schedule.id), p.schedule);
    assert.deepEqual(
      await f.b.assignments.get(f.gym, p.assignment.id),
      p.assignment,
    );
    assert.deepEqual(await f.b.occurrences.get(f.gym, o.id), o);
    assert.deepEqual(
      await f.read(entityKey("occurrence", f.gym, o.id)),
      encode("occurrence", o, f.options.policy),
    );
  }));
test("004B: corrupt persisted payload fails closed", () =>
  run(async (f) => {
    const s = f.student();
    await f.a.students.createUnique(s);
    const row = (await f.read(entityKey("student", f.gym, s.id)))!;
    await f.rawPut({ ...row, payload: { S: '{"invalid":true}' } });
    await assert.rejects(f.b.students.get(f.gym, s.id), {
      code: "INVALID_RECORD",
    });
  }));
test("004B: concurrent same identity preserves one body", () =>
  run(async (f) => {
    const s = f.student(),
      other = { ...s, givenName: "Otra" };
    one(
      await Promise.allSettled([
        f.a.students.createUnique(s),
        f.b.students.createUnique(other),
      ]),
    );
    const saved = (await f.a.students.get(f.gym, s.id))!;
    assert.ok(["Persona", "Otra"].includes(saved.givenName));
    assert.equal(saved.version, 1);
  }));
test("004B: application user link is transactionally unique", () =>
  run(async (f) => {
    const user = actor("STUDENT", f.gym, "synthetic-linked").user!;
    f.users.set(user.id, user);
    const a = f.student("synthetic-a", user.id),
      b = f.student("synthetic-b", user.id);
    one(
      await Promise.allSettled([
        f.a.students.createUnique(a),
        f.b.students.createUnique(b),
      ]),
    );
    const linked = await f.a.students.getByApplicationUser(f.gym, user.id);
    assert.ok(linked);
    const rows = await Promise.all([
      f.a.students.get(f.gym, a.id),
      f.a.students.get(f.gym, b.id),
    ]);
    assert.equal(rows.filter(Boolean).length, 1);
    assert.equal(rows.find(Boolean)!.id, linked.id);
  }));
test("004B: shared email introduces no uniqueness rule", () =>
  run(async (f) => {
    await Promise.all([
      f.a.students.createUnique(f.student("synthetic-a")),
      f.b.students.createUnique(f.student("synthetic-b")),
    ]);
    assert.equal(
      (await f.a.students.listByGym(f.gym, { limit: 20 })).items.length,
      2,
    );
  }));
test("004B: status CAS has one winner and rejects stale version", () =>
  run(async (f) => {
    const s = f.student();
    await f.a.students.createUnique(s);
    const a = changeStudentStatus(s, "inactive", 1, f.admin, f.now()),
      b = changeStudentStatus(s, "suspended", 1, f.admin, f.now());
    one(
      await Promise.allSettled([
        f.a.students.replace(a, 1),
        f.b.students.replace(b, 1),
      ]),
    );
    const saved = (await f.a.students.get(f.gym, s.id))!;
    assert.equal(saved.version, 2);
    await assert.rejects(
      f.b.students.replace(saved.status === "inactive" ? b : a, 1),
    );
    assert.deepEqual(await f.a.students.get(f.gym, s.id), saved);
  }));
test("004B: invalid transition leaves student unchanged", () =>
  run(async (f) => {
    const s = f.student();
    await f.a.students.createUnique(s);
    await assert.rejects(
      f.a.students.replace({ ...s, version: 2, status: "active" }, 1),
    );
    assert.deepEqual(await f.b.students.get(f.gym, s.id), s);
  }));
test("004B: schedule CAS preserves occurrence snapshots", () =>
  run(async (f) => {
    const p = await f.schedule(),
      o = p.occurrence();
    await f.a.occurrences.createUnique(o);
    const a = reviseSchedule(
        p.schedule,
        { capacity: 12 },
        2,
        f.admin,
        f.options.policy,
        f.now(),
        p.assignment,
      ),
      b = reviseSchedule(
        p.schedule,
        { capacity: 14 },
        2,
        f.admin,
        f.options.policy,
        f.now(),
        p.assignment,
      );
    one(
      await Promise.allSettled([
        f.a.schedules.replace(a, 2),
        f.b.schedules.replace(b, 2),
      ]),
    );
    assert.equal((await f.b.schedules.get(f.gym, p.schedule.id))!.version, 3);
    assert.deepEqual(await f.b.occurrences.get(f.gym, o.id), o);
  }));
test("004B: concurrent incompatible classes serialize on interval CAS", () =>
  run(async (f) => {
    const p = await f.schedule("synthetic-one"),
      q = await f.schedule("synthetic-two");
    const a = p.occurrence(),
      b = q.occurrence();
    one(
      await Promise.allSettled([
        f.a.occurrences.createUnique(a),
        f.b.occurrences.createUnique(b),
      ]),
    );
    assert.equal(
      (
        await Promise.all([
          f.a.occurrences.get(f.gym, a.id),
          f.b.occurrences.get(f.gym, b.id),
        ])
      ).filter(Boolean).length,
      1,
    );
    const at = coachDays(a)[0]!;
    assert.equal(readBucket(await f.read(at), at).intervals.length, 1);
  }));
test("004B: distinct coaches and resources run simultaneously", () =>
  run(async (f) => {
    const p = await f.schedule("synthetic-one"),
      q = await f.schedule("synthetic-two", f.coach2);
    await Promise.all([
      f.a.occurrences.createUnique(p.occurrence()),
      f.b.occurrences.createUnique(q.occurrence()),
    ]);
    assert.equal(
      (await f.b.occurrences.listByDate(f.gym, f.date, { limit: 20 })).items
        .length,
      2,
    );
  }));
test("004B: coach overlaps rejected and adjacent intervals allowed", () =>
  run(async (f) => {
    const p = await f.schedule("synthetic-one"),
      q = await f.schedule("synthetic-two", f.coach, "08:30"),
      r = await f.schedule("synthetic-three", f.coach, "09:00");
    await f.a.occurrences.createUnique(p.occurrence());
    await assert.rejects(f.b.occurrences.createUnique(q.occurrence()));
    await f.b.occurrences.createUnique(r.occurrence());
    assert.equal(
      (await f.a.occurrences.listByDate(f.gym, f.date, { limit: 20 })).items
        .length,
      2,
    );
    assert.equal(await f.a.occurrences.get(f.gym, q.occurrence().id), null);
  }));
test("004B: capacity respects existing count and forbids counter edits", () =>
  run(async (f) => {
    const p = await f.schedule(),
      o = p.occurrence();
    await f.a.occurrences.createUnique(o);
    const filled = await f.seedCount(o, 8);
    await assert.rejects(
      f.a.occurrences.replace(
        { ...filled, version: 3, capacity: 7 },
        condition(filled),
      ),
    );
    await assert.rejects(
      f.a.occurrences.replace(
        { ...filled, version: 3, allocatedCount: 0 },
        condition(filled),
      ),
    );
    assert.deepEqual(await f.b.occurrences.get(f.gym, o.id), filled);
  }));
test("004B: concurrent capacity updates have one winner", () =>
  run(async (f) => {
    const p = await f.schedule(),
      o = p.occurrence();
    await f.a.occurrences.createUnique(o);
    const a = revise(f, o, p.assignment, { capacity: 12 }),
      b = revise(f, o, p.assignment, { capacity: 14 });
    one(
      await Promise.allSettled([
        f.a.occurrences.replace(a, condition(o)),
        f.b.occurrences.replace(b, condition(o)),
      ]),
    );
    const saved = (await f.a.occurrences.get(f.gym, o.id))!;
    assert.equal(saved.version, 2);
    assert.ok([12, 14].includes(saved.capacity));
    assert.equal(saved.allocatedCount, 0);
  }));
test("004B: count changed after validation fences capacity write at commit", () =>
  run(async (f) => {
    const p = await f.schedule(),
      o = p.occurrence();
    await f.a.occurrences.createUnique(o);
    const next = revise(f, o, p.assignment, { capacity: 5 });
    let filled: ClassOccurrence | undefined;
    const result = await paused(
      f,
      () => f.a.occurrences.replace(next, condition(o)),
      async () => {
        filled = await f.seedCount(o, 8);
      },
    );
    assert.equal(result.ok, false);
    assert.deepEqual(await f.b.occurrences.get(f.gym, o.id), filled);
  }));
test("004B: revoked assignment cannot authorize a new occurrence", () =>
  run(async (f) => {
    const p = await f.schedule();
    await f.a.assignments.replace(
      revokeAssignment(p.assignment, 1, f.admin, f.now()),
      1,
    );
    await assert.rejects(f.b.occurrences.createUnique(p.occurrence()));
    assert.equal(await f.a.occurrences.get(f.gym, p.occurrence().id), null);
  }));
test("004B: administrative assignments for distinct targets coexist", () =>
  run(async (f) => {
    const p = await f.schedule("synthetic-one"),
      q = await f.schedule("synthetic-two");
    assert.equal(
      (
        await f.b.assignments.listEffective(f.gym, f.coach.id, f.now(), {
          limit: 20,
        })
      ).items.length,
      2,
    );
    assert.equal(
      (
        await f.b.assignments.listByTarget(f.gym, "schedule", p.schedule.id, {
          limit: 20,
        })
      ).items[0]!.id,
      p.assignment.id,
    );
    assert.ok(await f.b.assignments.get(f.gym, q.assignment.id));
  }));
test("004B: duplicate assignment race has one canonical winner", () =>
  run(async (f) => {
    const p = await f.schedule();
    await f.a.assignments.replace(
      revokeAssignment(p.assignment, 1, f.admin, f.now()),
      1,
    );
    const a = { ...p.assignment, id: "synthetic-new-a" },
      b = { ...p.assignment, id: "synthetic-new-b" };
    one(
      await Promise.allSettled([
        f.a.assignments.createUnique(a),
        f.b.assignments.createUnique(b),
      ]),
    );
    assert.equal(
      (
        await Promise.all([
          f.a.assignments.get(f.gym, a.id),
          f.b.assignments.get(f.gym, b.id),
        ])
      ).filter(Boolean).length,
      1,
    );
  }));
test("004B: tenant mismatch and insufficient capabilities reject without data", () =>
  run(async (f) => {
    const s = f.student();
    await assert.rejects(
      f.a.students.createUnique({ ...s, gymId: "synthetic-other-gym" }),
    );
    const repos = await connectGymRepositories(f.db, {
      ...f.options,
      actor: actor("COACH", f.gym, f.auth.c.userRef),
    });
    await assert.rejects(repos.students.createUnique(s));
    await assert.rejects(f.a.students.get("synthetic-other-gym", s.id));
    assert.equal(await f.b.students.get(f.gym, s.id), null);
  }));
for (const kind of ["user", "family", "session"] as const)
  test(`004B: ${kind} revocation fences prepared business writes`, () =>
    run(async (f) => {
      const s = f.student();
      const result = await paused(
        f,
        () => f.a.students.createUnique(s),
        () => f.auth.revoke(kind),
      );
      assert.equal(result.ok, false);
      assert.equal(await f.read(entityKey("student", f.gym, s.id)), undefined);
    }));
test("004B: epoch block fences prepared transaction", () =>
  run(async (f) => {
    const s = f.student();
    const result = await paused(
      f,
      () => f.a.students.createUnique(s),
      () => f.auth.transition("block"),
    );
    assert.equal(result.ok, false);
    assert.equal(await f.read(entityKey("student", f.gym, s.id)), undefined);
  }));
test("004B: assignment revocation after validation prevents class commit", () =>
  run(async (f) => {
    const p = await f.schedule(),
      o = p.occurrence();
    const result = await paused(
      f,
      () => f.a.occurrences.createUnique(o),
      () =>
        f.b.assignments.replace(
          revokeAssignment(p.assignment, 1, f.admin, f.now()),
          1,
        ),
    );
    assert.equal(result.ok, false);
    assert.equal(await f.b.occurrences.get(f.gym, o.id), null);
    for (const at of coachDays(o)) assert.equal(await f.read(at), undefined);
  }));
test("004B: Asuncion and UTC crossing midnight use both occupancy buckets", () =>
  run(async (f) => {
    const p = await f.schedule("synthetic-night", f.coach, "20:30"),
      o = p.occurrence();
    assert.equal(businessTime(o.startsAt), "20:30");
    assert.equal(o.localDate, f.date);
    assert.equal(coachDays(o).length, 2);
    await f.a.occurrences.createUnique(o);
    assert.deepEqual(await f.b.occurrences.get(f.gym, o.id), o);
    for (const at of coachDays(o))
      assert.equal(readBucket(await f.read(at), at).intervals[0]!.id, o.id);
  }));
test("004B: conflicting edge cancels all transaction effects", () =>
  run(async (f) => {
    const p = await f.schedule(),
      o = p.occurrence(),
      rows = occurrenceRows(o, f.options.policy),
      collision = rows[1]!;
    f.own(collision);
    await f.rawPut(collision);
    await assert.rejects(f.a.occurrences.createUnique(o), { code: "CONFLICT" });
    assert.equal(await f.read(rows[0]!), undefined);
    assert.equal(await f.read(rows[2]!), undefined);
    for (const at of coachDays(o)) assert.equal(await f.read(at), undefined);
    assert.deepEqual(await f.read(collision), collision);
  }));
test("004B: uncertain applied response reconciles by identical create", () =>
  run(async (f) => {
    const s = f.student(),
      send = f.db.send.bind(f.db);
    let lost = false;
    const stub = mock.method(f.db, "send", async (c: GymCommand) => {
      const result = await send(c);
      if (c instanceof TransactWriteItemsCommand && !lost) {
        lost = true;
        throw new Error("private transport detail");
      }
      return result;
    });
    try {
      await assert.rejects(f.a.students.createUnique(s), { code: "UNCERTAIN" });
    } finally {
      stub.mock.restore();
    }
    assert.deepEqual(await f.b.students.createUnique(s), s);
    assert.equal(
      (await f.b.students.listByGym(f.gym, { limit: 20 })).items.length,
      1,
    );
    assert.equal((await f.b.students.get(f.gym, s.id))!.version, 1);
  }));
test("004B: pagination covers every row and cursor is scoped", () =>
  run(async (f) => {
    for (let i = 0; i < 5; i++)
      await f.a.students.createUnique(f.student(`synthetic-${i}`));
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await f.b.students.listByGym(f.gym, { limit: 2, cursor });
      ids.push(...page.items.map((s) => s.id));
      cursor = page.nextCursor;
    } while (cursor);
    assert.equal(new Set(ids).size, 5);
    const first = await f.a.students.listByGym(f.gym, { limit: 2 });
    await assert.rejects(
      f.a.students.listByGym(
        f.gym,
        { limit: 2, cursor: first.nextCursor },
        "inactive",
      ),
      { code: "INVALID_CURSOR" },
    );
    const empty = await f.b.students.listByGym(f.gym, { limit: 2 }, "inactive");
    assert.equal(empty.items.length, 0);
    assert.ok(empty.nextCursor);
  }));
test("004B: reschedule moves date edges and occupancy atomically", () =>
  run(async (f) => {
    const p = await f.schedule(),
      o = p.occurrence();
    await f.a.occurrences.createUnique(o);
    const next = revise(f, o, p.assignment, { localDate: addDays(f.date, 1) });
    await f.a.occurrences.replace(next, condition(o));
    assert.equal(
      (await f.b.occurrences.listByDate(f.gym, f.date, { limit: 20 })).items
        .length,
      0,
    );
    assert.deepEqual(
      (
        await f.b.occurrences.listByCoach(f.gym, f.coach.id, next.localDate, {
          limit: 20,
        })
      ).items,
      [next],
    );
    for (const at of coachDays(o))
      assert.equal(readBucket(await f.read(at), at).intervals.length, 0);
  }));
test("004B: terminal history immutable and cancellation releases occupancy", () =>
  run(async (f) => {
    const p = await f.schedule(),
      o = p.occurrence();
    await f.a.occurrences.createUnique(o);
    const cancelled = transitionOccurrence(
      o,
      "cancelled",
      1,
      f.admin,
      f.options.policy,
      f.now(),
    );
    await f.a.occurrences.replace(cancelled, condition(o));
    await assert.rejects(
      f.b.occurrences.replace(
        { ...cancelled, capacity: 11, version: 3 },
        condition(cancelled),
      ),
    );
    assert.deepEqual(await f.b.occurrences.get(f.gym, o.id), cancelled);
    for (const at of coachDays(o))
      assert.equal(readBucket(await f.read(at), at).intervals.length, 0);
  }));
test("004B: manual class and assignment bootstrap atomically", () =>
  run(async (f) => {
    const id = "synthetic-manual",
      a = assignCoach(
        {
          id: "synthetic-manual-assignment",
          gymId: f.gym,
          coachUserId: f.coach.id,
          targetKind: "occurrence",
          targetId: id,
          validFrom: f.now(),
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
        title: "Clase sintetica",
        localDate: f.date,
        startTime: "11:00",
        durationMinutes: 60,
        capacity: 10,
        coachUserId: f.coach.id,
      },
      f.admin,
      a,
      f.options.policy,
      f.now(),
      [],
    );
    await f.a.occurrences.createWithAssignment(o, a);
    assert.deepEqual(await f.b.occurrences.get(f.gym, id), o);
    assert.deepEqual(await f.b.assignments.get(f.gym, a.id), a);
  }));
test("004B: assignment validity ending before class cannot authorize it", () =>
  run(async (f) => {
    const p = await f.schedule(),
      o = p.occurrence();
    await f.a.assignments.replace(
      revokeAssignment(p.assignment, 1, f.admin, f.now()),
      1,
    );
    const short = {
      ...p.assignment,
      id: "synthetic-short",
      validUntil: o.startsAt,
    };
    await f.a.assignments.createUnique(short);
    await assert.rejects(f.b.occurrences.createUnique(o));
    assert.equal(await f.b.occurrences.get(f.gym, o.id), null);
    assert.deepEqual(await f.b.assignments.get(f.gym, short.id), short);
  }));
test("004B: completed history loaded from persistence cannot be edited", () =>
  run(async (f) => {
    const p = await f.schedule(),
      o = p.occurrence();
    await f.a.occurrences.createUnique(o);
    const historical = { ...o, status: "completed" as const, version: 2 };
    for (const row of occurrenceRows(historical, f.options.policy))
      await f.rawPut(row);
    await assert.rejects(
      f.b.occurrences.replace(
        { ...historical, capacity: 12, version: 3 },
        condition(historical),
      ),
    );
    assert.deepEqual(await f.b.occurrences.get(f.gym, o.id), historical);
  }));
test("004B: assignment CAS race leaves canonical and edges at one revision", () =>
  run(async (f) => {
    const p = await f.schedule(),
      revoked = revokeAssignment(p.assignment, 1, f.admin, f.now());
    const results = await Promise.allSettled([
      f.a.assignments.replace(revoked, 1),
      f.b.assignments.replace(revoked, 1),
    ]);
    assert.ok(results.some((r) => r.status === "fulfilled"));
    assert.deepEqual(
      await f.a.assignments.get(f.gym, p.assignment.id),
      revoked,
    );
    assert.deepEqual(
      (
        await f.b.assignments.listByTarget(f.gym, "schedule", p.schedule.id, {
          limit: 20,
        })
      ).items,
      [revoked],
    );
    assert.equal(
      (
        await f.b.assignments.listEffective(f.gym, f.coach.id, f.now(), {
          limit: 20,
        })
      ).items.length,
      0,
    );
  }));
