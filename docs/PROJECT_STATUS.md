# Estado del proyecto

## NP-004V-1 — Demostración visual y funcional local — 2026-12-05

Web pública verificada en http://127.0.0.1:4200/. Nuevo proyecto Angular aislado local-review (http://127.0.0.1:4300/), reutilizando ADMIN/COACH/STUDENT/COMMUNITY_MANAGER y estados vacío/error/carga, con banner MODO DEMOSTRACIÓN — DATOS SINTÉTICOS. Sin login, permisos simulados ni llamadas administrativas. Configuración production del visor rechazada y entrada/banner ausentes del bundle público. /portal conserva su estado no operativo. Scripts públicos nombran frontend explícitamente; no nuevas dependencias ni rutas productivas.

Runner CLI backend/scripts/demo-local.ts reutiliza fixtures aisladas y servicios C1/C2/C3 reales contra DynamoDB Local 127.0.0.1:8001. Alta/consulta/listado de alumno, programación draft, asignación/extensión/revocación, permisos FORBIDDEN, concurrencia con un ganador, versión obsoleta VERSION_CONFLICT, evidencia y diagnóstico CONSISTENT aprobados. Limpieza verificada de sus claves propias. Reporte estático sanitizado docs/local-review/functional-report.html; servidor de solo lectura loopback:4400, sin endpoints de aplicación.

Resultados actuales: frontend 108/108 pruebas, build y tsc aprobados; backend 292/292 unitarias, 225/225 integraciones locales, typecheck/build y tipado estricto de scripts aprobados. /health responde 200 status ok en 3100. Navegador real escritorio/móvil; cuatro vistas y menús, ocho rutas públicas, /portal, 404 y reporte; sin errores de consola capturados. Cinco capturas reales en docs/local-review/screenshots. Hallazgos: enlace Horarios publicados vuelve al inicio; texto Acceso alumnos desactualizado sobre /portal; contenido/fotos/contactos oficiales pendientes. No formularios administrativos conectados ni autenticación operativa.

Comandos, URLs, clasificación funcional y límites en docs/architecture/NP-004V-1-functional-visual-validation.md. NP-004C-4 no iniciado. Sin operaciones de Git, infraestructura, Docker, AWS remoto, instalación de dependencias o LCM.


## NP-004C-3 — Consultas y diagnóstico administrativo de evidencias — 2026-12-05

Implementados servicios internos exclusivamente de lectura para ADMIN: getEvidence por gym/kind/opId conocidos, listEvidence por partición existente con páginas1–20 y diagnose de entidad con0–8 referencias de operación conocidas. Modelos de diagnóstico CONSISTENT/INCONSISTENT/INCOMPLETE/INDETERMINATE, motivos de catálogo fijo y scope OBSERVED_RECORDS_ONLY. DTO sin actorId/digest/nombres/contactos/secretos. No endpoints, BFF, login o permisos COACH/STUDENT/COMMUNITY_MANAGER.

Reutilizados el formato C1/C2 de evidencia/auditoría, clave/decoder extraídos a administrative-evidence.ts y reexportados desde ubicación anterior; sin migración/campos/TTL nuevos. Canonical codecs de Student/Schedule/Occurrence/Assignment, epoch/recibo/guards/sesión y autorización existente. Entidades004B no registran procedencia opId: ausencia de recibo solicitado es INCOMPLETE, entidad sin operaciones conocidas INDETERMINATE; no se inventa un marcador de recibo obligatorio ni se acusa corrupción legítima. Versiones históricas anteriores y ventanas expiradas no son inconsistencias por sí mismas; otra generación no prueba rollback. Duplicado lógico se detecta entre recibos observados para una revisión/generación, no mediante escaneo global.

Diagnóstico descubre claves y adquiere un snapshot transaccional final de entidad/recibos/autoridad y, para Assignment, edges/bucket/target. Compara registros entre fases; cambio concurrente produce INDETERMINATE atomic=false. No presenta dos lecturas separadas como instantánea única. Query de lista limitada y fuerte se relee con autoridad; cambio entre Query y snapshot exige repetir (UNCERTAIN). Fallo/respuesta incompleta en diagnóstico produce INDETERMINATE sin filas; denegación de rol/gym/revocación no se oculta como dato ausente.

DiagnosticReadView rechaza Put/Delete/TransactWrite y cualquier comando distinto de Get/Query/TransactGet antes del cliente. Prueba unitaria confirma0 invocaciones del cliente al intentar mutar; integración verifica comandos solo lectura y registros propios/seguridad idénticos antes/después. Fixtures preparan/alteran/limpian solo sus propias claves sintéticas fuera del servicio; no reparación/purga/reconstrucción/borrado/actualización de versiones en los casos de uso.

Validación actual ejecutada:292/292 unitarias (278 previas+14 nuevas);28/28 integraciones nuevas y197/197 anteriores (C2 31+C1 29+gym37+seguridad100), total225/225. Typecheck/build y tipado adicional estricto aprobados. Integraciones comenzaron bloqueadas por EACCES/ECONNREFUSED; tras habilitar red e iniciar el propietario el contenedor existente, pasaron realmente. Sin modificación de Docker desde Codex. Casos incluyen roles/usuario inactivo/otro gym, recibo originalmente atómico perdido, entity missing, versión/gym/op/target contradictorios, duplicado lógico, revocación válida/reactivación corrupta, páginas, carrera con otro cliente, fallo/partial response, privacidad, contrato C1/C2 y consumo real de lecturas.

Medición sin apertura/seed/limpieza:consulta de recibo3 Get+TransactGet7;listado1 Query+3 Get+TransactGet6+n;diagnóstico Student con1 referencia6 Get+2 TransactGet16 ítems totales;Assignment con1 referencia6 Get+2 TransactGet20 incluyendo auxiliares. Cero writes y páginas automáticas. No se equiparan llamadas con unidades facturables ni se cotiza un costo AWS/techo20USD.

Nuevos application/gym/evidence-diagnostics.ts, persistence/gym-local/administrative-evidence.ts y evidence-queries.ts, tests/evidence-diagnostics.test.ts e integration.ts, docs/architecture/NP-004C-3-admin-evidence-diagnostics.md. Modificados administrative.ts (reutilización de decoder/clave), database.ts/sendGym y context.ts (puerto estructural para vista de lectura), package.json (test:integration:evidence:local) y este estado. Sin Git, frontend/main/BFF/CDK/infra, tablas/índices/TTL/dependencias, servicios AWS remotos, automatizaciones o LCM.

Límites:consistencia solo de referencias observadas, sin historial completo ni índice por target/procedencia; no verificación de digest contra input no conservado; control/restauración conjunta y roles productivos siguen pendientes. CONSISTENT no es autorización ni recuperación coherente. Recomendado siguiente encargo:contrato de procedencia/obligatoriedad y conciliación manual revisable, sin reparar o purgar automáticamente. Detenido al finalizar C3; ningún incremento posterior iniciado.

## NP-004C-2 — Servicios administrativos locales de asignaciones — 2026-11-30

Implementado CoachAssignmentServices: alta, consulta, listado por profesor/recurso, extensión de vigencia y revocación. Reutiliza ApplicationUser/CoachUser, AssignmentDraft/CoachAssignment y CoachDirectory explícito de backend con resolver local, sin nueva entidad Coach/tabla, Cognito o autoridad productiva de roles. ADMIN +coaches:manage/read gym; no permisos administrativos COACH ni cambios silenciosos de rol. Base administrativa compartida con C1 para contexto, validación, autorización, reloj y ejecución.

Recursos validados son programaciones/ocurrencias canónicas existentes del mismo gym. Schedule no archivado; occurrence scheduled, mismo responsable y cobertura completa de clase, comprobados también en persistencia con condición del recurso. No sustituye profesor ni modifica clase. No hay sala física persistente/CRUD: un espacio exclusivo sigue como escenario inicial no garantizado por este vínculo administrativo; gym es tenant, no targetKind de membresía docente multigym.

Modificación acotada: extendAssignment solo amplía validUntil finito no vencido de vínculo active; profesor/target/gym/validFrom/metadata inmutables. Recortar cobertura, reabrir vencido/revocado o cambiar vínculo exige otro diseño por dependencias históricas. CAS de canónico+edges+registro de intervalos protege extensión/revoke concurrentes y ventanas incompatibles. Revocar mantiene histórico y no desactiva usuario; invalida writes dependientes que condicionan la asignación anterior, sin deshacer commits previos.

Formato de evidencia C1 preservado (mismos campos/schema/entity/key); únicamente nuevos kinds assignment.create/extend/revoke. Entidad+2edges+bucket+recibo único comparten transacción con autoridad y recurso cuando corresponde. Recibo también es auditoría mínima; no TTL/purga/WORM/autoridad de permisos. Documento de ciclo de vida separa idempotencia/auditoría/concurrencia/autorización/revocación, PII indirecta/digest, retry tardío, restore parcial y ancla retrocedida. Recuperación coherente se propone, no se implementa o declara demostrada; replay histórico no valida estado actual de entidad y nunca debe interpretarse como reactivación.

Validación ejecutada:278/278 unitarias (269 previas+9 nuevas);31/31 integraciones C2 (30 funcionales+1 medición) y166/166 anteriores (C1 29+gym37+seguridad100), total197/197. Typecheck/build y tipado estricto adicional aprobados;37 gym repetidas tras refuerzo de cobertura de ocurrencia, aprobadas. Carreras reales de alta/extensión/revocar/epoch/archivo recurso; una activación candidata preparada se invalida y permanece draft. Colisión de recibo no deja entidad/edges/bucket; respuesta aplicada perdida reconcilia; create histórico no reactiva vínculo revocado. Fixtures de clase existente son datos sintéticos de prueba, no generación operativa. Limpieza propia acotada verificada.

Medición SDK real, sin seed/apertura/limpieza:alta/extensión14 Get fuertes+4 TransactGet28+Tx12acciones (5puts+7condiciones);revoke10 Get+3 TransactGet21+Tx11 (5puts+6condiciones);consulta/replay3 Get+TransactGet7;listas agreganQuery y snapshot6+n. Sin standalonePut/Update/Delete ni retries SDK en esos casos. Se añade solo sección operativa medida al modelo económico004C-0, sin cotizar nuevos USD ni garantizar techo20. No se eliminan fences/cachean permisos para reducir lecturas.

Nuevos: application/gym/coach-assignments.ts; tests/coach-assignments-fixtures.ts, coach-assignments.test.ts, coach-assignments.integration.ts, coach-assignments-consumption.integration.ts; docs/architecture/NP-004C-2-coach-assignments-application.md y NP-004C-2-evidence-lifecycle.md. Modificados contratos/base de aplicación, domain/gym/assignments.ts y repositories.ts, adaptador administrativo/repositorios gym-local, mock tipado de gym-application.test.ts y package.json (script test:integration:assignments:local); este estado y sección económica indicada. Sin dependencias/lockfiles, BFF/main/frontend/Docker/infra, esquema/TTL/tablas/índices, recursos AWS remotos, LCM o control de versiones.

Pendientes: autoridad versionada de roles/usuarios objetivo, pertenencia multigym, registro físico exclusivo/capacidad, retención/jurisdicción/anonimización, consultas de auditoría y diagnóstico/reparación de incoherencias/restauraciones, IAM/custodia/HTTPS y presupuesto con tamaños/carga reales. Próximo recomendado004C-3: consultas ADMIN de evidencia y conciliación diagnóstica sin purga/reparación automática; resolver autoridad y recurso antes de publicar/generar clases operativas. Ningún incremento posterior iniciado.

## NP-004C-1 — Servicios internos de alumnos y programaciones draft — 2026-11-30

