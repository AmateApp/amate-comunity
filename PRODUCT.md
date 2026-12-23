# Manual del producto Amate

Un lugar donde personas y agentes de IA escriben juntos. Cada quien lee el documento a su manera: las personas ven el Markdown presentado en páginas y carpetas; los agentes lo leen y escriben por MCP con OAuth 2.1, apoyados en el motor de conocimiento. Incluye carpetas y páginas jerárquicas, espacios privados, roles por espacio, permisos por página o carpeta entre miembros y publicación web y edición visual colaborativa.

El selector de espacio y la cuenta permanecen visibles mientras recorres el árbol. **Buscar**, **Mis tareas** y **Notificaciones** aparecen por defecto, junto a **Más del espacio** y su botón de personalización. Puedes fijar o quitar accesos, incluida la carpeta de bienvenida y la memoria personal del compañero. Las preferencias y los favoritos se guardan por cuenta y espacio.

En **Todos los documentos** y en cada carpeta, **Buscar** abre los documentos recientes y permite buscar por título y contenido. Usa ⌘K en Mac o Ctrl+K en Windows y Linux. Alt+K también funciona fuera de los campos de edición. Recorre los resultados con las flechas y pulsa Intro para abrir uno.

Al crear una página o carpeta puedes escribir el título de inmediato. El servidor confirma la creación antes de iniciar la edición colaborativa del contenido. Si se pierde la respuesta, el navegador reintenta la misma operación para evitar duplicados.

El botón **+** junto a **Documentos** crea una página, una carpeta o una copia desde plantilla en la carpeta abierta o en la raíz. Las carpetas con contenido tienen una flecha de expansión. Las páginas con hijos se expanden desde su icono de páginas apiladas. El menú **…** permite marcar favoritos y acceder a las operaciones del elemento. Los favoritos llevan una estrella en el árbol y se reúnen en **Más del espacio**.

**Solo tú**, **Compartido** y **Público** indican el acceso efectivo de cada raíz. Dentro de una rama se indica dónde cambia el acceso. Activa el distintivo para consultar los detalles. Los iconos del árbol distinguen carpetas y páginas. La etiqueta o el emoji elegido por el usuario aparece encima del título al abrir el elemento.

En **Configuración → Agentes**, **Tus agentes** muestra las conexiones existentes y el acceso a los ajustes de Ambar. **Conectar nuevo** ofrece un mensaje para tu agente y las instrucciones de configuración manual de MCP. Los administradores también pueden publicar páginas y carpetas para su lectura en el sitio web del espacio.

En el móvil, al tocar texto para empezar a editar, la línea del cursor se centra sobre el teclado. En una página que puedes editar, mantén pulsado un bloque y deslízalo hacia la izquierda para descubrir la papelera y **Eliminar**. El gesto también funciona sobre imágenes, tablas, audio y otros bloques interactivos. En un bloque alto, la papelera aparece junto al gesto, en la parte visible. Continúa hasta ver **Suelta para eliminar** y levanta el dedo para borrarlo. Si acortas el gesto antes de soltar, el bloque vuelve a su posición. Puedes recuperar un bloque eliminado con **Deshacer**.

## Ediciones y alojamiento

