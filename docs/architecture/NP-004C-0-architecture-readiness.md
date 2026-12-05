# NP-004C-0 — Preparación arquitectónica de servicios de aplicación

Fecha: 2026-11-30. Estado: análisis y propuestas; ninguna decisión del propietario se presume aprobada. Solo documentación ADR Cross. Complemento económico: [estimación AWS](NP-004C-0-aws-cost-estimation.md).

## 1. Diagnóstico y evidencia

Revisados PROJECT_STATUS, NP-004A/B, ADR-COST-001/NP-001.2, contratos de identidad/repositorios, autorización/capacidades, dominio gym, persistencia gym-local, control/aceptación 2N/2P y decisiones de custodia, fencing, recuperación y retención 2K–2O. Evidencia local: `backend/src/domain/gym`, `backend/src/persistence/gym-local`, `authorization/authorize.ts`, `authorization/role-capabilities.ts`, `contracts/identity.ts`, `epoch-local`, `operational-security/epoch.ts`, `acceptance-local` y `infrastructure/dynamodb-local.ts`.

NP-004B tiene cuatro puertos implementados, CAS, codecs, edges y exclusión transaccional por profesor/día. Referencia ya ejecutada en 004B: 257 unitarias y 137 integraciones (37 nuevas +100 anteriores), typecheck/build aprobados. Esta etapa no repite pruebas ejecutables, no escribe datos ni declara nuevas garantías demostradas.

| Hallazgo | Consecuencia y decisión propuesta |
|---|---|
| ApplicationUser contiene roles/estado/gym/sub pero no versión persistente ni repositorio autoritativo | Fuente de usuarios y condiciones de autorización pendientes; no confiar en un objeto tipado o token todavía válido |
| gym-local recibe actor y resolveUser confiables de fixtures; guards B no prueban roles actuales del profesor objetivo | Preservar el fence existente; añadir posteriormente autoridad versionada del actor/objetivos en el mismo commit, sin duplicar usuarios |
| authorize verifica rol/capacidad/gym pero assigned depende de assignedCoachIds recibido | Construir ese contexto desde asignaciones canónicas verificadas; nunca desde cliente o GSI |
| 004B es administrativo; lectura COACH assigned del dominio puro aún no tiene fachada persistente | No dar acceso gym-wide al profesor para reutilizar listByGym |
| Recurso actual es schedule/occurrence, no sala | Distintos profesores simultáneos no demuestran compatibilidad de espacio físico |
| DomainPolicy acepta coach/gym; gym-local solo implementa coach | Una política exclusiva de espacio no se activa mediante cambiar un flag: requiere futura exclusión persistente de recurso |
| Student.replace solo cambia estado | Edición de nombre/contacto/enlace es ampliación contractual futura; no usar raw Put ni fingir que ya existe |
| Asignación solo crea/revoca; sustitución necesita varias entidades | Dos llamadas independientes no constituyen sustitución atómica |
| Igualdad de resultado ofrece retry de estado, sin recibo duradero de caso de uso | Auditoría y operaciones compuestas necesitan identidad/digest/resultado y reconciliación explícitos |
| listAvailable es una proyección; no valida de nuevo profesor activo/asignación ni reserva cupo | No usar como autorización de reserva o promesa de disponibilidad |
| Buckets conservan tombstones y límite 64; no GC | Definir elegibilidad antes de limpiar; falta de capacidad del bucket es error explícito |
| Diseños antiguos single-table/JWT/hosting no describen toda la arquitectura actual | Preservar decisiones posteriores: BFF y auth/control separados; baseline hosting S3+CloudFront; Amplify es alternativa económica, no migración aprobada |

No se rediseñan codecs/CAS/intervalos ya correctos. Las carencias identificadas son ampliaciones concretas para casos de uso o producción.

## 2. Autoridad de identidad, permisos y revocación

Recomendación: Cognito acredita identidad; DynamoDB controla estado operativo, pertenencia y roles. La política de capacidades permanece en backend versionado: no guardar listas de grants editables en token, usuario y sesión como tres autoridades. COMMUNITY_MANAGER no es ADMIN; público no es un quinto rol autenticado.

