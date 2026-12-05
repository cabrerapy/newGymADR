# NP-004C-1 — Servicios administrativos de alumnos y programaciones

Fecha: 2026-11-30. Estado: implementado y validado **localmente con datos sintéticos**. No conexión con HTTP, BFF, frontend o Cognito. No autoridad productiva de roles ni funcionalidades operativas de clases/reservas.

## 1. Revisión y decisiones de alcance

Revisados PROJECT_STATUS, NP-004A/B, ambos documentos NP-004C-0, dominio gym, persistencia gym-local, contratos de identidad/repositorios, autorización/capacidades y control/aceptación de epoch y revocaciones. No había una capa de aplicación administrativa previa que resolviera estos casos. Se reutilizan `authorize`, funciones puras, codecs, CAS, `GymStore`, `GymContext` y guardias locales del SDK; no un segundo modelo de alumno/usuario.

Dos ampliaciones necesarias y acotadas:

1. NP-004B solo permitía cambiar estado de Student. Se agrega `reviseStudent` para **givenName, familyName y contact ya existentes**, sin campos personales nuevos. El repositorio reconstruye esa transición y compara resultado completo antes del CAS. ID/gym/link/createdAt/joinedAt no se editan. Cambio de perfil y cambio de estado son comandos separados; archived permanece terminal. Contact se reemplaza como objeto validado completo, con al menos email o phone; no hay null/undefined para eliminación ni desvinculación de usuario. No-op de perfil rechaza.
2. La idempotencia anterior comparaba entidades completas; no podía conservar un resultado de comando después de otras revisiones, ni adjuntar auditoría atomizada desde una llamada posterior. Se agrega **un ítem de evidencia por comando** en la tabla existente y un punto opcional de composición en `GymStore.commit`. Es dato local de aplicación, no tabla/índice/esquema nuevo ni servicio externo. Una llamada de log posterior al commit no se presenta como auditoría durable.

Las directrices de espacio exclusivo y autoridad persistente orientan etapas futuras. Un borrador no ocupa sala, activa programación ni genera clases; por ello no se implementa exclusión física aquí. Las capacidades/roles siguen usando solo los mecanismos de laboratorio actuales.

## 2. Separación de capas y archivos

| Capa | Archivos y responsabilidad |
|---|---|
| Aplicación, nuevos | `backend/src/application/gym/contracts.ts`, `errors.ts`, `services.ts`: contratos, errores sin HTTP y nueve métodos internos |
| Dominio, modificado | `backend/src/domain/gym/students.ts`: extensión de perfil reutilizando validadores/autorización existentes |
| Persistencia, nuevo | `backend/src/persistence/gym-local/administrative.ts`: implementación local del puerto AdministrativePersistence, evidencia/conciliación |
| Persistencia, modificados | `store.ts`: composición opcional de evidencia en el mismo commit; `repositories.ts`: transición de perfil y factory reutilizable `gymRepositories` |
| Pruebas, nuevas | `backend/tests/gym-application.test.ts`, `gym-application.integration.ts` |
| Script, modificado | `backend/package.json`: `test:integration:application:local`; sin dependencias/lockfile nuevos |
| Documentación | Este documento y `docs/PROJECT_STATUS.md` |

La aplicación no importa SDK, tablas o adaptadores concretos. El adaptador depende de los contratos de aplicación y compone los repositorios existentes. Los constructores reciben contexto backend confiable; `connectAdministrativePersistence` verifica las tablas existentes, no las crea/repara. No se conecta la composición a `main.ts` ni se toca BFF.

## 3. Contratos de entrada y salida

Cada mutación recibe `{ operationId, input }`. operationId es opaco validado con el formato de ID existente. input no acepta actor, roles, capacidades, epoch, timestamps de backend o credenciales. Se rechazan propiedades desconocidas, getters, símbolos, ciclos, profundidad excesiva y datos no simples antes de clonar/hacer hash. Actor y política se copian del contexto backend; reloj backend produce fechas UTC.

| Método | Entrada input o consulta | Salida |
|---|---|---|
| createStudent | id, gymId, givenName, familyName, contact opcional | MutationResult |
| getStudent | gymId, id | StudentSummary o NOT_FOUND |
| listStudents | gymId, page{limit,cursor?}, status opcional | Page de StudentSummary |
| updateStudent | gymId, id, expectedVersion, changes{givenName?,familyName?,contact?} | MutationResult |
| transitionStudent | gymId, id, expectedVersion, status existente | MutationResult |
| createDraft | ScheduleDraft existente: ID/gym/título/día/hora/duración/cupo/profesor/vigencias/timeZone | MutationResult, entidad siempre draft |
| getSchedule | gymId, id | ClassSchedule o NOT_FOUND |
| listSchedules | gymId, page{limit,cursor?}, weekday opcional | Page de ClassSchedule |
| updateDraft | gymId, id, expectedVersion, changes de ScheduleDraft salvo ID/gym | MutationResult |

