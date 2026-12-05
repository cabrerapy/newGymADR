# NP-004C-0 — Dimensionamiento económico AWS

Consulta: **2026-11-30**, USD, mes de30 días. Región de referencia **us-east-1**, conforme ADR-COST-001/NP-001.2; aún requiere aprobación de residencia/latencia. No se accedió a cuenta, credenciales, Cost Explorer o servicios AWS operativos. Se consultaron páginas públicas oficiales; no hay recursos creados ni factura medida.

Conclusión: con los supuestos siguientes, el subtotal modelado sin beneficios es **6.34 / 12.01 / 22.89 USD**, más partidas no cotizadas U. El escenario de crecimiento ya supera20. Con determinadas capas gratuitas disponibles el subtotal baja a **4.34 / 6.35 / 9.80 USD +U**. Ningún resultado garantiza un techo de factura: free tiers, carga real, tarifas regionales y custodia deben validarse antes de desplegar.

## 1. Arquitectura y fuentes

Baseline recomendado existente: Angular estático S3 privado + CloudFront, HTTP API + Lambda bajo demanda, DynamoDB Standard on-demand para negocio/auth/control, Cognito y custodia aprobada. **Amplify Hosting es una alternativa**, no un servicio adicional sumado al mismo hosting. No SSR, WAF premium, NAT, provisioned concurrency ni multirregión.

Tarifas consultadas en páginas oficiales. Cuando una tabla regional dinámica no fue extraíble, se indica expresamente el uso de un ejemplo oficial o una partida pendiente; no se trata una cifra histórica de 2A como tarifa vigente universal.

