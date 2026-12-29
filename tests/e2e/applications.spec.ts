import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { test, expect, type APIRequestContext, type Locator } from '@playwright/test';
import { APP_ENGINE, APP_UI_CATALOG, type AppReceipt, type AppSource } from '../../packages/editor/src/application';
import { applicationPattern } from '../../apps/web/src/lib/applications/patterns';
import { joinTestWorkspace, registerTestAccount, seedLegacyDocumentShare } from '../support/email-accounts';

const origin = () => new URL(process.env.WEB_URL!).origin;
async function post<T>(request: APIRequestContext, path: string, data: unknown) {
  const res = await request.post(origin() + path, { headers: { Origin: origin() }, data });
  expect(res.ok(), await res.text()).toBeTruthy();
  return await res.json() as T;
}
const account = (name: string) => ({ name, email: randomUUID() + '@example.test', password: 'Amate!' + randomUUID() });
async function option(panel: Locator, name: string) {
  await panel.getByRole('button', { name:'Más opciones' }).click();
  await panel.page().getByRole('menuitem', { name, exact:true }).click();
}
function meter(label: string): AppSource {
  return { format: 1, entry: 'App.tsx', title: 'Medidor', dependencies: APP_UI_CATALOG, capabilities: ['personal-state'],
    files: [{ path: 'App.tsx', content: `import { useState } from 'react';
import { increment } from './math';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import './style.css';
export default function Meter() {
  const [n, setN] = useState(0), [saved, setSaved] = useState('');
  return <Card><CardContent><h2>${label}</h2><Button onClick={() => setN(increment(n))}>Sumar {n}</Button>
    <Button onClick={async () => {try {await window.amate.writeState(n); setSaved('Guardado')} catch {setSaved('Denegado')}}}>Guardar</Button>
    <Button onClick={async () => {try {setSaved(String(await window.amate.readState()))} catch {setSaved('Denegado')}}}>Leer</Button><output>{saved}</output></CardContent></Card>
}` }, { path: 'math.ts', content: 'export const increment = (n: number) => n + 1;' },
    { path: 'style.css', content: 'h2 { color: rgb(23, 81, 92) }' }] };
}

