# Mapa temporal de proyectos

En **Proyectos → Resumen**, a partir de 1024 px, el mapa permite seguir las tareas visibles de cada comisión y actuar sobre ellas en la cronología. El resumen móvil sigue utilizando su vista habitual.

## Modelo temporal

La versión anterior ya convertía los timestamps a días naturales de Madrid. La pérdida de información procedía del redondeo de coordenadas a bloques de 16 px y de la sustitución del contenido de cada bloque por un solo estado. Además, una tarea terminada podía aportar un vencimiento y una finalización al resumen plegado.

- `project-timeline.ts` representa fechas como días naturales en Europe/Madrid. Conserva los valores de fecha sin hora y convierte los timestamps con zona a la fecha local. La escala es lineal en días, también para los días vacíos.
- Cada tarea aporta un único marcador principal. Las tareas abiertas usan su vencimiento y las terminadas, su finalización registrada. Una tarea terminada sin finalización usa el vencimiento con una etiqueta explícita. Las tareas sin fecha válida quedan disponibles desde **Sin fecha**.
- La fila desplegada muestra la fecha prevista con un círculo hueco cuando difiere de la finalización. Una línea sólida indica finalización anticipada y una discontinua, tardía. Ambos marcadores abren la misma tarea. Si coinciden en el mismo día se muestra un solo marcador.
- La cuadrícula usa fechas reales y etiquetas espaciadas según la escala. **Inicio**, **Fin** y **Hoy** tienen guías propias. El periodo del proyecto tiene un sombreado Forest y se distingue de la preparación y del periodo posterior.

## Marcadores, métricas y navegación

- En escala diaria, dos o tres tareas comparten la misma coordenada horizontal y se apilan en orden estable. Cuatro o más forman un anillo con el total y los segmentos proporcionales por estado. A menor resolución se muestran intervalos explícitos de semana ISO, mes natural o año. Los intervalos parciales que se rozan se colocan en distintas alturas y conservan la coordenada horizontal. El nombre accesible y la tarjeta indican el intervalo y el desglose exacto.
- Los estados conservan color y silueta. El vencimiento utiliza el mismo cálculo que la ficha de tareas y añade un contorno discontinuo. Se cuenta por separado en filtros y desglose.
- Los totales y barras de progreso se calculan sobre el snapshot autorizado. Los filtros de estado y vencimiento se pueden combinar, y la cabecera indica cuántas tareas entran en la selección. **Necesidad de atención** ordena por la cantidad de tareas bloqueadas o vencidas sin contar dos veces una tarea. Los empates se ordenan por bloqueos, vencimientos y orden habitual.
- Se puede desplazar la cronología con trackpad, barra, arrastre de ratón o botones. El zoom mantiene la fecha central cuando el rango de desplazamiento lo permite. **Hoy** centra el día actual y **Proyecto completo** restablece la vista general.
- El modo expandido conserva zoom, filtros, ordenación y comisiones abiertas. Usa la Fullscreen API sobre el documento para mantener disponible la ficha completa y recurre a una vista fija si la API no está disponible. Escape cierra la tarjeta antes de salir cuando el navegador entrega la tecla a la aplicación.

## Tarjetas y permisos

`ProjectMap.tsx` parte del snapshot ya cargado en `main.tsx`. `ProjectMapCard.tsx` muestra una tarjeta por vez, anclada al botón que la abre, con posicionamiento sobre el viewport y scroll interno. El botón de cierre y Escape devuelven el foco al marcador o a su comisión si se ha movido. Una agrupación abre de inmediato la primera tarea según el orden de atención: bloqueada, vencida, pendiente, en curso y terminada. El selector mantiene la secuencia de identificadores mientras la tarjeta está abierta, incluso si una mutación mueve una tarea a otro día. Los detalles y conteos se actualizan desde el snapshot.

La tarjeta comparte `TaskChecklist`, la comprobación de permisos de la ficha y las acciones existentes de estado. Los cambios pasan por el mismo `PATCH /tasks/:id`, con CSRF, recibos de mutación y verificación de versión. Las restricciones del servidor, incluido el ámbito del grupo y las comisiones, siguen siendo la autoridad. Las personas sin permiso, o en proyectos archivados, pueden consultar las tareas visibles. Los conflictos se muestran en la tarjeta. Los cambios en cola se indican como pendientes de sincronización.

## Pruebas y evidencia visual

