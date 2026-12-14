# Neon Efficiency V2 — cómputo bajo demanda

Base de comparación `224196512e6a1e628d222b2ebac227fcb433a421` de main. Fecha de corte 14 de diciembre de 2026. El fichero [neon-efficiency-v2.json](neon-efficiency-v2.json) conserva las unidades, los recuentos y las distribuciones. Las pruebas no modifican Neon ni Railway.

## Lo que sabemos del consumo

La API de Neon confirma 18,0497 CU-h y 74 484 816 bytes de transferencia pública del 1 al 13 de diciembre UTC. La extrapolación lineal a 31 días da 43,04 CU-h. Del 8 al 13, el proyecto y la rama del endpoint de 0,25–1 CU con suspensión a 300 s sumaron 7,5981 CU-h cada uno. Se usaron 144 intervalos completos. Hay 72 entre 78 y 82 CU-s. En Railway hay una agregación con `job:outbox-recovery` por hora en las 144 horas. En 70 de esas 72 ventanas la agregación de Delivery suma cinco sentencias. La mediana inferior de espera acumulada de pool de la recuperación en esas 72 ventanas fue 811 ms, con p95 de 3114 ms. Incluye establecimiento de conexión. La espera sola no identifica una reanudación.

Una consulta aislada a 0,25 CU seguida de 300 s sin tráfico implica unos 75 CU-s más arranque y trabajo. Un pulso de 80 CU-s cada hora durante 31 días equivale a 16,53 CU-h. Solo se observó esa banda en la mitad de las horas muestreadas. Restar 16,53 a la proyección supondría que todos los pulsos son independientes y evitables. La correlación, el código y la reproducción local verifican la consulta vacía. Falta un contrafactual controlado en Neon para atribuir el consumo facturado. Tampoco se sabe si en cada hora había usuarios conectados.

En main, con campañas y transporte activos, el seguimiento, la búsqueda de grupos con trabajo, la reclamación de correo de plataforma, su próximo plazo y la purga producen cinco llamadas SQL. La anterior métrica atribuía la consulta del próximo plazo al padre. Las llamadas a funciones SQL pueden escribir aunque empiecen por SELECT. No se pueden inferir cambios de filas por el verbo de la sentencia.

## Comparación local

PostgreSQL 18.7, Node 24.19.0, dos CPU compartidas con Chromium y otras pruebas. En la tabla cada pareja muestra main → candidata. Arranque incluye inicialización y primer barrido del modo integrado. Recuperación se mide aparte con el proceso de Delivery, campañas activadas y cola vacía.

| Grupos | Sentencias de recuperación | Sentencias al arrancar | Transacciones al arrancar | Sentencias por /data | p95 caliente /data en ms |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 5 → 3 | 70 → 36 | 13 → 5 | 21 → 21 | 95,8 → 96,9 |
| 5 | 5 → 3 | 210 → 92 | 41 → 13 | 21 → 21 | 86,0 → 114,1 |
| 10 | 5 → 3 | 385 → 162 | 76 → 23 | 21 → 21 | 89,6 → 120,1 |
| 25 | 5 → 3 | 910 → 372 | 181 → 53 | 21 → 21 | 142,7 → 81,1 |
| 50 | 5 → 3 | 1785 → 722 | 356 → 103 | 21 → 21 | 81,7 → 66,2 |

La pendiente observada del arranque fue 35 → 14 sentencias y 7 → 2 transacciones por grupo adicional. La recuperación vacía permanece constante en viajes al servidor. El coste interno de job_groups puede crecer con los datos, incluso con una sola llamada. El reloj simulado no ejecuta PostgreSQL. Repetir 24 veces la pasada vacía medida equivaldría a 120 → 72 llamadas por día, sin incluir arranque ni calendario, con las mismas oportunidades de activar la base.

En diez grupos, 100 lecturas calientes transfirieron exactamente 22 066 060 bytes HTTP en ambas versiones. Cada lectura incluyó 8 sentencias de contexto y 13 funcionales. El PATCH de título incluyendo trabajo asíncrono pasó de 67 a 66 en promedio. El corte fijo y la agrupación de señales pueden cambiar esta cifra. No se consiguió un 30 % generalizado. Los p95 cambian en ambas direcciones. La contención de CPU, el orden y las muestras pequeñas impiden declarar equivalencia. No utilizar estos tiempos como SLA. Los planes sintéticos de 50 grupos devolvieron 100 filas de actividad en 0,193 ms y una agregación vacía de correo en 0,116 ms, con 13 y 4 aciertos de bloque y cero lecturas físicas. Son consultas acotadas con caché caliente.

