# NP-004A — Núcleo de alumnos, horarios y clases

Fecha: 2026-11-30. Alcance: dominio puro del backend y contratos de repositorio, sin persistencia nueva, endpoints, frontend o autenticación operativa. Solo ADR Cross. No control de versiones.

## 1. Análisis previo y compatibilidad

Revisados PROJECT_STATUS, NP-001.2-architecture, ADR-DB-001/ADR-ARCH-001, esquema local/infra por lectura, identidad/autorización 2B y modelos editoriales de frontend. No hay documentos independientes NP-000/NP-001 en el repositorio; NP-001.2 declara su consolidación y contiene las reglas iniciales disponibles. No se inventa el contenido faltante.

No había implementaciones de Student, ClassSchedule, ClassOccurrence o CoachAssignment en backend. ScheduleSlot/CoachReference del frontend son contenido público editorial, con estado de aprobación y horarios aún no confirmados: no son entidades operativas ni deben convertirse en alumnos/profesores reales. Se preservan frontend y BFF íntegros. El diseño histórico JWT/API Gateway no reemplaza las decisiones BFF posteriores.

Reglas previas preservadas para trabajo futuro: una reserva por alumno/día, cancelación hasta una hora antes, membresías con inicio administrativo y WOD diario. No reservas, membresías, WOD operativo o pagos implementados en este incremento.

## 2. Entidades y campos

Todas las entidades usan id, gymId, version positiva y createdAt/updatedAt UTC canónicos. IDs opacos hasta 128 caracteres, sin delimitadores de claves; no se generan desde nombre/email. Timestamps se reciben de un reloj backend confiable; no del navegador. Cada cambio devuelve snapshot nuevo sin mutar el anterior.

| Entidad | Campos específicos |
|---|---|
| Student | givenName/familyName, status, joinedAt, contact opcional {email,phone}, applicationUserId opcional |
| ClassSchedule | title, weekday ISO 1=lunes…7=domingo, startTime HH:mm, durationMinutes, capacity, coachUserId, validFrom/validUntil locales, timeZone America/Asuncion, status |
| ClassOccurrence | title/localDate, startsAt/endsAt UTC, capacity, allocatedCount, coachUserId, status, timeZone; scheduleId/scheduleVersion juntos cuando procede |
| CoachAssignment | coachUserId, targetKind schedule/occurrence, targetId, validFrom/validUntil UTC, status |

CoachUser reutiliza ApplicationUser; DomainActor es Pick de AuthorizationContext con identity/user. No segundo modelo de usuario, tabla de identidades o proveedor ficticio. La vinculación alumno↔usuario requiere un usuario backend confiable, activo, STUDENT y del mismo gimnasio. Ausencia de vinculación está permitida y no concede acceso.

Minimización de PII: no documento, nacimiento, salud, dirección, pagos o contraseña. Nombre/apellido se normalizan NFC/trim y tienen límite; contacto opcional, email con validación sintáctica acotada y sin controles, teléfono con forma internacional. No se afirma verificación de correo/teléfono o validación RFC exhaustiva. Pruebas usan nombres genéricos, example.invalid y número ficticio de prefijo no real. Fecha de alta de creación es now backend, sin backdating administrativo en esta API.

## 3. Estados y transiciones

| Entidad | Transiciones implementadas |
|---|---|
| Student | Alta active; active→inactive/suspended/archived; inactive→active/archived; suspended→active/inactive/archived; archived terminal |
| ClassSchedule | Alta draft; draft→active/archived; active→paused/archived; paused→active/archived; archived terminal |
| ClassOccurrence | Alta scheduled; scheduled→cancelled antes de inicio o →completed una vez llegado fin; terminales sin reactivación |
| CoachAssignment | Alta active; active→revoked; terminal sin reactivación, nueva asignación con ID nuevo |

Cambios exigen expectedVersion exacta y timestamp no anterior al actualizado. No-op de estado rechaza; no incremento o reactivación implícitos. Capacidad/horario/profesor de ocurrencia solo pueden editarse antes del inicio y estando scheduled. Estas son reglas conservadoras del núcleo, no un permiso para corregir históricos o ampliar políticas de negocio ya aprobadas. Cancelar clase no implementa ni reemplaza el plazo de cancelación de una futura reserva.