Implementados nueve métodos internos bajo backend/src/application/gym: alta/consulta/listado/perfil/estado de Student y creación/consulta/listado/revisión de ClassSchedule draft. Contratos explícitos y AdministrativeError sin HTTP; ADMIN + capacidades existentes, gym scoping, input exacto/copiado y DTO de alumno mínimo sin contacto/link. No se conectan a BFF/API/frontend. Alta sin enlace ApplicationUser: no usuario Cognito, invitación o autoridad de roles productiva.

Ampliación necesaria autorizada: reviseStudent permite modificar solo nombres y contacto ya existentes, con CAS y validación backend; ID/gym/applicationUserId/createdAt/joinedAt inmutables, archived terminal y sin campos personales nuevos/borrado físico. Contacto se reemplaza por objeto validado no vacío; cambios de perfil y estado separados. updateDraft rechaza programaciones active/paused/archived y no acepta status/metadata; no activa ni genera ocurrencias automáticamente. Histórico no se reescribe.

Nuevo adaptador persistence/gym-local/administrative compone repositorios/GymStore existentes. Un ítem de evidencia mínimo por (gym,kind,operationId) sirve como recibo y auditoría de mutación aceptada, con digest/contexto/actor/generación/target/versión/fecha, sin ficha/contacto/secretos. Entidad+evidencia única+seis condiciones de seguridad se escriben en el MISMO commit. Reintentos equivalentes devuelven metadata histórica sin escribir; reutilización incompatible rechaza. Replay también exige autoridad vigente. Respuesta incierta conserva UNCERTAIN y se concilia con misma clave; ninguna auditoría posterior al commit se presenta como atómica. Sin TTL/GC, WORM, eventos externos ni unidad de trabajo genérica multicomando.

Validación ejecutada: 269/269 unitarias/simulación (257 anteriores +12 nuevas); 29/29 integraciones de aplicación +137/137 anteriores (37 gym +100 seguridad), total166/166. Typecheck/build y tipado estricto adicional de pruebas aprobados. Carreras reales entre clientes independientes: misma identidad, versiones de perfil/draft, mismo comando, revocación y bloqueo epoch; colisión real en evidencia cancela entidad; respuesta aplicada perdida reconcilia sin duplicar. Estado final y limpieza propia comprobados. Fixtures históricos de004B se usan solo para probar rechazo/preservación, no para exponer generación operativa.

Archivos nuevos: application/gym/{contracts,errors,services}.ts; persistence/gym-local/administrative.ts; tests/gym-application.{test,integration}.ts; docs/architecture/NP-004C-1-students-schedules-application.md. Modificados domain/gym/students.ts, persistence/gym-local/{store,repositories}.ts, backend/package.json (script test:integration:application:local) y este estado. Sin dependencias/lockfiles, main/BFF/frontend/infra/Docker, esquema/TTL/tablas/índices, AWS remoto, LCM o control de versiones.

Costo aproximado por mutación habitual:9 Get fuertes +3 TransactGet de7 ítems, luego TransactWrite con8 acciones (6 condiciones+entidad+evidencia). Consulta individual:3 Get+1 TransactGet7; replay:igual sobre evidencia sin writes; listado:Query+snapshot6+n. Las unidades facturadas dependen de tamaños/condiciones; no se valida un techo20USD ni se actualizan tarifas. Evidencia agrega stock sin GC automático; revisar promedios económicos004C-0 antes de producción. Pendientes roles/usuarios autoritativos, privacidad/retención/recuperación/custodia/HTTPS y espacio/cupo aprobado. Próximo recomendado004C-2: acordar siguiente caso y autoridad/composición; diseñar consulta/ciclo de vida de auditoría y resolver espacio antes de publicación/generación operativa. Ningún incremento posterior iniciado.

## NP-004C-0 — Consolidación arquitectónica previa a servicios — 2026-11-30

Etapa exclusivamente documental completada: docs/architecture/NP-004C-0-architecture-readiness.md y NP-004C-0-aws-cost-estimation.md. Revisados dominio/repositorios/autorización, persistencia 004B, tablas/índices y decisiones de control/revocación/recuperación/idempotencia anteriores. Se preservan los resultados ejecutados en004B (257 unitarias,137 integraciones); no nuevas pruebas runtime ni datos modificados en004C-0.

Propuesta: Cognito fuente de identidad, ApplicationUser persistente y política backend versionada como autoridad de permisos; estado/rol de actor y usuarios objetivo condicionados en la misma transacción de negocio. Guards actuales no prueban roles frescos de profesores/alumnos objetivo; integración futura pendiente. Matriz ADMIN/COACH/STUDENT/COMMUNITY_MANAGER/público con mínimo privilegio y sin capacidades añadidas. Recurso actual schedule/occurrence no representa sala: se recomienda un espacio inicial exclusivo sujeto a aprobación y futura protección persistente; 004B permite simultaneidad entre profesores distintos y no garantiza exclusividad física.

Documentados10 casos administrativos con entradas/repositorios, invariantes, composición transaccional, idempotencia/auditoría, errores y aceptación. Perfil Student editable y sustitución atómica requieren ampliaciones; no aparentar que replace de estado o dos llamadas independientes las resuelven. Alcance recomendado siguiente: servicios internos sintéticos de alta/estados/drafts, primero contrato versionado de contexto y operación/auditoría; clases operativas después de política de espacio/cupo. Cognito real no bloquea pruebas internas, sí producción.

Retención por categoría sin plazos legales inventados; jurisdicción y plazos pendientes. Sin TTL de guards/intervalos/control crítico hasta demostrar eliminación segura. Recuperación propuesta PITR+backup y autoridad preservada, bloqueo/G++/invalidación/reautenticación, reconciliación de canónicos/edges/intervalos. Targets a aprobar/ensayar RPO negocio15min/RTO4h; cero reactivación de permisos por fail-closed, no RPO físico cero garantizado. Restore entre tablas no promete snapshot transaccional; pérdida del ancla obliga a recuperación independiente o namespace nuevo bloqueado.

Fuentes públicas oficiales AWS consultadas2026-11-30, región de referencia us-east-1 pendiente de aprobación definitiva. Modelo reproducible50/150/300 alumnos y40/120/250 reservas futuras diarias: subtotal sin beneficios6.34/12.01/22.89USD +partidas U no cotizadas; con capas gratuitas disponibles4.34/6.35/9.80USD +U. Amplify es alternativa, no se suma al baseline S3+CloudFront. Valores son hipótesis, no factura/techo garantizado; crecimiento sin beneficios supera20 antes de U. Pendientes dominio/CI/CD/fotos/otros, elegibilidad de capas y reconfirmación regional de precios dinámicos; sin créditos promocionales presumidos ni acceso a cuenta AWS. Alertas propuestas10/15/18/20, sin configurarlas.

Decisiones humanas priorizadas al cierre del documento: autoridad/versiones, espacio/cupos, alcance siguiente, campos de ficha, COACH/sustitución, aprovisionamiento, recuperación, privacidad/retención, región/hosting/tier y margen económico. No decisiones aprobadas por silencio. Solo estos dos documentos y este estado modificados; sin código, servicios de aplicación, tablas/índices/datos, BFF/frontend/infra/Docker, instalaciones, control de versiones, despliegues ni LCM.

## NP-004B — Persistencia transaccional local del dominio — 2026-11-30

Implementados los cuatro repositorios NP-004A bajo backend/src/persistence/gym-local: database, codec, context, intervals, store y repositories. Reutiliza adr-cross-main y tablas existentes de sesión/control, solo localhost:8001 y namespaces synthetic. Apertura comprueba tablas/TTL/índices sin inicializarlos; no tablas/índices/dependencias nuevos. Sin rutas HTTP ni cambios de BFF/frontend/infra/Docker.

Canónicos y edges por gimnasio/fecha/profesor/recurso se escriben juntos mediante TransactWriteItems. CAS completo de entidad/versiones, enlace opcional Student→ApplicationUser único y transiciones existentes. Sin nueva unicidad por correo. Registros CAS por profesor/día UTC impiden solapamientos efectivos, incluyendo medianoche; registros independientes por vínculo administrativo permiten asignaciones de recursos distintos. Profesores distintos pueden tener clases simultáneas. createWithAssignment resuelve alta manual conjunta sin placeholders. Programaciones no reescriben ocurrencias; histórico terminal inmutable; capacidad condicionada al contador observado y sin API para modificar ocupación/reservar.

Autorización ADMIN/gym existente y snapshot transaccional de canónicos + epoch/recibo/guards user-family-session/sesión. Las seis condiciones de seguridad participan en el mismo commit de negocio; revocaciones/bloqueo confirmados antes del commit lo invalidan. Plazos se reevalúan antes del envío. Resolver backend de usuarios todavía es fuente confiable de fixture, sin autoridad productiva de roles de usuarios objetivo; no afirmar frescura transaccional de esos roles. Fachada administrativa: COACH assigned todavía requiere adaptador dedicado; no se amplían capacidades.

Validación ejecutada: 257/257 npm test (246 anteriores +11 nuevas), typecheck/build y tipado estricto adicional de pruebas aprobados. Integración nueva 37/37 real contra DynamoDB Local; regresión previa 100/100 (sesiones16/OIDC18/preauth14/finalización17/epoch12/aceptación23), total 137/137. Carreras con clientes independientes: identidad/link, versiones, horarios incompatibles/independientes, capacidad/contador, asignación y revocación/epoch; estado final verificado. Atomicidad ante colisión de edge y conciliación tras respuesta aplicada perdida comprobadas. Limpieza acotada verifica ausencia de claves propias. Sin inicializador ni alteración de esquema/TTL/datos previos.

Archivos nuevos: seis módulos anteriores; tests/gym-persistence-fixtures.ts, gym-persistence.test.ts, gym-persistence.integration.ts, gym-persistence-cases.integration.ts; docs/architecture/NP-004B-gym-domain-persistence.md. Modificados backend/package.json solo para test:integration:gym:local y este estado. Sin acciones de control de versiones ni AWS remoto/LCM.

Límites: 64 intervalos por registro sin GC automático; 25 acciones y tamaño serializado conservador por transacción; paginación sin snapshot entre páginas, filtros pueden devolver página vacía con cursor. Conflictos requieren releer/recalcular; incertidumbre no autoriza efectos externos ni reintento ciego. No salas físicas en NP-004A; política provisional coach. Recuperación coherente de negocio/índices de exclusión, autoridad productiva de usuarios/roles, lectura COACH y privacidad/retención pendientes. DynamoDB Local no valida IAM/PITR/disponibilidad/costos AWS; presupuesto US$20/mes sigue pendiente de dimensionamiento. Siguiente recomendado: decisiones funcionales/autoridad y fachada de casos de uso, manteniendo reservas/pagos/membresías/autenticación operativa fuera de este incremento. Historia inferior preservada.

## NP-004A — Dominio de alumnos, horarios y clases — 2026-11-30

Implementado núcleo puro bajo backend/src/domain/gym: Student, ClassSchedule, ClassOccurrence y CoachAssignment, validadores, estados/versiones, capacidad y conflictos, asignación temporal y cuatro interfaces de repositorios. No existían modelos funcionales previos; frontend solo tenía contratos editoriales. NP-000/NP-001 independientes no están en el repositorio: se revisó NP-001.2/ADR-DB-001 como consolidación disponible, sin inventar reglas faltantes. No cambios al frontend o BFF.

Solo ADMIN con capacidades backend existentes crea alumnos/administra programación/asignaciones/ocurrencias. COACH conserva classes:read assigned, con target/gym/coach y vigencia que cubra toda clase; no se le añade classes:manage. Enlace opcional alumno→ApplicationUser exige usuario confiable activo STUDENT del mismo gimnasio. Datos de pruebas exclusivamente sintéticos, contacto opcional mínimo, sin PII real/login ficticio.

