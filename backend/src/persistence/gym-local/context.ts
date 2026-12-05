import {
  GetItemCommand,
  TransactGetItemsCommand,
  type TransactWriteItem,
} from "@aws-sdk/client-dynamodb";
import type {
  PortalCapability,
  ApplicationUser,
} from "../../contracts/identity.js";
import { authorize } from "../../authorization/authorize.js";
import { demand } from "../../domain/gym/validation.js";
import { utc } from "../../domain/gym/time.js";
import type { DomainActor, DomainPolicy } from "../../domain/gym/models.js";
import { validatePolicy } from "../../domain/gym/capacity.js";
import { PersistentLocalEpochAuthority } from "../../epoch-local/authority.js";
import {
  decodeState,
  epochKey,
  same,
  assertReceipt,
} from "../../epoch-local/model.js";
import { EPOCH_LOCAL_TABLE } from "../../epoch-local/database.js";
import { SESSION_LOCAL_TABLE } from "../../infrastructure/session-dynamodb-local.js";
import { decodeSession, sessionKey } from "../../session/session-item.js";
import { isSessionActive } from "../../session/session.js";
import {
  input,
  guardKey,
  guard,
  decodeGuard,
  type AcceptanceInput,
} from "../../acceptance-local/model.js";
import {
  sendGym,
  LocalGymDatabase,
  GymStorageError,
  type Row,
} from "./database.js";
import { stable, check } from "./codec.js";
export interface GymPersistenceContext {
  readonly actor: DomainActor;
  readonly fence: AcceptanceInput;
  readonly epoch: PersistentLocalEpochAuthority;
  readonly policy: DomainPolicy;
  readonly now: () => string;
  readonly resolveUser: (id: string) => Promise<ApplicationUser | null>;
}
export class GymContext {
  readonly actor: DomainActor;
  readonly fence: AcceptanceInput;
  readonly policy: DomainPolicy;
  constructor(
    readonly db: Pick<
      LocalGymDatabase,
      "gymId" | "epochNamespace" | "sessionRef" | "send"
    >,
    private readonly options: GymPersistenceContext,
  ) {
    this.actor = JSON.parse(JSON.stringify(options.actor));
    this.fence = input(options.fence);
    this.policy = Object.freeze({ ...options.policy });
    validatePolicy(this.policy);
    demand(this.policy.conflictScope === "coach");
    demand(
      this.fence.gymRef === db.gymId &&
        this.fence.namespace === db.epochNamespace &&
        this.fence.sessionRef === db.sessionRef,
    );
    demand(
      this.actor.user?.id === this.fence.userRef &&
        this.actor.user?.gymId === db.gymId,
      "FORBIDDEN",
    );
  }
  now() {
    const t = this.options.now();
    utc(t);
    return t;
  }
  async user(id: string) {
    try {
      return await this.options.resolveUser(id);
    } catch {
      throw new GymStorageError("UNAVAILABLE");
    }
  }
  authorize(gym: string, cap: PortalCapability) {
    demand(gym === this.db.gymId, "GYM_MISMATCH");
    const d = authorize({
      ...this.actor,
      requiredCapability: cap,
      requiredScope: "gym",
      resource: { gymId: gym },
    });
    demand(d.allowed && d.effectiveRole === "ADMIN", "FORBIDDEN");
  }
  /** Recheck deadlines immediately before submission against the exact checked rows. */
  atCommit(conditions: TransactWriteItem[]) {
    const now = Date.parse(this.now());
    for (const op of conditions) {
      const c = op.ConditionCheck;
      if (!c) continue;
      const row: Row = { ...c.Key };
      for (const [alias, name] of Object.entries(
        c.ExpressionAttributeNames ?? {},
      )) {
        const value = c.ExpressionAttributeValues?.[alias.replace("#", ":")];
        if (value) row[name] = value;
      }
      if (
        c.TableName === EPOCH_LOCAL_TABLE &&
        row.PK?.S === `P#${this.fence.namespace}`
      ) {
        const kind = (["user", "family", "session"] as const).find(
          (k) => stable(guardKey(this.fence, k)) === stable(c.Key),
        );
        demand(
          kind && decodeGuard(this.fence, kind, row).expiresAt > now,
          "FORBIDDEN",
        );
      }
      if (c.TableName === SESSION_LOCAL_TABLE) {
        demand(
          isSessionActive(
            decodeSession(row, this.fence.sessionRef),
            new Date(now),
          ),
          "FORBIDDEN",
        );
        c.ExpressionAttributeValues![":now"] = { N: String(now) };
      }
    }
  }
  async snapshot(
    cap: PortalCapability,
    extra: { table: string; key: Row }[] = [],
  ): Promise<{ conditions: TransactWriteItem[]; items: (Row | undefined)[] }> {
    this.authorize(this.db.gymId, cap);
    let state;
    try {
      state = await this.options.epoch.read();
    } catch {
      throw new GymStorageError("UNAVAILABLE");
    }
    const c = this.fence;
    demand(
      state.mode === "serving" &&
        state.generation === c.generation &&
        state.revision === c.controlRevision,
      "FORBIDDEN",
    );
    const raw = (
      await sendGym(
        this.db,
        new GetItemCommand({
          TableName: EPOCH_LOCAL_TABLE,
          Key: epochKey(c.namespace),
          ConsistentRead: true,
        }),
      )
    ).Item;
    demand(same(decodeState(c.namespace, raw), state), "FORBIDDEN");
    const targets = [
      { table: EPOCH_LOCAL_TABLE, key: epochKey(c.namespace) },
      {
        table: EPOCH_LOCAL_TABLE,
        key: epochKey(c.namespace, raw!.operationId!.S!),
      },
      ...(["user", "family", "session"] as const).map((k) => ({
        table: EPOCH_LOCAL_TABLE,
        key: guardKey(c, k),
      })),
      { table: SESSION_LOCAL_TABLE, key: sessionKey(c.sessionRef) },
      ...extra,
    ];
    const result = await sendGym(
      this.db,
      new TransactGetItemsCommand({
        TransactItems: targets.map((t) => ({
          Get: { TableName: t.table, Key: t.key },
        })),
      }),
    );
    demand(result.Responses?.length === targets.length, "FORBIDDEN");
    const rows = result.Responses.map((r) => r.Item);
    demand(stable(rows[0]) === stable(raw), "FORBIDDEN");
    try {
      demand(rows[1]?.payload?.S);
      const parsed = JSON.parse(rows[1].payload.S);
      assertReceipt(
        c.namespace,
        raw!.operationId!.S!,
        parsed.before,
        state,
        rows[1],
      );
    } catch {
      throw new GymStorageError("INVALID_RECORD");
    }
    const now = Date.parse(this.now());
    (["user", "family", "session"] as const).forEach((kind, i) => {
      const g = decodeGuard(c, kind, rows[i + 2]);
      demand(
        stable(g) === stable(guard(c, kind, g.expiresAt)) && g.expiresAt > now,
        "FORBIDDEN",
      );
    });
    const session = decodeSession(rows[5]!, c.sessionRef);
    demand(
      isSessionActive(session, new Date(now)) &&
        session.createdAt.getTime() <= now &&
        session.lastSeenAt.getTime() <= now &&
        session.applicationUserId === this.actor.user!.id &&
        session.gymId === this.db.gymId &&
        session.version === c.sessionVersion,
      "FORBIDDEN",
    );
    const conditions = rows.slice(0, 6).map((r, i) => {
      demand(r, "FORBIDDEN");
      return check(targets[i]!.table, r);
    });
    conditions[5]!.ConditionCheck!.ConditionExpression +=
      " AND effectiveExpiresAt > :now";
    conditions[5]!.ConditionCheck!.ExpressionAttributeValues![":now"] = {
      N: String(now),
    };
    return { conditions, items: rows.slice(6) };
  }
}