test('Ambar creates and revises an app in the editor, updates it live for a shared reader and isolates each run', async ({ page, browser }, info) => {
  test.setTimeout(150000);
  await registerTestAccount(page.request, account('Editora'));
  const space = await post<{ id: string }>(page.request, '/api/workspaces', { name: 'Aplicaciones' });
  const doc = await post<{ id: string }>(page.request, '/api/documents', { workspaceId: space.id, title: 'Taller', markdown: '# Medición\n\nTexto de la página' });
  const docPath = '/api/documents/' + doc.id, applications = docPath + '/applications', pagePath = '/app?workspace=' + space.id + '&document=' + doc.id;
  const getRevision = async () => (await (await page.request.get(origin() + docPath)).json()).revision as string;
  const readerContext = await browser.newContext({ locale:'es-ES' });
  try {
    const guest = account('Lector compartido'); await registerTestAccount(readerContext.request, guest);
    await joinTestWorkspace(page.request, readerContext.request, space.id);
    const model = await page.request.patch(origin() + '/api/workspaces/' + space.id + '/scriba?personal', {
      headers: { Origin:origin() }, data: { revision:0, mode:'ollama', model:'amate-app-test' } });
    expect(model.ok()).toBe(true);
    await page.goto(origin() + pagePath);
    const content = page.getByLabel('Contenido del documento', { exact:true });
    await expect(page.locator('.save-status')).toHaveText('Guardado');
    await content.getByText('Texto de la página', { exact:true }).click();
    await content.press('ControlOrMeta+End');
    await content.press('Enter');
    const insertion = content.locator(':scope > p').last();
    await expect(insertion).toHaveText('');
    await insertion.click();
    await page.keyboard.type('/aplic'); await page.getByRole('option', { name:'Aplicación de a·mate' }).click();
    const panel = content.getByRole('region', { name:'Aplicación de a·mate' });
    await expect(panel).toBeVisible();
    const blockId = await panel.evaluate(el => el.closest('[data-block-id]')?.getAttribute('data-block-id'));
    expect(blockId).toBeTruthy();
    await expect.poll(async () => (await (await page.request.get(origin() + docPath)).json()).markdown).toContain('amate-app');
    let saved: AppReceipt | undefined, step = 0, update = false;
    let allowSave = Promise.resolve(), allowAnswer = Promise.resolve();
    // Use the repository's browser Ollama fixture for repeatable model decisions.
    // Every tool, permission check, Yjs update, source fetch and iframe here is real.
    await page.route('http://127.0.0.1:11434/**', async route => {
      const cors = { 'Access-Control-Allow-Origin': origin(), 'Access-Control-Allow-Methods':'POST, OPTIONS', 'Access-Control-Allow-Headers':'content-type', 'Access-Control-Allow-Private-Network':'true' };
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status:204, headers:cors });
      if (route.request().url().endsWith('/api/show')) return route.fulfill({ headers:cors, json:{ capabilities:['tools'] } });
      const { messages, tools } = route.request().postDataJSON();
      const toolCall = (name: string, input: object) => {
        expect(tools.map((t: { function: { name: string } }) => t.function.name)).toContain(name);
        return { role:'assistant', tool_calls: [{ id:randomUUID(), type:'function', function:{ name, arguments:JSON.stringify(input) } }] };
      };
      let message;
      if (step++ === 0) {
        message = update ? toolCall('read_application_draft', { id:doc.id, applicationId:saved!.applicationId, forEdit:true }) :
          toolCall('create_application_draft', { id:doc.id, expectedRevision:await getRevision(), operationId:randomUUID(), source:meter('Centímetros') });
      } else {
        const result = JSON.parse(messages.findLast((m: { role: string }) => m.role === 'tool').content);
        if (update && step === 2) {
          await allowSave;
          message = toolCall('update_application_draft', { id:doc.id, applicationId:result.applicationId, expectedDraft:result.draftId,
            operationId:randomUUID(), source:meter('Metros') });
        } else { saved = result; await allowAnswer; message = { role:'assistant', content:'Ya está listo para probar.' }; }
      }
      return route.fulfill({ headers:cors, json:{ choices:[{ index:0, message, finish_reason:'tool_calls' in message ? 'tool_calls' : 'stop' }] } });
    });
    const chat = page.getByRole('dialog', { name:'Ambar', exact:true });
    await page.getByRole('button', { name:'Abrir Ambar' }).click();
    await chat.getByRole('textbox').fill('Un mensaje que todavía estoy escribiendo');
    await chat.getByRole('button', { name:'Cerrar', exact:true }).click();
    const draft = chat.getByRole('button', { name: /Medidor.*Abrir aplicación/ }).last();
    const frame = panel.frameLocator('iframe:not([data-preparing])');
    async function ask(instruction: string) {
      let finish!: () => void, save!: () => void;
      allowAnswer = new Promise<void>(resolve => { finish = resolve; });
      allowSave = new Promise<void>(resolve => { save = resolve; });
      step = 0;
      const submitted = page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith('/scriba') && !!req.postDataJSON()?.question);
      if (update) {
        await panel.getByRole('button', { name:'Editar', exact:true }).click();
        await expect(chat).toContainText('Editando Medidor');
        await chat.getByRole('textbox').fill(instruction);
        await chat.getByRole('button', { name:'Enviar mensaje' }).click();
      } else {
        await panel.getByRole('button', { name:'Calculadora' }).click();
        await expect(panel.getByRole('textbox')).toHaveValue(/calculadora/);
        await panel.getByRole('textbox').fill(instruction);
        await panel.getByRole('button', { name:'Crear con Ambar' }).click();
      }
      const body = (await submitted).postDataJSON();
      expect(body.question).toBe(instruction);
      expect(body.application.blockId).toBe(blockId);
      expect(body.application.applicationId).toBe(update ? saved!.applicationId : null);
      try {
        if (update) {
          await expect.poll(() => step).toBe(2);
          await expect(frame.getByRole('heading')).toHaveText('Centímetros');
        }
        save();
        await expect.poll(() => step, { timeout:40000 }).toBe(update ? 3 : 2);
        await expect(frame.getByRole('heading')).toHaveText(update ? 'Metros' : 'Centímetros');
        await expect(frame.locator('[data-slot=card]')).toBeVisible();
        const sum = frame.getByRole('button', { name:'Sumar 0' });
        await expect(sum).toHaveCSS('background-color', 'rgb(32, 33, 31)');
        await expect(sum).toHaveCSS('font-family', /Manrope/);
        expect(await sum.evaluate(async () => (await document.fonts.load('500 14px Manrope')).length)).toBe(1);
        if (!update) {
          const editorBounds = await panel.boundingBox(), chatBounds = await chat.boundingBox();
          expect(editorBounds!.x + editorBounds!.width).toBeLessThanOrEqual(chatBounds!.x);
        } else {
          await page.setViewportSize({ width:390, height:844 });
          await chat.getByRole('textbox').focus();
          await page.setViewportSize({ width:390, height:490 });
          await expect.poll(() => chat.getByRole('textbox').evaluate(el => {
            const viewport = window.visualViewport!;
            return el.getBoundingClientRect().bottom <= viewport.offsetTop + viewport.height + 1;
          })).toBe(true);
          await page.setViewportSize({ width:390, height:844 });
          finish();
          await chat.getByRole('button', { name:/Medidor.*Abrir aplicación.*Lista para probar/ }).last().click();
          await expect(chat).toBeHidden();
          await panel.scrollIntoViewIfNeeded();
          await sum.click(); await expect(frame.getByRole('button', { name:'Sumar 1' })).toBeVisible();
          await panel.getByRole('button', { name:'Ambar', exact:true }).click();
          await expect(draft).toBeVisible();
          await page.setViewportSize({ width:1280, height:800 });
        }
      } finally { save(); finish(); }
      await expect(chat.locator('.scriba-reply').last()).toContainText('listo para probar');
      if (!update) {
        await expect(draft).toBeVisible();
        await chat.screenshot({ path: info.outputPath('05-borrador-de-aplicacion.png') });
      }
    }
    await ask('Crea un medidor interactivo en el bloque que elegí.');
    await expect(chat.getByRole('textbox')).toHaveValue('Un mensaje que todavía estoy escribiendo');
    await expect(frame.getByRole('heading', { name:'Centímetros' })).toHaveCSS('color','rgb(23, 81, 92)');
    await frame.getByRole('button', { name:'Leer', exact:true }).click();
    await expect(frame.locator('output')).toHaveText('Denegado');
    expect(await frame.locator('body').evaluate(() => [() => parent.document.title, () => document.cookie, () => localStorage.length]
      .map(read => { try { read(); return 'accessible'; } catch (err) { return (err as Error).name; } }))).toEqual(['SecurityError','SecurityError','SecurityError']);
    await frame.getByRole('button', { name:'Sumar 0' }).click();
    const original = await panel.locator('iframe').elementHandle();
    await panel.getByRole('tab', { name:'Código' }).click();
    await expect(panel.locator('pre').first()).toContainText('window.amate');
    await panel.getByRole('tab', { name:'Código' }).press('ArrowLeft');
    await expect(frame.getByRole('button', { name:'Sumar 1' })).toBeVisible();
    await panel.getByRole('button', { name:'Expandir' }).click();
    const expanded = page.getByRole('dialog', { name:'Aplicación de a·mate' });
    await expect(expanded.frameLocator('iframe:not([data-preparing])').getByRole('button', { name:'Sumar 1' })).toBeVisible();
    await expanded.frameLocator('iframe').getByRole('button', { name:'Sumar 1' }).focus();
    await page.keyboard.press('Escape');
    await expect(panel.getByRole('button', { name:'Expandir' })).toBeFocused();
    expect(await panel.locator('iframe').evaluate((el, old) => el === old, original)).toBe(true);
    await chat.getByRole('button', { name:'Cerrar edición' }).click();
    await expect(panel.getByRole('tab')).toHaveCount(0);
    await expect(panel.getByRole('button', { name:'Aplicar cambios' })).toHaveCount(0);
    const reader = await readerContext.newPage(); await reader.goto(origin() + pagePath);
    const readerPanel = reader.getByRole('region', { name:'Aplicación de a·mate' });
    const readerFrame = readerPanel.frameLocator('iframe:not([data-preparing])');
    await expect(readerFrame.getByRole('heading')).toHaveText('Centímetros');
    await expect(readerPanel.getByRole('button', { name:'Abrir aplicación' })).toHaveCount(0);
    await expect(readerPanel).toHaveCSS('border-top-width', '0px');
    await expect(readerPanel.getByRole('button', { name:'Editar', exact:true })).toHaveCount(0);
    expect((await reader.request.post(origin() + applications, { headers:{ Origin:origin() }, data:{ action:'draft', applicationId:saved!.applicationId } })).status()).toBe(403);
    const versionId = (await post<{ versionId:string }>(reader.request, applications, { action:'describe', applicationId:saved!.applicationId })).versionId;
    for (const field of ['userId', 'workspaceId']) {
      const forged = await reader.request.post(origin() + applications, { headers:{ Origin:origin() },
        data:{ action:'read-state', applicationId:saved!.applicationId, versionId, [field]:randomUUID() } });
      expect(forged.status()).toBe(400);
    }
    const beforeConsent = await readerPanel.locator('iframe').elementHandle();
    await readerPanel.getByRole('button', { name:'Más opciones' }).click();
    await reader.getByRole('menuitemcheckbox', { name:/Al desactivar se borran/ }).press('Enter');
    await expect.poll(async () => (await post<{ consent:boolean }>(reader.request, applications, { action:'describe', applicationId:saved!.applicationId })).consent).toBe(true);
    await expect.poll(() => beforeConsent!.evaluate(el => el.isConnected)).toBe(false);
    await readerFrame.getByRole('button', { name:'Sumar 0' }).click(); await readerFrame.getByRole('button', { name:'Guardar' }).click();
    await expect(readerFrame.locator('output')).toHaveText('Guardado');
    await option(readerPanel, 'Reiniciar aplicación'); await expect(readerFrame.getByRole('button', { name:'Sumar 0' })).toBeVisible();
    await readerFrame.getByRole('button', { name:'Leer', exact:true }).click(); await expect(readerFrame.locator('output')).toHaveText('1');
    for (const enabled of [false, true]) {
      const priorFrame = await readerPanel.locator('iframe:not([data-preparing])').elementHandle();
      await readerPanel.getByRole('button', { name:'Más opciones' }).click();
      await reader.getByRole('menuitemcheckbox', { name:/Al desactivar se borran/ }).click();
      await expect.poll(async () => (await post<{consent:boolean}>(reader.request, applications, { action:'describe', applicationId:saved!.applicationId })).consent).toBe(enabled);
      await expect.poll(() => priorFrame!.evaluate(frame => frame.isConnected)).toBe(false);
      await readerFrame.getByRole('button', { name:'Leer', exact:true }).click();
      await expect(readerFrame.locator('output')).toHaveText(enabled ? 'null' : 'Denegado');
    }
    update = true; await ask('Modifica el medidor para que trabaje en metros.');
    await expect(readerFrame.getByRole('heading')).toHaveText('Metros');
    await expect(panel.getByRole('tab', { name:'Vista previa' })).toHaveAttribute('aria-selected','true');
    await expect(frame.getByRole('heading')).toHaveText('Metros');
    await readerPanel.getByRole('button', { name:'Más opciones' }).click();
    await expect(reader.getByRole('menuitemcheckbox')).not.toBeChecked();
    await expect(reader.getByRole('menuitem', { name:'Versiones disponibles' })).toHaveCount(0);
    await reader.keyboard.press('Escape');
    await expect(reader.locator('.amate-prose')).toContainText('Texto de la página');
  } finally { await readerContext.close(); }
});

