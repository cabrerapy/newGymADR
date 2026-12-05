# NP-004C-2 — Servicios administrativos de asignaciones

Fecha: 2026-11-30. Alcance: servicios internos y validación sintética en DynamoDB Local. Complemento: [ciclo de vida de evidencias](NP-004C-2-evidence-lifecycle.md). No BFF, API pública, frontend o autenticación operativa.

## 1. Revisión y reutilización

Revisados PROJECT_STATUS, NP-004A/B/C-0/C-1, dominio gym, repositorios, contratos de identidad/capacidades, epoch/revocaciones, composición transaccional y recibos existentes. Se reutilizan ApplicationUser/CoachUser, AssignmentDraft/CoachAssignment, assignCoach/revokeAssignment/assignmentCovers, codecs/CAS/edges/buckets, GymContext/GymStore y AdministrativePersistence. No se crea Coach ni tabla de profesores.

ApplicationUser ya identifica usuario por ID/sub, gym, estado y roles/effectiveRole. La política backend deriva capacidades. CoachAssignment aporta targetKind/targetId, ventana y estado. Falta autoridad persistente/versionada de roles productivos: CoachDirectory es una interfaz explícita de backend, probada con el resolver local existente; ni un objeto tipado ni una fixture demuestran identidad Cognito. El profesor no recibe permisos administrativos por tener una asignación.

Se extrae AdministrativeServiceBase de C1 para compartir validación exacta de comandos, contexto copiado, autorización ADMIN/gym, reloj, errores y ejecución con recibo. C1 continúa usando esa misma base y conserva su regresión.

## 2. Contratos implementados

| Método | Entrada | Salida y condiciones |
|---|---|---|
| createAssignment | Command{operationId,input:AssignmentDraft} | MutationResult{id,gymId,version,replayed}; ADMIN, profesor COACH activo mismo gym y target canónico admisible |
| getAssignment | gymId,id | AssignmentView o NOT_FOUND; sin sub/claims/contacto del profesor |
| listAssignments | gymId,page y selector by:coach+coachUserId o by:resource+targetKind/targetId | Página ordenada por SK, límite1–20 y cursor existente; sin scan |
| extendAssignment | Command con ID/gym/expectedVersion/changes{validUntil} | Extensión de una ventana finita no vencida, estado active, fecha final estrictamente posterior |
| revokeAssignment | Command con ID/gym/expectedVersion | Estado revoked terminal y versión nueva; ningún borrado físico |

AssignmentView conserva los campos existentes y agrega lifecycle calculado: effective/upcoming/expired/revoked. **effective indica vigencia administrativa temporal**, no autenticación ni autorización de una acción de COACH. Expired no es un estado persistente nuevo: la fila puede seguir active y tener ventana ya terminada. Listados por profesor incluyen todas esas categorías; listByTarget reutiliza edges por recurso. No se expone listado global sin selector en esta fachada; ampliarlo por query canónica sería otro contrato, no una razón para introducir Scan o índices nuevos.

La modificación queda acotada a **extender validUntil**. ID, gym, profesor, target, validFrom y metadata de creación no cambian. No se acorta la ventana, no se reabre una asignación vencida/revocada y no se cambia una ventana ilimitada a finita. La ausencia de un patrón autoritativo que enumere todas las dependencias impide garantizar que un recorte no altere responsabilidades históricas/futuras. Cambiar profesor/recurso o sustituir requiere otro diseño; no se simula con dos escrituras independientes. Extensión se añade al dominio y al replace existente, con comparación completa del resultado y CAS.

No se almacenan nombres reales, capacidad real, ID de gimnasio o sala concretos en código. Los valores de pruebas son sintéticos; los servicios reciben política/backend context explícitos.

## 3. Recursos y pertenencia

El recurso validado es una **programación u ocurrencia canónica persistente**, no una sala física. readAssignmentResource obtiene ID/gym/tipo/estado/profesor desde esos repositorios bajo snapshot protegido. El cuerpo del comando solo contiene referencias, nunca un objeto recurso que pueda fingir existencia o estado.