`MutationResult = {id,gymId,version,replayed}` es **metadata**, no snapshot de ficha ni autorización reutilizable. Un replay de una revisión anterior devuelve su versión histórica sin sobrescribir la ficha actual. Consultar explícitamente para conocer estado actual.

StudentSummary contiene solo id/gym/nombres/status/version; no expone contacto, vínculo ApplicationUser, guards o recibos. No hay búsqueda libre ni scans. Orden por SK/ID en las queries existentes, límites1–20. Filtros solo status de Student y weekday de Schedule; puede haber página vacía con nextCursor, y debe continuarse. No hay snapshot entre páginas bajo modificaciones concurrentes.

El alta de esta fachada **no acepta applicationUserId**: el enlace opcional sigue en el repositorio de004B, pero el flujo administrado y autoridad de usuario objetivo no se implementan enC1. No crear usuario, invitación ni autoenlace por contacto. La ficha sin enlace no acredita identidad o membresía.

updateDraft rechaza active/paused/archived y no acepta status/metadata. Valida recurrencia/vigencia/capacidad mediante `reviseSchedule`; America/Asuncion se conserva. La ampliación de un draft no promete disponibilidad de espacio o profesor; tampoco crea asignación. No hay método de activación, publicación, generación ni cancelación de ocurrencias en estos servicios.

## 4. Autorización y concurrencia

| Caso | Rol/capacidad gym de entrada | Comprobaciones persistentes |
|---|---|---|
| Alta alumno | ADMIN + students:create | Lectura existente también requiere students:read; ID único y seis condiciones de seguridad |
| Consulta/lista alumno | ADMIN + students:read | Canónicos y autoridad en snapshot transaccional |
| Perfil/estado alumno | ADMIN + students:update | Lectura students:read + CAS de registro completo + seguridad |
| Crear/editar draft | ADMIN + schedules:manage | Lectura schedules:read + estado/versiones + CAS + seguridad |
| Consulta/lista schedule | ADMIN + schedules:read | Lectura consistente y autoridad existente |

COACH/STUDENT/COMMUNITY_MANAGER/público no reciben acceso administrativo. Gym debe coincidir con contexto; IDs no alteran actor o scope. ADMIN de fixtures tiene las capacidades necesarias conforme a la política existente; la fachada no eleva un grant insuficiente.

La aplicación usa comprobación previa **y conserva** el punto de aceptación transaccional004B: epoch/recibo de control, guard de usuario/familia/sesión y sesión schema-1 se condicionan en el mismo TransactWriteItems que entidad/evidencia. Bloqueo/revocación confirmado antes de ese commit lo invalida. Snapshot se revalida antes del envío según mecanismos existentes; no afirmar comparación con reloj del servidor al instante físico posterior a latencia de red.

CAS evita actualizaciones perdidas; identidad única usa condición de ausencia. El estado draft se comprueba antes de calcular la revisión; si otra operación activa/modifica la programación, cambia su versión/registro y la escritura preparada no puede sobreescribirla. Los servicios jamás recorren/modifican ocurrencias históricas. En alumnos se conserva metadata de alta y no se implementa borrado físico; no existe historial completo de valores anteriores de PII, sino evidencia mínima de revisiones aceptadas.

La autoridad de roles sigue siendo un objeto confiable backend de laboratorio + los guards persistentes actuales. No existe todavía authorityVersion/policyVersion de roles productivos: una revocación válida se representa por los mecanismos user/family/session/epoch probados. No se demuestra revocación de un rol que solo cambie en una fuente externa no integrada. Sigue pendiente antes de producción.

## 5. Idempotencia y auditoría realmente alcanzadas

Clave: `PK=GYM#gym#ADMIN#kind`, `SK=OP#operationId`; entity=`gym-admin-evidence-v1`, schemaVersion=1/version=1. kind es una de student.create/student.profile/student.status/schedule.create/schedule.draft. Payload mínimo: kind, operationId, digest, actorId, generation, targetId, versión resultante y timestamp de aceptación backend. No contiene ficha, contacto, credenciales, SID o tokens. Se conserva sin TTL; no hay GC autorizado.

Digest SHA-256 sobre input canónico con claves ordenadas; nombres y título se normalizan según reglas de dominio antes de hash. No incluye now, que puede cambiar entre reintentos. Contactos conservan semántica exacta del validador, no se convierte email arbitrariamente a minúsculas. Digest es evidencia interna sensible a control de acceso: no una firma, identidad o autorización; no se publica ni registra en logs.

