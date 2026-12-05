import assert from "node:assert/strict";
import { test, mock } from "node:test";
import { TransactWriteItemsCommand } from "@aws-sdk/client-dynamodb";
import { persistenceFixture } from "./gym-persistence-fixtures.js";
import { actor } from "./gym-domain-fixtures.js";
import { AdministrativeServices } from "../src/application/gym/services.js";
import {
  connectAdministrativePersistence,
  administrativeKey,
} from "../src/persistence/gym-local/administrative.js";
import { entityKey, stable } from "../src/persistence/gym-local/codec.js";
import { type GymCommand } from "../src/persistence/gym-local/database.js";
import { weekday, addDays } from "../src/domain/gym/time.js";
import type { ScheduleDraft } from "../src/domain/gym/models.js";
test("C1: normalized equivalent names reconcile the original command", () =>
  run(async (f) => {
    const input = student(f);
    await f.a.createStudent(command({ ...input, givenName: "  Persona  " }));
    assert.equal((await f.b.createStudent(command(input))).replayed, true);
    assert.equal(
      (await f.b.getStudent({ gymId: f.gym, id: input.id })).givenName,
      "Persona",
    );
  }));
test("C1: stale profile version cannot create new evidence", () =>
  run(async (f) => {
    const input = student(f);
    await f.a.createStudent(command(input));
    await f.a.updateStudent(
      command(
        {
          gymId: f.gym,
          id: input.id,
          expectedVersion: 1,
          changes: { familyName: "Otra" },
        },
        "synthetic-first",
      ),
    );
    await assert.rejects(
      f.b.updateStudent(
        command(
          {
            gymId: f.gym,
            id: input.id,
            expectedVersion: 1,
            changes: { familyName: "Obsoleta" },
          },
          "synthetic-stale",
        ),
      ),
      { code: "VERSION_CONFLICT" },
    );
    assert.equal(
      await f.read(
        administrativeKey({
          gymId: f.gym,
          kind: "student.profile",
          operationId: "synthetic-stale",
        }),
      ),
      undefined,
    );
    assert.equal(
      (await f.b.getStudent({ gymId: f.gym, id: input.id })).familyName,
      "Otra",
    );
  }));
test("C1: expired local session cannot authorize command or replay", () =>
  run(async (f) => {
    f.setNow(new Date(Date.parse(f.now()) + 660000).toISOString());
    await assert.rejects(f.a.createStudent(command(student(f))), {
      code: "AUTHORIZATION_REVOKED",
    });
    assert.equal(
      await f.read(entityKey("student", f.gym, "synthetic-student")),
      undefined,
    );
  }));