test('keeps failures and copied references local and renders the document app inline for an anonymous reader', async ({ page, browser }) => {
  test.setTimeout(90000);
  await registerTestAccount(page.request, account('Autora'));
  const space = await post<{ id: string }>(page.request, '/api/workspaces', { name:'Ensayos' });
  const doc = await post<{ id: string; revision: string }>(page.request, '/api/documents', { workspaceId:space.id, title:'Pruebas', markdown:'Texto disponible' });
  const path = '/api/documents/' + doc.id, apps = path + '/applications';
  const source = meter('Correcto');
  const start = await post<AppReceipt>(page.request, apps, { action:'create', expectedRevision:doc.revision, operationId:randomUUID(),
    source:{ ...source, files:[{ path:'App.tsx', content:"import 'no-existe'; export default () => null" }] } });
  const target = { applicationId:start.applicationId };
  await page.goto(origin() + '/app?workspace=' + space.id + '&document=' + doc.id);
  const panel = page.getByRole('region', { name:'Aplicación de a·mate' });
  await panel.getByRole('button', { name:'Editar', exact:true }).click();
  await expect(panel.getByRole('alert')).toContainText('no-existe');
  await expect(panel.locator('iframe')).toHaveCount(0);
  await expect(panel.getByRole('button', { name:'Aplicar cambios' })).toHaveCount(0);
  const report = () => post<{ compilerMessages: string[] | null; sharedPreviewMessages: string[] | null }>(page.request, apps, { action:'diagnostics', ...target });
  await expect.poll(async () => (await report()).compilerMessages?.join()).toContain('no-existe');
  let app = await post<AppReceipt>(page.request, apps, { ...target, action:'update', expectedDraft:start.draftId, operationId:randomUUID(),
    source:{ ...source, files:[{ path:'App.tsx', content:"export default function App() { throw new Error('Error de ejemplo'); }" }] } });
  await expect(panel.getByRole('alert').filter({ hasText:'Error de ejemplo' })).toBeVisible();
  expect((await report()).sharedPreviewMessages).toBeNull();
  await panel.getByRole('button', { name:'Pedir a Ambar que lo corrija' }).click();
  await expect.poll(async () => (await report()).sharedPreviewMessages?.join()).toContain('Error de ejemplo');
  await page.getByRole('dialog', { name:'Ambar', exact:true }).getByRole('button', { name:'Cerrar edición', exact:true }).click();
  await expect(page.getByLabel('Contenido del documento', { exact:true })).toContainText('Texto disponible');
  app = await post<AppReceipt>(page.request, apps, { ...target, action:'update', expectedDraft:app.draftId, operationId:randomUUID(), source });
  const details = async () => (await (await page.request.get(origin() + path)).json()) as { revision: string; markdown: string };
  const markdown = (await details()).markdown;
  expect(markdown).toContain('amate-app'); expect(markdown).not.toContain('window.amate');
  const publish = origin() + '/api/workspaces/' + space.id + '/publish';
  const changeRelease = async (action: 'snapshot' | 'live' | 'hide') => {
    const site = await (await page.request.get(publish)).json();
    const { id, stamp } = site.items.find((item: { id: string }) => item.id === doc.id);
    return page.request.patch(publish, { headers: { Origin: origin() },
      data: { target: site.target.key, revision: site.revision, update: { action, id, review: [{ id, stamp }] } } });
  };
  const publicResult = await changeRelease('live');
  expect(publicResult.ok(), await publicResult.text()).toBe(true);
  const guest = await browser.newContext({ locale: 'es-MX' });
  try {
    const publicPage = await guest.newPage();
    const publicUrl = origin() + '/help/' + space.id + '/docs/' + doc.id;
    const html = await (await guest.request.get(publicUrl)).text();
    expect(html).toContain('Medidor'); expect(html).not.toContain('window.amate'); expect(html).not.toContain('<iframe');
    const publicApp = publicPage.getByRole('region', { name:'Medidor' });
    const expand = publicApp.getByRole('button', { name:'Expandir' });
    let showApp!: () => void;
    const loading = new Promise<void>(resolve => { showApp = resolve; });
    await publicPage.route(publicUrl + '/apps/' + app.versionId, async route => {
      await loading;
      await expand.focus();
      await route.continue();
    }, { times: 1 });
    await publicPage.goto(publicUrl);
    await expect(publicPage.getByRole('article')).toContainText('Medidor');
    await publicApp.scrollIntoViewIfNeeded();
    const skeleton = publicApp.locator('.application-skeleton');
    const motions = () => skeleton.evaluate(el => el.getAnimations({ subtree: true }).length);
    try {
      await expect(skeleton).toBeVisible();
      await expect(skeleton).toContainText('Cargando aplicación…');
      await expect.poll(motions).toBeGreaterThan(0);
      await publicPage.emulateMedia({ reducedMotion: 'reduce' });
      await expect.poll(motions).toBe(0);
    } finally { showApp(); }
    await expect(publicApp.getByRole('button', { name:'Abrir aplicación' })).toHaveCount(0);
    const running = publicPage.frameLocator('iframe[title="Medidor"]');
    await expect(running.getByRole('button', { name:'Sumar 0' })).toBeVisible();
    await expect(expand).toBeFocused();
    await expect(skeleton).toHaveCount(0);
    await running.getByRole('button', { name:'Sumar 0' }).click();
    await expect(running.getByRole('button', { name:'Sumar 1' })).toBeVisible();
    await running.getByRole('button', { name:'Guardar' }).click();
    await expect(running.locator('output')).toHaveText('Denegado');
    await option(publicApp, 'Detener aplicación');
    await expect(publicApp.locator('iframe')).toHaveCount(0);
    await publicPage.evaluate(() => window.dispatchEvent(new Event('focus')));
    await publicApp.getByRole('button', { name:'Reanudar aplicación' }).click();
    await expect(running.getByRole('button', { name:'Sumar 0' })).toBeVisible();
    expect((await changeRelease('snapshot')).ok()).toBe(true);
    const next = await post<AppReceipt>(page.request, apps, { ...target, action:'update', expectedDraft:app.draftId,
      operationId:randomUUID(), source:meter('Código nuevo') });
    expect((await guest.request.get(publicUrl + '/apps/' + app.versionId)).status()).toBe(200);
    expect((await guest.request.get(publicUrl + '/apps/' + next.versionId)).status()).toBe(404);
    await publicPage.reload();
    await expect(running.getByRole('heading')).toHaveText('Correcto');
    expect((await changeRelease('live')).ok()).toBe(true);
    await publicPage.reload();
    await expect(running.getByRole('heading')).toHaveText('Código nuevo');
    expect((await guest.request.get(publicUrl + '/apps/' + app.versionId)).status()).toBe(404);
    const group = await post<AppReceipt>(page.request, apps, { ...target, action: 'update', expectedDraft: next.draftId,
      operationId: randomUUID(), source: applicationPattern('orbit', 'es') });
    await publicPage.reload();
    const publicGame = publicPage.frameLocator('iframe[title="Duelo de estrellas"]');
    await expect(publicGame.getByText(/Abre el documento en Amate/)).toBeVisible();
    const denied = await guest.request.post(origin() + apps, { headers: { Origin: origin() },
      data: { action: 'read-shared', ...target, versionId: group.versionId } });
    expect(denied.status()).toBe(401);
    const withdraw = await changeRelease('hide');
    expect(withdraw.ok()).toBe(true);
    expect((await guest.request.get(publicUrl + '/apps/' + group.versionId)).status()).toBe(404);
    const privateSource = await guest.request.post(origin() + apps, { headers:{ Origin:origin() }, data:{ action:'draft', ...target } });
    expect(privateSource.status()).toBe(401);
  } finally { await guest.close(); }
  const copy = await post<{ id: string }>(page.request, '/api/documents', { workspaceId:space.id, title:'Copia', markdown });
  await page.goto(origin() + '/app?workspace=' + space.id + '&document=' + copy.id);
  await expect(panel.getByRole('alert')).toContainText('no está disponible');
  await expect(panel.getByRole('button', { name:'Crear con Ambar' })).toBeDisabled();
  await panel.getByRole('button', { name:'Comparador' }).click();
  await expect(panel.getByRole('textbox')).toHaveValue(/dos planes/);
  await expect(panel.getByRole('button', { name:'Crear con Ambar' })).toBeEnabled();
});

