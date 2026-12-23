import { openSidebarTools } from '../support/sidebar';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { registerTestAccount, joinTestWorkspace } from '../support/email-accounts';
import type { OfflineAccount } from '../../apps/web/src/lib/offline/types';
type StorageApi = typeof import('../../apps/web/src/lib/offline/storage');
const origin = process.env.WEB_URL!;
if (!origin || !['localhost', '127.0.0.1'].includes(new URL(origin).hostname)) throw new Error('Offline tests require disposable local services.');
const headers = { Origin: origin };
async function post<T>(request: APIRequestContext, path: string, data: unknown): Promise<T> {
  const response = await request.post(`${origin}${path}`, { headers, data });
  expect(response.ok(), await response.text()).toBeTruthy(); return response.json();
}
async function register(request: APIRequestContext, name = 'Viaje') {
  const email = `offline-${randomUUID()}@example.test`;
  return { ...await registerTestAccount(request, { name, email, password: `Offline-${randomUUID()}!` }), email };
}
async function snapshot(page: Page) {
  return page.evaluate(async () => {
    const api = await import(new URL('/offline/storage.js', location.origin).href) as StorageApi;
    const state = await api.inventory();
    return { account: state.account, collections: state.collections, pages: state.pages.map(page => ({ id: page.id, bytes: page.body.byteLength, originalBytes: page.originalBytes, encoding: page.encoding })), assets: state.assets.map(image => ({ bytes: image.body.byteLength, type: image.contentType })), bytes: state.bytes };
  });
}
async function download(page: Page, kind: 'folder' | 'page', update = false, includeImages = true) {
  await page.getByRole('button', { name: kind === 'folder' ? 'Opciones de la carpeta' : 'Opciones del documento', exact: true }).click();
  const action = (name: string) => page.getByRole('menuitem', { name, exact: true }).or(page.getByRole('dialog').getByRole('button', { name, exact: true }));
  await action('Exportar y reutilizar').click();
  await action(update ? 'Actualizar descarga' : 'Descargar sin conexión').click();
  if (!includeImages) await page.getByRole('checkbox', { name: 'Incluir imágenes', exact: true }).uncheck();
  await page.getByRole('button', { name: 'Guardar en este navegador', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Descargar sin conexión', exact: true })).not.toBeVisible({ timeout: 30000 });
  await expect(page.getByText(includeImages ? 'Descarga lista para leer sin conexión.' : 'Descarga guardada. Algunas imágenes no están incluidas; podrás leer el texto sin conexión.', { exact: true })).toBeVisible({ timeout: 30000 });
}

test('downloads nested folders once, enforces its space budget, and reads text, images, math and diagrams after an offline cold start', async ({ page, context }, info) => {
  test.setTimeout(90000);
  await register(page.request);
  const space = await post<{ id: string }>(page.request, '/api/workspaces', { name: 'Manuales del viaje' });
  const folder = await post<{ id: string }>(page.request, '/api/documents', { workspaceId: space.id, title: 'Carpeta para el avión', kind: 'folder' });
  const nested = await post<{ id: string }>(page.request, '/api/documents', { workspaceId: space.id, title: 'Subcarpeta', parentId: folder.id, kind: 'folder' });
  const seed = await post<{ id: string }>(page.request, '/api/documents', { workspaceId: space.id, title: 'Imagen original' });
  const pixels = Buffer.alloc(2200 * 1600 * 3);
  for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 37 + (i >>> 8) * 13) % 256;
  const photo = await sharp(pixels, { raw: { width: 2200, height: 1600, channels: 3 } }).jpeg({ quality: 75 }).toBuffer();
  const uploaded = await page.request.post(`${origin}/api/documents/${seed.id}/images`, { headers, multipart: { file: { name: 'photo.jpg', mimeType: 'image/jpeg', buffer: photo } } });
  expect(uploaded.ok(), await uploaded.text()).toBeTruthy();
  const image = (await uploaded.json()).src as string;
  const first = await post<{ id: string }>(page.request, '/api/documents', { workspaceId: space.id, parentId: folder.id, title: 'Guía del avión', markdown: `# Vuelo sin internet\n\n**Manual del equipo**. [[Segundo documento]]\n\n${'Información útil para el viaje. '.repeat(400)}\n\n| Rol | Acceso |\n| --- | --- |\n| Lector | Consulta |\n\nLa fórmula es $E=mc^2$.\n\n![Foto del viaje](${image})\n\n\`\`\`amate\nclave_privada:: metadatos para agentes\n\`\`\`` });
  const second = await post<{ id: string }>(page.request, '/api/documents', { workspaceId: space.id, parentId: nested.id, title: 'Segundo documento', markdown: `# Plan de viaje\n\n\`\`\`mermaid\nflowchart LR\n A[Casa] --> B[Avión]\n\`\`\`\n\n![Foto compartida](${image})` });
  await page.goto(`${origin}/app?workspace=${space.id}&document=${folder.id}`);
  await expect(page.getByRole('article', { name: 'Contenido de la carpeta' })).toBeVisible();
  await download(page, 'folder');
  let saved = await snapshot(page);
  expect(saved.collections).toHaveLength(1); expect(saved.pages).toHaveLength(2);
  expect(saved.assets).toHaveLength(2); // One shared photo and one rendered diagram, never Mermaid's runtime.
  expect(saved.assets.some(asset => asset.type === 'image/svg+xml')).toBeTruthy();
  expect(saved.assets.find(asset => asset.type !== 'image/svg+xml')!.bytes).toBeLessThan(photo.length);
  expect(saved.pages.find(doc => doc.id === first.id)!.bytes).toBeLessThan(saved.pages.find(doc => doc.id === first.id)!.originalBytes / 5);
  const pending = await post<{ id: string }>(page.request, '/api/documents', { workspaceId: space.id, parentId: folder.id, title: 'Página nueva', markdown: 'Todavía no descargada.' });
  // WebKit does not route service-worker-controlled requests consistently. Hold this
  // fetch in the page so cancellation exercises the same AbortSignal in both engines.
  await page.evaluate(id => {
    const state = window as typeof window & { offlinePending?: boolean; restoreOfflineFetch?: () => void };
    const original = window.fetch;
    state.restoreOfflineFetch = () => { window.fetch = original; };
    window.fetch = (input, options) => {
      if (typeof input === 'string' && input === `/api/documents/${id}`) {
        state.offlinePending = true;
        return new Promise<Response>((_, reject) => options?.signal?.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')), { once: true }));
      }
      return original(input, options);
    };
  }, pending.id);
  try {
    await page.getByRole('button', { name: 'Opciones de la carpeta', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Exportar y reutilizar' }).click();
    await page.getByRole('menuitem', { name: 'Actualizar descarga', exact: true }).click();
    await page.getByRole('button', { name: 'Guardar en este navegador', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as typeof window & { offlinePending?: boolean }).offlinePending)).toBeTruthy();
    await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  } finally { await page.evaluate(() => (window as typeof window & { restoreOfflineFetch?: () => void }).restoreOfflineFetch?.()); }
  expect((await snapshot(page)).collections[0].downloadedAt).toBe(saved.collections[0].downloadedAt);
  expect((await snapshot(page)).pages).toHaveLength(2);
  await page.goto(`${origin}/app?workspace=${space.id}&document=${first.id}`);
  await expect(page.getByLabel('Contenido del documento', { exact: true })).toContainText('Vuelo sin internet');
  // Simulate browser cache eviction. A new download must restore the small reader before succeeding.
  await page.evaluate(async () => { for (const key of await caches.keys()) if (key.startsWith('amate-offline-shell-')) await caches.delete(key); });
  await download(page, 'page', true);
  saved = await snapshot(page);
  expect(saved.collections).toHaveLength(2); expect(saved.pages).toHaveLength(2); expect(saved.assets).toHaveLength(2);
  const cachedPaths = await page.evaluate(async () => {
    const keys = (await caches.keys()).filter(key => key.startsWith('amate-offline-shell-'));
    return (await Promise.all(keys.map(async key => (await (await caches.open(key)).keys()).map(request => new URL(request.url).pathname)))).flat().sort();
  });
  expect(cachedPaths).toEqual([
    '/offline.html', '/offline/offline.css', '/offline/reader.js', '/offline/storage.js', '/offline/app-name.js', '/icon.svg',
    '/brand/amate.css', '/brand/amate-tokens.css', '/brand/amate_horizontal.svg', '/brand/amate_horizontal_oscuro.svg',
    '/brand/fonts/manrope.woff2', '/brand/fonts/jetbrains-mono-400.woff2',
  ].sort());
  const quotaError = await page.evaluate(async () => {
    const api = await import(new URL('/offline/storage.js', location.origin).href) as StorageApi;
    const state = await api.inventory();
    try {
      await api.changeDownloads(state.account!, { collection: { ...state.collections[0], id: 'too-big', pageIds: ['too-big'] }, pages: [{ ...state.pages[0], id: 'too-big', body: new ArrayBuffer(51 * 1024 * 1024) }] });
      return '';
    } catch (cause) { return (cause as Error).message; }
  });
  expect(quotaError).toContain('50 MB');
  expect((await snapshot(page)).pages).toEqual(saved.pages);
  await openSidebarTools(page);
  await page.getByRole('link', { name: 'Descargas', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Descargas', exact: true })).toBeVisible();
  await context.setOffline(true);
  await page.getByRole('button', { name: '▤ Guía del avión', exact: true }).first().click();
  await expect(page.locator('#document-body')).toContainText('Manual del equipo');
  await expect(page.locator('#document-body')).not.toContainText('clave_privada');
  await expect(page.locator('#document-body table')).toHaveCount(1);
  await expect(page.locator('#document-body math')).toHaveCount(1);
  await page.locator('#document-body img').scrollIntoViewIfNeeded();
  await expect.poll(() => page.locator('#document-body img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(1600);
  await page.getByRole('link', { name: 'Segundo documento', exact: true }).click();
  await expect(page.locator('#document-title')).toHaveText('Segundo documento');
  await expect.poll(() => page.locator('#document-body img.offline-diagram').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  const cold = await context.newPage();
  await page.close();
  await cold.goto(`${origin}/app?workspace=${space.id}&document=${first.id}`);
  await expect(cold).toHaveURL(/\/offline\.html\?.*document=/);
  await expect(cold.locator('#document-body')).toContainText('Manual del equipo');
  await expect(cold.locator('html')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  expect(await cold.evaluate(async () => (await document.fonts.load('400 16px Manrope')).length)).toBe(1);
  await expect(cold.locator('[contenteditable="true"]')).toHaveCount(0);
  await cold.setViewportSize({ width: 390, height: 844 });
  expect(await cold.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await cold.screenshot({ animations: 'disabled', path: info.outputPath('offline-reader-mobile.png') });
  await cold.getByRole('button', { name: '← Descargas', exact: true }).click();
  await cold.screenshot({ animations: 'disabled', path: info.outputPath('offline-library-mobile.png') });
  // Changing an existing download to text only frees its photos, including old
  // references shared with an independently downloaded page.
  await context.setOffline(false);
  await cold.goto(`${origin}/app?workspace=${space.id}&document=${folder.id}`);
  await download(cold, 'folder', true, false);
  const textOnly = await snapshot(cold);
  expect(textOnly.pages).toHaveLength(3); // Includes the new page from the cancelled attempt.
  expect(textOnly.assets).toHaveLength(1);
  expect(textOnly.assets[0].type).toBe('image/svg+xml');
  expect(textOnly.bytes).toBeLessThan(saved.bytes);
  await cold.goto(`${origin}/offline.html?document=${first.id}`);
  await expect(cold.locator('#document-body img')).toHaveCount(0);
  await expect(cold.locator('#document-body .missing-image')).toHaveCount(1);
  await context.setOffline(true);
  await cold.getByRole('button', { name: '← Descargas', exact: true }).click();
  await cold.getByRole('button', { name: 'Eliminar descarga de Guía del avión', exact: true }).click();
  await expect.poll(async () => (await snapshot(cold)).collections.length).toBe(1);
  expect((await snapshot(cold)).pages).toHaveLength(3);
  await cold.getByRole('button', { name: 'Eliminar descarga de Carpeta para el avión', exact: true }).click();
  await expect.poll(async () => (await snapshot(cold)).pages.length).toBe(0);
  expect((await snapshot(cold)).assets).toHaveLength(0);
  await cold.goto(`${origin}/app?document=${second.id}`);
  await expect(cold.getByText('Este documento no está descargado en este navegador.', { exact: true })).toBeVisible();
  await context.setOffline(false);
});

test('clears reading copies on logout and rejects a late download from the previous account', async ({ page, context }) => {
  await register(page.request, 'Primera cuenta');
  const space = await post<{ id: string }>(page.request, '/api/workspaces', { name: 'Espacio privado' });
  const document = await post<{ id: string }>(page.request, '/api/documents', { workspaceId: space.id, title: 'Lectura privada', markdown: 'Solo para la primera cuenta.' });
  await page.goto(`${origin}/app?workspace=${space.id}&document=${document.id}`);
  await expect(page.getByLabel('Contenido del documento', { exact: true })).toBeVisible();
  await download(page, 'page');
  const previous = (await snapshot(page)).account as OfflineAccount;
  const library = await context.newPage(); await library.goto(`${origin}/offline.html`);
  await expect(library.getByRole('button', { name: '▤ Lectura privada', exact: true })).toBeVisible();
  await page.goto(`${origin}/app?workspace=${space.id}&view=settings`);
  await page.getByRole('button', { name: /^Menú de cuenta de / }).click();
  await page.getByRole('menuitem', { name: 'Cerrar sesión', exact: true }).click();
  await expect(page).toHaveURL(/\/sign-in/);
  await expect(library.getByText('Todavía no hay descargas en este navegador.', { exact: true })).toBeVisible();
  const next = await register(page.request, 'Segunda cuenta');
  await page.goto(`${origin}/app?view=all`);
  await expect.poll(async () => (await snapshot(page)).account?.userId).toBe(next.user.id);
  const error = await page.evaluate(async account => {
    const api = await import(new URL('/offline/storage.js', location.origin).href) as StorageApi;
    try { await api.changeDownloads(account, { clear: true }); return ''; } catch (cause) { return (cause as Error).message; }
  }, previous);
  expect(error).toContain('La sesión cambió'); expect((await snapshot(page)).pages).toHaveLength(0);
});

test('removes a previous account from an already open reader when the active account changes', async ({ page, context }) => {
  await register(page.request);
  const space = await post<{ id: string }>(page.request, '/api/workspaces', { name: 'Cuenta anterior' });
  const document = await post<{ id: string }>(page.request, '/api/documents', { workspaceId: space.id, title: 'Documento privado', markdown: 'Contenido de la primera cuenta.' });
  await page.goto(`${origin}/app?workspace=${space.id}&document=${document.id}`);
  await download(page, 'page');
  const library = await context.newPage(); await library.goto(`${origin}/offline.html?document=${document.id}`);
  await expect(library.locator('#document-body')).toContainText('Contenido de la primera cuenta.');
  await page.evaluate(async () => {
    const api = await import(new URL('/offline/storage.js', location.origin).href) as StorageApi;
    await api.setOfflineAccount({ userId: 'another-account', name: 'Otra cuenta', locale: 'es' });
  });
  await expect(library.locator('#document-body')).toBeEmpty();
  await expect(library.getByText('Todavía no hay descargas en este navegador.', { exact: true })).toBeVisible();
});

test('withdraws downloaded shared content when access is revoked on reconnection', async ({ page, browser }) => {
  await register(page.request, 'Propietaria');
  const space = await post<{ id: string }>(page.request, '/api/workspaces', { name: 'Documentos compartidos' });
  const document = await post<{ id: string }>(page.request, '/api/documents', { workspaceId: space.id, title: 'Guía compartida', markdown: 'Acceso temporal para leer.' });
  const reader = await browser.newContext({ locale: 'es-ES' });
  try {
    const person = await register(reader.request, 'Lectora avanzada');
    await joinTestWorkspace(page.request, reader.request, space.id);
    await post(page.request, `/api/documents/${document.id}/shares`, { email: person.email, role: 'reader' });
    const shared = await reader.newPage();
    await shared.goto(`${origin}/app?workspace=${space.id}&document=${document.id}`);
    await expect(shared.getByLabel('Contenido del documento, solo lectura', { exact: true })).toBeVisible();
    await download(shared, 'page');
    await shared.goto(`${origin}/offline.html`);
    await expect(shared.getByRole('button', { name: '▤ Guía compartida', exact: true })).toBeVisible();
    await reader.setOffline(true);
    const list = await (await page.request.get(`${origin}/api/documents/${document.id}/shares`)).json();
    const removed = await page.request.delete(`${origin}/api/documents/${document.id}/shares`, { headers, data: { shareId: list.shares.find((item: { email: string }) => item.email === person.email).id } });
    expect(removed.ok()).toBeTruthy();
    await reader.setOffline(false);
    await expect.poll(async () => (await snapshot(shared)).pages.length).toBe(0);
    await reader.setOffline(true); await shared.reload();
    await expect(shared.getByText('Todavía no hay descargas en este navegador.', { exact: true })).toBeVisible();
  } finally { await reader.close(); }
});
