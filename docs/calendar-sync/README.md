# P5 · Sincronización de calendarios

En **Perfil → Calendarios**, cada cuenta puede activar un enlace de suscripción de solo lectura para su grupo. La selección inicial incluye sus tareas asignadas. También puede incluir sus comisiones y proyectos, limitar cada opción a ámbitos concretos y combinar filtros. Un cambio de preferencias conserva el enlace. Las consultas externas se distinguen de la activación y la generación del enlace.

## Alcance y permisos

- Una suscripción por cuenta y grupo. Una persona con varias cuentas de grupo gestiona cada suscripción desde el grupo correspondiente.
- La selección mantiene la visibilidad de tareas de `actor_commission` y `/api/data`. Se consideran propios los proyectos con pertenencia directa o a través de una comisión activa. La pertenencia a un proyecto por sí sola no concede visibilidad de una comisión ajena. Administración y Coordinación conservan su visibilidad global, y las opciones «mis» aplican la pertenencia descrita.
- Los eventos representan tareas abiertas y con vencimiento. Conservan su fecha incluso si están vencidas o bloqueadas. Las tareas completadas o eliminadas desaparecen del feed. Una reapertura conserva el UID.
- El proveedor recibe únicamente los metadatos incluidos en el evento. El enlace a la ficha utiliza `/g/<id-privado-del-grupo>/?task=<id>` y pasa por los controles habituales de Bandarlog.

## Publicación y seguridad

- La migración `0060_calendar_sync` añade dos tablas en el esquema privado `bandarlog_api`, un índice parcial de tareas abiertas y funciones con permisos explícitos. Las reglas de aislamiento vigentes y los permisos de escritura de tareas se mantienen. La configuración reutiliza la sesión y el CSRF del grupo.
- `GET` y `HEAD /api/calendar/feed.ics?key=<credencial>` se atienden en el componente HTTP, con HTTPS y el host canónico en producción. La ruta fija mantiene el token fuera del campo de ruta de las métricas de aplicación. La credencial tiene 256 bits aleatorios y PostgreSQL recibe únicamente su SHA-256. El enlace se muestra tras emitirlo o regenerarlo. Si se pierde, otra sesión no puede recuperarlo y puede sustituirlo mediante regeneración.
- Cada petición comprueba la credencial, la vigencia del grupo y de la cuenta y la visibilidad actual antes de responder, incluso ante `If-None-Match: *`. La revocación cubre las peticiones posteriores a su confirmación. Un proveedor puede conservar datos anteriores y una respuesta que ya estuviera en curso puede terminar.
- El feed no usa una caché compartida. Los límites por IP y por enlace se aplican por instancia, con hasta 16 generaciones simultáneas. Las respuestas incluyen `Cache-Control: private, no-store`, `Referrer-Policy: no-referrer` y ETag. Los logs de aplicación contienen eventos y rutas fijas. El proxy de entrada debe omitir la cadena de consulta en sus propios registros.
- ICS escapa texto y pliega a 75 octetos sin partir caracteres UTF-8. Las fechas se resuelven en Europe/Madrid y el fin exclusivo avanza un día civil. El UID se deriva del identificador inmutable de la tarea. El ETag se deriva del feed completo. `DTSTAMP` y `LAST-MODIFIED` usan la versión de la tarea, y los cambios de metadatos relacionados también cambian el ETag. El feed no contiene invitaciones, alarmas ni videollamadas.

## Consumo y métricas

Una sola llamada SQL indexada por consulta aceptada. La selección cruza los permisos y las responsabilidades en bloque, sin consultas por tarea. La primera consulta válida se registra en la misma llamada y la última consulta se actualiza como máximo una vez por hora y enlace. Una respuesta 304 evita el cuerpo HTTP, aunque vuelve a consultar Neon y generar la representación para validar datos y permisos actuales.

La pestaña **Métricas** de la administración global distingue cuentas habilitadas, grupos, enlaces vigentes que se han consultado y actividad de 7/30 días. Los contadores operativos son acumulados desde la activación y se escriben por lotes de hasta un minuto iniciados por tráfico. Pueden perderse en un reinicio abrupto o un fallo de persistencia. El volumen refleja bytes del cuerpo ICS, sin cabeceras ni 304. Las métricas se leen con una sesión global de Administración, sin guardar URLs privadas ni inferir proveedores. No hay cron, polling, sincronización activa, dependencias nuevas ni servicios de pago nuevos.