Student active significa ficha habilitada, NO usuario autenticado, membresía vigente o derecho a reservar. Archived evita reactivación por un update ordinario; una política de recuperación/importación deberá diseñarse separadamente si el propietario la requiere.

## 4. Autorización y profesores

Se reutiliza authorize existente, sin modificar roles/capacidades del BFF:

- Alta de alumno: ADMIN + students:create scope gym.
- Estado de alumno: ADMIN + students:update scope gym.
- Programación: ADMIN + schedules:manage scope gym.
- Ocurrencia/capacidad/horario/profesor/cancelación: ADMIN + classes:manage scope gym.
- Asignaciones: ADMIN + coaches:manage scope gym.
- Lectura de COACH: classes:read scope assigned y asignación vigente para ese recurso/gym/coach durante TODO el intervalo de clase.

COACH no tiene classes:manage en la política vigente, por tanto no se le concede rescheduling/capacidad/cancelación administrativos. Attendance/WOD u otras acciones asignadas siguen fuera de este incremento. STUDENT y COMMUNITY_MANAGER no administran alumnos/programación. Grants inventados en frontend no amplían la política backend y se prueban como rechazo.

Al crear asignación se valida usuario COACH activo y efectivo, gym y target coherentes. La vigencia es [validFrom,validUntil), la clase debe caber completa; endsAt igual a validUntil es compatible. Asignación revocada, target distinto o intervalo parcial no autoriza. Para activar programación se exige asignación correspondiente al schedule; cada ocurrencia verifica además cobertura temporal completa. Activar un schedule no promete que un profesor cubra todas sus fechas infinitas.

Los objetos identity/user son contratos para una futura fuente backend verificada: la función pura NO acredita autenticidad/frescura de un objeto que un atacante construyera. No endpoints o login de prueba. Capacidad/autorización deberán revalidarse junto con persistencia/fencing al integrar uso privado.

## 5. Horarios, calendario y zona de negocio

Zona única America/Asuncion. Distinciones: fecha local YYYY-MM-DD; hora local HH:mm; UTC de persistencia YYYY-MM-DDTHH:mm:ss.sssZ; vigencia recurrente por fechas locales inclusivas; vigencia de profesor por instantes UTC. Semana ISO. Duración representa minutos transcurridos y se suma al instante UTC; un cruce de medianoche conserva localDate de inicio y final puede pertenecer al día siguiente.

Node 24.16.0 disponible trae Intl/ICU 78.3 y tzdata 2026b; Temporal no está disponible. Sin instalar dependencias se resuelve civil→UTC usando formatToParts con zona/calendario/ciclo horario explícitos, offsets derivados de IANA alrededor del instante y verificación de roundtrip. Cero candidatos rechaza NONEXISTENT_TIME; múltiples candidatos rechaza AMBIGUOUS_TIME, sin elegir silenciosamente una ocurrencia del reloj. No offset fijo UTC−3, parsing de fecha local del sistema o hora del navegador.

Alcance técnico: calendario gregoriano 1900–9999, horas con precisión de minuto; ISO UTC canónico, fechas inválidas/leap days/bordes rechazados. Resolver está acotado a America/Asuncion y sus datos ICU, no es librería general de todos los calendarios/zones. El calendario UTC se usa solo para sumar días civiles y calcular weekday, independientemente del offset. Cambios futuros de IANA deben acompañarse de actualización runtime y regresión de fixtures; no prometer que una ley horaria nunca cambiará.

Pruebas incluyen 2024-10-06 00:30 inexistente y 2024-03-23 23:30 ambigua según tzdata usada, leap day y roundtrip mensual. Ningún horario real de ADR Cross se publica o se inventa; 08:00/10:00 y capacidades de fixtures son sintéticos.

## 6. Programación y ocurrencias independientes