Programación recurrente draft/active/paused/archived separada de ocurrencia scheduled/cancelled/completed. Generación acotada con ID determinista gym/schedule/fecha, sourceVersion y snapshot independiente; cambios no reescriben históricos. Modificaciones de ocurrencia solo antes de inicio, asignación válida y sin conflictos según política explícita coach/gym. Capacidad positiva/configurada, allocatedCount no excede cupo y reducción no baja del contador; canAllocate no incrementa ni reserva. Cancelación conserva contador para futura conciliación, sin implementar reservas.

America/Asuncion explícita vía Intl/ICU del backend, sin offset fijo o reloj local del navegador. Fechas civiles separadas de ISO UTC; validación de calendario, horas ambiguas/inexistentes, medianoche y vigencia. Runtime verificado Node24.16/ICU78.3/tz2026b, sin Temporal o dependencias nuevas. Políticas máximas y horarios reales pendientes; valores de fixtures no se publican como horarios/cupos ADR.

Resultados finales: 246/246 npm test (212 previas +34 nuevas), typecheck/build y tipado estricto adicional de pruebas aprobados. Integraciones actuales 100/100: sesiones16, OIDC18, preauth14, finalización17, epoch12, aceptación23. Preflight auth/control read-only y limpieza de fixtures propios, sin cambios de esquema/TTL/tablas/índices/datos previos. Ninguna persistencia o integración nueva de dominio: duplicados, sobrecupos/conflictos y revocación de asignaciones requieren futuro CAS/transacción/fencing; funciones puras/snapshots no garantizan concurrencia real.

Nuevos nueve módulos src/domain/gym/{validation,time,models,access,students,assignments,capacity,classes,repositories}.ts y tests/gym-domain-fixtures.ts + gym-domain.test.ts. Documento docs/architecture/NP-004A-students-classes-domain.md con entidades, estados, matriz de pruebas, puertos y claves/edges DynamoDB propuestos sin modificar esquema. Solo documento nuevo y este estado, además de código/pruebas nuevos; package/lockfiles, fuentes previas y trabajos anteriores preservados. Formato/UTF-8/patrones de secretos acotados verificados al cierre.

Decisiones pendientes: máximos reales, paralelismo/salas, política de corrección de históricos y cancelación, estados/importación/enlace de usuarios, vigencia de profesores, privacidad/retención, unicidad/link/intervalos y persistencia autorizada. Próximo recomendado NP-004B: adaptadores locales acotados de alumnos/programación/ocurrencias/asignaciones con codecs/CAS/queries gym-scoped y pruebas de concurrencia; no iniciado ni reservas/pagos/membresías. Máximo AWS objetivo US$20/mes sin validación productiva nueva. Sin AWS remoto, LCM, frontend/infra/CDK/Docker, instalación, endpoints privados/auth real o control de versiones. Historia inferior preservada.


## NP-003.7C.2P — Aceptación A+B validada localmente — 2026-11-29

Se retoma el mismo 2P tras iniciar el propietario adr-cross-dynamodb-local. Inspect/TCP aportados confirman puerto 8001 y desde Codex pasaron preflights read-only de A adr-cross-auth-local y B adr-cross-epoch-test-local. No creación/reparación de tablas; backend existente 127.0.0.1:3100/health respondió HTTP 200. No Docker o servicios del propietario reiniciados. El bloqueo anterior queda como historia inferior.

Implementado LocalTransactionalAcceptance: reutiliza sesión schema1 2C, autoridad/recibos 2N, contratos/errores 2L y guard local. Cliente específico de dos tablas/namespace no relaja clientes previos. Snapshot TransactGet de control/recibo/cuatro guards y sesión; commit de nueve acciones condiciona control G/revision/serving, user/family/session y A.session, consume intento B y publica resultado A + guard B únicos. Revocación CAS local user/family/session/intento, global vía 2N, cierre persistente contra writer incierto y reconciliación metadata-only sin grant/secretos. Ninguna conexión HTTP/login o cambio de finalizador 2J.

Resultados actuales: 212/212 npm test (cinco nuevas unitarias; 23 simulaciones explícitas 2M/2O incluidas, no adicionales), typecheck/build y tipado estricto adicional aprobados. 100/100 integraciones: 16 sesiones +18 OIDC +14 preauth +17 finalización +12 epoch +23 aceptación nuevas. Clientes independientes prueban revocación/G antes de commit, duplicados, ausencia de efectos parciales, respuesta perdida/cierre, corrupción, restore parcial y G nuevo. Restore conjunto A+B permite de nuevo aceptación vieja: contraejemplo explícito no mitigado. Limpieza solo de claves propias y ausencia verificada; sin cambios de esquema/TTL o datos preexistentes/negocio.

Nuevos tres módulos src/acceptance-local/{database,model,acceptance}.ts y tres archivos tests/acceptance-local-{fixtures.ts,test.ts,integration.ts} (nombres reales acceptance-local-fixtures.ts, acceptance-local.test.ts, acceptance-local.integration.ts). Modificados backend/package.json solo script test:integration:acceptance:local, documento 2P y este estado. Documento docs/architecture/NP-003.7C2P-transactional-acceptance-fencing.md reescrito con implementación/resultados, nueve condiciones/acciones, límites y criterios. Sin dependencias nuevas, módulos anteriores/guards preservados, sin frontend/infra/CDK/Docker, AWS remoto, LCM, login/endpoints/cookies/usuarios reales o control de versiones.

No listo para producción: ancla/restore independiente, identidad/JWT/custodia reales, política de tiempos, mapper protegido/recursos y adopción del gate por todos los caminos pendientes. Metadata applied no es autorización; expiración usa reloj local, no reloj de commit DB. Costos de snapshots/condiciones/transacciones/retención sin tarifas o cargas aprobadas: objetivo habitual <US$15 y máximo objetivo US$20 mensuales no validados. Próximo propuesto: integrar un camino interno de finalización/lectura al gate con formatos aprobados y pruebas de carreras, no iniciado. Historia inferior preservada.


## NP-003.7C.2P — Aceptación persistente BLOQUEADA — 2026-11-29

Endpoint ADR http://127.0.0.1:8001 devuelve ECONNREFUSED en la comprobación actual. Conforme a sección 5 de la solicitud, se detiene implementación dependiente de validación persistente: no adaptador A+B nuevo, mocks sustitutivos de integraciones o falsa garantía de fencing. No Docker iniciado/modificado, infraestructura o recursos nuevos. Con servicio caído no se pueden verificar tablas/ownership actuales; no se consultaron otros proyectos/contenedores.

Revisados PROJECT_STATUS, arquitectura 2J/L/M/N/O y contratos/adaptadores asociados. Impedimentos: cliente auth solo permite Put en A; cliente epoch exactamente dos Put solo B; faltan autoridades persistentes interoperables de revocación user/family/session/attempt y recibo de aceptación distinto del recibo de transición de control. requireAuthenticationFencing sigue DENIED. Lectura previa de control no reemplaza condición en commit.

Resultados actuales sin DynamoDB: 207/207 npm test, typecheck/build exit 0. Dentro del runner: 16 simulaciones explícitas 2M y 7 adversariales 2O, resto 184 unitarias/contratos; no doble conteo. Ninguna prueba nueva. No ejecutadas integraciones sesiones/OIDC/preauth/finalización/epoch (77 históricas) ni aceptación 2P (no creada). No se presentan omitidas como aprobadas.

Documento docs/architecture/NP-003.7C2P-transactional-acceptance-fencing.md registra diagnóstico, plan de condiciones/control/revocación/guard de aceptación, punto de linealización y reconciliación/restore pendientes. Sin nuevas invariantes persistentes demostradas; 2P NO COMPLETADO. Retomar el mismo incremento con servicio ADR accesible y preflight read-only A/B, después prueba persistente con clientes independientes. Presupuesto completo habitual <US$15 y máximo objetivo US$20 no validado; condiciones/lecturas/recibos adicionales sin tarifas o cargas confirmadas.

Solo documentación nueva y este estado actualizado; fuentes/pruebas/scripts y trabajos preexistentes preservados. Sin frontend/infra/CDK/Docker/dependencias, tablas/datos de negocio, AWS remoto, LCM, login/endpoints/cookies reales, deploy o acciones de control de versiones. No incremento posterior iniciado. Historia inferior preservada.

## NP-003.7C.2O — Diseño de aceptación, revocación y recuperación — 2026-11-29

Revisadas arquitectura 2I/K/L/M/N y contratos/backend asociados. Se recomienda E híbrida: A transaccional + C token de generación validado en aceptación + D bloqueo/invalidación/reauth. Auth A y control B dentro de una cuenta/región transaccional, tablas y administración/restore separados; B conserva revocaciones user/family/session y guards de intento. Condición B en el MISMO commit de auth/negocio, snapshot transaccional para lectura protegida; check previo o middleware no son fence. Evidencia del contrato transaccional consultada en declaraciones oficiales del SDK instalado, sin llamadas remotas.

Documento docs/architecture/NP-003.7C2O-fencing-revocation-recovery-design.md compara A–E, define punto de aceptación, revocación persistente, recuperación 2L, falla cerrada, namespace nuevo si B pierde confianza, IAM/runbook, retención por dependencias y cálculo conceptual de crecimiento. Restore A exige block/G++; restore también de B no queda protegido sin fuente externa confiable. Integración A+B permanece sin implementar/bloqueada, no lista para login.

Solo prueba nueva backend/tests/fencing-design-adversarial.test.ts: siete casos reutilizan simuladores/validadores, sin módulos src nuevos ni cambios backend de aplicación. Incluye contraejemplos: snapshot stale coherente acepta; restaurar también historia de revocación permite contexto viejo. B preservado y gate actual deniegan versiones antiguas, refresh tardío, finalización tras restore, receipt ajeno y GC sin writers cercados. Resultados actuales: 207/207 npm test, typecheck/build y tipado estricto adicional aprobados. No garantizan atomicidad persistente A+B.

Integraciones actuales no ejecutadas: preflight de solo lectura falla; tras habilitar permiso de red local, 127.0.0.1:8001 devuelve ECONNREFUSED. Referencia histórica 77 integraciones (16/18/14/17/12) NO se presenta como resultado de 2O. Se solicitó iniciar solo adr-cross-dynamodb-local; sin modificar Docker ni crear infraestructura. Formato/whitespace y revisión acotada de secretos se verifican al cierre.

Cálculo de planificación JavaScript: escenarios explícitos producen subtotal parcial 5.912 y 109.232 filas, sin implicar total real o precios; faltan autoridades/negocio/overhead/backups y tarifas/cargas verificadas. Sin TTL nuevo/GC automático. Objetivo habitual <US$15 y máximo objetivo US$20 mensuales para aplicación completa siguen no validados; no rebajar controles para ajustar costo.

Próximo recomendado: un único punto de aceptación persistente A+B con pruebas de carreras/restore y revocación, sujeto a autorización separada; no iniciado. Puede retomarse dominio local con datos sintéticos (horarios/clases/reservas, alumnos, WOD, membresías y ledger de pagos), sin rutas privadas, usuarios reales ni cobros; no se implementa producto en 2O. Cambios solo este estado, documento y prueba; sin backend/src/package/dependencias, frontend/infra/CDK/Docker, datos de negocio, AWS remoto, LCM, login/endpoints/cookies operativas o despliegues. Control de versiones completamente fuera del alcance. Historia inferior preservada.

## NP-003.7C.2N — Autoridad persistente local — 2026-11-29

Se preservan los cuatro archivos pendientes de 2M; el preflight pudo revalidar su diff/whitespace anteriormente bloqueado por el lanzador. Control de versiones reservado al propietario: sin acciones de modificación del índice/historial o envío durante 2N. Documentación K/L/M y contratos backend revisados.

