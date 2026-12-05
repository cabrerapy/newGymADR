# NP-004B — Persistencia transaccional del dominio de gimnasio

Fecha: 2026-11-30. Alcance exclusivamente local y sintético. Implementa los cuatro puertos de NP-004A; no conecta rutas HTTP, frontend, login ni reservas.

## Implementación y acceso

`backend/src/persistence/gym-local` contiene `database.ts` (adaptador acotado), `codec.ts` (formato y condiciones), `context.ts` (autorización/fencing), `intervals.ts` (exclusión temporal), `store.ts` (lectura/paginación/commit) y `repositories.ts` (cuatro repositorios). `connectGymRepositories` exige contexto backend y comprueba las tablas existentes sin inicializarlas.

Endpoint fijo `http://127.0.0.1:8001`, credenciales SDK locales, un intento de transporte y middleware que rechaza destinos remotos. Solo acepta gimnasio, namespace y referencia de sesión `synthetic-*`. No es un adaptador productivo ni una fuente de identidad. Reutiliza SDK v3 instalado, sin paquetes nuevos.

La tabla existente `adr-cross-main` mantiene PK/SK, sus dos GSI y TTL `expiresAt` sin cambios. Los registros nuevos no tienen TTL ni claves de GSI: se consultan particiones base con consistencia fuerte. Las tablas existentes de autenticación y epoch solo se leen o se incluyen en condiciones; el adaptador de dominio no las modifica. Las pruebas reutilizan fixtures de seguridad anteriores para preparar y limpiar únicamente sus propias filas sintéticas.

| Registro | PK | SK |
|---|---|---|
| Entidad canónica | `GYM#gym` | `STUDENT#id`, `SCHEDULE#id`, `OCCURRENCE#id`, `ASSIGNMENT#id` |
| Enlace opcional de usuario | `GYM#gym` | `STUDENT_USER#user` |
| Ocurrencias por fecha | `GYM#gym#DATE#date` | `CLASS#startsAt#id` |
| Ocurrencias por profesor/fecha | `GYM#gym#COACH#coach#DATE#date` | `CLASS#startsAt#id` |
| Asignaciones por recurso | `GYM#gym#ASSIGN#kind#target` | `COACH#coach#id` |
| Asignaciones por profesor | `GYM#gym#COACH#coach#ASSIGN` | `ASSIGNMENT#id` |
| Exclusión efectiva del profesor | `GYM#gym#COACH_DAY#coach#UTC-date` | `META` |
| Exclusión administrativa por vínculo | `GYM#gym#ASSIGN_FENCE#kind#target#coach` | `META` |

Los edges contienen una copia validada de la entidad. Toda mutación actualiza canónico y edges en la misma transacción; mover fecha/profesor elimina los edges anteriores condicionalmente. No hay scan ni dependencia de visibilidad eventual de un GSI.

Codecs explícitos: exactamente PK, SK, entity, schemaVersion=1, version y payload JSON canónico. Validan identidad, gimnasio, esquema, versión y reglas de NP-004A; rechazan atributos desconocidos, corrupción y desajustes. Máximo local de payload 65.536 caracteres. Los errores de persistencia tienen código seguro y mensaje fijo; no se registra payload, identidad, contacto ni error de transporte original.

## Exclusión y CAS

Las escrituras de entidades usan ausencia para crear y comparación de todos los atributos observados para reemplazar. `next.version = expectedVersion + 1`; no hay upsert. Un alumno puede tener un enlace ApplicationUser activo STUDENT del mismo gimnasio: canónico y enlace único se escriben juntos. Correo/teléfono no adquieren unicidad.

Cada profesor tiene un registro de intervalos por día **UTC**. Una clase scheduled agrega su intervalo semiabierto `[startsAt, endsAt)` a todos los días afectados: como máximo dos con las duraciones admitidas. Se verifica ausencia de solapamiento y se escribe por CAS el registro de intervalos dentro del MISMO `TransactWriteItems` que la clase y sus edges. Dos clientes que observaron la misma versión no pueden publicar intervalos incompatibles. Intervalos adyacentes son válidos. Reprogramación elimina/agrega intervalos en una transacción; cancelación/finalización los retira conservando la entidad y su contador.