1. Adquirir snapshot de autoridad + evidencia. Si existe, validar codec/contexto/digest/actor/generación; devolver metadata replayed=true sin nueva mutación.
2. Si no existe, leer entidad mediante repositorio, aplicar dominio y escribir entidad **más evidencia única** en un solo commit con las seis condiciones de seguridad.
3. Dos comandos idénticos concurrentes: uno publica; el otro relee evidencia bajo autoridad vigente y concilia como replay. Distinto contenido para misma clave produce IDEMPOTENCY_CONFLICT. Distintas claves que compiten por identidad/versión no eluden CAS.
4. Clave se aísla por gym y kind; la misma cadena en otras operaciones/gimnasios es independiente. Dentro del mismo scope queda ligada también al actor/target. No reutilizar una clave de otro actor o generación para ejecutar una nueva intención.
5. Error de transporte incierto devuelve UNCERTAIN; nunca se asume fracaso. Repetir **la misma** operación permite conciliar un commit aplicado aunque se perdiera su respuesta. Si el original sigue pendiente, los puts únicos/CAS impiden dos aceptaciones de esa clave. No ejecutar efectos externos sobre una ausencia momentánea ni cambiar clave para sortear incertidumbre.

Una sola fila sirve como recibo y auditoría mínima durable de mutaciones aceptadas. Su escritura es única/condicional en los caminos de esta fachada, pero **no** almacenamiento WORM ni protección contra administrador/restore comprometido. Una colisión/invalidación transaccional no deja entidad sin evidencia ni evidencia sin entidad. No se auditan persistentemente lecturas/rechazos en este incremento. No hay pipeline de auditoría, exportación, outbox o mensajes externos. Acceder directamente al repositorio004B fuera de esta fachada no genera este recibo y no se afirma lo contrario.

El punto de composición es para **una mutación de entidad por comando**, no una unidad de trabajo general con varias llamadas independientes. Sustituciones/batches futuros necesitan diseño compuesto explícito; no reutilizar execute como si deshiciera un primer commit al fallar una segunda llamada. Restore/limpieza de evidencia requiere conservar las condiciones antirreplay y control de generación de2K–2P; sin autoridad preservada, una copia antigua puede perder historia.

## 6. Errores sin HTTP

AdministrativeError publica código y mensaje fijo. No adjunta causa, input, payload o error SDK. Catálogo: INVALID_INPUT, FORBIDDEN, NOT_FOUND, DUPLICATE, VERSION_CONFLICT, INVALID_TRANSITION, AUTHORIZATION_REVOKED, TRANSACTION_CONFLICT, PERSISTENCE_ERROR, UNCERTAIN e IDEMPOTENCY_CONFLICT. Se reutilizan GymDomainError y códigos seguros del adaptador al mapearlos; no códigos HTTP.

Entrada inválida incluye horario/fecha/contacto/filtro/cursor; estado incompatible mapea INVALID_TRANSITION. Fallo condicional genérico conserva TRANSACTION_CONFLICT si no puede atribuirse a una versión o duplicado ya observado. Autoridad revocada identificada al ejecutar/conciliar comando produce AUTHORIZATION_REVOKED; una denegación de lectura o de capacidad previa puede permanecer FORBIDDEN, sin inferir una causa inexistente. Corrupción/indisponibilidad se cierra como PERSISTENCE_ERROR; no se presenta como entidad ausente o permiso concedido.

## 7. Operaciones DynamoDB aproximadas

Sin llamada a AWS remoto ni nueva cotización. Se cuentan llamadas/ítems, no unidades facturadas garantizadas. Sea S(n) un snapshot existente:2 Get de epoch/recibo +1 Get de control +1 TransactGet de6+n filas. Apertura verifica esquema/TTL existentes; reutilizar conexión, no atribuir esos checks a cada comando.

| Caso exitoso habitual | Lecturas | Commit y acciones |
|---|---|---|
| Alta alumno sin enlace | S(1) recibo +S(1) consulta entidad +S(1) createUnique | 1 TransactWrite:6 condiciones +1 Student +1 evidencia =8 acciones |
| Perfil o estado | S(1) recibo +S(1) get +S(1) replace | Igual8 acciones |
| Crear draft | S(1) recibo +S(1) get +S(1) createUnique | Igual8 acciones; sin asignación/ocurrencia |
| Editar draft | S(1) recibo +S(1) get +S(1) replace | Igual8 acciones; sin asignación por estar draft |
| Replay confirmado | S(1) recibo | Cero writes |
| Consulta individual | S(1) | Cero writes |
| Listado, n≤20 |1 Query fuerte +S(n) canónicos | Cero writes; filtro puede reducir salida |