Adaptador PersistentLocalEpochAuthority implementa EpochAuthority 2L sin duplicar máquina de recuperación. Tabla de pruebas exclusiva adr-cross-epoch-test-local, HTTP 127.0.0.1:8001 fijo, credenciales locales, sin fallback AWS. ready describe solo nombre exacto, crea únicamente si falta; tabla existente requiere propiedad/esquema exactos y TTL disabled, sin adopción o reparación. Namespaces de fixtures synthetic, bootstrap blocked, control versionado y recibo exacto de operación publicados mediante dos Put transaccionales con CAS/unicidad. Lecturas consistentes validan control y recibo vigente; errores genéricos, sin retry automático.

Recuperación blocked→incident→advanced→invalidated→authorized→serving y block desde serving, reutilizando 2L. Respuesta incierta exige recibo exacto before/after/op y control no anterior. Pruebas verifican reabrir clientes, concurrencia real local con un ganador, corrupción, recibo perdido y restore híbrido auth-en-memoria/control-persistente. Contraejemplo de restore de la autoridad demuestra pérdida de monotonicidad si también se restaura el ancla. Tabla distinta no prueba dominio independiente. requireAuthenticationFencing siempre deniega: sin integración auth ni garantía atómica entre dominios.

Resultados finales: 200/200 npm test (190 previas +10 nuevas), typecheck/build y tipado estricto adicional de pruebas aprobados; 12/12 nuevas integraciones epoch +65/65 existentes =77/77 (16 sesiones,18 OIDC,14 preauth,17 finalización). Cero fallos/skips finales. Se corrigieron errores de tipos encontrados durante desarrollo. Preflight auth describe-only; fixtures propios y limpieza de cada PK/SK verificada. No esquema/TTL/datos preexistentes auth o negocio modificados; no suite adr-cross-main. Tabla/marcador de test se conservan, sin borrado global.

Nuevos: backend/src/epoch-local/{database,model,authority}.ts, backend/tests/epoch-local.test.ts, backend/tests/epoch-local.integration.ts y docs/architecture/NP-003.7C2N-persistent-epoch-authority.md. Modificados solo backend/package.json (script test:integration:epoch:local) y este estado. Sin dependencias nuevas ni cambios de los módulos anteriores, frontend/infra/CDK/Docker o archivos previos 2M. Formato/whitespace de nuevos y revisión acotada de patrones sin candidatos de secretos. No listo para producción: ancla independiente, fencing de cada reader/writer, revocación de usuario/familia y custodia/JWT reales pendientes.

Presupuesto completo habitual <US$15/mes y máximo objetivo US$20/mes no validado: pendientes región/tráfico/tarifas/custodia/auditoría/retención y recuperación. Futuro control independiente requiere diseño/IAM/restore y coordinación aprobados, no recursos creados. Próximo recomendado: aprobar mecanismo de fencing e integración/adaptador con pruebas adversas; ningún incremento posterior iniciado. Sin servicios AWS remotos, LCM, credenciales reales, login/endpoints/cookies operativas, push o despliegues. Historia inferior preservada.


## NP-003.7C.2M — Epoch, fencing y simulación de restore — 2026-11-29

Limitación final: exec falla con CreateProcessSecurityEnvironment 0x8007000A; Git desde ejecutor alternativo falla al reconocer work tree. Tipado adicional y formato/patrones de secretos de cuatro archivos revisados mediante Node; estado guardado con apply_patch. git diff --check y status/HEAD/índice finales pendientes de revalidación; no se presentan como aprobados. Última lectura Git limpia e602af1; ninguna acción stage/commit/cambio de rama ejecutada en 2M.

Preflight limpio en feature/codex, HEAD e602af1b7c1c80214030a2ad4e923c53d3bc5196; commits 6d1f3e5/e602af1 confirmados, sin repetir cierre 2L. Solicitud completa recibida, reemplaza el alcance truncado mencionado en la historia inferior. Revisados contratos 2C/2E/2G/2H/2J/2L y arquitectura 2I–2L.

Simulación aislada en backend/tests/epoch-restore-fixtures.ts y epoch-restore.test.ts: almacén A auth restaurable y B control/recibos conservado durante restore A. Reutiliza EpochAuthority y recuperación 2L; prueba CAS, bloqueo, avance, restores parcial/completo, rechazo de generaciones antiguas y finalización tardía, revocación, autoridad caída, claves comprometidas y respuesta perdida con recibo exacto. Sin interfaces o módulos nuevos de aplicación, schemas o tablas reales.

Resultados: 190/190 npm test (20 nuevas: cuatro de contratos unitarios y dieciséis de simulación), typecheck/build y tipado estricto adicional aprobados. Integraciones ADR existentes 65/65 (16 sesiones, 18 OIDC, 14 preauth, 17 finalización) ejecutadas durante la continuidad de esta solicitud antes de añadir fixtures nuevos; aplicación/SDK/infra sin cambios. Preflight describe-only y limpieza de fixtures propios, sin cambios de esquema/TTL.

Documento docs/architecture/NP-003.7C2M-epoch-authority-restore-recovery.md compara A/B/C/D y recomienda C+D sujeto a aprobación: autoridad fuera del restore auth más bloqueo/avance/invalidación/reautenticación. Dos tablas no prueban independencia; scheduler síncrono no prueba durabilidad ni atomicidad distribuida. Coordinación ausente deniega. Custodia/JWT, ancla durable y fencing productivo pendientes; sin GC/TTL nuevo. Presupuesto completo habitual <US$15 y máximo objetivo US$20 sin cotización verificable.

2M sin stage/commit: dos archivos de pruebas y documento nuevos, este estado modificado; HEAD preservado. Próximo recomendado: diseño aprobado y adaptador persistente de control/cercado con pruebas de crash/restore; sin iniciar 2N. Sin AWS remoto, LCM, frontend/infra/CDK/Docker, dependencias nuevas, login/endpoints/cookies operativas, push/despliegue. Historia inferior preservada.

## Cierre NP-003.7C.2L — 2026-11-29

Preflight conforme en feature/codex desde 613e64789fb73d607b84775659e21b11b159c274; exactamente seis archivos nuevos y este estado modificado, índice vacío, commit 2K confirmado. Sin archivos inesperados o candidatos de secretos en revisión acotada. Revalidación typecheck/build y tipado estricto adicional aprobados, 170/170 npm test y 65/65 integraciones ADR (16 sesiones, 18 OIDC, 14 preauth, 17 finalización). Preflight de tabla describe-only, fixtures propios; sin cambios de esquema/TTL o fuentes 2L durante cierre. Diff/whitespace aprobados.

Consolidación autorizada: cinco archivos backend en `feat(backend): define operational security contracts`; solo documento de arquitectura 2L y este estado en `docs: document NP-003.7C2L operational security contracts`. Hashes/árbol limpio se verifican tras commits, sin duplicar ni reescribir historial. Sin AWS remoto, LCM, instalaciones, frontend/infra/Docker, push o despliegue. Limitaciones productivas y decisiones pendientes preservadas.

Solicitud 2M termina en «Priorizar» de sección 8; se pidió texto restante. Inspección de contratos existentes realizada, sin implementar ni declarar cerrado 2M mientras se completa su alcance. Apartados inferiores conservan historia anterior.


## NP-003.7C.2L — Contratos locales de operación — 2026-11-29

2K cerrado mediante 613e64789fb73d607b84775659e21b11b159c274 (`docs: finalize NP-003.7C2K production security decisions`), solo arquitectura 2K y este estado; árbol limpio confirmado antes de 2L. Matriz D01–D12 y secciones 12–16 completas, sin aprobar proveedores/costos/dominios/Cognito. Base inicial 5f6c0a4875e14af1c44a594a2f0ea7db4581b9cc; rama feature/codex conservada.

2L aditivo: tres módulos operational-security (custodia por propósito/versión/algoritmo y caché acotada; autoridad epoch/CAS y recuperación fail-closed; retención/expiración y contratos refresh/logout), un fixture sintético y 21 pruebas nuevas. Sin integrar al HTTP o proveedores existentes ni cambiar schemas/datos. Rechazo de contexto cruzado, revocación/epoch/CSRF y absoluta antes de activación; la atomicidad productiva es obligación del futuro adaptador, no garantía de funciones puras.

Resultados: 170/170 npm test, typecheck/build aprobados y tipado estricto adicional de pruebas nuevas aprobado desde backend. Integraciones ADR existentes: 16 sesiones +18 OIDC +14 preauth +17 finalización =65/65, preflight describe-only y fixtures propios, sin cambios de esquema/TTL. Documento docs/architecture/NP-003.7C2L-operational-security-contracts.md describe interfaces, máquina de recuperación, matriz de pruebas, límites y criterios. Proveedores de prueba únicamente en tests; claves CSPRNG temporales, sin secretos reales ni persistencia nueva.

No listo para producción: sin autoridad externa durable/anti-restore, custodia/JWT, refresh/logout operativos, GC aprobado o presupuesto total verificado. Habitual <US$15 y máximo objetivo US$20 siguen pendientes de cotización completa y autorizaciones. Próximo propuesto: diseño/proveedor de control independiente y fencing con pruebas de restore, sujeto a autorización separada, no iniciado. 2L sin stage/commit; HEAD conserva 613e64789fb73d607b84775659e21b11b159c274. Sin frontend/infra/CDK/Docker, dependencias nuevas, AWS remoto, LCM, push/despliegue. Historia inferior preservada.


## Cierre NP-003.7C.2K — 2026-11-29

Preflight en feature/codex, HEAD 5f6c0a4875e14af1c44a594a2f0ea7db4581b9cc: exactamente documento 2K nuevo y este estado modificado, índice vacío. Solicitud nueva completa el alcance truncado anterior. Se completan secciones 12–16: matriz D01–D12 con alternativas, recomendación, fundamento, economía, riesgo, responsable, estado y dependencia; plan incremental, criterios NO-GO Cognito y riesgos residuales. Ningún servicio/dominio/costo aprobado. Presupuesto de aplicación completa aún sin tarifas verificadas; restauración total y efectos/respuestas inciertos siguen limitaciones explícitas. Solo dos documentos autorizados para commit de cierre; árbol limpio se verifica antes de 2L. Apartados inferiores conservan historia anterior.


## NP-003.7C.2K — Custodia, epoch y retención — 2026-11-29

2J cerrado en feature/codex desde 9912c22: commit técnico 854f337f4e2ee1cb523df4e5cc633221caacdca6 y documental 5f6c0a4875e14af1c44a594a2f0ea7db4581b9cc. Preflight exacto de siete nuevos/tres modificados, sin secretos candidatos en revisión acotada; typecheck/build aprobados, 149/149 npm test y 16/16 sesiones, 18/18 OIDC, 14/14 preauth, 17/17 finalización. Diff/whitespace aprobados; solo tabla ADR local existente y fixtures propios. Árbol limpio antes de 2K.

2K es solo análisis/documentación: docs/architecture/NP-003.7C2K-key-custody-epoch-retention.md propone keyring HMAC custodiado, DEK por envelope/KMS y control persistente de epoch fuera del restore auth; compara alternativas, separa cifrado/custodia/rotación/autorización y define IAM, fallos y recuperación conservadora con reautenticación masiva. Matriz de retención por dependencias/retiro probado, sin habilitar TTL prematuro de fences; protocolo futuro refresh/logout y topología same-origin HTTPS. Sin implementación ni cambios de infraestructura.

Escenarios bajo uso/crecimiento calculados determinísticamente con cargas y fórmulas, sin tarifas/cuentas remotas o descuentos gratuitos asumidos. Objetivo habitual <US$ 15/mes y máximo US$ 20/mes siguen pendientes de cotización total por región/tier/tráfico/custodia y costos compartidos. No se afirma protección ante rollback total de datos y autoridad juntos ni preparación para Cognito/login real.

