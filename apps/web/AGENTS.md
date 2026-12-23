<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Interfaz de Amate

Consulta la [guía del repositorio](../../AGENTS.md) para el enfoque del producto y las reglas compartidas.

- Agentes está en **Configuración**, en el grupo **Espacio de trabajo**. La página reúne Ambar y la conexión MCP en `src/components/agents/`. Usa `src/lib/workspace-links.ts` para enlazarla.
- Los textos de interfaz pasan por i18n. Actualiza `src/i18n/es.json` y `src/i18n/en.json` al añadir o cambiar etiquetas.
- En una página o carpeta, muestra encima del título la etiqueta de navegación elegida por la persona. Quien puede editar puede pulsarla para cambiarla o añadirla desde **… → Organizar → Etiqueta de navegación**. Comparte el diálogo con el menú del árbol y conserva la vista de solo lectura para quienes pueden leer el documento.