test('a missing runtime disables execution while document editing and saved code still work', async ({ page }) => {
  await registerTestAccount(page.request, account('Editora'));
  const space = await post<{ id: string }>(page.request, '/api/workspaces', { name:'Sin runtime' });
  const doc = await post<{ id: string; revision: string }>(page.request, '/api/documents', { workspaceId:space.id, title:'Apuntes', markdown:'Texto disponible' });
  const path = '/api/documents/' + doc.id;
  const app = await post<AppReceipt>(page.request, path + '/applications', { action:'create', expectedRevision:doc.revision, operationId:randomUUID(), source:meter('Cálculo') });
  const fallback = new URL(origin()); fallback.port = '13083';
  const host = fallback.origin;
  const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', fallback.port], {
    cwd:resolve('apps/web'), env:{ ...process.env, BETTER_AUTH_URL:host, NEXT_PUBLIC_APP_URL:host, AMATE_APP_ORIGIN:'', AMATE_APP_HOSTS:'' }, stdio:'ignore',
  });
  try {
    await expect.poll(async () => {
      try { return (await fetch(host + '/api/health')).ok; } catch { return false; }
    }).toBe(true);
    await page.goto(host + '/app?workspace=' + space.id + '&document=' + doc.id);
    const panel = page.getByRole('region', { name:'Aplicación de a·mate' });
    await expect(panel.getByRole('status')).toHaveText('La ejecución de aplicaciones no está configurada.');
    await expect(panel.getByRole('button', { name:'Abrir aplicación' })).toHaveCount(0);
    await expect(panel.locator('iframe')).toHaveCount(0);
    await panel.getByRole('button', { name:'Editar', exact:true }).click();
    await panel.getByRole('tab', { name:'Código' }).click();
    await expect(panel.locator('pre').first()).toContainText('Cálculo');
    const state = await page.request.post(host + path + '/applications', { headers:{ Origin:host }, data:{ action:'consent', applicationId:app.applicationId, versionId:app.versionId, enabled:true } });
    expect(state.status()).toBe(503);
    const paragraph = page.getByLabel('Contenido del documento', { exact:true }).locator('p').first();
    await paragraph.click(); await page.keyboard.press('End'); await page.keyboard.type(' editable');
    await expect.poll(async () => (await (await page.request.get(host + path)).json()).markdown).toContain('Texto disponible editable');
  } finally {
    if (server.exitCode === null && server.signalCode === null) { const stopped = once(server, 'exit'); server.kill(); await stopped; }
  }
});

