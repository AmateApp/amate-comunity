import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Client } from 'pg';
import * as Y from 'yjs';
import { test, expect, type APIRequestContext } from '@playwright/test';
import { getDocumentBlocks, readDocument } from '../../packages/editor/src/index';
import { registerTestAccount } from '../support/email-accounts';

const webUrl = process.env.WEB_URL;
if (!webUrl || !['localhost', '127.0.0.1'].includes(new URL(webUrl).hostname)) throw new Error('Legacy writer regressions require disposable local services.');
const origin = new URL(webUrl).origin;
const url = (path: string) => new URL(path, origin).toString();
type Content = { id: string; markdown: string; revision: string };

async function api<T>(request: APIRequestContext, path: string, method = 'GET', data?: unknown): Promise<T> {
  const response = await request.fetch(url(path), { method, ...(method !== 'GET' ? { data, headers: { Origin: origin } } : {}) });
  expect(response.ok(), await response.text()).toBeTruthy();
  return await response.json() as T;
}

async function welcomeFixture(request: APIRequestContext, cachedEdit: boolean) {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl || !['localhost', '127.0.0.1'].includes(new URL(databaseUrl).hostname)) throw new Error('Legacy fixtures require the disposable local database.');
  const guides = JSON.parse(await readFile(new URL('../../apps/web/src/lib/onboarding/guides.json', import.meta.url), 'utf8')) as { key: string; markdown?: string }[];
  const markdown = guides.find(guide => guide.key === 'guide-1')!.markdown! + '\n\n```ts\nconst legacy = true;\n```\n\n- [ ] Una tarea anterior\n';
  const workspace = await api<{ id: string }>(request, '/api/workspaces', 'POST', { name: `Legacy ${randomUUID().slice(0, 8)}` });
  const document = await api<Content>(request, '/api/documents', 'POST', { workspaceId: workspace.id, title: 'Bienvenida antigua', markdown });
  const database = new Client({ connectionString: databaseUrl });
  const state = new Y.Doc();
  await database.connect();
  try {
    const snapshots = await database.query<{ id: string; state: Buffer }>('select id, state from document_snapshots where document_id = $1 order by created_at desc, id desc limit 1', [document.id]);
    expect(snapshots.rowCount).toBe(1);
    Y.applyUpdate(state, snapshots.rows[0].state);
    const removeIds = (fragment: Y.XmlFragment) => {
      for (const child of fragment.toArray()) {
        if (!(child instanceof Y.XmlElement)) continue;
        child.removeAttribute('blockId');
        removeIds(child);
      }
    };
    state.transact(() => removeIds(state.getXmlFragment('default')));
    const view = readDocument(state);
    const blocks = getDocumentBlocks(state);
    await database.query('update document_snapshots set state = $1, revision = $2, markdown = $3 where id = $4 and document_id = $5', [Buffer.from(Y.encodeStateAsUpdate(state)), view.revision, view.markdown, snapshots.rows[0].id, document.id]);
    await database.query('delete from document_block_editors where document_id = $1', [document.id]);
    if (cachedEdit) {
      const paragraph = state.getXmlFragment('default').toArray().find(node => node instanceof Y.XmlElement && node.nodeName === 'paragraph') as Y.XmlElement;
      const text = paragraph.toArray().find(node => node instanceof Y.XmlText) as Y.XmlText;
      text.insert(text.length, ' Cambio local pendiente desde la versión anterior.');
    }
    return { ...document, workspaceId: workspace.id, initialMarkdown: view.markdown, expectedMarkdown: readDocument(state).markdown, blocks, cachedState: Array.from(Y.encodeStateAsUpdate(state)) };
  } finally { state.destroy(); await database.end(); }
}

for (const cachedEdit of [false, true]) {
  test(`a legacy welcome document opens and saves as writer with ${cachedEdit ? 'a cached pending edit' : 'an empty browser cache'}`, async ({ page }, info) => {
    test.setTimeout(90_000);
    const suffix = randomUUID();
    await page.context().setExtraHTTPHeaders({ 'X-Forwarded-For': cachedEdit ? '198.51.100.222' : '198.51.100.221' });
    const account = await registerTestAccount(page.request, { name: 'Editora legacy', email: `legacy-writer-${suffix}@example.test`, password: `Legacy-${suffix}!` });
    const fixture = await welcomeFixture(page.request, cachedEdit);
    if (cachedEdit) {
      // Match y-indexeddb's existing on-device cache format without altering the
      // application's transport or injecting test-only application behavior.
      await page.goto(url(`/app?workspace=${fixture.workspaceId}&view=all`));
      await page.evaluate(async ({ name, update }) => {
        await new Promise<void>((resolve, reject) => {
          const open = indexedDB.open(name, 1);
          open.onupgradeneeded = () => { open.result.createObjectStore('updates', { autoIncrement: true }); open.result.createObjectStore('custom'); };
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const database = open.result;
            const transaction = database.transaction('updates', 'readwrite');
            transaction.objectStore('updates').add(Uint8Array.from(update));
            transaction.onerror = () => { database.close(); reject(transaction.error); };
            transaction.oncomplete = () => { database.close(); resolve(); };
          };
        });
      }, { name: `amate:${account.user.id}:${fixture.id}`, update: fixture.cachedState });
    }
    await page.goto(url(`/app?workspace=${fixture.workspaceId}&document=${fixture.id}`));
    const editor = page.getByLabel('Contenido del documento', { exact: true });
    await expect(editor.locator('table')).toBeVisible();
    await expect(editor.locator('pre')).toContainText('const legacy = true;');
    await expect(page.locator('.save-status')).toHaveText('Guardado', { timeout: 30_000 });
    await expect(page.locator('.document-notice')).toHaveCount(0);
    // TipTap may append an editable empty paragraph after a list or code block.
    // Its trailing line breaks do not change the preserved document content.
    await expect.poll(async () => (await api<Content>(page.request, `/api/documents/${fixture.id}`)).markdown.trimEnd(), { timeout: 30_000 })
      .toBe(fixture.expectedMarkdown.trimEnd());
    // A real edit proves that the server has accepted the initial handshake and
    // its identity normalization, rather than only briefly displaying old data.
    const paragraph = editor.locator(':scope > p').first();
    await paragraph.click();
    await paragraph.evaluate(element => {
      const range = document.createRange(); range.selectNodeContents(element); range.collapse(false);
      const selection = window.getSelection(); selection?.removeAllRanges(); selection?.addRange(range);
    });
    const edit = ` Guardado de regresión ${suffix.slice(0, 6)}.`;
    await page.keyboard.insertText(edit);
    await expect.poll(async () => (await api<Content>(page.request, `/api/documents/${fixture.id}`)).markdown, { timeout: 30_000 }).toContain(edit);
    await expect(page.locator('.save-status')).toHaveText('Guardado');
    // Table and resizable-image node views wrap their rendered schema element.
    const ids = await editor.locator('[data-block-id]').evaluateAll(elements => elements.map(element => element.getAttribute('data-block-id')!));
    expect(ids).toEqual(expect.arrayContaining(fixture.blocks.map(block => block.id)));
    expect(new Set(ids).size).toBe(ids.length);
    await page.reload();
    await expect(editor).toContainText(edit);
    if (cachedEdit) await expect(editor).toContainText('Cambio local pendiente desde la versión anterior.');
    await expect(page.locator('.save-status')).toHaveText('Guardado');
    await expect(page.locator('.document-notice')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath(cachedEdit ? 'legacy-writer-cached.png' : 'legacy-writer-clean.png'), fullPage: true, animations: 'disabled' });
  });
}