En la matriz adicional de 50 grupos se validaron 100 sesiones, se crearon 50 campamentos, se ejecutaron 50 pares de ediciones concurrentes y se generaron 150 tareas con diez responsables cada una. Cada par obtuvo 200 y 409 y dos clientes observaron el título ganador. Las llamadas por alta, incluido trabajo asíncrono, bajaron de 164,67 a 146,67 (10,9 %). El p95 de esa fase fue 1345 → 1285 ms. Dos lecturas concurrentes por grupo mantuvieron 21 sentencias cada una. No se simularon conexiones SSE independientes en esta matriz. Cada cliente usa la misma cuenta del grupo. La generación de eventos de notificación con proveedores simulados no mide las cuotas ni el rendimiento de proveedores reales.

El despliegue no está validado económicamente. El objetivo de 25–30 CU-h y el de reducción de activaciones quedan abiertos.

## Decisiones y límites

- Delivery consulta en una sentencia las dos capacidades existentes de grupos pendientes y plazo de plataforma. Sin correo pendiente evita la reclamación. Un plazo futuro arma el temporizador con la diferencia calculada en PostgreSQL. Las señales inmediatas lo adelantan. El calendario conserva su barrido diario y el de arranque. Campañas y purga siguen siendo operaciones separadas para preservar la visibilidad de los cambios y su recuperación.
- Cada grupo usa su contexto firmado. Una lectura calcula el mínimo de correo, reintentos y leases de dispositivos, selecciona hasta 100 IDs de correo y hasta 100 cargas push ejecutables. Vuelve a planificar después de procesar un lote. El correo se lee al adquirir el lease mediante UPDATE condicional y RETURNING, que vuelve a validar los intentos. Se mantienen los identificadores idempotentes, la confirmación por lease y el orden de selección de push antes del límite. La entrega a un proveedor y el COMMIT local nunca forman una transacción atómica. No se promete entrega exactamente una vez.
- La señal privada dispara la entrega como antes. El recálculo de recordatorios espera 30 s de calma, con un máximo de 15 minutos desde la primera señal. Así una edición aislada puede compartir la ventana de actividad y una ráfaga no desplaza vencimientos ya programados. Existe el riesgo de más recálculos si las ediciones se separan por más de 30 s. La cola de reintentos conserva el backoff de 1 a 15 minutos. El cálculo usa el día de Madrid, incluidos cambios de hora.
- La reconciliación al arrancar y cada hora recupera trabajo persistido incluso si se perdió un POST tras COMMIT. Se alinea a horas UTC para compartir ventana entre réplicas y con medianoche de Madrid. No hay elección de líder. Réplicas simultáneas aún hacen lecturas redundantes y pueden elevar el pico. El máximo de una hora es entre el final de una pasada correcta y el inicio programado de la siguiente. Hay que añadir atrasos de ejecución, fallos y reintentos. Cada grupo con error reintenta por separado sin impedir que la pasada alcance a los demás. Un fallo de la capacidad global o de campaña todavía puede interrumpir una pasada. La recuperación de eventos de calendario sin outbox también depende del barrido diario.
- Una instancia sin señales no puede distinguir cola vacía de COMMIT seguido de caída del productor. No se ha aumentado el límite ni se ha añadido una credencial de administración. La simulación conserva 24 pasadas en 24 horas además del arranque. **No se ha eliminado el pulso horario de una réplica**. Reducirlo un 75 % requiere una fuente duradera independiente que despierte Delivery incluso tras perder la señal o una garantía distinta aprobada para trabajos desconocidos. No se incluye infraestructura nueva.
- Las lecturas de proyectos, comisiones, tareas, asignaciones y destinatarios comparten una transacción corta de recordatorios. Las escrituras y llamadas externas quedan fuera. PATCH y DELETE leen la tarea con FOR UPDATE en la misma sentencia. Se conserva la autorización posterior, el control de versión y los recibos. Los comentarios no añaden ese bloqueo. En creación y reasignación se consulta la pertenencia de todos los responsables con un IN dentro del bloqueo de comisión. Se verifica cada identificador único y se insertan o borran solo las diferencias en bloque. Se mantienen los triggers por fila. Con diez responsables distintos, la validación y el alta pasan de veinte sentencias a dos antes de eventos y notificaciones. No se ha cambiado scopedPool, el descarte de conexiones, SET LOCAL ROLE ni la firma. Los contextos HTTP y privados conservan sus identidades.
- /data ya agrupa lecturas. El middleware comprueba sesión y caducidad absoluta antes del controlador. La renovación condicional y el presupuesto diario de presencia por grupo y hash siguen separados. Unir la sesión al resto exigiría cambiar la frontera de autorización. Los resúmenes de proyecto pueden abarcar comisiones distintas de las visibles en detalle, por lo que se mantiene su capacidad SQL. No se reutiliza autorización de otra petición. No se añadieron índices. Los planes locales de actividad y de correo vacío no representan la selectividad de un histórico de envíos grande. Revisar filas descartadas y bloques bajo RLS antes de justificar un índice parcial y medir su impacto en WAL, tamaño y actualizaciones de estado.
- El arranque hace /health en paralelo a /me y después /data. La comprobación de dependencia de ese flujo sigue siendo SQL y puede añadir latencia, aunque en una sesión válida coincide con la actividad de carga. La PWA ya agrupa lecturas concurrentes mediante SnapshotRefresh y vuelve a leer si una señal durante la consulta no está cubierta. Respeta visibilidad y conserva la reconciliación entre réplicas. El temporizador de Google comprueba el popup en primer plano. SyncStatus reutiliza una lectura de IndexedDB antes del flush. El almacén conserva su bloqueo y solo solicita /me si hay cola. No se introducen cachés, cambios visuales ni sondeos de red.