test('local ChatGPT creates and edits an inline shadcn app with Ambar', async ({ page }) => {
  test.skip(process.env.AMATE_SCRIBA_RUNTIME !== 'codex-local', 'Requires the local Ambar inference connection.');
  test.setTimeout(360000);
  await registerTestAccount(page.request, account('Autora local'));
  const space = await post<{ id:string }>(page.request, '/api/workspaces', { name:'Aplicaciones locales' });
  const doc = await post<{ id:string }>(page.request, '/api/documents', { workspaceId:space.id, title:'Cálculo' });
  await page.goto(origin() + '/app?workspace=' + space.id + '&document=' + doc.id);
  await page.getByRole('button', { name:'Abrir Ambar' }).click();
  const chat = page.getByRole('dialog', { name:'Ambar', exact:true });
  await chat.getByRole('textbox').fill('Crea en esta página una Aplicación de a·mate llamada «Duplicador». El componente React muestra un número inicialmente 4 y un botón llamado exactamente «Duplicar» que lo multiplica por dos. Usa create_application_draft para que aparezca en el documento.');
  await chat.getByRole('button', { name:'Enviar mensaje' }).click();
  const panel = page.getByRole('region', { name:'Aplicación de a·mate' });
  await expect(panel).toContainText('Duplicador', { timeout:300000 });
  const frame = panel.frameLocator('iframe:not([data-preparing])');
  await expect(chat.getByRole('button', { name:/Duplicador.*Abrir aplicación/ }).last()).toBeVisible({ timeout:90000 });
  await expect(frame.getByRole('button', { name:'Duplicar', exact:true })).toHaveAttribute('data-slot','button');
  await expect(frame.locator('body')).toContainText('4');
  await frame.getByRole('button', { name:'Duplicar', exact:true }).click();
  await expect(frame.locator('body')).toContainText('8');
  await expect(chat.getByRole('textbox')).toBeEditable({ timeout:90000 });
  await chat.getByRole('button', { name:'Cerrar edición', exact:true }).click();
  await panel.getByRole('button', { name:'Editar', exact:true }).click();
  const message = chat.getByRole('textbox');
  await expect(chat).toContainText('Editando Duplicador');
  await message.fill((await message.inputValue()) + 'Conserva el valor inicial 4 y cambia el botón a «Triplicar». Al pulsarlo, debe multiplicar el valor por tres. Guarda el cambio en la misma aplicación.');
  await chat.getByRole('button', { name:'Enviar mensaje' }).click();
  const triple = frame.getByRole('button', { name:'Triplicar', exact:true });
  await expect(triple).toHaveAttribute('data-slot','button', { timeout:180000 });
  await triple.click();
  await expect(frame.locator('body')).toContainText('12');
  await panel.getByRole('button', { name:'Cerrar edición' }).click();
  await expect(panel.getByRole('tab')).toHaveCount(0);
  await expect(frame.getByRole('button', { name:'Triplicar' })).toBeVisible();
});

test('loads apps on scroll, preserves used sessions at capacity and cancels stopped or failed runs', async ({ page }) => {
  test.setTimeout(120000);
  await registerTestAccount(page.request, account('Límites'));
  const space = await post<{ id:string }>(page.request, '/api/workspaces', { name:'Límites' });
  const doc = await post<{ id:string; revision:string }>(page.request, '/api/documents', { workspaceId:space.id, title:'Capacidad' });
  let revision = doc.revision;
  const saved: AppReceipt[] = [];
  for (let i = 1; i <= 4; i++) {
    const source = meter('Medidor ' + i);
    source.files.find(file => file.path === 'style.css')!.content += '\nbody { min-height: 630px }';
    const app = await post<AppReceipt>(page.request, '/api/documents/' + doc.id + '/applications',
      { action:'create', expectedRevision:revision, operationId:randomUUID(), source:{ ...source, title:'Medidor ' + i } });
    revision = app.revision;
    saved.push(app);
  }
  await page.setViewportSize({ width:1280, height:550 });
  const loads: string[] = [];
  page.on('request', req => {
    if (req.url().endsWith('/applications') && req.postDataJSON()?.action === 'source') loads.push(req.postDataJSON().applicationId);
  });
  await page.goto(origin() + '/app?workspace=' + space.id + '&document=' + doc.id);
  const panels = page.getByRole('region', { name:'Aplicación de a·mate' });
  const first = panels.first(), frame = first.frameLocator('iframe:not([data-preparing])');
  async function useMeter(panel: Locator) {
    const app = panel.frameLocator('iframe:not([data-preparing])');
    await app.getByRole('button', { name:'Sumar 0' }).press('Enter');
    await expect(app.getByRole('button', { name:'Sumar 1' })).toBeVisible();
  }
  for (let i = 0; i < 3; i++) {
    const panel = panels.nth(i), app = panel.frameLocator('iframe:not([data-preparing])');
    await panel.scrollIntoViewIfNeeded();
    await expect(app.getByRole('heading')).toHaveText('Medidor ' + (i + 1));
    if (i === 0) expect(loads).not.toContain(saved[3].applicationId);
    if (i !== 1) await useMeter(panel);
  }
  const last = panels.nth(3);
  await last.scrollIntoViewIfNeeded();
  await useMeter(last);
  await expect(panels.nth(1).locator('iframe')).toHaveCount(0);
  await expect(frame.getByRole('button', { name:'Sumar 1' })).toHaveCount(1);
  await expect(page.locator('.application-result iframe')).toHaveCount(3);
  await panels.nth(1).scrollIntoViewIfNeeded();
  await expect(panels.nth(1).getByRole('status')).toContainText('cupo libre');
  await option(last, 'Detener aplicación');
  await panels.nth(1).scrollIntoViewIfNeeded();
  await useMeter(panels.nth(1));
  await last.scrollIntoViewIfNeeded();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(last.getByRole('button', { name:'Reanudar aplicación' })).toBeVisible();
  await expect(last.locator('iframe')).toHaveCount(0);
  await first.getByRole('button', { name:'Editar', exact:true }).click();
  const reviseAtCapacity = async (heading:string) => {
    const previous = saved[0];
    saved[0] = await post<AppReceipt>(page.request, '/api/documents/' + doc.id + '/applications', {
      action:'update', applicationId:previous.applicationId, expectedDraft:previous.draftId,
      source:meter(heading), operationId:randomUUID(),
    });
    await page.evaluate(() => window.dispatchEvent(new Event('amate-applications-changed')));
    await expect(first.getByRole('status').filter({ hasText:'Todos los cupos están en uso' })).toBeVisible();
    await expect(page.locator('.application-result iframe')).toHaveCount(3);
  };
  await useMeter(first);
  await reviseAtCapacity('Primer cambio');
  await expect(frame.getByRole('button', { name:'Sumar 1' })).toBeVisible();
  await first.getByRole('button', { name:'Reemplazar vista previa' }).click();
  await expect(frame.getByRole('heading')).toHaveText('Primer cambio');
  await reviseAtCapacity('Segundo cambio');
  await option(panels.nth(1), 'Detener aplicación');
  await expect(frame.getByRole('heading')).toHaveText('Segundo cambio');
  await panels.nth(1).getByRole('button', { name:'Reanudar aplicación' }).click();
  await expect(panels.nth(1).frameLocator('iframe:not([data-preparing])').getByRole('heading')).toHaveText('Medidor 2');
  await panels.first().frameLocator('iframe:not([data-preparing])').locator('body').evaluate(() => location.replace('about:blank'));
  await expect(panels.first().getByRole('alert')).toContainText('navegó');
  await expect(panels.first().locator('iframe')).toHaveCount(0);
  await page.route('**/application-engine/v1/esbuild.wasm', () => { /* Exercise an interrupted download. */ });
  const loading = page.waitForRequest('**/application-engine/v1/esbuild.wasm');
  await last.getByRole('button', { name:'Reanudar aplicación' }).click(); await loading;
  await expect(last.locator('.application-skeleton')).toBeVisible();
  await option(last, 'Detener aplicación'); await expect(last.getByRole('status')).toHaveCount(0);
  await last.getByRole('button', { name:'Reanudar aplicación' }).click();
  await expect(last.getByRole('alert')).toContainText('tiempo disponible', { timeout:30000 });
  await expect(last.locator('iframe')).toHaveCount(0);
  await page.unroute('**/application-engine/v1/esbuild.wasm');
  await last.getByRole('button', { name:'Reintentar' }).click();
  await expect(last.frameLocator('iframe:not([data-preparing])').getByRole('heading')).toHaveText('Medidor 4');
});

