import type { GymCommand } from "../src/persistence/gym-local/database.js";
import { mock } from "node:test";
import { persistenceFixture } from "./gym-persistence-fixtures.js";
import { CoachAssignmentServices } from "../src/application/gym/coach-assignments.js";
import { connectAdministrativePersistence } from "../src/persistence/gym-local/administrative.js";
import { createSchedule } from "../src/domain/gym/classes.js";
import { weekday, addDays } from "../src/domain/gym/time.js";
import type { AssignmentDraft } from "../src/domain/gym/models.js";
export const command = <T>(input: T, operationId = "synthetic-operation") => ({
  operationId,
  input,
});
export async function coachFixture() {
  const f = await persistenceFixture();
  try {
    const pa = await connectAdministrativePersistence(f.db, f.options),
      pb = await connectAdministrativePersistence(f.other, f.options);
    const context = {
        actor: f.admin,
        gymId: f.gym,
        policy: f.options.policy,
        now: f.now,
      },
      directory = { get: f.options.resolveUser };
    const a = new CoachAssignmentServices(pa, context, directory),
      b = new CoachAssignmentServices(pb, context, directory);
    let n = 0;
    async function resource(ref = `synthetic-resource-${n++}`) {
      const s = createSchedule(
        {
          id: ref,
          gymId: f.gym,
          title: "Recurso administrativo sintetico",
          weekday: weekday(f.date),
          startTime: "08:00",
          durationMinutes: 60,
          capacity: 10,
          coachUserId: f.coach.id,
          validFrom: f.date,
          validUntil: addDays(f.date, 30),
          timeZone: "America/Asuncion",
        },
        f.admin,
        f.options.policy,
        f.now(),
      );
      await f.a.schedules.createUnique(s);
      return s;
    }
    const after = (days: number) =>
      new Date(Date.parse(f.now()) + days * 86400000).toISOString();
    function assignment(
      targetId: string,
      id = `synthetic-assignment-${n++}`,
    ): AssignmentDraft {
      return {
        id,
        gymId: f.gym,
        coachUserId: f.coach.id,
        targetKind: "schedule",
        targetId,
        validFrom: f.now(),
        validUntil: after(7),
      };
    }
    return {
      ...f,
      repositories: f.a,
      otherRepositories: f.b,
      pa,
      pb,
      a,
      b,
      context,
      directory,
      resource,
      assignment,
      after,
    };
  } catch (e) {
    await f.close();
    throw e;
  }
}
export type CoachFixture = Awaited<ReturnType<typeof coachFixture>>;
export async function run(work: (f: CoachFixture) => Promise<void>) {
  const f = await coachFixture();
  try {
    await work(f);
  } finally {
    await f.close();
  }
}
// Command timing only; all transactions/competing writes still execute against DynamoDB Local.
export async function paused(
  f: CoachFixture,
  action: () => Promise<unknown>,
  compete: () => Promise<unknown>,
) {
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((r) => (release = r)),
    ready = new Promise<void>((r) => (entered = r)),
    send = f.db.send.bind(f.db);
  let armed = true;
  const stub = mock.method(f.db, "send", async (c: GymCommand) => {
    if (c.constructor.name === "TransactWriteItemsCommand" && armed) {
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