createSchedule produce draft. generateOccurrence/generateOccurrences requieren active, día/vigencia correctos, asignación válida y fecha de inicio no anterior a now. Ventana inclusiva de generación acotada por política backend. Se generan snapshots nuevos; no hay scheduler, cron, escritura o actualización automática de ocurrencias.

ID de ocurrencia recurrente determinista: occ_ + SHA-256([gymId,scheduleId,localDate]), independiente de la versión del schedule. Es clave de unicidad, NO secreto o prueba de identidad. scheduleVersion registra la versión copiada al crear. Una revisión del schedule no muta ocurrencias antiguas ni cambia su capacidad/profesor/UTC. Regenerar el mismo día produce el mismo ID; si ya está en el snapshot de existentes, rechaza DUPLICATE. Futura persistencia debe create-if-absent, nunca overwrite de históricos para aplicar una programación nueva.

Ocurrencia manual exige ID único del caller interno y asignación directa al occurrence. Se puede revisar una ocurrencia futura individual con asignación directa o del schedule adecuado, sin modificar su programación fuente. Campos id/gym/status/allocatedCount/source no se aceptan dentro de OccurrenceChanges. Clase inexistente produce NOT_FOUND mediante requireOccurrence, no se crea por defecto.

findOccurrenceConflicts evalúa intervalos UTC semiabiertos [inicio,fin), ignora el mismo ID, canceladas/completadas y otros gimnasios. Política explícita conflictScope coach o gym: bloquear mismo profesor o bloquear cualquier paralelismo del gimnasio. Clases adyacentes no se solapan; conflictos que cruzan medianoche sí se detectan. No modelo de salas o profesores múltiples implícito. Se requiere snapshot completo/correcto del repositorio; comparar un array no impide carreras con otro proceso.

## 7. Capacidad y futuras inscripciones

DomainPolicy obligatoria desde configuración backend: maxCapacity, maxDurationMinutes, maxGenerationDays y conflictScope. No valores reales por defecto. Límites técnicos duration≤1440 y generación≤3660 días para acotar trabajo; valores de fixtures 30/180/31 NO se declaran política real del gimnasio.

Invariantes: capacidad entera positiva y ≤máximo configurado; allocatedCount entero ≥0 y ≤capacidad. Nuevas ocurrencias arrancan en cero. No reducir capacidad debajo de allocatedCount. Cancelación mantiene el contador como evidencia para un flujo futuro de conciliación; no libera o cancela reservas inexistentes silenciosamente.

canAllocate es evaluación pura de elegibilidad: scheduled, antes de inicio y cantidad solicitada dentro del espacio restante. No incrementa, escribe o crea reservas y no incorpora aún membresía/usuario/única reserva al día. Dos evaluaciones simultáneas pueden ambas dar true. Protección real futura necesita CAS/condición de versión/estado/inicio/contador y límite, unicidad alumno/día y efectos múltiples en una transacción, más fence de autorización. No implementado ni garantizado ahora.

## 8. Repositorios y preparación DynamoDB

Interfaces sin implementaciones ni clientes nuevos:

| Puerto | Métodos/patrones |
|---|---|
| StudentRepository | get(gym,id), getByApplicationUser, listByGym paginado/status, createUnique, replace CAS |
| ClassScheduleRepository | get, listByGym/weekday, createUnique, replace CAS |
| ClassOccurrenceRepository | get, listByDate, listByCoach+fecha, listAvailableByDate, createUnique, replace condicionado |
| CoachAssignmentRepository | get, listByTarget, listEffective(gym,coach,atUtc), createUnique, replace CAS |

Todos los accesos incluyen gymId. PageRequest tiene límite/cursor opaco; adaptador futuro validará rango, firma/alcance de cursor y registros en runtime, nunca permitirá PK arbitraria del cliente. listAvailable es proyección/candidatos, no reserva ni autorización; confirmar fila canónica/contador/estado antes de aceptar una inscripción.

