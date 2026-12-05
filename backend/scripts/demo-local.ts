/** Local CLI laboratory only. Reuses isolated integration fixtures, never HTTP auth. */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { coachFixture, command } from "../tests/coach-assignments-fixtures.js";
import { actor } from "../tests/gym-domain-fixtures.js";
import { AdministrativeServices } from "../src/application/gym/services.js";
import { AdministrativeEvidenceServices } from "../src/application/gym/evidence-diagnostics.js";
import { connectEvidenceQueries } from "../src/persistence/gym-local/evidence-queries.js";
import { weekday, addDays } from "../src/domain/gym/time.js";

const rows: {
  operation: string;
  result: string;
  details: string;
  persistence: string;
}[] = [];
const add = (
  operation: string,
  result: string,
  details: string,
  persistence = "Lectura de persistencia local",
) => rows.push({ operation, result, details, persistence });
let fixture: Awaited<ReturnType<typeof coachFixture>> | undefined;
let passed = false,
  cleaned = false;
try {
  const f = (fixture = await coachFixture());
  const service = new AdministrativeServices(f.pa, f.context);
  const other = new AdministrativeServices(f.pb, f.context);
  const ref = { gymId: f.gym, id: "synthetic-visual-student" };
  await service.createStudent(
    command(
      { ...ref, givenName: "Persona", familyName: "Sintética" },
      "synthetic-visual-create",
    ),
  );
  const student = await service.getStudent(ref);
  assert.equal(student.givenName, "Persona");
  add(
    "Alta y consulta de alumno",
    "APROBADO",
    `Persona Sintética · versión ${student.version}`,
    "Escritura y lectura verificadas",
  );
  const list = await service.listStudents({
    gymId: f.gym,
    page: { limit: 10 },
  });
  assert.ok(list.items.some((s) => s.id === ref.id));
  add(
    "Listado de alumnos",
    "APROBADO",
    `${list.items.length} alumno sintético observado`,
  );
  const scheduleId = "synthetic-visual-schedule";
  await service.createDraft(
    command(
      {
        id: scheduleId,
        gymId: f.gym,
        title: "Clase sintética",
        weekday: weekday(f.date),
        startTime: "08:00",
        durationMinutes: 60,
        capacity: 10,
        coachUserId: f.coach.id,
        validFrom: f.date,
        validUntil: addDays(f.date, 30),
        timeZone: "America/Asuncion",
      },
      "synthetic-visual-schedule-create",
    ),
  );
  const schedule = await service.getSchedule({ gymId: f.gym, id: scheduleId });
  assert.equal(schedule.status, "draft");
  add(
    "Programación en borrador",
    "APROBADO",
    `Clase sintética · 08:00 · capacidad 10 · ${schedule.status}`,
    "Escritura y lectura verificadas; no activa clases",
  );
  const assignment = f.assignment(scheduleId, "synthetic-visual-assignment");
  await f.a.createAssignment(command(assignment, "synthetic-visual-assign"));
  await f.a.extendAssignment(
    command(
      {
        gymId: f.gym,
        id: assignment.id,
        expectedVersion: 1,
        changes: { validUntil: f.after(14) },
      },
      "synthetic-visual-extend",
    ),
  );
  const extended = await f.a.getAssignment({ gymId: f.gym, id: assignment.id });
  assert.equal(extended.version, 2);
  add(
    "Asignación y extensión",
    "APROBADO",
    "Profesor sintético · vigencia extendida a 14 días · versión 2",
    "Escritura y lectura verificadas",
  );
  await f.a.revokeAssignment(
    command(
      { gymId: f.gym, id: assignment.id, expectedVersion: 2 },
      "synthetic-visual-revoke",
    ),
  );
  const revoked = await f.a.getAssignment({ gymId: f.gym, id: assignment.id });
  assert.equal(revoked.status, "revoked");
  add(
    "Revocación de asignación",
    "APROBADO",
    "Estado revoked · versión 3",
    "Escritura y lectura verificadas",
  );
  const forbidden = new AdministrativeServices(f.pa, {
    ...f.context,
    actor: actor("COACH", f.gym),
  });
  await assert.rejects(
    forbidden.createStudent(
      command(
        {
          ...ref,
          id: "synthetic-forbidden",
          givenName: "Persona",
          familyName: "Rechazada",
        },
        "synthetic-visual-forbidden",
      ),
    ),
    { code: "FORBIDDEN" },
  );
  add(
    "Falta de permisos",
    "RECHAZO ESPERADO",
    "FORBIDDEN · contexto COACH sintético del laboratorio",
    "Sin escritura aceptada",
  );
  const results = await Promise.allSettled(
    [service, other].map((s, i) =>
      s.updateStudent(
        command(
          {
            ...ref,
            expectedVersion: 1,
            changes: { familyName: `Sintética ${i + 1}` },
          },
          `synthetic-visual-race-${i}`,
        ),
      ),
    ),
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const rejected = results.find(
    (r) => r.status === "rejected",
  ) as PromiseRejectedResult;
  assert.ok(
    ["VERSION_CONFLICT", "TRANSACTION_CONFLICT"].includes(rejected.reason.code),
  );
  assert.equal((await service.getStudent(ref)).version, 2);
  add(
    "Dos actualizaciones concurrentes",
    "APROBADO",
    `Una aceptada; otra ${rejected.reason.code}; versión persistida 2`,
    "Una única actualización aceptada",
  );
  await assert.rejects(
    service.updateStudent(
      command(
        { ...ref, expectedVersion: 1, changes: { familyName: "Obsoleta" } },
        "synthetic-visual-stale",
      ),
    ),
    { code: "VERSION_CONFLICT" },
  );
  add(
    "Versión obsoleta",
    "RECHAZO ESPERADO",
    "VERSION_CONFLICT · versión 1 rechazada después de persistir versión 2",
    "Sin escritura aceptada",
  );
  const evidence = new AdministrativeEvidenceServices(
    await connectEvidenceQueries(f.db, f.options),
    f.context,
  );
  const receipt = await evidence.getEvidence({
    gymId: f.gym,
    kind: "student.create",
    operationId: "synthetic-visual-create",
  });
  assert.equal(receipt.targetId, ref.id);
  add(
    "Consulta de evidencia",
    "APROBADO",
    `student.create · versión ${receipt.version}`,
  );
  const diagnosis = await evidence.diagnose({
    gymId: f.gym,
    entity: { kind: "student", id: ref.id },
    operations: [
      { kind: "student.create", operationId: "synthetic-visual-create" },
    ],
  });
  assert.equal(diagnosis.status, "CONSISTENT");
  add(
    "Diagnóstico administrativo",
    "APROBADO",
    `${diagnosis.status} · alcance limitado a registros observados`,
  );
  passed = true;
} catch {
  add(
    "Ejecución del laboratorio",
    "NO COMPLETADA",
    "Una dependencia o validación falló. Revisar las suites locales; no se publican excepciones internas.",
    "No se presume persistencia adicional",
  );
  process.exitCode = 1;
} finally {
  if (fixture) {
    try {
      await fixture.close();
      cleaned = true;
    } catch {
      process.exitCode = 1;
      add(
        "Limpieza",
        "ERROR",
        "No se pudo confirmar la limpieza de las claves propias.",
        "Revisar laboratorio antes de repetir",
      );
    }
  }
}
if (cleaned)
  add(
    "Limpieza de datos propios",
    "APROBADO",
    "Fixture aislada eliminada y ausencia de sus claves verificada",
    "Solo claves pertenecientes a esta ejecución",
  );
const escape = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
const html = `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>ADR Cross · resultados locales</title><style>body{font:16px system-ui;background:#10150f;color:#fff;margin:0;padding:24px;line-height:1.6}main{max-width:1100px;margin:auto}h1,h2{color:#c7a24a}article{border:1px solid #668044;border-radius:12px;padding:18px;margin:16px 0}a{color:#c7a24a}.banner{background:#c7a24a;color:#0b0d0b;padding:12px;font-weight:800}small{color:#ddd}</style><main><p class="banner">MODO DEMOSTRACIÓN — DATOS SINTÉTICOS</p><h1>Resultados funcionales del backend</h1><p>Generado: ${escape(new Date().toISOString())}. Resultado: ${passed && cleaned ? "APROBADO" : "NO COMPLETADO"}.</p><p>Servicios reales C1/C2/C3 ejecutados por CLI contra DynamoDB Local. Este HTML es estático: no llama APIs, no inicia sesión y no permite administrar datos. Los datos de esta ejecución se limpian al finalizar; el reporte conserva solo resultados sanitizados.</p>${rows.map((r) => `<article><h2>${escape(r.operation)}</h2><strong>${escape(r.result)}</strong><p>${escape(r.details)}</p><small>Persistencia: ${escape(r.persistence)}</small></article>`).join("")}<h2>Qué puede probarse visualmente</h2><p>La web pública es navegable. El visor privado muestra componentes existentes y estados de interfaz; sus botones no ejecutan estos servicios. No están conectados alumnos, reservas, pagos, asistencia ni autenticación real.</p><p><a href="http://127.0.0.1:4200/">Web pública</a> · <a href="http://127.0.0.1:4300/">Visor local</a></p></main></html>`;
const directory = new URL("../../docs/local-review/", import.meta.url);
await mkdir(directory, { recursive: true });
await writeFile(new URL("functional-report.html", directory), html);
console.log(
  `Reporte local: ${fileURLToPath(new URL("functional-report.html", directory))}; resultado ${passed && cleaned ? "APROBADO" : "NO COMPLETADO"}`,
);