async function fixture() {
  const f = await persistenceFixture();
  try {
    const pa = await connectAdministrativePersistence(f.db, f.options),
      pb = await connectAdministrativePersistence(f.other, f.options);
    const context = {
      actor: f.admin,
      gymId: f.gym,
      policy: f.options.policy,
      now: f.now,
    };
    return {
      ...f,
      pa,
      pb,
      context,
      a: new AdministrativeServices(pa, context),
      b: new AdministrativeServices(pb, context),
    };
  } catch (e) {
    await f.close();
    throw e;
  }
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
async function run(work: (f: Fixture) => Promise<void>) {
  const f = await fixture();
  try {
    await work(f);
  } finally {
    await f.close();
  }
}
function student(f: Fixture, id = "synthetic-student") {
  return {
    id,
    gymId: f.gym,
    givenName: "Persona",
    familyName: "Sintetica",
    contact: { email: "synthetic@example.invalid" },
  };
}
function draft(f: Fixture, id = "synthetic-draft"): ScheduleDraft {
  return {
    id,
    gymId: f.gym,
    title: "Clase sintetica",
    weekday: weekday(f.date),
    startTime: "08:00",
    durationMinutes: 60,
    capacity: 10,
    coachUserId: f.coach.id,
    validFrom: f.date,
    validUntil: addDays(f.date, 30),
    timeZone: "America/Asuncion",
  };
}
const command = <T>(input: T, operationId = "synthetic-operation") => ({
  operationId,
  input,
});
function one(results: PromiseSettledResult<unknown>[]) {
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.filter((r) => r.status === "rejected").length, 1);
}
async function pause(
  f: Fixture,
  action: () => Promise<unknown>,
  compete: () => Promise<unknown>,
) {
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((r) => (release = r)),
    ready = new Promise<void>((r) => (entered = r)),
    send = f.db.send.bind(f.db);
  let armed = true;
  const stub = mock.method(f.db, "send", async (c: GymCommand) => {
    if (c instanceof TransactWriteItemsCommand && armed) {
      armed = false;
      entered();
      await gate;
    }
    return send(c);
  });
  const outcome = action().then(
    (value) => ({ ok: true, value }),
    (error) => ({ ok: false, error }),
  );
  try {
    await Promise.race([
      ready,
      outcome.then(() => {
        throw new Error("No transaction prepared");
      }),
    ]);
    await compete();
  } finally {
    release();
  }
  try {
    return await outcome;
  } finally {
    stub.mock.restore();
  }
}
test("C1: ADMIN creates student and reads minimal projection through independent client", () =>
  run(async (f) => {
    const input = student(f);
    const result = await f.a.createStudent(command(input));
    assert.equal(result.version, 1);
    const saved = await f.b.getStudent({ gymId: f.gym, id: input.id });
    assert.equal(saved.givenName, input.givenName);
    assert.ok(!("contact" in saved));
    assert.ok(!("applicationUserId" in saved));
    const receipt = await f.read(
      administrativeKey({
        gymId: f.gym,
        kind: "student.create",
        operationId: "synthetic-operation",
      }),
    );
    assert.ok(receipt);
    assert.ok(!stable(receipt).includes("example.invalid"));
  }));
test("C1: every non-ADMIN role is rejected before mutation", () =>
  run(async (f) => {
    for (const role of ["COACH", "STUDENT", "COMMUNITY_MANAGER"] as const) {
      const service = new AdministrativeServices(f.pa, {
        ...f.context,
        actor: actor(role, f.gym, f.auth.c.userRef),
      });
      await assert.rejects(service.createStudent(command(student(f))), {
        code: "FORBIDDEN",
      });
    }
    assert.equal(
      await f.read(entityKey("student", f.gym, "synthetic-student")),
      undefined,
    );
  }));
test("C1: concurrent identity creation with different commands has one winner", () =>
  run(async (f) => {
    const input = student(f);
    one(
      await Promise.allSettled([
        f.a.createStudent(command(input, "synthetic-a")),
        f.b.createStudent(command(input, "synthetic-b")),
      ]),
    );
    assert.equal(
      (await f.a.getStudent({ gymId: f.gym, id: input.id })).version,
      1,
    );
    const receipts = await Promise.all(
      ["synthetic-a", "synthetic-b"].map((operationId) =>
        f.read(
          administrativeKey({
            gymId: f.gym,
            kind: "student.create",
            operationId,
          }),
        ),
      ),
    );
    assert.equal(receipts.filter(Boolean).length, 1);
  }));
test("C1: missing records have explicit application errors", () =>
  run(async (f) => {
    await assert.rejects(
      f.a.getStudent({ gymId: f.gym, id: "synthetic-missing" }),
      { code: "NOT_FOUND" },
    );
    await assert.rejects(
      f.a.getSchedule({ gymId: f.gym, id: "synthetic-missing" }),
      { code: "NOT_FOUND" },
    );
  }));
