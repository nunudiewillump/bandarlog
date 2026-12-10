# Evidencias del P2 multidimensional

Las imágenes y PDF se generaron en Bandarlog con Chromium y un grupo ficticio. La prueba inicia la API local, aplica las migraciones a una base desechable y carga la aplicación compilada.

## Capturas

- [Asignación a todo el proyecto a 1440 px](01-asignacion-1440.png)
- [Revisión de los destinatarios y la carga por persona a 1440 px](02-previsualizacion-1440.png)
- Una persona con tres comisiones y 65 preguntas a [320 px](03-tres-comisiones-320.png), [390 px](03-tres-comisiones-390.png) y [430 px](03-tres-comisiones-430.png)
- [Cuestionario expandido con muchas preguntas a 1440 px](04-cuestionario-amplio-1440.png)
- [Resultados generales a 1280 px](05-resultados-generales-1280.png)
- [Resultados de Material a 1280 px](06-resultados-material-1280.png)
- [Comisión de 80 personas a 1280 px](07-comision-80-participantes-1280.png)
- Portada de Material con [10 personas](08-portada-material-habitual.png) y con [80 personas](08-portada-material-80.png)

- Colores configurados del grupo en la [cabecera del PDF](09-cabecera-colores-grupo.png) y la [portada de Material](10-portada-material-colores-grupo.png)

## Informes

| Informe | Páginas | Respuestas individuales | Generación |
| --- | ---: | ---: | ---: |
| [Habitual](habitual.pdf) | 26 | 1.564 | 928 ms |
| [Estrés](estres.pdf) | 68 | 13.700 | 2.055 ms |
| [Respuestas extensas](respuestas-extensas.pdf) | 26 | 103 | 312 ms |

El escenario de estrés contiene 360 preguntas expandidas, 96 participantes y 8 comisiones. El informe conserva las respuestas abiertas completas y supera la referencia orientativa de 25 páginas. Las respuestas de texto tienen un coste de paginación distinto del de una celda cerrada. [Mediciones de los informes](mediciones.json)

La prueba compara cada respuesta autorizada del anexo con el contenido que recibe el navegador. También usa Poppler para verificar los destinos del índice, las filas de matriz y el texto de las respuestas sintéticas. La [ficha técnica](../../docs/p2-multidimensional.md) describe la migración, la compatibilidad y la reversión.

## Rendimiento local

- El [control histórico](comparativa-pdf.json) compara ambos renderizadores sobre las mismas 96 personas, 80 preguntas y valores. Pasó de 351 a 29 páginas.
- [Mediciones de SQL y tamaño de columnas](mediciones-base-de-datos.json) compara las funciones de agregación en PGlite. La mediana utiliza nueve muestras calentadas, alternando el orden de las consultas. Los tamaños excluyen índices, copias de seguridad y facturación de PostgreSQL gestionado.
- [Mediciones de API](operaciones-api.ndjson) contiene datos agregados del instrumentador de Bandarlog. Las consultas de la aplicación y las sentencias del controlador se cuentan por separado.
- [Medición móvil](movil.json) usa Chromium a 390 px en el equipo de pruebas. El tiempo incluye la navegación inicial y la apertura del cuestionario.

## Reproducción

Ejecuta la compilación, instala Chromium y asegúrate de tener `pdfinfo` y `pdftotext` disponibles. Playwright usa exclusivamente el entorno sintético creado por la prueba.

```sh
npm run build
P2_ARTIFACT_DIR="$PWD/artifacts/p2-multidimensional" \
  npx playwright test tests/browser/evaluation-dimensions.spec.ts
```

Para repetir el control histórico, compila el commit `9a308565a3a1e81b7e9cfd0c8ed1dd0b60734999` en una copia separada y proporciona su directorio `dist` con `P2_BASELINE_DIST`.