OccurrenceWriteCondition incorpora expectedVersion, expectedStatus, expectedAllocatedCount y expectedStartsAt. createUnique alumno deberá serializar ID y enlace de usuario opcional: consulta previa no sustituye condición única. Conflictos de coach/gym requieren fence/serialización por recurso/intervalo o mecanismo aprobado; ni versión de una sola fila ni un GSI protegen huecos de intervalo contra altas concurrentes distintas. Validar assignment/versiones al commit para que una revocación concurrente no se ignore.

Esquema existente adr-cross-main: PK/SK, gsi-by-student-day y gsi-by-class-date sparse, TTL expiresAt. Se leyó su definición; NO se describió/modificó tabla negocio ni creó índice. Concepto sin nuevos GSIs: ítems/edges materializados en la misma keyspace, a aprobar en persistencia.

| Patrón futuro | Claves conceptuales propuestas, no escritas |
|---|---|
| Alumno ID y lista gym | PK GYM#gym / SK STUDENT#id, Query prefijo STUDENT#; status se filtra/pagina explícitamente o se diseña edge dedicado si se requiere |
| Usuario↔alumno único | PK GYM#gym / SK STUDENT_USER#user; guard transaccional y coherencia con fila canónica |
| Schedule gym/día | PK GYM#gym / SK SCHEDULE#id; edge DAY#weekday#SCHEDULE#id si se necesita consulta selectiva |
| Ocurrencia ID | PK GYM#gym / SK OCCURRENCE#id; fuente canónica para CAS |
| Ocurrencias por fecha | PK GYM#gym#DATE#date / SK CLASS#startsAt#id; edge mínimo, filtro de estados y reads canónicos |
| Ocurrencias por coach/fecha | PK GYM#gym#COACH#coach#DATE#date / SK CLASS#startsAt#id; edge actualizado al cambiar profesor/fecha |
| Asignación ID/target/coach | Canónica GYM#gym/ASSIGNMENT#id y edges por target o coach; filtrar status/ventana y verificar canónica |

Los edges exigen publicación/movimiento/borrado coherentes con la canónica en transacción y retención/limpieza propia. No codificadores o índices operativos en 004A. GSI1/GSI2 existentes se reservan/compatibilizan con sus patrones iniciales de reservas/clase/fecha; no se redefine su significado o se afirma que cubran directorio de alumnos/coaches sin modelado. No scans propuestos como acceso normal.

## 9. Funciones y archivos

Nueve archivos nuevos bajo backend/src/domain/gym:

- models.ts: contratos de entidades/commands/política y aliases de identidad existentes.
- validation.ts: validaciones exactas, IDs/texto/enteros y errores sin datos personales.
- time.ts: calendario civil, instantes y conversión IANA.
- access.ts: exigencia ADMIN/capacidad reutilizando authorize.
- students.ts: alta, validación, duplicados y transición de estado.
- assignments.ts: asignación/revocación/cobertura y acceso COACH asignado.
- capacity.ts: invariantes y elegibilidad pura.
- classes.ts: programación, generación, conflictos y revisión/cancelación/completado de ocurrencias.
- repositories.ts: cuatro puertos paginados y condiciones de escritura.

Nuevos backend/tests/gym-domain-fixtures.ts y gym-domain.test.ts. Sin import de este dominio desde app/main, HTTP público o frontend. No modificación del BFF ni de contratos de capacidad existentes, scripts/package/lockfiles o infraestructura.

## 10. Pruebas y resultados

34 pruebas nuevas de dominio; npm test total **246/246**, base 212 preservada. Typecheck/build y comprobación TS estricta adicional de los dos archivos de pruebas aprobados al cierre. No fixtures personales reales ni login de pruebas.