test("C1: ordered student pagination and supported status filter", () =>
  run(async (f) => {
    for (let i = 0; i < 5; i++)
      await f.a.createStudent(
        command(student(f, `synthetic-${i}`), `synthetic-op-${i}`),
      );
    let cursor: string | undefined;
    const ids: string[] = [];
    do {
      const result = await f.b.listStudents({
        gymId: f.gym,
        page: { limit: 2, ...(cursor ? { cursor } : {}) },
      });
      ids.push(...result.items.map((s) => s.id));
      cursor = result.nextCursor;
    } while (cursor);
    assert.deepEqual(
      ids,
      [0, 1, 2, 3, 4].map((i) => `synthetic-${i}`),
    );
    assert.equal(
      (
        await f.b.listStudents({
          gymId: f.gym,
          page: { limit: 2 },
          status: "inactive",
        })
      ).items.length,
      0,
    );
  }));
test("C1: cross-gym reads and writes are denied with no entity", () =>
  run(async (f) => {
    await assert.rejects(
      f.a.createStudent(command({ ...student(f), gymId: "synthetic-other" })),
      { code: "FORBIDDEN" },
    );
    await assert.rejects(
      f.a.listStudents({ gymId: "synthetic-other", page: { limit: 2 } }),
      { code: "FORBIDDEN" },
    );
    assert.equal(
      await f.read(entityKey("student", f.gym, "synthetic-student")),
      undefined,
    );
  }));
test("C1: profile changes existing fields and preserves identity metadata", () =>
  run(async (f) => {
    const input = student(f);
    await f.a.createStudent(command(input));
    const old = (await f.pa.students.get(f.gym, input.id))!;
    await f.a.updateStudent(
      command(
        {
          gymId: f.gym,
          id: input.id,
          expectedVersion: 1,
          changes: {
            givenName: "Persona Editada",
            contact: { phone: "+99900000000" },
          },
        },
        "synthetic-edit",
      ),
    );
    const saved = (await f.pb.students.get(f.gym, input.id))!;
    assert.equal(saved.givenName, "Persona Editada");
    assert.equal(saved.createdAt, old.createdAt);
    assert.equal(saved.joinedAt, old.joinedAt);
    assert.equal(saved.id, old.id);
    assert.equal(saved.version, 2);
    assert.deepEqual(saved.contact, { phone: "+99900000000" });
  }));
test("C1: immutable fields rejected without an audit receipt", () =>
  run(async (f) => {
    const input = student(f);
    await f.a.createStudent(command(input));
    for (const changes of [
      { id: "synthetic-forged" },
      { gymId: "synthetic-other" },
      { applicationUserId: "synthetic-forged" },
      { createdAt: f.now() },
      { status: "inactive" },
    ])
      await assert.rejects(
        f.a.updateStudent(
          command(
            { gymId: f.gym, id: input.id, expectedVersion: 1, changes },
            "synthetic-invalid",
          ) as never,
        ),
        { code: "INVALID_INPUT" },
      );
    assert.equal(
      (await f.a.getStudent({ gymId: f.gym, id: input.id })).version,
      1,
    );
    assert.equal(
      await f.read(
        administrativeKey({
          gymId: f.gym,
          kind: "student.profile",
          operationId: "synthetic-invalid",
        }),
      ),
      undefined,
    );
  }));
test("C1: independent profile updates cannot lose an update", () =>
  run(async (f) => {
    const input = student(f);
    await f.a.createStudent(command(input));
    const edit = { gymId: f.gym, id: input.id, expectedVersion: 1 };
    one(
      await Promise.allSettled([
        f.a.updateStudent(
          command({ ...edit, changes: { givenName: "Una" } }, "synthetic-a"),
        ),
        f.b.updateStudent(
          command({ ...edit, changes: { givenName: "Otra" } }, "synthetic-b"),
        ),
      ]),
    );
    const saved = await f.a.getStudent({ gymId: f.gym, id: input.id });
    assert.equal(saved.version, 2);
    assert.ok(["Una", "Otra"].includes(saved.givenName));
  }));
