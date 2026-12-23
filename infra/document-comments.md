# Conversaciones de documentos

Los comentarios son una función propia de Amate, sin suscripciones ni dependencias de pago. Reutilizan PostgreSQL, las sesiones de la web y las autorizaciones OAuth/MCP existentes. No requieren Tiptap Comments, un servicio externo ni inferencias de IA. Mantener las soluciones gratuitas es un requisito de producto.

Cada página tiene una conversación al pie y un acceso desde su cabecera. Cualquier persona con acceso actual a la página, incluidos lectores e invitados a un subárbol compartido, puede comentar y reaccionar. Las carpetas no tienen conversación. Los comentarios no se exportan como Markdown ni forman parte de Yjs, del historial o del índice de conocimiento.

- **Identidad.** La API usa exclusivamente la sesión autenticada. MCP resuelve el cliente y la cuenta que lo autorizó; el mismo cliente autorizado por dos cuentas tiene dos identidades distintas. El nombre, el tipo humano/agente y el avatar se obtienen de registros confiables, nunca del texto recibido. Se vuelven a comprobar acceso, consentimiento y concesión del espacio dentro de cada escritura.
- **Hilos.** Un comentario raíz abre un hilo. Las respuestas conservan `parentId`, `rootId` y profundidad, y se muestran con indentación limitada en móvil. Las raíces se ordenan de más nuevas a más antiguas; las respuestas, de más antiguas a más nuevas. El texto admite hasta 5.000 caracteres y se renderiza como texto plano escapado.
- **Paginación.** Ambos listados usan un cursor de secuencia estable, sin offsets: 20 elementos por defecto y un máximo de 50 por solicitud. Las respuestas se consultan al abrir su hilo. `IntersectionObserver` carga las páginas siguientes y existe un botón accesible de respaldo y reintento. Los comentarios se consultan cuando la conversación se aproxima a la pantalla; la conversación visible se actualiza cada 30 segundos y al volver a la pestaña. La actualización conserva las páginas cargadas, hilos abiertos y borradores; no se consulta mientras la pestaña está oculta.
- **Menciones.** El autocompletado `@` busca hasta 20 personas/agentes con acceso a esa página. Para diferenciar agentes de distintas cuentas muestra quién autorizó cada uno. Se guardan clave estable, identidad del destinatario y rangos UTF-16, que el servidor valida contra el texto y el acceso actual. Las menciones generan [notificaciones internas y correos opcionales](notifications.md); nunca ejecutan un agente.
- **Reacciones.** Cada identidad puede alternar una reacción por emoji. Al pasar el cursor, enfocar el comentario o tocar **…** aparecen `👍`, `❤️`, `🎉`, `👀` y **Agregar reacción**. El selector incluye búsqueda y tonos de piel. Solo las reacciones con recuento quedan visibles en reposo. La API y MCP aceptan un único emoji Unicode RGI por llamada.
- **Respuestas.** **Responder** desplaza el hilo y enfoca el campo de texto. Una respuesta anidada avisa al autor directo y a quien abrió el hilo si conservan acceso. No se duplica una mención ni se notifica a quien respondió.
- **Avatares.** Los comentarios y las menciones utilizan el perfil vigente. Una persona puede quitar su dibujo para recuperar la foto de su cuenta o sus iniciales. Para agentes se respeta primero la imagen elegida por la persona que autorizó la conexión, después la declarada por el agente y finalmente la del cliente.
- **Edición y moderación.** Solo el autor exacto puede editar su comentario, con revisión optimista. El autor y los administradores del espacio pueden eliminarlo. La eliminación vacía texto, menciones y reacciones, y conserva un marcador y las respuestas. La eliminación de cuentas anonimiza perfiles copiados y retira destinatarios estructurados; la eliminación definitiva de una página elimina su conversación por cascada.

## Persistencia y publicación

La migración `0061_pixel_avatars_and_reactions.sql` incorpora el dibujo opcional de cada persona y amplía el conjunto de reacciones permitido. La migración `0011_red_puppet_master.sql` añade `document_comments` y `comment_reactions`. Los índices de documento/hilo/secuencia permiten paginar sin descargar toda la conversación. La creación acepta un UUID estable: reintentar el mismo contenido con ese UUID devuelve el comentario existente, sin duplicarlo. No reutilizarlo para otra identidad, página o contenido.

La migración es aditiva y compatible con la versión anterior. Se aplica mediante el procedimiento habitual de despliegue; no modifica el protocolo del editor ni las reglas de propietario único de colaboración.

## REST

Todas las rutas requieren sesión y devuelven `Cache-Control: private, no-store`. Las mutaciones exigen JSON y `Origin` de la aplicación.

| Ruta | Función |
| --- | --- |
| `GET /api/documents/:id/comments?cursor=&limit=&rootId=` | Raíces o respuestas de un hilo; devuelve `items`, `nextCursor` y `total`. |
| `POST /api/documents/:id/comments` | Crear con `{ id, body, parentId?, mentions? }`. |
| `GET /api/documents/:id/comments/mentions?q=` | Directorio acotado para menciones de esa página. |
| `GET /api/documents/:id/comments/:commentId` | Leer un comentario. |
| `PATCH /api/documents/:id/comments/:commentId` | Editar con `{ expectedRevision, body, mentions? }`. |
| `DELETE /api/documents/:id/comments/:commentId` | Eliminar conservando el hilo. |
| `POST /api/documents/:id/comments/:commentId/reactions` | Establecer `{ emoji, active }`. |

Cada mención de entrada es `{ key, start, end }`, donde el fragmento del texto es exactamente `@Nombre`. Los demás campos del destinatario se resuelven en el servidor.

## MCP

Lecturas con `documents:read`: `list_comments`, `read_comment`, `list_comment_mention_targets`. Escrituras con `documents:write`: `create_comment`, `edit_comment`, `delete_comment`, `set_comment_reaction`. No se añaden scopes ni se modifican los argumentos de herramientas existentes. `list_comments` acepta además `includeReplies` (opcional) para devolver cada conversación con hasta 200 respuestas en total por página de resultados; `repliesTruncated` indica qué hilo hay que terminar de leer con `rootId`. Una respuesta crea un aviso `comment_reply` para el autor del comentario al que responde, si todavía tiene acceso y no es quien responde; si también se le menciona, recibe una sola notificación de mención. El alcance del espacio y de páginas compartidas sigue aplicándose a todas ellas.

Todos reciben `documentId`. `list_comments` admite `rootId`, `cursor` y `limit`; `create_comment` requiere un UUID `id`, texto `body` y opcionalmente `parentId` y menciones. Para mencionar a alguien, consultar primero el directorio y usar su clave/nombre exactos. La eliminación de comentarios vacía el contenido de la conversación; `documents:delete` sigue reservado a eliminar páginas o carpetas.
