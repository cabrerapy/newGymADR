import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assignCoach,
  extendAssignment,
  revokeAssignment,
} from "../src/domain/gym/assignments.js";
import {
  assignmentView,
  CoachAssignmentServices,
} from "../src/application/gym/coach-assignments.js";
import {
  admin,
  coach,
  actor,
  gym,
  now,
  assignmentDraft,
} from "./gym-domain-fixtures.js";
import type {
  AdministrativePersistence,
  AdministrativeContext,
} from "../src/application/gym/contracts.js";
import { policy } from "./gym-domain-fixtures.js";
const a = assignCoach(
  assignmentDraft(),
  coach.user!,
  { id: assignmentDraft().targetId, gymId: gym, kind: "schedule" },
  admin,
  now,
);
test("C2 unit: finite validity extension preserves identity source and history metadata", () => {
  const next = extendAssignment(
    a,
    { validUntil: "2028-01-01T00:00:00.000Z" },
    1,
    admin,
    now,
  );
  assert.equal(next.validFrom, a.validFrom);
  assert.equal(next.targetId, a.targetId);
  assert.equal(next.coachUserId, a.coachUserId);
  assert.equal(next.createdAt, a.createdAt);
  assert.equal(next.version, 2);
  assert.equal(a.version, 1);
});
test("C2 unit: shortening no-op malformed and immutable changes reject", () => {
  for (const changes of [
    { validUntil: a.validUntil },
    { validUntil: "2026-02-01T00:00:00.000Z" },
    { validUntil: "invalid" },
    { validUntil: "2028-01-01T00:00:00.000Z", coachUserId: "synthetic-other" },
  ])
    assert.throws(() => extendAssignment(a, changes as never, 1, admin, now));
});
test("C2 unit: expired revoked and unbounded windows cannot be reopened", () => {
  assert.throws(
    () =>
      extendAssignment(
        a,
        { validUntil: "2028-01-01T00:00:00.000Z" },
        1,
        admin,
        "2027-02-01T00:00:00.000Z",
      ),
    { code: "INVALID_STATE" },
  );
  const revoked = revokeAssignment(a, 1, admin, now);
  assert.throws(() =>
    extendAssignment(
      revoked,
      { validUntil: "2028-01-01T00:00:00.000Z" },
      2,
      admin,
      now,
    ),
  );
  const { validUntil, ...unbounded } = a;
  assert.throws(() =>
    extendAssignment(
      unbounded,
      { validUntil: "2028-01-01T00:00:00.000Z" },
      1,
      admin,
      now,
    ),
  );
});
test("C2 unit: extension rejects stale version and COACH administration", () => {
  assert.throws(
    () =>
      extendAssignment(
        a,
        { validUntil: "2028-01-01T00:00:00.000Z" },
        2,
        admin,
        now,
      ),
    { code: "VERSION_CONFLICT" },
  );
  assert.throws(
    () =>
      extendAssignment(
        a,
        { validUntil: "2028-01-01T00:00:00.000Z" },
        1,
        coach,
        now,
      ),
    { code: "FORBIDDEN" },
  );
});
test("C2 unit: projections distinguish administrative status and temporal lifecycle", () => {
  assert.equal(assignmentView(a, now).lifecycle, "effective");
  assert.equal(
    assignmentView({ ...a, validFrom: "2026-02-01T00:00:00.000Z" }, now)
      .lifecycle,
    "upcoming",
  );
  assert.equal(assignmentView(a, a.validUntil!).lifecycle, "expired");
  assert.equal(
    assignmentView(revokeAssignment(a, 1, admin, now), now).lifecycle,
    "revoked",
  );
  assert.equal(a.status, "active");
});
function service(role: "ADMIN" | "COACH" = "ADMIN") {
  let calls = 0;
  const unavailable = async (): Promise<never> => {
    calls++;
    throw new Error("private backend detail");
  };
  const persistence: AdministrativePersistence = {
    students: {
      get: unavailable,
      getByApplicationUser: unavailable,
      listByGym: unavailable,
      createUnique: unavailable,
      replace: unavailable,
    },
    schedules: {
      get: unavailable,
      listByGym: unavailable,
      createUnique: unavailable,
      replace: unavailable,
    },
    assignments: {
      get: unavailable,
      listByTarget: unavailable,
      listByCoach: unavailable,
      listEffective: unavailable,
      createUnique: unavailable,
      replace: unavailable,
    },
    readAssignmentResource: unavailable,
    execute: unavailable,
  };
  const context: AdministrativeContext = {
    actor: actor(role),
    gymId: gym,
    policy,
    now: () => now,
  };
  return {
    s: new CoachAssignmentServices(persistence, context, { get: unavailable }),
    calls: () => calls,
  };
}
test("C2 unit: no gym-wide scan or unsupported list filter can reach persistence", async () => {
  const f = service();
  for (const value of [
    { gymId: gym, by: "gym", page: { limit: 1 } },
    { gymId: gym, by: "coach", coachUserId: "bad#id", page: { limit: 1 } },
    {
      gymId: gym,
      by: "coach",
      coachUserId: coach.user!.id,
      page: { limit: 50 },
    },
  ])
    await assert.rejects(f.s.listAssignments(value as never), {
      code: "INVALID_INPUT",
    });
  assert.equal(f.calls(), 0);
});
test("C2 unit: query accessor is rejected without executing user code", async () => {
  const f = service();
  let called = false;
  await assert.rejects(
    f.s.listAssignments({
      gymId: gym,
      page: { limit: 1 },
      get by() {
        called = true;
        return "coach" as const;
      },
      coachUserId: coach.user!.id,
    }),
    { code: "INVALID_INPUT" },
  );
  assert.equal(called, false);
  assert.equal(f.calls(), 0);
});
test("C2 unit: non-ADMIN cannot read or mutate assignment", async () => {
  const f = service("COACH");
  await assert.rejects(f.s.getAssignment({ gymId: gym, id: a.id }), {
    code: "FORBIDDEN",
  });
  await assert.rejects(
    f.s.revokeAssignment({
      operationId: "synthetic-op",
      input: { gymId: gym, id: a.id, expectedVersion: 1 },
    }),
    { code: "FORBIDDEN" },
  );
  assert.equal(f.calls(), 0);
});
test("C2 unit: backend failures have safe errors without HTTP or identity details", async () => {
  const f = service();
  await assert.rejects(
    f.s.getAssignment({ gymId: gym, id: a.id }),
    (e: unknown) => {
      assert.ok(e instanceof Error);
      assert.ok(!e.message.includes("private"));
      assert.ok(!("statusCode" in e));
      return true;
    },
  );
});