| Concepto | Garantía actual | Pendiente |
|---|---|---|
| Gimnasio | Frontera tenant; usuario y asignación deben compartir gym | No existe una membresía docente multigym independiente; targetKind=gym no se admite |
| Schedule | Debe existir y no estar archived; puede ser draft/active/paused | Asignarlo no lo publica/activa ni garantiza cubrir todas sus fechas recurrentes |
| Occurrence | Debe existir scheduled; profesor coincide con coachUserId y asignación cubre TODO startsAt–endsAt | No sustitución ni segundo responsable; no se modifica la clase |
| Capacidad de clase | Sigue en modelos canónicos, validada por codecs/dominio | Alta de vínculo no reserva cupo ni cambia capacidad/contador |
| Sala/área/recurso exclusivo | No existe registro físico persistente ni referencia física estable en los modelos actuales | Identidad/estado/capacidad/vigencia/exclusividad del espacio deben diseñarse antes de operar clases sobre él |

Se mantiene **un espacio exclusivo** como orientación inicial de C0, pero no se declara su exclusión física implementada. Dos asignaciones administrativas a targets distintos pueden coexistir; su ventana no representa ocupación efectiva de profesor/sala. Los buckets de horario de clases de004B siguen separados. Capacidad compartida y espacios adicionales requieren ampliación posterior, sin CRUD/tablas/índices en esta etapa.

En alta/extensión, el repositorio relee el recurso y condiciona su fila canónica en el mismo commit; un archivo/cambio concurrente del target invalida la escritura. Para una ocurrencia se aplica assignmentCovers contra el registro fresco, además de coincidencia de responsable; no basta un check previo de la aplicación. La revocación puede cerrar un vínculo aunque el recurso se haya archivado o el profesor esté inactivo: no concede responsabilidad nueva y evita bloquear limpieza lógica necesaria.

## 4. Seguridad y transacciones

Todas las lecturas exigen ADMIN + coaches:read/gym; mutaciones ADMIN + coaches:manage y lecturas auxiliares autorizadas. Contexto/backend actor, no input, determina rol/gym/epoch. Se reutilizan seis condiciones de seguridad C1/004B: control global/recibo, user/family/session guards y sesión. Cambio de epoch o revocación confirmados antes del commit cancela entidad, edges, bucket y recibo. No se habilitan operaciones administrativas a COACH.

Alta/extensión verifican identidad del profesor mediante CoachDirectory y nuevamente el resolver backend existente de persistencia. Aquí son dos consultas locales de fuente confiable, no dos lecturas DynamoDB inventadas. **No existe CAS de roles del profesor objetivo**: si esa fuente cambia entre validación y commit, falta una autoridad persistente versionada que participe en la transacción. Esta limitación productiva no se oculta tras el fence del ADMIN actuante. Ni Cognito ni DynamoDB de roles productivos se implementan.

Cada asignación tiene canónico y dos edges, actualizados juntos. El bucket por gym+targetKind+targetId+coach controla ventanas administrativas semiabiertas por CAS. Duplicados/solapamientos incompatibles para ese vínculo se rechazan; recursos distintos permiten ventanas simultáneas. Extender reemplaza el intervalo previo en el mismo bucket, por eso también compite con otras ventanas futuras. Revocar lo retira del bucket y conserva el tombstone versionado vacío, sin TTL.

La asignación canónica participa como ConditionCheck en operaciones dependientes existentes. Una revocación que gana contra una programación preparada con la asignación anterior impide que aquella se aplique. Una extensión también cambia versión/registro y fuerza recalcular al writer obsoleto. Si el dependiente ya se confirmó ANTES de la revocación, no se deshace retroactivamente: no cancelar clases ni revocar usuario de manera implícita. Roles y permisos globales del profesor permanecen intactos.

## 5. Idempotencia, auditoría y errores

Se conserva **exactamente el formato persistido C1**: entity gym-admin-evidence-v1, schemaVersion1 y mismos campos kind/operationId/digest/actorId/generation/targetId/version/at. Solo se amplía el catálogo de kind con assignment.create/assignment.extend/assignment.revoke; no campos nuevos, migración, TTL o purga. La clave sigue gym+kind+operationId y el actor/contexto/digest quedan ligados al recibo. Las evidencias C1 siguen legibles y sus pruebas de replay pasan.

