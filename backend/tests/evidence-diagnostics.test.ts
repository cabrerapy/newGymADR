import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AdministrativeEvidenceServices,
  evaluateDiagnostic,
  type DiagnosticRequest,
  type Observation,
  type EvidenceSummary,
  type EvidenceQueries,
} from "../src/application/gym/evidence-diagnostics.js";
import { actor, admin, gym, now, policy } from "./gym-domain-fixtures.js";
import {
  PutItemCommand,
  DeleteItemCommand,
  TransactWriteItemsCommand,
} from "@aws-sdk/client-dynamodb";
import { LocalGymDatabase } from "../src/persistence/gym-local/database.js";
import { DiagnosticReadView } from "../src/persistence/gym-local/evidence-queries.js";
const request: DiagnosticRequest = {
  gymId: gym,
  entity: { kind: "student", id: "synthetic-student" },
  operations: [{ kind: "student.create", operationId: "synthetic-op" }],
};
const receipt: EvidenceSummary = {
  ...request.operations[0]!,
  targetId: "synthetic-student",
  version: 1,
  generation: 2,
  at: now,
};
const observation: Observation = {
  entity: { ...request.entity, version: 1, status: "active" },
  receipts: [receipt],
  generation: 2,
};
test("C3 unit: runtime read firewall blocks every mutation before invoking client", async () => {
  const db = new LocalGymDatabase(
    "synthetic-gym",
    "synthetic-context",
    "synthetic-session",
  );
  let calls = 0;
  db.send = async () => {
    calls++;
    throw new Error("Should never be reached");
  };
  try {
    const view = new DiagnosticReadView(db);
    for (const c of [
      new PutItemCommand({ TableName: "adr-cross-main", Item: {} }),
      new DeleteItemCommand({ TableName: "adr-cross-main", Key: {} }),
      new TransactWriteItemsCommand({ TransactItems: [] }),
    ])
      await assert.rejects(view.send(c), { code: "FORBIDDEN" });
    assert.equal(calls, 0);
  } finally {
    db.close();
  }
});
test("C3 unit: partial observation is indeterminate rather than an empty receipt history", () => {
  const r = evaluateDiagnostic(request, { ...observation, receipts: [] });
  assert.equal(r.status, "INDETERMINATE");
  assert.equal(r.atomic, false);
});
test("C3 unit: current atomic receipt and entity are consistent within observed scope", () =>
  assert.equal(evaluateDiagnostic(request, observation).status, "CONSISTENT"));
test("C3 unit: legacy entity with no provenance is indeterminate, not corrupt", () => {
  const r = evaluateDiagnostic(
    { ...request, operations: [] },
    { ...observation, receipts: [] },
  );
  assert.equal(r.status, "INDETERMINATE");
  assert.ok(r.reasons.includes("NO_OPERATION_PROVENANCE"));
});
test("C3 unit: absent requested receipt is incomplete, not proof of corruption", () => {
  const r = evaluateDiagnostic(request, { ...observation, receipts: [null] });
  assert.equal(r.status, "INCOMPLETE");
  assert.ok(r.reasons.includes("RECEIPT_NOT_OBSERVED"));
});
test("C3 unit: receipt referring to absent entity contradicts atomic acceptance", () =>
  assert.equal(
    evaluateDiagnostic(request, { ...observation, entity: null }).status,
    "INCONSISTENT",
  ));
