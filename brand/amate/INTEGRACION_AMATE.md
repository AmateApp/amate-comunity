# Animaciones de Amate: integración en la aplicación

Esta entrega contiene cinco movimientos basados en los originales aprobados. Para la interfaz, utiliza los componentes **React con SVG y CSS**. Los GIF y vídeos sirven para revisar o presentar el movimiento; los componentes permiten conectarlo con el estado real de la aplicación.

Los componentes de movimiento se encuentran en `apps/web/src/components/brand-motion/`.

## 1. Dónde usar cada movimiento

| Movimiento | Duración | Uso propuesto |
| --- | --- | --- |
| Amate: encuentro | 900 ms, una vez | Bienvenida, inicio de sesión o presentación de marca |
| Amate: acompañamiento | Ciclo de 2400 ms | Una carga real del espacio o la aplicación |
| Agente: saludo | 700 ms, una vez | Primera apertura del panel, cuando está disponible |
| Agente: trabajando | Ciclo de 3200 ms | Consulta activa: esperando, leyendo, escribiendo o preparando una visualización |
| Agente: respuesta lista | 480 ms, una vez | Transición real a una respuesta completada |

En la navegación habitual, deja el logo quieto. La entrada no debe retrasar el acceso al contenido ni repetirse al cambiar de documento. Las animaciones de carga terminan cuando termina la operación; no representan un porcentaje de progreso.

## 2. Copiar el código e importar el CSS

Copia **todo el contenido de `src/` de este paquete** a una carpeta nueva:

```text
apps/web/src/components/brand-motion/
```

Incluye `AmateWordmark.tsx`: contiene las curvas del nombre y evita depender de una fuente para reproducir el logo.

En `apps/web/src/app/layout.tsx`, añade una sola importación junto a las hojas de estilo existentes:

```tsx
import '@/components/brand-motion/motion.css';
```

Importa los componentes donde se necesiten:

```tsx
import {
  AmateLogoMotion,
  AmateAgentMotion,
} from '@/components/brand-motion';
```

Los componentes no necesitan una biblioteca de animación ni hooks propios. Las interacciones que decidan cuándo reproducirlos siguen viviendo en los componentes cliente de la aplicación. El SVG hereda `currentColor`; el fondo lo aporta su contenedor.

**Color:** `motion.css` sólo controla movimiento; no instala una paleta. El repositorio sí define `--amate-foreground` y `--amate-surface` en `apps/web/public/brand/amate-tokens.css`, importado desde `amate.css` y `globals.css`. Sin embargo, esos tokens aún contienen la identidad anterior: por ejemplo, el texto claro es `#2E2A25`, el fondo `#FDF8EF` y la marca `#E7A306`. Para aplicar la identidad aprobada junto con las animaciones, actualiza los valores de marca en esa hoja, incluyendo su bloque de tema del sistema:

| Token existente | Tema claro | Tema oscuro |
| --- | --- | --- |
| `--amate-foreground` | `#20211F` | `#F2F0E9` |
| `--amate-background` | `#F2F0E9` | `#20211F` |
| `--amate-surface` | `#FFFFFF` | `#20211F` |
| `--amate-brand` | `#20211F` | `#F2F0E9` |
| `--amate-on-brand` | `#F2F0E9` | `#20211F` |
| `--amate-accent-text` | `#20211F` | `#F2F0E9` |

La guía de identidad principal contiene el resto de los neutros. Si cambia el fondo global, sincroniza también `light.background` y `dark.background` en `apps/web/src/lib/amate-colors.json`, usado por el `themeColor` del layout. Los estados semánticos de error y éxito conservan su tratamiento propio. Evita importar un segundo juego de tokens con nombres diferentes esperando que sustituya automáticamente a los actuales.

## 3. Logo principal

El punto de entrada actual de la marca es `apps/web/src/components/brand-mark.tsx`, que exporta `BrandWordmark` y `BrandSymbol`. Puedes conservar esos nombres para que sus consumidores sigan funcionando y actualizar su implementación:

```tsx
import { AmateLogoMotion } from '@/components/brand-motion';

export function BrandWordmark() {
  return (
    <AmateLogoMotion
      variant="horizontal"
      motion="static"
      size={28}
      label="Amate"
    />
  );
}

export function BrandSymbol({ size = 24 }: { size?: number }) {
  return <AmateLogoMotion size={size} motion="static" />;
}
```

