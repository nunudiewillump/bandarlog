# Evaluaciones P2.1

La revisión parte del commit 8bb9904. El PR #96 aportó las preguntas por ámbito y el cálculo de agregados, el #100 conservó la fecha del primer envío durante la edición, el #101 definió la recuperación de proyectos y el #102 incorporó la planificación de entregas en reposo.

## Uso y permisos

Administración y Coordinación acceden a Evaluaciones desde la barra lateral o inferior. En pantallas estrechas el icono de columnas lleva el texto «Evaluar» y el nombre accesible «Evaluaciones». En la ruta del grupo, `?view=evaluations` abre el listado, `&evaluation=templates` abre las plantillas y `&evaluation=<id>` abre la gestión de un caso. Las notificaciones usan `?evaluation=<id>` para abrir la respuesta asignada en Inicio.

Una plantilla publicada conserva su versión al editar el borrador. Desde Nueva evaluación se elige una plantilla y se selecciona una fecha de cierre de Madrid. La respuesta colectiva tiene una única persona representante. El detalle muestra participación, pendientes y acciones según el estado. Las respuestas individuales se consultan bajo demanda con registro de acceso. El PDF utiliza las estadísticas y el texto agrupado por pregunta. El contenido escrito puede incluir información identificativa que deberá revisar el grupo antes de difundirlo.

## Integridad y compatibilidad

- La migración 0067 añade un corte de consolidación, una marca de cancelación y una revisión para los avisos. Reutiliza el historial de plazos para las transiciones explícitas. El vencimiento natural se deriva del reloj de PostgreSQL, incluso si el servidor estuvo apagado.
- El cambio de estado bloquea la fila y comprueba el plazo y la revisión anteriores. El disparador de respuestas toma un bloqueo compartido y rechaza las ediciones de envíos anteriores al corte. La reapertura no cambia el proyecto.
- La participación se calcula con las asignaciones actuales. Hasta el nuevo cierre, los agregados y la consulta individual filtran los envíos por el último corte. Las conclusiones y las acciones permanecen vinculadas a la misma evaluación. Una cancelación conserva el corte previo si existe.
- El flujo de recuperación de proyectos sigue siendo independiente. Las evaluaciones canceladas y las anónimas vencidas quedan excluidas de la recuperación. Se conservan las respuestas anónimas históricas y sus umbrales.
- Los permisos de gestión se comprueban en la API y las funciones de PostgreSQL. Las políticas de usuario siguen limitando las asignaciones al titular. Los datos del módulo se sirven con caché desactivada.

## Avisos y coste

Cada asignación nueva programa en la misma transacción la publicación y, si aún está en el futuro, el aviso de las 18:00 de Madrid del día anterior al cierre. Cada revisión del plazo invalida los trabajos anteriores. Los avisos desactualizados se descartan al procesarlos. El envío exige que la persona siga activa, asignada y pendiente, que la evaluación admita respuestas y que las preferencias lo permitan. El canal de dispositivo depende además de la suscripción del navegador. Se usan las colas independientes de correo y push con claves deterministas por grupo, evaluación, evento, revisión y participante. No hay barrido retroactivo.

La publicación escribe hasta dos registros por destinatario en cada cola. El planificador existente procesa lotes y vuelve a comprobar la elegibilidad en cada intento. Se añade una lectura de validación por aviso procesado. El listado devuelve hasta 30 filas sin contenido de respuestas. La ordenación y el desplazamiento pueden costar más en grupos con históricos extensos. La aplicación no sondea periódicamente el listado.

En PostgreSQL 17 local, EXPLAIN ANALYZE utilizó la clave primaria de asignaciones para el recuento y los índices parciales de ambas colas para consultas de mínimo por grupo. En la prueba sintética de 96 personas, el detalle agregado ocupó 265 994 bytes y la consulta nominal separada 1 275 973 bytes. Exportar evita esa segunda descarga. Son mediciones locales, sin extrapolación a facturación ni latencia de Neon.

## Despliegue y recuperación

1. Crear un punto de restauración y probar la actualización en una copia. Detener temporalmente escrituras de evaluaciones y emisores antiguos durante el cambio de contrato.
2. Ejecutar `npm run db:migrate` como trabajo de mantenimiento con `MIGRATION_DATABASE_URL`. Comprobar que `select bandarlog_api.runtime_contract_version()` devuelve 67. El emisor necesita la nueva columna de planificación incluso si el módulo está desactivado.
3. Actualizar API, emisor y cliente de forma coordinada. Habilitar `EVALUATION_TEMPLATES_ENABLED=true` y `GROUP_EVALUATIONS_ENABLED=true` en la API y `GROUP_EVALUATIONS_ENABLED=true` en el emisor. Mantener el transporte, las claves de notificaciones y la URL canónica del grupo.
4. Verificar en un grupo de prueba la recepción, la fecha de Madrid, el cierre y el PDF. Antes de reanudar entregas comprobar los trabajos pendientes.
5. Ante errores, detener los emisores y desactivar ambos flags en la API. Conservar las colas, las revisiones y el historial. Corregir hacia delante sobre 0067. Para volver al contrato anterior, restaurar la copia en una rama aislada, reconciliar las escrituras posteriores y verificar los envíos ya realizados antes de cambiar de versión. El cliente anterior desconoce cancelaciones y cortes de reapertura.

## Evidencias sintéticas

[Escritorio](evaluaciones-1366.png) · [Móvil](evaluaciones-390.png) · [Informe breve](evaluacion-ejemplo.pdf) · [Informe por comisiones](informe-comisiones.pdf)