Los registros vacíos conservan versión; no se borran ni tienen TTL para evitar ABA. Límite explícito de 64 intervalos por registro: alcanzar el límite rechaza la operación. No existe limpieza automática. Esta estrategia evita un bloqueo global, pero actualizaciones distintas del mismo profesor/día pueden competir y recibir conflicto aunque finalmente resultaran compatibles.

Las asignaciones administrativas usan un registro separado por profesor + tipo/id de recurso. Impide duplicar ventanas incompatibles para ese vínculo, sin convertir toda la vigencia administrativa en ocupación efectiva del profesor. Asignaciones a recursos distintos pueden coexistir. Una clase exige asignación activa que cubra todo el intervalo, y su fila canónica se condiciona en el commit: una revocación concurrente confirmada impide publicar la clase.

Para una ocurrencia manual inicialmente inexistente, `createWithAssignment` agrega clase y asignación en una sola transacción. Resuelve el ciclo de dependencias sin crear recursos provisionales. La generación recurrente exige programación activa/versionada y usa el ID determinista de NP-004A. Cambios posteriores de programación no reescriben snapshots de ocurrencias.

La capacidad está validada contra allocatedCount y el reemplazo condiciona versión, estado, contador e inicio observados mediante la comparación completa del registro. Una actualización concurrente del contador invalida la reducción ya preparada. No se permite modificar allocatedCount mediante estos repositorios ni se implementan reservas. Las pruebas que preparan un contador distinto usan exclusivamente escritura de fixture, no una API de producto.

Alumnos: reemplazo limitado a transiciones de estado existentes. Asignaciones: revocación; cambiar vínculo/vigencia requiere un nuevo ID y cumplir exclusión. Ocurrencias: cambios futuros y transiciones existentes; las finalizadas permanecen inmutables. No se inventan operaciones de edición/importación ausentes en NP-004A.

## Seguridad y punto de aceptación

Se reutiliza `authorize` y las capacidades ADMIN existentes. El adaptador es una fachada administrativa: exige ámbito gym y ADMIN también para sus lecturas. No amplía privilegios COACH; la lectura delegada assigned todavía requiere un adaptador específico que aplique recurso y vigencia.

Cada lectura protegida incluye un snapshot transaccional de la fila de negocio canónica y seis filas de seguridad: epoch actual, recibo exacto de epoch, guards user/family/session y sesión schema-1. Valida serving, generación, revisión, versiones, referencias, estado y plazos. Ausencia/corrupción/indisponibilidad niega acceso.

Cada escritura incluye las SEIS condiciones de seguridad en el mismo commit que los cambios de negocio y sus exclusiones. No basta el check previo. Revocación o bloqueo de epoch que gana antes del commit cancela todos sus efectos. No se condiciona el intento OIDC ya consumido: una operación de negocio usa sesión, no consume ni acepta otro login. Se reevalúan plazos inmediatamente antes de enviar; DynamoDB compara la fecha de sesión contra el tiempo capturado del backend. Esto no demuestra una comparación contra el reloj del servidor al instante físico de commit después de un retraso de red.

El contexto actor y `resolveUser` son fuentes confiables provistas por backend, aquí exclusivamente fixtures. No aceptan datos de HTTP ni crean autenticación. No existe todavía un repositorio productivo de ApplicationUser que permita condicionar atómicamente cambios de rol/estado del profesor o del alumno enlazado. El fence demostrado cubre revocaciones de la sesión/usuario/familia actuante y epoch; la frescura concurrente de roles del usuario objetivo sigue condicionada a esa futura fuente autoritativa. No presentar este adaptador como autorización productiva completa.

