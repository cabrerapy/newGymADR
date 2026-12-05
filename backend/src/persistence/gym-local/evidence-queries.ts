import {
  GetItemCommand,
  QueryCommand,
  TransactGetItemsCommand,
} from "@aws-sdk/client-dynamodb";
import { GymContext, type GymPersistenceContext } from "./context.js";
import {
  LocalGymDatabase,
  GYM_TABLE,
  GymStorageError,
  sendGym,
  type GymCommand,
  type Row,
} from "./database.js";
import {
  administrativeKey,
  decodeAdministrativeEvidence,
} from "./administrative-evidence.js";
import {
  entityKey,
  decode,
  stable,
  cursor,
  nextCursor,
  assignmentRows,
  rowId,
} from "./codec.js";
import { assignmentBucket, readBucket, interval } from "./intervals.js";
import {
  demand,
  id,
  whole,
  GymDomainError,
} from "../../domain/gym/validation.js";
import { AdministrativeError } from "../../application/gym/errors.js";
import {
  evaluateDiagnostic,
  entityForOperation,
  diagnosticCapability,
  type EvidenceQueries,
  type EvidenceRef,
  type EvidenceSummary,
  type DiagnosticRequest,
  type DiagnosticReason,
} from "../../application/gym/evidence-diagnostics.js";
import type { CommandKind } from "../../application/gym/contracts.js";
import type { PageRequest } from "../../domain/gym/repositories.js";
import type { CoachAssignment } from "../../domain/gym/models.js";
/** Runtime firewall: no mutation command can reach the supplied real client. */
export class DiagnosticReadView {
  constructor(private readonly db: LocalGymDatabase) {}
  get gymId() {
    return this.db.gymId;
  }
  get epochNamespace() {
    return this.db.epochNamespace;
  }
  get sessionRef() {
    return this.db.sessionRef;
  }
  async send(command: GymCommand) {
    demand(
      command instanceof GetItemCommand ||
        command instanceof QueryCommand ||
        command instanceof TransactGetItemsCommand,
      "FORBIDDEN",
    );
    const result = await sendGym(this.db, command);
    if (
      command instanceof TransactGetItemsCommand &&
      result.Responses?.length !== command.input.TransactItems?.length
    )
      throw new GymStorageError("UNAVAILABLE");
    return result;
  }
}
export class LocalEvidenceQueries implements EvidenceQueries {
  private readonly view: DiagnosticReadView;
  private readonly ctx: GymContext;
  constructor(db: LocalGymDatabase, options: GymPersistenceContext) {
    this.view = new DiagnosticReadView(db);
    this.ctx = new GymContext(this.view, options);
  }
  private ref(gym: string, kind: CommandKind, operationId: string) {
    this.ctx.authorize(gym, diagnosticCapability(entityForOperation(kind)));
    return administrativeKey({ gymId: gym, kind, operationId });
  }
  private summary(row: Row, ref: EvidenceRef): EvidenceSummary {
    const e = decodeAdministrativeEvidence(row, administrativeKey(ref));
    if (e.kind !== ref.kind || e.operationId !== ref.operationId)
      throw new GymStorageError("INVALID_RECORD");
    return {
      kind: e.kind,
      operationId: e.operationId,
      targetId: e.targetId,
      version: e.version,
      at: e.at,
      generation: e.generation,
    };
  }
  private async snapshot(
    gym: string,
    kind: Parameters<typeof diagnosticCapability>[0],
    keys: Row[],
  ) {
    this.ctx.authorize(gym, diagnosticCapability(kind));
    try {
      return await this.ctx.snapshot(
        diagnosticCapability(kind),
        keys.map((key) => ({ table: GYM_TABLE, key })),
      );
    } catch (e) {
      if (
        (e instanceof GymDomainError && e.code === "FORBIDDEN") ||
        (e && typeof e === "object" && "code" in e && e.code === "DENIED")
      )
        throw new AdministrativeError("AUTHORIZATION_REVOKED");
      throw e;
    }
  }
  async get(ref: EvidenceRef) {
    const at = this.ref(ref.gymId, ref.kind, ref.operationId);
    const data = await this.snapshot(ref.gymId, entityForOperation(ref.kind), [
      at,
    ]);
    return data.items[0] ? this.summary(data.items[0], ref) : null;
  }
  async list(input: { gymId: string; kind: CommandKind; page: PageRequest }) {
    const base = this.ref(input.gymId, input.kind, "synthetic-probe"),
      pk = base.PK!.S!,
      scope = `admin-evidence:${input.kind}`;
    whole(input.page.limit, 1, 20);
    const start = cursor(pk, "OP#", scope, input.page.cursor);
    const result = await this.view.send(
      new QueryCommand({
        TableName: GYM_TABLE,
        ConsistentRead: true,
        KeyConditionExpression: "PK = :pk AND begins_with(SK, :prefix)",
        ExpressionAttributeValues: {
          ":pk": { S: pk },
          ":prefix": { S: "OP#" },
        },
        Limit: input.page.limit,
        ...(start ? { ExclusiveStartKey: start } : {}),
      }),
    );
    const rows = result.Items ?? [];
    if (rows.length > input.page.limit)
      throw new GymStorageError("INVALID_RECORD");
    const keys = rows.map((r) => {
      const sk = r.SK?.S;
      demand(r.PK?.S === pk && sk?.startsWith("OP#"));
      id(sk!.slice(3));
      return { PK: r.PK!, SK: r.SK! };
    });
    const data = await this.snapshot(
      input.gymId,
      entityForOperation(input.kind),
      keys,
    );
    if (rows.some((row, i) => stable(row) !== stable(data.items[i])))
      throw new AdministrativeError("UNCERTAIN");
    const items = rows.map((row, i) =>
      this.summary(data.items[i]!, {
        gymId: input.gymId,
        kind: input.kind,
        operationId: row.SK!.S!.slice(3),
      }),
    );
    const next = nextCursor(result.LastEvaluatedKey, scope);
    return { items, ...(next ? { nextCursor: next } : {}) };
  }
  async diagnose(input: DiagnosticRequest) {
    this.ctx.authorize(input.gymId, diagnosticCapability(input.entity.kind));
    demand(input.operations.length <= 8);
    const receiptKeys = input.operations.map((r) =>
      this.ref(input.gymId, r.kind, r.operationId),
    );
    const keys = [
      entityKey(input.entity.kind, input.gymId, input.entity.id),
      ...receiptKeys,
    ];
    try {
      const first = await this.snapshot(input.gymId, input.entity.kind, keys);
      let candidate: ReturnType<typeof decode> | null = null;
      try {
        candidate = first.items[0]
          ? decode(
              input.entity.kind,
              input.gymId,
              input.entity.id,
              first.items[0],
              this.ctx.policy,
            )
          : null;
      } catch {
        /* Interpret only after the final protected observation. */
      }
      const extra: Row[] = [];
      if (candidate && input.entity.kind === "assignment") {
        const a = candidate as CoachAssignment;
        this.ctx.authorize(input.gymId, diagnosticCapability(a.targetKind));
        extra.push(
          ...assignmentRows(a, this.ctx.policy)
            .slice(1)
            .map((r) => ({ PK: r.PK!, SK: r.SK! })),
          assignmentBucket(a),
          entityKey(a.targetKind, input.gymId, a.targetId),
        );
      }
      const all = [...keys, ...extra];
      demand(new Set(all.map(rowId)).size === all.length);
      const final = await this.snapshot(input.gymId, input.entity.kind, all);
      if (first.items.some((row, i) => stable(row) !== stable(final.items[i])))
        return evaluateDiagnostic(input, {
          entity: null,
          receipts: [],
          generation: this.ctx.fence.generation,
          changed: true,
        });
      const issues: DiagnosticReason[] = [];
      let entity: null | ReturnType<typeof decode> = null;
      if (final.items[0]) {
        try {
          entity = decode(
            input.entity.kind,
            input.gymId,
            input.entity.id,
            final.items[0],
            this.ctx.policy,
          );
        } catch {
          let reason: DiagnosticReason = "MALFORMED_RECORD";
          try {
            const p = JSON.parse(final.items[0].payload?.S ?? "");
            if (p.gymId !== input.gymId) reason = "GYM_REFERENCE_MISMATCH";
            else if (p.id !== input.entity.id)
              reason = "ENTITY_REFERENCE_MISMATCH";
          } catch {}
          issues.push(reason);
        }
      }
      const receipts = input.operations.map((r, i) => {
        const row = final.items[i + 1];
        if (!row) return null;
        try {
          const e = decodeAdministrativeEvidence(row, receiptKeys[i]!);
          if (e.kind !== r.kind || e.operationId !== r.operationId) {
            issues.push("OPERATION_REFERENCE_MISMATCH");
            return null;
          }
          return this.summary(row, { ...r, gymId: input.gymId });
        } catch {
          issues.push("MALFORMED_RECORD");
          return null;
        }
      });
      if (entity && input.entity.kind === "assignment" && extra.length) {
        const a = entity as CoachAssignment,
          rows = final.items.slice(keys.length),
          expected = assignmentRows(a, this.ctx.policy).slice(1);
        for (let i = 0; i < 2; i++)
          if (!rows[i]) issues.push("AUXILIARY_RECORD_MISSING");
          else if (stable(rows[i]) !== stable(expected[i]))
            issues.push("TARGET_REFERENCE_INVALID");
        if (!rows[2]) {
          if (a.status === "active") issues.push("AUXILIARY_RECORD_MISSING");
        } else
          try {
            const items = readBucket(rows[2], extra[2]!).intervals,
              own = items.filter((v) => v.id === a.id);
            if (
              a.status === "revoked"
                ? own.length > 0
                : own.length !== 1 || stable(own[0]) !== stable(interval(a))
            )
              issues.push("TARGET_REFERENCE_INVALID");
          } catch {
            issues.push("MALFORMED_RECORD");
          }
        if (!rows[3]) issues.push("AUXILIARY_RECORD_MISSING");
        else
          try {
            decode(
              a.targetKind,
              input.gymId,
              a.targetId,
              rows[3],
              this.ctx.policy,
            );
          } catch {
            issues.push("TARGET_REFERENCE_INVALID");
          }
      }
      return evaluateDiagnostic(input, {
        entityPresent: final.items[0] !== undefined,
        entity: entity
          ? {
              kind: input.entity.kind,
              id: entity.id,
              version: entity.version,
              status: entity.status,
            }
          : null,
        receipts,
        generation: this.ctx.fence.generation,
        issues,
      });
    } catch (e) {
      if (e instanceof GymStorageError && e.code === "UNAVAILABLE")
        return evaluateDiagnostic(input, {
          entity: null,
          receipts: [],
          generation: this.ctx.fence.generation,
          unavailable: true,
        });
      throw e;
    }
  }
}
export async function connectEvidenceQueries(
  db: LocalGymDatabase,
  options: GymPersistenceContext,
) {
  await db.ready();
  return new LocalEvidenceQueries(db, options);
}