| Atributo | Fuente de verdad propuesta | Copias y reglas |
|---|---|---|
| issuer + sub, autenticación, MFA y estado del proveedor | Cognito validado por BFF | Identificador compuesto por issuer/sub; no email como clave de identidad |
| ID interno y vínculo Cognito | Mapeo persistente único de ApplicationUser | Aprovisionamiento controlado; no autoenlace por nombre/contacto |
| gym, status, roles y effectiveRole | ApplicationUser autoritativo en DynamoDB dentro del dominio protegido B | Una pertenencia/gym por contexto, conforme al contrato actual; multigym requiere extensión posterior |
| Capacidades y scopes por rol | Política backend vigente, identificada por policyVersion | Derivar grants desde rol efectivo; no unión implícita de todos los roles |
| Vigencia y responsabilidad sobre clase | CoachAssignment + ClassOccurrence canónicas | Mismo gym/coach/target, cobertura completa de clase; acceso vigente al momento de consultar |
| Estado de alumno | Student canónico | No equivale a usuario activo, membresía ni derecho de reserva |
| Epoch global y revocación user/family/session | Control persistente preservado del restore auth/negocio | Una autoridad por dato; versionar/extender guard existente o referenciar usuario, no dos estados divergentes |
| Claves y manifest autorizado | Custodia y control aprobados según 2K–2P | Sin claves en usuario, logs o navegador |

Alternativas: (A) roles en claims/grupos Cognito solamente: descartado para permisos operativos porque quedan obsoletos y no participan en la transacción de negocio; (B) DynamoDB autoridad + política backend: recomendado; (C) IAM/servicio externo para cada decisión: no necesario para MVP y rompe el commit común si se usa como único fence. Cognito puede reflejar información para UX, pero jamás prevalecer sobre DynamoDB.

Flujo futuro: resolver sesión BFF → adquirir snapshot de seguridad/usuario/política/objetivo/recurso → verificar estado, gym, rol efectivo, capacidad y scope → verificar asignación cuando corresponda → publicar con CAS de negocio + condiciones exactas de esas autoridades. Lecturas protegidas usan snapshot transaccional. Operaciones con usuario objetivo, como enlazar alumno o asignar profesor, condicionan también versión/estado/gym/rol del objetivo. El adaptador actual no realiza esta última comprobación transaccional: es requisito de integración futura, no garantía existente.

Aprovisionamiento: invitación o alta administrada, identidad verificada y enlace único al ID interno; usuario inicialmente sin capacidades hasta habilitación autorizada. Primer ADMIN por procedimiento de bootstrap de propietario, auditado, fuera del registro público; prevenir autoelevación y pérdida accidental del último administrador según política por aprobar. Email verificado no basta para reclamar ficha Student. Público solo recibe proyecciones editoriales aprobadas, sin consultar datos de alumnos.

Cambio de rol/estado: transacción que actualiza usuario/version y su autoridad de revocación (o unifica ambos en una fila futura); incrementar userEpoch/policyVersion correspondiente, registrar operación y auditoría. Una escritura preparada con versión anterior falla aunque el JWT aún no expire. Bloquear usuario impide también sesiones nuevas. Concesión de rol no eleva una sesión antigua silenciosamente: exigir contexto nuevo autenticado y limitarlo al rol efectivo elegido. Los tokens de Cognito vigentes pueden seguir siendo válidos criptográficamente; el backend deniega por estado/versión local. Revocación remota complementaria no sustituye el fence.

Cambios de política deben invalidar contextos que la derivaron y quedar condicionados en commit; no basta desplegar una constante sobre Lambdas calientes antiguas. Epoch global se reserva a incidentes/cambios globales; revocación individual usa autoridad de usuario/familia/sesión, evitando reautenticación de todo el gimnasio por cada edición.

