<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Amate web interface

Follow the [repository guide](../../AGENTS.md) and [product reference](../../PRODUCT.md).

- **Settings → Agents** brings together the companion and MCP connections. Use the components under `src/components/agents/` and create links with `src/lib/workspace-links.ts`.
- Localize interface text through i18n. Update both `src/i18n/en.json` and `src/i18n/es.json` when adding or changing labels.
- Display the chosen navigation label above a page or folder title. Editors can select it or use **… → Organize → Navigation label**. Reuse the tree menu dialog and keep the label read-only for readers.