## Infraestructura y observabilidad

El pool pg por defecto permite 10 conexiones por proceso y cierra las ociosas tras 10 segundos. Con una réplica de cada servicio son hasta 30, más el pool de mantenimiento cuando está en uso. Para dimensionar, multiplicar 10 por la suma de réplicas, contar solapamientos de despliegue y reservar margen administrativo. Una conexión nueva puede pagar DNS, TCP, TLS y arranque de Neon. La prueba local sin TLS no los separa. No hay cambios en tiempos de vida ni migración al pooler. Antes de probar PgBouncer en modo transacción, repetir con conexiones directas y agrupadas la suite de LOGIN, SET LOCAL, rollback, reutilización, desconexión y concurrencia. Exigir cero contaminación e idle in transaction después de cada tanda.

railway.toml declara /api/live. La configuración efectiva consultada de Identity y Delivery usa /api/health. Railway usa el healthcheck de despliegue para decidir disponibilidad. En la consulta de registros HTTP con filtro de ruta /api/health del 8 al 13 se devolvió una entrada HTTP y ninguna en los servicios privados. El proxy público no ve necesariamente sondas internas. No se descarta un monitor externo ni se atribuye periodicidad al despliegue. Mantener el arranque bloqueado hasta validar identidades, claves y contrato del esquema. Usar /api/live para liveness y para comprobar que ya se escucha tras el arranque. Reservar /api/health para diagnóstico explícito de base de datos. Cualquier ajuste de Railway requiere aprobación independiente.

La agregación existente por minuto incluye sentencias de driver, contexto, BEGIN, tiempos inclusivos de SQL y espera de pool, bytes escalares estimados, errores y límites superiores p50/p95/p99. Los trabajos anidados contabilizan su propio SQL. Sumar sentencias, no duraciones inclusivas. emptyChecks distingue ausencia de trabajo inmediato en la planificación del grupo y ausencia de grupos y correo en la global. mailRetries cuenta decisiones de reintento, no confirmaciones del proveedor. Los errores y duraciones de campaña, purga, calendario, plataforma, entrega y recuperación se pueden separar. No se conservan SQL, parámetros ni etiquetas por usuario. El volumen escalar excluye parte de los tipos compuestos, cabeceras, protocolo y TLS.

## Reproducción local

Usar PostgreSQL desechable con autenticación local aislada y Node 24. No apuntar a instancias compartidas. El benchmark crea roles y bases, incluida una plantilla, y requiere un clúster nuevo por tamaño. Usar la misma instalación de dependencias en ambos árboles. Compilar la base antes de medir Delivery. En cada clúster crear bandarlog_benchmark vacía. El puerto del ejemplo pertenece exclusivamente al clúster de pruebas.

```sh
git worktree add --detach /tmp/bandarlog-main 224196512e6a1e628d222b2ebac227fcb433a421
(cd /tmp/bandarlog-main && npm ci && npm run build)
npm ci
npm run build
export TEST_POSTGRES_URL=postgresql://postgres@127.0.0.1:55439/bandarlog_benchmark
BENCH_GROUPS=10 BENCH_RECOVERY=1 BENCHMARK_DIR=/tmp/bench10 \
  node --import tsx scripts/benchmark-neon.ts /tmp/bandarlog-main .
```