test('shadcn form controls keep their styles and keyboard behavior alongside a React-only version', async ({ page }) => {
  await registerTestAccount(page.request, account('Diseño'));
  const space = await post<{ id:string }>(page.request, '/api/workspaces', { name:'Cuestionarios' });
  const doc = await post<{ id:string; revision:string }>(page.request, '/api/documents', { workspaceId:space.id, title:'Formulario' });
  const endpoint = '/api/documents/' + doc.id + '/applications';
  const legacy: AppSource = { title:'Original', entry:'App.tsx', format:1, dependencies:APP_ENGINE.catalog, capabilities:[],
    files:[{ path:'App.tsx', content:'export default () => <p>React original</p>' }] };
  await post(page.request, endpoint, { action:'create', expectedRevision:doc.revision, operationId:randomUUID(), source:legacy });
  const content = `import {useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card, CardHeader, CardTitle, CardContent, CardFooter} from '@/components/ui/card';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Checkbox} from '@/components/ui/checkbox';
import {NativeSelect, NativeSelectOption} from '@/components/ui/native-select';
import {Textarea} from '@/components/ui/textarea';
import {Slider} from '@/components/ui/slider';
import {Badge} from '@/components/ui/badge';
import {Separator} from '@/components/ui/separator';
export default function Survey() {
  const [name,setName]=useState(''), [accepted,setAccepted]=useState(false), [score,setScore]=useState([1]);
  const [unit,setUnit]=useState('m'), [note,setNote]=useState(''), [summary,setSummary]=useState('');
  return <Card><CardHeader><CardTitle>Medición</CardTitle></CardHeader><CardContent>
    <Label htmlFor="name">Nombre</Label><Input id="name" value={name} onChange={e=>setName(e.target.value)} />
    <Label htmlFor="note">Nota</Label><Textarea id="note" value={note} onChange={e=>setNote(e.target.value)} />
    <NativeSelect aria-label="Unidad" value={unit} onChange={e=>setUnit(e.target.value)}><NativeSelectOption>m</NativeSelectOption><NativeSelectOption>cm</NativeSelectOption></NativeSelect>
    <Checkbox id="confirm" checked={accepted} onCheckedChange={v=>setAccepted(v===true)} /><Label htmlFor="confirm">Confirmar</Label>
    <Slider min={0} max={10} value={score} onValueChange={setScore} /><Separator />
    </CardContent><CardFooter><Button disabled={!accepted} onClick={()=>setSummary([name,note,score[0],unit].join(' '))}>Calcular</Button>
    <Badge><output>{summary}</output></Badge></CardFooter></Card>;
}`;
  const assets: string[] = [];
  page.on('request', req => { if (req.url().includes('/application-engine/')) assets.push(req.url()); });
  await page.goto(origin() + '/app?workspace=' + space.id + '&document=' + doc.id);
  const apps = page.getByRole('region', { name:'Aplicación de a·mate' });
  await expect(apps.first().frameLocator('iframe:not([data-preparing])').getByText('React original')).toBeVisible();
  expect(assets.some(path => path.includes('shadcn-v1'))).toBe(false);
  const current = await (await page.request.get(origin() + '/api/documents/' + doc.id)).json();
  await post(page.request, endpoint, { action:'create', expectedRevision:current.revision, operationId:randomUUID(),
    source:{ ...legacy, title:'Encuesta', dependencies:APP_UI_CATALOG, files:[{ path:'App.tsx', content }] } });
  await apps.last().getByRole('button', { name:'Editar', exact:true }).click();
  const app = apps.last().frameLocator('iframe:not([data-preparing])');
  await app.getByLabel('Nombre').fill('Ana'); await app.getByLabel('Nota').fill('mesa');
  await app.getByLabel('Unidad').selectOption('cm');
  await expect(app.getByRole('button', { name:'Calcular' })).toBeDisabled();
  await app.getByRole('checkbox', { name:'Confirmar' }).press('Space');
  await app.getByRole('slider').press('ArrowRight');
  await app.getByRole('button', { name:'Calcular' }).click();
  await expect(app.locator('output')).toHaveText('Ana mesa 2 cm');
  await expect(app.locator('[data-slot=separator]')).toHaveCSS('height','1px');
});