test("C1: valid transitions and archived terminal preserve profile", () =>
  run(async (f) => {
    const input = student(f);
    await f.a.createStudent(command(input));
    await f.a.transitionStudent(
      command(
        { gymId: f.gym, id: input.id, expectedVersion: 1, status: "inactive" },
        "synthetic-inactive",
      ),
    );
    await f.a.transitionStudent(
      command(
        { gymId: f.gym, id: input.id, expectedVersion: 2, status: "archived" },
        "synthetic-archive",
      ),
    );
    await assert.rejects(
      f.b.transitionStudent(
        command(
          { gymId: f.gym, id: input.id, expectedVersion: 3, status: "active" },
          "synthetic-bad",
        ),
      ),
      { code: "INVALID_TRANSITION" },
    );
    assert.equal(
      (await f.a.getStudent({ gymId: f.gym, id: input.id })).status,
      "archived",
    );
    await assert.rejects(
      f.a.updateStudent(
        command(
          {
            gymId: f.gym,
            id: input.id,
            expectedVersion: 3,
            changes: { givenName: "Cambio" },
          },
          "synthetic-bad-profile",
        ),
      ),
      { code: "INVALID_TRANSITION" },
    );
  }));
test("C1: draft creation persists Asuncion recurrence without occurrences", () =>
  run(async (f) => {
    const input = draft(f);
    await f.a.createDraft(command(input));
    const saved = await f.b.getSchedule({ gymId: f.gym, id: input.id });
    assert.equal(saved.status, "draft");
    assert.equal(saved.timeZone, "America/Asuncion");
    assert.equal(saved.startTime, "08:00");
    const repos = await import("../src/persistence/gym-local/repositories.js");
    const r = await repos.connectGymRepositories(f.other, f.options);
    assert.equal(
      (await r.occurrences.listByDate(f.gym, f.date, { limit: 20 })).items
        .length,
      0,
    );
  }));
test("C1: invalid schedule time date capacity and zone never persist", () =>
  run(async (f) => {
    for (const changes of [
      { startTime: "25:00" },
      { validFrom: "2026-02-30" },
      { capacity: 0 },
      { timeZone: "UTC" },
      { validUntil: "2020-01-01" },
    ])
      await assert.rejects(
        f.a.createDraft(command({ ...draft(f), ...changes } as ScheduleDraft)),
      );
    assert.equal(await f.pb.schedules.get(f.gym, "synthetic-draft"), null);
  }));
test("C1: schedule lookup and weekday-filtered deterministic pages", () =>
  run(async (f) => {
    await f.a.createDraft(command(draft(f, "synthetic-a"), "synthetic-a"));
    await f.a.createDraft(command(draft(f, "synthetic-b"), "synthetic-b"));
    const first = await f.b.listSchedules({
      gymId: f.gym,
      page: { limit: 1 },
      weekday: weekday(f.date),
    });
    assert.equal(first.items[0]!.id, "synthetic-a");
    assert.ok(first.nextCursor);
    const second = await f.b.listSchedules({
      gymId: f.gym,
      page: { limit: 1, cursor: first.nextCursor },
      weekday: weekday(f.date),
    });
    assert.equal(second.items[0]!.id, "synthetic-b");
  }));
test("C1: concurrent draft modifications have one version winner", () =>
  run(async (f) => {
    const input = draft(f);
    await f.a.createDraft(command(input));
    const base = { gymId: f.gym, id: input.id, expectedVersion: 1 };
    one(
      await Promise.allSettled([
        f.a.updateDraft(
          command({ ...base, changes: { capacity: 12 } }, "synthetic-a"),
        ),
        f.b.updateDraft(
          command({ ...base, changes: { capacity: 14 } }, "synthetic-b"),
        ),
      ]),
    );
    const saved = await f.b.getSchedule({ gymId: f.gym, id: input.id });
    assert.equal(saved.version, 2);
    assert.ok([12, 14].includes(saved.capacity));
    assert.equal(saved.status, "draft");
  }));