Repetir para 1, 5, 10, 25 y 50 grupos. Para controlar el orden repetir en otro clúster con BENCH_REVERSE=1. Cada escenario HTTP usa proveedores de prueba, el modo integrado, 17 cuentas por grupo, fotos sintéticas de 12 kB, tres tareas con tres asignaciones cada una y 125 eventos en el primer grupo. Se corrige el token sintético a 32 bytes aleatorios hexadecimales porque main rechazaba el anterior con 401. Se miden primera lectura, diez rondas calientes, lecturas simultáneas y diez rondas de PATCH con el mismo título. Las mutaciones incluyen trabajo asíncrono hasta el corte de 100 ms. La primera lectura se refiere a caché del proceso, nunca a suspensión real. Los contadores son del driver, no incluyen sentencias internas de funciones PostgreSQL. Los EXPLAIN ANALYZE locales solo exportan contadores. BENCH_RECOVERY usa clones adicionales, el LOGIN de Delivery y el observador de proveedores de pruebas. Excluye calendario y readiness de la suma de recuperación y exige cero envíos. No registrar logs crudos como resultados.

En otro clúster con los mismos datos, usar BENCH_STRESS=1 para sustituir las rondas normales por dos validaciones de sesión simultáneas por grupo, creación de un campamento, dos editores contra la misma versión (un 200 y un 409), tres rondas de creación de tareas con diez responsables y lectura desde dos clientes que deben observar la edición ganadora. La pausa hasta estabilizar el contador SQL es una heurística del banco local. No prueba confirmaciones del proveedor. Los clientes usan sesiones sintéticas, no un inicio interactivo de OAuth.

## pg_stat_statements

No se instaló ninguna extensión. En el PostgreSQL 17 de prueba con precarga y compute_query_id en auto se comprobó disponibilidad de la versión 1.11 y ausencia de instalación. El binario local de PostgreSQL 18.7 no incluía esa biblioteca. El coste real del seguimiento queda sin medir. Con aprobación, validar primero en una rama aislada de PostgreSQL 18 con el mismo plan de Neon. Comprobar disponibilidad, precarga y compute_query_id. Si falta precarga, consultar la configuración soportada por Neon antes de cualquier reinicio. Usar el propietario autorizado solo en mantenimiento para CREATE EXTENSION IF NOT EXISTS pg_stat_statements. No conceder pg_read_all_stats ni acceso al texto de consultas a servicios runtime. Consultar con una identidad de diagnóstico controlada, sin exportar query, parámetros o identificadores personales.

```sql
SHOW shared_preload_libraries;
SHOW compute_query_id;
SELECT default_version, installed_version FROM pg_available_extensions
WHERE name='pg_stat_statements';
-- Solo tras habilitación autorizada
SELECT stats_reset, dealloc FROM pg_stat_statements_info;
SELECT queryid, calls, total_exec_time, mean_exec_time, rows,
       shared_blks_read, shared_blks_hit,
       shared_blks_hit::numeric / nullif(shared_blks_hit + shared_blks_read,0) AS hit_ratio,
       shared_blks_dirtied, shared_blks_written, wal_records, wal_bytes,
       temp_blks_read, temp_blks_written
FROM pg_stat_statements
WHERE dbid=(SELECT oid FROM pg_database WHERE datname=current_database())
ORDER BY total_exec_time DESC LIMIT 50;
```

Repetir ordenando por calls. Guardar deltas por base, rol, toplevel y queryid en almacenamiento restringido durante la ventana de estudio, exportando solo agregados. Descartar diferencias si cambian stats_reset, entradas expulsadas, versión o identidad de consulta. No resetear estadísticas compartidas. No suponer persistencia entre reinicios. Comparar CPU, p95 y throughput con la misma mezcla antes y después, dejando seguimiento de planificación desactivado inicialmente. No sondear una base suspendida para obtener estas métricas.

## Despliegue, reversión y seguimiento

