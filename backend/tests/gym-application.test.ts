import assert from "node:assert/strict";
import { test } from "node:test";
import { admin, actor, gym, now, policy } from "./gym-domain-fixtures.js";
import {
  registerStudent,
  reviseStudent,
  changeStudentStatus,
} from "../src/domain/gym/students.js";
import { AdministrativeServices } from "../src/application/gym/services.js";
import { AdministrativeError, safely } from "../src/application/gym/errors.js";
import type { AdministrativePersistence } from "../src/application/gym/contracts.js";
import { GymDomainError } from "../src/domain/gym/validation.js";
const original = registerStudent(
  {
    id: "synthetic-student",
    gymId: gym,
    givenName: "Persona",
    familyName: "Sintetica",
    contact: { email: "synthetic@example.invalid" },
  },
  admin,
  now,
  { byId: null, byUser: null },
);
function unit() {
  let calls = 0;
  const unavailable = async (): Promise<never> => {
    calls++;
    throw new Error("private database detail");
  };
  const persistence: AdministrativePersistence = {
    readAssignmentResource: unavailable,
    assignments: {
      get: unavailable,
      listByTarget: unavailable,
      listByCoach: unavailable,
      listEffective: unavailable,
      createUnique: unavailable,
      replace: unavailable,
    },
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
    execute: unavailable,
  };
  return {
    persistence,
    calls: () => calls,
    context: { actor: admin, gymId: gym, policy, now: () => now },
  };
}
test("C1 unit: profile edit normalizes names and preserves all immutable data", () => {
  const next = reviseStudent(
    original,
    { givenName: "  Nueva  " },
    1,
    admin,
    now,
  );
  assert.equal(next.givenName, "Nueva");
  assert.equal(next.createdAt, original.createdAt);
  assert.equal(next.joinedAt, original.joinedAt);
  assert.equal(next.version, 2);
  assert.deepEqual(next.contact, original.contact);
  assert.equal(original.givenName, "Persona");
});
test("C1 unit: profile no-op and empty patch do not create a revision", () => {
  assert.throws(() => reviseStudent(original, {}, 1, admin, now));
  assert.throws(
    () => reviseStudent(original, { givenName: "Persona" }, 1, admin, now),
    { code: "INVALID_STATE" },
  );
});
test("C1 unit: profile rejects immutable additions, bad contact and unknown personal data", () => {
  for (const changes of [
    { id: "synthetic-forged" },
    { applicationUserId: "synthetic-user" },
    { birthDate: "2020-01-01" },
    { contact: { email: "bad" } },
    { contact: { phone: "123" } },
  ])
    assert.throws(() =>
      reviseStudent(original, changes as never, 1, admin, now),
    );
});
test("C1 unit: profile rejects stale version, archived state and non-admin", () => {
  assert.throws(
    () => reviseStudent(original, { givenName: "Otra" }, 2, admin, now),
    { code: "VERSION_CONFLICT" },
  );
  const archived = changeStudentStatus(original, "archived", 1, admin, now);
  assert.throws(
    () => reviseStudent(archived, { givenName: "Otra" }, 2, admin, now),
    { code: "INVALID_STATE" },
  );
  assert.throws(
    () =>
      reviseStudent(original, { givenName: "Otra" }, 1, actor("COACH"), now),
    { code: "FORBIDDEN" },
  );
});
test("C1 unit: context cannot elevate missing or forged capabilities", async () => {
  for (const user of [
    actor("COACH"),
    { ...admin, identity: { ...admin.identity!, capabilities: [] } },
  ]) {
    const u = unit(),
      service = new AdministrativeServices(u.persistence, {
        ...u.context,
        actor: user,
      });
    await assert.rejects(service.getStudent({ gymId: gym, id: original.id }), {
      code: "FORBIDDEN",
    });
    assert.equal(u.calls(), 0);
  }
});
test("C1 unit: malformed command never reaches persistence", async () => {
  const u = unit(),
    s = new AdministrativeServices(u.persistence, u.context);
  for (const v of [
    null,
    { operationId: "bad#id", input: {} },
    { operationId: "synthetic-op", input: null },
  ])
    await assert.rejects(s.createStudent(v as never), {
      code: "INVALID_INPUT",
    });
  assert.equal(u.calls(), 0);
});
test("C1 unit: nested getters symbols and cyclic objects are rejected without invocation", async () => {
  const u = unit(),
    s = new AdministrativeServices(u.persistence, u.context);
  let invoked = false;
  const getter = {
    gymId: gym,
    id: original.id,
    get givenName() {
      invoked = true;
      return "Persona";
    },
    familyName: "Sintetica",
  };
  await assert.rejects(
    s.createStudent({ operationId: "synthetic-op", input: getter }),
    { code: "INVALID_INPUT" },
  );
  assert.equal(invoked, false);
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  await assert.rejects(
    s.createStudent({ operationId: "synthetic-op", input: cyclic } as never),
    { code: "INVALID_INPUT" },
  );
  const fields = {
    gymId: gym,
    id: original.id,
    givenName: "Persona",
    familyName: "Sintetica",
  };
  for (const input of [
    { ...fields, [Symbol("unexpected")]: "value" },
    Object.assign(Object.create({ unexpected: true }), fields),
  ])
    await assert.rejects(
      s.createStudent({ operationId: "synthetic-op", input }),
      { code: "INVALID_INPUT" },
    );
  assert.equal(u.calls(), 0);
});
test("C1 unit: wrong tenant and unsupported list filters fail without I/O", async () => {
  const u = unit(),
    s = new AdministrativeServices(u.persistence, u.context);
  await assert.rejects(
    s.listStudents({ gymId: "synthetic-other", page: { limit: 1 } }),
    { code: "FORBIDDEN" },
  );
  await assert.rejects(s.listStudents({ gymId: gym, page: { limit: 100 } }), {
    code: "INVALID_INPUT",
  });
  await assert.rejects(
    s.listSchedules({
      gymId: gym,
      page: { limit: 1 },
      search: "raw-scan",
    } as never),
    { code: "INVALID_INPUT" },
  );
  assert.equal(u.calls(), 0);
});
test("C1 unit: native failures expose no transport details or HTTP contract", async () => {
  const u = unit(),
    s = new AdministrativeServices(u.persistence, u.context);
  await assert.rejects(
    s.getStudent({ gymId: gym, id: original.id }),
    (e: unknown) => {
      assert.ok(e instanceof AdministrativeError);
      assert.equal(e.code, "PERSISTENCE_ERROR");
      assert.ok(!e.message.includes("private"));
      assert.ok(!("statusCode" in e));
      return true;
    },
  );
});
test("C1 unit: application maps domain and persistence categories distinctly", async () => {
  const cases = [
    ["NOT_FOUND", "NOT_FOUND"],
    ["DUPLICATE", "DUPLICATE"],
    ["VERSION_CONFLICT", "VERSION_CONFLICT"],
    ["INVALID_STATE", "INVALID_TRANSITION"],
  ] as const;
  for (const [input, expected] of cases)
    await assert.rejects(
      safely(async () => {
        throw new GymDomainError(input);
      }),
      { code: expected },
    );
  for (const [input, expected] of [
    ["CONFLICT", "TRANSACTION_CONFLICT"],
    ["UNCERTAIN", "UNCERTAIN"],
    ["UNAVAILABLE", "PERSISTENCE_ERROR"],
    ["INVALID_CURSOR", "INVALID_INPUT"],
  ] as const)
    await assert.rejects(
      safely(async () => {
        throw { code: input, details: "private" };
      }),
      { code: expected },
    );
});
test("C1 unit: profile contact replacement introduces no new attributes", () => {
  const result = reviseStudent(
    original,
    { contact: { phone: "+99900000000" } },
    1,
    admin,
    now,
  );
  assert.deepEqual(result.contact, { phone: "+99900000000" });
  assert.equal(result.status, "active");
  assert.ok(!("birthDate" in result));
});
test("C1 unit: service snapshots actor to avoid caller mutation elevation", async () => {
  const u = unit(),
    coach = actor("COACH");
  const s = new AdministrativeServices(u.persistence, {
    ...u.context,
    actor: coach,
  });
  Object.assign(coach, admin);
  await assert.rejects(s.getStudent({ gymId: gym, id: original.id }), {
    code: "FORBIDDEN",
  });
  assert.equal(u.calls(), 0);
});
