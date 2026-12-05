# NP-004C-2 — Ciclo de vida de evidencia y recuperación preliminar

Fecha: 2026-11-30. Análisis de los registros existentes C1/C2, no implementación de purgas, TTL, backups o recuperación. La referencia de garantías es aceptación/fencing 2K–2P y persistencia004B/C1. No se cambia el formato de evidencia ni se inventan plazos legales.

## 1. Conceptos que no deben confundirse

| Concepto | Registro actual y finalidad | Dependencias |
|---|---|---|
| Recibo de idempotencia | gym-admin-evidence-v1, clave gym/kind/op, digest/contexto/resultado mínimo | Impide reutilizar clave para otra intención y permite conciliar resultado histórico |
| Evidencia de auditoría | **La misma fila** de recibo identifica actor, acción, target, versión y fecha aceptados | Su vida puede superar ventana de retry; no incluye before/after completos, rechazos o lecturas |
| Concurrencia de entidad | Versión/CAS de canónico y copias de acceso | No equivale a un log ni a permiso; debe mantenerse coherente con bucket/edges |
| Exclusión de intervalos | gym-intervals-v1 por vínculo administrativo o profesor/día de clases | Vacío con versión sigue evitando ABA; no eliminarlo por estar vacío |
| Autorización | Control/epoch/recibo exacto, sesión y guards de usuario/familia/sesión | Deben ser actuales y condicionar el commit; recibo administrativo no concede permisos |
| Revocación de vínculo | CoachAssignment.status=revoked + versión; intervalo retirado en el mismo commit | Conserva vínculo/histórico, no desactiva usuario ni cambia rol global |
| Revocación de acceso | Guards/autoridad user/family/session y epoch | No se sustituye con borrar asignación o cookie; debe preservar frescura frente a restore |

No hay nueva tabla para separar conceptos ni necesidad inmediata de duplicar recibo y evento. Compartir fila hoy simplifica atomicidad, pero obliga a conservarla mientras cualquiera de sus funciones siga siendo necesaria. Si un futuro consumidor exige otra retención/esquema, diseñar migración/aprobación expresa; no añadirle TTL unilateralmente.

## 2. Estado, claves e idempotencia

El recibo se crea únicamente con ausencia, en el mismo commit de entidad/edges/bucket y seguridad. No hay estados pending o receipt reservada que prometan un efecto posterior; la fila visible prueba una aceptación histórica de esta fachada. El camino de aplicación no actualiza/borra esa evidencia. Esto no es WORM ni resistencia a un administrador o backup antiguo.

Clave gym+kind+operationId, ligada a digest/actor/target/generación. No reciclar claves. Repetición equivalente con autorización actual devuelve metadata, aunque entidad tenga revisiones posteriores; nunca reproduce secretos, correos o efectos externos. Una generación antigua o actor distinto no se adapta para reabrir intención vieja. El recibo no sustituye nueva consulta de entidad ni un grant fresco.

Transporte incierto: conservar op/input normalizado, consultar por mismo camino protegido y conciliar. Ausencia momentánea no demuestra que el write original no vaya a llegar; condición única/CAS cerca ambos. No usar nueva clave ni ejecutar efecto externo para sortear incertidumbre. Una fila corrupta o contexto incompatible se rechaza, sin publicar su contenido en error.

## 3. Política preliminar de conservación

| Categoría | Propuesta conservadora actual | Condición previa a una futura eliminación |
|---|---|---|
| Recibo/auditoría administrativa | Sin TTL ni purga | Resolver conjuntamente retry, writers tardíos, dependencias, auditoría/restore y obligaciones legales |
| Asignación revocada/vencida | Conservar canónico y referencias/ventana; revocación lógica | No borrar identidad para permitir recreación/replay; antes cerrar dependencias e histórico autorizado |
| Asignación activa | Conservar mientras pueda gobernar operaciones | Expiración temporal no equivale a revocación o borrado seguro |
| Edges | Mantener coherentes con canónico en cada transición | Solo reconstrucción/borrado con escritores cercados y equivalencia demostrada |
| Bucket vacío de concurrencia | Mantener versión/tombstone | Ausencia podría reiniciar CAS; necesitar retiro verificable del ámbito y límites de writes tardíos |
| Guards/control actuales | Conservar ancla no retrocedible y revocaciones necesarias | Ninguna credencial/contexto viejo aceptable; nunca borrar/recrear control para reiniciar contador |
| Logs operativos | Minimizar y separar de auditoría durable | Plazo de operaciones/privacidad aprobado; logs nunca reemplazan un recibo/fence |

Elegibilidad futura: terminal confirmado + dependientes cerrados + cota demostrada de credenciales/reintentos/writers/red/restore y plazo de auditoría, o generación irreversiblemente retirada que haga imposible toda aceptación antigua conservando evidencia obligatoria. Si la cota no es conocida, no sustituirla por24h/30d arbitrarios. Sin esa prueba, no eliminar.

Jurisdicción y obligaciones del gimnasio pendientes: zona horaria no acredita régimen legal. No se eligen períodos financieros/legales en esta tarea. C2 tampoco crea datos financieros. Una política de backup debe incluir el efecto de retención/anónimos en copias, sin asumir borrado inmediato.

## 4. Datos personales y anonimización

Payload tiene actorId y targetId, no nombre/contacto/sub/tokens ni ficha completa. IDs opacos siguen pudiendo ser datos personales por correlación. Digest puede corresponder a entradas de baja entropía y **no prueba anonimización**; restringir acceso y no exponerlo en errores/logs/DTO públicos. Clasificación y retención requieren responsable de tratamiento.