`size` es la **altura** del logo en píxeles; la anchura se calcula según la variante. Si el enlace que lo contiene ya tiene nombre accesible, se puede omitir `label` y el SVG será decorativo.

En la superficie concreta de bienvenida, utiliza:

```tsx
<AmateLogoMotion
  variant="horizontal"
  motion="enter"
  size={48}
  label="Amate"
/>
```

En una pantalla que ya tiene una carga real, conecta `motion` a esa condición:

```tsx
<AmateLogoMotion
  size={56}
  motion={initializing ? 'loading' : 'static'}
  paused={!pageVisible}
  label="Amate"
/>
```

En este ejemplo, `initializing` es el estado real de inicialización de esa pantalla y `pageVisible` indica si la pestaña está visible. No añadas un temporizador que mantenga al usuario esperando para completar la animación.

`WorkspaceLogo` en `components/workspace/workspace-brand.tsx` es la identidad personalizable del espacio. El nuevo logo de Amate corresponde a la marca del producto y a los componentes `BrandWordmark`/`BrandSymbol`.

## 4. Agente: cabecera, botón y mensajes

### Cabecera de conversación

En `apps/web/src/components/scriba/activity.tsx`, `ScribaHeading` ya calcula `phase = turnPhase(turn)`. Sustituye la pluma y su wrapper `scriba-quill` por:

```tsx
<span className="scriba-mark amate-agent-shell" aria-hidden="true">
  <AmateAgentMotion
    size={21}
    phase={phase}
    replayKey={turn?.requestId}
  />
</span>
```

Conserva el nombre y el `<p role="status" aria-atomic="true">` que ya están al lado. El nombre del compañero sigue siendo texto independiente del icono, de modo que más adelante pueda personalizarse.

Retira `data-phase` del wrapper antiguo: la fase se aplica ahora al SVG. Elimina las reglas antiguas de `.scriba-quill` y la línea animada de tinta de `.scriba-mark[data-phase]::after` cuando ya no tengan consumidores. Así no se superponen la antigua animación de pluma y la nueva. Conserva las reglas de otras herramientas, contadores y estados.

Para mantener una superficie neutra en ambos temas, puedes añadir a `scriba.css`:

```css
.scriba-mark.amate-agent-shell {
  color: var(--amate-foreground, #20211F);
  background: var(--amate-surface, #F2F0E9);
}
```

Esta regla reemplaza el `color-mix(...)` con el acento antiguo de `.scriba-mark`; no hay un degradado que conservar. Los valores de respaldo sólo se usan si el token no existe: para obtener exactamente la paleta nueva en el repositorio actual, aplica la actualización de tokens indicada arriba. El botón flotante usa `--color-primary`/`--color-primary-foreground`, que `globals.css` vincula a `--amate-brand`/`--amate-on-brand`.

El tamaño del contenedor de cabecera puede seguir en 38 px, como está ahora. El tamaño de 21 px corresponde únicamente al icono.

### Botón flotante

En `apps/web/src/components/scriba/chat.tsx`, reemplaza únicamente el `Feather` de 24 px y conserva el chevrón de minimizar:

```tsx
{open ? (
  <ChevronDown size={24} />
) : (
  <AmateAgentMotion
    size={24}
    phase={waiting ? 'waiting' : 'idle'}
    replayKey={activeTurnId}
  />
)}
```

`waiting` y `activeTurnId` ya existen en ese componente. Mantén el botón, sus tooltips, `aria-label`, `aria-expanded`, `aria-controls`, el contador de mensajes sin leer y el aviso de trabajo. Si ya se muestra un punto de actividad, el nuevo movimiento puede complementarlo; el contador debe seguir fuera del dibujo del icono.

### Autor de respuesta

En `apps/web/src/components/scriba/messages.tsx`:

```tsx
<span className="scriba-author">
  <AmateAgentMotion size={14} />
  {t('Ambar')}
</span>
```

La versión de 14 px se ajusta ópticamente y permanece quieta. Los mensajes anteriores no reproducen de nuevo la animación de trabajo o de finalización al abrir el historial.

### Correspondencia con las fases actuales

