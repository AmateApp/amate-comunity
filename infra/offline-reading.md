# Lectura descargada sin conexión

Desde el menú de una página o carpeta, **Descargar sin conexión** guarda una copia de lectura en ese navegador. Una carpeta incluye sus subcarpetas y páginas descendientes; descargar una página guarda solo esa página. Quien ya tiene una copia verá **Actualizar descarga**. El árbol muestra un indicador junto al contenido disponible localmente.

La sección **Descargas** abre las copias, permite buscar por título y eliminarlas para liberar espacio. No elimina ni modifica documentos del espacio. Funciona al cerrar y reabrir una pestaña sin red: un service worker redirige la apertura de `/` o `/app` al lector público `/offline.html`, conservando el documento solicitado. Un enlace a una página que no se descargó muestra ese estado y permite acceder al resto de la biblioteca. El lector no requiere una sesión WebSocket ni el editor de Next.js.

Las copias son de solo lectura y muestran la fecha de descarga. Para obtener los cambios posteriores se elige **Actualizar descarga** con internet. La edición sin conexión de una página que ya estaba abierta conserva el mecanismo de Yjs/IndexedDB existente; las copias de lectura son independientes y nunca se reenvían como cambios al documento.

## Espacio y contenido

- El HTML de lectura generado desde el esquema compartido se comprime con gzip nativo. Si el navegador no ofrece compresión, se conserva HTML sin comprimir.
- Una página y sus imágenes se guardan una sola vez aunque pertenezcan a varias carpetas o descargas. Eliminar una descarga conserva los archivos que otras descargas todavía usan; al retirar su última referencia se liberan.
- Se pueden excluir las imágenes. Las imágenes compatibles se reducen hasta 1600 px y WebP de calidad 0.78, con JPEG como alternativa para fotografías cuando el navegador no codifica WebP. Se conserva el original si pesa menos y se respeta la transparencia. Las pequeñas y los GIF mantienen su formato. Cada imagen está limitada a 4 MiB incluso sin `Content-Length`. Las imágenes externas requieren CORS; las no disponibles se señalan sin impedir la lectura del texto.
- Los diagramas Mermaid se generan al descargar y se guardan como imágenes SVG aisladas; no se descarga su motor al lector. Las fórmulas se conservan como MathML y los metadatos de agentes ocultos se omiten de la copia visual.
- La biblioteca limita los datos de lectura a **50 MiB** y muestra el espacio ocupado. Una actualización es atómica: si falla, se cancela o excede el espacio, la copia anterior permanece disponible. Se solicita almacenamiento persistente cuando el navegador lo admite; borrar los datos del sitio o la expulsión de almacenamiento del navegador también puede retirar las copias.
- El lector utiliza HTML, CSS y JavaScript. El service worker guarda esos archivos públicos, los logotipos claro y oscuro, el favicon y las fuentes locales para que estén disponibles sin red. Antes de confirmar una descarga se verifica y repone ese shell, por si el navegador lo expulsó.

## Cuenta y acceso

Descargar requiere lector avanzado, editor o administrador, igual que la exportación. Cada lectura de contenido usa las APIs existentes, que vuelven a comprobar el acceso efectivo y filtran el árbol compartido. No se añaden endpoints que permitan saltarse los permisos del lector básico.

Los datos están asociados a la cuenta activa y una generación de sesión. Cerrar sesión, borrar la cuenta o iniciar sesión con otra cuenta retira las copias anteriores. Una descarga que termine tarde no puede restaurarlas. Las pestañas abiertas reciben la limpieza mediante BroadcastChannel.

Con conexión, el lector comprueba la sesión y los accesos actuales antes de presentar las copias; al reconectar vuelve a comprobarlos. La app también retira las copias cuyo acceso ya no permite descargar al actualizar el árbol o salir de un espacio. Sin red se pueden leer las copias guardadas durante la última sesión: una revocación remota solo puede conocerse al recuperar conexión.

## Implementación y verificación

Las fuentes están en `apps/web/src/lib/offline/`. `scripts/build-offline.ts` transpila los dos módulos autónomos a `public/offline/` y genera `public/sw.js` con una versión basada en el contenido del shell. `dev` y `build` ejecutan este paso; los archivos generados no se versionan. Después de editar el lector durante desarrollo se puede regenerar con `node --import tsx apps/web/scripts/build-offline.ts` desde la raíz.

Los binarios se almacenan como `ArrayBuffer` y se convierten en `Blob` al leerlos. La verificación con WebKit reprodujo el error de serialización de Blob/File en IndexedDB descrito en [WebKit 188438](https://bugs.webkit.org/show_bug.cgi?id=188438); almacenar los bytes evita ese fallo sin depender del navegador. Los indicadores del árbol y las comprobaciones periódicas de permisos solo leen metadatos, sin cargar todas las imágenes en memoria.

`tests/e2e/offline-reading.spec.ts` usa servicios desechables y verifica descarga recursiva, deduplicación, optimización de imágenes, compresión, cancelación, límite de espacio, recuperación del shell, arranque en frío sin red, formato, eliminación, separación entre cuentas y revocación al reconectar. No necesita servicios nuevos ni migraciones de base de datos.
