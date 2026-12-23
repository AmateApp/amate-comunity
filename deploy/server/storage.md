# Almacenamiento de documentos

La bienvenida configura el espacio personal. Para cambiar el destino de cualquier espacio que administras como propietario, selecciónalo y abre **Configuración → Almacenamiento → Cambiar almacenamiento**.

- **En mi computadora** guarda el estado colaborativo en PostgreSQL y los archivos en Garage, en el equipo que ejecuta Amate Server. Es la opción inicial.
- **En la nube con Amazon S3** mantiene esos datos locales y sincroniza una copia con tu propio bucket. El flujo va de Amate a S3. Los cambios hechos directamente en el bucket no se importan. Para recuperar una instalación completa usa la [copia de seguridad de Server](README.md).

## Preparar el bucket

1. Crea un bucket privado en tu cuenta de Amazon S3. Activa las cuatro opciones de [bloqueo del acceso público](https://docs.aws.amazon.com/AmazonS3/latest/userguide/access-control-block-public-access.html) en el bucket. Revisa qué identidades pueden leerlo. Los permisos de las páginas en Amate se aplican dentro de Amate. Una persona con acceso directo a los objetos en AWS puede leer su contenido.
2. En la bienvenida selecciona la nube. Copia el prefijo `amate/<id-del-espacio>/` que muestra el formulario. Reserva ese prefijo para esta instalación.
3. Usa una identidad específica con [permisos de S3](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-with-s3-policy-actions.html) limitados al bucket y al prefijo. En el ejemplo sustituye `BUCKET` y `ESPACIO` por tus valores. Ajusta los permisos de KMS si usas una clave administrada por ti.
4. Introduce el nombre del bucket, su región y las dos partes de la clave. Amate prueba la escritura, el listado y el borrado de un objeto temporal antes de guardar. Las claves quedan cifradas en el servidor con una clave derivada de `BETTER_AUTH_SECRET`. Conserva ese secreto con la copia de seguridad. Evita incluir las claves de S3 en Git o en comandos de terminal.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": "s3:GetBucketPublicAccessBlock",
      "Resource": "arn:aws:s3:::BUCKET"
    },
    {
      "Effect": "Allow",
      "Action": "s3:ListBucket",
      "Resource": "arn:aws:s3:::BUCKET",
      "Condition": { "StringLike": { "s3:prefix": "amate/ESPACIO/*" } }
    },
    {
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:DeleteObject"],
      "Resource": "arn:aws:s3:::BUCKET/amate/ESPACIO/*"
    }
  ]
}
```

El almacenamiento y las solicitudes se facturan en tu cuenta según las [tarifas de Amazon S3](https://aws.amazon.com/s3/pricing/). Para revisar la actividad, consulta las opciones de [monitoreo de S3](https://docs.aws.amazon.com/AmazonS3/latest/userguide/monitoring-overview.html), como CloudWatch, registros de acceso y eventos de datos de CloudTrail.

## Qué se sincroniza

Cada página tiene una carpeta estable `amate/<espacio>/<documento>/` con `document.md`, `document.yjs` y `metadata.json`. Los metadatos indican el título y la carpeta superior. Las imágenes y grabaciones referenciadas por la página se almacenan en `assets/`. Los archivos de habilidades incluyen también `source`. Las carpetas tienen sus propios metadatos. La memoria privada de Ambar, las conversaciones, las cuentas, las claves y el historial de revisiones permanecen en Server.

Al activar el destino se encolan las páginas existentes. El servicio de mantenimiento de Docker consulta la cola cada 15 segundos y agrupa las ediciones de una página. La interfaz permite consultar el estado, reintentar con **Sincronizar ahora** o reemplazar las claves. Si falla la conexión, la edición local sigue disponible. Revisa la región, el prefijo y los [permisos del bucket](https://docs.aws.amazon.com/AmazonS3/latest/userguide/troubleshoot-403-errors.html) antes de reintentar.

Enviar una página a la papelera retira sus objetos administrados al sincronizar. Restaurarla vuelve a crearlos. Si activaste el versionado, revisa también las [versiones anteriores y los marcadores de borrado](https://docs.aws.amazon.com/AmazonS3/latest/userguide/DeletingObjectVersions.html) y define la retención que necesites. Cambiar de bucket, volver al almacenamiento local o eliminar el espacio desconecta el destino y conserva las copias externas que ya existan. El propietario puede eliminarlas directamente en el proveedor.

## Servicios compatibles con S3

El operador puede fijar `AMATE_CLOUD_S3_ENDPOINT` en `.local/server.env` y volver a iniciar Server para usar un destino compatible de confianza. Este valor se aplica a toda la instalación. Usa HTTPS fuera de una red local aislada. Comprueba manualmente que el bucket sea privado, ya que la comprobación específica de bloqueo público de AWS solo se realiza con el destino predeterminado. Vuelve a autorizar los destinos si cambia el endpoint. El almacén interno de Garage usa su propia configuración.
