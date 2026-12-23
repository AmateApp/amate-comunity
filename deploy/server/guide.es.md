# Amate Server · Community

Amate Server ejecuta la web, la API, MCP, el editor colaborativo y el entorno de aplicaciones en una máquina que administras. Los datos se guardan en volúmenes Docker de esa máquina. Puedes usar una Mac mini, un NAS con Docker, un VPS o un servidor de tu organización.

## Instalar

Necesitas Docker con Compose v2.24 o posterior, Make, OpenSSL y una terminal compatible con `sh`. Recomendamos reservar 8 GiB de memoria para Docker y espacio para imágenes, datos y copias de seguridad. La primera compilación descarga dependencias y el modelo de búsqueda. Para usar Server con Docker puedes omitir la instalación de Node y pnpm en el host.

Desde la raíz del repositorio, ejecuta

```sh
make server
make health
```

1. Abre [Amate en localhost](http://localhost:3180). En la primera instalación, elige **Resend** o **SMTP** y ejecuta `make mail-code` en la terminal del servidor. Pega el código en el asistente.
2. Configura el remitente y una dirección donde recibir la prueba. Pulsa **Enviar prueba y guardar**. Revisa tu correo, continúa al registro y abre el enlace de activación que recibirás al crear tu cuenta.
3. Elige tu nombre y crea una página. El editor, la búsqueda y MCP funcionan sin un modelo de chat.
4. En **Configuración → Agentes** copia `http://localhost:3180/mcp` para un cliente local compatible. Para entrar desde otra máquina, configura [Amate Connect](../../apps/connect/guide.es.md) después de activar tu cuenta. Para compartir en casa, consulta [Red local e invitaciones](../../apps/connect/guide.es.md#red-local-lan).

En un servidor sin escritorio puedes hacer el primer registro desde otro equipo por SSH. Mantén abierta la sesión durante la activación y usa las mismas direcciones locales.

```sh
ssh -N -L 3180:127.0.0.1:3180 -L 3181:127.0.0.1:3181 usuario@servidor
```


## Correo de la instalación

El modo se define en `.local/server.env`. Amate Server comparte el proveedor entre todos los espacios para activaciones, invitaciones, recuperación de contraseña y notificaciones.

| Modo | Cómo iniciarlo | Destino |
| --- | --- | --- |
| `AMATE_MODE=production` | `make server` o `make start` con la configuración inicial | Tu cuenta de Resend o tu servicio SMTP. Es el valor predeterminado también en instalaciones anteriores sin esta variable. |
| `AMATE_MODE=development` | `make dev` siempre fuerza este modo. Para probar la imagen compilada usa `AMATE_MODE=development make start`. | [Mailpit en el equipo del servidor](http://127.0.0.1:9125). Ignora los proveedores de producción. |

**Producción.** El asistente se abre antes del primer registro porque el enlace de activación requiere correo. En una instalación con cuentas, abre **Configuración → Servidor de correo** como administrador del espacio para consultar y cambiar el servicio de toda la instalación. También puedes abrir [Configurar correo](http://localhost:3180/setup/mail). Ejecuta `make mail-code` cada vez que necesites un código nuevo. Solo sirve una vez, vence a los 10 minutos e invalida el anterior.

- **Resend** requiere una [clave de API propia](https://resend.com/docs/dashboard/api-keys/introduction) y una dirección de remitente autorizada. Basta una clave con permiso de envío.
- **SMTP** requiere el nombre del servidor, el puerto y el cifrado. Elige [STARTTLS o TLS directo](https://nodemailer.com/smtp) según tu servicio. Los puertos iniciales son 587 y 465, respectivamente. Escribe usuario y contraseña si el servidor exige autenticación.

La prueba envía un único mensaje al destinatario que indiques. Comprueba también la carpeta de spam. Si el proveedor rechaza la prueba, se conserva la configuración anterior y puedes reintentar mientras el código siga vigente. Amate guarda las credenciales del asistente cifradas en PostgreSQL. Conserva `BETTER_AUTH_SECRET` para recuperarlas al restaurar una copia.

**Configuración opcional por entorno.** También puedes indicar `MAIL_FROM` y una de estas combinaciones en `.local/server.env`. Sustituye los ejemplos por tus datos y ejecuta `make start` para aplicar los cambios. La configuración válida del entorno tiene prioridad y desactiva el formulario mientras esté presente.

```dotenv
AMATE_MAIL_PROVIDER=resend
MAIL_FROM=amate@example.org
RESEND_API_KEY=re_REEMPLAZAR
```

```dotenv
AMATE_MAIL_PROVIDER=smtp
MAIL_FROM=amate@example.org
SMTP_URL=smtp://usuario:contraseña@smtp.example.org:587
```

Usa `smtps://` para TLS directo y codifica los caracteres especiales del usuario y la contraseña en la URL. Omite los parámetros de consulta. Mantén privado el archivo de entorno. Si quitas la configuración del entorno, vuelve a aplicarse la última guardada desde el asistente.

**Desarrollo.** El registro funciona sin configurar un proveedor. Protege el acceso a Mailpit porque contiene enlaces de activación y recuperación. Los envíos pendientes quedan vinculados al modo en el que se crearon. Al usar Compose directamente en desarrollo, activa también el perfil `--profile development`. Para volver a producción con las imágenes instaladas usa `make start` con `AMATE_MODE=production`. Amate Connect siempre utiliza producción.

## Publicar desde Community

Los administradores pueden publicar desde **Compartir → Publicar** o **Configuración → Publicación**. En localhost el enlace funciona en la computadora del servidor. Con LAN o Tailscale pueden abrirlo quienes alcancen ese origen. Para compartir solo las páginas elegidas en Internet, configura un [dominio de lectura independiente](../../apps/connect/guide.es.md#dominio-de-lectura-independiente).

Cada combinación de proveedor y dirección conserva su propio sitio. Al volver a una conexión anterior vuelven a estar disponibles sus publicaciones habilitadas. La actualización deja ocultas las publicaciones del sistema anterior hasta que un administrador revise y publique de nuevo los documentos en el destino elegido.

- Personaliza nombre, descripción, logo y portada. Puedes exigir contraseña. El pase del navegador dura hasta dos horas y caduca al cambiar la revisión del sitio.
- Revisa las páginas incluidas antes de confirmar. La versión publicada conserva su contenido hasta que publiques cambios. Solo las páginas con cambios automáticos muestran las ediciones posteriores. Los nuevos descendientes requieren otra revisión.
- La indexación está desactivada inicialmente. Solo se permite en destinos de Internet sin contraseña. Los comentarios se habilitan en el origen de la aplicación y requieren una cuenta verificada para escribir.
- Desactivar un sitio mantiene sus datos. **Retirar todas las publicaciones** elimina copias, comentarios públicos y configuración de todos los destinos de Community del espacio, incluso los desconectados. Conserva los originales.

## Operación

| Comando | Resultado |
| --- | --- |
| `make server` o `make up` | Genera la configuración si falta, compila las imágenes, prepara el almacén, aplica migraciones y espera a que Server esté listo. |
| `make start` | Vuelve a iniciar en modo local con las imágenes instaladas, sin descargar ni compilar. |
| `make down` | Detiene la instalación y conserva los volúmenes. |
| `make ps` y `make logs SERVICE=web` | Muestran el estado y el registro del servicio elegido. Es normal que `migrate` y `storage-init` terminen con código 0. |
| `make health` | Comprueba web, colaboración, rutas privadas, metadatos de OAuth y rechazo de peticiones MCP sin autorización. |
| `make check` | Valida los archivos Compose y las reglas de configuración de Connect. |
| `make mail-code` | Autoriza la configuración del correo en producción durante 10 minutos. |
| `make smoke` | Usa una cuenta temporal con Mailpit para probar correo, documento, imagen privada, WebSocket y MCP con OAuth, consentimiento y revocación. Requiere desarrollo con Mailpit. |
| `make monitor` | Inicia Prometheus y verifica cinco sondas. El panel queda en [127.0.0.1:9198](http://127.0.0.1:9198). |
| `make ai` | Instala y comprueba el modelo de chat de Ambar. Si usas un Ollama propio, comprueba el modelo allí. Una vez instalado, `make smoke SMOKE_AI=1` solicita una respuesta real. |

Para actualizar, haz una copia, cambia de revisión y repite `make server`. Si utilizas Connect, aplica la revisión con el comando `make connect` de tu proveedor para mantener el origen HTTPS. Para volver al modo local usa `make disconnect`. Tras detener los servicios opcionales con `make down`, vuelve a iniciarlos explícitamente.

## Configuración y datos

`make init` crea una sola vez `.local/server.env` con claves aleatorias y permisos privados. `make server` ya incluye este paso. Guarda una copia segura y conserva sus claves al actualizar o restaurar. Para cambiar los puertos antes del primer arranque, ejecuta `make init` y edita `APP_PORT`, `MAIL_PORT`, `AMATE_APP_PORT` o `MONITOR_PORT` en ese archivo. Los comandos de Docker leen este archivo mediante `--env-file`. Si prefieres usar Compose directamente, ejecuta los siguientes comandos desde la raíz

```sh
make init
docker compose --env-file .local/server.env up -d --build --wait
docker compose --env-file .local/server.env ps
```

- **PostgreSQL** guarda usuarios, sesiones, permisos, documentos Yjs y revisiones en `database`. Solo el proceso de migración usa el propietario de la base para aplicar cambios de esquema. La web y colaboración usan el rol de la aplicación.
- **Garage** guarda imágenes, audio y archivos en `objects`. El paquete [@amate/storage](../../packages/storage/src/s3.ts) usa el protocolo S3 en la red de Docker con credenciales generadas aquí.
- **Colaboración** conserva un único propietario del Y.Doc por instalación. El navegador y MCP escriben mediante el mismo servicio. Redis usa el volumen `cache`. Evita iniciar un segundo proceso de colaboración sobre esta base.
- Caddy sirve la web, MCP y `/collab` en el puerto local 3180. Los servicios de datos y los endpoints internos de colaboración permanecen en Docker. El registro local está abierto. Mantén privadas las métricas y el buzón de desarrollo.
- El índice semántico se calcula en la web con el modelo incluido en la imagen. Para omitir su descarga establece `KNOWLEDGE_EMBEDDINGS=off` antes de compilar. El chat local opcional usa `OLLAMA_MODEL` y `OLLAMA_BASE_URL`. La primera descarga de Ollama y sus pesos puede ocupar varios GB. El dictado puede descargar modelos al primer uso. Si eliges un agente, proveedor de IA o integración externa, ese tercero recibe los datos que compartas con él. Las credenciales opcionales de la web se leen de `.local/server-integrations.env`.

### Configuración inicial

En el espacio personal de cada cuenta nueva, abre **Primeros pasos en a·mate → Configuración avanzada**. En inglés, busca **Getting started with a·mate → Advanced configuration**. Empieza por el diagrama de arquitectura para ubicar los servicios. Las guías **Motor de conocimiento** y **Agentes persistentes** comparten un ejercicio de revisión semanal.

La bienvenida guarda cuatro pasos por cuenta. Al final, **Instalar Amate** abre la confirmación del navegador o muestra las instrucciones del dispositivo. **Continuar sin instalar** abre el espacio en el navegador. El acceso directo utiliza el mismo servidor, que debe permanecer disponible. Elige el nombre de tu compañero, el destino de los documentos, el acceso para agentes y el motor de IA. El almacenamiento local y el acceso desde este equipo vienen seleccionados. Para guardar también documentos y archivos en un servicio externo, consulta la [guía de sincronización con S3](storage.md). Después de la bienvenida puedes cambiar estas opciones en **Configuración**.

- En la sección personal de tu compañero puedes cambiar su nombre y configurar el motor de IA para el espacio.
- En **Almacenamiento**, el propietario elige el destino de las páginas y los archivos del espacio.
- En **Amate Connect**, los administradores pueden consultar la conexión y preparar un cambio de acceso. El operador ejecuta el [comando de Connect](../../apps/connect/guide.es.md) desde la terminal del servidor.
- En **Servidor de correo**, los administradores pueden abrir Mailpit en desarrollo o cambiar el proveedor en producción con un código de la terminal. Si el proveedor se definió en el entorno, se cambia en `.local/server.env`.

Elige Ollama, una clave de OpenAI, Anthropic o Google, o autoriza ChatGPT. Puedes usar Amate sin configurar un motor. En localhost ChatGPT devuelve al navegador al puerto del servidor. Para una instalación HTTPS consulta los [requisitos del cliente OAuth](../../PRODUCT.md#conexión-de-ambar). Puedes desactivar las suscripciones personales con `SCRIBA_SUBSCRIPTIONS_ENABLED=false`.

### Usar Ollama instalado en tu equipo

En Docker Desktop puedes reutilizar un modelo local que admita herramientas. En `.local/server.env` configura los valores siguientes, cambiando el nombre por uno que aparezca en `ollama list`. Ejecuta `make server` y después `make ai` para comprobar la conexión. Con una URL de Ollama propia, `make ai` omite la instalación en Docker.

```dotenv
OLLAMA_BASE_URL=http://host.docker.internal:11434/v1
OLLAMA_MODEL=llama3.1:8b
```

## Entorno de aplicaciones

Las aplicaciones embebidas se sirven desde un proceso sin credenciales en una red separada. En local usa `http://127.0.0.1:3181` para el iframe y `http://localhost:3180` para la web. Conserva esa separación de sitios. Con Connect, las aplicaciones embebidas requieren un segundo sitio HTTPS aislado. La [guía de Connect](../../apps/connect/guide.es.md) explica cómo configurarlo. Los [límites del entorno](../../infra/selfhost/README.md#límites-de-la-primera-versión) también se aplican aquí.

## Copias y recuperación

Ejecuta `make backup` con Server activo. Los procesos que escriben datos se detienen durante la copia y vuelven a arrancar al terminar. El directorio en `.local/backups/` contiene el volcado de PostgreSQL, los objetos de Garage y sus sumas SHA-256. Cífralo y guárdalo fuera del equipo. Guarda por separado `.local/server.env` y tus credenciales opcionales. La copia excluye los buzones de prueba, caché, métricas, modelos y estado del túnel.

Para ensayar una recuperación sustituye la ruta por la que imprimió `make backup` y usa un nombre de proyecto nuevo que empiece por `amate-restore-`. Usa los secretos originales, incluso si cambias de máquina.

```sh
make restore BACKUP=.local/backups/amate-FECHA-SUFIJO PROJECT=amate-restore-ensayo
export COMPOSE_PROJECT_NAME=amate-restore-ensayo
export APP_PORT=3280 AMATE_APP_PORT=3281 MAIL_PORT=9225
make server
make health
```

El restaurador comprueba las sumas y rechaza volúmenes de datos existentes. Abre [la copia](http://localhost:3280) y revisa documentos y archivos. Para salir del ensayo, ejecuta `make down` antes de cerrar esa terminal. Si conservas la instalación restaurada, usa en adelante su nombre de proyecto y puertos en todos los comandos.

## Desarrollo

`make dev` comparte los datos locales con Server y monta el código del repositorio. Repite el comando cuando cambien las dependencias o migraciones. `make dev DEV_WEB_MODE=prebuilt` compila Next.js con Node, pnpm y rsync del host y sirve el resultado en Docker. Vuelve a las imágenes de producción con `make server`.

Para ejecutar web, colaboración y el entorno de aplicaciones directamente en el host, detén el conjunto anterior con `make down`, instala dependencias con `pnpm install --frozen-lockfile` y ejecuta `make db-local`. Este modo publica en loopback PostgreSQL (55322), Redis (56379), SMTP (11025) y Garage (53900). Prepara `.env.local` a partir de [la plantilla](../../.env.example) y sustituye los marcadores por los valores de `.local/server.env`, incluidos los dos secretos de autenticación y colaboración. Ejecuta `pnpm dev` y abre [localhost:3000](http://localhost:3000). Detén esos procesos antes de regresar a Docker.
