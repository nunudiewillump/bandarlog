# Evaluaciones multidimensionales de Bandarlog

## Publicación y respuesta

Desde **Plantillas de evaluación → Asignar evaluación**, elige un proyecto y revisa la asignación antes de publicar. **Cerrar y evaluar** usa el mismo formulario de asignación personal con el proyecto preseleccionado. Los flujos anteriores de evaluación de grupo y respuesta colectiva siguen disponibles.

La plantilla define si cada sección pertenece al proyecto, se repite por comisión del participante o se aplica a comisiones elegidas para esa sección. Elegir destinatarios de una comisión filtra a las personas. Las preguntas de comisión ordinarias siguen aplicándose a todas las pertenencias de esas personas dentro del proyecto. Las secciones específicas tienen su propia selección.

El servidor deduplica las personas al combinar las pertenencias directas y las de las comisiones activas. La revisión muestra la lista, la carga mínima y máxima, el modo, el plazo y las comisiones vacías. La publicación comprueba de nuevo la pertenencia y recalcula la huella de la revisión. Si cambió, el formulario solicita otra revisión. El identificador de publicación permite repetir la petición con los mismos datos. La publicación asociada a un cierre también conserva el recibo de mutación del cierre.

La persona recibe una asignación. General y las comisiones son bloques dentro de ella. El formulario monta los campos de una sección a la vez, conserva los valores al navegar y guarda el borrador completo mediante una sola escritura con control de revisión. Al enviar, valida todos los bloques y enfoca la primera respuesta obligatoria pendiente. El guardado explícito evita tráfico de escritura durante la captura. Un autoguardado eventual tendría que agrupar cambios y resolver los conflictos entre pestañas y entre el borrador y el envío definitivo.

## Almacenamiento y despliegue

La migración `0063_evaluation_dimensions` incorpora un diseño de publicación opcional con el nombre del proyecto y las instancias de sección. Una instancia referencia a una sección de la versión inmutable e identifica el ámbito y el nombre de la comisión al publicar. La asignación guarda los identificadores de instancia, las pertenencias y el nombre de la persona en ese momento. El cuestionario usa claves `instancia:pregunta`, por lo que Guardar en Material y en Logística modifica valores distintos. La plantilla se guarda una vez por versión.

Una publicación sin diseño de ámbito sigue usando las claves de pregunta originales. Se mantienen los borradores, anexos, memorias, comparativas y referencias de cierres históricas. Las nuevas publicaciones independientes siguen abiertas hasta su plazo aunque cambie el estado del proyecto. El cierre y la evaluación vinculada se confirman juntos y siguen el plazo de reapertura de 15 días.

La plantilla base conserva el límite de 80 preguntas y 96 KB. La expansión solo está acotada por las pertenencias aplicables y el tamaño de la respuesta. Las respuestas multidimensionales tienen un presupuesto de 4 MiB por persona, con un analizador HTTP de 5 MiB después de autenticar y comprobar CSRF. Las asignaciones se insertan por lotes de parámetros sin un máximo de participantes por publicación. Las evaluaciones anteriores conservan su presupuesto de respuesta de 96 KB.

Aplica la migración antes de iniciar la versión de la API con evaluaciones activas. Esta entrega se validó en bases sintéticas. Para revertir antes de crear datos multidimensionales, vuelve a la versión anterior de la aplicación y conserva la migración aditiva aplicada. Si ya hay publicaciones nuevas, conserva los datos y la API capaz de leerlos. En un incidente, la bandera existente permite retirar temporalmente el módulo completo mientras se corrige la versión. Borrar las columnas o volver al lector anterior con publicaciones activas dejaría cuestionarios expandidos inaccesibles.

## Resultados, privacidad e impresión

La ficha calcula participación global por asignación y participación por ámbito por sus instancias. Los denominadores de omisiones se obtienen de las asignaciones enviadas que incluían la pregunta. La comparativa de comisiones empareja instancias de la misma pregunta original. Las conclusiones y acciones pueden asociarse a General o a una comisión.

La modalidad anónima separa respuestas de cuentas y separa los ámbitos entre sí al guardar. Coordinación recibe valores agregados con supresión de celdas raras y no recibe participación de comisiones en publicaciones anónimas. Las respuestas abiertas anónimas permanecen privadas. Administración puede solicitar el anexo de una evaluación identificada o colectiva que ya haya vencido. Cada petición del anexo conserva el registro de acceso existente.

El informe usa A4 horizontal, índice, numeración, identidad y pañoleta del grupo. La vista completa arranca con portada, gráficos, acciones y el anexo cuando está autorizado y se confirma. Se pueden seleccionar ámbitos o abrir el informe agregado directamente. Los códigos de persona del PDF solo existen dentro de un informe identificado. Las matrices repiten encabezados por bloque horizontal y usan leyendas de opciones y fechas. Las respuestas abiertas conservan el contenido y se agrupan por pregunta y ámbito. El navegador genera el PDF sin persistirlo en la base de datos.

## Pruebas y alcance de las mediciones

Las evidencias y mediciones están en [artifacts/p2-multidimensional](../artifacts/p2-multidimensional/README.md). La prueba de navegador levanta una API y una vista de producción locales con datos sintéticos. Obtiene el anexo auditado, verifica las claves y los valores del informe y compara las filas extraídas del PDF con las matrices y comprueba el texto íntegro de las respuestas cortas y largas sintéticas. La fixture también compara la función SQL anterior con la nueva sobre el mismo control histórico de 96 personas, y guarda el tamaño de las columnas medidas con `pg_column_size`.

Se usaron Chromium, PostgreSQL 17 y PGlite locales. Las cifras de almacenamiento representan el tamaño de columnas en el motor local. La latencia y la memoria del navegador representan un único equipo de pruebas. No se midieron la latencia remota ni la facturación de Neon ni se hicieron cambios de producción. La comparación con el prototipo de 25 páginas es orientativa porque se desconoce su mezcla exacta de tipos y longitud de textos.

## Portadas por comisión

El PDF empieza cada comisión en una página nueva y sitúa los resultados y las respuestas debajo de la portada. Las respuestas abiertas se agrupan bajo el encabezado de su pregunta. La portada toma el icono del catálogo que muestra Bandarlog, con el icono registrado de la comisión como alternativa si el catálogo ya no está disponible para ese ámbito.

La migración 0064 permite que el anexo auditado incluya los nombres de las personas asignadas aunque todavía no hayan enviado la evaluación. Sus borradores se mantienen privados. Los nombres se restringen al anexo autorizado. Los informes agregados y anónimos conservan la portada y el icono con la información que permite cada modalidad.