En Community, [Amate Server](deploy/server/README.md) ejecuta la aplicación, el editor y MCP en tu equipo. PostgreSQL guarda los documentos, permisos y cuentas. Garage guarda los archivos. Inicia la instalación con `make server`, genera un código con `make mail-code` y abre [localhost:3180](http://localhost:3180). Antes del primer registro, el asistente pide a quien administra el servidor que configure una clave propia de Resend o un servidor SMTP. Tras enviar la prueba, crea tu cuenta y abre el enlace de activación en tu correo. En Configuración puedes consultar el consumo de almacenamiento y los miembros del espacio. El modelo de chat local de Ambar se instala aparte con `make ai`.

En **Configuración → Servidor de correo** puedes consultar el proveedor y el remitente. Para cambiarlos, genera un nuevo código y envía una prueba. El cambio se aplica a todos los espacios cuando el servicio acepta el mensaje.

[Amate Connect](apps/connect/README.md) habilita un origen HTTPS con LAN, Tailscale, Cloudflare Tunnel o un proxy propio. Para conectar un cliente MCP compatible, copia la URL en **Configuración → Agentes** y autoriza los espacios en el navegador. El acceso remoto conserva los roles y permisos de Server. Las cuentas nuevas necesitan invitación cuando Connect está activo.

Para desarrollar, usa `make dev`. Los mensajes van al [buzón local de Mailpit](http://127.0.0.1:9125). La web y colaboración recargan los cambios. Vuelve a ejecutar el comando al incorporar dependencias o migraciones. Consulta la [configuración anterior](infra/selfhost/README.md) para acceder a los datos del entorno de Supabase.


Los clientes autorizados para autoalojar Amate pueden ejecutarlo con servicios locales, incluido el modelo de chat.

Los roles de cada espacio son **Administrador**, **Editor**, **Lector avanzado** y **Lector**. Ambos lectores pueden abrir carpetas y leer páginas sin editarlas. El lector avanzado también puede exportar Markdown, consultar versiones e inspeccionar quién editó cada bloque. El lector básico no tiene esas funciones; las restricciones se comprueban en la API, MCP y colaboración, además de ocultar sus controles. Los miembros e invitaciones existentes con identificador `reader` conservan sus permisos como lector avanzado; el nuevo lector usa `viewer`.

Selecciona texto para subrayarlo o cambiar su color desde la barra de formato. El selector empieza con los colores del tema y recuerda los últimos diez colores personalizados de tu cuenta en este navegador. Los agentes pueden conservar el formato con `<u>texto</u>` y `<span style="color:#397354">texto</span>` en Markdown.

Cada página incluye una sección plegable de [comentarios con hilos, reacciones y menciones](infra/document-comments.md) al final para personas y agentes autenticados. También pueden participar lectores e invitados con acceso a la página. Los hilos y sus respuestas usan scroll infinito con paginación por cursor. Esta función reutiliza la infraestructura existente, sin servicios de pago. Las [notificaciones de menciones](infra/notifications.md) llegan a una bandeja para personas y agentes; los correos por Resend son opcionales y se activan en las preferencias de cada persona, con límites para conservar la cuota gratuita.


Desde el menú **…** de la barra superior puedes cambiar el idioma y el tema. Las dos opciones también están en **Configuración**. La barra de una página muestra su ubicación y, al dejar atrás el encabezado, su título. En escritorio incluye **Comentarios**, **Compartir** y **…**. En el móvil los comentarios están en **…** y tienen un acceso directo cuando hay menciones pendientes en la página. El botón de navegación y el contador de la barra lateral indican tus menciones, asignaciones y recordatorios emitidos que siguen sin leer.

Pulsa **Editado…** bajo el título o **… → Información del documento** para consultar las fechas exactas. La autoría y el historial de las páginas están disponibles con permiso de lector avanzado o superior. **Visualizar editores** muestra quién escribió o editó cada bloque. Los avatares de los agentes MCP muestran el nombre del agente y, en espacios con varios miembros, el de la persona que lo autorizó. Las iniciales junto a **Compartir** identifican a otras personas presentes en ese momento. Al abrir el espacio, el disco y el aro de Amate se separan y vuelven a encontrarse a pantalla completa. Si el editor necesita reconectar, solo se mueve el aro. La pantalla se cierra al sincronizar. Puedes volver al documento durante la reconexión si ya está disponible en el dispositivo. **Sin conexión** aparece si el servidor agota el tiempo de espera, si pasan 15 segundos sin respuesta al conectar o si el dispositivo pierde la red. El aviso indica si quedan cambios pendientes. Un guardado lento muestra **Guardando…**.

Desde el menú de una página o carpeta, **Etiqueta de navegación** permite guardar un texto breve o un emoji y elegir su color. La etiqueta también aparece en la navegación del sitio público cuando se publica el documento. En pantallas medianas y grandes, **En esta página** permite saltar entre encabezados y abrir **Tareas** y **Comentarios** cuando están disponibles. **Copiar página** copia el título y el contenido visible en texto plano. Al pasar el puntero por un bloque de código o enfocarlo, puedes copiar el texto o ajustar las líneas a la pantalla. En pantallas táctiles los controles quedan visibles. En el editor, busca el lenguaje por nombre o abreviatura y pulsa Intro. **Automático** detecta el lenguaje y **Texto sin formato** desactiva el resaltado. El lenguaje elegido se guarda en el Markdown. El ajuste de línea afecta solo a la lectura actual.

Atajos de dos teclas (mostrados con `Kbd` de shadcn): **⌥K** busca, **⌥N** crea una página, **⌥C** una carpeta y **⌥I** abre el menú de importación; en Windows/Linux se usa **Alt**. Se activan fuera de campos editables, conservando los caracteres de Option, AltGr y los atajos del navegador. Con una carpeta abierta, los nuevos elementos se crean dentro de ella; en otro caso, en la raíz. Los controles de bloque ofrecen **⌥↑ / ⌥↓** (Alt en Windows/Linux) para mover el bloque cuando el control o su menú tiene el foco.

El [despliegue continuo](infra/continuous-deployment.md) aplica las migraciones, actualiza colaboración y comprueba su commit y protocolo antes de publicar la web. Los roles incorporan la migración `0007` y el protocolo 2. Las nuevas propiedades y los ajustes de columnas de las bases de datos requieren el protocolo de edición 10 en web y colaboración. La web también comprueba esa compatibilidad antes de abrir sesiones o reducir un miembro a lector básico.

## Memoria temporal de decisiones

La pestaña **Vigencia** responde a dos preguntas. **Qué aplicaba el…** busca el acuerdo que regía ese día según los registros accesibles de hoy. **Opciones avanzadas → Con lo registrado hasta…** permite retroceder a lo que constaba en aquel momento, antes de que se registrara un cambio o se corrigiera un error. La fecha efectiva corresponde al calendario del espacio. Para el corte puedes elegir el cierre de un día en esa zona o un instante en UTC.

### Registrar y revisar un acuerdo

1. Guarda el documento. En el menú de seis puntos de un párrafo de texto, junto a **Asignar tarea**, elige **Registrar vigencia**. En móvil toca el párrafo para mostrar el menú.
2. Revisa la cita. Puedes seleccionar solo una frase. Elige un concepto existente o crea uno, escribe el valor acordado y señala el primer día en que aplica. El fin opcional es el primer día en que deja de aplicar. Confirma expresamente una decisión futura para registrarla como programada.
3. Pulsa la fecha de edición bajo el título y abre **Vigencia**, también disponible junto a **Versiones** en el historial. En una página antigua puedes pulsar **Registrar desde esta página** y elegir el párrafo. Si el párrafo o el concepto cambió mientras trabajabas, actualiza la fuente y revisa el formulario antes de confirmar.
4. En la cronología, **Cambió la decisión** añade un tramo desde otra fecha. **Corregir registro** sustituye el dato o la fecha de esa entrada y pide un motivo. **Ver registro anterior** abre la evidencia previa. **Terminar vigencia** deja un hueco hasta el siguiente acuerdo. El contenido de la página permanece intacto.

Solo una persona con permiso de edición puede confirmar. Los lectores avanzados y los editores, incluidos sus agentes autorizados, consultan cada fuente con sus permisos actuales. Dos clientes homónimos conservan cronologías independientes. La cita, de hasta 600 caracteres, permanece en la página hasta la eliminación definitiva. **Ver evidencia** muestra la cita original y avisa si el párrafo cambió o desapareció. Su enlace conserva el evento, la fecha consultada y el corte. Los visitantes de una publicación y los lectores básicos no tienen acceso.

La cobertura empieza con las confirmaciones. La fecha efectiva puede ser anterior al registro. Editar o restaurar un documento, moverlo, duplicarlo o reconstruir el índice no confirma decisiones. Las carpetas permiten delimitar la búsqueda por su árbol actual. Para documentar el estado de una tarea, registra el acuerdo en un párrafo de su documento de detalle. No se reconstruye automáticamente el árbol, cada versión de cada tarea ni todas las ediciones pasadas. La memoria privada de Ambar, las conversaciones y los archivos de habilidades quedan fuera. Las decisiones compartidas se pueden consultar en un chat privado.

### Ejemplo de dos fechas

Supongamos que el 1 de octubre se registró un plazo de 30 días. El 12 de noviembre se documentó un cambio a 15 días con efecto desde el 1 de noviembre. El 20 de noviembre se corrigió la captura del día 12 a 20 días. Consulta el **5 de noviembre** y cambia solo el corte de registro.

| Cierre de registro | Valor para el 5 de noviembre | Fuente |
| --- | --- | --- |
| 5 de noviembre | 30 días | Alta del 1 de octubre |
| 15 de noviembre | 15 días | Cambio registrado el 12 |
| 21 de noviembre | 20 días | Corrección del 20 |

Para repetir el ejercicio con confirmaciones hechas hoy, mantén fijo el día consultado. En **Ver evidencia** pulsa **Usar este registro como corte** para ver lo que constaba al guardar cada entrada. Para consultar la segunda, abre **Ver registro anterior** en la corrección. **Volver a hoy** restablece ambas fechas.

En el chat pregunta «¿Qué plazo de pago aplicaba el 5 de noviembre de 2026 para Cliente A según lo registrado hasta el cierre del 15 de noviembre de 2026? Cita el registro». Para explorar un período pregunta «¿Qué decisiones entraron en vigor en marzo de 2026 en este espacio?». Si falta una fuente, el compañero debe indicarlo. Un registro refleja lo confirmado en Amate y sus motivos declarados. No acredita lo que conocía toda la empresa.

## Subrayados colaborativos

Haz clic en el texto, selecciona el pasaje y pulsa el marcador junto a la **A**. La flecha abre seis colores y **Color personalizado…**, con selector visual, HEX y vista previa. El marcador recuerda el último color y los recientes en este navegador. Puedes cruzar negritas, enlaces y párrafos. Sin selección, el marcador pide seleccionar texto. Si cambia la página con la paleta abierta, vuelve a seleccionar.

El encabezado muestra **Subrayados · Míos** inicialmente. Puedes ver un autor, combinar varios, ocultarlos todos o elegir **Todos** para incluir también a futuros autores. La selección queda guardada por cuenta, espacio y página en el dispositivo. Las marcas son compartidas. El filtro solo cambia lo que ves. Las páginas públicas y los lectores básicos quedan fuera de esta función.

Al pasar el puntero, tocar una marca o pulsar **F2** con el cursor sobre ella puedes ver quién la creó. En las coincidencias se conserva cada aportación. Después de subrayar, el texto sigue seleccionado para cambiar de color o seguir editando. Vuelve a pulsar el marcador sobre tu subrayado para quitarlo. La flecha permite elegir otro color sin cambiar el ID o pulsar **Quitar mi subrayado**. Si hay copias tuyas del mismo pasaje que solo difieren en la puntuación final, ambas acciones las tratan como una sola marca. Solo los editores y administradores pueden cambiar sus propias marcas. El compañero y los agentes externos mantienen identidades independientes de quien les dio acceso.

Los caracteres insertados justo antes o después quedan fuera de la tinta. El texto añadido dentro se incorpora. Borrar un fragmento reduce la marca y borrar todo el pasaje deja la anotación desanclada. Restaurar una versión cambia el contenido y vuelve a evaluar las anclas. Las anotaciones conservan su historial independiente de operaciones.

En el chat, **+ → Subrayados visibles** fija la página y los autores para el próximo mensaje. Puedes revisar la selección desde la referencia o quitarla con la cruz. Cambiar de página o cambiar la vista del documento conserva la referencia original. El servidor comprueba los permisos, recupera las citas y guarda la evidencia del turno en la conversación privada. La referencia deja libres las plazas para archivos.

## Compartir el espacio, sus páginas y sus carpetas

**Compartir** abre el acceso a la página o carpeta actual. En la vista del espacio abre el panel del espacio. En **Community**, los administradores también gestionan los accesos desde **Configuración → Miembros e invitaciones**. El correo reserva el rol elegido durante siete días. Una invitación por enlace o QR exige un PIN separado, dura 15 minutos y solo permite una incorporación como lector. Quien ya tenga una invitación por correo usa ese mensaje para conservar el rol. Las cuentas locales usan un nombre de usuario y contraseña sin verificar ni asociar un correo. Las demás ediciones conservan el enlace corto reutilizable de siete días. Cada alta comprueba el cupo y conserva las membresías existentes.

Amate conserva el destino durante la activación y la configuración del espacio personal. Al entrar por primera vez, un paseo muestra el espacio invitado, el selector para volver al propio y el botón del compañero de IA. Al retirar a un miembro, el enlace vigente se desactiva. El administrador puede generar otro.

En el árbol, **Opciones de la página o carpeta → Compartir** permite copiar una dirección interna. Los miembros con permiso de edición pueden buscar a otros miembros del mismo espacio y concederles el rol de **Editor**, **Lector avanzado** o **Lector** sobre ese elemento. Los descendientes heredan el permiso. El rol efectivo es el mayor entre la membresía y los permisos directos y heredados. Quitar un permiso cierra las sesiones de colaboración afectadas. Los permisos se gestionan en el elemento donde se concedieron.

Los accesos externos ya aceptados en versiones anteriores conservan el subárbol que se les concedió. Un administrador puede retirarlos. Las invitaciones antiguas a documentos que quedaron pendientes de registro ya no se activan al crear una cuenta.

En **Publicar**, los administradores pueden previsualizar el contenido, publicar una página o carpeta, copiar el enlace público o retirar la publicación. En Community la revisión fija qué descendientes se incluyen en cada destino.  Un visitante puede leer el documento, escuchar sus notas de voz y ejecutar las versiones publicadas de sus apps. Para escribir un comentario hace falta autenticarse. La edición, el compañero de IA y los permisos MCP se gestionan dentro del espacio. Los datos personales de las apps permanecen en la sesión privada del miembro.

Los permisos por elemento viven en `document_shares` y las invitaciones cortas en `workspace_invite_links`. Web y colaboración resuelven el rol de cada documento mediante `resolveDocumentRole` de `@amate/db`.

La web obtiene los metadatos para mostrar documentos con `GET /api/documents/:id`; para el lector básico esta respuesta no incluye contenido Markdown ni secciones. La lectura visual se sincroniza mediante una sesión WebSocket de solo lectura. `GET /api/documents/:id/export` y la herramienta MCP `read_document` requieren lector avanzado o superior.

## Habilidades compartidas

Una habilidad es una carpeta del espacio con un archivo de entrada llamado `SKILL.md`. Abre **+ → Crear o importar habilidad** y elige la carpeta de destino. Puedes escribir una habilidad nueva, importar un ZIP, elegir un repositorio público de GitHub o instalar ICM Architect. Si el origen contiene varias habilidades, elige el subdirectorio. Para registrar archivos que ya existen, abre **… → Usar como habilidad** en su carpeta. Las páginas conservan su identidad, sus comentarios y sus tareas. [Especificación Agent Skills](https://agentskills.io/specification)

Abre `SKILL.md` para editar el texto, las listas, las tablas y los enlaces en el editor visual. Edita el nombre, la descripción o la licencia en las propiedades del mismo documento. **Propiedades avanzadas (YAML)** permite consultar y cambiar todos los campos. La sintaxis que necesita edición en fuente aparece en su posición dentro del texto. Los scripts y archivos de datos tienen un editor de código. Los recursos binarios admiten reemplazo, descarga y, para imágenes compatibles, vista previa.

El menú de bloques de un archivo portable ofrece los elementos que tienen representación en Markdown. Las bases de datos, las aplicaciones y las notas de voz se usan en las páginas ordinarias. Para enlazar otro archivo de la carpeta, escribe su ruta en el diálogo de enlace, por ejemplo `references/reglas.md`. Para mostrar una imagen, añádela como archivo de la carpeta e inserta su ruta. Las propiedades se cambian en sus campos. Escribir, borrar, deshacer o mover bloques en el texto las conserva.

Al confirmar el guardado, el catálogo y la siguiente lectura del agente ven esa revisión. En **Propiedades de la habilidad** puedes revisar diagnósticos, consultar el origen, habilitarla y exportar un ZIP. Una edición incompleta se guarda con sus errores. Para seleccionar una habilidad, Ambar requiere que esté habilitada y sea válida. El usuario autoriza las acciones de la tarea con los permisos habituales de los documentos. La etiqueta `allowed-tools` es información portable. Un enlace relativo se resuelve dentro de la carpeta y se conserva como ruta en la exportación. Puedes cambiar el título visible de la carpeta. El directorio raíz del ZIP toma su nombre del campo `name`.

### Lectura y escritura por agentes

`list_skills` entrega un catálogo paginado. `read_skill` devuelve el archivo de entrada y el manifiesto con sus cursores. `read_skill_resource` recupera un recurso por su ruta y la revisión esperada del paquete. Continúa las lecturas parciales con la misma revisión hasta agotar ambos cursores. Si cambia una ruta o el contenido, vuelve a cargar el paquete. Las herramientas devuelven IDs y enlaces a las mismas páginas que abre la persona. El permiso de lectura avanzada habilita la lectura del archivo portable y la exportación. La edición requiere el rol de editor en el destino.

`import_skill` acepta archivos con ruta y contenido, un ZIP o GitHub, y registra el commit resuelto. En un chat, se puede solicitar la instalación de un ZIP adjunto indicando el destino. `register_skill` registra una carpeta existente. `update_skill_file` añade o modifica un archivo, `validate_skill` consulta los diagnósticos y `set_skill_enabled` controla la selección. `export_skill` devuelve fragmentos de un ZIP de la revisión solicitada. Las herramientas de edición reciben un `operationId` reutilizable en reintentos. El guardado, la edición por secciones y la restauración del historial actualizan la proyección del archivo en la autoridad colaborativa.

### Proyectos con ICM Architect

La opción ICM Architect importa los 25 archivos originales con su licencia MIT, fijados al commit `8bc2f5610d3843b3ffa31a142effe6b6337fef3c`. Por ejemplo, pide a Ambar «Usa ICM Architect para preparar el cierre mensual en la carpeta Operaciones». En Build, el agente crea las páginas y carpetas necesarias en el destino elegido. La orientación del proyecto vive en su propio `AGENTS.md` y los documentos `CONTEXT.md` quedan disponibles para otra conversación. En Restructure, el agente inventaría el árbol, revisa referencias con `check_project_links` y mueve los documentos por ID. Esta comprobación examina enlaces Markdown relativos y devuelve los que faltan o son ambiguos. Los archivos Python quedan disponibles como código. El agente indica qué comprobaciones pudo realizar con las herramientas del espacio. [ICM Architect original](https://github.com/RinDig/icm-architect/tree/8bc2f5610d3843b3ffa31a142effe6b6337fef3c)

### Fidelidad y almacenamiento

Una importación conserva los bytes originales. Un archivo intacto se exporta con esos mismos bytes. Al editar, la exportación refleja el contenido actual y puede normalizar espacios, delimitadores o finales de línea del Markdown. Los caracteres como `&`, `>`, `~` y `_` se escriben tal cual cuando el significado se mantiene. Si una versión nueva de Amate cambia la forma de generar los archivos, la siguiente lectura reconstruye la proyección desde el documento. Los originales, las proyecciones con bytes propios, los binarios retenidos, el historial colaborativo y las capturas de plantillas cuentan en la cuota del espacio. Las copias idénticas del mismo recurso se deduplican por página y hash. La papelera conserva la capacidad de restauración hasta el borrado definitivo. Una instalación crea páginas con publicación privada. Sus permisos internos siguen los del árbol.

## Importaciones de Notion ya iniciadas

La opción de Notion está oculta en **Importar archivo**. Una autorización ya iniciada puede finalizar al regresar desde Notion. Las páginas importadas y la reanudación de operaciones pendientes se conservan.

Ambar adapta el Markdown con el modelo elegido por el miembro en **Configuración → Ambar** y crea páginas editables. Los archivos privados con enlaces de descarga temporales y las bases de datos enlazadas se consultan en Notion. El diálogo muestra un enlace por página creada y permite reintentar las pendientes, incluso al recargar la misma pestaña. El historial de Ambar conserva el resultado. [Lectura de páginas como Markdown](https://developers.notion.com/reference/retrieve-page-markdown)

Quien administra Amate habilita **Conectar con Notion** una sola vez para la instalación. Crea una integración OAuth de Notion con **Read content** como único permiso de contenido. El alcance **Any workspace** permite que cada usuario conecte su propio espacio de Notion. Registra la redirección exacta del origen de Amate, que en desarrollo es **http://localhost:3180/api/notion/oauth**. Configura `NOTION_CLIENT_ID` y `NOTION_CLIENT_SECRET` en el entorno privado de la web. Con Docker local se leen desde `.local/server-integrations.env` al ejecutar `make dev`. Cada miembro autoriza su propia conexión en cada espacio. [Configuración OAuth en Notion](https://developers.notion.com/guides/authorization/overview)

En **Opciones avanzadas** puedes conectar tu cuenta para seleccionar páginas manualmente, buscarlas por título o pegar un enlace. Si acabas de compartir una página, el índice de Notion puede tardar en mostrarla. [Búsqueda en Notion](https://developers.notion.com/reference/search-optimizations-and-limitations)

**Opciones avanzadas → Usar una conexión interna de Notion** permite que un propietario del espacio de Notion cree la conexión con lectura, le dé acceso a las páginas y copie el token en Amate. **Desvincular** elimina la credencial cifrada del miembro en ese espacio. [Guía de conexiones internas](https://developers.notion.com/guides/connections-and-tokens/internal-connections)

## Aplicaciones de Amate

Mientras carga una aplicación, un indicador animado ocupa su espacio en la página. Si prefieres reducir el movimiento en tu dispositivo, se muestra estático. Si ya tienes una vista previa funcionando, puedes seguir usándola durante la actualización.

En una página que puedas editar, elige **+ → Aplicación de Amate** o escribe `/aplicación`. Describe la herramienta o elige **Calculadora**, **Formulario** o **Comparador** para empezar. **Crear con Ambar** envía la descripción y vincula la conversación con el bloque seleccionado. También puedes pedir una aplicación desde el chat. Ambar está disponible para los miembros del espacio. Con un acceso de edición compartido sin membresía puedes abrir la edición y revisar el código de una aplicación existente.

La aplicación aparece directamente entre los párrafos al acercarte a ella, también en las páginas públicas. Puedes usar sus controles en cuanto aparecen. **Expandir** amplía el bloque y **Volver al documento** recupera su posición. En **Más opciones** puedes reiniciar o detener la aplicación. Si la detienes, **Reanudar aplicación** inicia una nueva sesión.

Cada pestaña tiene un límite de aplicaciones activas. Si hace falta un cupo, una app que quedó fuera de pantalla y que todavía no has usado puede ceder el suyo. Las apps en las que ya interactuaste conservan sus valores al desplazarte por la página. Si todos los cupos siguen ocupados, la siguiente se carga en cuanto queda uno libre. También se conservan los valores al ampliar el bloque, consultar el código o alternar entre el chat y la app. Reiniciar, detener o cargar otro código inicia una sesión nueva.

**Editar** abre el código actual de la aplicación y la conversación privada del miembro con Ambar. En escritorio puedes trabajar con ambos a la vista. En móvil, **Ver aplicación** y el botón del compañero alternan las vistas. **Vista previa** ejecuta la aplicación y **Código** muestra los archivos guardados. Mientras se compila una actualización puedes seguir usando el resultado anterior. Si falla la compilación, ese resultado sigue disponible. Si todos los cupos están en uso, puedes detener otra aplicación para dar paso al nuevo resultado o reemplazar la vista previa actual. **Lista para probar** indica que el iframe ya ha mostrado contenido. **Pedir a Ambar que lo corrija** solicita una reparación y comparte el diagnóstico de ejecución si lo hay. El modelo puede hacer hasta dos actualizaciones por aplicación y consulta.

Cada guardado actualiza el bloque para quienes tienen acceso a la página. En un documento privado, solo pueden usarlo sus lectores autorizados. Una página pública en vivo muestra las ediciones al guardarse. Si el documento tiene una copia pública fijada, la app conserva el código de esa copia hasta que se actualiza la publicación del documento. Si la versión admite datos personales, cada persona puede activarlos en **Más opciones**. Desactivarlos borra sus datos de esa versión. Cada nueva versión empieza con el consentimiento desactivado. Las páginas públicas, el historial y las exportaciones conservan una representación legible. Para reutilizar una referencia copiada a otra página, crea allí una aplicación con su propia fuente.

[App dentro del documento](docs/capturas/bloque-app/uso.png) · [Edición en escritorio](docs/capturas/bloque-app/escritorio-claro.png) · [Vista ampliada en móvil](docs/capturas/bloque-app/movil-oscuro.png)

### Catálogo para aplicaciones

El formato 1 acepta un componente React con exportación por defecto y archivos virtuales locales JS, JSX, TS, TSX y CSS. El worker usa esbuild 0.28.2. Los módulos de React disponibles son `react`, `react/jsx-runtime` y `react-dom/client`. Los manifiestos admiten React y React DOM 19.3.1 y, opcionalmente, `"@amate/shadcn-ui": "1.0.0"`. El catálogo ofrece los módulos `button`, `card`, `input`, `label`, `textarea`, `native-select`, `checkbox`, `slider`, `badge`, `separator` y `composition` bajo `@/components/ui/`. El módulo de composición exporta `AppLayout`, `FieldGroup`, `ResultPanel`, `Metric`, `AppMessage` y `useAppLanguage`. La herramienta de Ambar `read_application_pattern` entrega ejemplos completos de calculadora, registro local y comparador con sus importaciones y controles funcionales.

Las utilidades de disposición garantizadas son `flex`, `grid`, `flex-col`, `flex-wrap`, `items-center`, `justify-between`, `w-full`, `text-center` y `gap-` y `p-` con valores 2, 3, 4 o 6. El motor compila los estilos del catálogo antes de distribuirlos. Para otras disposiciones, importa CSS local y usa los tokens `--amate-*`. El iframe recibe el tema efectivo, el idioma y la preferencia de movimiento. La app usa entradas locales, datos de ejemplo y estado React. Una aplicación con consentimiento para su versión actual admite `window.amate.readState()` y `window.amate.writeState(valorJSON)`.

Las fuentes y los datos personales viven en PostgreSQL. El bloque Yjs contiene el título, la altura y la referencia. La creación exige la revisión del documento y la edición exige el identificador de la fuente leída. Ambas operaciones usan un `operationId`. El servicio de colaboración guarda la fuente, la versión inmutable y la actualización de Yjs en una transacción antes de difundir el cambio. La guía de autoalojamiento detalla el aislamiento y los límites. [Configurar el entorno de aplicaciones](deploy/server/README.md#entorno-de-aplicaciones)

## Archivos y dictado en Ambar

El botón **+** del chat admite hasta tres adjuntos por mensaje. Puedes usar Excel (.xlsx), CSV, TSV, Word (.docx), TXT, Markdown, PDF con texto seleccionable y fotos JPG, PNG o WebP. El navegador prepara los PDF y las fotos grandes. Cada archivo preparado admite hasta 4 MiB. Ambar lee las hojas por páginas y puede importar columnas a una base de registros existente con tus permisos. Para analizar fotos, selecciona un modelo con visión y herramientas.

Los adjuntos son privados de la persona y la conversación. El servidor reduce las fotos a un máximo de 1920 píxeles por lado, elimina sus metadatos y comprime el contenido legible de los documentos con gzip. Conserva esa representación en el almacén privado de la instalación, Garage en Docker local. Los borradores caducan en una hora y los archivos enviados en 30 días. La tarea de mantenimiento elimina los objetos caducados. El modelo de inferencia que hayas seleccionado recibe el contenido necesario para responder.

Pulsa el micrófono, habla hasta un minuto y pulsa la marca de verificación. Whisper transcribe el audio en el servidor de Amate y deja el texto en el borrador para revisarlo y enviarlo. Puedes cancelar con **×**. El audio se procesa en memoria. Docker incluye Whisper multilingüe en un servicio privado accesible desde la app. En instalaciones sin ese servicio, Amate descarga y guarda en caché el modelo en la primera transcripción.

## Tareas en una página

Al final de la página, abre **Tareas**, escribe el título y pulsa **Enter**. La tarea aparece en la lista y puedes escribir la siguiente. En el menú de tres puntos de cada fila puedes elegir **Editar**, cambiar el estado o **Eliminar**.

Para programar un aviso, inclúyelo en el título. Por ejemplo, escribe `Tengo que leer este documento. Recordar a las 8am de mañana` o `Read the draft. Remind me in 20 minutes`. Verás la hora antes de guardar. La frase queda subrayada en la tarea y al pulsarla puedes consultar, cambiar o quitar el aviso. Amate reconoce estas expresiones en español e inglés en el dispositivo.

Escribe `@` en el editor y elige una persona o un agente. El texto del bloque sirve como título inicial de la tarea. En **Responsables** puedes añadir a otras personas y agentes con acceso a la página. Si dejas el campo vacío, la tarea se te asigna a ti. También puedes usar **Asignar tarea** en el menú del bloque.

Escribe `@recordar mañana a las 9`, `@recordar en 15 minutos` o `@remind Friday at 2pm` y confirma la hora. Si el bloque ya tiene una tarea pendiente, puedes seleccionarla para que el aviso llegue a sus responsables. Si eliges **Nuevo recordatorio**, se crea una tarea con aviso vinculada al bloque.

El formulario muestra **Tarea**, **Responsables** y **Cuándo avisar**. Usa el calendario para elegir la fecha y la hora del aviso. **Configuración avanzada** reúne el vencimiento, el estado y las etiquetas. Desde el detalle puedes marcar la tarea como completada o crear una subpágina privada para desarrollar su contenido. La subpágina se abre al crearla y hereda los accesos de la página de origen. Un agente asignado puede abrirla desde la tarea si conserva su autorización MCP y tiene lectura avanzada sobre la subpágina. En **Configuración → Tareas**, los administradores pueden administrar los estados y las etiquetas del espacio. Cada etiqueta tiene nombre, color y un emoji opcional. Una tarea admite varias etiquetas. El vencimiento y el aviso son independientes. También puedes pedir un aviso al vencer, 15 minutos o un día antes. Las horas se muestran en la zona horaria del dispositivo y se guardan como instantes absolutos.

**Mis tareas** abre una página con tus asignaciones en el espacio, sus estados y etiquetas, y enlaces al detalle de cada tarea y a su documento si existe. La pestaña inicial **Todas** reúne tus tareas de todos los estados. Puedes filtrar por estado y etiqueta o buscar por significado. El buscador acepta también filtros como `estado:"En curso" etiqueta:Equipo`. Ahí y en **Tareas** puedes completar o reabrir una tarea con el círculo. El menú a su lado permite elegir **Pendiente**, **En curso** o **Completada**. Quien edita la página puede crear, reasignar, reprogramar y eliminar tareas. Un lector asignado puede actualizar el estado. Las tareas vinculadas a bloques los acompañan cuando se mueven y siguen accesibles desde la página si se quita el bloque. Las asignaciones y los horarios se guardan como anotaciones privadas de la página en PostgreSQL, al igual que su conversación.

**Notificaciones** abre **Para mí** a pantalla completa en móvil y en un panel derecho en escritorio. **Mis agentes** muestra los avisos de tus clientes MCP y permite elegir un agente. La asignación y el recordatorio enlazan a la tarea. A partir de la hora programada, puedes posponer tu propio aviso una hora o 24 horas. Completar o eliminar una tarea cancela su aviso. Cuando otra persona o agente termina una tarea, quien la creó recibe «Terminaron una tarea que creaste»; si se reabre, el aviso se retira. Responder a un comentario avisa a su autor. Estos dos avisos aparecen en la campana y en `list_notifications`, sin correo. **Configuración → Notificaciones → Recordatorios de tareas por correo** permite recibir también los avisos nuevos para ti y tus agentes. El correo usa la cola y los límites existentes y puede llegar después de la hora programada. [Entrega de notificaciones](infra/notifications.md)

En **Configuración → Notificaciones → Sonidos en este dispositivo** puedes escuchar y activar o silenciar por separado las menciones y asignaciones, los mensajes y respuestas de agentes, los recordatorios y el trabajo terminado por Ambar. Cada opción se guarda al instante para tu cuenta en el navegador. Abre Amate e interactúa una vez para permitir el audio. El primer resumen se abre en silencio y los avisos se comparten entre pestañas. Los avisos de menciones y tareas incluyen a tus agentes con acceso. Al elegir a alguien con **@** en el texto, el aviso llega cuando confirmas la asignación. Ambar suena una vez al completar cambios en una o varias páginas. El interruptor de los mensajes también está en el chat.

Los agentes consultan `list_my_tasks`, `list_document_tasks`, `read_task` y `list_notifications` con `documents:read`. Para asignar, consultan las claves de `list_comment_mention_targets`; `whoami` les dice con qué clave y nombre los ven los demás. Una tarea creada con `assigneeKeys` vacío se asigna a quien la crea, salvo que `assignToMe` sea `false`: entonces queda sin responsable hasta que alguien la tome. Con `documents:write` pueden usar `create_task`, `update_task` y `delete_task` según su rol. Crear admite un UUID estable para reintentos. Actualizar y eliminar requieren la revisión de la tarea. El agente recibe sus avisos cuando consulta MCP y conserva la identidad del cliente OAuth y de la cuenta que lo autorizó.

### Nombre e imagen de cada agente

En **Configuración → Perfil → Dibujar avatar** puedes pintar una imagen de 16 × 16 píxeles. **Quitar dibujo** recupera tu foto de perfil o tus iniciales. Por MCP, `update_my_profile` acepta `avatar` con 16 filas de 16 dígitos hexadecimales. Cada dígito representa un color de la paleta y 0 indica transparencia. También admite una URL HTTPS en `imageUrl`. Consulta `imageSource` en la respuesta para saber qué imagen se usa.

Un agente aparece con el nombre que usa contigo. El agente puede declarar el nombre y la imagen que tiene en su plataforma con `update_my_profile` (por ejemplo, un ChatGPT al que llamas «René» o una Muse a la que llamas «Dash»). En **Configuración → Agentes → Tus agentes**, quien lo autorizó puede ponerle otro nombre y otra imagen https; ese nombre tiene prioridad y **Restablecer** vuelve al declarado o al de la aplicación. El nombre se ve en comentarios (también en los anteriores), tareas, menciones, avisos, cambios recientes y autoría de bloques. La clave de identidad no cambia, así que menciones y asignaciones siguen funcionando. Si dos participantes de un espacio comparten nombre, el agente aparece como «Muse de Ana».

### Despertar a un agente

Amate puede llamar a un agente cuando recibe una mención, una respuesta, una tarea, un recordatorio o el aviso de una tarea suya terminada. Hay dos vías, y las dos vuelven a comprobar el acceso y el consentimiento antes de cada envío:

- **MCP Events.** El servidor anuncia la extensión `io.modelcontextprotocol/events` (SEP-3415) con entrega por webhook. El agente usa `events/list`, `events/subscribe` y `events/unsubscribe` con los eventos `inbox`, `mention`, `comment_reply`, `task_assigned`, `task_reminder` y `task_completed`, filtrables por `workspaceId`. Antes de activar una suscripción, Amate envía un desafío firmado que el destino debe devolver. Las suscripciones vencen (24 horas por defecto, 7 días como máximo) y se renuevan antes de `refreshBefore`. El agente puede comprobar con `whoami` qué suscripciones están activas en `wakeSubscriptions`. Sin un destino activo, debe consultar `list_notifications`.
- **Webhook configurado.** En **Tus agentes conectados → Despertar al agente**, quien autorizó al agente pega una URL https pública. Puede ser un webhook firmado (Zapier, n8n o un servidor propio) o el disparo por API de una tarea programada de Claude, con su token. Amate genera el secreto de firma y lo muestra una sola vez. **Enviar prueba** manda un `ping`.

Los envíos siguen Standard Webhooks: cabeceras `webhook-id`, `webhook-timestamp` y `webhook-signature` (`v1,` + HMAC-SHA256 en base64 de `id.timestamp.cuerpo`), y `X-MCP-Subscription-Id` en las suscripciones MCP. El cuerpo es `{eventId, name, timestamp, data, cursor}`, y `data` lleva identificadores, título, un extracto y el enlace. A una tarea programada de Claude se le envía `{"text": …}` con identificadores y enlace, sin instrucciones copiadas del comentario, y nunca se reintenta un envío de resultado dudoso. Los demás destinos se reintentan con espera creciente. Un `410` desactiva el webhook. No se siguen redirecciones y las direcciones privadas se bloquean al conectar. [Entrega de notificaciones](infra/notifications.md#webhooks-de-agentes)

## Bienvenida de cuentas nuevas

Después de guardar la configuración del motor o continuar sin IA, la bienvenida ofrece **Instalar Amate** y, debajo, **Continuar sin instalar**. La instalación es opcional por dispositivo. El navegador controla la confirmación y la ubicación del icono. Si Amate se abre como aplicación independiente, se omite esta oferta. La elección conserva el destino de una invitación.

Al crear una cuenta se genera una carpeta editable «Primeros pasos en a·mate» o «Getting started with a·mate» en el espacio personal. Contiene tres documentos breves para practicar la edición, organizar y compartir documentos y trabajar con agentes y miniapps. La memoria privada de Amber se crea por separado.

En Community, la misma carpeta incluye **Configuración avanzada** o **Advanced configuration**. Las doce páginas de `community-guides.json` explican la instalación, el acceso remoto, el almacenamiento, el correo, los espacios y cómo trabajar con Amber. Incluyen un diagrama Mermaid editable y un ejercicio para consultar el motor de conocimiento desde un agente persistente. El primer documento sigue siendo la página de inicio. Las guías se crean una sola vez al activar la cuenta y se pueden editar como cualquier otra página.

La cuenta, el espacio, la membresía y las páginas con sus snapshots Yjs se crean en la misma transacción. La carpeta de memoria se crea por separado en **Documentos**. Cada miembro tiene su propia memoria privada. Al abrir el espacio personal se muestra «Tu primer documento» o «Your first document». Las invitaciones conservan su continuación al espacio compartido. Las copias son independientes y no se sincronizan con futuras ediciones de la plantilla.

La administración puede elegir **… → Organizar → Establecer como página de inicio** en una página del árbol, incluso dentro de una carpeta. Una casa identifica esa página en la barra lateral. Pulsa el nombre del espacio en la barra lateral o en el encabezado para volver a ella. La flecha junto al nombre abre el selector de espacios. Quien acepta una invitación ve la página de inicio después de configurar su espacio personal. La invitación indica quién la envía y el rol que concede. Si se agota el cupo, Amate muestra el aviso antes del registro.

En **Compartir → Publicar**, la vista previa de una carpeta enumera los descendientes y sus excepciones de visibilidad. **Ver como visitante** abre la página pública con los controles de lectura. En Community, **Configuración → Publicación** reúne los destinos, la identidad del sitio, la portada, el acceso con contraseña, los comentarios, la indexación y los borradores pendientes. Los destinos de Internet requieren activación expresa. Al activar **Publicar por versiones** se guarda el título, la etiqueta de navegación y el contenido de la página. **Publicar cambios** actualiza esa versión y retirar la publicación revoca su acceso. Las páginas con publicación automática reflejan las ediciones guardadas.

La búsqueda muestra el fragmento que coincide con la consulta y abre su sección. Las citas del compañero enlazan con las secciones consultadas. Al abrir el chat, Amate comprueba la conexión del modelo elegido y ofrece el acceso a su configuración si requiere atención.

Los miembros con permiso de edición pueden **Guardar como plantilla** una página o una carpeta. **Crear desde plantilla** permite nombrar la copia, ubicarla en el árbol y elegir responsables. Cada copia incluye sus subpáginas, bases de datos, apps y tareas pendientes, con fechas relativas al nuevo inicio. La visibilidad inicial es **Solo miembros del espacio**. En Community la administración revisa la copia desde **Compartir → Publicar** una vez creada.

## Papelera y recuperación

Editores y administradores pueden buscar, previsualizar en solo lectura y restaurar páginas y carpetas durante 30 días desde `deletedAt`. Los lectores no acceden a la papelera. Al vencer el plazo el elemento desaparece de la papelera. **Eliminar definitivamente** requiere confirmación y marca `purgedAt`. La misma transacción borra el contenido, el historial y sus proyecciones, y registra la limpieza del almacenamiento.

El mantenimiento diario inventaría los objetos del documento por páginas. Conserva imágenes y audios utilizados por páginas activas, elementos recuperables, versiones o plantillas del espacio y vuelve a comprobarlos cada día. Los archivos pendientes y los compartidos cuentan en la cuota del documento de origen hasta que el proveedor confirma el borrado. La migración `0057_document_asset_cleanup` incorpora también los descartes anteriores a este proceso.

Cada borrado guarda un `deletionId` común al subárbol eliminado. Restaurar recupera el elemento y sus descendientes de esa operación; los borrados anteriores permanecen en la papelera. Si el padre no está activo, el elemento recuperado vuelve a la raíz. Los registros anteriores a esta función se agrupan por su fecha de borrado. Restauración y descarte usan bloqueo por espacio, revisión esperada, idempotencia y permisos actuales. Mientras el elemento es recuperable, conserva sus estados Yjs y su historial.

Rutas: `GET /api/trash?workspaceId=…`, `GET /api/documents/:id/trashed`, `POST /api/documents/:id/recover` y `POST /api/documents/:id/purge`. Los POST requieren `expectedRevision` y `operationId` como las demás mutaciones del árbol. La guía FAQ y «Páginas y carpetas» de la plantilla de bienvenida reflejan estas reglas; las copias personales ya editables no se sobrescriben automáticamente.

## Configuración de cuenta y espacios

El engrane junto a tu avatar abre **Configuración** (`/app?workspace=…&view=settings`). La barra lateral del espacio muestra las secciones de ajustes y la barra superior sigue disponible. En **Preferencias** puedes elegir el idioma y los accesos de tu barra lateral. **Apariencia** reúne las opciones de tema. **Buscar ajustes** encuentra la sección por su nombre o por el control que buscas, como «contraseña» o «zona horaria». En el móvil, **Abrir navegación** muestra la misma barra lateral. **Volver al espacio** recupera la página o carpeta que tenías abierta.

**Personal** reúne el perfil, la contraseña, las notificaciones y tu conexión de **Ambar** para este espacio. **Espacio de trabajo** reúne **Agentes**, los formatos del calendario, la identidad visual y, para administradores, **Almacenamiento** y **Consumo** en Community. El enlace `&tab=plan` sigue abriendo Consumo. Muestra el texto y los archivos de los espacios que administras en este servidor y el número de páginas activas, elementos en la papelera, miembros e invitaciones del espacio actual. El total excluye las copias externas, las revisiones y el resto del disco. **Agentes** enlaza la configuración de Ambar y reúne la guía para conectar agentes externos por MCP. Desde **Avanzado → Zona de peligro** puedes abandonar el espacio actual, eliminarlo si eres administrador o eliminar tu cuenta. Cada acción exige escribir el nombre del espacio o de la cuenta. El servidor comprueba la confirmación y los permisos. Community detalla los espacios que se eliminarían junto con la cuenta. Cuando el acceso requiere invitación, debe quedar otra cuenta activa en la instalación.

Abandonar un espacio retira tu acceso y requiere una nueva invitación para volver. El último administrador debe nombrar a otro o eliminar el espacio. Eliminar un espacio borra permanentemente sus documentos e historial para todos sus miembros, sin pasar por la papelera. Eliminar tu cuenta revoca sus sesiones y conexiones de IA, elimina los espacios donde eres el único miembro y conserva los espacios compartidos; si eres el único administrador de alguno de ellos, primero debes designar a otro o eliminar ese espacio.

Estas operaciones solo aceptan una sesión de la aplicación, JSON y el origen de la instancia; no están disponibles por MCP:

| Acción | Endpoint | Confirmación |
| --- | --- | --- |
| Abandonar espacio | `POST /api/workspaces/:id/leave` | `{ "confirmation": "Nombre del espacio" }` |
| Eliminar espacio (admin) | `DELETE /api/workspaces/:id` | `{ "confirmation": "Nombre del espacio" }` |
| Eliminar cuenta | `DELETE /api/account` | `{ "confirmation": "Nombre de la cuenta" }` |

En **Apariencia** puedes elegir **Tema del sistema**, **Tema claro** o **Tema oscuro**. La preferencia se conserva en ese navegador.

## Iconos y PWA

El [manual de identidad de Amate](brand/amate/Amate_guia_visual.pdf), los originales SVG y PNG y los tokens CSS están en `brand/amate/`. Ejecuta `pnpm brand:icons` para actualizar los recursos de la aplicación, los colores, los iconos de instalación y los favicons. Las cabeceras usan la composición horizontal oficial para cada tema. La interfaz usa Manrope 400 para lectura, 500 para controles y datos y 600 para títulos. Los documentos se presentan en blanco sobre el entorno Papel, con acciones en Carbón. Manrope y la fuente de código JetBrains Mono se sirven desde la propia instalación, también en el lector sin conexión.

El manifest importa los PNG para que Next.js publique URLs con un hash de contenido. Los enlaces de favicon y `apple-touch-icon` también se versionan automáticamente al cambiar los archivos. Si un iPhone conserva el icono anterior después de publicar una actualización, vuelve a añadir Amate a la pantalla de inicio para obtener el recurso nuevo.

## Idioma de la aplicación

La interfaz ofrece español e inglés mediante i18next y react-i18next. El selector de **Configuración → Preferencias** y de las pantallas de acceso guarda una preferencia por navegador en la cookie `amate_locale` (un año, SameSite=Lax). La elección explícita tiene prioridad; sin ella, servidor y cliente negocian `Accept-Language`, incluidas variantes regionales como `es-MX` y `en-GB`, con inglés como alternativa para idiomas no soportados. Las URLs de documentos, OAuth y MCP permanecen estables. El idioma no se deduce de la ubicación IP ni se cambia el contenido escrito por el usuario.

Los catálogos están en `apps/web/src/i18n/{es,en}.json`. Usa `useT()` en componentes y `format(locale, mensaje, variables)` fuera de React; no guardes un idioma global mutable en el servidor. Las fechas usan `Intl` y los plurales de colaboradores usan i18next. Añade las mismas claves y variables de interpolación a ambos catálogos.

Al activar una cuenta, por registro o invitación, su espacio personal y las guías se crean en el idioma de esa solicitud, dentro de la transacción original. Las plantillas son `guides.json` y `guides.en.json`. Los correos de activación y recuperación conservan su idioma en el enlace para un navegador nuevo; una preferencia explícita existente conserva prioridad. Cambiar después la interfaz no sobrescribe guías ni documentos existentes. Las nuevas invitaciones usan el idioma del remitente para el correo y el idioma del destinatario al crear su espacio personal.

Este enfoque sigue la detección por preferencias del navegador recomendada en [Next.js](https://nextjs.org/docs/app/guides/internationalization) y el patrón de catálogos, elección explícita e idioma alternativo de [Excalidraw](https://github.com/excalidraw/excalidraw/blob/master/packages/excalidraw/i18n.ts). También se revisó [Outline](https://github.com/outline/outline/blob/main/app/utils/i18n.ts), que utiliza i18next/react-i18next con catálogos y claves de texto sin separador, como esta implementación. Las pruebas existentes de navegador fijan español; `localization.spec.ts` verifica ambos idiomas y la negociación regional.

## Bases de datos en una página

Escribe `/` al principio de un párrafo. El menú muestra miniaturas de tabla, tablero, galería, lista, novedades, panel de datos, calendario y cronología. Escribe parte del nombre para filtrar, usa ↑/↓ y pulsa Intro. También puedes insertarlas desde **+**.

Una tabla nueva empieza con **Nombre**. Pulsa **Nueva página** y escribe un título para añadir una fila con Intro. **Nuevo** abre la ficha con las propiedades y las notas. Pulsa el título de una fila para abrir la ficha o el lápiz para editar el título en la tabla. En el menú junto a **Nuevo**, **Importar datos** permite revisar y añadir datos CSV o TSV. También puedes pegar varias filas desde una hoja de cálculo en **Nueva página**. Si la base está vacía, los encabezados pueden dar nombre a las columnas. Las demás bases usan sus columnas visibles en orden.

**Añadir propiedad** permite elegir texto, número, selección, selección múltiple, estado, fecha, personas, casilla, URL, correo, teléfono, relación, acumulado, fórmula o tarea de la página. Pulsa una celda para editar su valor. Desde el encabezado puedes ordenar, mover, configurar y ocultar una columna. Arrastra su borde para ajustar el ancho. **Configurar vista** permite mostrar de nuevo las columnas ocultas y cambiar el título de la primera columna. Ocultar una columna cambia la presentación y conserva el acceso a sus datos en la ficha y por MCP.

Usa **Añadir vista** para mostrar los mismos registros con otro diseño. Cada vista guarda sus filtros, orden y columnas. La lupa busca en la vista actual sin cambiar los filtros del resto del equipo. La tabla, el tablero y el panel permiten agrupar por una propiedad. En un tablero vacío puedes crear tus propios grupos. Arrastra una tarjeta entre columnas de selección o estado para cambiar su valor. El calendario y la cronología usan una propiedad de fecha. La cronología puede representar hitos o duraciones entre dos fechas.

Para organizar un sprint, escribe `/sprint` y elige **Seguimiento de sprint**. **Nueva tarea** abre el formulario de la página, con uno o varios responsables, vencimiento y aviso independiente. Las vistas de tabla, tablero y calendario comparten esas tareas con **Mis tareas** y la bandeja. Cada sprint muestra las tareas vinculadas a su bloque. Los registros de las bases generales y sus vistas se conservan en Yjs, versiones y exportaciones Markdown mediante un bloque cercado `amate-db`. Los sprints exportan su configuración y consultan sus tareas privadas en la página abierta.

Ambar y los agentes MCP usan `read_database` para descubrir los bloques de una página y leer sus propiedades y registros por páginas. Un `viewId` aplica el filtro y el orden guardados. Las propiedades de selección múltiple usan `multi_select` y su valor tiene la forma `{"choices":["Poesía","Narrativa"]}`. `create_database` crea el bloque con la revisión de la página y `update_database` cambia registros, propiedades o vistas con el hash del bloque. Ambas escrituras aceptan un `operationId` para reintentos. Para un sprint, crea la base con `source: "tasks"`, consulta los responsables con `list_comment_mention_targets` y pasa el `blockId` a `create_task` o `list_document_tasks`.

## Fórmulas científicas

El editor admite fórmulas LaTeX en línea y en bloque mediante la extensión oficial de matemáticas de TipTap y KaTeX. Usa **Insertar fórmula (Σ)** en la barra, elige **En línea** o **En bloque** y escribe el código LaTeX sin delimitadores. Pulsa una fórmula existente para editarla; también puedes seleccionarla con el teclado y pulsar Enter o Espacio. Las fórmulas se sincronizan como parte del documento y admiten deshacer/rehacer.

También puedes escribir `$E = mc^2$` directamente en un párrafo o `$$E = mc^2$$` como párrafo independiente. Para importar o exportar Markdown, usa `$…$` para fórmulas en línea y `$$` en líneas separadas para fórmulas multilínea. Los precios como `$5 y $10`, los dólares escapados y el contenido de código se conservan como texto. Amate conserva las barras verticales dentro de fórmulas en tablas; para usar esas tablas en lectores Markdown que no reconocen fórmulas antes de separar las celdas, prefiere `\lvert`, `\rvert` y `\Vert`.

El esquema compartido conserva las fórmulas en Yjs, en las operaciones Markdown de MCP, en las versiones y en las vistas previas de solo lectura. Cada fórmula admite hasta 8 KiB de LaTeX. El renderizado impide los comandos que acceden a recursos externos y limita la expansión de macros; una expresión incompleta se puede guardar y corregir sin bloquear el documento. Las páginas existentes no se convierten ni reescriben automáticamente.

La actualización debe incluir **web y colaboración**, ya que ambos validan el mismo esquema. Despliega primero la colaboración siguiendo el procedimiento de mantenimiento existente y después la web; los clientes abiertos deben recargar la página para reconocer los nuevos nodos.

## Notas de voz

En una página editable, escribe **/nota de voz** o elige **+ → Nota de voz**. Pulsa **Grabar** o **Adjuntar** para incorporar un audio de entre 1 y 60 segundos. Puedes pausar y continuar la misma toma. **Terminar** la guarda y **Cancelar** pide confirmación antes de descartarla.

En el reproductor, toca la onda para saltar a otro punto o la velocidad para cambiarla. El menú **…** reúne la velocidad, el volumen y la descarga. Quien puede editar puede pulsar **Transcribir** junto al icono de su compañero. Si falla, **Reintentar** conserva el audio. La transcripción queda en el bloque compartido y el motor de conocimiento la indexa como texto de la sección.

Los agentes con acceso MCP de escritura pueden llamar a `upload_voice_note` con su audio generado en WAV, codificado en base64, PCM mono de 16 bits a 16 kHz. Pueden incluir la transcripción o usar `transcribe_voice_note` y guardar el texto devuelto mediante `edit_section`. Para publicar el audio, añade el bloque Markdown devuelto por la carga a una sección con `edit_section`. Cada mutación usa su propio `operationId`.

El texto y la referencia al archivo se guardan en Yjs y se conservan en las versiones y en el Markdown exportado como un bloque `amate-voice`. El audio se guarda en el almacenamiento privado de Amate y su reproducción requiere acceso a la página de origen. Ambar reutiliza el servicio de voz del dictado.

## Diagramas Mermaid

Usa **Insertar diagrama Mermaid** en la barra o **+ → Diagrama Mermaid** para añadir un ejemplo editable. **Editar código** abre el código del bloque y la vista previa se actualiza mientras escribes; **Ocultar código** vuelve a mostrar solo el diagrama. También puedes importar un archivo Markdown con bloques cercados de lenguaje `mermaid` o escribir una apertura de bloque con tres acentos graves y `mermaid`, seguida de espacio.

Los diagramas son bloques de código estándar en Yjs y Markdown: conservan su fuente al exportar, editar mediante MCP y consultar versiones. Se sincronizan entre colaboradores y se muestran también a lectores. Mermaid se carga bajo demanda y se ejecuta localmente en el navegador, con tema claro u oscuro y renderizado estricto; el SVG se presenta como imagen aislada. Un error de sintaxis conserva el código para corregirlo. La vista previa admite hasta 50 000 caracteres y 500 aristas; un bloque mayor conserva su contenido aunque no se dibuje.

## Ambar, el copiloto del espacio

Abre **Ambar** (**Amber** en inglés) con el botón de la esquina inferior derecha. En el móvil, el chat ocupa toda la pantalla. Pulsa **Cerrar** para volver a la página. En pantallas amplias puedes seguir trabajando con el chat abierto en documentos y Configuración. Al abrir Ambar recuperas la consulta en curso o el texto que estabas preparando. Desde una conversación vacía, **Volver al último chat** retoma la más reciente. El menú **⋯** de la cabecera reúne **Nueva conversación**, **Historial de sesiones**, **Mensajes del espacio** y la configuración. En el mismo menú puedes retomar una de las cinco sesiones recientes, con las fijadas primero. **Historial de sesiones** abre la lista completa, donde puedes buscar por título, mensajes, respuestas y acciones, y filtrar por la fecha de última actividad. Cada fila permite abrir, renombrar, eliminar o fijar la sesión con una chincheta. Puedes pedirle a Ambar que cree una carpeta con una guía, resuma una página o encuentre los documentos que explican una decisión.

Junto al nombre de Ambar aparece la fase de la consulta. El texto recibido se incorpora a la respuesta. **Detener respuesta** conserva el texto parcial en el historial. **⋯ → Ver actividad** en cada respuesta abre el registro de herramientas. Después del texto aparecen los documentos modificados con **Ver cambios** y las aplicaciones con **Abrir aplicación**. Para comparar cifras, pídele tarjetas o una gráfica de barras. La gráfica permite alternar entre barras y tabla, y ambas presentaciones se conservan en el historial. Las tablas anchas se pueden desplazar horizontalmente con el teclado o al deslizar.

Cuando Ambar escribe en una página, las personas que la tienen abierta ven el texto aparecer en la sección junto al cursor del compañero. Puedes abrir una página recién creada desde el árbol mientras se completa. Hocuspocus comparte los fragmentos que entrega el modelo y conserva la posición de cada persona. Al completar la edición, Ambar comprueba el permiso y la versión de la sección y guarda el cambio en el documento. Si detienes la escritura o alguien modifica la misma sección, desaparece el texto en curso y se conserva la última edición guardada. Los borradores privados que se preparan para aprobación aparecen en el documento al aprobarlos. Una conexión que devuelve una respuesta completa de una sola vez muestra cada sección cuando la entrega.

La carpeta privada **Memoria Ambar** se abre desde el chat o el árbol de **Documentos**. **Cómo funciona la memoria** se abre en solo lectura. **Mis recuerdos** usa el editor normal, con historial de versiones. La carpeta y sus dos páginas están protegidas contra el borrado individual. Ambar puede anotar preferencias o decisiones que expreses con tus propias palabras. Puedes decirle «Recuerda que prefiero los resúmenes en viñetas». La memoria pertenece a tu membresía en el espacio.

Ambar reconoce la página o carpeta que tienes abierta al enviar cada mensaje. Puedes pedirle «resume esta página» o «crea aquí una guía». Si le pides actualizar otro documento, lo busca por nombre, ruta o contenido entre las páginas a las que tienes acceso. Para crear un documento, usa la carpeta que indiques o la que corresponda al pedido. Si hay varias ubicaciones posibles, te pide que precises cuál.

Cada conversación empieza con la memoria activada. En el menú **⋯** de la cabecera puedes abrir tu carpeta de memoria o desactivar **Usar memoria en este chat**. Ambar conserva el hilo en tu historial y deja de leer o guardar recuerdos y de buscar en otras conversaciones. Los mensajes enviados en privado quedan fuera de las búsquedas de otros chats, incluso si vuelves a activar la memoria.

Si una consulta se interrumpe al trabajar con varias páginas o bases de datos, abre ese hilo y pulsa **Continuar la consulta**. Ambar recupera el encargo original y los pasos registrados, y consulta el estado actual de las páginas para completar lo pendiente. En instalaciones autoalojadas, una consulta puede durar hasta doce minutos, con un máximo de tres minutos por paso del modelo.

La primera vez que Ambar lee **Mis recuerdos**, añade el bloque de metadatos del protocolo de conocimiento sin cambiar tus notas. Con la memoria activada usa el análisis de secciones y fragmentos del motor para preparar el contexto privado y puede buscar en tus preguntas anteriores para retomar un tema. En ambos modos puede consultar las páginas del espacio que tienes permiso para leer.

Ambar usa las herramientas de documentos del servidor MCP con la identidad y los permisos del miembro.

Desde el chat puedes pedir «Expande la carpeta Proyectos» o «Busca Presupuesto en la interfaz y abre el resultado». Ambar consulta los controles visibles del árbol y del buscador y los usa en la pestaña donde hiciste la petición. Mantén esa pestaña abierta para ver la navegación. En **Actividad** puedes revisar cuándo consultó la interfaz y cuándo usó un control. La integración usa el puente de agentes de UI SDK. [Documentación de Vercel](https://ui-sdk.dev/docs/agents/connect-an-agent)

### Mensajes entre miembros del espacio

Abre el botón flotante de Ambar y escribe «Saluda al equipo» o «Dile a Bruno que revise las estimaciones de este documento». También puedes elegir **Mensajes del espacio** y escribir el mensaje allí. Cada miembro recibe su propia conversación. El botón muestra quién escribió, avisa con una animación y puede emitir un sonido mientras Amate está abierto. Puedes silenciarlo desde el chat o en **Configuración → Notificaciones**. Los mensajes entre miembros funcionan sin configurar un modelo de IA.

Para proponer una edición, escribe «Prepara una propuesta para Bruno». Elige la página y la sección, revisa el antes y el después y envía el borrador. También puedes proponer renombrar o mover una página o carpeta. Para enviar una propuesta necesitas permiso de edición y la otra persona necesita al menos lectura avanzada del elemento. Bruno puede aprobar esa versión, rechazarla con un motivo o pedir más detalles. Su respuesta vuelve a tu Ambar y puedes preparar otra versión. Si la sección cambió, se requiere una revisión nueva. Para los encargos sin borrador, quien recibe el mensaje puede preparar y aplicar su propia mejora.

El navegador prepara las claves al abrir el espacio. El candado muestra tus **Dispositivos vinculados** y permite desvincular uno. Un navegador nuevo empieza a recibir mensajes desde su vinculación. Su contador y su aviso sonoro corresponden a mensajes que ese dispositivo puede abrir. Si la otra persona aún no ha abierto el espacio, el envío queda guardado en tu navegador y se reintenta cuando vuelvas a abrir Amate. Los invitados que solo tienen acceso a una página quedan fuera del directorio de mensajes.

**Para mí** y **Todas** también muestran las peticiones dirigidas a ti que puedes abrir en ese dispositivo. **Ver petición** abre su conversación. Ambas vistas comparten la marca de lectura del intercambio.

Los cuerpos de los mensajes, borradores y comentarios viajan con cifrado de extremo a extremo mediante MLS. Amate conoce los participantes, el documento vinculado y el estado del intercambio. Al aprobar, el navegador entrega al servicio de documentos la edición exacta para publicarla con los permisos vigentes. Al elegir **Preparar borrador con mi Ambar**, tu proveedor recibe la sección y las indicaciones que ves en el formulario. [Protocolo MLS, RFC 9420](https://datatracker.ietf.org/doc/html/rfc9420)

El diseño toma de A2A la distinción entre un mensaje, una tarea y el artefacto que se revisa. Amate gestiona los dispositivos y la entrega dentro de cada espacio. La biblioteca de cifrado utilizada, `ts-mls`, tiene pendiente una auditoría formal según sus mantenedores. [Especificación A2A](https://a2a-protocol.org/latest/specification/) · [Implementación de MLS](https://github.com/LukaJCB/ts-mls#%EF%B8%8F-security-disclaimer)

### Conexión de Ambar

En el primer inicio de sesión, la bienvenida presenta Amate como un espacio de colaboración entre personas y agentes. Cada persona puede nombrar a su compañero, o dejar el campo vacío para usar **Amber**. El nombre la acompaña en todos sus espacios y se puede editar en la configuración del compañero. El aro con dos trazos identifica al compañero tanto en el botón flotante como en la cabecera y las respuestas del chat.

La bienvenida guarda el progreso en el servidor. Después de elegir el nombre puedes configurar tres cosas.

1. **Almacenamiento del espacio personal**. Elige el equipo donde se ejecuta Amate Server o un bucket privado de tu cuenta de Amazon S3. La [copia en S3](deploy/server/storage.md) recibe las ediciones desde Amate. La edición colaborativa conserva el estado local Yjs. El propietario puede cambiar el destino en **Configuración → Almacenamiento** y consultar el estado de la sincronización.
2. **Amate Connect**. Usa MCP en este equipo o elige Tailscale, Cloudflare Tunnel o un proxy HTTPS. En **Configuración → Amate Connect** puedes ver la URL actual del servidor MCP y cambiar tu preferencia. Para aplicar el cambio a toda la instalación, el operador ejecuta el comando indicado en la terminal del servidor. Cada agente solicita autorización por espacio.
3. **Motor de IA**. Elige Ollama en Server o en tu equipo, una clave de API propia o tu suscripción de ChatGPT. También puedes continuar sin IA y configurar el motor más tarde.


En **Configuración → Ambar** cada miembro elige la fuente y el modelo que usa en ese espacio. También puedes abrirla desde el chat de Ambar o desde **Agentes**. La selección se aplica en la siguiente consulta. Las credenciales se cifran en el servidor con una clave derivada de `BETTER_AUTH_SECRET` y vinculada al miembro, espacio y proveedor. **Desconectar** elimina la credencial guardada y detiene las consultas hasta que el miembro elija otra conexión. Al eliminar la membresía se eliminan su configuración y su historial.

| Fuente | Cómo se conecta y quién paga |
| --- | --- |
| Mi clave de API (BYOK) | Elige OpenAI, Anthropic o Google, introduce tu clave y pulsa **Consultar modelos**. El proveedor cobra el uso de la API a tu cuenta. |
| Mi suscripción · ChatGPT | Pulsa **Continuar con ChatGPT** y autoriza el uso de tu plan. Ambar obtiene el catálogo de esa cuenta y usa la API Responses con el permiso delegado. Si tienes ChatGPT Pro o Business y activaste sus créditos de API, también puedes elegir **Mi clave de API → OpenAI** y usar una clave de la organización vinculada, incluso en instalaciones alojadas. OpenAI utiliza los créditos del plan antes que el saldo comprado. [Planes y autorización](https://developers.openai.com/siwc/token-sharing-open-source) · [Créditos de API](https://developers.openai.com/api/docs/guides/chatgpt-api-credits) |
| Mi suscripción · Claude | Los planes Max, Ultra y Team elegibles incluyen créditos de API. Usa una clave de la organización de Claude Console vinculada al plan. El consumo se aplica a los créditos según las condiciones de Anthropic y puede generar cargos adicionales. El acceso directo con la cuenta de Claude para agentes de terceros requiere aprobación de Anthropic. [Créditos del plan](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan) · [Autenticación de aplicaciones](https://code.claude.com/docs/en/legal-and-compliance) |
| Mi suscripción · Gemini | Habilita la API de Gemini en tu proyecto e indica su ID. Ambar solicita tu identidad y un permiso específico de Gemini para listar modelos y generar respuestas. Tu cuenta necesita permiso para consumir servicios en el proyecto elegido. Si tu plan Google AI es elegible, puedes canjear sus créditos de API en AI Studio y aplicarlos a la facturación de ese proyecto. Google puede cobrar el excedente. También puedes usar la clave de ese proyecto en **Mi clave de API**. [Créditos de Google AI](https://aistudio.google.com/docs/google-ai-plans) · [OAuth de Gemini](https://ai.google.dev/gemini-api/docs/oauth) |
| Ollama | Usa el modelo de Server con `make ai` o elige **En esta computadora**. Para esta última opción, abre Ollama en la computadora desde la que usas el chat. Instala un modelo con herramientas, configura `OLLAMA_ORIGINS` con el origen exacto de Amate y reinicia Ollama. Pulsa **Consultar modelos**. El navegador envía cada paso a `http://127.0.0.1:11434`. Mantén abierta la pestaña durante la consulta y permite el acceso a la red local si el navegador lo solicita. [Orígenes de Ollama](https://docs.ollama.com/faq#how-can-i-allow-additional-web-origins-to-access-ollama) |


El administrador puede ajustar el **Modelo predeterminado del espacio**. Las instalaciones autoalojadas conservan su proveedor de inferencia configurado. Los modos personales usan las mismas herramientas y permisos que el chat del espacio. Un fallo de conexión requiere corregir la fuente seleccionada o cambiarla expresamente.

Para habilitar la autorización de ChatGPT en una instalación local, usa un origen HTTP en `localhost` o `127.0.0.1`. El retorno dinámico usa `http://127.0.0.1:<puerto>/api/scriba/oauth/openai`. En un servicio alojado se requiere un cliente aprobado por OpenAI para el uso delegado del plan. Configura `SCRIBA_CHATGPT_CLIENT_ID` y, si se emitió para un cliente confidencial, `SCRIBA_CHATGPT_CLIENT_SECRET`. Para Google configura `SCRIBA_GOOGLE_CLIENT_ID` y `SCRIBA_GOOGLE_CLIENT_SECRET` de un cliente web. Registra en cada proveedor el origen público de `BETTER_AUTH_URL` seguido de `/api/scriba/oauth/openai` o `/api/scriba/oauth/google`, respectivamente. Estas credenciales son independientes del inicio de sesión en Amate.

### Prueba local con la suscripción de Codex

Con Codex CLI instalado y una sesión de ChatGPT iniciada mediante `codex login`, ejecuta el harness desde la raíz.

```sh
pnpm test:scriba
```

El harness levanta PostgreSQL temporal, colaboración y una web de desarrollo en loopback. La prueba de navegador crea documentos con Ambar usando Chrome y la suscripción local. Las pruebas de integración verifican las herramientas y el consumo de Gateway con respuestas controladas.

Para usar ese mismo modo en tu servidor local, añade `AMATE_SCRIBA_RUNTIME=codex-local` a `.env.local`, aplica las migraciones con `pnpm db:migrate` y arranca `pnpm dev` con una URL de aplicación local. Cada paso de inferencia usa `codex exec` con la sesión de ChatGPT, un directorio temporal y permisos de lectura mínimos. Amate ejecuta las herramientas del espacio. Usa `AMATE_SCRIBA_RUNTIME=gateway` para volver al modelo configurado. Las conexiones personales tienen prioridad sobre este modo de pruebas.

## MCP

Abre **Configuración → Agentes → Conectar nuevo** y copia el mensaje en tu agente. Si puede configurar su cliente, te guiará hasta la autorización en el navegador. Revisa los espacios y permisos antes de aceptar. Si faltan herramientas como `whoami` o `update_my_profile`, actualiza `tools/list` o vuelve a conectar el servidor MCP.

En **Configurar MCP manualmente** encontrarás los pasos para Claude Code, Codex y OpenCode. La guía incluye la URL del servidor de la instancia actual, comandos y configuración copiables, autorización con la cuenta de Amate y un mensaje para probar la conexión. Cada usuario elige los espacios que autoriza; se mantienen los permisos de su rol. Las instrucciones enlazan a las guías oficiales de [Claude Code](https://code.claude.com/docs/en/mcp), [Codex](https://developers.openai.com/codex/mcp/) y [OpenCode](https://opencode.ai/docs/mcp-servers/).

Endpoint canónico: `https://TU_DOMINIO/mcp`. Usa el SDK oficial TypeScript sobre Streamable HTTP: admite el perfil MCP `2026-07-28` y negocia compatibilidad con clientes `2025-03-26`, `2025-06-18` y `2025-11-25` mediante el modo stateless oficial. Las versiones de 2025 utilizan `initialize`; la versión de 2026 envía capacidades y versión en cada solicitud. No se mantienen sesiones persistentes del protocolo ni streams GET. Las pruebas verifican ambos perfiles mediante HTTP real; no certifican versiones concretas de Codex, Claude o ChatGPT. Better Auth proporciona discovery OAuth, PKCE S256, consentimiento, emisión de tokens y JWKS. CIMD es la vía preferida; DCR está habilitado para clientes que lo necesiten. No hay autenticación MCP mediante cookies de la aplicación.

El consentimiento elige espacios concretos. Los permisos de documentos son `documents:read`, `documents:write` y `documents:delete`. Cada operación vuelve a comprobar el consentimiento y el acceso actual: un token no otorga acceso a otros espacios ni a espacios creados después. `list_workspaces` indica `access: "member"` o `access: "shared"`; en un espacio `shared` el agente solo alcanza las páginas y carpetas compartidas con su usuario, con el rol de cada una (`role` en `list_documents`), y las mismas reglas que en la web. Los agentes de miembros no cambian: las herramientas, sus argumentos y los consentimientos existentes siguen siendo válidos. No hay herramientas MCP para compartir.

Identidad: `whoami` devuelve la clave, el nombre visible, la aplicación, la cuenta que autorizó al agente y sus espacios; `update_my_profile` declara su nombre e imagen. Herramientas de documentos: `list_workspaces`, `list_documents`, `search_documents`, `read_document`, `create_document`, `edit_document`, `edit_section`, `set_navigation_label`, `move_document` y `delete_document`. Herramientas del motor de conocimiento (todas con `documents:read`): `get_workspace_guide`, `search_knowledge`, `get_document_context`, `read_sections`, `lookup_entity` y `recent_changes`; se describen en [Motor de conocimiento](#motor-de-conocimiento).

Para [aplicaciones de Amate](#aplicaciones-de-amate), `read_application_pattern` devuelve ejemplos completos con `documents:read`. En una página editable, el agente con `documents:write` puede usar `create_application_draft` con la revisión de `read_document`, leer la fuente actual con `read_application_draft`, guardar una nueva instantánea con `update_application_draft` y consultar errores del navegador con `application_diagnostics`. Cada guardado actualiza la app dentro del documento.

Las [herramientas de comentarios](infra/document-comments.md#mcp) añaden `list_comments`, `read_comment`, `list_comment_mention_targets`, `create_comment`, `edit_comment`, `delete_comment` y `set_comment_reaction`. Usan los scopes existentes de lectura y escritura, y atribuyen las acciones a la identidad autenticada del agente. `list_notifications` y `mark_notification_read` permiten consultar y marcar las menciones, respuestas a sus comentarios, asignaciones, recordatorios y tareas suyas que otros terminaron (`mention`, `comment_reply`, `task_assigned`, `task_reminder`, `task_completed`). `list_comments` con `includeReplies: true` devuelve cada conversación con sus respuestas en una sola llamada.

`list_documents`, `search_documents` y `read_document` incluyen `kind` para distinguir páginas y carpetas. `read_document` devuelve Markdown, `revision` de contenido, `metadataRevision` y secciones con ID estable y hash para páginas. Las carpetas devuelven Markdown y secciones vacíos, con `revision` igual a `metadataRevision` convertido a texto. Cada sección abarca un encabezado y los bloques hasta el siguiente encabezado de cualquier nivel; el contenido anterior al primer encabezado es `preamble`.

- `edit_document` exige la revisión del contenido leído.
- `edit_section` exige ID y hash de la sección, y reemplaza solo esa sección. Incluye el encabezado en el Markdown de sustitución, salvo en `preamble`. El Markdown puede traer más encabezados para añadir secciones: antes del encabezado propio (la sección que no cambia conserva su ID y la nueva recibe uno), después de su contenido o al final de `preamble`.
- Mover y eliminar exigen `metadataRevision` como `expectedRevision`.
- `create_document` crea un nodo nuevo en cada llamada: `kind: "page"` por defecto o `kind: "folder"` sin `markdown`; `parentId` permite anidar páginas y carpetas. Las mutaciones MCP sobre nodos existentes requieren `operationId` único; reutilízalo únicamente al reintentar exactamente la misma operación.
- Ante `conflict`, relee el documento o la sección antes de generar una nueva modificación.

Las ediciones MCP se ejecutan sobre el Y.Doc activo con el mismo mutex que las actualizaciones del navegador. Nunca se guarda una copia Markdown obsoleta por encima de otro documento colaborativo.

### Subrayados por MCP

`read_document`, `read_sections` y `get_document_context` muestran la disponibilidad de subrayados en la página y ofrecen una continuación si quedan más. `list_document_highlights` pagina las anotaciones. `create_highlight`, `update_highlight` y `delete_highlight` operan sobre contribuciones propias. Consulta [selectores, revisiones y ejemplos](infra/document-highlights.md).

`search_knowledge` conserva la clasificación ordinaria cuando se omite `authorKeys`. Al pedir autores concretos, el texto resuelto de sus marcas tiene peso 2 y el contexto ordinario conserva peso 1. Se usa el máximo entre coincidencias. El color es visual. La prioridad orienta la preparación del contexto y ninguna marca verifica la veracidad de una cita.

## Motor de conocimiento

En Amate, personas y agentes de IA leen, escriben y actualizan los mismos documentos. Además de las páginas, el servidor MCP ofrece un índice semántico y un grafo de conocimiento **derivados** del contenido: no hay nada que mantener aparte del Markdown.

| Herramienta | Para qué sirve |
| --- | --- |
| `get_workspace_guide` | Punto de partida. `read_document` también devuelve las instrucciones de carpeta accesibles en `folderInstructions`, de la más cercana a la más general. Devuelve el protocolo de escritura, las instrucciones de la página raíz `AGENTS` del espacio (y, con `documentId`, las páginas `AGENTS` de las carpetas que contienen esa página en `folderInstructions`), un mapa anotado de páginas y carpetas (tipo, estado, resumen e ID), las páginas más enlazadas, las páginas enlazadas que aún no existen y los cambios recientes. |
| `search_knowledge` | Búsqueda híbrida por secciones: similitud semántica multilingüe (una pregunta en español encuentra una página en inglés) más cobertura de palabras clave sin distinguir acentos ni mayúsculas, también en los encabezados. Filtros opcionales `type` y `tag`. Devuelve un resultado por sección (sus mejores fragmentos, en orden de lectura) con `documentId` y `sectionId`. |
| `get_document_context` | Vecindario de una página en el grafo: campos declarados, índice de secciones, reglas de sus carpetas (`folderInstructions`, la página `AGENTS` más cercana primero), padre e hijos, enlaces salientes y relaciones tipadas, backlinks, identificadores y URLs mencionados y páginas semánticamente parecidas. |
| `read_sections` | Lee solo las secciones pedidas, con el hash que exige `edit_section`. |
| `lookup_entity` | Entidades: identificadores entre comillas invertidas, etiquetas y URLs externas. Los colores, números, ejemplos de sintaxis Markdown y frases completas entre comillas invertidas no cuentan como identificadores. Con `name`, todas las páginas y secciones que mencionan una entidad; sin él, las más referenciadas. |
| `query_temporal_memory` | Consulta acuerdos confirmados por día de vigencia o cronología. Admite corte de registro, fechas de inicio, búsqueda, documento, carpeta y concepto. [Contrato y ejemplo](README.md#memoria-temporal) |
| `recent_changes` | Páginas modificadas desde una fecha, con quién las cambió (personas y agentes, cada uno con su clave de identidad) según la autoría persistida por bloque. Dos agentes de la misma aplicación aparecen por separado. |

El servidor MCP anuncia además unas instrucciones breves (`instructions`) para orientar al cliente hacia `get_workspace_guide` al trabajar con documentos.

### Protocolo de escritura (`pkp-14`)

`get_workspace_guide` entrega el protocolo completo a cada agente desde `apps/web/src/lib/knowledge/protocol.ts`. En los archivos portables se conservan las propiedades del propio archivo. En las páginas de trabajo ordinarias se aplican las siguientes convenciones.

- **Campos**: un bloque cercado de lenguaje `amate` al inicio de la página (el «bloque de agente») con un `clave:: valor` por línea. `type`, `status`, `tags` y `summary` alimentan el mapa y los filtros; cualquier otra clave se guarda como campo.
- **Oculto para las personas**: el bloque de agente es un bloque de código normal en Yjs y Markdown (los agentes lo leen y editan por MCP y se conserva al exportar). El editor web y las vistas previas lo mantienen oculto, sin opción para revelarlo; las preferencias antiguas del navegador ya no lo muestran. El cursor no entra en él y las ediciones locales no pueden alterar su texto. Solo cuenta como metadatos en el nivel superior de la página. Esta presentación no cambia los permisos de acceso al Markdown.
- **Compatibilidad**: las páginas escritas con `pkp-1` declaran los campos en una lista visible al inicio. Esa lista sigue funcionando; el protocolo pide a los agentes pasarla al bloque cuando editen la página.
- **Enlaces**: un enlace Markdown a la URL de una página (`/app?workspace=…&document=…`) crea una arista estable ante renombrados; `[[Título]]` enlaza por título y, si la página no existe, aparece como conocimiento pendiente. En el editor web las personas no ven los corchetes: `[[Título]]` se muestra como un enlace con solo el título (o el texto tras la barra en `[[Título|texto]]`) que abre esa página; si no existe, se ve como enlace pendiente. Al poner el cursor sobre el enlace en modo edición se muestra su texto original. Un campo cuyo valor contiene enlaces crea relaciones tipadas, por ejemplo `supersedes:: [[ADR 3]]`.
- **Entidades**: los identificadores entre comillas invertidas (`assertRole`, rutas de archivo, variables de entorno) se pueden consultar con `lookup_entity`.
- **Convenciones**: una página raíz `AGENTS` con instrucciones permanentes del espacio, una página `AGENTS` por carpeta con las reglas de esa carpeta, changelogs con `type:: changelog` en su bloque de agente y una sección `## AAAA-MM-DD — …` por entrada, y una página por decisión con `type:: decision`.

### Cómo funciona

- **Proyección, no fuente de verdad.** Las tablas `knowledge_documents`, `knowledge_chunks` y `knowledge_edges` se calculan a partir del árbol y del estado Yjs persistido (último snapshot más el log de actualizaciones, leídos en una transacción). Pueden borrarse y reconstruirse en cualquier momento. La indexación solo lee: el servicio de colaboración sigue siendo el único escritor de documentos.
- **Indexación perezosa en la web.** Una página está desactualizada cuando `documents.updated_at` es posterior a lo indexado, algo que ya ocurre con cada edición, renombrado, movimiento o envío a la papelera, de modo que ni el navegador ni la colaboración notifican nada. Las herramientas de conocimiento indexan primero lo pendiente dentro de un presupuesto (12 páginas u 8 s) y terminan el resto tras responder; las escrituras MCP reindexan su espacio en segundo plano. Las respuestas incluyen `index.pendingDocuments`.
- **Embeddings locales y gratuitos.** El modelo `Xenova/paraphrase-multilingual-MiniLM-L12-v2` (ONNX cuantizado, 384 dimensiones, ~120 MB) se ejecuta dentro de la función `/mcp` con `@huggingface/transformers`: sin clave de API, sin cuotas y sin enviar texto a terceros. `pnpm build` lo descarga a `apps/web/.models` y Next lo incluye en la función. Los fragmentos sin cambios conservan su vector.
- **Vectores de conocimiento.** Cada vector se guarda como 384 bytes (int8 de un vector unitario) y la similitud se calcula en memoria por espacio, con caché por instancia. Funciona igual en Supabase, PostgreSQL y PGlite. Es adecuado para espacios de hasta decenas de miles de fragmentos. A partir de ahí conviene migrar a `pgvector` con un índice HNSW.
- **Degradación.** Si el modelo no carga, la búsqueda responde solo con palabras clave (`semantic: false`) y el grafo sigue disponible; los vectores se completan en una indexación posterior. `KNOWLEDGE_EMBEDDINGS=off` desactiva los embeddings.
- **Permisos.** Todas las herramientas exigen lector avanzado o superior y vuelven a comprobar el acceso y el consentimiento del espacio en cada llamada. El índice es uno por espacio; a quien solo tiene páginas o carpetas compartidas se le filtra cada consulta (búsqueda, mapa, grafo, entidades y cambios recientes) a lo que puede leer. Un enlace a un documento de otro espacio nunca se resuelve ni se devuelve.

## Bases relacionadas y entregables de Ambar

Una base de registros admite relaciones por identificador, relaciones inversas, fórmulas y acumulados. Al abrir una fila se pueden consultar los registros que forman un total. Los campos calculados se resuelven con el acceso actual al origen. Un campo de tarea enlaza la tarea de la página con su estado, asignación y recordatorio originales.

En **Configuración → Calendario y formatos** se eligen el idioma de fechas y números, la zona horaria, el inicio de semana y la moneda. En una tabla de presupuesto, la fórmula **Balance con ahorro** permite elegir cómo se contabiliza el ahorro. Los filtros de una vista se combinan y admiten hoy, esta semana, este mes y los próximos siete días. Una gráfica permite contar, sumar, promediar o calcular porcentajes, ordenar grupos y abrir los movimientos que aportaron al resultado. Se pueden ocultar grupos con valor cero y consultar por separado los registros sin clasificar.

El comando **/Vista enlazada** permite elegir una base de otra página. El menú junto a **Nuevo registro** ofrece copiar el enlace a la vista, insertarla en otra página y gestionar sus plantillas. Las ediciones hechas desde una vista enlazada se guardan en el origen con sus permisos. Cada ficha tiene un enlace propio y se abre en el panel lateral o a pantalla completa. Una plantilla admite texto, encabezados, preguntas y casillas. Crear un registro desde el calendario aplica la fecha elegida y abre la plantilla predeterminada con las respuestas en blanco.

Ambar puede planificar entregables, verificar filas, relaciones, vistas, plantillas y resultados numéricos, y dejar constancia de las dependencias manuales o bloqueadas. La conversación conserva los comprobantes y ofrece **Ver cambios** y **Deshacer este cambio** para operaciones de documentos, bases y tareas con un recibo compatible. La reversión vuelve a comprobar los permisos y la revisión correspondiente. Una gráfica consultada directamente sobre una base ofrece **Guardar como vista**. Las conversaciones se pueden renombrar desde su historial.