El adjunto recibido termina en «12. Decisiones bloqueantes — Preparar»; se pidió el resto y se cubrieron los puntos completos recibidos más una matriz de decisiones de ese alcance. No se presuponen instrucciones faltantes. HEAD final 5f6c0a4875e14af1c44a594a2f0ea7db4581b9cc; solo documento 2K nuevo y este estado modificado, sin stage/commit. Sin código nuevo en Fase B, dependencias, AWS remoto, LCM, frontend/infra/CDK/Docker, push o despliegue. Los apartados inferiores conservan historia previa.

## Cierre NP-003.7C.2J — 2026-11-29

Preflight conforme en feature/codex desde 9912c22: siete nuevos/tres modificados exactos, sin staged ni cambios inesperados. Revisión acotada de secretos y coherencia aprobada; typecheck/build exit 0, 149/149 npm test, 16/16 sesiones, 18/18 OIDC, 14/14 preauth y 17/17 finalización. Diff/whitespace de nuevos aprobados; solo tabla ADR existente y fixtures propios, sin cambios de esquema/TTL o fuentes durante el cierre.

Commit técnico local 854f337f4e2ee1cb523df4e5cc633221caacdca6, `feat(backend): implement local BFF session finalization`, ocho archivos backend. Este estado y documento 2J se consolidan en `docs: document NP-003.7C2J session finalization`, con hash y árbol limpio verificados después del commit y antes de 2K. Sin push, duplicados, cambio de rama o reescritura. Las secciones inferiores conservan entregas previas.

## NP-003.7C.2J — Finalización local de sesiones sintéticas — 2026-11-29

2I consolidado exclusivamente en docs mediante 9912c228b10f4cb129c3d7a5a43e97604c6200dc (`docs: complete NP-003.7C2I BFF security audit`) desde ebb97722b9cb44207cbc54efe0b9e1d8e492c0c8. Preflight exacto y árbol limpio antes de 2J; rama feature/codex conservada. 2J sin stage ni commit, exclusivamente backend/docs.

Se añade puente LOCAL de SID v1 CSPRNG/HMAC a namespace synthetic-sid-v1-kid-MAC compatible con schema 1 de SessionRepository 2C. No persiste SID raw ni promueve filas legacy a bearer. Coordinador interno exige consumo 2H, state/binding/nonce/intento/epoch y assertion de un puerto de identidad solo implementado en fixtures; usuario/roles/grants desde autoridad sintética persistida/política backend, sin identidad del request. Reserva sin sesión antes de emitir SID; commit atómico de ocho Put crea sesión/binding y recibo finalized y cerca autoridad de usuario, slot, OIDC consumed, vault cerrado e índice. Reconciliación devuelve solo metadata o abandona, nunca SID/segunda entrega.

Resultados finales: typecheck/build exit 0, **149/149 npm test** (14 nuevas), **16/16 sesiones**, **18/18 OIDC**, **14/14 preauth**, **17/17 finalización nuevas**. Smoke compilado aprobado; 47 módulos ESM sin ciclos runtime. Regresiones 2C/2G/2H preservadas, pruebas entre módulos con CSRF 2F y autorización/gym 2B. Solo tabla ADR local existente tras preflight read-only y fixtures propios con limpieza comprobada; sin cambios de esquema/TTL/infra.

Documento docs/architecture/NP-003.7C2J-bff-local-session-finalization.md detalla compatibilidad, CAS, claves, identidad sintética, receipt, retención, rollback y contratos pendientes. Siete archivos nuevos (tres módulos, tres de pruebas y documento); modificados preauth/repository.ts (seam aditivo sin alterar esquema), package.json (script) y este estado. Sin dependencias nuevas ni cambios en fuentes/contratos 2C, crypto 2E, autorización 2B o transporte 2F.

Fences/metadata auxiliares sin TTL impiden reaplicar peticiones tardías en el entorno local; requieren retención/GC aprobado antes de producción. Epoch externo solo tiene interfaz/pruebas sintéticas: no se garantiza atomicidad distribuida ni protección ante restore completo del mismo epoch. Permanecen bloqueos de JWT/identidad y custodia productivas, record MAC, tokens protegidos/schema 2, emisión confiable de binding/CSRF preauth, HTTPS, refresh/logout y reglas WOD de negocio. No hay login, JWT simulado, endpoints /auth o /me, cookies de servidor o usuarios reales. Presupuesto máximo objetivo US$ 20/mes sin cotización total validada. Sin AWS remoto, LCM, frontend, CDK/Docker, instalaciones, push o despliegue; no se inicia otro incremento. HEAD final conserva 9912c228b10f4cb129c3d7a5a43e97604c6200dc. Los apartados inferiores conservan historia previa.

Verificación final 2J: inventario exacto de siete nuevos/tres modificados, índice vacío, diff/whitespace explícito aprobados y sin candidatos de secretos en revisión acotada de patrones. Dependencias/lockfile y rutas preservadas sin cambios; app/main no importan los nuevos módulos.

## Consolidación documental NP-003.7C.2I — 2026-11-28

Preflight conforme en feature/codex, HEAD ebb97722b9cb44207cbc54efe0b9e1d8e492c0c8; commits 1704b6b/ebb9772 verificados. Solo documento 2I nuevo y este estado modificado, índice vacío. Hallazgos críticos/altos revisados y preservados; diff/whitespace y revisión acotada de secretos aprobados. Se consolidan exclusivamente ambos documentos en `docs: complete NP-003.7C2I BFF security audit`, verificando después hash/árbol limpio antes de implementar 2J. Sin cambios backend, push, cambio de rama o reescritura. Los apartados inferiores conservan entregas anteriores.

## NP-003.7C.2I — Auditoría de integración BFF — 2026-11-28

2H consolidado en feature/codex: commit técnico 1704b6b985895e03527aa11ca3693fdb0d0d1e98 y documental ebb97722b9cb44207cbc54efe0b9e1d8e492c0c8. Preflight desde a668062 conforme con siete nuevos/seis modificados esperados; árbol limpio confirmado antes de Fase B. Revalidación real: typecheck/build exit 0, 135/135 npm test (incluye tres HTTP de health/404/405), 16/16 sesiones, 18/18 OIDC, 14/14 preauth. Solo DynamoDB ADR local, preflight read-only, fixtures propios; sin cambios de esquema/TTL.

2I es exclusivamente documental y de revisión de 2B–2H: no modifica backend ni añade pruebas/rutas. Informe docs/architecture/NP-003.7C2I-bff-integration-security-review.md con matriz de quince componentes/contratos, secuencia conceptual A–N, fallos críticos, dominios/cookies, custodia/IAM/costos y criterios de salida. Las pruebas del cierre corresponden a las mismas fuentes auditadas.

Conclusión: **no habilitar todavía login real/Cognito**. Bloqueos críticos de identidad/JWT y custodia/restore productivos; altos de mapper sesión/CSRF, intención/binding preauth, finalización cercada tras exchange, refresh/revocación, WOD/reglas de dominio y borde/caché/errores/logs. El consumo único de PKCE y CAS locales están probados; no garantizan efectos externos exactamente una vez ni frescura tras rollback total con el mismo epoch. AuthenticatedIdentity es un tipo y authorize depende de usuario/recurso confiables; ResourceContext no implementa fecha/publicación WOD.

Recomendación de diseño: mismo origen HTTPS para BFF, keyring HMAC custodiado y claves independientes, envelope con DEK por payload/KMS sujeto a aprobación de custodia/costos, y epoch autoritativo externo al backup. Sin cotizaciones regionales inventadas: objetivo habitual menor a US$ 15/mes y máximo US$ 20 requieren estimación total posterior. Próximo incremento propuesto: contrato/finalización local de sesión protegida y receipts con CAS de intento/epoch, después de aprobar sus dependencias; no iniciado.

HEAD final conserva ebb97722b9cb44207cbc54efe0b9e1d8e492c0c8. Para 2I solo quedan este estado modificado y el documento nuevo, sin stage/commit. Sin AWS remoto, LCM, frontend, cambios CDK/Docker, instalaciones, push o despliegues. Los apartados inferiores conservan historia previa.

Control final de 2I: diff/whitespace explícito aprobados e índice vacío; backend/frontend/infra idénticos a HEAD. Revisión acotada de patrones en fuentes/pruebas backend y docs sin candidatos de credenciales AWS, claves privadas o JWT; no constituye una certificación exhaustiva de secretos.

## Cierre NP-003.7C.2H — 2026-11-28

Preflight conforme en feature/codex desde a668062: siete nuevos y seis modificados esperados, índice vacío, sin cambios inesperados ni candidatos de secretos en revisión acotada. Revalidación: typecheck/build aprobados, 135/135 unitarias, 16/16 sesiones, 18/18 OIDC y 14/14 preauth. Diff/whitespace de nuevos aprobados. Solo tabla ADR local existente y fixtures propios, sin cambios de esquema/TTL, frontend, infra o Docker.

Commit técnico local 1704b6b985895e03527aa11ca3693fdb0d0d1e98, `feat(backend): harden OIDC preauthentication flows`, únicamente once archivos backend. Este estado y documento 2H se consolidan en `docs: document NP-003.7C2H preauthentication hardening`; se verifica después su hash y árbol limpio antes de la revisión documental 2I. Sin cambios de código en el cierre, push, cambio de rama o reescritura de historial. Los apartados inferiores conservan las entregas históricas anteriores.

## NP-003.7C.2H — Endurecimiento local de preautenticación — 2026-11-28

2G cerrado en feature/codex con commits 7237b6934fd5b65e4205aa7bcaa0a0d9fd66eee6 (técnico) y a668062ddc456de4f7f60524b34ceea38ae44fb0 (documental). Árbol limpio confirmado antes de empezar 2H. HEAD final conservado a668062; 2H queda sin stage ni commit, exclusivamente backend/docs.

Se añade vault PKCE sintético con AES-256-GCM y AAD preauth sin usuario/gimnasio inventados, claves separadas pkce-envelope/oidc-browser-slot, lookup HMAC versionado de state y slot vigente por binding. Inicio/sustitución y consumo/cierre coordinan slot, registro 2G y vault mediante transacciones condicionales locales. Solo el primer ganador recibe un Buffer temporal de PKCE; el commit retira ciphertext. Reconciliación entrega recibos sin secretos o cierra pending, sin recuperar material consumido. Restore parcial y epoch ajeno se rechazan; no se garantiza protección ante rollback coherente de toda la base bajo el mismo epoch.

Resultados verificados: typecheck/build exit 0, **135/135 unitarias** (15 nuevas), **16/16 integraciones de sesiones**, **18/18 OIDC** y **14/14 preauth**. Smoke ESM aprobado; 44 módulos compilados sin ciclos runtime. Solo 127.0.0.1:8001/adr-cross-auth-local, preflight read-only y limpieza comprobada de fixtures propios. Contratos 2B/2C/2F/2G preservados y extensiones 2E aditivas, sin dependencias nuevas. Evidencia y límites en docs/architecture/NP-003.7C2H-oidc-preauthentication-hardening.md.

Pendientes antes de Cognito: emisión confiable/renovación del binding y CSRF preauth, dominio/HTTPS, custodia productiva/rotación/nonces, autoridad externa de epoch/restore, record MAC y validación JWT/proveedor/identidad backend. La política implementada es un intento por binding, sin afirmar reconocimiento del navegador físico. No hay login, endpoints /auth o /me, cookies de servidor, JWT, usuarios reales o recursos Cognito. Sin cambios de frontend/SEO/infra/CDK/Docker/tablas/TTL, sin acceso a LCM/AWS remoto, instalaciones, push o deploy. Presupuesto máximo objetivo **US$ 20/mes**, pendiente de validación del costo total productivo. Los apartados inferiores conservan historia previa.

Verificación Git final de 2H: siete nuevos y seis modificados esperados, índice vacío y HEAD a668062 conservado. Diff/whitespace explícito de todos los nuevos/modificados aprobados; sin candidatos de secretos en la revisión acotada de patrones. Dependencias y lockfile sin cambios; servidor app/main sin importar los módulos nuevos.

