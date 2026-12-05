import assert from "node:assert/strict";
import { test, mock } from "node:test";
import {
  GetItemCommand,
  QueryCommand,
  TransactGetItemsCommand,
  PutItemCommand,
  DeleteItemCommand,
} from "@aws-sdk/client-dynamodb";
import { coachFixture, command } from "./coach-assignments-fixtures.js";
import { actor } from "./gym-domain-fixtures.js";
import { AdministrativeServices } from "../src/application/gym/services.js";
import {
  AdministrativeEvidenceServices,
  type DiagnosticRequest,
} from "../src/application/gym/evidence-diagnostics.js";
import {
  connectEvidenceQueries,
  DiagnosticReadView,
} from "../src/persistence/gym-local/evidence-queries.js";
import { administrativeKey } from "../src/persistence/gym-local/administrative-evidence.js";
import {
  entityKey,
  stable,
  record,
} from "../src/persistence/gym-local/codec.js";
import {
  GYM_TABLE,
  type GymCommand,
  type Row,
  GymStorageError,
} from "../src/persistence/gym-local/database.js";
async function fixture() {
  const f = await coachFixture();
  try {
    const queries = await connectEvidenceQueries(f.db, f.options);
    return {
      ...f,
      queries,
      diagnostics: new AdministrativeEvidenceServices(queries, f.context),
      students: new AdministrativeServices(f.pa, f.context),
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
const request = (
  f: Fixture,
  id = "synthetic-student",
  operations: DiagnosticRequest["operations"] = [
    { kind: "student.create", operationId: "synthetic-op" },
  ],
): DiagnosticRequest => ({
  gymId: f.gym,
  entity: { kind: "student", id },
  operations,
});
async function student(
  f: Fixture,
  id = "synthetic-student",
  operationId = "synthetic-op",
) {
  await f.students.createStudent(
    command(
      {
        id,
        gymId: f.gym,
        givenName: "Persona",
        familyName: "Sintetica",
        contact: { email: "synthetic@example.invalid" },
      },
      operationId,
    ),
  );
  return id;
}
const receiptKey = (
  f: Fixture,
  kind: DiagnosticRequest["operations"][number]["kind"] = "student.create",
  operationId = "synthetic-op",
) => administrativeKey({ gymId: f.gym, kind, operationId });
async function rewrite(
  f: Fixture,
  at: Row,
  change: (payload: Record<string, unknown>) => void,
) {
  const row = (await f.read(at))!,
    data = JSON.parse(row.payload!.S!) as Record<string, unknown>;
  change(data);
  const next: Row = { ...row, payload: { S: stable(data) } };
  if (
    row.entity?.S !== "gym-admin-evidence-v1" &&
    typeof data.version === "number"
  )
    next.version = { N: String(data.version) };
  await f.rawPut(next);
}
async function remove(f: Fixture, at: Row) {
  await f.other.send(
    new DeleteItemCommand({
      TableName: GYM_TABLE,
      Key: { PK: at.PK!, SK: at.SK! },
    }),
  );
}
test("C3: loss of an originally atomic command receipt is reported as missing evidence without invented provenance", () =>
  run(async (f) => {
    await student(f);
    await remove(f, receiptKey(f));
    const r = await f.diagnostics.diagnose(request(f));
    assert.equal(r.status, "INCOMPLETE");
    assert.ok(r.reasons.includes("RECEIPT_NOT_OBSERVED"));
    assert.equal(
      (await f.pa.students.get(f.gym, "synthetic-student"))!.version,
      1,
    );
  }));
test("C3: assignment diagnostic read consumption includes edges registry and target atomically", async (t) =>
  run(async (f) => {
    const s = await f.resource(),
      v = f.assignment(s.id);
    await f.a.createAssignment(command(v));
    let get = 0,
      tg = 0,
      items = 0;
    const main = f.db.send.bind(f.db),
      control = f.auth.controlDb.send.bind(f.auth.controlDb);
    const a = mock.method(f.db, "send", async (c: GymCommand) => {
        if (c instanceof GetItemCommand) get++;
        else if (c instanceof TransactGetItemsCommand) {
          tg++;
          items += c.input.TransactItems!.length;
        } else assert.fail("Unexpected operation");
        return main(c);
      }),
      b = mock.method(
        f.auth.controlDb,
        "send",
        async (c: Parameters<typeof f.auth.controlDb.send>[0]) => {
          assert.ok(c instanceof GetItemCommand);
          get++;
          return control(c);
        },
      );
    try {
      const r = await f.diagnostics.diagnose({
        gymId: f.gym,
        entity: { kind: "assignment", id: v.id },
        operations: [
          { kind: "assignment.create", operationId: "synthetic-operation" },
        ],
      });
      assert.equal(r.status, "CONSISTENT");
      assert.deepEqual({ get, tg, items }, { get: 6, tg: 2, items: 20 });
      t.diagnostic(
        JSON.stringify({ case: "assignment-diagnostic", get, tg, items }),
      );
    } finally {
      a.mock.restore();
      b.mock.restore();
    }
  }));
test("C3: ADMIN reads existing C1 evidence with no digest actor names or contact", () =>
  run(async (f) => {
    await student(f);
    const r = await f.diagnostics.getEvidence({
      gymId: f.gym,
      kind: "student.create",
      operationId: "synthetic-op",
    });
    assert.equal(r.version, 1);
    for (const text of ["actorId", "digest", "example.invalid", "Persona"])
      assert.ok(!JSON.stringify(r).includes(text));
    assert.equal(
      (await f.diagnostics.diagnose(request(f))).status,
      "CONSISTENT",
    );
  }));
for (const role of ["COACH", "STUDENT", "COMMUNITY_MANAGER"] as const)
  test(`C3: ${role} cannot read administrative evidence`, () =>
    run(async (f) => {
      const s = new AdministrativeEvidenceServices(f.queries, {
        ...f.context,
        actor: actor(role, f.gym, f.auth.c.userRef),
      });
      await assert.rejects(
        s.getEvidence({
          gymId: f.gym,
          kind: "student.create",
          operationId: "synthetic-op",
        }),
        { code: "FORBIDDEN" },
      );
    }));
test("C3: inactive application user and foreign gym are denied", () =>
  run(async (f) => {
    const s = new AdministrativeEvidenceServices(f.queries, {
      ...f.context,
      actor: { ...f.admin, user: { ...f.admin.user!, status: "inactive" } },
    });
    await assert.rejects(s.diagnose(request(f)), { code: "FORBIDDEN" });
    await assert.rejects(
      f.diagnostics.diagnose({ ...request(f), gymId: "synthetic-foreign" }),
      { code: "FORBIDDEN" },
    );
  }));
test("C3: absent known receipt is NOT_FOUND while requested missing evidence is INCOMPLETE", () =>
  run(async (f) => {
    await f.pa.students.createUnique(f.student());
    await assert.rejects(
      f.diagnostics.getEvidence({
        gymId: f.gym,
        kind: "student.create",
        operationId: "synthetic-op",
      }),
      { code: "NOT_FOUND" },
    );
    const r = await f.diagnostics.diagnose(request(f));
    assert.equal(r.status, "INCOMPLETE");
    assert.ok(r.reasons.includes("RECEIPT_NOT_OBSERVED"));
  }));
test("C3: legacy repository entity without operation provenance is not corruption", () =>
  run(async (f) => {
    await f.pa.students.createUnique(f.student());
    const r = await f.diagnostics.diagnose(request(f, "synthetic-student", []));
    assert.equal(r.status, "INDETERMINATE");
    assert.ok(r.reasons.includes("NO_OPERATION_PROVENANCE"));
  }));
test("C3: receipt with deleted own entity is inconsistent in same generation", () =>
  run(async (f) => {
    await student(f);
    await remove(f, entityKey("student", f.gym, "synthetic-student"));
    const r = await f.diagnostics.diagnose(request(f));
    assert.equal(r.status, "INCONSISTENT");
    assert.ok(r.reasons.includes("ENTITY_MISSING"));
  }));
test("C3: absent entity and absent evidence are incomplete rather than corruption", () =>
  run(async (f) => {
    assert.equal(
      (await f.diagnostics.diagnose(request(f))).status,
      "INCOMPLETE",
    );
  }));
test("C3: receipt version ahead of entity is inconsistent", () =>
  run(async (f) => {
    await student(f);
    await rewrite(f, receiptKey(f), (p) => {
      p.version = 3;
    });
    const r = await f.diagnostics.diagnose(request(f));
    assert.equal(r.status, "INCONSISTENT");
    assert.ok(r.reasons.includes("VERSION_BEHIND_RECEIPT"));
  }));
test("C3: older receipt remains consistent after a valid later profile revision", () =>
  run(async (f) => {
    await student(f);
    await f.students.updateStudent(
      command(
        {
          gymId: f.gym,
          id: "synthetic-student",
          expectedVersion: 1,
          changes: { givenName: "Otra" },
        },
        "synthetic-edit",
      ),
    );
    const r = await f.diagnostics.diagnose(request(f));
    assert.equal(r.status, "CONSISTENT");
    assert.equal(r.entity!.version, 2);
    assert.equal(r.receipts[0]!.version, 1);
  }));
test("C3: foreign gym inside own row payload is detected without leaking it", () =>
  run(async (f) => {
    await student(f);
    await rewrite(f, entityKey("student", f.gym, "synthetic-student"), (p) => {
      p.gymId = "synthetic-private-foreign";
    });
    const r = await f.diagnostics.diagnose(request(f));
    assert.equal(r.status, "INCONSISTENT");
    assert.ok(r.reasons.includes("GYM_REFERENCE_MISMATCH"));
    assert.ok(!JSON.stringify(r).includes("synthetic-private-foreign"));
  }));
test("C3: contradictory operation identifier in receipt is inconsistent", () =>
  run(async (f) => {
    await student(f);
    await rewrite(f, receiptKey(f), (p) => {
      p.operationId = "synthetic-contradiction";
    });
    const r = await f.diagnostics.diagnose(request(f));
    assert.equal(r.status, "INCONSISTENT");
    assert.ok(r.reasons.includes("OPERATION_REFERENCE_MISMATCH"));
  }));
test("C3: receipt target mismatch is a scoped association contradiction", () =>
  run(async (f) => {
    await student(f);
    await rewrite(f, receiptKey(f), (p) => {
      p.targetId = "synthetic-other";
    });
    const r = await f.diagnostics.diagnose(request(f));
    assert.equal(r.status, "INCONSISTENT");
    assert.ok(r.reasons.includes("ENTITY_REFERENCE_MISMATCH"));
  }));
test("C3: distinct receipts claiming one revision are detected without global scan", () =>
  run(async (f) => {
    await student(f);
    const at = receiptKey(f, "student.create", "synthetic-duplicate"),
      row = (await f.read(receiptKey(f)))!,
      payload = JSON.parse(row.payload!.S!);
    payload.operationId = "synthetic-duplicate";
    f.own(at);
    await f.rawPut(record(at, "gym-admin-evidence-v1", payload, 1));
    const r = await f.diagnostics.diagnose(
      request(f, "synthetic-student", [
        { kind: "student.create", operationId: "synthetic-op" },
        { kind: "student.create", operationId: "synthetic-duplicate" },
      ]),
    );
    assert.equal(r.status, "INCONSISTENT");
    assert.ok(r.reasons.includes("DUPLICATE_ACCEPTANCE"));
  }));
test("C3: valid assignment creation and terminal revocation history is consistent", () =>
  run(async (f) => {
    const s = await f.resource(),
      a = f.assignment(s.id);
    await f.a.createAssignment(command(a, "synthetic-create"));
    await f.a.revokeAssignment(
      command(
        { gymId: f.gym, id: a.id, expectedVersion: 1 },
        "synthetic-revoke",
      ),
    );
    const r = await f.diagnostics.diagnose({
      gymId: f.gym,
      entity: { kind: "assignment", id: a.id },
      operations: [
        { kind: "assignment.create", operationId: "synthetic-create" },
        { kind: "assignment.revoke", operationId: "synthetic-revoke" },
      ],
    });
    assert.equal(r.status, "CONSISTENT");
    assert.equal(r.entity!.status, "revoked");
  }));
test("C3: revocation receipt cannot match a reactivated assignment", () =>
  run(async (f) => {
    const s = await f.resource(),
      a = f.assignment(s.id);
    await f.a.createAssignment(command(a));
    await f.a.revokeAssignment(
      command({ gymId: f.gym, id: a.id, expectedVersion: 1 }),
    );
    await rewrite(f, entityKey("assignment", f.gym, a.id), (p) => {
      p.status = "active";
    });
    const r = await f.diagnostics.diagnose({
      gymId: f.gym,
      entity: { kind: "assignment", id: a.id },
      operations: [
        { kind: "assignment.revoke", operationId: "synthetic-operation" },
      ],
    });
    assert.equal(r.status, "INCONSISTENT");
    assert.ok(r.reasons.includes("REVOCATION_STATE_MISMATCH"));
  }));
test("C3: missing assignment auxiliary data is incomplete while wrong canonical target is inconsistent", () =>
  run(async (f) => {
    const s = await f.resource(),
      a = f.assignment(s.id);
    await f.a.createAssignment(command(a));
    await remove(f, entityKey("schedule", f.gym, s.id));
    const q: DiagnosticRequest = {
      gymId: f.gym,
      entity: { kind: "assignment", id: a.id },
      operations: [
        { kind: "assignment.create", operationId: "synthetic-operation" },
      ],
    };
    assert.equal((await f.diagnostics.diagnose(q)).status, "INCOMPLETE");
    await rewrite(f, entityKey("assignment", f.gym, a.id), (p) => {
      p.targetId = "synthetic-wrong";
    });
    assert.equal((await f.diagnostics.diagnose(q)).status, "INCONSISTENT");
  }));
test("C3: old generation is indeterminate rather than an asserted rollback", () =>
  run(async (f) => {
    await student(f);
    await rewrite(f, receiptKey(f), (p) => {
      p.generation = 1;
      p.version = 40;
    });
    const r = await f.diagnostics.diagnose(request(f));
    assert.equal(r.status, "INDETERMINATE");
    assert.ok(r.reasons.includes("HISTORICAL_GENERATION"));
  }));
test("C3: evidence pages are bounded ordered and cursor cannot change kind", () =>
  run(async (f) => {
    for (let i = 0; i < 5; i++)
      await student(f, `synthetic-${i}`, `synthetic-${i}`);
    let cursor: string | undefined;
    const ids: string[] = [];
    do {
      const p = await f.diagnostics.listEvidence({
        gymId: f.gym,
        kind: "student.create",
        page: { limit: 2, ...(cursor ? { cursor } : {}) },
      });
      assert.ok(p.items.length <= 2);
      ids.push(...p.items.map((r) => r.operationId));
      cursor = p.nextCursor;
    } while (cursor);
    assert.deepEqual(
      ids,
      [0, 1, 2, 3, 4].map((i) => `synthetic-${i}`),
    );
    const first = await f.diagnostics.listEvidence({
      gymId: f.gym,
      kind: "student.create",
      page: { limit: 2 },
    });
    await assert.rejects(
      f.diagnostics.listEvidence({
        gymId: f.gym,
        kind: "student.profile",
        page: { limit: 2, cursor: first.nextCursor },
      }),
      { code: "INVALID_INPUT" },
    );
    await assert.rejects(
      f.diagnostics.listEvidence({
        gymId: f.gym,
        kind: "student.create",
        page: { limit: 21 },
      }),
      { code: "INVALID_INPUT" },
    );
  }));
test("C3: schedule evidence uses the same versioned receipt contract", () =>
  run(async (f) => {
    const s = await f.resource();
    const services = new AdministrativeServices(f.pb, f.context);
    await services.updateDraft(
      command(
        {
          gymId: f.gym,
          id: s.id,
          expectedVersion: 1,
          changes: { title: "Otro titulo" },
        },
        "synthetic-edit",
      ),
    );
    assert.equal(
      (
        await f.diagnostics.diagnose({
          gymId: f.gym,
          entity: { kind: "schedule", id: s.id },
          operations: [
            { kind: "schedule.draft", operationId: "synthetic-edit" },
          ],
        })
      ).status,
      "CONSISTENT",
    );
  }));
test("C3: independent writer between discovery and final snapshot yields INDETERMINATE", () =>
  run(async (f) => {
    await student(f);
    const send = f.db.send.bind(f.db);
    let snapshots = 0;
    const stub = mock.method(f.db, "send", async (c: GymCommand) => {
      if (c instanceof TransactGetItemsCommand && ++snapshots === 2)
        await new AdministrativeServices(f.pb, f.context).updateStudent(
          command(
            {
              gymId: f.gym,
              id: "synthetic-student",
              expectedVersion: 1,
              changes: { givenName: "Concurrente" },
            },
            "synthetic-concurrent",
          ),
        );
      return send(c);
    });
    try {
      const r = await f.diagnostics.diagnose(request(f));
      assert.equal(r.status, "INDETERMINATE");
      assert.equal(r.atomic, false);
      assert.ok(r.reasons.includes("OBSERVATION_CHANGED"));
    } finally {
      stub.mock.restore();
    }
  }));
test("C3: unavailable or partial storage responses never become absence or consistency", () =>
  run(async (f) => {
    await student(f);
    const send = f.db.send.bind(f.db);
    for (const partial of [false, true]) {
      const stub = mock.method(f.db, "send", async (c: GymCommand) => {
        if (c instanceof TransactGetItemsCommand) {
          if (partial) return { Responses: [] };
          throw new GymStorageError("UNAVAILABLE");
        }
        return send(c);
      });
      try {
        const r = await f.diagnostics.diagnose(request(f));
        assert.equal(r.status, "INDETERMINATE");
        assert.ok(r.reasons.includes("STORAGE_UNAVAILABLE"));
        assert.equal(r.receipts.length, 0);
      } finally {
        stub.mock.restore();
      }
    }
  }));
test("C3: revoked session denies read and cannot be hidden as a diagnostic result", () =>
  run(async (f) => {
    await student(f);
    await f.auth.revoke("user");
    await assert.rejects(f.diagnostics.diagnose(request(f)), {
      code: "AUTHORIZATION_REVOKED",
    });
  }));
test("C3: read firewall refuses mutation and queries leave owned rows byte-identical", () =>
  run(async (f) => {
    await student(f);
    const before = await f.read(
        entityKey("student", f.gym, "synthetic-student"),
      ),
      receipt = await f.read(receiptKey(f)),
      security = await f.auth.backup(),
      send = f.db.send.bind(f.db);
    const stub = mock.method(f.db, "send", async (c: GymCommand) => {
      assert.ok(
        c instanceof GetItemCommand ||
          c instanceof QueryCommand ||
          c instanceof TransactGetItemsCommand,
      );
      return send(c);
    });
    try {
      await f.diagnostics.getEvidence({
        gymId: f.gym,
        kind: "student.create",
        operationId: "synthetic-op",
      });
      await f.diagnostics.listEvidence({
        gymId: f.gym,
        kind: "student.create",
        page: { limit: 20 },
      });
      await f.diagnostics.diagnose(request(f));
      await assert.rejects(
        new DiagnosticReadView(f.db).send(
          new PutItemCommand({
            TableName: GYM_TABLE,
            Item: entityKey("student", f.gym, "synthetic-forbidden"),
          }),
        ),
      );
    } finally {
      stub.mock.restore();
    }
    assert.deepEqual(
      await f.read(entityKey("student", f.gym, "synthetic-student")),
      before,
    );
    assert.deepEqual(await f.read(receiptKey(f)), receipt);
    assert.deepEqual(await f.auth.backup(), security);
  }));
test("C3: count actual read calls separately from fixture writes", async (t) =>
  run(async (f) => {
    await student(f);
    let get = 0,
      query = 0,
      tg = 0,
      items = 0;
    const main = f.db.send.bind(f.db),
      control = f.auth.controlDb.send.bind(f.auth.controlDb);
    const a = mock.method(f.db, "send", async (c: GymCommand) => {
      if (c instanceof GetItemCommand) get++;
      else if (c instanceof QueryCommand) query++;
      else if (c instanceof TransactGetItemsCommand) {
        tg++;
        items += c.input.TransactItems!.length;
      } else assert.fail("Diagnostic attempted a write");
      return main(c);
    });
    const b = mock.method(
      f.auth.controlDb,
      "send",
      async (c: Parameters<typeof f.auth.controlDb.send>[0]) => {
        assert.ok(c instanceof GetItemCommand);
        get++;
        return control(c);
      },
    );
    try {
      await f.diagnostics.getEvidence({
        gymId: f.gym,
        kind: "student.create",
        operationId: "synthetic-op",
      });
      assert.deepEqual(
        { get, query, tg, items },
        { get: 3, query: 0, tg: 1, items: 7 },
      );
      get = query = tg = items = 0;
      await f.diagnostics.diagnose(request(f));
      assert.deepEqual(
        { get, query, tg, items },
        { get: 6, query: 0, tg: 2, items: 16 },
      );
      t.diagnostic(
        JSON.stringify({ case: "student-diagnostic", get, query, tg, items }),
      );
      get = query = tg = items = 0;
      await f.diagnostics.listEvidence({
        gymId: f.gym,
        kind: "student.create",
        page: { limit: 2 },
      });
      assert.deepEqual(
        { get, query, tg, items },
        { get: 3, query: 1, tg: 1, items: 7 },
      );
    } finally {
      a.mock.restore();
      b.mock.restore();
    }
  }));