| Requisito | Evidencia |
|---|---|
| 1–3 alta/invalidación/duplicados | Alta mínima, nombres/contactos/IDs/PII/fecha inválidos, ID/link duplicados, nombres iguales permitidos |
| 4–6 estados y gym | Transiciones, terminal/stale/no-op, rol ajeno y snapshot de otro gym rechazados |
| 7–10 programación/cupo/ocurrencia | Draft/activación, reglas fecha/weekday/duración/zona, cap inválida y snapshot UTC generado |
| 11–13 cancelación/profesor/asignación | Terminal sin asignación de cupo, cambio explícito con cobertura, COACH no asignado o gym ajeno deniega |
| 14–16 conflicto/fechas/conversión | Intervalos/adyacencia/paralelismo explícito, leap/mes/año, UTC→civil y horas DST inexistentes/ambiguas |
| 17–18 históricos/aislamiento | Schedule v3 no cambia snapshot v2, ID estable/duplicado; otros gyms no crean conflicto o acceso |
| 19 capacidad futura | Reducir debajo de allocated deniega, canAllocate no muta; cancel mantiene contador |
| 20 regresiones | Suites unitarias previas y las seis integraciones existentes aprobadas |

Integraciones ACTUALES: **100/100**: sesiones 16/16, OIDC 18/18, preauth 14/14, finalización 17/17, epoch 12/12, aceptación 23/23. Preflight A/B existente de solo lectura aprobado; suites limpiaron sus propias claves/fixtures. No cambios de esquema/TTL o tablas, no ejecución de inicializador/suite de negocio adr-cross-main. No nuevas integraciones de dominio: repositorios todavía son interfaces.

También pruebas de clases nocturnas/solapamiento entre fechas, bounded generation, snapshot manual/reschedule, completion después de fin, PII mínima y grants frontend falsos. Verificación de formato/whitespace, UTF-8 y patrones acotados de secretos al cierre; no certificación exhaustiva. No se vuelve a contar fixtures o simulaciones como integraciones.

## 11. Garantías y límites de concurrencia

Demostrado: reglas puras, copia de snapshots, versiones y aislamiento lógico con datos confiables; APIs de autorización backend reutilizadas sin ampliar roles. No implementado: persistencia de alumnos/clases, unicidad concurrente, reservas/cupos transaccionales, serialización de conflictos/teacher updates, consistencia de edges o recursos HTTP privados.

StudentDuplicates y listas de conflictos son snapshots requeridos del caller; podrían quedar obsoletos entre validar y persistir. Interfaces createUnique/replace definen la obligación, no la cumplen por ser tipos TS. Sin adaptador/CAS/fence no se garantiza que dos administradores no escriban registros duplicados o clases solapadas. Autenticación de DomainActor y frescura de ApplicationUser/assignment requieren fuente backend y autorización de aceptación futura; no objetos Angular arbitrarios.

## 12. Decisiones pendientes

Confirmar política real maxCapacity/duración/ventana de generación y paralelismo (por coach o gym/salas futuras); estados/reaperturas especiales/importación histórica de alumnos; formato/país y verificación de contacto; lifecycle de correcciones históricas/cancelaciones con inscritos futuros; asignaciones temporales, múltiples coaches o reemplazos y criterio de actualización; endpoints/PII/autorización al integrar; codecs/claves/edges de DynamoDB, unicidad y protección de intervalos; versionado/fencing 2P para datos de negocio. No se consideran aprobados por los fixtures.

No costos AWS actuales del nuevo dominio porque no hay recursos/operaciones productivas creados. Objetivo máximo US$20/mes para aplicación completa sigue pendiente de cotización/medición; edges/transacciones/consultas/retención agregan costo y no se asumen gratis. Sin nueva infraestructura o tarifas inventadas.

## 13. Recomendación para NP-004B y entrega

Proponer **persistencia local acotada de alumnos/programación/ocurrencias y asignaciones**, con codec versionado, queries gym-scoped, unicidad ID/link y create-if-absent de ocurrencias. Probar CAS de capacidad/estado y estrategia de serialización de conflictos con clientes independientes, enlazando el contexto de autorización backend/fencing sin abrir HTTP privado. Cualquier esquema/índice/tabla o dato real necesita autorización separada. No implementar reservas antes de resolver esas garantías; tampoco pagos/membresías/login.

Archivos de entrega: nueve módulos, dos archivos de pruebas, este documento y actualización PROJECT_STATUS. Sin modificaciones frontend/CDK/Docker, esquemas/índices, BFF, dependencias, servicios AWS remotos, LCM, datos reales o endpoints. Control de versiones excluido; no incremento posterior iniciado.