## Cierre NP-003.7C.2G — 2026-11-28

Preflight conforme en feature/codex desde 61b35ab: inventario exacto de seis nuevos/dos modificados, sin staged ni cambios inesperados. Typecheck/build aprobados; 120/120 unitarias, 16/16 integraciones de sesiones, 18/18 OIDC; diff y whitespace de nuevos aprobados. Sin candidatos de secretos en revisión acotada ni cambios de fuentes durante el cierre. Solo tabla ADR local existente y fixtures propios, sin cambios de esquema/TTL.

Commit técnico 7237b6934fd5b65e4205aa7bcaa0a0d9fd66eee6, `feat(backend): implement local OIDC transaction persistence`, únicamente seis archivos backend. Este estado y documento 2G se consolidan en `docs: document NP-003.7C2G OIDC transaction persistence`, con verificación posterior de hash y árbol limpio antes de 2H. Sin push, cambio de rama o reescritura. Los apartados inferiores conservan la entrega original anterior al cierre.

## NP-003.7C.2G — Persistencia OIDC sintética local — 2026-11-28

Preflight conforme: feature/codex, HEAD `61b35ab9d52cdb3033c2d06a7658d4afc15d57de`, upstream origin/feature/codex, commits 2F presentes y árbol inicial limpio. Se revisaron arquitectura 2A/2C/2D/2E/2F y contratos/pruebas existentes. Rama y HEAD conservados, sin fetch, stage ni commits nuevos.

Se añade entidad OIDC_TX diferenciada de sesiones en la tabla existente adr-cross-auth-local, exclusivamente 127.0.0.1:8001. Validación estricta sintética, pending a consumed/expired/failed terminal, consumo CAS con pruebas 2F de state/navegador y cerca de contexto completo, retención fija de 24 horas después de expiresAt y reconciliación conservadora mediante recibos sin material secreto. Una escritura tardía no puede sobreescribir un cierre que ganó CAS. Consumo único autoritativo no equivale a efectos externos exactamente una vez.

Resultados verificados: typecheck/build exit 0; **120/120 unitarias** (17 nuevas), **16/16 integraciones de sesiones**, **18/18 nuevas integraciones OIDC** con clientes independientes, limpieza comprobada de fixtures propios y preflight solo lectura. Smoke ESM compilado, diff/whitespace explícito de nuevos y revisión acotada de patrones de secretos aprobados. Fuentes/contratos 2C/2E/2F preservados. Cambios: dos módulos, tres archivos de pruebas, documento 2G nuevos; package.json solo añade script OIDC, y este estado actualizado. Sin dependencias instaladas.

Documento: docs/architecture/NP-003.7C2G-oidc-local-transaction-persistence.md. El verificador PKCE no se persiste; solo handle sintético y challenge, MACs sin raw state/nonce/cookie. Pendientes: custodia/AAD preauth, lookup HMAC de state y slot global de intento vigente, record MAC/rollback, HTTPS/dominio, proveedor/JWT e identidad real. OidcTransactionPort 2F se mantiene como seam; el nuevo contrato local exige pruebas y retención adicionales.

Sin autenticación operativa, endpoints nuevos, login/callback/Cognito, JWT, cookies de servidor o usuarios reales. Sin acceso a LCM/AWS remoto, cambios en frontend/SEO/infra/CDK/Docker, adr-cross-main o esquema/TTL de tablas; sin push/deploy. Presupuesto objetivo máximo **US$ 20/mes**, no validado mediante precios remotos. No se inicia 2H. Los apartados inferiores conservan historia previa.

## NP-003.7C.2F-CLOSE — Consolidación local — 2026-11-28

Rama feature/codex; HEAD inicial ea78bb62b09bf13b1337b3474f3bb152a280678d, consolidación válida de 2E. Inventario inicial: once archivos nuevos y este documento modificado, sin staged. np-003-public-portal (89a72b0) es ancestro; ningún commit exclusivo de esa rama y uno de feature al inicio. Referencias remotas locales: feature coincidente; rama anterior tres commits por delante, todos incluidos en feature. Sin fetch, no se afirma frescura del servidor remoto.

Cierre revalidado sin modificar fuentes: typecheck/build exit 0, **103/103 unitarias**, **16/16 integraciones locales**, smoke ESM, diff/whitespace y revisión acotada de secretos aprobados. Preflight read-only de tabla ADR existente; sin cambios de esquema, TTL o Docker. Sin datos reales de usuarios, endpoints de autenticación o persistencia OIDC operativa.

Commit técnico ca7a00fa622c2233d48d5b51cc8edd6cad50d1c5, `feat(backend): implement BFF session transport and CSRF contracts`, únicamente diez archivos backend. Este estado y el documento 2F se consolidan separadamente en `docs: document NP-003.7C2F session transport security`; su hash y árbol final se verifican después del commit. Sin duplicar 2E, push, cambio de rama, merge, AWS remoto o despliegue.

Preparación 2G analizada en docs/architecture/NP-003.7C2F-session-transport-csrf.md: persistencia state/nonce/PKCE, CAS, replay, resultados inciertos, custodia/AAD preauth, HTTPS y decisiones Cognito. Sin implementación 2G. Mantener feature/codex activa; no hace falta merge de la rama anterior. Resolver esquema, claves, dominio, proveedor e identidad/autorización antes del flujo real y comprobar presupuesto total máximo **US$ 20/mes**. Los apartados siguientes conservan entregas históricas anteriores al cierre.

## NP-003.7C.2F — Transporte local de sesión y CSRF — 2026-11-28

El usuario consolidó 2E en `ea78bb62b09bf13b1337b3474f3bb152a280678d` (`ajustes llevados por codex`) y comunicó cambio/publicación de rama `feature/codex`, upstream local `origin/feature/codex`. Se aceptó esa nueva base tras detener el preflight por el cambio de HEAD y verificar los catorce archivos exactos de 2E. No se recrearon los dos commits inicialmente previstos ni se reescribió historial. Codex no ejecutó push. Se confirmó árbol limpio antes de 2F.

Revalidación de 2E: 78/78 unitarias, typecheck y build aprobados, 16/16 integraciones locales. 2F añade solo componentes puros de cookies Host (sesión Strict y OIDC Lax), parser/borrado sin degradación, Origin/CORS explícitos sin wildcard credencial, pruebas CSRF HMAC ligadas a sesión/usuario/gimnasio/csrfVersion y contratos OIDC/PKCE con transición local e interfaz de consumo CAS. No registra rutas, emite cookies HTTP, autentica usuarios ni implementa persistencia OIDC.

Validación final verificada: `npm run typecheck` exit 0, `npm test` **103/103**, `npm run build` exit 0, smoke ESM/NodeNext compilado aprobado y **16/16 integraciones de sesiones 2C**. Cada integración fue precedida de preflight read-only de `127.0.0.1:8001` y tabla existente `adr-cross-auth-local`, sin crear tablas ni cambiar esquema/TTL; solo fixtures propios de la suite. Contratos/fuentes de 2C, primitivas 2E, frontend, infra/CDK, Docker y dependencias permanecen sin cambios.

2F queda sin stage ni commit: once archivos nuevos y este documento modificado; HEAD sigue `ea78bb62b09bf13b1337b3474f3bb152a280678d`. Diff/whitespace y revisión acotada de patrones de secretos aprobados, sin candidatos detectados. Evidencia, limitaciones de parser/browser y contrato de custodia en `docs/architecture/NP-003.7C2F-session-transport-csrf.md`. Una transición pura no impide replay entre dos snapshots pending: el CAS persistente está pendiente. No hay login, Cognito, JWT, endpoints nuevos, KMS/Secrets Manager o CSRF operativo integrado; no se accedió a LCM ni AWS remoto, ni se ejecutó push/deploy. Presupuesto objetivo máximo **US$ 20/mes**. Dominios y precios regionales siguen pendientes; NP-003.7C.2G no iniciado. Los apartados inferiores conservan historia previa.

## NP-003.7C.2E — Fundación criptográfica local — 2026-11-28

Se consolidó únicamente el documento 2D en `89a72b0afd414889700a504c1cb54665d6a1d38b`, `docs: define NP-003.7C2D cryptographic security model`, desde HEAD `4ec99d4c03b3198103769906b2d3b3b8ff5be9e5`, manteniendo rama `np-003-public-portal`. Se confirmó árbol limpio antes de implementar 2E; no se reescribió historial ni se cambió configuración Git.

2E añade módulos aislados de node:crypto: identificadores CSPRNG de 256 bits, codecs canónicos separados de sesión/OIDC, HMAC-SHA-256 con propósito/kid/framing, proveedor explícito y keyring solo en memoria, y AES-256-GCM local con nonce de 96 bits, tag de 128 bits y AAD de contexto. No hay claves por defecto ni material secreto persistido. La protección de nonces es acotada por instancia, no una garantía distribuida o entre reinicios.

Validación verificada con Node `v24.16.0`: typecheck exit 0, **78/78 unitarias**, build exit 0, smoke ESM compilado aprobado y **16/16 integraciones de sesiones 2C**. El preflight read-only comprobó exclusivamente `127.0.0.1:8001`, tabla existente `adr-cross-auth-local` ACTIVE y TTL esperado. La suite solo usó sus fixtures, sin crear tablas, migrar ni cambiar esquema/TTL. Se preservaron contratos, helpers y persistencia synthetic de 2C sin modificaciones; el puente persistente nuevo queda en una interfaz, pendiente de decisiones aprobadas.

Entrega 2E sin stage ni commit: trece archivos nuevos y un modificado (este estado), con módulos/pruebas y documento `docs/architecture/NP-003.7C2E-local-cryptographic-foundation.md`. `git diff --check`, whitespace de nuevos y revisión acotada de patrones de secretos aprobados sin candidatos detectados. No se modificaron frontend, infra/CDK, Docker, scripts o dependencias; no hubo acceso a LCM ni AWS remoto, push o despliegue. No existen login, cookies, CSRF operativo, JWT, tokens Cognito ni endpoints nuevos. Siguen pendientes KMS/custodia real, unicidad distribuida de nonces, mapper/autoridad de seguridad persistente y flujo browser. Presupuesto AWS objetivo máximo **US$ 20/mes**. Los apartados inferiores conservan el estado histórico anterior.

## Consolidación local NP-003.7C.2C — 2026-11-28

Se revalidaron `npm run typecheck` (exit 0), `npm test` (**48/48**), `npm run build` (exit 0) y `npm run test:integration:sessions:local` (**16/16**, exit 0), exclusivamente con `127.0.0.1:8001` y `adr-cross-auth-local`. `git diff --check` y whitespace de archivos nuevos/documentales aprobados. La revisión acotada de los quince archivos no detectó secretos reales. No se modificaron fuentes backend para cerrar este incremento.

Rama `np-003-public-portal`; HEAD inicial `7c185417936bba96701f33f5a4c3a1c37a92b3f0`; upstream local `origin/np-003-public-portal`. Commit técnico local: `c41e0e85d58d73765f041be49c2c23375acce1f6`, `feat(backend): implement local BFF session persistence`, únicamente 13 archivos backend. Este apartado y el documento 2C se consolidan exclusivamente en `docs: document NP-003.7C2C local session persistence`; el hash documental queda disponible tras crear el commit. Se exige verificar árbol limpio antes del diseño documental NP-003.7C.2D, cuyo documento no debe commitearse.

NP-003.7C.2C sigue limitado a metadatos sintéticos locales, sin autenticación funcional ni preparación productiva. No se modificaron frontend, infra/CDK, Docker o dependencias; no se accedió a LCM ni AWS remoto; sin push ni despliegue. Presupuesto objetivo máximo **US$ 20/mes**, habitual inferior a **US$ 15/mes**. Los apartados inferiores conservan el estado histórico anterior a la consolidación.

