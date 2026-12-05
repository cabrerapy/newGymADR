# NP-004C-3 — Consulta y diagnóstico administrativo de evidencias

Fecha: 2026-12-05. Estado: **implementado y validado localmente con datos sintéticos**. Alcance estrictamente de lectura y diagnóstico; sin recuperación o reparación operativa.

## 1. Formatos y decisiones previas

Revisados PROJECT_STATUS, NP-004C-2-coach-assignments-application, NP-004C-2-evidence-lifecycle, C1/C2 y sus fuentes de dominio/aplicación/persistencia, codecs, autorización, epoch/guards, CAS y recibos. Se preservan los modelos y formatos existentes.

Formato reutilizado: `gym-admin-evidence-v1`, schemaVersion=1, versión de fila1; payload kind/operationId/digest/actorId/generation/targetId/version/at. La fila es simultáneamente recibo de idempotencia y auditoría mínima de una aceptación pasada. Clave `GYM#gym#ADMIN#kind` / `OP#operationId`; operationId solo no identifica globalmente una operación porque puede repetirse legítimamente en otro gym/kind. Se extraen clave, tipo y decoder a administrative-evidence.ts, reexportando administrativeKey desde la ubicación anterior para mantener compatibilidad. Sin campos, TTL o migraciones nuevos.

Student/Schedule/Assignment no almacenan opId/procedencia de creación. Sus repositorios004B permiten escrituras legítimas sin recibo administrativo. Por ello **no es demostrable que una entidad aislada tenga recibo obligatorio**. Tampoco hay índice por targetId ni historial completo de revisiones que deba inventarse. El diagnóstico recibe hasta8 referencias conocidas de operación y limita sus conclusiones a ese conjunto.

## 2. Servicios y resultados

AdministrativeEvidenceServices no ofrece métodos de escritura:

| Método | Entrada | Resultado |
|---|---|---|
| getEvidence | gymId,kind,operationId conocidos | EvidenceSummary o NOT_FOUND |
| listEvidence | gymId,kind,page{limit1–20,cursor?} | Página de EvidenceSummary por clave existente |
| diagnose | gymId,entity{kind,id},operations[0–8 referencias conocidas] | DiagnosticResult tipado |

Entity kind admite student/schedule/assignment/occurrence. No existen kinds de recibo para occurrence: una ocurrencia sin operación observable queda sin procedencia demostrada, no corrupta por defecto. Consulta de alumno, schedule o asignación reutiliza sus codecs actuales. Lista requiere kind concreto; no realiza búsqueda global ni recorre páginas internamente para encontrar un target. Orden por SK/operationId. Cursor existente ligado a gym/partición/kind; no es concesión de permisos. Una página no garantiza snapshot del conjunto de páginas posteriores.

DTO de evidencia: kind/operationId/targetId/version/at/generation. DTO de entidad: kind/id/version/status. Se omiten actorId, digest, nombres/contactos, sub, tokens, SID, PKCE, claves y payloads crudos. No logs de datos ni causas de transporte. IDs siguen siendo datos potencialmente correlacionables; no se afirma anonimización.

DiagnosticResult: status, reasons de catálogo fijo, scope=OBSERVED_RECORDS_ONLY, atomic, entity opcional y receipts mínimos. CONSISTENT no equivale a integridad global, auditoría exhaustiva o permiso operativo. Es una conclusión sobre las relaciones seleccionadas observadas.

## 3. Modelo de diagnóstico e invariantes

| Resultado | Condición y ejemplo | Lo que NO afirma |
|---|---|---|
| CONSISTENT | Sin contradicción en el conjunto observado: recibo actual y entidad compatible; un create v1 puede convivir con entidad v3 | No demuestra que se hayan encontrado todas las operaciones ni valida autoridad de roles productiva |
| INCONSISTENT | Contradicción documentada: recibo de generación actual para entidad ausente, versión de entidad menor al resultado, gym/id/key contradictorios, dos aceptaciones de la misma revisión, revocación terminal incompatible | No repara ni selecciona automáticamente la fila correcta |
| INCOMPLETE | Falta una observación solicitada/auxiliar: recibo conocido no encontrado, target/edge/bucket necesario no observado o ambos entidad/recibo ausentes | Ausencia no prueba corrupción ni que una operación llegara a ejecutarse |
| INDETERMINATE | Sin procedencia disponible, otra generación, cambio entre descubrimiento y lectura final o fallo/respuesta parcial de almacenamiento | No asume éxito/fallo de operaciones inciertas, ausencia o coherencia de restauración |

Invariantes aplicadas:

- Clave/codec de recibo y kind/opId concuerdan; referencia de target y tipo concuerdan con la entidad cuya relación solicita el diagnóstico. Una asociación equivocada pedida por el llamador puede ser contradictoria sin que eso demuestre corrupción independiente de la solicitud.
- Dentro de la generación vigente, resultado de aceptación atómica implica entidad existente con versión al menos igual a la aceptada; versiones posteriores son históricamente válidas. En otra generación puede haber restauración/retirada: se informa HISTORICAL_GENERATION sin acusar rollback por comparación de versiones.
- Dos filas distintas de aceptación de la misma entidad/revisión/generación contradicen una mutación única por revisión C1/C2. Repetir el mismo identificador de referencia en input se rechaza como INVALID_INPUT; no es duplicación persistente. DynamoDB no permite duplicar una misma PK/SK: el detector identifica reclamos de revisión en claves distintas dentro del conjunto observado, no una búsqueda exhaustiva global.
- Assignment revoked es terminal; un receipt assignment.revoke de generación actual no puede corresponder a entidad active o a una revisión posterior a esa revocación. Un create anterior a una revocación válida no exige que el create dijera revoked. Una ventana expirada no es por sí sola inconsistencia: el estado persistente puede seguir active.
- Para asignaciones se incluyen canónico, dos edges, registro de intervalos y target canónico. Copias divergentes/referencias malformadas se informan; faltantes son incompletitud. El bucket no puede retener el intervalo de una asignación revocada y debe contener el intervalo exacto de una active. Se reutiliza el decoder de intervalos; no se reconstruye el bucket. Un target archivado o clase completada no invalida automáticamente un vínculo histórico.

No se verifica digest contra comando original porque no se conserva el input completo. No se deduce actor/roles históricos de un recibo. No se prueba frescura si también retrocede toda la autoridad. No hay evidencia independiente que permita convertir “entidad sin recibo conocido” en “corrupción de un recibo obligatorio”: ese caso permanece incompleto o indeterminado, según las referencias disponibles.

## 4. Consistencia y autorización

Todas las entradas exigen identidad interna confiable, usuario activo, rol ADMIN efectivo y capacidad de lectura del tipo (students:read/schedules:read/coaches:read/classes:read), scope gym y gym del contexto. Cada referencia de operación también exige la capacidad de su tipo. Target de asignación exige capacidad de su propio recurso. No permisos nuevos para COACH/STUDENT/COMMUNITY_MANAGER ni roles del input/frontend.

GymContext existente adquiere snapshot de control/recibo de epoch, guards user/family/session y sesión junto a los registros pedidos. Revocación o epoch obsoleto deniegan acceso; no se disfrazan como entidad ausente ni diagnóstico favorable. La dependencia de autoridad de roles productiva sigue pendiente, conforme C1/C2.

Diagnóstico en dos pasos acotados:

1. Snapshot protegido de entidad y hasta8 recibos, para descubrir claves auxiliares de Assignment cuando el canónico puede decodificarse.
2. Snapshot protegido final que contiene otra vez entidad/recibos y todas las claves auxiliares descubiertas. Se comparan los registros de descubrimiento con los de este snapshot; si cambiaron, OBSERVATION_CHANGED/INDETERMINATE, atomic=false y sin proyección de datos obsoletos.

**No se afirma que ambas lecturas separadas sean una instantánea.** Cuando no cambiaron, las conclusiones se calculan sobre la segunda lectura transaccional, donde los registros relacionados sí se observaron juntos. Un snapshot no garantiza que nada cambie después de devolverlo ni que refleje toda la historia. Si cambian las autoridades de sesión/epoch, se aplican sus denegaciones existentes.

Lista hace una Query fuerte limitada y relee las filas con autoridad en un TransactGet antes de devolverlas. Cambio/desaparición entre Query y snapshot produce UNCERTAIN para repetir la consulta, no página vacía silenciosa. Una respuesta transaccional incompleta se trata como almacenamiento no disponible; no se convierte en ausencia de cada fila.

## 5. Solo lectura y privacidad comprobables

DiagnosticReadView delega al cliente local real y acepta únicamente GetItemCommand, QueryCommand y TransactGetItemsCommand. Rechaza mutaciones en runtime antes de llamar al cliente. GymContext utiliza una vista estructural de los campos/send que ya necesitaba; se conserva el comportamiento de las rutas C1/C2, sin relajar sus guardias de escritura.

El servicio no ejecuta TransactWrite, Put, Update, Delete, TTL, repair o reconstrucción. La preparación/corrupción adversa/limpieza de claves sintéticas pertenece exclusivamente a fixtures de integración, fuera del servicio. El preflight verifica recursos ADR ya existentes, no los crea o modifica. SDK local fijo127.0.0.1:8001, sin cadena de credenciales ni fallback AWS.

Errores reutilizados de aplicación: INVALID_INPUT para referencias/límites/cursor inválidos; FORBIDDEN para rol/gym/capacidad; AUTHORIZATION_REVOKED cuando el fence lo identifica; NOT_FOUND en consulta de recibo conocido ausente; PERSISTENCE_ERROR en corrupción/fallo de una consulta que no puede producir resultado; UNCERTAIN en lista observada cambiante. En diagnóstico, indisponibilidad devuelve INDETERMINATE/STORAGE_UNAVAILABLE sin filas protegidas o causas nativas. Ningún resultado de diagnóstico concede acceso ni reemplaza una autorización.

