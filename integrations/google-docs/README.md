# Bandarlog para Google Docs

Complemento de Editor de Google Docs para escritorio. Permite vincular un grupo, detectar tareas a partir de la selección o del documento completo y revisar las propuestas junto a su fragmento original. El documento solo se lee al pulsar **Detectar tareas**. La importación desde este panel queda pendiente.

## Instalación de prueba

1. Crea un proyecto independiente en [Apps Script](https://script.google.com/). Copia el contenido de `Code.gs` y crea el archivo HTML `Sidebar` a partir de `Sidebar.html`.
2. En **Configuración del proyecto**, habilita la vista del manifiesto. Sustituye su contenido con `appsscript.json`.
3. En **Implementar → Implementaciones de prueba**, selecciona **Complemento de Editor** y añade un documento sintético de Google Docs para la prueba.
4. Abre el documento de prueba y selecciona **Extensiones → Bandarlog → Abrir Bandarlog**. La primera ejecución solicita los permisos de Google.
5. Pega la URL privada de un grupo de pruebas habilitado. Prepara la vinculación, abre la página de consentimiento, inicia sesión si se te pide y autoriza el análisis.
6. Pega el código de autorización en Google Docs. Selecciona texto o el documento completo, indica la fecha del acta y pulsa **Detectar tareas**.
7. Para revocar el acceso, abre **Gestionar conexión en Bandarlog** y confirma la revocación. **Quitar de este complemento** elimina la copia local de la credencial.

Para usar un entorno aislado, ajusta el origen HTTPS en `Code.gs`, `Sidebar.html` y la lista de destinos de `appsscript.json`. El destino debe corresponder al gateway de pruebas. Este complemento necesita la API de análisis habilitada y el grupo configurado. [Pruebas de complementos de Editor](https://developers.google.com/workspace/add-ons/how-tos/testing-editor-addons)

## Permisos y datos

- `documents.currentonly` permite leer el documento abierto para el análisis iniciado por la persona. No se solicita acceso a Drive.
- `script.container.ui` permite abrir el panel.
- `script.external_request` permite llamar a Bandarlog. La lista del manifiesto y el origen fijo en el código delimitan el destino, y las llamadas no siguen redirecciones.
- La vinculación usa un desafío PKCE S256 generado en el navegador. El verificador permanece en el panel hasta el canje. El código se obtiene en Bandarlog tras aprobar el análisis. La credencial temporal se guarda en las propiedades privadas de la persona en Apps Script y el panel solo recibe el estado de conexión.
- Bandarlog recibe el texto seleccionado para analizar, la fecha de referencia y la zona horaria. El documento completo abarca el cuerpo de texto de las pestañas y subpestañas. Los resultados se muestran en el panel como texto. No se envían el ID ni el título del documento.

El proceso de publicación pública en Marketplace requiere un proyecto estándar de Google Cloud, la pantalla de consentimiento de OAuth, una política de privacidad que describa el tratamiento del contenido y la verificación de Google aplicable a la publicación y sus permisos. La prueba de despliegue en una cuenta de Google y la publicación quedan pendientes. [Publicación de complementos](https://developers.google.com/workspace/add-ons/how-tos/publish-add-on)

## Pruebas locales

Desde la raíz del repositorio, ejecuta `node --test integrations/google-docs/adapter.test.mjs`. Las pruebas sustituyen los servicios de Google y las llamadas HTTP por dobles.