| Componente | Unitario usado / verificación | Fuente oficial |
|---|---|---|
| DynamoDB Standard | 0.625/M WRU; 0.125/M RRU; storage0.25/GB-mes, ejemplos N.Virginia | [DynamoDB pricing](https://aws.amazon.com/dynamodb/pricing/) |
| PITR, backup, restore | 0.20/GB-mes, 0.10/GB-mes y 0.15/GB restaurado, respectivamente, referencia N.Virginia | [DR y precios regionales de referencia](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/DynamodbDisasterRecoveryStrategy.html) |
| HTTP API | 1.00/M llamadas, tramo inicial del ejemplo publicado; no REST API | [API Gateway](https://aws.amazon.com/api-gateway/pricing/) |
| Lambda x86 bajo demanda | 0.20/M invocaciones +0.0000166667/GB-s en ejemplos publicados | [Lambda](https://aws.amazon.com/lambda/pricing/) |
| Cognito Essentials | 0.015/MAU marginal; 10,000 MAU de credenciales directas/sociales gratuitos si disponibles | [Cognito](https://aws.amazon.com/cognito/pricing/) |
| CloudFront PAYG, audiencia Sudamérica | 0.110/GB y0.022/10,000 HTTPS en tramo de pago; capa publicada 1TB y10M requests | [CloudFront PAYG](https://aws.amazon.com/cloudfront/pricing/pay-as-you-go/) |
| Amplify estático, alternativa | 0.01/min build estándar,0.023/GB-mes y0.15/GB servido; no SSR | [Amplify](https://aws.amazon.com/amplify/pricing/) |
| S3 Standard | Referencia oficial reciente0.023/GB-mes, GET0.0004/1,000 y LIST0.005/1,000; tabla regional dinámica no extraída: reconfirmación regional pendiente | [Blog oficial de referencia](https://aws.amazon.com/blogs/storage/run-spark-31-faster-and-optimize-compute-costs-with-amazon-s3-express-one-zone-on-amazon-emr/), [tarifario](https://aws.amazon.com/s3/pricing/) |
| SES | **Essentials0.16/1,000 destinatarios**; à-la-carte0.10 es alternativa explícita, no asumirla por defecto | [SES](https://aws.amazon.com/ses/pricing/) |
| EventBridge Scheduler | 1/M invocaciones de ejemplo, con14M incluidas si disponibles; no confundir con custom events del bus | [EventBridge](https://aws.amazon.com/eventbridge/pricing/) |
| CloudWatch | Logs0.50/GB ingestión,0.03/GB-mes archivo; alarma estándar0.10/mes/métrica en ejemplos | [Logs región N.Virginia](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/omni-understand-pricing.html), [pricing](https://aws.amazon.com/cloudwatch/pricing/) |
| Custodia, propuesta no desplegada | 1/KMS key-mes +0.03/10k requests simétricos;0.40/secreto-mes +0.05/10k calls | [KMS](https://aws.amazon.com/kms/pricing/), [Secrets Manager](https://aws.amazon.com/secrets-manager/pricing/) |
| DNS | Zona Standard0.50/mes; consultas no Alias y dominio aparte | [Route53](https://aws.amazon.com/route53/pricing/) |

La página actual de SES distingue planes nuevos y à-la-carte: usar automáticamente0.10 subestimaría Essentials. Cognito Essentials y Lite tampoco tienen la misma tarifa. CloudFront tiene planes fijos, pero no se selecciona ni configura uno; el cálculo conserva PAYG del baseline. Ninguna tarifa constituye compromiso contractual.

## 2. Hipótesis reproducibles de carga

No son datos reales del gimnasio, mediciones de producción ni funcionalidades autorizadas.

| Variable mensual | Inicial | Intermedio | Crecimiento |
|---|---:|---:|---:|
| Alumnos activos S |50|150|300|
| Clases diarias |6|10|15|
| Reservas diarias futuras |40|120|250|
| Clases C =30×diarias |180|300|450|
| Reservas R =30×diarias |1,200|3,600|7,500|
| MAU =S+5 empleados |55|155|305|
| Visitas públicas P |3,000|10,000|30,000|
| Estático servido,1.5MB por visita |4.5GB|15GB|45GB|
| Envelope de almacenamiento D, todas las tablas/edges/GSI |1GB|2GB|4GB|
| Logs ingeridos y envelope de archivo L |0.2GB|0.5GB|1GB|
| API N, incluyendo10% de reintentos/conflictos |53,130|146,300|290,400|
| RRU presupuestadas |2,125,200|5,852,000|11,616,000|
| WRU presupuestadas |26,620|72,820|145,750|

Tráfico:20 llamadas privadas por alumno/día +200 administrativas/día +10 por reserva futura +0.1 API por visita pública (contenido editorial cacheado). Reserva ya incluida en API no se añade nuevamente como invocación Lambda. Fórmula `N = round(1.10 × (30×(20×S+200) +10×R +0.1×P))`. Cada llamada API invoca una Lambda; agregar30 ejecuciones del job mensual modelado.

DynamoDB: presupuesto `RRU=40×N` para lecturas fuertes, snapshots transaccionales, condiciones, dependencias y páginas. Base actual de un get administrativo:3 Get fuertes +TransactGet de7 filas; la base de lectura ya cuesta más que una sola Get.40 RRU es una hipótesis media para la mezcla futura, no un máximo demostrado: páginas20, buckets grandes y autoridad objetivo pueden superarla.

Escrituras: `WRU = round(1.10 × (2×(6×R +5×C +1000) +4×30×S))`. Se reservan6 ítems por reserva futura (base/recibo/contador/edges/índices como envelope equivalente),5 por clase,1000 administrativos y4 por alumno/día para seguridad. El factor2 presupone transacciones; incluir GSI en ese envelope es conservador y **no** pretende afirmar su multiplicador exacto de facturación. Costear producción desde los ítems reales y consumed capacity. No añadir otra vez las seis condiciones de seguridad como WRU: su carga de lectura está en RRU.

Regla exacta de tamaño a aplicar después: write transaccional `2×ceil(bytes/1KB)` por ítem; lectura transaccional `2×ceil(bytes/4KB)`; fuerte estándar `ceil(bytes/4KB)`, conforme [tarifario DynamoDB](https://aws.amazon.com/dynamodb/pricing/). El modelo supone ítems de escritura promedio≤1KB y lectura≤4KB. Buckets pueden excederlo: medir UTF-8 real/overhead y recalcular; los límites locales en caracteres no son unidades facturadas. Dos GSI existentes son sparse para004B porque sus filas no llevan claves GSI; no hay costo de mantenimiento de esos índices por esas escrituras actuales. Reservas futuras podrían poblarlos, de ahí su provisión en el envelope.

Stock: D es envelope inicial, no crecimiento eterno autorizado ni derivación exclusiva del número de alumnos. Debe medirse con canónicos +copias/edges +guards/recibos/auditoría +overhead+índices. Proyección `D(t)=D0 +Σ(altas_por_tipo × bytes_totales_por_alta × meses_retenidos)/10^9`, restando solo borrados seguros aprobados. Generación de clases sola no modela todos los guards. Ninguna política legal de retención está definida; sensibilidad por crecimiento del stock obligatoria.

Lambda:256MiB,300ms medios incluyendo inicialización/billing, sin concurrencia aprovisionada; no medición real. Logs mínimos estructurados, sin cuerpos/tokens/PII. Diez alarmas estándar total1USD; sin dashboards/custom metrics/tracing adicionales. Mantener auditoría durable fuera del log si debe ser atómica.

Público:10 requests estáticos/visita,95% hit cache; API sin cache privado,10KB de respuesta y2KB de upload por llamada. `GB_CDN=0.0015×P +0.00001×N`; `req_CDN=10×P+N`. Todas las respuestas pasan por CloudFront bajo la topología propuesta 2K; no duplicar el egress API al usuario. Upload a origen: `0.000002×N GB×0.125` de referencia Sudamérica. Transferencia entre origen AWS y CloudFront cacheable está publicada sin cargo adicional; confirmar ruta privada real antes de asumirla gratis en despliegue.

S3:0.1GB de artefactos,5% de requests estáticos al origen y2000 LIST/mes. PUT de despliegues/fotos, invalidaciones adicionales y operaciones fuera de estos supuestos están en U, no valoradas a cero. La referencia S3 es un ejemplo oficial reciente; su tarifa regional final debe revalidarse en Calculator.

SES:2 correos por reserva futura +2 por alumno/mes, `E=2R+2S`; sin adjuntos/recepción/SMS. No hay notificaciones implementadas. EventBridge:30 invocaciones Scheduler/mes para job futuro del baseline; sin custom bus/archivos/replay/Pipes. KMS/Secrets:1 key simétrica sin rotaciones adicionales,1 secreto y10k llamadas de cada servicio/mes como envelope;1.48USD. Ese único secreto no equivale a una clave reutilizada entre propósitos: separación criptográfica de2K se mantiene. Nuevos secretos, rotaciones o llamadas elevan costo.

## 3. Resultado desglosado sin beneficios

Fórmulas calculadas mediante script determinista en memoria, con redondeo solo de presentación; no se incorpora código al repositorio.

| Partida, USD/mes | Fórmula | Inicial | Intermedio | Crecimiento |
|---|---|---:|---:|---:|
| DynamoDB reads |RRU×0.125/10^6|0.266|0.732|1.452|
| DynamoDB writes/índices en envelope |WRU×0.625/10^6|0.017|0.046|0.091|
| Stock tablas/índices |D×0.25|0.250|0.500|1.000|
| PITR |D×0.20|0.200|0.400|0.800|
| Backups,4 copias equivalentes |4D×0.10|0.400|0.800|1.600|
| HTTP API |N/10^6|0.053|0.146|0.290|
| Lambda |(N+30)×(0.20/10^6 +0.25×0.3×0.0000166667)|0.077|0.212|0.421|
| Cognito Essentials contrafactual sin tramo gratis |(S+5)×0.015|0.825|2.325|4.575|
| CDN egress y HTTPS sin beneficios |GB_CDN×0.110+req_CDN×0.022/10,000|0.736|2.353|6.568|
| CDN upload al origen |N×0.000002×0.125|0.013|0.037|0.073|
| S3 envelope parcial |0.1×0.023+0.05×10P×0.0004/1000+2000×0.005/1000|0.013|0.014|0.018|
| SES Essentials |(2R+2S)×0.16/1000|0.400|1.200|2.496|
| Scheduler |30/10^6|0.00003|0.00003|0.00003|
| CloudWatch |L×(0.50+0.03)+10×0.10|1.106|1.265|1.530|
| Custodia |1+0.40+0.03+0.05|1.480|1.480|1.480|
| DNS zona Standard |0.50|0.500|0.500|0.500|
| **Subtotal sin beneficios** |suma sin redondeos intermedios|**6.34**|**12.01**|**22.89**|

PITR/backup se calculan sobre D completo como envelope conservador; la base exacta facturada excluye determinados índices según mecanismo, y AWS Backup/copias pueden tener otra tarifa. No convertir cuatro copias equivalentes en una política ya aprobada. Restore único de referencia `0.15×D` agrega **0.15 /0.30 /0.60 USD** por restauración, más tablas temporales, validación, copias y operaciones. No forma parte del gasto mensual habitual.

**Total a aprobar = subtotal +U**, donde U incluye dominio/renovación prorrateada, DNS no Alias, CI/CD del hosting S3, PUT/fotos y stock adicional, almacenamiento/auditoría no cubiertos por envelopes, transferencia por rutas no cubiertas, impuestos, soporte de pago si se elige y servicios adicionales. No se verificó precio de dominio concreto ni cantidad de fotos/GB; no inventar esos valores ni declarar U=0. Si se exigen garantías del techo20, cerrar U y dejar margen.

## 4. Beneficios y alternativa Amplify

“Sin beneficios” es sensibilidad contrafactual: se aplica tarifa marginal a TODO uso de Cognito/CDN aunque hoy exista un tramo incluido. No representa necesariamente factura real del proveedor. Para evitar depender de promociones, es la base conservadora de decisión.

| Variante, subtotal USD/mes +U | Inicial | Intermedio | Crecimiento |
|---|---:|---:|---:|
| S3+CloudFront sin beneficios |6.34|12.01|22.89|
| Mismo baseline con capas disponibles descritas abajo |4.34|6.35|9.80|
| Amplify estático alternativo, sin beneficios |7.04|12.98|24.62|

Columna con beneficios: MAU directos/sociales bajo10k, Lambda bajo1M/400kGB-s, storage DynamoDB bajo25GB (no descontar RRU/WRU on-demand como si fueran capacidad provisionada), logs bajo5GB en sus dimensiones, CDN bajo1TB/10M y Scheduler bajo14M. Se conservan API Gateway, alarmas1USD, PITR/backups, SES, DNS y custodia sin descuentos para no asumir promociones acumulables. No se descuentan créditos de bienvenida de importe/duración no confirmados, ni se inspecciona consumo de otros proyectos. Si allowances están agotados en la cuenta, no aplicar esta columna. [Lambda](https://aws.amazon.com/lambda/pricing/), [CloudWatch](https://aws.amazon.com/cloudwatch/pricing/), [Cognito](https://aws.amazon.com/cognito/pricing/), [CDN](https://aws.amazon.com/cloudfront/pricing/pay-as-you-go/).

Amplify alternativa sustituye únicamente CDN estático+S3 calculados, agrega60min de builds×0.01 +0.1GB×0.023 +GB_estático×0.15; conserva por separado la distribución/transferencia privada de API, upload y custodia. Se resta `0.0015×P×0.110+10×P×0.022/10,000`, no todo el CDN, para no omitir el tráfico privado. Es aproximación económica de frontend alternativo: rutas privadas/HTTPS/same-origin deben rediseñarse y recotizarse antes de elegirlo. No sumar además otro CDN para el mismo estático, ni declarar que Amplify incluye Lambda/DynamoDB/Cognito. SSR añadiría duración/requests fuera del modelo. Su promoción publicada de1000min/5GB/15GB depende de elegibilidad/plazo; no se aplica como ahorro permanente ni se combina con hosting S3. Ninguna migración propuesta como acción en esta fase.

## 5. Sensibilidad, límites y monitoreo propuesto

Mayores impactos en crecimiento sin beneficios: CDN6.568, Cognito4.575, correo2.496 y backup/PITR/stock3.40, además de custodia/observabilidad. El predominio puede cambiar con grandes páginas, guardias más grandes, refresh, fallos o fotos. Los valores modelan reservas futuras, sin afirmar su número de ítems real ni autorización para implementarlas.

- Alertas de gasto real y forecast **10/15/18/20USD** conforme ADR-COST-001; objetivo habitual<15 y techo20. Son avisos, no un corte automático de factura. Revisar forecast≥15 o costo diario sostenido que proyecte20.
- Umbrales técnicos iniciales propuestos: conflicto condicional>5% en ventana operativa y factor retry>1.10; logs>0.2/0.5/1GB por escenario; tráfico público/calls/bytes>envelope; ítems de write>1KB/read>4KB; stock o backups>1/2/4GB base. Medir por entorno sin alta cardinalidad de userId.
- Duplicar payload de lectura, aumentar alumnos diarios realmente activos o páginas grandes exige recalcular RRU;15 llamadas no implican15RRU. No cachear decisiones de revocación para reducir el costo del fence.
- Optimizar caché editorial, compresión de imágenes, tamaño inicial de Angular, paginación, builds y minimización de logs. Autoridad fuerte permanece sin caché permisiva; ajustar consultas duplicadas solo con pruebas de equivalencia transaccional.
- WAF premium, NAT, SES Pro, SMS, mayor tier de Cognito, SSR, fotos/video, logs verbosos, dashboards/custom metrics numerosos, multirregión o muchas claves/rotaciones pueden romper20 por sí solos. Sin aprobación económica no introducirlos.
- Antes de producción: Calculator us-east-1 con U cerrado, región/tier/hosting/custodia aprobados, consumed capacity y latencias/payloads medidos, ausencia de doble cobro de transferencia confirmada y simulacro de recuperación dimensionado. Esta etapa no configura Budgets ni alarmas.

**Decisión económica pendiente:** aceptar hipótesis y presupuesto con margen sin depender de capas gratuitas; crecimiento22.89+U exige reducir tráfico/costo de funcionalidades o aprobar revisión del presupuesto. No recortar seguridad, consistencia o backups necesarios para forzar una cifra inferior.

## 6. Medición operativa incorporada por NP-004C-2 — 2026-11-30

Sin nueva consulta de tarifas ni cambio de los subtotales hipotéticos anteriores. Instrumentación de clientes reales de DynamoDB Local, delegando todas las operaciones; se excluye apertura/seed/limpieza de fixtures. Evidencia reproducible: backend/tests/coach-assignments-consumption.integration.ts.

| Caso | Get fuertes | Query fuerte | TransactGet/ítems | TransactWrite/acciones | Puts en Tx | Condiciones en Tx |
|---|---:|---:|---:|---:|---:|---:|
| Alta/extensión de asignación |14|0|4/28|1/12|5|7|
| Revocación de asignación |10|0|3/21|1/11|5|6|
| Consulta/replay |3|0|1/7|0|0|0|
| Lista por profesor/recurso,1 fila |3|1|1/7|0|0|0|

Standalone Put/Update/Delete y retries SDK:0 durante esos casos. C1 habitual:9 Get+3 TransactGet21+Tx8acciones. C2 agrega validación de recurso, canónico/edges/bucket; no eliminar condiciones o cachear permisos para igualar el consumo C1. Un conflicto confirmado que requiere conciliación agrega3 Get+TransactGet7. Un solapamiento detectado antes del envío no implica otra transacción. Resolver local de profesor se consulta dos veces en alta/extensión (aplicación/persistencia); no es una lectura DynamoDB medida de autoridad productiva.

Solo bajo supuestos de Get≤4KB, lecturas transaccionales≤4KB y puts≤1KB: lectura previa del alta/extensión equivale teóricamente a **70 RRU** (14+2×28), frente a51 C1 (9+2×21), antes de condiciones/fallos y otros consumos. Cinco puts transaccionales serían10 WRU, frente a4 de dos puts C1. **No son consumed capacity ni factura medida**: tamaños reales, almacenamiento, índices y lecturas de condiciones deben medirse/añadirse por operación real. Stock de recibos sigue creciendo sin TTL/GC.

El promedio40RRU por API y el envelope de escrituras de la sección2 son hipótesis de mezcla, no un máximo válido para estas mutaciones. Recalcular futura mezcla de consultas/listados/mutaciones/replays y tamaño de registros antes de aprobar presupuesto. No extrapolar14 Get a14RRU de una transacción ni sumar acciones como si fueran requests API. Los valores económicos6.34/12.01/22.89USD+U no se revalidan como costos C2; objetivo20 sigue condicionado.
