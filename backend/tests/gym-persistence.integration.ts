import assert from "node:assert/strict";
import { test } from "node:test";
import { persistenceFixture } from "./gym-persistence-fixtures.js";
test("004B smoke: student and generated class persist through independent clients", async () => {
  const f = await persistenceFixture();
  try {
    const s = f.student();
    await f.a.students.createUnique(s);
    assert.deepEqual(await f.b.students.get(f.gym, s.id), s);
    const p = await f.schedule();
    const o = p.occurrence();
    await f.a.occurrences.createUnique(o);
    assert.deepEqual(await f.b.occurrences.get(f.gym, o.id), o);
  } finally {
    await f.close();
  }
});
