# NP-004V-1 — Demostración visual y funcional local

Validación realizada el 2026-12-05. Alcance cerrado en esta entrega: web pública, visor de componentes existentes y ejecución CLI de servicios C1/C2/C3. NP-004C-4 no iniciado.

## Abrir y probar

URLs verificadas con HTTP 200 y abiertas en navegador:

| URL | Qué muestra |
| --- | --- |
| http://127.0.0.1:4200/ | Web pública Angular navegable |
| http://127.0.0.1:4300/ | Visor local ADMIN, COACH, STUDENT, COMMUNITY_MANAGER y estados |
| http://127.0.0.1:4400/ | Reporte HTML estático del runner; no ejecuta operaciones |
| http://127.0.0.1:3100/health | Salud del servidor Node; status ok |

Los procesos se dejaron ejecutando durante la revisión. Si se detienen o se reinicia el equipo, abrir terminales PowerShell separadas. No duplicar un proceso que ya esté escuchando.

Terminal 1, web pública:

```powershell
cd C:\Users\Ever\OneDrive\Escritorio\Git\newGymADR\frontend
npm.cmd start -- --host 127.0.0.1 --port 4200
```

Terminal 2, visor local:

```powershell
cd C:\Users\Ever\OneDrive\Escritorio\Git\newGymADR\frontend
npm.cmd run review:local
```

Terminal 3, regenerar resultados y servir el reporte:

```powershell
cd C:\Users\Ever\OneDrive\Escritorio\Git\newGymADR\backend
npm.cmd run demo:local
npm.cmd run review:report
```

El runner necesita las tablas ADR Cross existentes en DynamoDB Local, exclusivamente 127.0.0.1:8001. No crea tablas, índices ni TTL. Si el contenedor existente está detenido, el propietario puede iniciarlo con `docker start adr-cross-dynamodb-local`; no es necesario reconstruir una imagen ni modificar Docker. La ejecución fue real con la base disponible.

Terminal 4, servidor backend para salud (el visor y reporte no dependen de este proceso):

```powershell
cd C:\Users\Ever\OneDrive\Escritorio\Git\newGymADR\backend
$env:HOST = '127.0.0.1'
$env:PORT = '3100'
npm.cmd run dev
```

Recorrido recomendado: navegar Inicio → Gimnasio → Instalaciones → Entrenadores → Horarios → Actividades → Contacto → Acceso alumnos; abrir el visor, seleccionar las cuatro vistas y Estados de interfaz; abrir el reporte y contrastar operaciones persistidas con tarjetas solo presentacionales. No hay formulario de alta administrativa en Angular.

## Estado real y clasificación

| Funcionalidad | Clasificación | Conexión y límite |
| --- | --- | --- |
| Navegación pública, encabezado, pie, menú móvil, 404 | Funcional | Rutas Angular; contenido local, sin datos operativos |
| Gimnasio e instalaciones | Parcial | Estructura y textos provisionales; inventario y fotos oficiales pendientes |
| Entrenadores y actividades | Parcial | Estados vacíos; sin perfiles/eventos aprobados |
| Horarios públicos | Parcial | Vista semanal y filtros preparados; filtros ocultos cuando no hay horarios aprobados; sin reservas/cupos reales |
| Contacto | Parcial | Teléfono, correo, WhatsApp, dirección y redes pendientes de verificación; no destinos ficticios |
| Acceso alumnos | Presentacional | Información sobre acceso futuro, sin formulario de login |
| ADMIN/COACH/STUDENT/COMMUNITY_MANAGER | Presentacional con contenido sintético/planificado | Componentes existentes dentro del visor; selección visual sin identidad ni permisos |
| Vacío, error y carga | Presentacional | Componentes reutilizados; carga no representa una petición en curso |
| Alumnos: alta, consulta, listado, perfil y estado | Funcional solo mediante casos de aplicación backend, con persistencia local | C1; sin conexión Angular/HTTP administrativa |
| Programaciones draft: crear, consultar, listar y revisar | Funcional solo mediante casos de aplicación backend, con persistencia local | C1; no activación/publicación mediante estos servicios |
| Profesores, recursos y asignaciones, extensión y revocación | Funcional solo mediante casos de aplicación backend, con persistencia local | C2; directorio de laboratorio sintético, no autoridad productiva de usuarios |
| Evidencias y diagnóstico administrativo | Funcional solo mediante casos de aplicación backend | C3 solo lectura; CONSISTENT se limita a registros observados |
| Ocurrencias y reglas de clases | Funcional con persistencia en repositorios backend | Modelo/adapter 004A/B probado; no flujo operativo conectado al navegador |
| Reservas, pagos, membresías, asistencia y WOD | No implementada como funcionalidad operativa | Tarjetas planificadas, sin afirmar integración |
| Login Cognito y portal autenticado de extremo a extremo | No implementada | Contratos y laboratorios BFF existentes no equivalen a autenticación operativa |