Atomicidad demostrada en una sola instancia local de DynamoDB. Un traslado a AWS requerirá recursos compatibles en la misma cuenta/región y aprobación de IAM, recuperación y custodia. Restaurar también la autoridad puede perder historia, como muestran los contraejemplos de 2P. Restaurar negocio sin reconstruir sus registros de exclusión invalida las garantías: requiere bloqueo, recuperación coherente, avance de generación y reautenticación; ese runbook operativo no se implementa aquí.

## Consultas, reintentos y límites

Páginas de 1–20 elementos con Query fuerte; se releen los canónicos junto con seguridad mediante TransactGet. Un edge cuya versión cambió durante descubrimiento se omite; no se devuelve como autoritativo. No se garantiza snapshot entre páginas durante mutaciones concurrentes. Los filtros estado/día/disponibilidad/vigencia se aplican después del límite: puede existir página vacía con nextCursor y debe continuarse. La consulta available es indicativa de capacidad/estado/fecha, no una reserva ni una nueva validación de asignación activa.

Cursor base64url con versión, partición, sort key y ámbito de consulta/filtro. Se valida formato, tamaño y coincidencia de gimnasio/patrón/filtro. Es navegación sin firma, no una concesión de autorización; editar su posición no evita el control backend.

Conflicto condicional: `CONFLICT` o código de dominio seguro; el llamador relee y recalcula, sin reintentos ciegos. No hay retries SDK automáticos. Respuesta de escritura incierta: `UNCERTAIN`; releer y comparar el resultado completo. Repetir una creación idéntica o un reemplazo idéntico ya aplicado devuelve metadata validada, sin escribir ni repetir efectos; el reemplazo debe conservar expectedVersion predecesora. Un ID con otro contenido/versión no se reconcilia como éxito. No existe recibo de operación nuevo ni se autoriza reutilizar el resultado como sesión/grant. Si el transporte o un commit antiguo sigue pendiente, no interpretar ausencia temporal como rechazo definitivo; no ejecutar efectos externos y seguir conciliación. No hay pagos, mensajes ni efectos externos que puedan duplicarse.

Límites conservadores locales: 25 acciones y 262.144 caracteres serializados por transacción; 32 lecturas transaccionales; payload de entidad 65.536 caracteres; 64 intervalos por registro. No se trocea una escritura para eludir el límite. Son límites del adaptador, no afirmaciones sobre máximos del servicio AWS. Los payloads actuales son pequeños; antes de producción debe dimensionarse por bytes UTF-8/unidades facturadas.

| Operación | Escrituras de negocio habituales | Condiciones adicionales |
|---|---|---|
| Alumno | 1 canónico, +1 enlace opcional | 6 de seguridad |
| Programación | 1 canónico | 6 de seguridad, +1 asignación si activa |
| Asignación | 3 copias +1 registro de intervalos | 6 de seguridad, +1 recurso al crear |
| Ocurrencia generada | 3 copias +1–2 registros de intervalos | 6 de seguridad + asignación + programación |
| Reprogramación | hasta 5 puts/deletes de canónico/edges + hasta 4 registros de intervalos | 6 de seguridad + asignación |

La apertura comprueba esquema/TTL existentes; por operación un snapshot consulta epoch y recibo mediante dos Get, relee el control con Get y ejecuta TransactGet de 6 + N filas. Hay lecturas extra de dependencias y registros de intervalos; una página agrega Query. No se ha optimizado con caché porque comprometería la autoridad. Una transacción incluye lecturas condicionales, además de las escrituras: el número de llamadas no equivale a unidades facturadas. Particiones potencialmente calientes: gym canónico, profesor/día y guards/control compartidos. No hay estimación monetaria productiva sin carga, región, tamaños, tarifas y retención verificadas; objetivo AWS US$20/mes sigue pendiente, sin consumo AWS remoto en esta tarea.

## Matriz de evidencia local

