# Google Calendar y Outlook: sincronización con consentimiento

**Flujo:** elegir proveedor → Sincronizar → autorizar → calendario secundario Bandarlog. Sin copiar enlaces. La autorización se solicita una vez por conexión; las tareas se actualizan desde Bandarlog. Apple y el feed ICS no cambian.

## Alcance de este PR
Incluye adaptadores, rutas de consentimiento, controles de Perfil, almacenamiento cifrado, cola duradera en el emisor y sincronización en calendario secundario. Las pruebas SQL y los proveedores simulados no sustituyen una prueba de consentimiento real. Por defecto está inactivo, sin cambios para Apple.

## Pendiente antes de habilitar los botones
1. Registrar clientes web separados del login en Google Cloud y Microsoft Entra, bajo cuentas del proyecto. Google: habilitar Calendar API y pedir solo calendar.app.created; Outlook: delegación Calendars.ReadWrite + offline_access, con cuentas personales y organizativas. Configurar callbacks HTTPS exactos y guardar los secretos en el gestor de despliegue, no en código ni chat.
2. Montar POST de inicio autenticado y con CSRF. Usar la migración 0063 y el controlador para guardar y consumir el state una sola vez, vinculado a usuario, grupo, proveedor y sesión. Validar el flujo en PostgreSQL con actores y sesiones reales. Callback fijo, sin redirecciones arbitrarias, sin registrar secretos ni query de callback. No ampliar el login existente.
3. Guardar una conexión por usuario, grupo y proveedor. Cifrar los tokens con una clave separada y versionada, sin exponerlos al cliente. Guardar el ID del calendario secundario creado por Bandarlog; jamás aceptar el ID de destino del navegador. La desconexión detiene trabajos y borra credenciales locales, e informa de qué sucede con los eventos exportados.
4. Reutilizar la proyección y permisos del feed para sincronizar solo tareas visibles. Primera carga y cambios posteriores mediante trabajos deduplicados de la cola existente, sin polling adicional. Procesar por lotes, controlar reintentos y 429, y pedir reconexión ante revocación. No crear un segundo calendario automáticamente si la respuesta de creación se pierde.
5. Alta, actualización y baja: ID de evento estable en Google; transactionId en la creación de Outlook e ID devuelto por Graph para actualizar o borrar. Sin asistentes, recordatorios ni datos de descripción. Al perder acceso, retirar los eventos gestionados que ya no resultan visibles. Mostrar éxito solo tras confirmar creación y primera sincronización.
6. Probar con dos cuentas de prueba reales antes de desplegar: consentir/cancelar, crear, editar, borrar, revocar, reconectar, cambios de grupo y de horario. Verificar que el calendario personal queda intacto y que el feed de Apple sigue funcionando. Activación por proveedor después de medir el coste de la cola.

Fuentes: [Google OAuth](https://developers.google.com/identity/protocols/oauth2/web-server), [permisos de Google Calendar](https://developers.google.com/workspace/calendar/api/auth), [Microsoft OAuth](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow), [crear calendarios con Graph](https://learn.microsoft.com/en-us/graph/api/user-post-calendars?view=graph-rest-1.0).

## Configuración previa a activar en pruebas
- HTTP y entrega usan sus propios clientes de calendario (no los del login), y el mismo keyring versionado exclusivo del calendario, guardado en un gestor de secretos: `CALENDAR_PROVIDER_ACTIVE_KEY` y `CALENDAR_PROVIDER_KEYRING`. Cada proveedor tiene su propio `CALENDAR_GOOGLE_*` o `CALENDAR_OUTLOOK_*` (`ENABLED`, `CLIENT_ID`, `CLIENT_SECRET`).
- Registrar los callbacks exactos HTTPS `/oauth/calendar/google/callback` y `/oauth/calendar/outlook/callback`. Verificar con marcadores ficticios que no se guardan las consultas de callback en el proxy. No usar credenciales reales hasta verificarlo.
- Aplicar 0063–0064 sin seed primero en una base aislada. Publicar el emisor y HTTP con `CALENDAR_PROVIDER_SYNC_DEPLOY_READY` solo en el entorno ensayado; no activar en producción sin validar consentimiento e ida/vuelta para ambos proveedores.
- Desconectar detiene las actualizaciones y elimina el token local. Los eventos ya enviados permanecen en el calendario externo. Si una creación es incierta, el trabajador conserva el estado para revisión en lugar de duplicar eventos.