## Separación y seguridad

El proyecto Angular `local-review` vive fuera de `src`, tiene entrada/HTML/tsconfig propios y reutiliza componentes. No se agregó ninguna ruta a `app.routes.ts`; `/portal` sigue mostrando únicamente el estado no operativo. Los scripts start/build/watch/test nombran explícitamente el proyecto público para evitar ambigüedad al existir dos proyectos.

El visor arranca con servidor de desarrollo en loopback:4300 y comprueba modo desarrollo, hostname loopback y puerto antes de bootstrap. No hay configuración production de este proyecto: intentar compilarla fue rechazado. `npm run build` produce exclusivamente frontend; se inspeccionaron sus JS/HTML y no contienen el banner ni la entrada del visor. La salida de desarrollo del visor queda bajo `.angular`, fuera de `dist/frontend`. Esto aísla la entrega normal; no sustituye un control de despliegue ante una modificación futura de configuración.

El runner vive en scripts, fuera del build productivo backend (`src`). Reutiliza fixtures aisladas existentes y servicios reales; no reconstruye reglas de negocio, no genera credenciales de acceso ni desactiva controles. Prepara registros sintéticos de laboratorio (incluidos guards/epoch/sesión sintética de fixtures), opera en un namespace único y elimina exclusivamente sus claves propias; verifica su ausencia al cerrar. No modifica tablas ni configuraciones. Interrumpir forzosamente el proceso puede impedir finally/limpieza: no se debe interpretar el reporte anterior como evidencia de una ejecución nueva ni purgar tablas compartidas.

El HTML conserva solo textos y valores permitidos: versiones, estados, operaciones y motivos seguros. No incluye gym IDs internos, actores, contactos, cookies, tokens, claves, digests, recibos completos ni excepciones. Escapa HTML. Ante fallo genera NO COMPLETADO y código de salida no cero; no fabrica un resultado satisfactorio. El servidor 4400 solo sirve ese archivo para GET/HEAD en `/`, con no-store, CSP y nosniff; otras rutas/métodos reciben 404. No hay rutas administrativas ni llamadas del visor al backend.

## Resultado funcional observado

Runner `npm.cmd run demo:local`: APROBADO. Reporte en `docs/local-review/functional-report.html`.

1. Alta y consulta de Persona Sintética, versión 1, y listado con un alumno propio.
2. Programación Clase sintética, 08:00, capacidad 10, estado draft, escritura y lectura comprobadas.
3. Asignación de profesor sintético; extensión a 14 días, versión 2; revocación leída como revoked, versión 3.
4. Contexto COACH rechazado con FORBIDDEN, sin comando aceptado.
5. Dos actualizaciones concurrentes: una aceptada, otra TRANSACTION_CONFLICT en esta ejecución; versión persistida 2. El runner también admite VERSION_CONFLICT si la segunda lectura ocurre después del commit.
6. Actualización explícita con versión 1 obsoleta: VERSION_CONFLICT.
7. Evidencia student.create encontrada y diagnóstico CONSISTENT con alcance OBSERVED_RECORDS_ONLY.
8. Limpieza exclusiva de las claves de la ejecución confirmada. El reporte es evidencia histórica sanitizada, no una base cargada para administrar desde Angular.