Una mutación habitual usa9 Get fuertes +3 TransactGet de7 ítems, y un TransactWrite de8 acciones. Son51 RRU teóricas para esas lecturas si Get≤4KB y cada lectura transaccional ocupa≤4KB, **antes** de lectura de condiciones/conflictos y demás variaciones. Dos puts transaccionales≤1KB equivalen teóricamente a4 WRU; medir bytes/consumed capacity antes de presupuestar. Snapshot/condiciones adicionales o registros grandes aumentan unidades. Conciliar un conflicto agrega S(1); no se repite automáticamente una escritura incierta.

Evidencias no llevan claves GSI/TTL. Stock crece por comando aceptado, no por replay. Mantener retención segura y medir tamaño/índices; no TTL por ahorro. El modelo económico004C-0 (6.34/12.01/22.89USD +U) sigue condicionado y no se recalcula como factura aquí: sus promedios de lectura deben revisarse con esta composición. No se alteran garantías para cumplir20USD.

## 8. Validación ejecutada

Runtime Node24 local. `npm run typecheck`, `npm test`, `npm run build` y tipado adicional estricto de ambos archivos nuevos de pruebas aprobados. Unitarias/simulación **269/269**:257 previas +12 nuevas. Integraciones de aplicación **29/29**, integración gym previa37/37 y suites anteriores100/100: **166/166 integraciones** en total. Script nuevo: `npm run test:integration:application:local`.

| Requisito | Evidencia en pruebas nuevas |
|---|---|
| Alta y mínimo privilegio | ADMIN admitido; otros tres roles y grants insuficientes denegados; DTO mínimo |
| Identidad/paginación/gym | Carrera de IDs entre clientes independientes, páginas ordenadas, filtros soportados, gym ajeno rechazado |
| Perfil/versiones | Datos existentes editables; metadata/link/campos personales nuevos rechazados; carrera CAS y versión obsoleta sin recibo |
| Estados/histórico | Transiciones permitidas; archived terminal; creación/join preservados; programación activa y su ocurrencia intactas |
| Drafts | Fecha/hora/zona/cupo/vigencias inválidos rechazados; creación draft, consultas y carrera de modificación |
| Sin publicación automática | El servicio no expone activación/generación; listar ocurrencias después de createDraft devuelve cero |
| Revocación/epoch | Pausa antes del commit real, revocación/bloqueo por otro cliente y verificación de ausencia de entidad/evidencia; expiración y replay revocado |
| Idempotencia | Claves equivalentes normalizadas, incompatibles, scopes, dos comandos idénticos simultáneos y replay de versión histórica sin reescritura |
| Atomicidad/incertidumbre | Colisión real de recibo cancela entidad; respuesta perdida después de DB aplicada se concilia sin repetir mutación |
| Seguridad de entrada/errores | Getters/ciclos/prototipos rechazados sin ejecución; errores nativos sin detalles/HTTP; campos inmutables denegados |

Concurrencia real mediante clientes independientes DynamoDB Local. La intercepción de transporte solo ordena la ventana de carrera o pierde una respuesta después del commit; no sustituye transacciones por simulaciones. Se comprueba estado persistido y se limpian/verifican ausentes solo claves propias sintéticas. El fixture de histórico prepara una programación activa/ocurrencia mediante utilidades004B existentes **solo para probar rechazo/preservación**; no funcionalidad nueva de aplicación ni generación automática.

## 9. Límites y siguiente etapa

No login, bootstrap ADMIN, invitaciones, HTTP/BFF, frontend, salas, permisos COACH, activación/publicación, generación operativa, asignación/sustitución, reservas, pagos, membresías, notificaciones o recursos AWS. Ninguna tabla/índice/configuración/TTL creado o modificado; únicamente filas de fixture en tablas existentes. Sin paquetes nuevos, Docker, LCM o acciones de control de versiones.

Pendientes productivos: fuente autoritativa/versionada de roles y usuarios objetivo, contexto autenticado/HTTPS/custodia, política aprobada de cupos/espacios, retención/privacidad, recuperación de negocio+evidencia con control preservado, consultas de auditoría autorizadas, medición de costo/tamaño y pruebas AWS de IAM/PITR/disponibilidad. El límite local de25 acciones permanece;8 actuales dejan margen, no autorización para sumar nuevos efectos arbitrarios.

Recomendación NP-004C-2: acordar el siguiente caso administrativo y su autoridad/versionado/composición; diseñar consultas de auditoría y ciclo de vida de evidencia, y luego política de recurso físico si se avanza a publicar/generar clases. No conectar estos servicios a usuarios reales ni ampliar clases operativas hasta resolver sus bloqueantes; conservar implementación incremental y pruebas locales.