## 6. Pruebas y consumo

Nuevas suites: evidence-diagnostics.test.ts y evidence-diagnostics.integration.ts. Comando: `npm run test:integration:evidence:local`. Unitarias cubren los cuatro estados, procedencia desconocida, generaciones, revisión/terminalidad, duplicados y límites/roles. Integraciones preparan exclusivamente claves propias con fixtures C1/C2 y verifican:

- ADMIN y rechazo de los otros tres roles/usuario inactivo/otro gimnasio.
- Evidencia válida/ausente, entidad eliminada solo en fixture, versiones/gym/op/target contradictorios y duplicado lógico de revisión.
- Historial válido de revocación frente a reactivación corrupta, auxiliares faltantes y generación histórica.
- Páginas/límites/cursor y contrato común para Student/Schedule/Assignment.
- Carrera con escritor independiente entre snapshots; fallos y respuestas parciales; revocación real de sesión.
- Firewall que rechaza Put; datos propios y snapshot de seguridad idénticos antes/después de consultas.
- Contadores de clientes reales main/control, sin seed/preflight/limpieza; ninguna escritura de diagnóstico.

Resultados ejecutados al cierre: **292/292 unitarias/simulación** (278 anteriores +14 nuevas), **28/28 integraciones C3** y **197/197 integraciones anteriores** (C2 31+C1 29+gym37+seguridad100): total **225/225 integraciones**. Typecheck, build y tipado adicional estricto de pruebas aprobados. Tras habilitar el permiso de red e iniciar el propietario el contenedor ADR existente, el endpoint local estuvo disponible y se ejecutaron las suites reales; los fallos previos de preflight no se contaron como validación funcional. No se modificó Docker desde Codex.

Contabilidad comprobada mediante contadores sobre los clientes SDK reales main/control, fuera de seed/preflight/limpieza. La prueba exige ausencia de comandos de escritura y contadores exactos; no sustituye DynamoDB Local por un simulador:

| Caso | Get fuertes | Query | TransactGet e ítems | Páginas |
|---|---:|---:|---|---:|
| Recibo conocido |3|0|1,7 ítems (6 autoridad+recibo)|0|
| Página con n filas≤20 |3|1|1,6+n|1|
| Diagnóstico Student medido con1 referencia |6|0|2,16 ítems totales|0|
| Diagnóstico Assignment medido con1 referencia y auxiliares |6|0|2,20 ítems totales|0|

En las mediciones de get/list hay1 fila; una página con n filas contiene6+n ítems transaccionales. Generalización por el diseño acotado: diagnóstico Student/Schedule con k referencias usa2×(7+k) ítems totales entre snapshots; Assignment añade4 auxiliares a ese total. La consulta de recibo observa1 registro de negocio y6 filas de seguridad en su TransactGet, además de las prelecturas de autoridad. Student diagnóstico observa2 registros de negocio por snapshot; Assignment2 iniciales+6 finales. Las repeticiones son lecturas, no entidades distintas nuevas. No se afirma que se midieran todos los tamaños posibles.

Máximo de19 ítems en el snapshot final de diagnóstico (6 autoridad+1 entidad+8 recibos+4 auxiliares), y26 en un listado de20 filas, dentro del límite conservador existente32. No hay bucle de búsqueda/páginas automáticas ni retries de diagnóstico. Una llamada de listado consulta1 página, devuelve hasta limit filas y no concluye que no haya más si existe cursor. Estas llamadas no son unidades facturables ni una cotización AWS; tampoco garantizan el objetivo20USD.

## 7. Archivos, límites y siguiente paso

Nuevos: application/gym/evidence-diagnostics.ts; persistence/gym-local/administrative-evidence.ts y evidence-queries.ts; tests/evidence-diagnostics.test.ts e integration.ts; este documento. Modificados: administrative.ts para reutilizar decoder/clave sin cambiar formato, database.ts/sendGym y context.ts para aceptar vista de lectura, package.json con script y PROJECT_STATUS. Sin Git, tablas/índices/dependencias, frontend/BFF/main/CDK/Docker o servicios remotos AWS.

Pendientes: fuente persistente/versionada de roles, diagnóstico de historial completo con un patrón aprobado, procedencia durable que permita exigir recibos por entidad, coherencia de restauración con control preservado, retención legal/privacidad y recursos físicos. Nada de ello se resuelve borrando o reparando automáticamente.

Próximo incremento recomendado, sujeto a encargo separado: especificar procedencia/obligatoriedad y protocolo de conciliación manual sobre los resultados, conservando permisos y evidencia. No iniciar reparación, purga, migración de formato ni login por el solo hecho de disponer del diagnóstico. NP-004C-3 termina aquí; ningún incremento posterior iniciado.