## Navegador y hallazgos

Pruebas reales en navegador integrado: las ocho rutas públicas, `/portal` y ruta inexistente; selección de cuatro vistas privadas, estados compartidos y menús móviles. Escritorio 1366×900 y móvil 390×844. Visor sin desbordamiento horizontal en las cuatro vistas y estados a 390 px; escritorio también comprobado. Consola de web pública, visor y reporte sin errores/advertencias capturados en los recorridos. No equivale a auditoría exhaustiva de accesibilidad, rendimiento o todos los dispositivos.

No hay formulario de contacto ni login disponible. Los selectores de horarios existen en código, pero no aparecen con el contenido aprobado vacío actual: no se afirmó una interacción con filtros inexistentes en pantalla. Se preservó la paleta y los componentes del proyecto.

Hallazgos pendientes, sin rediseño ni corrección del contenido público en esta entrega:

- En `/horarios`, pulsar **Horarios publicados** navega al inicio (`/#horarios-publicados`) por el enlace fragmento y base URL, en vez de permanecer en Horarios. Confirmado pulsándolo en navegador. Revisar los demás enlaces internos de instalaciones/horarios bajo el mismo patrón.
- Acceso alumnos afirma que no existe `/portal`; la ruta sí existe como pantalla no operativa. Actualizar esa frase y su prueba asociada en una corrección editorial posterior.
- Faltan datos oficiales, fotografías autorizadas y perfiles. Gran parte de la web representa estructura lista para contenido, no información final del gimnasio.
- No hay integración visual CRUD ni flujo autenticado; el próximo trabajo necesita decisiones de autoridad de usuarios/roles, recursos, HTTPS y autenticación antes de exponer servicios.

Capturas reales bajo `docs/local-review/screenshots/`:

- `public-desktop.jpg`: inicio público en escritorio.
- `public-mobile.jpg`: inicio público móvil, página completa.
- `viewer-desktop.jpg`: administración en escritorio.
- `viewer-mobile.jpg`: estados de interfaz en móvil, página completa.
- `functional-report.jpg`: resultados reales del runner.

## Validaciones técnicas ejecutadas

| Validación | Resultado actual |
| --- | --- |
| Frontend build productivo | Aprobado, 318.67 kB iniciales reportados |
| Frontend unitarias | 108/108, 28 archivos |
| Frontend tsc app --noEmit | Aprobado |
| Visor Angular | Compilado y servido; compatible con componentes reutilizados |
| Exclusión productiva | Configuración production del visor rechazada; sin entrada/banner en JS/HTML del bundle público |
| Backend typecheck/build | Aprobados |
| Backend unitarias | 292/292 |
| Integraciones existentes | 225/225: 188 en primera invocación y 37 en segunda |
| Tipado estricto adicional de ambos scripts CLI | Aprobado |
| Runner funcional y limpieza | Aprobados |
| GET /health | HTTP 200, status ok, adr-cross-backend |

Las integraciones ejecutadas corresponden a sessions, oidc, preauth, finalization, epoch, acceptance, gym-persistence, gym-persistence-cases, gym-application, coach-assignments, coach-assignments-consumption y evidence-diagnostics. La suite genérica antigua de inicialización DynamoDB no se ejecutó. Solo recursos locales ADR Cross; sin instalaciones, Docker modificado, recursos AWS, Cognito, despliegues, control de versiones ni acceso a LCM.

## Próximos pasos recomendados

Validar con el propietario las pantallas y el contenido oficial; corregir enlaces internos y texto obsoleto en una tarea acotada. Después decidir autoridad de usuarios/roles y estrategia segura de integración. La conexión de formularios administrativos, endpoints y autenticación exige una entrega posterior explícita. Esta demostración no inicia NP-004C-4.