test('keeps the last working preview during another editor’s change and a failed compilation', async ({ page, browser }) => {
  await registerTestAccount(page.request, account('Primera editora'));
  const space = await post<{ id:string }>(page.request, '/api/workspaces', { name:'Revisión' });
  const doc = await post<{ id:string; revision:string }>(page.request, '/api/documents', { workspaceId:space.id, title:'Versiones' });
  const endpoint = '/api/documents/' + doc.id + '/applications';
  const saved = await post<AppReceipt>(page.request, endpoint, { action:'create', expectedRevision:doc.revision, operationId:randomUUID(), source:meter('Original') });
  const other = await browser.newContext();
  try {
    const member = account('Otro editor');
    await registerTestAccount(other.request, member);
    await joinTestWorkspace(page.request, other.request, space.id);
    await seedLegacyDocumentShare(doc.id, member.email, 'editor');
    await page.goto(origin() + '/app?workspace=' + space.id + '&document=' + doc.id);
    const panel = page.locator('.amate-application').first();
    await panel.getByRole('button', { name:'Editar', exact:true }).click();
    const frame = panel.frameLocator('iframe:not([data-preparing])');
    await frame.getByRole('button', { name:'Sumar 0' }).click();
    const original = await panel.locator('iframe').elementHandle();
    const invalid = await post<AppReceipt>(other.request, endpoint, { action:'update', applicationId:saved.applicationId,
      expectedDraft:saved.draftId, operationId:randomUUID(), source:{ ...meter('Pendiente'), files:[{ path:'App.tsx', content:'export default (' }] } });
    await expect(panel.getByText('Puedes seguir usando la última vista previa disponible.')).toBeVisible();
    await expect(panel.getByRole('button', { name:'Aplicar cambios' })).toHaveCount(0);
    await expect(frame.getByRole('button', { name:'Sumar 1' })).toBeVisible();
    expect(await panel.locator('iframe').evaluate((frame, old) => frame === old, original)).toBe(true);

    await post(other.request, endpoint, { action:'update', applicationId:saved.applicationId, expectedDraft:invalid.draftId,
      operationId:randomUUID(), source:meter('Corregido') });
    await expect(frame.getByRole('heading', { name:'Corregido' })).toBeVisible();
    // Editing another block keeps this app and its session in place.
    const current = await (await other.request.get(origin() + '/api/documents/' + doc.id)).json();
    await post(other.request, endpoint, { action:'create', expectedRevision:current.revision, operationId:randomUUID(), source:meter('Otra herramienta') });
    await expect(frame.getByRole('heading')).toHaveText('Corregido');
    await expect.poll(async () => (await post<{ number:number }>(page.request, endpoint, { action:'describe', applicationId:saved.applicationId })).number).toBe(3);
  } finally { await other.close(); }
});

const touchTest = test.extend({ hasTouch: true, viewport: { width: 390, height: 844 } });
touchTest('the three catalog patterns work at mobile width and follow the host appearance in place', async ({ page }) => {
  await registerTestAccount(page.request, account('Diseñadora'));
  const space = await post<{ id:string }>(page.request, '/api/workspaces', { name:'Herramientas' });
  const doc = await post<{ id:string; revision:string }>(page.request, '/api/documents', { workspaceId:space.id, title:'Ejemplos' });
  const endpoint = '/api/documents/' + doc.id + '/applications';
  let revision = doc.revision;
  for (const pattern of ['calculator','form','comparator'] as const) {
    const app = await post<AppReceipt>(page.request, endpoint, { action:'create', expectedRevision:revision, operationId:randomUUID(), source:applicationPattern(pattern, 'es') });
    revision = app.revision;
  }
  await page.emulateMedia({ colorScheme:'dark', reducedMotion:'reduce' });
  await page.goto(origin() + '/app?workspace=' + space.id + '&document=' + doc.id);
  const panels = page.getByRole('region', { name:'Aplicación de a·mate' });
  await panels.first().scrollIntoViewIfNeeded();
  const calc = panels.first().frameLocator('iframe:not([data-preparing])');
  await expect(calc.locator('html')).toHaveAttribute('data-theme','dark');
  await expect(calc.locator('html')).toHaveAttribute('data-reduced-motion','true');
  await calc.getByRole('slider', { name:'Usuarios de pago' }).press('ArrowRight');
  await expect(calc.getByLabel('Resultados')).toContainText('24,849');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; document.documentElement.lang = 'en'; });
  await expect(calc.locator('html')).toHaveAttribute('data-theme','light');
  await expect(calc.locator('body')).toHaveCSS('background-color','rgb(255, 255, 255)');
  await expect(calc.getByRole('slider', { name:'Paying users' })).toHaveAttribute('aria-valuenow', '251');
  await page.emulateMedia({ reducedMotion:'no-preference' });
  await expect(calc.locator('html')).toHaveAttribute('data-reduced-motion','false');
  const reset = calc.getByRole('button', { name:'Reset' });
  await reset.scrollIntoViewIfNeeded();
  await reset.tap();
  await expect(calc.getByRole('slider', { name:'Paying users' })).toHaveAttribute('aria-valuenow', '250');
  await page.evaluate(() => { document.documentElement.lang = 'es'; });
  await panels.nth(1).scrollIntoViewIfNeeded();
  const form = panels.nth(1).frameLocator('iframe:not([data-preparing])');
  await form.getByRole('button', { name:'Añadir participante' }).tap();
  await expect(form.getByRole('alert')).toContainText('correo válido');
  await form.getByLabel('Nombre completo').fill('Ana');
  await form.getByRole('textbox', { name:'Correo electrónico' }).fill('ana@example.test');
  await form.getByRole('button', { name:'Añadir participante' }).tap();
  await expect(form.getByRole('listitem')).toHaveText('Ana · ana@example.test');
  await form.getByLabel('Nombre completo').fill('Ana');
  await form.getByRole('textbox', { name:'Correo electrónico' }).fill('ana@example.test');
  await form.getByRole('textbox', { name:'Correo electrónico' }).press('Enter');
  await expect(form.getByRole('alert')).toContainText('ya está en la lista');
  await expect(form.getByRole('listitem')).toHaveCount(1);
  await panels.nth(2).scrollIntoViewIfNeeded();
  const compare = panels.nth(2).frameLocator('iframe:not([data-preparing])');
  await compare.getByLabel('Plan A', { exact:true }).fill('100');
  await expect(compare.getByLabel('Comparación de costos')).toContainText('228.00');
  await compare.getByLabel('Plan B', { exact:true }).fill('');
  await expect(compare.getByRole('alert')).toBeVisible();
  for (const frame of [calc, form, compare]) {
    expect(await frame.locator('html').evaluate(root => root.scrollWidth <= root.clientWidth)).toBe(true);
    const columns = frame.locator('.app-columns');
    expect(await columns.evaluate(node => getComputedStyle(node).gridTemplateColumns.split(' ').length)).toBe(1);
  }
  expect(await page.locator('html').evaluate(root => root.scrollWidth <= root.clientWidth)).toBe(true);
});