Todos los IDs/queries son gym-scoped y el gimnasio proviene del contexto verificado, no del cuerpo HTTP. Ninguna condición entre otra cuenta/región/servicio se presume atómica: conservar autoridades y negocio en un ámbito transaccional DynamoDB aprobado. Administración y restore de control se separan mediante IAM/procedimientos, no por afirmar independencia al tener otra tabla.

## 3. Matriz de permisos y COACH

Esta matriz delimita el siguiente alcance, no elimina capacidades históricas de WOD/asistencia/reservas que no se implementan aquí.

| Perfil/acción | Gimnasio/recurso/asignación | Permiso propuesto |
|---|---|---|
| ADMIN: alumnos | Gym actual + students:create/update/read | Alta, consulta y estados existentes; edición de ficha requiere contrato adicional |
| ADMIN: programación/clase | Gym actual + schedules:manage/classes:manage | Crear/editar/generar/cancelar conforme a estados/versiones; sin modificar terminales |
| ADMIN: profesores | Gym actual + coaches:manage | Asignar/revocar; sustitución solo mediante futuro comando compuesto |
| COACH: clase propia asignada | Gym igual, clases:read assigned, coachUserId coincide, asignación activa cubre clase completa y vigente al consultar | Lectura mínima de la clase; nunca listar todo el gimnasio por defecto |
| COACH: programación | schedules:read assigned + vínculo canónico vigente del recurso | Solo programación asignada; no todos sus alumnos/datos privados |
| COACH: alumno | students:read assigned existe en política, pero falta relación canónica alumno↔clase | Denegar hasta definir roster/relación y campos mínimos; una asignación de profesor sola no vincula alumnos |
| COACH: mover/cancelar clase, capacidad, asignar profesores, alta/estado alumno | No tiene classes:manage/coaches:manage/students:create/update | Denegado; sustitución la solicita a ADMIN |
| COACH: asistencia/WOD/reservas | Capacidades assigned históricas | Fuera de NP-004C inicial; no autorización incidental mediante estas fachadas |
| STUDENT | own para ficha/reservas; schedules:read gym vigente en política | Sin administración. Proyección de horarios no implica acceso a Student/contactos/guards; interfaz futura separada |
| COMMUNITY_MANAGER | approved-public en contenido, galería y actividades | Solo contenido editorial autorizado; no permisos operativos de alumnos/clases/finanzas |
| Público | Proyección publicada y aprobada, sin identidad operativa | Web editorial; cero PII, capacidad interna o acciones privadas |

Profesores en turnos distintos: ventanas semiabiertas y cobertura completa; intervalos adyacentes válidos. Instalación compartida: separar conflicto de profesor y de espacio, no inferir capacidad del lugar. Múltiples asignaciones administrativas: permitidas a targets distintos; las clases efectivas siguen cercadas por profesor/día. Vencida/revocada: ninguna consulta nueva por ese vínculo; acceso histórico no se conserva por defecto y requiere política específica. Clase en el pasado no prorroga automáticamente permisos del profesor.

Sustitución temporal propuesta: ADMIN fija ocurrencia y profesor sustituto, verifica rol/vigencia/recurso/capacidad; futuro comando transaccional crea asignación de ocurrencia, cambia coachUserId y edges/buckets, y retira/cierra el vínculo anterior que corresponda. Una asignación a schedule NO concede acceso a otra ocurrencia con coachUserId distinto. El contrato actual para ocurrencia generada busca asignación schedule: override por ocurrencia requiere ampliación explícita, sin editar todo el schedule ni sus históricos. No dar dos profesores responsables de una clase mientras el modelo contenga un solo coachUserId. Aprobación funcional pendiente: sustitutos, acceso a históricos y qué campos de alumno son necesarios.

## 4. Espacio físico inicial y evolución

El gimnasio actual es frontera de tenant, no agenda de sala. Schedule/occurrence son targets administrativos, no espacios. Recomendación funcional a aprobar: comenzar con un espacio de entrenamiento y una clase efectiva a la vez en ese espacio, salvo aprobación explícita de partición/compartición. **004B no impone esa exclusividad entre profesores distintos**: hasta futura protección transaccional, solo laboratorio y revisión administrativa; no afirmar operación segura de un espacio exclusivo basándose en su CAS de profesor.

