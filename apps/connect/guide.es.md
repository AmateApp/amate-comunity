# Amate Connect · Community

Connect permite que otros equipos y agentes lleguen a tu [Amate Server](../../deploy/server/guide.es.md). La instalación local funciona por sí sola. Connect es opcional y transporta las solicitudes a esa misma instalación. Los documentos, archivos, usuarios y permisos siguen en Server. El conector de Tailscale conserva su identidad de red en un volumen propio.

Durante la bienvenida puedes elegir **Solo en este equipo** para usar la URL local, o **Preparar acceso remoto** para elegir el proveedor y guardar el origen HTTPS. Si el servidor ya está bajo HTTPS, el asistente muestra su dirección MCP y verifica el origen anunciado.

En **Configuración → Amate Connect**, los administradores del espacio pueden consultar la conexión actual, copiar la URL de MCP y cambiar el método o el origen HTTPS. Al guardar, la preferencia queda asociada a tu cuenta. Si difiere de la conexión activa, copia el comando que aparece y ejecútalo en la terminal del servidor para aplicar el cambio a toda la instalación. Para volver al acceso local elige **Solo en este equipo** y ejecuta `make disconnect`. Las claves del túnel y el control de Docker permanecen en el servidor.

## Antes de conectar

1. Ejecuta `make server`, configura [el correo de producción](../../deploy/server/guide.es.md#correo-de-la-instalación) con Resend o SMTP, activa tu primera cuenta en [localhost](http://localhost:3180) y ejecuta `make health`.
2. Elige un origen HTTPS estable. Usa la IPv4 privada para LAN o el nombre en minúsculas para los demás métodos, sin ruta, barra final ni puerto. La instalación utiliza un único origen a la vez para la web, OAuth, `/mcp` y `/collab`. Al cambiar de origen, vuelve a iniciar sesión y autoriza los agentes con la nueva URL.
3. Elige uno de los métodos siguientes. Usa archivos privados de texto con una sola credencial cada uno. Evita poner las claves en un comando, en el historial o en Git. Los comandos se ejecutan desde la raíz del repositorio.

Connect da acceso a la web, al inicio de sesión, a los enlaces publicados, a OAuth y a MCP. Antes de elegir un dominio público revisa las páginas y los enlaces de invitación que hayas compartido. El alta remota requiere una invitación válida. Al abrir el acceso remoto, Connect fuerza `AMATE_MODE=production` y detiene Mailpit. Las invitaciones y recuperaciones usan el proveedor de Server. Mantén privados los puertos de correo, datos y métricas.

## Red local (LAN)

En el servidor, usa **Configuración → Amate Connect → Cambiar conexión → Preparar acceso remoto → Red local (LAN)**. También aparece en la bienvenida. Para encontrar la dirección del equipo ejecuta en la raíz del monorepo

```sh
make lan-ips
```

Elige la IPv4 de la interfaz doméstica y reserva esa dirección en el router. Si tienes una VPN, varias redes o interfaces virtuales, comprueba la interfaz antes de continuar. En el asistente escribe el origen que elegiste, por ejemplo `https://192.168.1.50`. Guarda y ejecuta el comando que muestra Amate. Sustituye la dirección del ejemplo por la de tu equipo.

```sh
make connect PROVIDER=lan ORIGIN=https://192.168.1.50
```

Con una única dirección detectada también puedes ejecutar `make connect PROVIDER=lan`. Si no hay detección disponible, indica siempre `ORIGIN`. El servidor necesita Docker, el puerto TCP 443 libre en esa IP y una cuenta inicial activa. El equipo debe permanecer encendido. No necesitas un dominio, un túnel ni instalar Docker en los demás dispositivos.

1. Antes de conectar, limita TCP 443 a tu red de confianza en el cortafuegos compatible con Docker. No reenvíes puertos en el router. Mantén la red de invitados aislada. Docker publica el puerto solo en la IPv4 privada indicada. Caddy rechaza pares con IP pública y otras cabeceras Host. Un router, una VPN o Docker Desktop pueden sustituir la dirección del cliente por una privada. La dirección de origen por sí sola nunca autoriza a leer documentos.
2. El conector genera y renueva certificados con su propia autoridad de [Caddy](https://caddyserver.com/docs/automatic-https). El comando comprueba TLS y la identidad de MCP dentro de Docker. Si falla esta comprobación, detiene el conector. Transfiere **únicamente** el certificado público `.local/amate-lan.crt` por un canal de confianza. Compara la huella SHA-256 del certificado con la impresa en la terminal del servidor antes de confiar en él. Puedes consultarla con `openssl x509 -in .local/amate-lan.crt -noout -fingerprint -sha256`.
3. Instala el certificado raíz en los dispositivos que administras, incluido el servidor si abres Amate allí. Confiar en esta autoridad tiene efecto fuera de Amate. Protege el host Docker y el volumen `lan-pki` que contiene las claves. Nunca compartas el volumen. Si retiras la instalación o pierdes el control de las claves, elimina esa confianza en cada dispositivo. Si prefieres evitar una autoridad propia, usa Tailscale o un proxy con un certificado ya reconocido.
4. Abre la dirección HTTPS en cada navegador y comprueba que no haya advertencias de certificado. No las omitas. Vuelve a iniciar sesión y autoriza de nuevo tus agentes. Algunos clientes MCP no aceptan raíces privadas. Las aplicaciones embebidas que necesitan dos dominios separados permanecen desactivadas al usar una IP.
5. Para cerrar el acceso ejecuta `make disconnect`. Si cambia la dirección, actualiza la reserva y la configuración y vuelve a ejecutar el comando. Crea las invitaciones después del cambio de origen.

## Invitar a la familia

Elige primero el espacio correcto. Un lector ve las páginas del espacio accesibles para ese rol. Crea un espacio familiar separado si tu espacio personal contiene documentos que no deseas compartir. Revisa también qué páginas ya están publicadas.

Desde **Configuración → Miembros e invitaciones** o **Miembros del espacio**, un administrador tiene dos opciones.

- **Correo**. Envía una invitación a una dirección concreta con el rol elegido. El enlace caduca en siete días. Si ya existe la cuenta, la persona debe iniciar sesión con ella. Para cambiar el rol o cancelar, usa la lista de invitaciones pendientes.
- **Enlace y QR**. Crea una invitación de lector, válida para una sola alta durante 15 minutos. Copia el enlace o muestra el QR. Comunica el PIN de ocho dígitos en persona o por un canal diferente. Quien tenga ambos podrá usar la invitación. No compartas capturas con ambos secretos. Solo hay una invitación de este tipo activa por espacio. Si se pierde, revócala y crea otra. El enlace y el PIN solo se muestran al crearlos. El servidor admite cinco comprobaciones por invitación, incluida la vista previa y la aceptación. La revocación de un enlace no elimina miembros ya admitidos.

La persona invitada abre el enlace, escribe el PIN y revisa el espacio antes de aceptar. Puede iniciar sesión en otra pestaña y volver, o crear un usuario local con contraseña. Si tiene una invitación pendiente en su correo, debe usarla para conservar el rol. Una cuenta local es independiente y no se fusiona con otra por nombre. Guarda la contraseña en un lugar seguro porque no hay recuperación por correo para ese usuario. El administrador puede ajustar el rol después del alta. En Community los enlaces reutilizables anteriores dejan de funcionar. Las invitaciones por correo siguen vigentes.

## Tailscale

Usa esta opción para equipos que tengan acceso a tu red privada. Habilita MagicDNS y HTTPS en tu red de Tailscale y elige un nombre de nodo libre. Guarda la clave de autenticación del nodo en `.local/tailscale.key`. Sustituye el ejemplo por el nombre DNS que corresponda a tu red.

```sh
chmod 600 .local/tailscale.key
make connect PROVIDER=tailscale ORIGIN=https://amate.mi-red.ts.net
```

El contenedor usa [Tailscale en Docker](https://tailscale.com/docs/features/containers/docker/docker-params) y [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) para terminar HTTPS en el nodo. La configuración deja Funnel deshabilitado. Si Tailscale asigna otro nombre, el comando detiene el conector e indica el nombre detectado. Comprueba tus reglas de acceso y que tanto el agente como el navegador puedan alcanzar ese nodo.

## Cloudflare Tunnel

Crea un túnel administrado en tu cuenta y configura una [ruta de aplicación publicada](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/routing-to-tunnel/) para tu dominio. El servicio de origen dentro de Docker es `http://proxy:8080`. Conserva el encabezado Host público, exige HTTPS en el borde y evita el caché de respuestas autenticadas. Guarda solo el [token del túnel](https://developers.cloudflare.com/tunnel/reference/run-parameters/) en `.local/cloudflare.token`.

```sh
chmod 600 .local/cloudflare.token
make connect PROVIDER=cloudflare ORIGIN=https://docs.example.org
```

El dominio puede ser accesible desde Internet. Cloudflare termina HTTPS y procesa el tráfico. Si agregas un control de acceso adicional, comprueba que tu cliente MCP pueda completar el descubrimiento y la autorización a través de ese control.

## Proxy HTTPS propio

Configura tu proxy en el mismo equipo para terminar TLS y reenviar a `http://127.0.0.1:3180`. Conserva el Host canónico y la cabecera Authorization. Establece `X-Forwarded-Proto: https` desde el proxy y admite el cambio de protocolo WebSocket en `/collab`. Evita redirigir o reescribir `/.well-known/`, `/api/auth/` y `/mcp`.

```sh
make connect PROVIDER=proxy ORIGIN=https://docs.example.org
```

La web y el editor siguen en el mismo origen HTTPS. Las aplicaciones embebidas se mantienen desactivadas en remoto hasta que configures un sitio HTTPS independiente en `AMATE_APP_ORIGIN` dentro de `.local/server.env`. Usa un dominio registrable distinto al de la web y un segundo proxy que conserve su Host hacia `http://127.0.0.1:3181`. Vuelve a ejecutar `make connect` al cambiar ese valor.

## Probar un agente y cerrar el acceso

Ejecuta `make health` y abre el dominio HTTPS desde la red del agente. La prueba del servidor verifica internamente la configuración. Para comprobar también el DNS y el certificado público, consulta desde el otro equipo

```sh
curl -fsS https://docs.example.org/.well-known/oauth-protected-resource/mcp
```

En **Configuración → Agentes → Conectar nuevo** copia la URL que termina en `/mcp`. En Dots, Duet, Muse o un cliente compatible elige MCP Streamable HTTP con OAuth. Autoriza en el navegador solo los espacios que necesita. Comprueba la identidad con `whoami` y el alcance con `list_workspaces`. Server comprueba los permisos de cada operación y permite revocar el acceso en **Tus agentes**. La identidad de red del túnel nunca concede por sí sola permisos de lectura o escritura.

```sh
make disconnect
make health
```

Esto detiene los conectores administrados por Compose y vuelve a localhost con los mismos datos. Si usaste un proxy propio, retira su ruta en ese proxy. Para retirar una integración definitivamente revoca también sus autorizaciones, las credenciales del túnel y la identidad del nodo en tu proveedor. Tras `make down` puedes reconectar repitiendo `make connect` con el mismo origen.

## Dominio de lectura independiente

Para publicar documentación en Internet y conservar el editor en localhost, LAN o Tailscale, usa el puerto de lectura de Amate Server. El proveedor de Connect sigue determinando quién puede llegar al editor. Si ya lo expones mediante un proxy público o Cloudflare, añadir un dominio de lectura no cierra ese acceso.

1. En **Configuración → Publicación → Dominio de lectura independiente**, escribe un dominio distinto del editor. Copia el bloque generado a `.local/server.env`. Por ejemplo, para reservar el dominio a un espacio, sustituye el UUID de muestra por el de ese espacio.

   ```dotenv
   AMATE_PUBLISH_HOST=docs.example.org
   AMATE_PUBLISH_WORKSPACE=00000000-0000-4000-8000-000000000001
   PUBLISH_PORT=3182
   ```

2. Repite `make server` si usas localhost o el comando `make connect` de tu proveedor actual. Elige otro puerto libre si 3182 ya está ocupado, por ejemplo por la landing de desarrollo.
3. Configura DNS y un proxy HTTPS en el mismo equipo. Envía ese dominio exclusivamente a `http://127.0.0.1:3182`. Conserva el encabezado `Host`, sobrescribe `X-Forwarded-Proto` con `https` y desactiva la caché compartida de páginas y contenidos protegidos. El puerto 3180 da acceso a la aplicación completa y debe quedar fuera de esta ruta.
4. Selecciona el nuevo destino en **Configuración → Publicación**. Revisa el acceso, habilítalo y publica una página. Comprueba la portada en una ventana privada. Las rutas `/app`, `/api/workspaces` y `/mcp` deben devolver 404 en el dominio de lectura.

Con `AMATE_PUBLISH_WORKSPACE`, la raíz redirige a la portada de ese espacio. Si omites la variable, cualquier administrador de espacio de la instalación puede habilitar su propio sitio en ese dominio bajo `/help/<id-del-espacio>`. El dominio de lectura admite el envío de la contraseña y mantiene cerradas las rutas de cuentas y comentarios.

Para suspender el acceso, deshabilita el destino. Para desconectar el dominio retira también la ruta del proxy y las variables, y vuelve a aplicar el comando de inicio. Cambiar de proveedor de Connect o ejecutar `make disconnect` conserva el dominio independiente si sigue configurado.