test("C3 unit: historical lower receipt version is valid but later receipt is contradictory", () => {
  assert.equal(
    evaluateDiagnostic(request, {
      ...observation,
      entity: { ...observation.entity!, version: 3 },
    }).status,
    "CONSISTENT",
  );
  assert.ok(
    evaluateDiagnostic(request, {
      ...observation,
      receipts: [{ ...receipt, version: 3 }],
    }).reasons.includes("VERSION_BEHIND_RECEIPT"),
  );
});
test("C3 unit: different generations cannot prove a rollback or duplicate acceptance", () => {
  const r = evaluateDiagnostic(request, {
    ...observation,
    receipts: [{ ...receipt, generation: 1, version: 20 }],
  });
  assert.equal(r.status, "INDETERMINATE");
  assert.ok(!r.reasons.includes("VERSION_BEHIND_RECEIPT"));
});
test("C3 unit: distinct receipts for same entity revision in current generation conflict", () => {
  const ref = {
      kind: "student.profile" as const,
      operationId: "synthetic-other",
    },
    r = evaluateDiagnostic(
      { ...request, operations: [...request.operations, ref] },
      { ...observation, receipts: [receipt, { ...receipt, ...ref }] },
    );
  assert.equal(r.status, "INCONSISTENT");
  assert.ok(r.reasons.includes("DUPLICATE_ACCEPTANCE"));
});
test("C3 unit: revocation history does not require every earlier receipt to say revoked", () => {
  const q: DiagnosticRequest = {
    ...request,
    entity: { kind: "assignment", id: "synthetic-student" },
    operations: [
      { kind: "assignment.create", operationId: "synthetic-op" },
      { kind: "assignment.revoke", operationId: "synthetic-revoke" },
    ],
  };
  const r = evaluateDiagnostic(q, {
    ...observation,
    entity: { ...q.entity, status: "revoked", version: 2 },
    receipts: [
      { ...receipt, ...q.operations[0]! },
      { ...receipt, ...q.operations[1]!, version: 2 },
    ],
  });
  assert.equal(r.status, "CONSISTENT");
});
test("C3 unit: terminal revocation conflicts with active or later entity in same generation", () => {
  const q: DiagnosticRequest = {
    ...request,
    entity: { kind: "assignment", id: receipt.targetId },
    operations: [
      { kind: "assignment.revoke", operationId: receipt.operationId },
    ],
  };
  const r = evaluateDiagnostic(q, {
    ...observation,
    entity: { ...q.entity, status: "active", version: 3 },
    receipts: [{ ...receipt, ...q.operations[0]!, version: 2 }],
  });
  assert.equal(r.status, "INCONSISTENT");
  assert.ok(r.reasons.includes("REVOCATION_STATE_MISMATCH"));
});
test("C3 unit: concurrent change and storage failure are indeterminate without atomic claim", () => {
  for (const flag of [{ changed: true }, { unavailable: true }]) {
    const r = evaluateDiagnostic(request, {
      entity: null,
      receipts: [],
      generation: 2,
      ...flag,
    });
    assert.equal(r.status, "INDETERMINATE");
    assert.equal(r.atomic, false);
  }
});
test("C3 unit: query service rejects all other roles and inactive users without I/O", async () => {
  let calls = 0;
  const failure = async (): Promise<never> => {
    calls++;
    throw new Error("private detail");
  };
  const port: EvidenceQueries = {
    get: failure,
    list: failure,
    diagnose: failure,
  };
  for (const a of [
    actor("COACH"),
    actor("STUDENT"),
    actor("COMMUNITY_MANAGER"),
    { ...admin, user: { ...admin.user!, status: "inactive" as const } },
  ]) {
    const s = new AdministrativeEvidenceServices(port, {
      actor: a,
      gymId: gym,
      policy,
      now: () => now,
    });
    await assert.rejects(s.diagnose(request), { code: "FORBIDDEN" });
  }
  assert.equal(calls, 0);
});
test("C3 unit: limits duplicate references and foreign scope reject before I/O", async () => {
  let calls = 0;
  const failure = async (): Promise<never> => {
    calls++;
    throw new Error("private detail");
  };
  const s = new AdministrativeEvidenceServices(
    { get: failure, list: failure, diagnose: failure },
    { actor: admin, gymId: gym, policy, now: () => now },
  );
  await assert.rejects(
    s.diagnose({
      ...request,
      operations: Array(9).fill(request.operations[0]),
    }),
    { code: "INVALID_INPUT" },
  );
  await assert.rejects(
    s.diagnose({
      ...request,
      operations: [request.operations[0]!, request.operations[0]!],
    }),
    { code: "INVALID_INPUT" },
  );
  await assert.rejects(s.diagnose({ ...request, gymId: "synthetic-other" }), {
    code: "FORBIDDEN",
  });
  await assert.rejects(
    s.listEvidence({ gymId: gym, kind: "student.create", page: { limit: 21 } }),
    { code: "INVALID_INPUT" },
  );
  assert.equal(calls, 0);
});