El recibo mínimo continúa siendo a la vez idempotencia y auditoría de mutación aceptada, escrito en el **mismo** TransactWrite que entidad/edges/bucket y condiciones. Un duplicado incompatible de clave no sobrescribe nada. Dos comandos iguales convergen en una mutación y un replay autorizado; una respuesta aplicada perdida se concilia sin una segunda revisión. Un replay histórico de create tras revoke devuelve metadata de la aceptación anterior, no reactiva la asignación. No son grants reutilizables ni snapshots actuales.

Se reutiliza AdministrativeError sin HTTP: inválidos/UNASSIGNED mapean INVALID_INPUT; otro gym/capacidad FORBIDDEN; ausente NOT_FOUND; duplicado observado DUPLICATE; versión obsoleta VERSION_CONFLICT; estado incompatible INVALID_TRANSITION; revocación identificada AUTHORIZATION_REVOKED; fallo condicional no atribuible TRANSACTION_CONFLICT; transporte incierto UNCERTAIN; fallo/corrupción PERSISTENCE_ERROR; clave incompatible IDEMPOTENCY_CONFLICT. Mensaje fijo, sin payloads/PII/errores SDK ni logs nuevos de usuario.

## 6. Consumo medido en DynamoDB Local

Instrumentación de los clientes **reales** main y control, después de abrir conexiones y preparar fixture. No sustituye I/O por mocks: registra y delega send. Get/Query fuertes comprobados; TransactGet es snapshot transaccional. Sin reintentos automáticos SDK. No se cuenta preparación/limpieza como uso del caso.

| Caso exitoso | Get | Query | TransactGet (ítems) | TransactWrite (acciones) | Puts dentro de Tx | ConditionCheck |
|---|---:|---:|---:|---:|---:|---:|
| Alta |14|0|4 (28)|1 (12)|5|7|
| Extensión |14|0|4 (28)|1 (12)|5|7|
| Revocación |10|0|3 (21)|1 (11)|5|6|
| Consulta |3|0|1 (7)|0|0|0|
| Lista profesor, fixture1 fila |3|1|1 (7)|0|0|0|
| Lista recurso, fixture1 fila |3|1|1 (7)|0|0|0|
| Replay |3|0|1 (7)|0|0|0|

Standalone Put/Update/Delete: **0** en estos casos; los5 puts son acciones de la transacción (canónico+2 edges+bucket+evidencia). Alta/extensión agregan7 condiciones (6 seguridad+recurso); revoke no necesita condicionar un recurso que no está autorizando de nuevo. Con n elementos de lista, TransactGet contiene6+n. Datos más grandes/páginas/filtros cambian unidades/cantidad de resultados, no la autoridad.

Comparación C1: mutación habitual9 Get+3 TransactGet+Tx8 acciones. Alta/extensión C2 tienen una validación de recurso protegida adicional y Get de recurso/bucket; revocar agrega Get de bucket y copias/registro de intervalo. Una colisión CAS/versión/identidad que entra en conciliación agrega otro snapshot del recibo (3 Get+1 TransactGet7). TIME_CONFLICT detectado antes de enviar no es un retry transaccional. Se diferencian llamadas API y acciones; no se infiere factura AWS.

Lecturas repetidas identificadas: entidad en servicio y nuevamente en repositorio; recurso en aplicación y otra vez en planeamiento persistente; validación de autoridad en cada snapshot; directorio backend dos veces para alta/extensión. Pueden consolidarse en una futura composición preparada por el repositorio que conserve snapshot/CAS/authority checks, pero **no** suprimiendo la condición de recurso ni cacheando permisos. Esta etapa no introduce caché ni elimina fences.

La medición actualiza solo supuestos operativos afectados en [costos C0](NP-004C-0-aws-cost-estimation.md). No nuevas tarifas/cotización/factura, ni compromiso de20USD. El stock de evidencia permanece creciente sin GC; tamaños/consumed capacity y mezcla real necesitan medirse antes de producción.