Pruebas: `gym-persistence.test.ts`, `gym-persistence.integration.ts`, `gym-persistence-cases.integration.ts`; helper `gym-persistence-fixtures.ts` con dos clientes independientes. Se eliminan y comprueban ausentes solo claves propias al terminar cada caso.

| Invariante | Evidencia |
|---|---|
| Cuatro entidades/serialización | roundtrip en clientes distintos y comparación del codec |
| Datos inválidos | payload persistido corrupto; esquema/versión/atributos extra |
| Identidad/link | carreras reales mismo ID y mismo usuario; comprobación de filas ganadoras |
| Versión/estado | carreras de alumno, programación, capacidad y asignación; versión obsoleta/estado inválido |
| Solapamientos | dos creaciones independientes concurrentes; un canónico y un intervalo; profesores distintos simultáneos; adyacencia |
| Capacidad | count=8 rechaza capacidad=7; cambios de count entre validación/commit; canónico final intacto |
| Vigencia/asignación | vencimiento antes de clase, revocación anterior y carrera revocación/commit |
| Aislamiento/autorización | otro gimnasio, COACH sin capacidad; revocaciones user/family/session y bloqueo epoch después de preparar |
| Histórico | programación no altera ocurrencia; canceladas/completadas no se editan; completar después del fin |
| Fechas | Asuncion↔UTC y clase cruzando medianoche UTC en dos registros de exclusión |
| Atomicidad | colisión real en edge cancela canónico, otro edge e intervalos |
| Incertidumbre/idempotencia | respuesta aplicada perdida y reconciliación idéntica; predecesor incorrecto rechazado |
| Paginación | recorrido completo, filtros con página vacía, cursor de otro ámbito rechazado y movimiento de edges |

Las carreras usan Promise.allSettled y clientes independientes reales. Los casos de ventana crítica solo interceptan el momento de envío para ordenar dos escrituras que efectivamente ejecuta DynamoDB Local; no sustituyen su CAS/transacción por mocks. Se comprueba resultado y estado persistido. El caso de respuesta perdida inyecta error después de la escritura real.

Comandos desde backend: `npm run typecheck`, `npm test`, `npm run build`, `npm run test:integration:gym:local`. Regresión: scripts existentes de sesiones, OIDC, preauth, finalización, epoch y aceptación. No ejecutar inicializador de tablas como requisito de esta suite.

Resultados ejecutados el 2026-11-30: **257/257** pruebas unitarias/simulación (246 anteriores +11 nuevas), **37/37** integraciones nuevas de dominio y **100/100** integraciones previas (sesiones16, OIDC18, preauth14, finalización17, epoch12, aceptación23). Typecheck, build y tipado estricto adicional de los cuatro archivos nuevos de pruebas aprobados. Las pruebas anteriores usan sus fixtures originales; las de dominio comprueban ausencia de sus claves propias durante limpieza. Total de integración actual: **137/137**. No se ejecuta el inicializador ni se modifica esquema/TTL/índices.

## Decisiones provisionales y siguientes pasos

NP-004A no modela salas/equipamiento mediante resourceId físico. Recursos aquí son programaciones/ocurrencias distintas: profesores distintos permiten simultaneidad; el mismo profesor mantiene exclusión transversal. Política explícita admitida `conflictScope: coach`. Salas compartidas, múltiples profesores, capacidades/políticas reales, privacidad y retención necesitan definición antes de ampliar el modelo.

DynamoDB Local no demuestra IAM, aislamiento administrativo, backups/PITR, TTL en AWS, disponibilidad, latencias, facturación, throttling ni comportamiento de red productivo. No hay nuevo recurso AWS, índice, tabla, infraestructura desplegable o garantía de recuperación independiente.

Siguiente etapa recomendada: decidir autoridad persistente de ApplicationUser/roles y protocolo de revocación, acceso COACH por recurso, política de salas/capacidad y recuperación de negocio; después diseñar una fachada de casos de uso para los repositorios. Mantener reservas/membresías/pagos y autenticación operativa fuera de este incremento.