El escenario automatizado en PGlite consultó y serializó 1.501 eventos sintéticos y produjo 1.338.356 bytes de ICS. La duración en una ejecución local fue de aproximadamente 170 ms. La carga de Neon y Railway dependerá del número de enlaces activos, la frecuencia de los proveedores y el contenido. Cada consulta puede reactivar un compute suspendido. Las cifras locales no son una medida de CU-h, egress ni consumo del contenedor productivo.

## Diseño y pañoletas

Calendarios presenta las cuatro opciones en botones y muestra solo las instrucciones seleccionadas. La opción de Apple abre el enlace original del feed en el navegador (HTTPS en producción), sin cambiar de esquema. Copiar el enlace queda como alternativa. La mascota es un único mono 2D con el calendario. En escritorio está en la cabecera y en móvil aparece al generar el enlace, debajo de los controles.

Las poses oficiales toman los dos colores activos del grupo mediante el componente compartido. El saludo aparece en la preparación de Inicio y en la presentación. La trompeta aparece en la presentación y la celebración del tutorial. La liana aparece al completar una tarea y en la presentación. La pose de evaluación aparece en Inicio. Perfil y los documentos de evaluación comparten la pañoleta vectorial. La página pública usa identidad de marca porque se visita antes de elegir un grupo.

El diseño representa la pañoleta enrollada, con el primer color como base, franjas diagonales del segundo, dos puntas y el nudo de la amistad. En la pose con trompeta, el brazo oculta el nudo.

La matriz compara Rosales, verde/dorado, azul/coral y blanco/negro. Chromium comprueba que cada combinación de pose y paleta contenga los dos colores.

![Matriz de colores y todas las poses](panoletas-por-grupo.png)

| Móvil antes de activar | Móvil con enlace | Escritorio con enlace |
| --- | --- | --- |
| ![Calendarios en móvil antes de activar](perfil-movil-inicial.png) | ![Calendarios en móvil con enlace y el mono debajo](perfil-movil.png) | ![Calendarios en escritorio con el mono en cabecera](perfil-escritorio.png) |

![Métricas de adopción en Administración con datos de prueba](administracion.png)

## Despliegue tras revisión

1. Aplicar la migración en una rama de Neon de pruebas con datos sintéticos. Usar la vía de mantenimiento existente, `npm run db:migrate` con `MIGRATION_DATABASE_URL` fuera del runtime. El contrato SQL pasa a 60 para los componentes que habilitan la función.
2. En un entorno autorizado de Railway, verificar con una credencial sintética que el proxy entrega HTTPS en el host canónico y que ni la URL completa ni el valor del parámetro aparecen en logs, trazas, APM o analítica. Railway documenta el campo `path`; debe verificarse qué valores retiene la instancia configurada. Comprobar también que ninguna regla de caché permite servir el feed sin llegar al backend. [Logs HTTP de Railway](https://docs.railway.com/cli/logs)
3. Configurar `CALENDAR_SYNC_ENABLED=true` en los componentes HTTP e identidad del entorno de prueba. La interfaz se habilita en HTTP y la lectura de métricas en identidad. Confirmar suscripción real, actualización, cambios de permisos y revocación en Apple Calendar, Google Calendar web y Outlook web. En iPhone (Safari y PWA) y Mac, comprobar que el botón abre el feed sin el aviso de dirección no válida y que Calendario permite suscribirse. Probar también el pegado manual. Registrar también latencia, consultas, egress y comportamiento de suspensión con carga de prueba. [Apple](https://support.apple.com/es-es/102301) · [Google](https://support.google.com/calendar/answer/37100?hl=es) · [Outlook](https://support.microsoft.com/en-us/outlook/import-or-subscribe-to-a-calendar-in-outlook-com-or-outlook-on-the-web)
4. Aplicar la migración y activar los componentes productivos únicamente tras la revisión y las verificaciones anteriores. Las cuentas existentes y nuevas empiezan desactivadas.

Para volver atrás, desactivar `CALENDAR_SYNC_ENABLED` en HTTP e identidad y, si hace falta, volver al artefacto anterior. La migración es aditiva y se conserva. Desactivar la función suspende todos los feeds mientras la configuración está apagada. Para revocar permanentemente todos los enlaces se requiere una operación de mantenimiento explícita antes de reactivar. No restaurar la base ni borrar tareas para revertir el despliegue.

## Verificación

Las pruebas específicas cubren serialización, cambios de fecha y estado, alcance multi-tenant, rotación, consultas condicionales, límites, roles LOGIN en PostgreSQL 17, agregados y el recorrido de navegador. Las capturas usan datos de prueba y ocultan las credenciales. La integración conceptual sigue el procedimiento de suscripción ICS documentado por los proveedores. La conexión con clientes externos y la medición en infraestructura alojada están pendientes.
