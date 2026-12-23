import { observeChimes } from '../support/notification-audio';
import { randomUUID } from 'node:crypto';
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { registerTestAccount, acceptTestInvitation } from '../support/email-accounts';
import { conversationOption } from '../support/chat-controls';

const origin = process.env.WEB_URL!;
async function api<T>(req: APIRequestContext, path: string, data?: unknown): Promise<T> {
  const result = await req.fetch(origin + path, data === undefined ? {} : { method: 'POST', headers: { Origin: origin }, data });
  expect(result.ok(), await result.text()).toBeTruthy();
  return result.json();
}
const person = (name: string) => ({ name, email: randomUUID() + '@example.test', password: randomUUID() + 'aB!' });
async function receive(page: Page) {
  await page.getByRole('button', { name: /Abrir Ambar \(.*mensajes? sin leer/ }).click({ timeout: 25000 });
  await expect(page.getByRole('textbox', { name: 'Mensaje para Ambar' })).toBeVisible();
  await conversationOption(page, 'Mensajes del espacio');
}
test('offline review, requested changes, exact publication and private replies in Amber', async ({ page: ana, browser }, info) => {
  test.setTimeout(150000);
  const brunoAccount = person('Bruno');
  await ana.context().setExtraHTTPHeaders({ 'X-Forwarded-For': '192.0.2.221' });
  const ctx = await browser.newContext({ locale: 'es-ES', extraHTTPHeaders: { 'X-Forwarded-For': '192.0.2.222' } });
  try {
    await registerTestAccount(ana.request, person('Ana'));
    await registerTestAccount(ctx.request, brunoAccount);
    const w = await api<{ id: string }>(ana.request, '/api/workspaces', { name: 'Estimaciones' });
    const doc = await api<{ id: string }>(ana.request, '/api/documents', { workspaceId: w.id, title: 'Presupuesto compartido', markdown: '# Soporte\n\nBase vigente.' });
    await api(ana.request, '/api/workspaces/' + w.id + '/invitations', { email: brunoAccount.email, role: 'editor' });
    await acceptTestInvitation(ctx.request, brunoAccount.email);
    const location = origin + '/app?workspace=' + w.id + '&document=' + doc.id;
    await ana.goto(location);
    let bruno = await ctx.newPage();
    const ready = bruno.waitForResponse(r => r.url().includes('/scriba/exchanges?enroll') && r.ok());
    await bruno.goto(location); await ready; await bruno.close();
    await ana.getByRole('button', { name: 'Abrir Ambar', exact: true }).click();
    await ana.getByRole('textbox', { name: 'Mensaje para Ambar' }).fill('Prepara una propuesta para Bruno para su aprobación');
    await ana.getByRole('button', { name: 'Enviar mensaje', exact: true }).click();
    await expect(ana.getByLabel('Destinatario')).toHaveValue(/.+/);
    await ana.getByLabel('Resumen del cambio').fill('Separar el soporte de los costos únicos.');
    await ana.getByLabel('Después', { exact: true }).fill('# Soporte\n\nEstimación preliminar.');
    await ana.getByRole('button', { name: 'Enviar propuesta' }).click();
    await expect(ana.locator('.exchange-event').getByText('Separar el soporte de los costos únicos.')).toBeVisible();
    expect((await api<{ markdown: string }>(ana.request, '/api/documents/' + doc.id)).markdown).toContain('Base vigente.');
    await ana.locator('.scriba-heading').getByRole('button', { name: 'Cerrar' }).click();
    bruno = await ctx.newPage(); await bruno.goto(location);
    await bruno.getByRole('button', { name: /Abrir Ambar \(.*mensajes? sin leer/ }).click({ timeout: 25000 });
    await expect(bruno.locator('.scriba-review-notice')).toContainText('Pendiente de aprobación');
    await bruno.getByRole('button', { name: 'Revisar propuesta' }).click();
    await expect(bruno.locator('.exchange-context')).toContainText('Cambios propuestos');
    await bruno.getByText('Ver cambios', { exact: true }).click();
    await expect(bruno.getByText('Estimación preliminar.', { exact: false }).last()).toBeVisible();
    await bruno.getByRole('dialog', { name: 'Ambar', exact: true }).screenshot({ path: info.outputPath('06-aprobacion-pendiente.png') });
    await bruno.getByLabel('Respuesta o motivo').fill('Dile a Ana que detalle las horas de soporte.');
    await bruno.getByRole('button', { name: 'Responder', exact: true }).click();
    await expect(bruno.locator('.exchange-event').getByText('Dile a Ana que detalle las horas de soporte.')).toBeVisible();
    await bruno.locator('.scriba-heading').getByRole('button', { name: 'Cerrar' }).click();
    await receive(ana);
    await expect(ana.locator('.exchange-event').getByText('Dile a Ana que detalle las horas de soporte.')).toBeVisible();
    await ana.getByRole('button', { name: 'Preparar nueva versión' }).click();
    await ana.getByLabel('Después', { exact: true }).fill('# Soporte\n\nSoporte mensual de 8 horas.');
    await ana.getByRole('button', { name: 'Enviar propuesta' }).click();
    await expect(ana.locator('.exchange-event')).toHaveCount(3);
    await ana.close();
    await receive(bruno);
    await bruno.getByRole('button', { name: 'Aprobar y publicar' }).click();
    await expect(bruno.locator('.exchange-context')).toContainText('Cambios aplicados');
    const result = await api<{ markdown: string }>(ctx.request, '/api/documents/' + doc.id);
    expect(result.markdown).toContain('Soporte mensual de 8 horas.');
    await expect(bruno.getByRole('button', { name: 'Aprobar y publicar' })).toHaveCount(0);
  } finally { await ctx.close(); }
});

test('delivers a queued greeting to every member and fulfills an action using the recipient’s read-only draft', async ({ page: ana, browser }) => {
  test.setTimeout(105000);
  const b = await browser.newContext({ locale: 'es-ES', extraHTTPHeaders: { 'X-Forwarded-For': '192.0.2.224' } });
  const c = await browser.newContext({ locale: 'es-ES', extraHTTPHeaders: { 'X-Forwarded-For': '192.0.2.225' } });
  await ana.context().setExtraHTTPHeaders({ 'X-Forwarded-For': '192.0.2.223' });
  try {
    await registerTestAccount(ana.request, person('Ana'));
    const w = await api<{id: string}>(ana.request, '/api/workspaces', { name: 'Equipo' });
    const doc = await api<{id: string}>(ana.request, '/api/documents', { workspaceId: w.id, title: 'Estimación', markdown: '# Costos\n\nPor estimar.' });
    for (const [context, name] of [[b,'Bruno'], [c,'Celia']] as const) {
      const account = person(name);
      await registerTestAccount(context.request, account);
      await api(ana.request, '/api/workspaces/' + w.id + '/invitations', { email: account.email, role: 'editor' });
      await acceptTestInvitation(context.request, account.email);
    }
    const url = origin + '/app?workspace=' + w.id + '&document=' + doc.id;
    const celia = await c.newPage(), bruno = await b.newPage();
    const chimes = await observeChimes(celia);
    const wire: string[] = [];
    ana.on('request', r => { if (r.method() === 'POST' && r.url().endsWith('/exchanges')) wire.push(r.postData()!); });
    await Promise.all([celia.goto(url), ana.goto(url)]);
    await celia.getByRole('button', { name: 'Abrir Ambar', exact: true }).click();
    await celia.locator('.scriba-heading').getByRole('button', { name: 'Cerrar' }).click();
    await ana.getByRole('button', { name: 'Abrir Ambar', exact: true }).click();
    await ana.getByLabel('Mensaje para Ambar').fill('Saluda al equipo');
    await Promise.all([
      expect(celia.locator('.scriba-trigger .exchange-arrival')).toHaveText('Mensaje de Ana', { timeout:25000 }),
      ana.getByRole('button', { name: 'Enviar mensaje', exact: true }).click(),
    ]);
    await expect(ana.getByRole('article').filter({ hasText: 'Bruno' }).getByRole('status')).toContainText('Pendiente de entrega segura');
    const unread = celia.getByRole('button', { name: 'Abrir Ambar (1 mensaje sin leer)' });
    await expect(unread).toBeVisible({ timeout:25000 });
    await expect.poll(chimes).toBe(1);
    await receive(celia);
    await expect(celia.locator('.exchange-event p')).toHaveText('¡Hola!');
    await celia.getByRole('button', { name:'Silenciar avisos' }).click();
    await expect(celia.getByRole('button', { name:'Activar sonido' })).toBeVisible();
    await bruno.goto(url);
    await receive(bruno);
    await expect(bruno.locator('.exchange-event p')).toHaveText('¡Hola!');
    expect(wire.length).toBeGreaterThanOrEqual(2);
    expect(wire.join('')).not.toContain('¡Hola!');
    await bruno.locator('.scriba-heading').getByRole('button', { name: 'Cerrar' }).click();
    await conversationOption(ana, 'Volver a mi conversación');
    await ana.getByLabel('Mensaje para Ambar').fill('Dile a Bruno que revise este documento y mejore las estimaciones');
    await ana.getByRole('button', { name: 'Enviar mensaje', exact: true }).click();
    await expect(bruno.getByRole('button', { name: /Abrir Ambar \(1 mensaje sin leer/ })).toBeVisible({ timeout: 25_000 });
    await bruno.getByRole('button', { name: 'Notificaciones', exact: true }).click();
    const notifications = bruno.getByRole('dialog', { name: 'Notificaciones' });
    await expect(notifications.getByRole('tab', { name: 'Para mí' })).toHaveAttribute('aria-selected', 'true');
    await expect(notifications).toContainText('Ana te envió una petición');
    await expect(notifications).toContainText('revise este documento y mejore las estimaciones');
    await expect(notifications.getByText('Tarea pendiente', { exact: true })).toHaveCount(0);
    await notifications.getByRole('tab', { name: 'Mis agentes' }).click();
    await expect(notifications).toContainText('Sin notificaciones para tus agentes');
    await notifications.getByRole('tab', { name: 'Para mí' }).click();
    await notifications.getByRole('link', { name: 'Ver petición' }).click();
    await expect(bruno.locator('.exchange-event p')).toHaveText('revise este documento y mejore las estimaciones');
    const model = 'amate:draft-test', endpoint = origin + '/api/workspaces/' + w.id + '/scriba';
    expect((await b.request.patch(endpoint + '?personal', { headers: { Origin: origin }, data: { revision: 0, mode: 'ollama', model } })).ok()).toBeTruthy();
    let inference = 0;
    await bruno.route('http://127.0.0.1:11434/**', async route => {
      const headers = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Allow-Private-Network': 'true' };
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      if (route.request().url().endsWith('/api/show')) return route.fulfill({ headers, json: { capabilities: ['tools'] } });
      const prompt = route.request().postDataJSON();
      expect(prompt.tools ?? []).toHaveLength(0);
      expect(JSON.stringify(prompt.messages)).toContain('Por estimar.');
      inference++;
      const content = inference === 1 ? '# Costos\n\nPor estimar.' : '# Costos\n\nHoras pendientes de cotizar.';
      return route.fulfill({ headers, json: { choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }] } });
    });
    await bruno.getByRole('button', { name: 'Preparar la mejora' }).click();
    const prepare = bruno.getByRole('button', { name: 'Preparar borrador con mi Ambar' });
    await prepare.click();
    await expect(bruno.getByRole('alert').filter({ hasText: 'Ambar devolvió el mismo texto.' })).toBeVisible();
    await expect(bruno.getByRole('button', { name: 'Aplicar mi mejora' })).toBeDisabled();
    await prepare.click();
    await expect(bruno.getByLabel('Después', { exact: true })).toHaveValue(/Horas pendientes de cotizar/);
    expect(inference).toBe(2);
    expect((await api<{markdown:string}>(b.request,'/api/documents/' + doc.id)).markdown).toContain('Por estimar.');
    await bruno.getByRole('button', { name: 'Aplicar mi mejora' }).click();
    await expect(bruno.locator('.exchange-context')).toContainText('Cambios aplicados');
    expect((await api<{markdown:string}>(b.request,'/api/documents/' + doc.id)).markdown).toContain('Horas pendientes de cotizar.');
    expect(JSON.stringify(await api(b.request, '/api/workspaces/' + w.id + '/scriba?conversations'))).not.toContain('Horas pendientes de cotizar.');
    expect(wire.join('')).not.toContain('mejore las estimaciones');
  } finally { await b.close(); await c.close(); }
});

test('new browsers receive future messages and a member can unlink their previous browser', async ({ page: ana, browser }) => {
  test.setTimeout(85000);
  const first = await browser.newContext({ locale:'es-ES', extraHTTPHeaders:{ 'X-Forwarded-For':'192.0.2.227' } });
  const fresh = await browser.newContext({ locale:'es-ES', extraHTTPHeaders:{ 'X-Forwarded-For':'192.0.2.228' } });
  await ana.context().setExtraHTTPHeaders({ 'X-Forwarded-For':'192.0.2.226' });
  try {
    const account = person('Bruno');
    await registerTestAccount(ana.request, person('Ana'));
    await registerTestAccount(first.request, account);
    const w = await api<{id:string}>(ana.request, '/api/workspaces', { name:'Dispositivos' });
    await api(ana.request, '/api/workspaces/' + w.id + '/invitations', { email:account.email, role:'editor' });
    await acceptTestInvitation(first.request, account.email);
    const url = origin + '/app?workspace=' + w.id;
    const previous = await first.newPage();
    const linked = previous.waitForResponse(r => r.url().includes('/scriba/exchanges?enroll') && r.ok());
    await Promise.all([ana.goto(url), previous.goto(url), linked]);
    await ana.getByRole('button', { name:'Abrir Ambar', exact:true }).click();
    await ana.getByLabel('Mensaje para Ambar').fill('Dile a Bruno que llegó el primer informe');
    await ana.getByRole('button', { name:'Enviar mensaje', exact:true }).click();
    const previousBadge = previous.getByRole('button', { name:'Abrir Ambar (1 mensaje sin leer)' });
    await expect(previousBadge).toBeVisible({timeout:25000});
    await api(fresh.request, '/api/auth/sign-in/email', { email:account.email, password:account.password });
    const next = await fresh.newPage();
    const newKeys = next.waitForResponse(r => r.url().includes('/scriba/exchanges?enroll') && r.ok());
    const newSummary = next.waitForResponse(r => r.url().includes('/exchanges?summary&forDevice=') && r.ok());
    await next.goto(url); await newKeys;
    const info = await newSummary;
    expect(await info.json()).toMatchObject({ unread:0, incoming:0 });
    expect((await ana.request.get(info.url())).status()).toBe(404);
    await next.getByRole('button', { name:'Abrir Ambar', exact:true }).click();
    await conversationOption(next, 'Mensajes del espacio');
    await next.getByRole('button', { name:/Ana.*Mensaje/ }).click();
    await expect(next.locator('.exchange-event')).toContainText('Este mensaje está disponible en el dispositivo que lo recibió.');
    await receive(previous);
    await expect(previous.locator('.exchange-event p')).toHaveText('llegó el primer informe');
    await next.getByRole('button', { name:'Dispositivos vinculados' }).click();
    await next.getByRole('button', { name:'Desvincular', exact:true }).click();
    await expect(next.getByRole('button', { name:'Desvincular', exact:true })).toHaveCount(0);
    expect((await first.request.get(origin + '/api/workspaces/' + w.id + '/scriba/exchanges?summary')).status()).toBe(403);
    await next.locator('.scriba-heading').getByRole('button', { name: 'Cerrar' }).click();
    await conversationOption(ana, 'Volver a mi conversación');
    await ana.getByLabel('Mensaje para Ambar').fill('Dile a Bruno que llegó el segundo informe');
    await ana.getByRole('button', { name:'Enviar mensaje', exact:true }).click();
    await receive(next);
    await expect(next.locator('.exchange-event p')).toHaveText('llegó el segundo informe');
  } finally { await first.close(); await fresh.close(); }
});