| Fase de `turnPhase` | Movimiento | Texto que conserva la app |
| --- | --- | --- |
| `idle` | Quieto | Contexto actual |
| `waiting` | Trabajando | Preparando la respuesta… |
| `reading` | Trabajando | Consultando el espacio… |
| `writing` | Trabajando | Guardando cambios… |
| `presenting` | Trabajando | Preparando una visualización… |
| `answering` | Trabajando | Escribiendo la respuesta… |
| `done` | Asentimiento único | Respuesta lista |
| `failed` | Quieto | Consulta interrumpida |

El componente no deduce si la tarea tuvo éxito. Recibe la fase del flujo que ya existe. Un fallo se explica con el mensaje o indicador de error de la interfaz, conservando la identidad del icono.

## 5. Reproducción, pausa y movimiento reducido

- **Saludo:** `greet={true}` reproduce un parpadeo y tiene prioridad sobre `phase`. Actívalo brevemente al abrir el panel y sólo si está disponible; pásalo a `false` antes de comenzar trabajo. No lo dejes permanentemente activo en una cabecera que también muestra fases.
- **Repetición controlada:** cambiar `replayKey` remonta el grupo animado. Usa un identificador estable de turno o de apertura, nunca un valor nuevo por cada token recibido o cada render.
- **Pausa:** `paused={true}` congela el movimiento en curso. Para devolver el dibujo a reposo, usa `motion="static"` en el logo o `phase="idle"` y `greet={false}` en el agente.
- **Pestaña oculta:** conecta `paused` con `document.visibilityState` desde el componente cliente dueño de la pantalla. Para paneles ocultos que permanezcan montados, combina también su visibilidad. La actividad real y las peticiones no se detienen por pausar el icono.
- **Movimiento reducido:** `motion.css` respeta `prefers-reduced-motion: reduce`, desactiva los movimientos y muestra las formas completas. El estado sigue comunicado por texto.
- **Tamaño pequeño:** el agente de 16 px o menos usa su variante óptica sin movimiento, independientemente de la fase.

Ejemplo mínimo de visibilidad, dentro de un componente cliente que ya use hooks:

```tsx
const [pageVisible, setPageVisible] = useState(true);

useEffect(() => {
  const update = () => setPageVisible(document.visibilityState === 'visible');
  update();
  document.addEventListener('visibilitychange', update);
  return () => document.removeEventListener('visibilitychange', update);
}, []);
```

El booleano inicial permite un primer render estable. Esta lógica no se ejecuta durante el render del servidor.

## 6. Comprobación al integrarlo

Revisa el botón cerrado y abierto, una consulta real, una respuesta completada, un fallo y el historial. Comprueba ambos temas, movimiento reducido y los tamaños 14/21/24 px. El nombre accesible de los controles debe seguir disponible y la entrada animada no debe desplazar el contenido.

La guía del repositorio indica probar el producto en `http://localhost:3180` mediante `make dev`. Al integrar, ejecuta el chequeo de tipos del proyecto y los controles que correspondan al cambio. Mantén los identificadores técnicos `@amate/*`; los originales aprobados pueden añadirse bajo `brand/amate/` como nueva versión de identidad, siguiendo la organización existente.

## Fuentes del código revisado

- [Marca del producto: brand-mark.tsx](../../apps/web/src/components/brand-mark.tsx)
- [Importación de estilos: app/layout.tsx](../../apps/web/src/app/layout.tsx)
- [Tokens de color actuales](../../apps/web/public/brand/amate-tokens.css)
- [Fases y cabecera: scriba/activity.tsx](../../apps/web/src/components/scriba/activity.tsx)
- [Botón flotante: scriba/chat.tsx](../../apps/web/src/components/scriba/chat.tsx)
- [Autor de respuesta: scriba/messages.tsx](../../apps/web/src/components/scriba/messages.tsx)
- [Animaciones previas: scriba/scriba.css](../../apps/web/src/components/scriba/scriba.css)
- [Versiones: apps/web/package.json](../../apps/web/package.json)
- [Guía del repositorio](../../AGENTS.md)

Antes de modificar archivos de Next.js, `apps/web/AGENTS.md` pide consultar la documentación de la versión instalada en `apps/web/node_modules/next/dist/docs/`. Los ejemplos de esta guía usan las entradas e importaciones observadas en el repositorio y la API de los componentes incluidos.