Alternativas: mantener exclusión solo de profesor (implementada, adecuada únicamente si el propietario acepta espacios realmente independientes); exclusividad global de gym (simple pero no evoluciona a salas y hoy no persistida); futuro recurso físico identificable con exclusión por recurso/día (recomendado para evolución). No se crean entidades, tablas o índices en esta etapa.

Ampliación futura mínima: referencia estable de espacio en programación y snapshot de ocurrencia, versión/estado/capacidad del espacio y política exclusive/shared; registro de intervalos por espacio en el mismo commit que profesor y clase. No prescribir todavía nuevas tablas: evaluar patrón de ítems en la tabla existente. Capacidad de clase ≤ capacidad segura de espacio vigente; con compartición, comprobar suma de cupos concurrentes por segmentos, no solo comparar cada clase individualmente. Capacidad segura/física la define el propietario, no un valor de fixture.

Desactivar espacio impide nuevas programaciones/ocurrencias, sin borrar histórico; clases futuras existentes requieren traslado/cancelación administrativa explícita y transaccional. No modificar snapshots históricos al cambiar capacidad/denominación. Multiprofesor, recursos móviles o clases que ocupan varias áreas se difieren hasta que exista necesidad funcional.

## 5. Ciclo de vida, auditoría y retención

Sin plazos legales asumidos: falta confirmar jurisdicción, obligaciones fiscales y responsable del tratamiento. Zona America/Asuncion no acredita jurisdicción. Todos los plazos numéricos de datos quedan pendientes de aprobación; los targets operativos de recuperación no son períodos legales.

| Información | Desactivación/histórico | Eliminación/anonimización y TTL propuestos |
|---|---|---|
| Student | inactive/suspended/archived según dominio; conservar referencias mientras existan dependientes | Minimizar contacto; anonimizar PII cuando obligaciones/dependencias lo permitan. ID no reutilizable; sin TTL automático |
| Schedule | paused/archived, conservar snapshot fuente de ocurrencias | No borrar mientras referenciado; archivar después de horizonte aprobado |
| Occurrence | cancelled/completed terminal, cupo/contador/profesor/fechas históricos | No borrar por antigüedad sin resolver reservas/auditoría/recuperación; sin TTL |
| Assignment | revoked terminal; conservar quién/qué/cuándo con mínimo dato personal | Caducidad no implica borrado; sin TTL mientras autorice o sostenga histórico/fences |
| Reservas futuras | Estado terminal y registro de decisiones/cancelación | Retener identidad/unicidad por alumno/día y recibos mientras existan writers/credenciales/dependientes; diseño posterior |
| Membresías futuras | Vigencia separada del usuario/alumno | Preservar derechos históricos/ajustes; no TTL que libere créditos o habilite replay |
| Pagos futuros | Libro y ajustes terminales, no borrar para corregir | Retención fiscal/contable y anonimización condicionadas a jurisdicción confirmada; sin plazo inventado |
| Auditoría | Evento mínimo actor ID/gym/acción/recurso/versiones/op/outcome/fecha, sin contacto/tokens | Plazo por detección/respuesta/obligaciones; acceso restringido. Logs no son autoridad de permisos |
| Idempotencia | op + digest normalizado/contexto + outcome/versiones; no secretos | Borrar solo cuando ningún retry/restore/writer pueda reaplicar; TTL posterior a elegibilidad demostrada |
| Buckets intervalos/edges | Edges derivados coherentes; bucket vacío conserva versión antirretroceso | No TTL automático: borrar vacío reinicia CAS/ABA. Reconstrucción/GC solo con writers cercados y prueba de equivalencia |
| Epoch/guards/revocaciones | Autoridad actual y tombstones mientras dependientes sean aceptables | Sin TTL del control actual; preservar historia necesaria para rechazar credenciales/writes viejos |