test("C1: active schedule and historical occurrence cannot be changed by draft service", () =>
  run(async (f) => {
    const p = await persistenceSchedule(f);
    const r = await import("../src/persistence/gym-local/repositories.js").then(
      (m) => m.connectGymRepositories(f.db, f.options),
    );
    const o = p.occurrence();
    await r.occurrences.createUnique(o);
    await assert.rejects(
      f.a.updateDraft(
        command({
          gymId: f.gym,
          id: p.schedule.id,
          expectedVersion: p.schedule.version,
          changes: { capacity: 12 },
        }),
      ),
      { code: "INVALID_TRANSITION" },
    );
    assert.deepEqual(await r.occurrences.get(f.gym, o.id), o);
    assert.deepEqual(await r.schedules.get(f.gym, p.schedule.id), p.schedule);
  }));
async function persistenceSchedule(f: Fixture) {
  return f.schedule();
}
test("C1: draft service rejects activation and immutable metadata patches", () =>
  run(async (f) => {
    const input = draft(f);
    await f.a.createDraft(command(input));
    for (const changes of [
      { status: "active" },
      { id: "synthetic-other" },
      { createdAt: f.now() },
    ])
      await assert.rejects(
        f.a.updateDraft(
          command(
            { gymId: f.gym, id: input.id, expectedVersion: 1, changes },
            "synthetic-forged",
          ) as never,
        ),
        { code: "INVALID_INPUT" },
      );
    assert.equal(
      (await f.a.getSchedule({ gymId: f.gym, id: input.id })).status,
      "draft",
    );
  }));
test("C1: revocation during prepared transaction prevents entity and evidence", () =>
  run(async (f) => {
    const input = student(f);
    const result = await pause(
      f,
      () => f.a.createStudent(command(input)),
      () => f.auth.revoke("user"),
    );
    assert.equal(result.ok, false);
    assert.equal(
      await f.read(entityKey("student", f.gym, input.id)),
      undefined,
    );
    assert.equal(
      await f.read(
        administrativeKey({
          gymId: f.gym,
          kind: "student.create",
          operationId: "synthetic-operation",
        }),
      ),
      undefined,
    );
  }));
test("C1: epoch change during prepared transaction fences all writes", () =>
  run(async (f) => {
    const input = draft(f);
    const result = await pause(
      f,
      () => f.a.createDraft(command(input)),
      () => f.auth.transition("block"),
    );
    assert.equal(result.ok, false);
    assert.equal(
      await f.read(entityKey("schedule", f.gym, input.id)),
      undefined,
    );
    assert.equal(
      await f.read(
        administrativeKey({
          gymId: f.gym,
          kind: "schedule.create",
          operationId: "synthetic-operation",
        }),
      ),
      undefined,
    );
  }));
test("C1: equivalent retry survives a new clock value with one audit record", () =>
  run(async (f) => {
    const input = student(f);
    const first = await f.a.createStudent(command(input));
    f.setNow(new Date(Date.parse(f.now()) + 1000).toISOString());
    const second = await f.b.createStudent(command({ ...input }));
    assert.deepEqual(second, { ...first, replayed: true });
    assert.equal(
      (await f.b.getStudent({ gymId: f.gym, id: input.id })).version,
      1,
    );
  }));
test("C1: incompatible key reuse does not overwrite entity or evidence", () =>
  run(async (f) => {
    const input = student(f);
    await f.a.createStudent(command(input));
    const at = administrativeKey({
        gymId: f.gym,
        kind: "student.create",
        operationId: "synthetic-operation",
      }),
      before = await f.read(at);
    await assert.rejects(
      f.b.createStudent(command({ ...input, givenName: "Cambio" })),
      { code: "IDEMPOTENCY_CONFLICT" },
    );
    assert.deepEqual(await f.read(at), before);
    assert.equal(
      (await f.a.getStudent({ gymId: f.gym, id: input.id })).givenName,
      "Persona",
    );
  }));
