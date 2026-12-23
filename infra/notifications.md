# Notificaciones de menciones, tareas y recordatorios

Cada persona y agente tiene una bandeja de menciones, asignaciones y recordatorios. PostgreSQL guarda la bandeja y la cola de correo. La web procesa las entregas y el servicio de colaboración reintenta lo pendiente con el proveedor de correo configurado.

## Uso

**Notificaciones** se puede fijar en la barra lateral o abrir desde **Más del espacio**. En móvil ocupa la pantalla y en escritorio abre un panel derecho de 420 px. La pestaña inicial **Para mí** reúne tus avisos. El punto del menú y el contador de la barra lateral comparten el total de menciones, asignaciones y recordatorios personales ya emitidos y sin leer.

**Todas** incluye los avisos de tus agentes. En **Mis agentes** puedes filtrar por cliente OAuth si autorizaste varios. El menú **…** reúne la actualización, la ayuda y las preferencias de correo. **Marcar mis avisos como leídos** actúa sobre las filas personales de todo el filtro activo, incluidas las páginas siguientes. Solo la identidad MCP del agente puede marcar sus propios avisos.

El filtro **Pendientes** consulta el estado actual de la tarea vinculada. Está disponible si la selección incluye tareas por hacer o en curso. **Posponer** vuelve a mostrar el mismo recordatorio personal en una hora o en 24 horas. Conserva el horario de la tarea, los avisos de los demás responsables y la identidad del correo en cola.

Las peticiones privadas enviadas mediante Ambar aparecen en **Para mí** y **Todas** para el destinatario y su dispositivo vinculado. El navegador abre el texto cifrado y **Ver petición** lleva al intercambio original. La bandeja usa la marca de lectura del propio evento. El contador de navegación cuenta exclusivamente los tres tipos de aviso de documento.

La paginación usa cursores con 20 elementos por defecto y un máximo de 50. El navegador actualiza el contador cada minuto mientras está visible y al recuperar el foco. Si la bandeja está abierta al principio de la lista, también busca avisos cada 30 segundos y al recuperar el foco. Al desplazarse se cargan las páginas siguientes.

El enlace de una mención abre el comentario exacto, incluso si su hilo o respuesta queda fuera de la primera página. Solo se consultan el comentario, su raíz y las páginas de conversación necesarias.

Las asignaciones y los recordatorios abren la tarea exacta. Al guardar una tarea, la misma transacción registra sus responsables, sus avisos y la hora de entrega. La bandeja, el contador y las marcas de lectura comparan esa hora con el reloj de PostgreSQL. Reprogramar reemplaza el aviso anterior. Reasignar, completar o eliminar retira los avisos correspondientes y sus correos pendientes. Los cursores ordenan por hora de entrega y secuencia.

La preferencia independiente **Recordatorios de tareas por correo** se aplica al programar nuevos avisos. El despachador comprueba la hora, los permisos y la preferencia antes de enviar. Un agente recibe la asignación mediante su bandeja MCP, que puede consultar desde su propio cliente.

En **Configuración → Notificaciones**, cada persona puede activar por separado correos de sus menciones y de sus agentes. Los correos por menciones a agentes llegan a la persona que los autorizó. Ambos ajustes empiezan apagados. Solo se encolan correos para menciones nuevas con el ajuste activo; no se envía el historial al activarlo. Leer una mención, desactivar el correo, retirar la mención o perder acceso cancela su entrega pendiente. La bandeja funciona sin correo.

## Identidades y permisos

- Personas: `user:<userId>`. Agentes: `agent:<clientId>:<ownerUserId>`.
- Una persona puede consultar su bandeja y la de los agentes que autorizó. Un agente MCP solo puede consultar y marcar su propia identidad, dentro de sus espacios concedidos.
- Lista, recuentos, marcas y correo comprueban acceso actual a la página, incluidos los permisos heredados y el consentimiento y concesión OAuth del agente. Una notificación almacenada nunca concede acceso.
- La mención y la notificación se guardan en la misma transacción. La clave única comentario/destinatario evita duplicados al reintentar o editar. Las automenciones no notifican; una persona y su agente siguen siendo identidades distintas.
- Las notificaciones no ejecutan agentes ni envían el contenido del comentario por correo. La eliminación de cuentas, comentarios y páginas aplica las cascadas existentes.

## Correo y cuota gratuita

La cola `notification_emails` conserva los trabajos entre reinicios. Cada petición de comentario puede procesar hasta tres entregas con `after`; colaboración llama cada 15 minutos a un endpoint interno para reintentar. Usa `WEB_URL` o el primer origen de `COLLABORATION_ALLOWED_ORIGINS`, sin una nueva credencial. El JWT de despacho dura 60 segundos, usa `COLLABORATION_SECRET` y exige una audiencia, emisor y sujeto distintos de los tokens de documentos. La rutina se detiene con el servicio.

