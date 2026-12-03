# Google Calendar y Outlook: sincronización con consentimiento

**Flujo:** elegir proveedor → Sincronizar → autorizar → calendario secundario Bandarlog. Sin copiar enlaces. La autorización se solicita una vez por conexión; las tareas se actualizan desde Bandarlog. Apple y el feed ICS no cambian.

## Alcance de este PR
Base de los dos conectores: OAuth con state y PKCE, intercambio y renovación, creación del calendario secundario y fechas de día completo. No se conecta al runtime. Las pruebas utilizan respuestas simuladas. El helper no valida ni consume state: eso corresponde a las rutas de integración.

## Pendiente antes de habilitar los botones
1. Registrar clientes web separados del login en Google Cloud y Microsoft Entra, bajo cuentas del proyecto. Google: habilitar Calendar API y pedir solo calendar.app.created; Outlook: delegación Calendars.ReadWrite + offline_access, con cuentas personales y organizativas. Configurar callbacks HTTPS exactos y guardar los secretos en el gestor de despliegue, no en código ni chat.
2. Montar POST de inicio autenticado y con CSRF. Guardar state de un solo uso, PKCE y caducidad breve, vinculados a usuario, grupo, proveedor y sesión. Consumir state atómicamente y volver a comprobar pertenencia antes de canjear. Callback fijo, sin redirecciones arbitrarias, sin registrar secretos ni query de callback. No ampliar el login existente.
3. Guardar una conexión por usuario, grupo y proveedor. Cifrar los tokens con una clave separada y versionada, sin exponerlos al cliente. Guardar el ID del calendario secundario creado por Bandarlog; jamás aceptar el ID de destino del navegador. La desconexión detiene trabajos y borra credenciales locales, e informa de qué sucede con los eventos exportados.
4. Reutilizar la proyección y permisos del feed para sincronizar solo tareas visibles. Primera carga y cambios posteriores mediante trabajos deduplicados de la cola existente, sin polling adicional. Procesar por lotes, controlar reintentos y 429, y pedir reconexión ante revocación. No crear un segundo calendario automáticamente si la respuesta de creación se pierde.
5. Alta, actualización y baja: ID de evento estable en Google; transactionId en la creación de Outlook e ID devuelto por Graph para actualizar o borrar. Sin asistentes, recordatorios ni datos de descripción. Al perder acceso, retirar los eventos gestionados que ya no resultan visibles. Mostrar éxito solo tras confirmar creación y primera sincronización.
6. Probar con dos cuentas de prueba reales antes de desplegar: consentir/cancelar, crear, editar, borrar, revocar, reconectar, cambios de grupo y de horario. Verificar que el calendario personal queda intacto y que el feed de Apple sigue funcionando. Activación por proveedor después de medir el coste de la cola.

Fuentes: [Google OAuth](https://developers.google.com/identity/protocols/oauth2/web-server), [permisos de Google Calendar](https://developers.google.com/workspace/calendar/api/auth), [Microsoft OAuth](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow), [crear calendarios con Graph](https://learn.microsoft.com/en-us/graph/api/user-post-calendars?view=graph-rest-1.0).