test("C1: command IDs are scoped by operation and gym", () =>
  run(async (f) => {
    const input = student(f);
    await f.a.createStudent(command(input));
    await f.a.transitionStudent(
      command({
        gymId: f.gym,
        id: input.id,
        expectedVersion: 1,
        status: "inactive",
      }),
    );
    assert.ok(
      await f.read(
        administrativeKey({
          gymId: f.gym,
          kind: "student.create",
          operationId: "synthetic-operation",
        }),
      ),
    );
    assert.ok(
      await f.read(
        administrativeKey({
          gymId: f.gym,
          kind: "student.status",
          operationId: "synthetic-operation",
        }),
      ),
    );
    const other = await fixture();
    try {
      await other.a.createStudent(command(student(other)));
      assert.equal(
        (await other.b.getStudent({ gymId: other.gym, id: input.id })).status,
        "active",
      );
    } finally {
      await other.close();
    }
  }));
test("C1: concurrent identical commands return one application and one replay", () =>
  run(async (f) => {
    const input = student(f);
    const values = await Promise.all([
      f.a.createStudent(command(input)),
      f.b.createStudent(command(input)),
    ]);
    assert.deepEqual(values.map((v) => v.replayed).sort(), [false, true]);
    assert.equal(
      (await f.a.getStudent({ gymId: f.gym, id: input.id })).version,
      1,
    );
  }));
test("C1: real receipt collision aborts the complete entity transaction", () =>
  run(async (f) => {
    const input = student(f),
      at = administrativeKey({
        gymId: f.gym,
        kind: "student.create",
        operationId: "synthetic-operation",
      });
    f.own(at);
    const result = await pause(
      f,
      () => f.a.createStudent(command(input)),
      () => f.rawPut({ ...at, corrupt: { S: "synthetic-invalid" } }),
    );
    assert.equal(result.ok, false);
    assert.equal(
      await f.read(entityKey("student", f.gym, input.id)),
      undefined,
    );
    assert.deepEqual(await f.read(at), {
      ...at,
      corrupt: { S: "synthetic-invalid" },
    });
  }));
test("C1: lost applied response reconciles from durable metadata, without a second mutation", () =>
  run(async (f) => {
    const input = student(f),
      send = f.db.send.bind(f.db);
    let lost = false;
    const stub = mock.method(f.db, "send", async (c: GymCommand) => {
      const r = await send(c);
      if (c instanceof TransactWriteItemsCommand && !lost) {
        lost = true;
        throw new Error("private transport detail");
      }
      return r;
    });
    try {
      await assert.rejects(f.a.createStudent(command(input)), {
        code: "UNCERTAIN",
      });
    } finally {
      stub.mock.restore();
    }
    assert.equal((await f.b.createStudent(command(input))).replayed, true);
    assert.equal(
      (await f.b.getStudent({ gymId: f.gym, id: input.id })).version,
      1,
    );
  }));
test("C1: historical receipt never rewrites a later entity revision", () =>
  run(async (f) => {
    const input = student(f);
    await f.a.createStudent(command(input));
    const edit = command(
      {
        gymId: f.gym,
        id: input.id,
        expectedVersion: 1,
        changes: { givenName: "Primera" },
      },
      "synthetic-first",
    );
    await f.a.updateStudent(edit);
    await f.a.updateStudent(
      command(
        {
          gymId: f.gym,
          id: input.id,
          expectedVersion: 2,
          changes: { givenName: "Segunda" },
        },
        "synthetic-second",
      ),
    );
    assert.deepEqual(await f.b.updateStudent(edit), {
      id: input.id,
      gymId: f.gym,
      version: 2,
      replayed: true,
    });
    assert.equal(
      (await f.b.getStudent({ gymId: f.gym, id: input.id })).givenName,
      "Segunda",
    );
  }));
test("C1: revoked authorization denies even an already applied command replay", () =>
  run(async (f) => {
    await f.a.createStudent(command(student(f)));
    await f.auth.revoke("user");
    await assert.rejects(f.b.createStudent(command(student(f))), {
      code: "AUTHORIZATION_REVOKED",
    });
  }));