## Actualización NP-003.7C.2C — 2026-11-28

Este apartado actualiza el estado histórico conservado debajo. NP-003.7C.2B está incorporado en el HEAD aceptado `7c185417936bba96701f33f5a4c3a1c37a92b3f0` (`inicio de backEnd`), rama `np-003-public-portal`; no se duplicó su commit. Tras habilitar acceso de sesión al repositorio desde Codex, el preflight Git confirmó árbol limpio sin staged, unstaged ni untracked.

NP-003.7C.2C añade persistencia de metadatos **exclusivamente sintéticos y locales**: tabla dedicada `adr-cross-auth-local`, endpoint `http://127.0.0.1:8001`, validación runtime, versiones CSRF y concurrencia independientes, escrituras condicionales y rotación transaccional. No es una sesión apta para producción ni acredita autenticación real.

Validación final verificada: `npm run typecheck` y `npm run build` aprobados; `npm test` **48/48**; `npm run test:integration:sessions:local` **16/16 en dos ejecuciones**, incluida reutilización de la tabla existente, rotación concurrente entre clientes y verificación de limpieza de fixtures propios. `git diff --check` y whitespace de archivos nuevos aprobados. Los primeros intentos cancelaron casos por EACCES/ECONNREFUSED; el usuario inició únicamente su contenedor ADR Cross existente y la integración posterior pasó. Codex no modificó Docker. Evidencia y limitaciones en `docs/architecture/NP-003.7C2C-local-session-persistence.md`.

Entrega sin commit: 8 archivos modificados y 7 nuevos, sin stage, exclusivamente bajo backend y docs; rama y HEAD base conservados. No se validó borrado eventual TTL ni persistencia tras reiniciar Docker. Siguiente incremento recomendado: aprobar la frontera criptográfica y su modelo de amenazas antes de identidad real o endpoints.

No se modificaron frontend, CDK, Docker ni dependencias; no se accedió a LCM ni a AWS remoto. No se ejecutó commit, push o despliegue. Presupuesto AWS objetivo máximo: **US$ 20 mensuales**. Siguen pendientes criptografía real, Cognito, cookies, CSRF operativo y seguridad productiva.

## Resumen de cierre

NP-002.10 completó el cierre documental de NP-002. NP-003.1, NP-003.2, NP-003.3, NP-003.4A, NP-003.4B, NP-003.5, NP-003.6V, NP-003.7A y NP-003.7B están cerrados técnicamente a nivel local en la rama `np-003-public-portal`. El portal público conserva su shell, rutas, SEO, foco de navegación y menú móvil accesible. El portal privado conserva un scaffold visual no operativo: `/portal` es informativo, las rutas privadas futuras no están registradas y no existen autenticación, autorización, APIs, datos personales ni operaciones de negocio. El build de producción y las 108/108 pruebas locales están aprobados. La revisión visual humana, la auditoría WCAG 2.2 AA, Cognito, la autorización backend, la validación de datos oficiales, el dominio, el sitemap, la publicación y el despliegue siguen pendientes. No se ha ejecutado ningún despliegue AWS. El presupuesto máximo objetivo se mantiene en **US$ 20 mensuales**.

## Incrementos

| Incremento | Estado | Resultado |
|---|---|---|
| NP-000 | Completado | Definición funcional completada. |
| NP-001 | Completado | Arquitectura general analizada. |
| NP-001.1 | Completado | Optimización económica AWS documentada con objetivo máximo de US$ 20 mensuales. |
| NP-001.2 | Completado | Arquitectura serverless, repositorio oficial y restricciones económicas incorporadas. |
| NP-002 | Aprobable | Validado localmente; frontend, backend, DynamoDB Local y CDK aprobados; sin despliegue AWS. |
| NP-002.6 | Completado | Backend local validado: typecheck, 5 pruebas y health HTTP 200. |
| NP-002.7 | Completado | AWS CDK validado: build, 2 pruebas y synth local sin lookups. |
| NP-002.8 | Completado | DynamoDB Local aislado, persistente y compatible con el esquema CDK; 8 integraciones aprobadas. |
| NP-002.9 | Completado | Auditoría Git, validaciones integrales, seguridad, documentación y propuesta de commit preparadas. |
| NP-002.10 | Completado | Cierre documental, corrección de referencias locales, auditoría Git y propuesta de tres commits preparada. |
| NP-003.1 | Completado | Estructura y navegación inicial del portal público frontend. |
| NP-003.2 | Completado | Páginas públicas base y preparación de contenido tipado. |
| NP-003.3 | Completado | Consolidación responsive y accesible del portal público. |
| NP-003.4A | Completado | Instalaciones y galería con estados provisionales y sin imágenes ficticias. |
| NP-003.4B | Completado | Horarios y actividades con filtros, estados de publicación y contenido pendiente de validación. |
| NP-003.5 | Cerrado | Consolidación SEO y accesibilidad del portal público: metadatos por ruta, canonical configurable, robots 404, foco post-navegación, foco visible y contraste de textos. |
| NP-003.6V.4 | Completado | Auditoría CDP de contraste, foco y responsive en 9 rutas y anchos de 320, 768 y 1440 px; sin fallos de contorno en la muestra retardada. |
| NP-003.6V.5 | Completado | Corrección del CTA activo Acceso alumnos; contraste texto/fondo de 8.08:1 y contraste del fondo dorado frente al menú de 7.65:1; commit técnico `640fe8a`. |
| NP-003.6V.6 | Completado | Inicialización de `NavigationFocusService`, foco posterior a `NavigationEnd`, apertura del menú con Enter y Space, Tab/Shift+Tab funcionales, Escape con retorno al disparador y foco en `main` tras navegar desde el menú; commit técnico `e343405`. |
| NP-003.6 | Cerrado técnicamente | Consolidación pública validada localmente; build de producción y 84/84 pruebas aprobados; no declarado listo para producción. |
| NP-003.7A | Cerrado técnicamente | Arquitectura, roles, capacidades, rutas futuras y estrategia de seguridad del portal privado documentadas; sin implementación operativa. |
| NP-003.7B | Cerrado técnicamente | Scaffold visual privado no operativo, layout responsive/accesible, estados y modelos UI; 108/108 pruebas aprobadas; revisión visual humana pendiente. |

## Tecnologías y versiones verificadas

- **Repositorio:** Git; raíz oficial `C:\Users\Ever\OneDrive\Escritorio\Git\newGymADR`.
- **Rama de trabajo:** `np-003-public-portal`.
- **Node.js:** `v24.16.0`.
- **npm:** `11.13.0`.
- **Frontend:** Angular `22.2.x`, Angular CLI `22.2.1`, TypeScript `~6.0.2`, Vitest `5.0.5` en la ejecución de pruebas.
- **Backend:** Node.js 24, TypeScript `5.9.x`, `tsx` `4.20.x`, AWS SDK for JavaScript v3 `3.1152.0`.
- **Infraestructura:** AWS CDK `2.273.0`, CLI local `aws-cdk` `2.1145.0`, Constructs `10.8.1`.
- **Contenedor:** Docker CLI `29.6.2`, Docker Compose `5.3.1` reportado por el contenedor; DynamoDB Local `3.3.1`.
- **Base de datos local:** DynamoDB Local en `http://127.0.0.1:8001`, tabla `adr-cross-main`.

## Validaciones ejecutadas y resultados reales

| Área | Validación | Resultado |
|---|---|---|
| Git | Preflight de NP-003.6V | Aprobado. Rama `np-003-public-portal`; HEAD `e343405e7a97206742803013c833adfe2c8fa58f`; commits técnicos `640fe8abec4d5c47e338e3951d51908c5b327c9d` y `e343405e7a97206742803013c833adfe2c8fa58f` presentes; árbol limpio antes del cambio documental. |
| Historial | Commit funcional de NP-003.4 | Aprobado. `4db53799ae13d8223685612a9bc4c347a3fe4e48` contiene 35 archivos, todos bajo `frontend/`, relacionados con rutas, instalaciones, galería, horarios, actividades, modelos tipados y pruebas. |
| NP-003.6V.5 | Commit técnico `640fe8a` | Aprobado. El selector `.active-nav-link:not(.bg-adr-gold)` preserva el CTA activo `Acceso alumnos` con texto oscuro sobre fondo dorado; contraste calculado de **8.08:1** y contraste del dorado frente al menú de **7.65:1**. |
| NP-003.6V.6 | Commit técnico `e343405` | Aprobado. `NavigationFocusService` se inicializa mediante `provideAppInitializer`; el foco posterior a `NavigationEnd` usa `afterNextRender`; el menú soporta Enter/Space, Tab/Shift+Tab, Escape con retorno al disparador y foco en `main` tras navegación. |
| Frontend | `npm run build` | Aprobado. Build de producción generado en `frontend/dist/frontend`; bundle inicial **318.51 kB** raw y transferencia estimada **79.99 kB**. |
| Frontend | `npm test -- --watch=false` | Aprobado. **28 archivos de especificaciones y 108/108 pruebas**; pruebas de rutas 10/10. |
| NP-003.7B | Rutas y seguridad estructural | Aprobado. `/portal` es una ruta informativa de coincidencia exacta; las cuatro subrutas privadas futuras caen en la 404 pública; no hay login, guards, sesiones, APIs, datos personales ni operaciones de negocio. |
| NP-003.7B | Contraste estático | Aprobado tras corregir seis templates: el texto pequeño dejó de usar `text-adr-olive-mid` (4.17:1 sobre `#10150F`) y usa `text-adr-gold` (aproximadamente 7.65:1). |
| NP-003.7B | Ejecución selectiva | No contabilizada. El intento con varios paths no fue soportado por los argumentos de Angular; la suite completa sí aprobó 108/108. |
| Frontend | CSS de producción | Aprobado. `styles-5AEHUVQ5.css` conserva `a.active-nav-link.bg-adr-gold` con negro `#0b0d0b` sobre dorado `#c7a24a` (contraste aproximado **8.08:1**) y el selector que excluye el CTA dorado del estilo genérico de enlace activo. |
| Frontend | Metadatos SEO por ruta | Aprobado. Títulos, descripciones, Open Graph/Twitter, `canonicalPath`, robots y limpieza de `og:url` cubiertos por pruebas de `PageMetadataService`. |
| Frontend | Dominio SEO y 404 | Aprobado. `SEO_BASE_URL = null` no genera canonical ficticio; la ruta comodín usa `noindex, follow` y elimina canonical/`og:url` anteriores. |
| Frontend | Accesibilidad de navegación | Aprobado localmente. Foco post-navegación, foco/trampa de foco del menú móvil, salto a `main`, `aria-expanded`, `Escape` y foco visible global cubiertos por código, pruebas y CDP; la certificación WCAG 2.2 AA sigue pendiente. La auditoría retardada no encontró fallos de contorno, pero los 18 avisos de menú abierto requieren revisión humana. |
| Frontend | Responsive y navegación CDP | Aprobado localmente en 9 rutas y anchos de 320, 768 y 1440 px: navegación responsive, sin overflow del documento, 404 con `noindex, follow`, salto a `main`, `aria-expanded` y `Escape` verificados. La revisión visual humana sigue pendiente. |
| Frontend | `robots.txt` y sitemap | Aprobado el bloqueo temporal. `frontend/public/robots.txt` mantiene `Disallow: /`; el sitemap y la URL oficial siguen pendientes. |
| Calidad Git | `git diff --check` | Aprobado. Sin errores de whitespace. |
| Backend | `npm run typecheck` | Aprobado. |
| Backend | `npm test` | Aprobado. 5/5 pruebas. |
| Backend | Arranque local y `/health` | Aprobado. `http://127.0.0.1:3100/health` respondió HTTP 200 con servicio `adr-cross-backend`. Se usó 3100 para no interferir con LCM en 3000. |
| DynamoDB Local | Estado del contenedor y endpoint | Aprobado. Contenedor `adr-cross-dynamodb-local` activo; puerto `8001 -> 8000`; volumen `adr-cross-dynamodb-local-data`; red `adr-cross-dynamodb_default`. |
| DynamoDB Local | Tabla, claves, GSI y TTL | Aprobado. Tabla `ACTIVE`; PK/SK `PK`/`SK`; GSI `gsi-by-student-day` y `gsi-by-class-date` activos; TTL `expiresAt` habilitado. |
| DynamoDB Local | `npm run test:integration:dynamodb:local` | Aprobado. 8/8 pruebas, 0 fallos. La inicialización se ejecutó dos veces y fue idempotente. |
| DynamoDB Local | Persistencia | Aprobado. La tabla y el archivo `shared-local-instance.db` permanecieron tras reiniciar únicamente el contenedor ADR Cross; la tabla quedó vacía tras la limpieza de fixtures. |
| DynamoDB Local | Compose y script | Aprobado. `docker compose config` y análisis sintáctico de PowerShell sin errores. |
| AWS CDK | `npm run build` | Aprobado. |
| AWS CDK | `npm test` | Aprobado. 2/2 pruebas. |
| AWS CDK | `npm run synth` (`--no-lookups`) | Aprobado. Synth local completado sin credenciales AWS configuradas y sin despliegue. |
| AWS CDK | Auditoría del template | Aprobado. Se confirmaron S3 privado, OAC SigV4, CloudFront, Cognito, 2 Lambdas Node.js 24, HTTP API y DynamoDB con dos GSI, on-demand y PITR. |
| Calidad Git | `git diff --check` | Aprobado. Sin errores de whitespace. |