Regla de elegibilidad reutiliza 2K: terminal + dependientes cerrados + horizonte demostrado de credenciales/retry/restore/skew y obligación de auditoría, o generación irreversiblemente retirada conservando evidencia necesaria. Si no puede demostrarse, no borrar el guard. TTL es limpieza eventual, no autorización ni borrado puntual; backups requieren ciclo de vida propio y una restauración debe reaplicar eliminaciones/anonimización autorizadas sin reactivar sujetos.

Auditoría futura de cambios administrativos: evento/outbox mínimo en la misma transacción cuando el resultado deba ser trazable. CloudWatch para observabilidad es complemento, no garantía de auditoría atómica. El límite local de 25 acciones debe incluir autoridad/recibo/auditoría nuevos; si no cabe, reducir comando/lote explícitamente antes de implementar, nunca dividir silenciosamente una invariante.

## 6. Recuperación preliminar

PITR continuo y backup bajo demanda se complementan. PITR permite ventana configurable 1–35 días, sin ahorro por reducir días; el punto más reciente recuperable suele retrasarse unos cinco minutos. Restore crea una tabla nueva y requiere reconstruir/verificar configuración, TTL, IAM, streams, tags, alarmas y PITR. No asumir sustitución in-place ni RTO garantizado. Fuentes: [PITR](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Point-in-time-recovery.html), [último punto](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/PointInTimeRecovery_Howitworks.html), [restore](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/pointintimerecovery_restores.html).

| Alternativa | Uso/limitación | Recomendación |
|---|---|---|
| Solo backup bajo demanda | RPO desde último backup exitoso; restauración manual y menor costo recurrente | Insuficiente como única protección de operación futura diaria |
| PITR + backup antes de cambios relevantes | Recuperación granular y copia identificable; storage/restore facturables | Base propuesta para negocio/auth; retención y frecuencia aprobadas después |
| AWS Backup/copias a otro dominio administrativo | Protege contra incidentes más amplios si IAM/propietarios/retención son independientes | Evaluar antes de producción; no presuponer independencia por tabla distinta |
| Global tables/multirregión | Disponibilidad regional, pero replica cambios incorrectos y agrega costo/complejidad | Diferible; no reemplaza backups ni control antirretroceso |

Objetivos iniciales a aprobar y medir: RPO negocio ≤15 minutos para incidente cubierto por PITR; backup manual diario tendría RPO de hasta24h y no cumple ese target solo. RTO ≤4 horas incluyendo validación y reapertura, no SLA de AWS. Seguridad: RPO de permisos revocados **cero reactivaciones aceptables**, logrado denegando tráfico cuando no se pueda reconstruir autoridad, no prometiendo recuperar cada byte de control con RPO cero. Un incidente de compromiso o pérdida del ancla puede exigir indisponibilidad más larga y bootstrap nuevo.

Runbook propuesto:

1. Bloquear aceptación en control preservado, cercar todas las Lambdas/workers/colas y retirar escritores antiguos; capturar incident ID y evidencias, sin copiar secretos a logs.
2. Elegir punto consistente de negocio/auth con margen frente a transacciones en propagación y evidencias de operaciones. Backups/tablas al mismo timestamp **no garantizan snapshot transaccional entre tablas**. AWS advierte que un backup/export puede contener parte de cambios recientes de una transacción: [transacciones](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/transaction-apis.html).
3. Restaurar a tablas nuevas aisladas, sin tráfico. Preservar control/revocaciones más recientes; nunca restaurarlos automáticamente al tiempo de negocio. Verificar permisos/configuración y todos los índices seleccionados hasta ACTIVE, sin usarlos como autoridad de unicidad.
4. Avanzar epoch/revisión, invalidar sesiones/familias/intentos anteriores y reconciliar recibos. Un usuario activo restaurado no prevalece sobre una revocación preservada. Restauración de roles exige comparación con autoridad B vigente; si no se conoce, retirar grants y reprovisionar bajo control del propietario.
5. Validar canónicos/edges/link único/versions/gym, intervalos profesor/espacio (cuando exista), capacidad≥contador y estados terminales. Recalcular edges/buckets desde canónicos solo bajo bloqueo; no reiniciar versiones de bucket donde aún puedan existir writers aceptables.
6. Reconciliar operaciones inciertas, futura auditoría/outbox y sistemas financieros externos sin repetir cobros/eventos. Auth restaurada no reentrega SID/PKCE ni renueva autoridad antigua cambiándole G.
7. Probar sesión/token antiguo, permiso revocado, write capturado antes del bloqueo, replay/resultado incierto y nueva sesión. Cambiar referencias de tablas de forma controlada, desplegar contexto actual y reabrir solo tras aprobación de recuperación; exigir reautenticación. Medir RPO/RTO real del simulacro.
8. Si control también retrocedió o claves fueron comprometidas: mantener bloqueo, recuperar ancla desde evidencia independiente o bootstrap en namespace nuevo con revocación conservadora; rotar/revocar claves afectadas y revisar proveedor. Dos tablas no bastan para proteger contra root/admin comprometido o restauración conjunta.

No se habilita PITR/backups, no se restaura nada y no se crean índices en esta etapa.

## 7. Casos de uso de NP-004C

Reglas comunes: actor ADMIN verificado, gym del contexto, reloj backend/UTC + America/Asuncion, expectedVersion, validación exacta, opId y digest propuestos; errores seguros NOT_FOUND/FORBIDDEN/GYM_MISMATCH/VERSION_CONFLICT/CONFLICT/INVALID_STATE/INVALID_DATE/CAPACITY/TIME_CONFLICT/UNASSIGNED/LIMIT/UNAVAILABLE/UNCERTAIN según ruta. Los códigos son contratos a mapear, no nuevos endpoints HTTP. Toda operación produce evento mínimo propuesto en el mismo commit si auditoría durable forma parte de su aceptación. Resultado incierto se concilia por metadata; no construir nueva op para sortearlo.

| Caso | Entradas y repositorios | Invariantes/límite transaccional | Idempotencia y auditoría | Errores, dependencia y aceptación |
|---|---|---|---|---|
| Alta alumno | ID, nombres/contacto mínimo, link opcional; Student + usuario objetivo | ID/link únicos; usuario STUDENT activo del gym si enlazado; 1–2 puts + autoridades/recibo/evento | ID/op estables; StudentCreated sin PII | Duplicado/forbidden/uncertain; autoridad objetivo pendiente. Dos carreras dejan uno y auditoría coherente |
| Modificación ficha | ID, patch permitido, expectedVersion; Student | No existe patch de perfil actual; definir campos inmutables/link y codec compatible antes de habilitar | StudentProfileUpdated con lista de campos sin valores personales | VERSION_CONFLICT/invalid; ampliación bloqueante para este caso; histórico/enlace preservados |
| Activación/desactivación | ID, estado, versión; Student | Solo transiciones existentes; alumno≠usuario; no cambiar membresía/sesiones automáticamente | StudentStatusChanged; retry de resultado | Estado/versión inválidos; semántica de negocio por aprobar. No reactivar archived |
| Crear programación | ID, día/hora/vigencia/cupo/profesor; Schedule, Assignment/usuario si se activa | Draft inicialmente; activación posterior exige vínculo; cupos/política/espacio aprobados | ScheduleCreated; ID estable | INVALID_DATE/UNASSIGNED; no activar sin asignación. Persistencia draft correcta |
| Modificar programación | ID, patch, versión; Schedule + Assignment si activa | CAS; nunca editar automáticamente ocurrencias | ScheduleRevised con sourceVersion | Conflicto/política/espacio; ocurrencias existentes idénticas después |
| Generar ocurrencias | schedule ID/version, rango acotado; Schedule, Assignment, Occurrence | Una transacción por ocurrencia; ID determinista/fecha, sourceVersion y exclusión; lote completo no es atómico | IDs por fecha + op de lote propuesto, progreso explícito; OccurrenceGenerated | Conflicto/limit/asignación; devolver por fecha applied/conflict/uncertain y no anunciar lote entero exitoso |
| Modificar ocurrencia | ID, versión/estado/count/inicio esperados, patch futuro; Occurrence + Assignment | CAS + edges + intervalos; no count mutable, no terminal/pasado | OccurrenceRevised; comparar resultado exacto | CAPACITY/TIME_CONFLICT/PAST_OCCURRENCE; por aprobar espacio. Un commit sin fragmentos |
| Cancelación administrativa | ID, expected y motivo acotado; Occurrence | scheduled antes de inicio; conservar count; no cancelar futuras reservas por efecto implícito | ClassCancelled; motivo sin datos sensibles | INVALID_STATE/PAST; con count>0 definir política antes de operar reservas. Terminal y ocupación docente retirada |
| Asignar profesor | user, target, vigencia e ID; Assignment + Schedule/Occurrence + usuario | Profesor activo COACH, target/gym, cobertura y exclusión vínculo; alta manual usa bundle actual | CoachAssigned/CoachAssignmentRevoked; ID estable | UNASSIGNED/CONFLICT; autoridad objetivo pendiente. No duplicar vínculo incompatible |
| Sustituir profesor | ocurrencia, old/new coach/assignment, versiones, intervalo; Occurrence + Assignment + usuarios | Futuro comando compuesto de cambio de responsable, vínculos y buckets en un commit; revisar límite25 y override por ocurrencia | CoachSubstituted con referencias before/after; receipt único | Conflicto/UNASSIGNED; ampliación bloqueante para este caso. Ningún estado parcialmente sustituido |