## 7. Evidencia de pruebas y límites

Pruebas nuevas: coach-assignments.test.ts, coach-assignments.integration.ts, coach-assignments-consumption.integration.ts; helper coach-assignments-fixtures.ts. Script: `npm run test:integration:assignments:local`. Unitarias prueban extensión/estados/metadata/rol/entrada segura; integraciones usan clientes independientes y comprueban estado final, edges, bucket y recibos.

| Requisitos de la solicitud | Evidencia |
|---|---|
|1–6: alta/ADMIN/identidad/gym/recurso/vigencia | Profesores ausentes/inactivos/noCOACH/otro gym; recursos inexistentes/archivados/tipo inválido; ventanas malformadas/vencidas/invertidas; ocurrencia exige responsable y cobertura completa |
|7–11: duplicados/concurrencia/consultas/páginas/aislamiento | IDs y vínculos incompatibles no sobrescriben; carrera real deja un canónico/intervalo; páginas por profesor y recurso; gym ajeno denegado |
|12–17: edición/inmutables/CAS/revocar/carreras | Extensión válida, recortes/reapertura/inmutables denegados; dos extensiones, dos revocaciones y extensión contra revocación con mismo predecessor |
|18–19: writes preparados/epoch | Revocación gana contra activación preparada (permanece draft); recurso archivado entre validación y commit; revoke/epoch dejan cero entidad/evidencia |
|20–24: claves/atomicidad/histórico | Replay equivalente/incompatible/concurrente, recibo colisionado cancela todos los writes, respuesta perdida y create histórico no reactiva revoke |
|25–26: sin publicación/generación automáticas | Alta conserva draft y lista de ocurrencias vacía; ningún método expone activación o generación |

La prueba de dependencia construye una activación candidata usando código anterior, pausa el commit y confirma revocación: **la activación no se aplica**. Fixtures de ocurrencia existente solo preparan datos sintéticos para validar el target; no servicio de generación nuevo. Limpieza elimina y comprueba ausencia solo de claves propias; no modifica tablas/índices/TTL, otros datos o Docker.

Resultados ejecutados: **278/278 unitarias/simulación** (269 anteriores +9 nuevas); **31/31 integraciones C2** (30 funcionales +1 medición), **166/166 anteriores** (C1 29 +gym37 +seguridad100), total **197/197 integraciones**. Typecheck, build y tipado adicional estricto de fuentes/pruebas afectadas aprobados. Después de reforzar la cobertura canónica de ocurrencia se repitieron las37 integraciones gym y continuaron aprobadas. No se confunden estas pruebas locales con validación AWS/IAM o restauración coherente.

Los cambios de schema de evidencias, TTL, purgas, salas físicas, memberships docentes multigym, autoridad productiva de roles, sustituciones, cancelaciones/reservas/pagos y autenticación están fuera del incremento. La recuperación coherente se **documenta**, no se implementa ni se afirma demostrada con AWS/backups reales. Retención no tiene plazos legales inventados.

## 8. Archivos y siguiente incremento

Nuevos: application/gym/coach-assignments.ts, cuatro archivos de pruebas indicados y dos documentos C2. Modificados: application/gym/contracts.ts y services.ts (base compartida), domain/gym/assignments.ts y repositories.ts, persistence/gym-local/repositories.ts y administrative.ts; tests/gym-application.test.ts adapta el puerto tipado; package.json agrega script, PROJECT_STATUS y sección operativa acotada del modelo económico. No dependencias/lockfiles, main/BFF/frontend/infra/Docker o control de versiones.

Recomendación concreta para **NP-004C-3**: implementar primero consultas ADMIN de evidencia y conciliación diagnóstica de entidad/recibo/edges/intervalos **sin purga ni reparación automática**. Definir después autoridad persistente/versionada de usuarios/roles y el recurso físico exclusivo antes de publicar/generar clases operativas. Cambios de vigencia que recorten cobertura, multigym y sustitución quedan como casos separados con prueba de dependencias/atomicidad.