### Relación entre las 8 integraciones y los 10 casos de NP-002.8

Las 8 funciones `test()` aprobadas son unidades de ejecución; los 10 casos enumerados en NP-002.8 son criterios lógicos. Varias pruebas agrupan más de un criterio, por ejemplo esquema, estado de tabla, claves, GSI y TTL en una misma comprobación, y endpoint más inicialización idempotente en otra. Por ello 8 pruebas cubren los 10 casos sin reducir la cobertura. La suite también valida escritura/lectura, consultas por PK/SK y por ambos GSI, escritura condicional y transacción DynamoDB.

## DynamoDB Local y aislamiento

- Endpoint exclusivo de ADR Cross: `http://127.0.0.1:8001`.
- Contenedor: `adr-cross-dynamodb-local`.
- Imagen: `amazon/dynamodb-local:latest`, resolución verificada `3.3.1`.
- Volumen persistente: `adr-cross-dynamodb-local-data`.
- Red: `adr-cross-dynamodb_default`.
- El contenedor ADR Cross usa `user: "0:0"` como excepción local pendiente de revisión para escribir en el volumen nuevo creado por Docker Desktop. No se aplicó este cambio a LCM.
- LCM fue preservado y no se modificaron sus recursos. Durante la validación se observó su API en el puerto 3000; no se interactuó con ella ni se alteró su estado.
- DynamoDB Local no devuelve `BillingMode` en `DescribeTable`; `PAY_PER_REQUEST` queda validado en la definición de creación, las pruebas unitarias y el template CDK sintetizado.

## Seguridad y costos

- No se encontraron claves privadas, credenciales AWS reales ni claves OpenRouter en archivos rastreados o sin seguimiento.
- `.gitignore` excluye dependencias, `dist`, `build`, `.angular`, `cdk.out`, cobertura, logs, `.env`, certificados y formatos de clave.
- El bucket S3 sintetizado tiene bloqueo total de acceso público, cifrado S3 managed, política SSL y CloudFront OAC con firma SigV4 siempre.
- No se ejecutaron `cdk deploy`, `cdk bootstrap` ni operaciones con credenciales AWS reales.
- Recursos AWS productivos creados: ninguno. Costo AWS de esta validación: **US$ 0**.
- Presupuesto máximo objetivo: **US$ 20 mensuales**. Consumo operativo deseado: **inferior a US$ 15 mensuales**.
- OpenRouter/Cline se contabiliza por separado; no hay configuración disponible para reportar tokens o costo.


## Pendientes reales antes de producción

NP-003.7A y NP-003.7B están cerrados técnicamente a nivel local, pero el portal **no se declara listo para producción ni para uso real**. Quedan estas verificaciones y decisiones reales:

1. Realizar la revisión visual humana en 320, 768 y 1440 px, incluyendo navegación móvil, estados de foco, solapamientos y legibilidad.
2. Completar una auditoría humana WCAG 2.2 AA con herramientas especializadas; las pruebas unitarias y la revisión estática son evidencia local, no una certificación.
3. Diseñar y aprobar Cognito, los redirect URIs y el flujo Authorization Code con PKCE, `state` y `nonce`.
4. Implementar una ruta privada segura con sesión verificada por backend y autorización efectiva por capacidad y alcance; no se habilitará mediante guards ficticios ni roles del cliente.
5. Validar los datos oficiales del gimnasio: horarios, actividades, galería, imágenes, descripción, canales de contacto y redes sociales.
6. Confirmar el dominio oficial. Mientras no exista, `SEO_BASE_URL` permanece en `null` y no se publican canonical ni `og:url` ficticios.
7. Generar y validar el sitemap y la URL absoluta verificada.
8. Definir publicación e indexación; `frontend/public/robots.txt` mantiene `Disallow: /` durante desarrollo.
9. Revisar las configuraciones provisionales de correo y CORS del baseline antes de un despliegue.
10. Revisar costos AWS y confirmar que la solución privada cabe en el objetivo máximo de **US$ 20 mensuales**.
11. Ejecutar un despliegue AWS solamente después de aprobar dominio, contenido, accesibilidad, seguridad, CORS, correo y costos. No se han creado recursos productivos ni se han realizado despliegues AWS.

NP-003.7A queda limitado a arquitectura y documentación; NP-003.7B queda limitado a presentación visual no operativa. Ninguno habilita rutas privadas operativas, autenticación, datos internos ni funciones de negocio.

El siguiente incremento planificado es **NP-003.7C**; no se ha iniciado en esta consolidación.

En esta tarea no se modificaron backend, infraestructura, DynamoDB ni LCM, y no se accedió ni alteró LCM.

## Ubicación definitiva y próximo incremento

- Ubicación definitiva del repositorio: `C:\Users\Ever\OneDrive\Escritorio\Git\newGymADR`.
- Rama actual: `np-003-public-portal`.
- NP-003.5, NP-003.6V, NP-003.7A y NP-003.7B están cerrados técnicamente a nivel local; el portal privado sigue sin autenticación ni rutas operativas.
- Próximo incremento planificado: **NP-003.7C**. No se ha iniciado.
- Antes de producción se requieren la revisión visual humana, la validación del contenido oficial, el dominio verificado, el sitemap, la publicación e indexación, la auditoría WCAG 2.2 AA, Cognito, la autorización backend, la revisión de correo/CORS y la aprobación de costos/despliegue.
- No se realizó ningún despliegue AWS.

## Estado Git al cierre de NP-003.7B

- Rama: `np-003-public-portal`.
- HEAD de referencia antes de NP-003.7B: `708f462ec9c67457d56732f6f42da69bc11d1c85`.
- Commit técnico NP-003.7B: `5523cd62abf36ddd61874a067585adba8de48c29`; mensaje `feat(frontend): scaffold private portal presentation`; incluye exclusivamente `frontend/src/app/app.routes.ts`, `frontend/src/app/app.routes.spec.ts` y `frontend/src/app/portal/`.
- Commit documental NP-003.7B: `docs: document NP-003.7B private portal presentation`; incluye exclusivamente `docs/architecture/NP-003.7B-private-portal-presentation.md` y `docs/PROJECT_STATUS.md`. Su hash es el HEAD posterior al commit y puede verificarse con `git rev-parse HEAD`.
- Upstream local conocido: `origin/np-003-public-portal` (`e343405e7a97206742803013c833adfe2c8fa58f`); la rama queda `ahead 4` respecto de ese upstream.
- Sin push ejecutado.
- Estado de trabajo antes del commit documental: únicamente los dos documentos autorizados modificados; sin cambios fuera de alcance.
- `.gitignore` excluye dependencias, builds, `.angular`, `cdk.out`, cobertura, logs, `.env`, certificados y formatos de clave.
- No se encontraron credenciales reales, llamadas a APIs, datos personales ni secretos en los componentes del portal ni en los cambios de esta consolidación.
- `git diff --check`: aprobado.
- No se modificaron backend, infraestructura, DynamoDB ni LCM; no se accedió ni alteró LCM.
- `node_modules`, `dist`, `build`, `.angular`, `cdk.out`, cobertura, logs, secretos y archivos no relacionados quedaron excluidos de los commits.

## Commits registrados

1. **NP-003.4 — Implementación funcional existente**
   - Hash: `4db53799ae13d8223685612a9bc4c347a3fe4e48`.
   - Mensaje existente: `ajustes para sitio publico`.
   - Alcance: 35 archivos bajo `frontend/`: rutas y pruebas de rutas; instalaciones; galería; horarios; actividades; modelos tipados; contenido provisional; componentes y estilos asociados.
   - No se reescribió ni se modificó este commit anterior.

2. **NP-003.4 — Cierre documental**
   - Mensaje: `docs: update NP-003 public portal progress`.
   - Alcance: únicamente `docs/PROJECT_STATUS.md`.
   - No se ejecutó push.

3. **NP-003.6 — Correcciones técnicas SEO y foco**
   - Hash: `68e501453e3bb8bae3ea7cd930b8eb9c8fc16d4a`.
   - Mensaje: `fix(frontend): finalize public portal SEO and navigation focus`.
   - Alcance: `frontend/src/app/seo/page-metadata.service.ts`, `frontend/src/app/seo/seo-title.strategy.ts`, `frontend/src/index.html`, `frontend/src/app/seo/page-metadata.service.spec.ts` y `frontend/src/app/seo/navigation-focus.service.spec.ts`.
   - No se duplicaron cambios ya presentes en `HEAD` 992ba81.

4. **NP-003.6 — Corrección de estilos públicos**
   - Hash: `0d5f849ec653305d09ee993262c3a7fe540ff0e4`.
   - Mensaje: `fix(frontend): enforce public portal focus and active-link contrast`.
   - Alcance: únicamente `frontend/src/styles.css`; reglas de color para enlace activo, tarjeta de instalación y contorno de foco visible.
   - No se ejecutó push.

5. **NP-003.6 — Cierre documental y auditoría final**
   - Hash: registrado en el HEAD posterior al commit.
   - Mensaje: `docs: complete NP-003.6V.4 accessibility audit`.
   - Alcance: únicamente `docs/PROJECT_STATUS.md`; resultados de contraste, foco, responsive, limitaciones y estado Git.
   - No se ejecutó push.

6. **NP-003.7B — Scaffold técnico del portal privado**
   - Hash: `5523cd62abf36ddd61874a067585adba8de48c29`.
   - Mensaje: `feat(frontend): scaffold private portal presentation`.
   - Alcance: exclusivamente `frontend/src/app/app.routes.ts`, `frontend/src/app/app.routes.spec.ts` y `frontend/src/app/portal/`.
   - No se modificaron backend, infraestructura, DynamoDB, LCM ni el portal público.
   - No se ejecutó push.

7. **NP-003.7B — Cierre documental**
   - Hash: registrado en el HEAD posterior al commit.
   - Mensaje: `docs: document NP-003.7B private portal presentation`.
   - Alcance: únicamente `docs/architecture/NP-003.7B-private-portal-presentation.md` y `docs/PROJECT_STATUS.md`.
   - No se ejecutó push.