Cambiar actorId/targetId/digest dentro de recibo vivo rompe su binding de idempotencia y reconstrucción. No anonimizarlo in-place sin protocolo aprobado. Posible diseño posterior: retirar irreversiblemente un ámbito, conservar guard antirreplay mínimo y exportar proyección auditada minimizada; requiere prueba y aprobación de esquema/retención. No se implementa aquí.

La auditoría actual permite identificar acción/actor/revisión aceptada, no reconstruir todos los valores anteriores de perfil ni demostrar acceso a cada dato. No afirmar contabilidad completa, integridad WORM, cadena criptográfica o cumplimiento normativo. Tampoco convertir una vista temporal effective en prueba de autorización histórica.

## 5. Matriz de fallos/restauraciones

| Situación | Comportamiento/limitación actual | Recuperación necesaria antes de producción |
|---|---|---|
| Entidad existe, recibo ausente | Nuevo create ve DUPLICATE; repeat de update con predecesor viejo normalmente VERSION_CONFLICT; no se inventa evidencia retroactiva | Bloquear/revisar operación original; no atribuir actor/digest por coincidencia del estado actual |
| Recibo existe, entidad con versión posterior | Caso normal: replay devuelve metadata histórica, no revierte entidad | Consulta separada del estado actual; preservar cadena de aceptaciones |
| Recibo existe, entidad falta o versión menor que la aceptada | Replay actual puede devolver metadata del recibo: **no comprueba existencia/coherencia actual de entidad** | Detectar restore parcial bajo bloqueo, conciliar; no anunciar recurso actual recuperado por leer recibo |
| Entidad/edges/bucket restaurados a puntos distintos | CAS/decodificación detectan algunos conflictos/corrupciones, no prueban coherencia global | Reconciliar todas las referencias y exclusiones bajo bloqueo; no usar un edge/GSI como autoridad de verdad |
| Asignación revocada reaparece active | Si se restaura negocio sin protocolo/control nuevo, el módulo por sí solo no demuestra rechazo de esa responsabilidad antigua | Preservar control más reciente, G++, invalidar contextos, reconstruir revocaciones desde evidencia fiable; sin fuente, negar permisos conservadoramente |
| Recibo corrupto o clave con otro digest/actor | PERSISTENCE_ERROR o IDEMPOTENCY_CONFLICT; no sobrescribe ni rellena campos | Aislar incidente y conservar evidencia; no borrar clave para reintentar |
| Recibo y entidad se restauran juntos a copia antigua | Pueden ser coherentes pero obsoletos; una firma/MAC válida no demuestra frescura | Control fuera de ese restore y retiro de contextos anteriores; no basta validar codecs |
| También retrocede control/epoch/revocaciones | Se pierde el ancla que detecta retroceso; dos tablas no acreditan independencia | Fuente externa/administración de recuperación independiente o bootstrap de namespace nuevo bloqueado; no promesa de recuperación automática |
| Writer preparado con asignación anterior | Cambio/revocación de fila gana antes del commit → ConditionCheck falla | Mantener esa condición en todo camino dependiente; caches o check previo solos no bastan |
| Revocación posterior a commit dependiente | No deshace resultado ya aceptado | Acciones compensatorias administrativas explícitas cuando se definan; no cancelar ni modificar roles implícitamente |

Estas son delimitaciones del comportamiento y del diseño, **no** un simulacro de restauración coherente ejecutado en C2. Las pruebas locales confirman carreras/CAS/atomicidad/resultado perdido; no PITR/IAM ni recuperación AWS.

## 6. Runbook preliminar y requisitos futuros

1. Cerrar aceptación en control preservado; cercar Lambdas/workers/colas y requests preparados. Registrar incidente sin secretos. Conservar evidencia/versión y referencias de tablas/manifest.
2. Seleccionar puntos de recuperación y dependencias de negocio/auth/evidencia. Un timestamp común no acredita snapshot global entre tablas; no asumir propagación completa de backups/índices.
3. Restaurar en un ámbito aislado con control actual protegido, avanzar generación y retirar contextos previos. No cambiar G de una sesión o recibo antiguo para declararlo vigente.
4. Verificar entidad/versión, gym/usuario/target, canónico+edges, ventanas administrativas, buckets/tombstones y capacidad/estados de recursos existentes; contrastar recibos con revisiones, sin exigir igualdad de versión con todo recibo histórico.
5. Conciliar incertidumbre y revocaciones: presencia de recibo es aceptación pasada, no estado actual ni permiso. Ausencia no autoriza backfill o repetición externa. Identificar escritores tardíos antes de cualquier reconstrucción de buckets.
6. Si no se puede establecer autoridad de rol/revocación vigente, denegar operaciones afectadas hasta revisión administrada. Si control también perdió confianza, recuperación independiente/namespace nuevo; no reabrir solo porque los codecs pasan.
7. Probar replay de claves antiguas, asignación revocada, contextos capturados, operaciones tardías, estados parciales y nuevos contextos. Solo reabrir tras validación y autorización de recuperación; exigir reautenticación cuando proceda.

Antes de producción: consultas ADMIN de evidencia con minimización/autorización, detector/diagnóstico de incoherencias, protocolo aprobado de reparación (no automático por falta de fila), fuente durable de roles/epochs/revocaciones, permisos de restore separados, simulacro medido RPO/RTO, retención/jurisdicción/anonimización aprobadas y medición de stock/costo. Ninguna de estas dependencias se declara resuelta por conservar filas sin TTL.
