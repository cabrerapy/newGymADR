import assert from "node:assert/strict";
import { mock } from "node:test";
import {
  GetItemCommand,
  PutItemCommand,
  DeleteItemCommand,
  TransactWriteItemsCommand,
  type TransactWriteItem,
} from "@aws-sdk/client-dynamodb";
import { acceptanceFixture } from "./acceptance-local-fixtures.js";
import { actor, policy } from "./gym-domain-fixtures.js";
import {
  LocalGymDatabase,
  GYM_TABLE,
  type GymCommand,
  type Row,
} from "../src/persistence/gym-local/database.js";
import { connectGymRepositories } from "../src/persistence/gym-local/repositories.js";
import {
  createSchedule,
  changeScheduleStatus,
  generateOccurrence,
  createOccurrence,
} from "../src/domain/gym/classes.js";
import { assignCoach } from "../src/domain/gym/assignments.js";
import { registerStudent } from "../src/domain/gym/students.js";
import { businessDate, addDays, weekday } from "../src/domain/gym/time.js";
import {
  entityKey,
  occurrenceRows,
} from "../src/persistence/gym-local/codec.js";
import type { ApplicationUser } from "../src/contracts/identity.js";
import type { ClassOccurrence } from "../src/domain/gym/models.js";
export async function persistenceFixture() {
  const auth = await acceptanceFixture();
  const gym = auth.c.gymRef;
  let now = new Date(auth.now()).toISOString();
  const admin = actor("ADMIN", gym, auth.c.userRef); // Existing fixture identity only, no token/login.
  const users = new Map<string, ApplicationUser>();
  const coach = actor("COACH", gym, "synthetic-coach-a").user!,
    coach2 = actor("COACH", gym, "synthetic-coach-b").user!;
  users.set(coach.id, coach);
  users.set(coach2.id, coach2);
  const db = new LocalGymDatabase(gym, auth.ns, auth.c.sessionRef),
    other = new LocalGymDatabase(gym, auth.ns, auth.c.sessionRef);
  const owned = new Map<string, Row>();
  const track = (c: GymCommand) => {
    const ops =
      c instanceof TransactWriteItemsCommand
        ? (c.input.TransactItems ?? [])
        : c instanceof PutItemCommand
          ? [{ Put: c.input }]
          : [];
    for (const op of ops) {
      const row = op.Put?.Item ?? op.Delete?.Key;
      if (row) {
        assert.equal((op.Put ?? op.Delete)!.TableName, GYM_TABLE);
        assert.ok(row.PK!.S!.startsWith(`GYM#${gym}`));
        owned.set(`${row.PK!.S}:${row.SK!.S}`, { PK: row.PK!, SK: row.SK! });
      }
    }
  };
  const send = db.send.bind(db),
    send2 = other.send.bind(other);
  const stub = mock.method(db, "send", async (c: GymCommand) => {
      track(c);
      return send(c);
    }),
    stub2 = mock.method(other, "send", async (c: GymCommand) => {
      track(c);
      return send2(c);
    });
  const options = {
    actor: admin,
    fence: auth.c,
    epoch: auth.epoch,
    policy: { ...policy, conflictScope: "coach" as const },
    now: () => now,
    resolveUser: async (id: string) => users.get(id) ?? null,
  };
  const a = await connectGymRepositories(db, options),
    b = await connectGymRepositories(other, options);
  let sequence = 0;
  const date = addDays(businessDate(now), 2);
  function student(id = "synthetic-student", userId?: string) {
    return registerStudent(
      {
        id,
        gymId: gym,
        givenName: "Persona",
        familyName: "Sintetica",
        contact: { email: "synthetic@example.invalid" },
        ...(userId ? { applicationUserId: userId } : {}),
      },
      admin,
      now,
      { byId: null, byUser: null },
      userId ? users.get(userId)! : null,
    );
  }
  async function schedule(
    ref = `synthetic-schedule-${sequence++}`,
    teacher = coach,
    start = "08:00",
  ) {
    const draft = createSchedule(
      {
        id: ref,
        gymId: gym,
        title: "Clase sintetica",
        weekday: weekday(date),
        startTime: start,
        durationMinutes: 60,
        capacity: 10,
        coachUserId: teacher.id,
        validFrom: date,
        validUntil: addDays(date, 90),
        timeZone: "America/Asuncion",
      },
      admin,
      options.policy,
      now,
    );
    await a.schedules.createUnique(draft);
    const assignment = assignCoach(
      {
        id: `synthetic-assignment-${sequence++}`,
        gymId: gym,
        coachUserId: teacher.id,
        targetKind: "schedule",
        targetId: ref,
        validFrom: now,
        validUntil: new Date(Date.parse(now) + 100 * 86400000).toISOString(),
      },
      teacher,
      { id: ref, gymId: gym, kind: "schedule" },
      admin,
      now,
    );
    await a.assignments.createUnique(assignment);
    const active = changeScheduleStatus(
      draft,
      "active",
      1,
      admin,
      options.policy,
      now,
      assignment,
    );
    await a.schedules.replace(active, 1);
    return {
      draft,
      schedule: active,
      assignment,
      occurrence: () =>
        generateOccurrence(active, date, assignment, options.policy, now, []),
    };
  }
  async function read(at: Row) {
    return (
      await send(
        new GetItemCommand({
          TableName: GYM_TABLE,
          Key: { PK: at.PK!, SK: at.SK! },
          ConsistentRead: true,
        }),
      )
    ).Item;
  }
  async function rawPut(row: Row) {
    assert.ok(owned.has(`${row.PK!.S}:${row.SK!.S}`));
    return send(new PutItemCommand({ TableName: GYM_TABLE, Item: row }));
  }
  function own(at: Row) {
    owned.set(`${at.PK!.S}:${at.SK!.S}`, { PK: at.PK!, SK: at.SK! });
  }
  async function seedCount(o: ClassOccurrence, count: number, client = other) {
    const updated = { ...o, version: o.version + 1, allocatedCount: count };
    const writes = occurrenceRows(updated, options.policy).map((Item) => ({
      Put: { TableName: GYM_TABLE, Item },
    }));
    await client.send(new TransactWriteItemsCommand({ TransactItems: writes }));
    return updated;
  }
  async function close() {
    try {
      stub.mock.restore();
      stub2.mock.restore();
      for (const at of owned.values()) {
        await send(new DeleteItemCommand({ TableName: GYM_TABLE, Key: at }));
        assert.equal(await read(at), undefined);
      }
    } finally {
      db.close();
      other.close();
      await auth.close();
    }
  }
  return {
    auth,
    gym,
    now: () => now,
    setNow: (n: string) => {
      now = n;
    },
    date,
    admin,
    coach,
    coach2,
    users,
    db,
    other,
    a,
    b,
    options,
    student,
    schedule,
    read,
    rawPut,
    own,
    seedCount,
    close,
  };
}
export type PersistenceFixture = Awaited<ReturnType<typeof persistenceFixture>>;
export const condition = (o: ClassOccurrence) => ({
  expectedVersion: o.version,
  expectedStatus: o.status,
  expectedAllocatedCount: o.allocatedCount,
  expectedStartsAt: o.startsAt,
});
