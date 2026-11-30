# P4 · Auditoría y diseño de integración

Auditoría sobre `7f0c668` de `main`.

| Área                      | Implementación existente                                                                                                                     | Implicación para P4                                                                                                                              |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| API                       | Express en `server/index.ts`, con enrutamiento privado por grupo                                                                             | Montar las rutas de integración con autenticación propia y conservar las protecciones de las rutas con cookies                                   |
| Tareas                    | `createTask` agrupa escritura, responsables, actividad y notificaciones                                                                      | Compartir la creación y su transacción con la importación                                                                                        |
| Comisiones y responsables | `authorize`, `membership`, `activeAccount` y políticas SQL                                                                                   | Resolver y validar el proyecto y sus miembros en el servidor. Los IDs almacenados son texto y hay IDs históricos que no son UUID                 |
| Pasos                     | `tasks.checklist` y `server/task-checklist.ts`                                                                                               | Crear pasos ordenados con identificadores de servidor y sin marcar                                                                               |
| Sesiones                  | Cookie HttpOnly, CSRF, expiración y control de origen en `server/index.ts`                                                                   | Utilizar la sesión para aprobar la vinculación y revocar permisos desde Bandarlog                                                                |
| Aislamiento PostgreSQL    | `server/group-context.ts`, `server/session-context.ts`, `0022_actor_boundary.sql` y migraciones posteriores                                  | El contexto HTTP actual requiere el secreto de una sesión real. La credencial de integración necesita su propia prueba de actor y alcance en SQL |
| Reintentos                | `withReceipt` usa PostgreSQL y bloquea el recibo en la transacción                                                                           | Persistir el vínculo único entre propuesta y tarea, conservando el vínculo tras revocación                                                       |
| Notificaciones            | `taskMail` y actividades creadas en la transacción de tarea, con entrega posterior                                                           | Ejecutar la entrega después del commit y compartir los deduplicadores existentes                                                                 |
| Administración            | `server/platform-admin.ts`, `server/global-operations.ts`, `src/platform-admin.ts`                                                           | Utilizar la sesión y filtros del panel. Agregar métricas en PostgreSQL y excluir contenido de actas                                              |
| Consumo                   | Pool con contexto transaccional, métricas en `server/metrics.ts` y presencia limitada por día                                                | Reservar cuotas antes del proveedor con una transacción breve. Cerrar la transacción antes de llamar al proveedor                                |
| Pruebas                   | API y PostgreSQL en `tests/api.test.ts` y `tests/groups-postgres.test.ts`. Playwright cubre autenticación, tareas, administración y adopción | Probar la integración contra un proveedor simulado y ejercitar las fronteras bajo los roles reales de PostgreSQL                                 |

## Google Docs

El código del complemento y los pasos de instalación están en la [guía de Google Docs](../integrations/google-docs/README.md).

El complemento de Editor de escritorio admite un panel HTML y `DocumentApp.getSelection()`. El permiso explícito `documents.currentonly` limita el acceso al documento abierto. El envío al servidor se puede hacer con `UrlFetchApp` desde Apps Script y requiere `script.external_request`. El alcance de archivo `drive.file` de los complementos de Workspace permite acceso por archivo con consentimiento. La interfaz de Workspace usa tarjetas, mientras que este flujo necesita controles de revisión y ordenación de pasos en un panel HTML.