En [Amate Server](../deploy/server/README.md#correo-de-la-instalación) las menciones y recordatorios usan el mismo transporte que las activaciones. Cada trabajo conserva el modo de origen. El desarrollo entrega a Mailpit y producción usa SMTP o Resend. La instalación privada aplica los límites locales y admite claves de Resend con permiso de envío. Los envíos por SMTP solo se intentan una vez porque el servidor puede haber aceptado un mensaje incluso si se pierde su respuesta.

En los despliegues administrados anteriores se consulta `resend.usage.get()` con la clave existente. [La API de consumo exige una clave Full Access](https://resend.com/changelog/account-usage-api). Si la clave solo permite enviar o no puede comprobarse el consumo, el correo de menciones queda pendiente; la bandeja sigue disponible. No se amplían permisos ni se cambia de plan automáticamente.

Hay dos protecciones conservadoras:

1. Los correos de menciones y recordatorios comparten un máximo de **50 intentos diarios y 1.500 mensuales** con Resend. PostgreSQL contabiliza bajo bloqueo cada intento, incluidos los reintentos y las respuestas inciertas.
2. En los despliegues que consultan el consumo se pausa al alcanzar 90 de los 100 correos diarios o 2.900 de los 3.000 mensuales del plan gratuito (o antes si la cuenta tiene un límite inferior). El margen queda para acceso, recuperación e invitaciones. Estos envíos esenciales siguen su flujo actual.

Los límites del proveedor pueden cambiar o compartirse con otras aplicaciones; comprobar su consumo y reservar margen reduce ese riesgo. Esta función nunca habilita un plan facturado. Al agotarse el presupuesto se aplaza el correo y se conserva la notificación.

Una lease en PostgreSQL evita despachadores simultáneos. Se congela el mensaje antes del primer intento y se reutiliza la clave de idempotencia de Resend. Hay ocho intentos como máximo y se detienen a las 23 horas del primer envío incierto, antes de que caduque la ventana de idempotencia de 24 horas. Los fallos definitivos conservan la bandeja y descartan el correo; no se arriesga un duplicado tardío. Los correos guardados no incluyen nombres, títulos ni texto de documentos.

## API y MCP

API de sesión con JSON, comprobación de Origin y respuestas privadas sin caché:

- `GET /api/notifications` admite `filter=all|human|agent`, `state=all|unread|read|pending`, `agentId`, `cursor`, `limit` y `unreadOnly`.
- `GET /api/notifications/summary`
- `PATCH /api/notifications/read` recibe `{id?, read, filter?, state?, agentId?}`. Sin identificador marca los avisos personales del filtro.
- `PATCH /api/notifications/snooze` recibe el identificador del recordatorio personal y `minutes` con valor 60 o 1440.
- `GET/PATCH /api/notifications/preferences` permite a una persona consultar o cambiar `emailMentions`, `emailAgentMentions`, `emailTaskReminders` y `locale`.
- `POST /api/notifications/dispatch`: exclusivamente JWT interno; no acepta una sesión humana ni un token de colaboración de documentos.

MCP añade `list_notifications` (`documents:read`, mismos cursores, filtro y `unreadOnly`; tipos `mention`, `comment_reply`, `task_assigned`, `task_reminder` y `task_completed`) y `mark_notification_read` (`documents:write`, `{id, read:true}`). Ninguna herramienta modifica preferencias ni bandejas ajenas. No se requiere un scope OAuth nuevo.

## Webhooks de agentes

Los avisos cuyo destinatario es un agente pueden despertarlo además de quedar en su bandeja. `agent_webhooks` guarda los destinos: los que configura en **Configuración → Agentes** quien autorizó al agente (`source = manual`) y las suscripciones de la extensión MCP Events (`source = mcp`, con vencimiento). `agent_webhook_deliveries` es la cola: una fila por destino y aviso, creada cuando el aviso ya es visible (los recordatorios futuros entran al llegar su hora) y nunca para avisos de más de dos días.

El mismo despachador del correo (`scheduleNotificationDelivery` tras cada mutación y `POST /api/notifications/dispatch` cada quince minutos) procesa hasta diez envíos por llamada con lease en PostgreSQL. Antes de cada envío se vuelve a aplicar `visibleNotification()`: un aviso leído, borrado o sin acceso o consentimiento vigente se cancela. Cada envío conserva su `webhook-id` en los reintentos, así que el destino puede descartar duplicados. Los reintentos usan espera creciente hasta seis intentos; `410` desactiva el destino y `413` no se reintenta. Los disparos de tareas programadas de Claude crean una sesión por llamada y no admiten idempotencia, así que solo se reintentan ante `429` o si la conexión no llegó a abrirse.

Las URL deben ser https públicas y sin credenciales. La resolución DNS se valida al conectar, no se siguen redirecciones y la respuesta se limita a 16 KiB. Fuera de producción, `AMATE_WEBHOOK_ALLOW_PRIVATE=1` permite probar contra direcciones locales. Los secretos de firma y los tokens se guardan en PostgreSQL para poder firmar y no se devuelven por la API después de crearlos.

API de sesión (`documents` no aplica: solo la persona que autorizó al agente):

- `GET /api/agents`: agentes autorizados con nombre, imagen, espacios y destinos.
- `PATCH /api/agents/profile` recibe `{clientId, name?, imageUrl?}`; `null` restablece el campo.
- `POST /api/agents/webhooks` recibe `{clientId, url, format: standard|claude_routine, token?, events?, workspaceId?}` y devuelve el secreto una sola vez.
- `DELETE /api/agents/webhooks/:id` y `POST /api/agents/webhooks/:id/test`.

## Verificación

Las pruebas de dominio usan PostgreSQL PGlite y un mock HTTP del SDK real de Resend: atomicidad, deduplicación, permisos heredados/revocados, separación humano/agente, cuotas, concurrencia, reintentos y JWT. Las pruebas de navegador usan PostgreSQL, web, colaboración y correo desechables: opt-in, envío por SDK, bandeja móvil, scroll infinito, enlaces a respuestas antiguas y herramientas MCP reales. No envían correo a direcciones reales.