Para generación por rango, un cambio de schedule a mitad del lote detiene las fechas restantes; reconciliar las ya generadas por su sourceVersion, sin reescribirlas para simular un snapshot global. Reasignar ID existente con otro contenido es conflicto, no éxito idempotente. Ningún comando entrega secretos o publica eventos externos directamente dentro de la transacción; futura outbox tiene entrega al menos una vez y consumidor deduplicador.

## 8. Dependencias y riesgos

| Dependencia/riesgo | Clasificación | Acción y responsable |
|---|---|---|
| Contrato de contexto confiable, authorityVersion/policyVersion de actor/objetivo y límite de composición | Bloqueante para NP-004C con permisos efectivos; diseño ahora, implementación posterior | Arquitectura: ampliar puntos de composición manteniendo CAS/fence, pruebas de cambio de rol concurrente |
| Semántica de operación/idempotencia/auditoría y comandos compuestos | Bloqueante para casos que prometan auditoría durable/sustitución; no exige reescribir repos simples | Acordar contrato antes de implementar esos casos |
| Campos editables de Student | Bloqueante solo para modificación de perfil | Propietario aprueba; estados/alta independientes pueden avanzar |
| Regla de espacio exclusivo/compartido y capacidad real | Bloqueante para operación física/alta de clases con garantía de espacio | Propietario define; desarrollo sintético de comandos independientes puede avanzar |
| Sustitución/override por ocurrencia | Bloqueante solo para sustitución | No retrasar alta de alumnos/programación draft |
| Cognito real/HTTPS/hosting/IAM/custodia y fuente persistente de usuarios | Necesaria antes de producción | No requisito para pruebas sintéticas de servicios internos; sí para exponerlos a personas |
| Runbook, simulacro y retención/privacidad/jurisdicción | Necesaria antes de producción con datos reales | Propietario/operaciones aprueban y miden |
| Presupuesto y medición frente a escenarios/tráfico | Necesaria antes de producción | Crecimiento sin beneficios supera20 según modelo; revisar alcance/caché y no quitar seguridad |
| Salas múltiples, multiprofesor y compartición avanzada | Diferible | No crear modelo completo sin necesidad |
| Reservas, membresías, pagos, WOD, notificaciones | Diferible/fuera de NP-004C administrativo inicial | Diseños separados; escenarios de costo no autorizan implementación |
| Contención/tamaño/GC de intervalos | Necesaria antes de producción según horizonte | Medir buckets grandes, rechazar límites y diseñar GC seguro; no TTL improvisado |