- `npm run build` verifica TypeScript y construye las variantes web y plataforma.
- 10 pruebas unitarias dirigidas de fechas Madrid, escalas, agrupaciones, checklist, responsables y cola local.
- 7 pruebas API dirigidas de permisos por asignación y rol, bloqueo y finalización, edición, checklist, proyectos archivados, alcance de resúmenes y aislamiento entre grupos.
- 12 recorridos de Playwright sobre mapa y ficha de tareas. Cubre proyectos vacíos, históricos, cortos y extensos, 36 comisiones con 720 tareas, tarjetas en los cuatro bordes, pantallas de 1024 a 1920 px, resumen móvil, actualización en ambas direcciones, rechazo de mutaciones y modos nativo y alternativo de pantalla completa.

Para regenerar las capturas con Chromium y datos sintéticos:

```sh
npm run build
npx playwright test tests/browser/project-map.spec.ts
```

| Escenario | Captura |
| --- | --- |
| Proyecto corto, dos y tres marcadores en vertical y estados vencidos | [Mapa plegado](../../artifacts/project-map/mapa.png) |
| Misma acampada en la versión anterior | [Antes del rediseño](../../artifacts/project-map/anterior-mismo-proyecto.png) |
| Fecha prevista y finalización anticipada o tardía | [Comisión desplegada](../../artifacts/project-map/comision-y-detalle.png) |
| Grupo de cuatro tareas con estados mixtos | [Agrupación mixta](../../artifacts/project-map/agrupacion-mixta.png) |
| Grupo homogéneo de veinte tareas | [Agrupación homogénea](../../artifacts/project-map/agrupacion-homogenea.png) |
| Consulta de tarea y motivo de bloqueo | [Tarjeta individual](../../artifacts/project-map/tarjeta-individual.png) · [Bloqueo](../../artifacts/project-map/bloqueos.png) |
| Proyecto histórico de varios meses | [Cronología extensa](../../artifacts/project-map/varios-meses.png) |
| Pantalla completa y tarjeta junto al borde | [Pantalla completa](../../artifacts/project-map/pantalla-completa.png) · [Borde](../../artifacts/project-map/tarjeta-borde.png) |
| Portátil de 1024 px y móvil de 390 px | [Portátil](../../artifacts/project-map/portatil.png) · [Móvil](../../artifacts/project-map/resumen-movil.png) |
| 36 comisiones y 720 tareas | [Alta densidad](../../artifacts/project-map/alta-densidad.png) |

## Carga y rendimiento

El mapa de escritorio conserva la carga diferida. En móvil no se solicita su módulo al abrir el resumen. El mapa no agrega lecturas para abrir el proyecto, seleccionar una tarea o recorrer una agrupación. Tras una mutación se utiliza la actualización de snapshot de P0. El módulo memoiza la preparación de fechas, comisiones y agrupaciones y no introduce polling de backend, dependencias, tablas ni migraciones.

Comparación contra `7f0c668` con Chromium 154, a 1024 px, el mismo proyecto sintético con 36 comisiones y 720 tareas y tres ejecuciones consecutivas por versión. Las dos medidas de tiempo incluyen navegación o acciones de Playwright, sus esperas y el servidor Vite en desarrollo.

| Medida | Anterior | P1.4 |
| --- | ---: | ---: |
| Abrir el proyecto y detectar las 36 comisiones, mediana | 2.599 ms | 2.698 ms |
| Desplegar 20 tareas y aplicar un nivel de zoom, mediana | 857 ms | 912 ms |
| Lecturas de datos del proyecto hasta completar esos pasos, por ejecución | 1 × `/api/data` | 1 × `/api/data` |
| JavaScript diferido del mapa, gzip | 3,54 kB | 9,11 kB |
| CSS diferido del mapa, gzip | 1,49 kB | 3,01 kB |
| JavaScript de entrada web, gzip | 158,97 kB | 159,12 kB |

Las mediciones de apertura oscilaron entre 2.452 y 3.384 ms en la versión anterior y entre 1.934 y 2.747 ms en P1.4. Las mediciones de despliegue y zoom oscilaron entre 845 y 1.119 ms y entre 861 y 952 ms, respectivamente. Con esta muestra se mantuvo el renderizado por filas sin virtualización. La prueba de tarjetas verifica adicionalmente que recorrer marcadores individuales o grupos no genera lecturas de tareas ni un nuevo snapshot.

## Instrumentación y límites

La infraestructura de adopción existente registra acciones de onboarding con un catálogo propio. Los eventos del mapa necesitarían extender ese catálogo o instrumentar una ruta adicional. Se deja como propuesta futura una medición agregada de aperturas, pantalla completa, tarjetas agrupadas y mutaciones confirmadas, sin contenido de tareas ni eventos de movimiento.

Las medidas son locales a Chromium automatizado con datos sintéticos. No se midieron latencia de Neon, consumo de Railway, hardware móvil físico ni compatibilidad con lectores de pantalla específicos.