- [Tipos de complementos](https://developers.google.com/workspace/add-ons/concepts/types)
- [Complementos de Editor para Docs](https://developers.google.com/workspace/add-ons/editors/docs)
- [Permisos de Editor](https://developers.google.com/workspace/add-ons/concepts/editor-scopes)
- [Selección en Docs](<https://developers.google.com/apps-script/reference/document/document#getSelection()>)
- [Creación, prueba y publicación](https://developers.google.com/workspace/add-ons/how-tos/building-editor-addons)

## Decisiones de seguridad para el gateway

- Vincular mediante autorización en Bandarlog con PKCE S256, redirección registrada, estado verificado y código de un solo uso. Vincular el acceso a actor, grupo, proveedor y permisos. Resolver estos datos en cada operación y antes de escribir. Guardar únicamente el hash de los secretos y revocar en servidor.
- Usar un rol SQL con capacidades acotadas y políticas que comprueben la prueba del actor de integración. Mantener el control actual por grupo y derivar identidad y rol de datos vigentes. El modelo no participa en autorización.
- Volver a validar permisos, proyecto abierto, comisión y cuentas activas al escribir. Coordinar los bloqueos con las operaciones existentes de cierre, cambio de rol y baja. Usar SQL parametrizado y reusar el servicio de tareas. Restringir el contrato a campos explícitos.
- Reservar cuota y concurrencia de forma atómica por usuario, grupo y proveedor. Usar una concesión con vencimiento mayor que el plazo de la llamada de IA. Limitar bytes y tokens antes de llamar y cuantificar los costes en función de los tokens y del modelo.
- Tratar las actas y la salida del modelo como datos. Limitar la respuesta, exigir fragmentos literales y revisar incluso las propuestas que parezcan completas. Renderizar el contenido como texto. Mantener destinos HTTP fijos en configuración y desactivar redirecciones al enviar credenciales.
- Conservar resultados temporales solo durante el tiempo de revisión. Usar huellas con clave para documentos y propuestas. Guardar en auditoría únicamente eventos, contadores y metadatos operativos. Publicar la política de privacidad y comprobar retención y tratamiento de datos del proveedor antes del piloto.

## Consumo previsto

Railway podrá reutilizar el servicio HTTP y la entrega existentes. Cada análisis necesitará una transacción breve para autenticación, lectura y reserva de cuota y otra para confirmar el resultado y actualizar métricas. La memoria por petición será proporcional al límite de entrada y salida. Neon necesitará índices para cuotas y recibos y para la agregación por periodo y grupo. Medir el coste con datos sintéticos y un entorno aislado de PostgreSQL antes de activar el piloto. La limpieza debe aprovechar el mantenimiento existente y evitar polling nuevo.

## Alcance implementado

El contrato y la extracción estructurada son módulos internos. La extracción valida el formato y exige que cada cita exista en el acta. Una cita literal no verifica por sí sola que las inferencias del modelo sean correctas. El complemento de Editor y la pantalla de consentimiento permiten preparar el piloto de análisis. Quedan pendientes la configuración en un entorno de prueba, la importación, las métricas y la verificación en Google Docs. Para publicar harán falta un proyecto de Google Cloud, la configuración de consentimiento y Marketplace y la revisión de Google.

## Tratamiento de datos del proveedor

El adaptador para OpenAI Responses envía el texto seleccionado para analizar, la referencia temporal y el esquema, con herramientas deshabilitadas y `store: false`. OpenAI distingue el estado persistido de los registros de control de abuso. Estos registros pueden conservar contenido durante hasta 30 días en la configuración estándar. Antes del piloto, verificar las condiciones de la cuenta, la región y si el proyecto está autorizado para Zero Data Retention. [Controles de datos de OpenAI](https://developers.openai.com/api/docs/guides/your-data)

## Credenciales de integración

La migración 0060 añade dos tablas con RLS y sin acceso directo desde el runtime. Las funciones SQL vinculan las credenciales a un grupo, proveedor y usuario activo. El grupo debe estar habilitado de forma explícita en PostgreSQL y la variable `P4_INTEGRATIONS_ENABLED=true` debe estar presente en el componente HTTP. Dejar la variable desactivada durante el despliegue inicial.

Los endpoints están bajo la ruta privada del grupo. La aprobación y la desconexión usan la sesión y el CSRF de Bandarlog. El canje usa un código opaco de cinco minutos y PKCE S256. El token vence a las ocho horas. Permite consultar el estado de la conexión y puede incluir autorización expresa para analizar documentos. Un canje correcto reemplaza el token anterior. Eliminar la habilitación de un grupo revoca sus conexiones. Desactivar la variable global suspende las rutas durante la desactivación.

El canje usa una API JSON con PKCE. El panel de Google Docs genera la solicitud y abre la pantalla de consentimiento de Bandarlog en una pestaña aparte. Tras autorizar explícitamente, el usuario copia el código de un solo uso en el panel. La misma página, sin el fragmento de vinculación, permite revocar el acceso. Las credenciales externas requieren una autorización SQL explícita para cada nueva capacidad. Las políticas y funciones del flujo de sesión existente no se han modificado.

## Reserva de consumo

La migración 0061 añade configuración por proveedor con límites diarios por persona, grupo e integración, concurrencia por grupo e integración, tamaño de entrada y salida y presupuesto estimado en microdólares. Cada persona puede tener un análisis en curso por grupo y proveedor. Una fila de configuración serializa las reservas de ese proveedor durante una transacción corta. La llamada de IA comienza tras el commit y dispone de 20 segundos. Su concesión caduca a los 45 segundos y las siguientes reservas pueden avanzar aunque falle el cierre.

El consumo diario usa UTC. La reserva calcula un coste conservador a partir del tamaño en bytes del prompt, el esquema y el contenido serializados, con margen para el protocolo, y del tope de tokens de salida. Los intentos iniciados siguen contando aunque el proveedor falle, ya que el fallo puede ocurrir después de que el proveedor procese la solicitud. Las filas solo contienen metadatos de consumo. Durante las reservas se eliminan las filas del proveedor anteriores a 30 días. Los proveedores inactivos requieren limpieza por el mantenimiento programado.

La configuración inicial de cuotas está vacía. El límite de salida aplicado es el menor entre el máximo del servicio y el máximo fijado en PostgreSQL.

## API de análisis

El componente HTTP necesita `P4_INTEGRATIONS_ENABLED=true`, `P4_OPENAI_API_KEY` y `P4_OPENAI_MODEL`. La clave es un secreto del servicio HTTP. El grupo debe seguir la habilitación descrita arriba y contar con cuotas para el proveedor de integración. Las migraciones 0060 y 0061 del borrador incorporan los alcances antes de su primer despliegue.

Una aprobación con cookie y CSRF puede incluir `allow_analysis: true`. El canje PKCE devuelve `document:analyze` solo cuando consta en el código autorizado. El cliente puede enviar contenido, fecha de referencia y zona horaria a `POST /g/:groupId/api/integrations/google-docs/analysis` con ese token Bearer. El endpoint devuelve propuestas para revisión. La respuesta conserva las sugerencias y añade el identificador del análisis y un identificador por propuesta.

## Identificadores temporales de propuestas

La migración 0062 vincula los identificadores de las propuestas al usuario, grupo y proveedor a través de la reserva de análisis. La publicación vuelve a comprobar el permiso vigente y marca la reserva como completada en la misma transacción. Los identificadores caducan a las 24 horas y se limpian por lotes al publicar; el borrado de reservas también elimina sus identificadores asociados. PostgreSQL solo conserva los identificadores y su caducidad. El texto de revisión se devuelve al cliente en la respuesta.

Estos identificadores permiten comprobar la procedencia de las propuestas cuando se implemente la importación. Todavía falta la confirmación transaccional idempotente.