test('waits for rendered output and ignores a late source response after a newer save', async ({ page }) => {
  await registerTestAccount(page.request, account('Revisión de la vista previa'));
  const space = await post<{ id:string }>(page.request, '/api/workspaces', { name:'Borradores' });
  const doc = await post<{ id:string; revision:string }>(page.request, '/api/documents', { workspaceId:space.id, title:'Vista previa' });
  const endpoint = '/api/documents/' + doc.id + '/applications';
  const delayed: AppSource = { ...meter('Inicial'), files:[{ path:'App.tsx', content:
    "import {useState,useEffect} from 'react'; export default function App(){ const [visible,set]=useState(false); useEffect(()=>{const id=setTimeout(()=>set(true),1200);return ()=>clearTimeout(id)},[]);return visible ? <h2>Inicial</h2> : null; }" }] };
  let saved = await post<AppReceipt>(page.request, endpoint, { action:'create', expectedRevision:doc.revision, source:delayed, operationId:randomUUID() });
  await page.goto(origin() + '/app?workspace=' + space.id + '&document=' + doc.id);
  const panel = page.locator('.amate-application');
  const compiled = page.waitForResponse(response => response.url().endsWith(endpoint) && response.request().postDataJSON()?.action === 'report');
  await panel.getByRole('button', { name:'Editar', exact:true }).click(); await compiled;
  await expect(panel.getByText('Lista para probar.')).toHaveCount(0);
  await expect(panel.getByRole('button', { name:'Aplicar cambios' })).toHaveCount(0);
  await expect(panel.getByText('Lista para probar.')).toBeVisible();
  const frame = panel.frameLocator('iframe:not([data-preparing])');
  const update = async (title:string) => {
    saved = await post<AppReceipt>(page.request, endpoint, { action:'update', applicationId:saved.applicationId,
      expectedDraft:saved.draftId, source:meter(title), operationId:randomUUID() });
    await page.evaluate(() => window.dispatchEvent(new Event('amate-applications-changed')));
  };
  let captured!: () => void, release!: () => void;
  const pending = new Promise<void>(resolve => { captured = resolve; }), resume = new Promise<void>(resolve => { release = resolve; });
  let hold = true;
  await page.route('**' + endpoint, async route => {
    if (!hold || route.request().postDataJSON()?.action !== 'draft') return route.continue();
    hold = false;
    const response = await route.fetch(); captured(); await resume;
    await route.fulfill({ response }).catch(() => {});
  });
  try {
    await update('Intermedio'); await pending;
    await expect(frame.getByRole('heading')).toHaveText('Inicial');
    await update('Último');
    await expect(frame.getByRole('heading')).toHaveText('Último');
  } finally { release(); }
  await frame.getByRole('button', { name:'Sumar 0' }).click();
  await expect(frame.getByRole('button', { name:'Sumar 1' })).toBeVisible();
  await expect(panel.locator('iframe')).toHaveCount(1);
});

test('two members play alternating turns and run a private live poll in the same document', async ({ page, browser }) => {
  test.setTimeout(100000);
  await registerTestAccount(page.request, account('Facilitadora'));
  const space = await post<{ id: string }>(page.request, '/api/workspaces', { name: 'Actividades' });
  const doc = await post<{ id: string }>(page.request, '/api/documents', { workspaceId: space.id, title: 'Taller', markdown: 'Primera ronda' });
  const path = origin() + '/app?workspace=' + space.id + '&document=' + doc.id;
  const guest = await browser.newContext({ locale: 'es-ES', viewport: { width: 390, height: 844 } });
  try {
    await registerTestAccount(guest.request, account('Participante'));
    await joinTestWorkspace(page.request, guest.request, space.id);
    await page.goto(path);
    await expect(page.locator('.save-status')).toHaveText('Guardado');
    const content = page.getByLabel('Contenido del documento', { exact: true });
    await content.getByText('Primera ronda').click();
    await content.press('ControlOrMeta+End');
    await content.press('Enter');
    await page.keyboard.type('/aplic');
    await page.getByRole('option', { name: 'Aplicación de a·mate' }).click();
    const host = page.locator('.amate-application').first();
    await expect(page.locator('.save-status')).toHaveText('Guardado');
    await host.getByRole('button', { name: 'Duelo de estrellas' }).click();
    const join = (panel: Locator) => panel.getByRole('button', { name: 'Participar', exact: true });
    await expect(join(host)).toBeVisible();
    await expect(host.locator('iframe')).toHaveCount(0);
    await join(host).click();
    const frame = (panel: Locator) => panel.frameLocator('iframe:not([data-preparing])');
    const first = frame(host);
    await first.getByRole('button', { name: 'Ocupar lugar' }).click();
    await expect(first.getByText('Tu equipo · Sol')).toBeVisible();
    const other = await guest.newPage();
    await other.goto(path);
    const visitor = other.locator('.amate-application').first();
    await join(visitor).click();
    const second = frame(visitor);
    await second.getByRole('button', { name: 'Ocupar lugar' }).click();
    await expect(first.getByText('Tu turno')).toBeVisible();
    await expect(second.getByRole('button', { name: 'Recoger 2' })).toBeDisabled();
    await first.getByRole('button', { name: 'Recoger 3' }).click();
    await expect(second.getByText('Tu turno')).toBeVisible();
    await second.getByRole('button', { name: 'Recoger 2' }).click();
    await expect(first.getByText('10', { exact: true })).toBeVisible();
    await other.reload();
    await join(visitor).click();
    await expect(second.getByText('10', { exact: true })).toBeVisible();
    await expect(second.getByText('Tu equipo · Luna')).toBeVisible();
    expect(await second.locator('html').evaluate(root => root.scrollWidth <= root.clientWidth)).toBe(true);
    const endpoint = '/api/documents/' + doc.id;
    const { revision } = await (await page.request.get(origin() + endpoint)).json();
    await post(page.request, endpoint + '/applications', { action: 'create', expectedRevision: revision, operationId: randomUUID(), source: applicationPattern('poll', 'es') });
    const projection = page.locator('.amate-application').nth(1), ballot = other.locator('.amate-application').nth(1);
    await page.bringToFront();
    await join(projection).scrollIntoViewIfNeeded();
    await join(projection).click();
    await expect(frame(projection).getByText('0', { exact: true }).first()).toBeVisible();
    await other.bringToFront();
    await join(ballot).click();
    await expect(frame(ballot).getByText('Esperando tu respuesta')).toBeVisible();
    await ballot.scrollIntoViewIfNeeded();
    await frame(ballot).getByRole('button', { name: 'Otro ejemplo' }).click();
    await expect(frame(ballot).getByText('Respuesta registrada')).toBeVisible();
    await expect(frame(ballot).getByRole('button', { name: 'Nueva ronda' })).toHaveCount(0);
    await expect(frame(projection).getByLabel('Resultados en vivo').getByText('1', { exact: true })).toHaveCount(2);
    await page.bringToFront();
    await projection.scrollIntoViewIfNeeded();
    await frame(projection).getByRole('button', { name: 'Nueva ronda' }).click();
    await expect(frame(ballot).getByText('Ronda 2')).toBeVisible();
    await expect(frame(ballot).getByRole('button', { name: 'Otro ejemplo' })).toBeEnabled();
    await expect(first.getByText('10', { exact: true })).toBeVisible();
    await host.scrollIntoViewIfNeeded();
    await host.getByRole('button', { name: 'Más opciones' }).press('Enter');
    await page.getByRole('menuitem', { name: 'Detener aplicación', exact: true }).press('Enter');
    await expect(join(host)).toBeVisible();
    await expect(host.locator('iframe')).toHaveCount(0);
  } finally { await guest.close(); }
});