Riesgo crítico abierto: promover prototipos sintéticos a producción sin integrar autoridad durable y recuperación. Riesgos altos: roles restaurados/obsoletos, sustitución parcial, exclusividad física inexistente, auditoría no atómica e incertidumbre reinterpretada como fallo definitivo. Riesgos medios: páginas vacías/lecturas entre páginas, costos de logs/hosting, expiración al reloj de envío y crecimiento de tombstones. Mitigaciones están en secciones anteriores; ninguna se declara implementada aquí.

## 9. Alcance concreto recomendado

NP-004C inicial: servicios internos administrativos con pruebas sintéticas, sin HTTP/auth/frontend nuevos; alta de alumno (link solo bajo contrato autoritativo definido), estados, programaciones draft y revisión independiente del histórico. Fijar primero contexto versionado y contrato de operación/auditoría. Incorporar generación/cambios/cancelación después de aprobar espacio/cupo; edición de perfil y sustitución tienen sus propios incrementos de ampliación. No hacer Cognito operativo requisito para escribir servicios internos comprobables, ni presentar esos servicios como listos para producción.

Este documento completa identificación/diseño de pendientes, no sus aprobaciones. Evidencia de cierre: documentos y precios/fórmulas revisados; ninguna prueba nueva de runtime, infraestructura, backup real o seguridad operativa ejecutada.

## 10. Decisiones para aprobación humana

| Decisión | Alternativas | Recomendación | Impacto | Prioridad |
|---|---|---|---|---|
| Autoridad operativa | Claims Cognito / DynamoDB + política backend | Segunda, versionada y cercada con negocio | Impide permisos obsoletos; futura implementación requerida | P0 antes de permisos efectivos |
| Espacio inicial | Paralelo por profesor / un espacio exclusivo / compartición | Un espacio exclusivo hasta aprobar compartición y persistir su exclusión | Determina qué clases simultáneas se admiten | P0 antes de operación física |
| Cupos/duración/horizonte | Fixtures / valores ADR aprobados | Definir valores reales y responsable de cambios | Seguridad física, carga y límites | P0 para clases operativas |
| Alcance NP-004C | Todo junto / comandos internos por etapas | Alta/estados/drafts primero; ampliar después | Permite progreso sin auth operativa ni bloqueos irrelevantes | P0 inicio siguiente incremento |
| Ficha Student | Solo estados / editar perfil/link | Aprobar campos; link no autoeditable por contacto | Cambia contrato y privacidad | P1 para editar perfil |
| COACH y sustitución | Administración propia / lectura assigned y sustitución ADMIN | Mínimo privilegio y override futuro por ocurrencia | No amplía capacidades tácitamente | P1 para esos casos |
| Aprovisionamiento | Registro abierto con rol / invitación administrada | Invitación y bootstrap ADMIN auditado | Evita autoelevación y enlace indebido | P0 antes de usuarios reales |
| Recuperación | Backup solo / PITR+backup y control preservado | Segunda, RPO15min/RTO4h como targets a ensayar | Costo/operación y no reactivación de permisos | P1 antes de producción |
| Retención/jurisdicción | Plazo arbitrario / revisión normativa y dependencias | Segunda, plazos por categoría por aprobar | Privacidad, finanzas y antirreplay | P1 antes de PII/finanzas |
| Hosting/región/tier | S3+CloudFront / Amplify; us-east-1 por confirmar | Mantener baseline; no migración implícita; evaluar Essentials según requisitos | Presupuesto/HTTPS/residencia | P1 antes de despliegue |
| Presupuesto crecimiento | Depender de free tier / garantizar margen sin él / ampliar presupuesto | Optimizar y medir sin quitar garantías; aprobar cambio si persiste exceso | Escenario22.89+U sin beneficios no cumple20 | P1 antes de habilitar carga |