1. Requiere autorización. Mantener Launch, Frankfurt, 0,25–1 CU y 300 s. Sin migraciones. Verificar los resultados de CI y la configuración de los tres servicios. Conservar imagen y variables previas. En preproducción con proveedores de prueba interrumpir Delivery durante un lease y perder una señal tras COMMIT. Validar reanudación, número de aceptaciones por clave, grupos y tiempos.
2. Actualizar primero una instancia de Delivery y comprobar arranque, outbox, purga, envíos y calendario. Después actualizar Identity y HTTP. El protocolo de wake es compatible. Detener ante errores de autorización, mezcla de grupos, acumulación de pendientes, duplicados, pérdida de entregas o regresión reproducible de latencia.
3. Revertir imágenes a las versiones registradas, sin borrar leases, colas ni recibos. Verificar la reconciliación al arrancar y tras la expiración de leases. Comparar confirmaciones de proveedor con registros persistidos antes de reintentar manualmente.
4. El proceso externo cada cuatro horas debe consultar la API de consumo de Neon por rama y proyecto en UTC, con compute_unit_seconds y public_network_transfer_bytes. Releer intervalos cerrados para absorber retrasos y deduplicar por rama, métrica y hora. Dividir CU-s por 3600. Archivar las horas antes de los siete días de retención de esa granularidad. Mantener la credencial fuera de runtime. Correlacionar eventos de arranque/suspensión del proveedor si están disponibles, despliegues, diagnósticos HTTP, peticiones, operaciones de usuario y jobs. Si solo hay intervalos horarios, etiquetar las activaciones y ventanas como estimadas. No sumar solapamientos ni imputar horas mixtas a un solo actor.
5. A 24 h comprobar entregas, errores y recuperación. A 72 h revisar noches, p95 y reintentos. A 7 días emparejar días de la semana y separar campañas, despliegues y actividad. A 30 días recalcular coste y coste marginal por grupo activo. En los cuatro cortes comparar CU-h, ventanas, transferencia, sesiones agregadas, solicitudes por operación, p50/p95/p99 en caliente y tras suspensión, antigüedad de pendientes, aceptaciones, fallos, CPU y memoria Railway. Normalizar por volumen y mezcla. Para probar causalidad comparar ventanas equivalentes en una rama de ensayo sin tráfico con y sin el disparo de recuperación, con otros trabajos idénticos y sin sondeos SQL. Nunca suspender la recuperación en producción como experimento.

## Comprobaciones finales y riesgos pendientes

Tras cerrar Chromium se repitió la comparación con 10 grupos y los dos órdenes de ejecución, en bases nuevas. En la tabla se expresa siempre main → candidata. Cada tanda tiene 100 lecturas calientes, 10 concurrentes y 100 mutaciones.

| p95 en ms | Primero main | Primero candidata |
| --- | ---: | ---: |
| Primera lectura por grupo | 91,38 → 63,72 | 45,42 → 47,52 |
| /data caliente | 20,86 → 22,18 | 20,93 → 21,25 |
| /data concurrente | 103,00 → 122,38 | 125,54 → 127,46 |
| PATCH de título | 29,08 → 21,21 | 24,09 → 22,89 |

El p95 caliente empeoró 1,32 y 0,32 ms en esas muestras. La concurrencia también empeoró, en especial en la primera tanda. No se da por cumplido el objetivo de latencia. Repetir con más tandas, TLS, mezcla representativa y CPU reservada antes de un despliegue. Los resultados aislados están en local.isolated del JSON. El primer registro de la línea base anterior a las modificaciones de servidor está en local.initialBaseline. Las matrices se recogieron durante el desarrollo. Las dos tandas aisladas corresponden al código final.

- Se ejecutó la suite completa por el cambio transversal en planificación, contexto y entregas. Pasaron 214 casos en la segunda ejecución completa con PostgreSQL 17 real y restauración en contenedor. Tras los últimos ajustes pasaron 53 pruebas de API, grupos y PostgreSQL, y 11 de IdleJobs y métricas, incluida la nueva de fallo por grupo. Se ejecutaron TypeScript y los dos builds de producción. Se mantuvieron los workflows.
- La pasada general de Playwright durante el desarrollo dio 230 aprobadas, un fallo de navegación durante una reconstrucción de dist y una omisión condicional por falta de la versión antigua de PDF. En un segundo proceso, con dist estable, P2_BASELINE_DIST apuntando al build de `9a30856` y P2_ARTIFACT_DIR temporal, se ejecutaron y pasaron los cuatro casos de evaluation-dimensions.spec.ts. No se desactivaron aserciones. No se repitió toda la matriz de navegador tras el último cambio de servidor.
- La cobertura incluye recuperación tras reinicio de Delivery, leases, push, correo, aislamiento y rollback, flujos Google y correo de prueba, sincronización, offline, evaluaciones e informes. El caso de estrés PDF tuvo 13 700 respuestas. La comparativa histórica de PDF comprueba el informe existente y no representa una ganancia de V2. Los escenarios de interfaz, reunión, evaluaciones y acceso interactivo se ejecutaron en sus fixtures propios, sin cruzarlos con los cinco tamaños de la matriz SQL.
- No se ejecutó una suspensión real de Neon, una prueba aislada de 24 horas reales, una prueba de partición de red con varias réplicas ni una campaña con proveedores reales. La comprobación de pg_stat_activity en el contenedor tras las pruebas dio cero conexiones idle in transaction. No demuestra ausencia de interbloqueos bajo cualquier carga. No se han cambiado servicios, roles ni extensiones de producción.
