import { chooseSelect } from "../support/select-choice";
import { observeChimes } from '../support/notification-audio';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { Client } from 'pg';
import { conversationOption, viewActivity } from '../support/chat-controls';
import { acceptTestInvitation, joinTestWorkspace, registerTestAccount, seedLegacyDocumentShare } from '../support/email-accounts';
import type { ScribaTurn } from '../../apps/web/src/lib/scriba/activity';
import type { InterfaceControl } from '../../apps/web/src/lib/scriba/interface-protocol';

// The readiness checks hold workspace and conversation requests at the browser boundary.
test.use({ serviceWorkers: 'block' });

const origin = new URL(process.env.WEB_URL!).origin;
const headers = { Origin: origin };
const identity = () => ({
  name: 'Amber QA',
  email: 'scriba-' + randomUUID() + '@example.test',
  password: 'Amber-' + randomUUID(),
});
async function workspace(request: APIRequestContext) {
  await registerTestAccount(request, identity());
  const result = await request.post(origin + '/api/workspaces', {
    headers: { ...headers, 'Accept-Language': 'es' },
    data: { name: 'Mesa de atención' },
  });
  expect(result.ok(), await result.text()).toBeTruthy();
  return (await result.json()).id as string;
}
async function ask(page: Page, text: string, timeout = 195000) {
  const panel = page.getByRole('dialog', { name: 'Ambar', exact: true });
  await panel.getByRole('textbox').fill(text);
  const sent = page.waitForResponse(response => response.url().endsWith('/scriba') && response.request().method() === 'POST');
  await panel.getByRole('button', { name: 'Enviar mensaje' }).click();
  const response = await sent;
  expect(response.ok()).toBeTruthy();
  const { requestId } = response.request().postDataJSON();
  const stored = async () => {
    const rows = await (await page.request.get(response.url())).json() as (ScribaTurn & { answer: string })[];
    return rows.find(turn => turn.requestId === requestId);
  };
  await expect.poll(async () => ['done','failed'].includes((await stored())?.state ?? ''), { timeout }).toBe(true);
  const turn = (await stored())!;
  expect(turn.state).toBe('done');
  await expect(panel.locator('.scriba-reply').last()).not.toContainText('Ambar está trabajando');
  expect(turn.answer.length).toBeGreaterThan(5);
  return turn;
}

test('open usage meters refresh after Amber replies without reloading settings', async ({ page }) => {
  const w = await workspace(page.request);
  const api = origin + '/api/workspaces/' + w + '/scriba';
  expect((await page.request.patch(api + '?personal', {
    headers, data: { revision: 0, mode: 'ollama', model: 'amate:usage-test' },
  })).ok()).toBeTruthy();
  const connection = new URL(process.env.DATABASE_URL!);
  expect(['localhost', '127.0.0.1']).toContain(connection.hostname);
  expect(connection.pathname).toBe('/amate_e2e');
  const db = new Client({ connectionString: connection.toString() });
  await db.connect();
  try {
    await page.route('http://127.0.0.1:11434/**', async route => {
      const cors = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Allow-Private-Network': 'true' };
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      if (route.request().url().endsWith('/api/show')) return route.fulfill({ headers: cors, json: { capabilities: ['tools'] } });
      // Another member used the shared allowance while this local chat was open.
      await db.query('insert into amber_steps (id,workspace_id,reserved_micros,reserved_tokens,charge_micros,tokens) values ($1,$2,131072,5000,131,1200)', [randomUUID(), w]);
      await route.fulfill({ headers: cors, json: { choices: [{
        index: 0, message: { role: 'assistant', content: 'La consulta terminó.' }, finish_reason: 'stop',
      }] } });
    });
    let used = 0;
    for (const tab of ['scriba', 'plan']) {
      await page.goto(origin + '/app?view=settings&workspace=' + w + '&tab=' + tab);
      if (tab === 'plan') await page.getByRole('button', { name: 'Consumo del espacio' }).click();
      const meter = tab === 'plan' ? page.getByRole('article', { name: 'Tokens semanales de Amber' }).getByRole('meter')
        : page.getByRole('meter', { name: 'Tokens semanales de Amber' });
      await expect(meter).toHaveJSProperty('value', used);
      await page.getByRole('button', { name: 'Abrir Ambar', exact: true }).click();
      await ask(page, 'Responde con una frase breve.');
      used += 1200;
      await expect(meter).toHaveJSProperty('value', used);
    }
  } finally {
    await db.end();
  }
});

test('the send button stops an active Amber response and allows another message', async ({ page }) => {
  const w = await workspace(page.request);
  const api = origin + '/api/workspaces/' + w + '/scriba';
  expect((await page.request.patch(api + '?personal', {
    headers, data: { revision: 0, mode: 'ollama', model: 'amate:stop-test' },
  })).ok()).toBeTruthy();
  let hold = true;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const completion = 'http://127.0.0.1:11434/v1/chat/completions';
  await page.route('http://127.0.0.1:11434/**', async route => {
    const cors = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Allow-Private-Network': 'true' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (route.request().url().endsWith('/api/show')) return route.fulfill({ headers: cors, json: { capabilities: ['tools'] } });
    if (hold) {
      await held;
      return route.abort().catch(() => {});
    }
    return route.fulfill({ headers: cors, json: { choices: [{
      index: 0, message: { role: 'assistant', content: 'La segunda consulta sí terminó.' }, finish_reason: 'stop',
    }] } });
  });
  try {
    await page.goto(origin + '/app?workspace=' + w + '&view=all');
    await page.getByRole('button', { name: 'Abrir Ambar', exact: true }).click();
    const chat = page.getByRole('dialog', { name: 'Ambar', exact: true });
    const started = page.waitForRequest(request => request.url() === completion && request.method() === 'POST');
    await chat.getByRole('textbox').fill('Dame una respuesta breve.');
    await chat.getByRole('button', { name: 'Enviar mensaje' }).click();
    await started;

    const stop = chat.getByRole('button', { name: 'Detener respuesta', exact: true });
    await expect(stop).toBeEnabled();
    await expect(stop.locator('svg.lucide-square')).toBeVisible();
    await chat.getByRole('button', { name: 'Cerrar', exact: true }).click();
    await page.getByRole('button', { name: 'Abrir Ambar', exact: true }).click();
    await expect(stop).toBeEnabled();
    const stopped = page.waitForResponse(response => response.url() === api + '?stop');
    await stop.click();
    expect(await (await stopped).json()).toEqual({ stopping: true });
    await expect(chat.locator('.scriba-incomplete')).toHaveText('Respuesta detenida.');
    const history = await (await page.request.get(api)).json() as ScribaTurn[];
    expect(history.at(-1)).toMatchObject({ state: 'failed', stopRequested: true });

    hold = false;
    release();
    await ask(page, 'Ahora dame otra respuesta breve.');
  } finally {
    release();
  }
});

for (const screen of ['desktop', 'mobile']) {
  test(`Amber operates the visible document tree and search on ${screen}`, async ({ page }) => {
    test.setTimeout(150_000);
    const mobile = screen === 'mobile';
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    const w = await workspace(page.request);
    async function create(title: string, kind: 'folder' | 'page', parentId?: string) {
      const response = await page.request.post(origin + '/api/documents', { headers, data: { workspaceId: w, title, kind, parentId } });
      expect(response.ok(), await response.text()).toBeTruthy();
      return (await response.json()).id as string;
    }
    const folder = await create('Junta semanal', 'folder');
    const child = await create('Acta Aurora', 'page', folder);
    const target = await create('Registro Boreal', 'page');
    const model = 'ambar-interface-test';
    const api = origin + '/api/workspaces/' + w + '/scriba';
    expect((await page.request.patch(api + '?personal', { headers, data: { revision: 0, mode: 'ollama', model } })).ok()).toBeTruthy();
    const actions: { kind: InterfaceControl['kind']; id?: string; value?: string }[] = [
      { kind: 'expand', id: folder }, { kind: 'page', id: child }, { kind: 'search' },
      { kind: 'close-search' }, { kind: 'search' }, { kind: 'search-field', value: 'Registro Boreal' }, { kind: 'result', id: target },
    ];
    if (mobile) {
      actions.unshift({ kind: 'navigation' });
      actions.splice(3, 0, { kind: 'navigation' });
    }
    const call = (name: string, input: object) => ({ role: 'assistant', tool_calls: [
      { id: randomUUID(), type: 'function', function: { name, arguments: JSON.stringify(input) } },
    ] });
    let index = 0, inspect = true;
    await page.route('http://127.0.0.1:11434/**', async route => {
      const cors = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Allow-Private-Network': 'true' };
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      if (route.request().url().endsWith('/api/show')) return route.fulfill({ headers: cors, json: { capabilities: ['tools'] } });
      const { messages, tools } = route.request().postDataJSON();
      const last = messages.findLast((m: { role: string }) => m.role === 'tool');
      const names = tools.map((t: { function: { name: string } }) => t.function.name);
      expect(names).toEqual(last ? expect.arrayContaining(['inspect_interface', 'press_interface', 'fill_search']) : ['inspect_interface']);
      const result = last ? JSON.parse(last.content) : undefined;
      let message;
      if (inspect) {
        if (index) expect(result).toMatchObject({ applied: true, control: { kind: actions[index - 1].kind } });
        if (index && actions[index - 1].kind === 'page') await expect(page).toHaveURL(new RegExp('document=' + child));
        message = index === actions.length ? { role: 'assistant', content: 'Abrí Registro Boreal.' } : call('inspect_interface', { text: '' });
        inspect = false;
      } else {
        const { kind, id, value } = actions[index];
        const controls: InterfaceControl[] = result.controls;
        if (kind === 'expand') expect(controls.map(c => c.documentId)).not.toContain(child);
        if (kind === 'navigation') expect(controls.some(c => c.kind === 'folder')).toBe(false);
        if (kind === 'search-field') expect(controls.some(c => c.kind === 'page')).toBe(false);
        if (kind === 'result' && result.searching) message = call('inspect_interface', { text: 'Boreal' });
        else {
          const control = controls.find(c => c.kind === kind && c.documentId === id);
          expect(control, JSON.stringify(controls)).toBeDefined();
          message = value === undefined ? call('press_interface', { ref: control!.ref }) : call('fill_search', { ref: control!.ref, text: value });
          index++;
          inspect = true;
        }
      }
      return route.fulfill({ headers: cors, json: { choices: [{ index: 0, message, finish_reason: 'tool_calls' in message ? 'tool_calls' : 'stop' }] } });
    });
    await page.goto(origin + '/app?workspace=' + w + '&view=all');
    await expect(page.getByRole('button', { name: mobile ? 'Abrir navegación' : 'Expandir Junta semanal' })).toBeVisible();
    await page.getByRole('button', { name: 'Abrir Ambar' }).click();
    if (mobile) {
      const composer = page.getByRole('dialog', { name: 'Ambar', exact: true }).locator('.scriba-compose form');
      await expect(composer.getByRole('textbox')).toBeInViewport({ ratio: 1 });
      await expect(composer.getByRole('button', { name: 'Enviar mensaje' })).toBeInViewport({ ratio: 1 });
      expect(await composer.evaluate(form => window.innerHeight - form.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(28);
    }
    await ask(page, 'Expande Junta semanal, abre Acta Aurora y luego busca Registro Boreal en la interfaz y ábrelo.');
    await expect(page).toHaveURL(new RegExp('document=' + target));
    const chat = page.getByRole('dialog', { name: 'Ambar', exact: true });
    const activity = await viewActivity(page, chat.locator('.scriba-reply').last());
    await expect(activity.getByText('Pulsar un control de a·mate')).toHaveCount(actions.filter(action => action.kind !== 'search-field').length);
    await expect(activity.getByText('Escribir en el buscador')).toBeVisible();
  });
}

test('Amber requires a workspace membership, including direct API requests', async ({ page, browser }) => {
  const w = await workspace(page.request);
  const api = origin + '/api/workspaces/' + w + '/scriba';
  await page.goto(origin + '/app?workspace=' + w);
  await page.getByRole('button', { name: 'Abrir Ambar' }).click();
  await expect(page.getByRole('dialog', { name: 'Ambar', exact: true })).toBeVisible();
  const visitor = await browser.newContext({ locale: 'es-ES' });
  try {
    expect((await visitor.request.get(api)).status()).toBe(401);
    expect((await visitor.request.get(api + '?sessions')).status()).toBe(401);
    expect(
      (await visitor.request.post(api, { headers, data: { requestId: randomUUID(), question: 'hola' } })).status(),
    ).toBe(401);
    const publicPage = await visitor.newPage();
    await publicPage.goto(origin + '/help/' + w);
    await expect(publicPage.getByRole('button', { name: 'Abrir Ambar' })).toHaveCount(0);
    const person = identity();
    await registerTestAccount(visitor.request, person);
    const doc = await page.request.post(origin + '/api/documents', {
      headers,
      data: { workspaceId: w, title: 'Compartido' },
    });
    const id = (await doc.json()).id;
    await seedLegacyDocumentShare(id, person.email, 'viewer');
    await publicPage.goto(origin + '/app?workspace=' + w + '&document=' + id);
    await expect(publicPage.locator('.workspace-header')).toBeVisible();
    await expect(publicPage.getByRole('button', { name: 'Abrir Ambar' })).toHaveCount(0);
    expect((await visitor.request.get(api)).status()).toBe(404);
    expect((await visitor.request.get(api + '?sessions')).status()).toBe(404);
    expect(
      (await visitor.request.post(api, { headers, data: { requestId: randomUUID(), question: 'hola' } })).status(),
    ).toBe(404);
    const invitation = await page.request.post(origin + '/api/workspaces/' + w + '/members', {
      headers,
      data: { email: person.email, role: 'viewer' },
    });
    expect(invitation.ok()).toBeTruthy();
    await acceptTestInvitation(visitor.request, person.email);
    expect((await visitor.request.get(api)).ok()).toBeTruthy();
    expect((await visitor.request.patch(api, { headers, data: { model: 'x/y' } })).status()).toBe(403);
    expect(
      (await page.request.post(api, { headers: { Origin: 'https://other.example' }, data: {} })).status(),
    ).toBe(403);
  } finally {
    await visitor.close();
  }
});

test('five recent sessions lead to the full, paginated history and an older session can be reopened and renamed', async ({ page }) => {
  test.setTimeout(120000);
  const w = await workspace(page.request), api = origin + '/api/workspaces/' + w + '/scriba';
  const preference = await page.request.patch(api + '?personal', { headers, data: { revision:0, mode:'ollama', model:'sesiones:local' } });
  expect(preference.ok()).toBeTruthy();
  // An explicit personal memory turn completes without invoking the model. Use normal persisted turns.
  const questions = Array.from({length:21}, (_, i) => 'Recuerda que prefiero el formato de revisión ' + String(i + 1).padStart(2,'0') + '.');
  for (const [i, question] of questions.entries()) {
    const response = await page.request.post(api, { headers:{ ...headers, Accept:'application/x-ndjson' },
      data:{ requestId:randomUUID(), conversationId:i === 0 ? 'default' : randomUUID(), question } });
    expect(response.ok()).toBeTruthy();
    const last = (await response.text()).trim().split('\n').at(-1)!;
    expect(JSON.parse(last)).toMatchObject({ type:'done', turn:{ state:'done' } });
  }
  await page.goto(origin + '/app?workspace=' + w);
  await page.getByRole('button', { name:'Abrir Ambar', exact:true }).click();
  const chat = page.getByRole('dialog', { name:'Ambar', exact:true });
  const history = chat.getByRole('button', { name:'Opciones de conversación' });
  const previous = chat.getByRole('button', { name: 'Volver al último chat' });
  await expect(previous).toBeVisible();
  await expect(chat.locator('.scriba-question')).toHaveCount(0);
  await previous.click();
  await expect(chat.locator('.scriba-question')).toContainText(questions.at(-1)!);
  await chat.getByRole('button', { name: 'Cerrar', exact: true }).click();
  await page.getByRole('button', { name:'Abrir Ambar', exact:true }).click();
  await expect(previous).toBeVisible();
  await expect(chat.locator('.scriba-question')).toHaveCount(0);
  await history.click();
  const menu = page.getByRole('menu', { name:'Opciones de conversación' });
  await expect(menu.getByRole('menuitem', { name:'Nueva conversación', exact:true })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name:'Mensajes del espacio', exact:true })).toBeVisible();
  const recent = menu.getByRole('group', { name:'Sesiones recientes' }).getByRole('menuitem');
  await expect(recent).toHaveCount(5);
  await expect(recent.first()).toContainText(questions[20]);
  await expect(recent.last()).toContainText(questions[16]);
  await page.setViewportSize({ width:390, height:640 });
  const viewAll = menu.getByRole('menuitem', { name:'Historial de sesiones', exact:true });
  await expect(viewAll).toBeInViewport({ ratio:1 });
  await viewAll.click();
  const archive = page.getByRole('dialog', { name:'Historial de sesiones' });
  await expect(archive.getByRole('listitem')).toHaveCount(20);
  await page.route(url => url.pathname.endsWith('/scriba') && url.searchParams.has('sessions') && url.searchParams.has('cursor'),
    route => route.fulfill({status:503, json:{ error:{message:'Interrupción de prueba'} }}), {times:1});
  await archive.getByRole('button', { name:'Cargar más sesiones' }).click();
  await archive.getByRole('button', { name:'Reintentar' }).click();
  await expect(archive.getByRole('listitem')).toHaveCount(21);
  await archive.getByRole('button', { name:new RegExp('^' + questions[0], 'u') }).click();
  await expect(chat.locator('.scriba-question')).toContainText(questions[0]);
  await conversationOption(page, 'Renombrar conversación');
  const rename = page.getByRole('dialog', { name:'Renombrar conversación' });
  await rename.getByLabel('Título de la conversación').fill('Primera revisión');
  await rename.getByRole('button', { name:'Guardar' }).click();
  await expect(rename).toHaveCount(0);
  await page.reload();
  await page.getByRole('button', { name:'Abrir Ambar', exact:true }).click();
  await conversationOption(page, 'Historial de sesiones');
  await archive.getByRole('button', { name:'Cargar más sesiones' }).click();
  await expect(archive.getByRole('button', { name:/^Primera revisión/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(archive).toHaveCount(0);
  await expect(chat).toBeVisible();
  await expect(history).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const pinned = await page.request.patch(api + '?conversation=default', { headers, data: { pinned: true } });
  expect(pinned.ok()).toBeTruthy();
  await chat.getByRole('button', { name: 'Cerrar', exact: true }).click();
  await page.getByRole('button', { name: 'Abrir Ambar', exact: true }).click();
  await previous.click();
  await expect(chat.locator('.scriba-question')).toContainText(questions.at(-1)!);
});

test('local ChatGPT subscription runs Amber in Documents and Agents', async ({ page }, info) => {
  test.skip(
    process.env.AMATE_SCRIBA_RUNTIME !== 'codex-local',
    'Run pnpm test:scriba for real local inference.',
  );
  test.setTimeout(600000);
  const w = await workspace(page.request);
  const api = origin + '/api/workspaces/' + w + '/scriba';
  const connection = new URL(process.env.DATABASE_URL!);
  expect(['localhost', '127.0.0.1']).toContain(connection.hostname);
  expect(connection.pathname).toBe('/amate_e2e');
  const db = new Client({ connectionString: connection.toString() });
  await db.connect();
  try {
    await page.goto(origin + '/app?workspace=' + w);
    const trigger = page.getByRole('button', { name: 'Abrir Ambar' });
    await trigger.click();
    const question =
      'Crea la carpeta "Posventa QA" en la raíz y dentro una página "Devoluciones QA" con una breve guía. Dame el enlace.';
    const created = await ask(page, question);
    const docs = (await (await page.request.get(origin + '/api/documents?workspaceId=' + w)).json()) as {
      id: string;
      title: string;
      kind: string;
      parentId: string | null;
    }[];
    const folder = docs.find((d) => d.title === 'Posventa QA');
    expect(folder?.kind).toBe('folder');
    const createdPage = docs.find((d) => d.title === 'Devoluciones QA');
    expect(createdPage?.parentId).toBe(folder?.id);
    await expect(page.getByRole('dialog').locator('a[href*="' + createdPage!.id + '"]').first()).toBeVisible();
    const replay = await page.request.post(api, { headers, data: { question, requestId: created.requestId } });
    expect(await replay.json()).toMatchObject({ answer: created.answer });
    await page.getByRole('dialog').getByRole('button', { name: 'Cerrar', exact: true }).click();
    await page.getByRole('button', { name: 'Abrir configuración', exact: true }).click();
    await page.getByRole('tab', { name: 'Agentes', exact: true }).click();
    await trigger.click();
    await page.getByRole('button', { name: 'Volver al último chat' }).click();
    await expect(page.getByRole('dialog').getByText(question)).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name: 'Cerrar', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Agentes', exact: true })).toBeVisible();
    await page.reload();
    await page.setViewportSize({ width: 390, height: 844 });
    await trigger.click();
    await page.getByRole('button', { name: 'Volver al último chat' }).click();
    await expect(page.getByRole('dialog').getByText(question)).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await info.attach('Ambar en móvil', {
      body: await page.screenshot({ animations: 'disabled', style: 'nextjs-portal { display: none }' }),
      contentType: 'image/png',
    });
    expect(
      (await db.query("select count(*) from ai_usage where workspace_id=$1", [w]))
        .rows[0].count,
    ).toBe('0');
  } finally {
    await db.end();
  }
});

test('a member opens personal Amber settings, connects local inference and sees its reply in the chat', async ({ page }, info) => {
  const w = await workspace(page.request);
  const url = origin + '/api/workspaces/' + w + '/scriba';
  const settingsUrl = origin + '/app?view=settings&workspace=' + w + '&tab=scriba';
  await page.goto(origin + '/app?view=agents&workspace=' + w);
  await page.getByRole('link', { name: 'Configurar Ambar' }).click();
  const panel = page.getByRole('tabpanel', { name: 'Ambar' });
  await expect(panel).toBeVisible();
  const subscriptionsEnabled = process.env.SCRIBA_SUBSCRIPTIONS_ENABLED === 'true';
  await expect(panel.getByRole('radio')).toHaveCount(subscriptionsEnabled ? 3 : 2);
  await info.attach('Ambar en Configuración', { body: await panel.screenshot({ animations: 'disabled' }), contentType: 'image/png' });
  await expect(panel.getByRole('radio', { name: /a·mate AI/ })).toHaveCount(0);
  await panel.getByRole('radio', { name: /Mi clave de API/ }).check();
  await expect(panel.getByRole('link', { name: 'Cómo activar los créditos de ChatGPT' })).toHaveCount(subscriptionsEnabled ? 1 : 0);
  await chooseSelect(page, panel.getByRole('combobox', { name: 'Proveedor', exact: true }), 'Anthropic (Claude)');
  await expect(panel.locator('input[type=password]')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Consultar modelos' })).toBeDisabled();

  const subscription = panel.getByRole('radio', { name: /Mi suscripción/ });
  if (subscriptionsEnabled) {
    // Return from the provider to the actual loopback callback, then to the member's original session.
    await subscription.check();
    await chooseSelect(page, panel.getByRole('combobox', { name: 'Proveedor', exact: true }), 'ChatGPT');
    await page.route('https://auth.openai.com/api/accounts/authorize**', async route => {
      const params = new URL(route.request().url()).searchParams;
      if (params.get('client_id') === 'dynamic_agent_client') expect(params.get('agent_name_hint')).toBe('a·mate Ambar');
      const target = new URL(params.get('redirect_uri')!);
      target.search = new URLSearchParams({ error: 'access_denied', state: params.get('state')! }).toString();
      await route.fulfill({ status: 302, headers: { location: target.href } });
    });
    await panel.getByRole('button', { name: 'Continuar con ChatGPT' }).click();
    await expect(page.getByText('Se canceló la conexión.')).toBeVisible();
    await expect(panel).toBeVisible();
  } else {
    await expect(subscription).toHaveCount(0);
    const models = await page.request.post(url + '?models', { headers: { Origin: origin }, data: { mode: 'subscription', provider: 'anthropic' } });
    expect(models.status()).toBe(403);
    expect(await models.json()).toMatchObject({ error: { code: 'scriba_subscriptions_disabled' } });
  }

  const model = 'amate-local:test';
  let requests = 0;
  await page.route('http://127.0.0.1:11434/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const cors = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Allow-Private-Network': 'true' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (path === '/api/tags') return route.fulfill({ json: { models: [{ name: model }] }, headers: cors });
    if (path === '/api/show') return route.fulfill({ json: { capabilities: ['completion', 'tools'] }, headers: cors });
    expect(path).toBe('/v1/chat/completions');
    const body = route.request().postDataJSON();
    expect(body).toMatchObject({ model, tools: expect.any(Array) });
    expect(body.messages).toContainEqual(expect.objectContaining({ role: 'system', content: expect.stringContaining('"Ambar"') }));
    requests++;
    if (requests === 1) return route.fulfill({ status: 503, headers: cors, body: 'unavailable' });
    if (requests === 2) expect(body.messages).toContainEqual({ role: 'user', content: 'Consulta mis páginas.' });
    const message = requests === 2
      ? { role: 'assistant', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'list_documents', arguments: '{}' } }] }
      : { role: 'assistant', content: 'Revisé tus páginas con el modelo local.' };
    if (requests === 3) expect(body.messages).toContainEqual(expect.objectContaining({ role: 'tool' }));
    return route.fulfill({ json: { choices: [{ index: 0, message, finish_reason: requests === 2 ? 'tool_calls' : 'stop' }] }, headers: cors });
  });
  await panel.getByRole('radio', { name: /Ollama/ }).check();
  await panel.getByRole('button', { name: 'Consultar modelos' }).click();
  await expect(panel.getByLabel('Modelo', { exact: true })).toHaveValue(model);
  await panel.getByRole('button', { name: 'Guardar configuración' }).click();
  await expect(panel.getByText('Ollama · ' + model)).toBeVisible();
  await page.goto(settingsUrl);
  await expect(panel.getByText('Ollama · ' + model)).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await info.attach('Configuración personal de Ambar', { body: await panel.screenshot({ animations: 'disabled' }), contentType: 'image/png' });
  await page.goto(origin + '/app?workspace=' + w);
  await page.getByRole('button', { name: 'Abrir Ambar' }).click();
  const chat = page.getByRole('dialog', { name: 'Ambar', exact: true });
  await chat.getByRole('textbox').fill('Consulta mis páginas.');
  await chat.getByRole('button', { name: 'Enviar mensaje' }).click();
  await expect(chat.getByRole('button', { name: 'Continuar la consulta' })).toBeVisible();
  await expect(chat.getByRole('textbox')).toHaveValue('Consulta mis páginas.');
  await page.reload();
  await page.getByRole('button', { name: 'Abrir Ambar' }).click();
  await chat.getByRole('button', { name: 'Volver al último chat' }).click();
  await chat.getByRole('button', { name: 'Continuar la consulta' }).click();
  await expect(chat.getByText('Revisé tus páginas con el modelo local.')).toBeVisible();
  expect(requests).toBe(3);
  expect(await (await page.request.get(url)).json()).toContainEqual(expect.objectContaining({ state: 'done', answer: 'Revisé tus páginas con el modelo local.' }));
  await conversationOption(page, 'Configurar Ambar');
  await panel.getByRole('button', { name: 'Desconectar' }).click();
  await expect(panel.getByText('Sin conexión personal')).toBeVisible();
});

test('Amber answers from an installed Ollama model on the member computer', async ({ page }) => {
  const model = process.env.SCRIBA_OLLAMA_TEST_MODEL;
  test.skip(!model, 'Set SCRIBA_OLLAMA_TEST_MODEL to a locally installed model with tools.');
  test.setTimeout(210000);
  const w = await workspace(page.request);
  await page.goto(origin + '/app?view=settings&workspace=' + w);
  await page.getByRole('tab', { name: 'Ambar' }).click();
  await expect(page).toHaveURL(/tab=scriba/);
  const panel = page.getByRole('tabpanel', { name: 'Ambar' });
  await panel.getByRole('radio', { name: /Ollama/ }).check();
  await panel.getByRole('button', { name: 'Consultar modelos' }).click();
  await chooseSelect(page, panel.getByRole('combobox', { name: 'Modelo' }), model!);
  await panel.getByRole('button', { name: 'Guardar configuración' }).click();
  await expect(panel.getByText('Ollama · ' + model)).toBeVisible();
  await page.goto(origin + '/app?workspace=' + w);
  await page.getByRole('button', { name: 'Abrir Ambar' }).click();
  const chat = page.getByRole('dialog', { name: 'Ambar', exact: true });
  await ask(page, 'Responde con una frase breve de bienvenida en español.');
  await expect(chat.locator('.scriba-markdown').last()).not.toBeEmpty();
});

test('Amber opens a page on screen using an installed Ollama model', async ({ page }) => {
  const model = process.env.SCRIBA_OLLAMA_TEST_MODEL;
  test.skip(!model, 'Set SCRIBA_OLLAMA_TEST_MODEL to a locally installed model with tools.');
  test.setTimeout(210000);
  const w = await workspace(page.request);
  const api = origin + '/api/workspaces/' + w + '/scriba';
  const target = await page.request.post(origin + '/api/documents', { headers, data: { workspaceId: w, title: 'Agenda de lectura' } });
  expect(target.ok()).toBeTruthy();
  const documentId = (await target.json()).id;
  expect((await page.request.patch(api + '?personal', { headers, data: { revision: 0, mode: 'ollama', model } })).ok()).toBeTruthy();
  await page.goto(origin + '/app?workspace=' + w + '&view=all');
  await page.getByRole('button', { name: 'Abrir Ambar' }).click();
  await ask(page, 'Abre la página «Agenda de lectura» en mi pantalla desde el árbol de documentos.');
  await expect(page).toHaveURL(new RegExp('document=' + documentId));
});

test('an unconfirmed local model write stays pending and can be continued', async ({ page }) => {
  const w = await workspace(page.request);
  const api = '/api/workspaces/' + w + '/scriba';
  expect((await page.request.patch(api + '?personal', { headers, data: { revision: 0, mode: 'ollama', model: 'amate:unconfirmed' } })).ok()).toBe(true);
  await page.route('http://127.0.0.1:11434/**', async route => {
    const cors = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Allow-Private-Network': 'true' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (route.request().url().endsWith('/api/show')) return route.fulfill({ headers: cors, json: { capabilities: ['tools'] } });
    expect(route.request().postDataJSON().tool_choice).toBe('required');
    return route.fulfill({ headers: cors, json: { choices: [{ index: 0, message: { role: 'assistant', content: 'La página ya está creada.' }, finish_reason: 'stop' }] } });
  });
  await page.goto('/app?workspace=' + w + '&view=all');
  await page.getByRole('button', { name: 'Abrir Ambar' }).click();
  const turn = await ask(page, 'Crea una página llamada «Bitácora» aquí.');
  expect(turn.answer).toBe('El cambio sigue pendiente de guardar.');
  await expect(page.getByRole('button', { name: 'Continuar la consulta' })).toBeVisible();
  expect(await (await page.request.get('/api/documents?workspaceId=' + w)).json()).not.toContainEqual(expect.objectContaining({ title: 'Bitácora' }));
});

test('an installed model finds a document by subject and creates a related page in its folder', async ({ page }, info) => {
  const model = process.env.SCRIBA_OLLAMA_TEST_MODEL;
  test.skip(!model, 'Set SCRIBA_OLLAMA_TEST_MODEL to a locally installed model with tools.');
  test.setTimeout(420000);
  const w = await workspace(page.request);
  const api = '/api/workspaces/' + w + '/scriba';
  expect((await page.request.patch(api + '?personal', { headers, data: { revision: 0, mode: 'ollama', model } })).ok()).toBe(true);
  async function create(data: { title: string; kind?: 'folder'; markdown?: string; parentId?: string }) {
    const response = await page.request.post('/api/documents', { headers, data: { workspaceId: w, ...data } });
    expect(response.ok()).toBe(true);
    return (await response.json()).id as string;
  }
  const folder = await create({ title: 'Observatorio', kind: 'folder' });
  const target = await create({ title: 'Plazos de revisión', parentId: folder, markdown: '# Plazos\n\nEl protocolo Alondra fija un plazo de cuatro días.' });
  const open = await create({ title: 'Inventario', markdown: '# Inventario\n\nTenemos dos sillas.' });
  const read = async (id: string) => (await (await page.request.get('/api/documents/' + id)).json()).markdown as string;
  const original = await read(open);
  await page.goto('/app?workspace=' + w + '&document=' + open);
  await page.getByRole('button', { name: 'Abrir Ambar' }).click();
  await ask(page, 'Cambia el plazo del protocolo Alondra de cuatro a nueve días donde esté documentado.');
  expect(await read(target)).toMatch(/(?:nueve|9) días/i);
  await ask(page, 'Crea una página llamada «Registro Alondra» junto a la página que acabas de editar.');
  const docs = await (await page.request.get('/api/documents?workspaceId=' + w)).json();
  expect(docs.filter((item: { title: string }) => item.title === 'Registro Alondra')).toEqual([expect.objectContaining({ parentId: folder })]);
  expect(await read(open)).toBe(original);
  expect(new URL(page.url()).searchParams.get('document')).toBe(open);
  await page.getByRole('dialog', { name: 'Ambar', exact: true }).screenshot({ path: info.outputPath('contexto-con-modelo-local.png') });
});

test('the floating chat carries editable private notes and knowledge sources into a new conversation', async ({ page }, info) => {
  const w = await workspace(page.request);
  const api = origin + '/api/workspaces/' + w + '/scriba';
  const created = await page.request.post(origin + '/api/documents', { headers, data: {
    workspaceId: w, title: 'Calendario Boreal', markdown: '# Hito Boreal\n\nLa revisión Boreal tendrá lugar el 14 de mayo.',
  } });
  expect(created.ok(), await created.text()).toBeTruthy();
  const { id: documentId, sections } = await created.json() as { id: string; sections: { id: string; title: string }[] };
  const sourceSection = sections.find(section => section.title === 'Hito Boreal');
  expect(sourceSection).toBeDefined();
  const model = 'amate:memory-test';
  expect((await page.request.patch(api + '?personal', { headers, data: { revision: 0, mode: 'ollama', model } })).ok()).toBeTruthy();
  let phase: 'remember' | 'answer' | 'recall' | 'expand' | 'expanded' | 'database-result' = 'remember';
  const oldNote = 'Prefiero los resúmenes en viñetas.';
  const newNote = 'Prefiero dos párrafos breves.';
  await page.route('http://127.0.0.1:11434/**', async route => {
    const cors = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Allow-Private-Network': 'true' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (route.request().url().endsWith('/api/show')) return route.fulfill({ json: { capabilities: ['tools'] }, headers: cors });
    const body = route.request().postDataJSON();
    const call = phase === 'remember' || phase === 'expand' || phase === 'expanded';
    let message;
    if (phase === 'expand') {
      phase = 'expanded';
      message = { role: 'assistant', tool_calls: [{ id: 'more', type: 'function', function: { name: 'load_workspace_tools', arguments: '{}' } }] };
    } else if (phase === 'expanded') {
      expect(body.tools.map((tool: { function: { name: string } }) => tool.function.name)).toEqual(
        expect.arrayContaining(['list_documents', 'read_database', 'create_database', 'update_database', 'create_task', 'update_task']),
      );
      phase = 'database-result';
      message = { role: 'assistant', tool_calls: [{ id: 'database', type: 'function', function: { name: 'read_database', arguments: JSON.stringify({ id: documentId }) } }] };
    } else if (phase === 'database-result') {
      const result = body.messages.findLast((item: { role: string }) => item.role === 'tool');
      expect(JSON.parse(result.content)).toMatchObject({ databases: [] });
      message = { role: 'assistant', content: 'Esta página todavía no tiene bases de datos.' };
    } else if (phase === 'remember') {
      phase = 'answer';
      message = { role: 'assistant', tool_calls: [{ id: 'note', type: 'function', function: { name: 'remember_quote', arguments: JSON.stringify({ quote: oldNote }) } }] };
    } else if (phase === 'answer') {
      expect(JSON.stringify(body.messages)).toContain('saved');
      message = { role: 'assistant', content: 'Guardé tu preferencia.' };
    } else {
      const prompt = JSON.stringify(body.messages);
      const activeTools = body.tools.map((tool: { function: { name: string } }) => tool.function.name);
      expect(activeTools).toContain('load_workspace_tools');
      expect(activeTools).not.toContain('create_document');
      expect(prompt).toContain(newNote);
      expect(prompt).not.toContain(oldNote);
      expect(prompt).not.toContain('Guardé tu preferencia.');
      expect(prompt).toContain('viewing their private memory notes');
      expect(prompt).toContain('14 de mayo');
      expect(prompt).toContain(documentId);
      message = { role: 'assistant', content: 'La revisión es el 14 de mayo. <https://example.test/?workspace=' + w + '&document=' + documentId + '>\n\n' + ('Una línea del calendario.\n\n').repeat(30) };
    }
    return route.fulfill({ headers: cors, json: { choices: [{ index: 0, message, finish_reason: call ? 'tool_calls' : 'stop' }] } });
  });
  await page.goto(origin + '/app?workspace=' + w + '&view=all');
  const launcher = page.getByRole('button', { name: 'Abrir Ambar' });
  await expect(page.locator('.workspace-header').getByRole('button', { name: 'Abrir Ambar' })).toHaveCount(0);
  const box = await launcher.boundingBox();
  expect(box?.width).toBe(box?.height);
  expect(page.viewportSize()!.width - box!.x - box!.width).toBeLessThan(35);
  expect(page.viewportSize()!.height - box!.y - box!.height).toBeLessThan(35);
  await launcher.click();
  const chat = page.getByRole('dialog', { name: 'Ambar' });
  await expect(chat.getByRole('heading', { name: '¿En qué trabajamos?' })).toBeVisible();
  await page.getByRole('button', { name: 'Abrir configuración', exact: true }).click();
  await page.getByRole('tab', { name: 'Agentes', exact: true }).click();
  await expect(chat).toBeVisible();
  expect((await (await page.request.get(api + '?memory=notes')).json()).markdown).not.toContain('type:: memory');
  await ask(page, 'Recuerda esto. ' + oldNote);
  await expect(chat.locator('.scriba-author').first()).toHaveText('Ambar');
  expect((await (await page.request.get(api + '?memory=notes')).json()).markdown).toContain('type:: memory');
  const activity = await viewActivity(page, chat.locator('.scriba-reply').last());
  await expect(activity.getByText('Guardar un recuerdo')).toBeVisible();
  await info.attach('Ambar y actividad de herramientas', { body: await activity.screenshot(), contentType: 'image/png' });
  await activity.getByRole('button', { name: 'Cerrar' }).click();
  await conversationOption(page, 'Abrir carpeta de memoria');
  const tree = page.getByRole('navigation', { name: 'Páginas y carpetas del espacio' });
  const folder = tree.getByRole('button', { name: 'Memoria Ambar', exact: true });
  await expect(folder).toHaveAttribute('aria-current', 'page');
  const memoryFolderId = new URL(page.url()).searchParams.get('document')!;
  const guide = tree.getByRole('button', { name: 'Cómo funciona la memoria', exact: true });
  await guide.click();
  await expect(guide).toHaveAttribute('aria-current', 'page');
  const guideId = new URL(page.url()).searchParams.get('document')!;
  await expect(page.getByRole('heading', { name: 'Cómo funciona la memoria', exact: true })).toBeVisible();
  const readOnly = page.getByLabel('Contenido del documento, solo lectura', { exact: true });
  await expect(readOnly).toContainText('Tu compañero lee');
  await expect(readOnly).toHaveAttribute('contenteditable', 'false');

  const notes = tree.getByRole('button', { name: 'Mis recuerdos', exact: true });
  await notes.click();
  await expect(notes).toHaveAttribute('aria-current', 'page');
  const notesId = new URL(page.url()).searchParams.get('document')!;
  await expect(page.getByRole('heading', { name: 'Mis recuerdos', exact: true })).toBeVisible();
  await expect(page.getByLabel('Título de la página', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Opciones del documento', exact: true })).toBeVisible();
  await tree.getByRole('button', { name: 'Opciones de Mis recuerdos', exact: true }).click();
  await expect(page.getByRole('menu').getByRole('menuitem')).toHaveText(['Añadir a favoritos']);
  await page.keyboard.press('Escape');
  await expect(page.locator('.page-icon').getByRole('button')).toHaveCount(0);
  await page.locator('.document-edit-time').click();
  await page.getByRole('button', { name: 'Historial de versiones' }).click();
  const history = page.getByRole('dialog', { name: 'Cada idea tiene una historia' });
  const closeHistory = history.getByRole('button', { name: 'Cerrar', exact: true });
  await expect(closeHistory).toBeFocused();
  await closeHistory.press('Escape');
  await expect(history).toBeHidden();
  const notesUrl = '/api/documents/' + notesId;
  const { metadataRevision } = await (await page.request.get(notesUrl)).json();
  for (const change of [{ title: 'Otro título' }, { navigationLabel: { text: 'Notas', color: '#abcdef' } }]) {
    const updated = await page.request.patch(notesUrl, { headers, data: { ...change, expectedRevision: metadataRevision, operationId: randomUUID() } });
    expect(updated.status()).toBe(403);
  }
  const editor = page.getByLabel('Contenido del documento', { exact: true });
  await expect(editor).toHaveAttribute('contenteditable', 'true');
  const paragraph = editor.getByText(oldNote, { exact: true });
  await expect(paragraph).toBeVisible();
  await paragraph.click();
  await paragraph.evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await page.keyboard.insertText(newNote);
  await expect(editor).toContainText(newNote);
  await expect.poll(async () => (await (await page.request.get(notesUrl)).json()).markdown).toContain(newNote);
  for (const id of [memoryFolderId, guideId, notesId]) {
    const removed = await page.request.delete('/api/documents/' + id, { headers, data: { expectedRevision: 0, operationId: randomUUID() } });
    expect(removed.status()).toBe(404);
  }
  const guideWrite = await page.request.patch(api + '?memory', { headers, data: { entry: 'guide', markdown: 'No permitido', expectedRevision: '0', operationId: randomUUID() } });
  expect(guideWrite.status()).toBe(403);
  await launcher.click();
  await expect(chat.getByRole('button', { name: 'Volver al último chat' })).toBeVisible();
  await expect(chat.getByText('¿En qué trabajamos?')).toBeVisible();
  phase = 'recall';
  const noteView = page.waitForRequest(r => r.url() === api && r.method() === 'POST');
  await ask(page, '¿Cuándo es la revisión Boreal y en qué formato la prefiero?');
  const reference = (await noteView).postDataJSON();
  expect(reference.openMemoryEntry).toBe('notes');
  expect(reference.documentId).toBeUndefined();
  await expect(chat.getByRole('link', { name: 'Calendario Boreal' })).toHaveAttribute('href', '/app?workspace=' + w + '&document=' + documentId + '&section=' + encodeURIComponent(sourceSection!.id));
  const viewport = chat.getByRole('region', { name: 'Conversación con Ambar' });
  await viewport.evaluate(element => { element.scrollTop = 0; });
  await chat.getByRole('button', { name: 'Ir al final' }).click();
  await expect.poll(() => viewport.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(40);
  await chat.getByRole('button', { name: 'Opciones de conversación' }).click();
  await page.getByRole('menuitem', { name: 'Recuerda esto. ' + oldNote }).click();
  await expect(chat.getByText('Guardé tu preferencia.')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(chat.getByRole('textbox')).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await info.attach('Ambar móvil', { body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png' });
  // An explicit memory request works even when the selected model does not call tools.
  await ask(page, 'Recuerda que prefiero fechas ISO.');
  await expect(chat.getByRole('link', { name: 'Mis recuerdos', exact: true })).toHaveAttribute('href', /view=scriba-memory.*entry=notes/);
  const savedNotes = await (await page.request.get(api + '?memory=notes')).json();
  expect(savedNotes.markdown).toContain('prefiero fechas ISO');
  expect(savedNotes.markdown.match(/type:: memory/g)).toHaveLength(1);
  phase = 'expand';
  await ask(page, '¿Qué bases de datos tiene la página Calendario Boreal?');
  const databaseReply = chat.locator('.scriba-reply').last();
  await expect(databaseReply.getByText('Esta página todavía no tiene bases de datos.')).toBeVisible();
  const databaseActivity = await viewActivity(page, databaseReply);
  await expect(databaseActivity.getByText('Leer una base de datos')).toBeVisible();
  await databaseActivity.getByRole('button', { name: 'Cerrar' }).click();
  await chat.getByRole('textbox').press('Escape');
  await expect(launcher).toBeFocused();
});

test('private chat keeps its thread but neither uses memory nor exposes its questions to other chats', async ({ page }) => {
  test.setTimeout(120000);
  const w = await workspace(page.request);
  const api = origin + '/api/workspaces/' + w + '/scriba';
  expect((await page.request.patch(api + '?personal', { headers, data: { revision: 0, mode: 'ollama', model: 'memory-test' } })).ok()).toBeTruthy();
  const savedNote = 'prefiero el formato Índigo';
  const privateNote = 'el proyecto se llama Heliotropo';
  const privateQuestion = 'Recuerda que ' + privateNote + '.';
  let privateMode = true;
  await page.route('http://127.0.0.1:11434/**', async route => {
    const cors = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Private-Network': 'true' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (route.request().url().endsWith('/api/show')) return route.fulfill({ headers: cors, json: { capabilities: ['tools'] } });
    const { messages, tools } = route.request().postDataJSON();
    const names = tools.map((item: { function: { name: string } }) => item.function.name);
    const result = messages.findLast((item: { role: string }) => item.role === 'tool');
    const prompt = JSON.stringify(messages);
    if (privateMode) {
      expect(prompt).toContain(privateNote);
      expect(prompt).not.toContain(savedNote);
      expect(prompt).not.toContain('privateNotes');
      expect(prompt).not.toContain('viewing their private memory');
      expect(names).not.toContain('remember_quote');
      expect(names).not.toContain('recall_questions');
      expect(names).toContain(result ? 'create_document' : 'load_workspace_tools');
    } else {
      expect(prompt).toContain(savedNote);
      expect(prompt).not.toContain(privateNote);
      expect(names).toContain('recall_questions');
      if (result) expect(JSON.parse(result.content)).toEqual([]);
    }
    const message = result ? { role: 'assistant', content: privateMode ? 'En este chat dijiste Heliotropo.' : 'No hay preguntas anteriores sobre ese proyecto.' }
      : { role: 'assistant', tool_calls: [{ id: randomUUID(), type: 'function', function: {
        name: privateMode ? 'load_workspace_tools' : 'recall_questions', arguments: JSON.stringify(privateMode ? {} : { query: 'Heliotropo' }),
      } }] };
    return route.fulfill({ headers: cors, json: { choices: [{ index: 0, message, finish_reason: result ? 'stop' : 'tool_calls' }] } });
  });
  await page.goto(origin + '/app?workspace=' + w + '&view=all');
  const launcher = page.getByRole('button', { name: 'Abrir Ambar' });
  const chat = page.getByRole('dialog', { name: 'Ambar', exact: true });
  const menu = chat.getByRole('button', { name: 'Opciones de conversación' });
  const toggle = page.getByRole('menuitemcheckbox', { name: 'Usar memoria en este chat' });
  await launcher.click();
  await ask(page, 'Recuerda que ' + savedNote + '.');
  await conversationOption(page, 'Nueva conversación');
  await menu.click();
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await toggle.press('Escape');
  expect((await ask(page, privateQuestion)).answer).toContain('Este chat es privado');
  expect((await ask(page, '¿Qué nombre mencioné en este chat?')).answer).toContain('Heliotropo');
  const notes = (await (await page.request.get(api + '?memory=notes')).json()).markdown;
  expect(notes).toContain(savedNote);
  expect(notes).not.toContain(privateNote);

  await page.reload();
  await launcher.click();
  await menu.click();
  await expect(toggle).toBeChecked();
  await toggle.press('Escape');
  await menu.click();
  await page.getByRole('menuitem', { name: new RegExp(privateQuestion) }).click();
  await menu.click();
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await toggle.press('Escape');
  const resumedNote = 'prefiero las fechas completas';
  expect((await ask(page, 'Recuerda que ' + resumedNote + '.')).answer).toContain('Mis recuerdos');
  const resumedNotes = (await (await page.request.get(api + '?memory=notes')).json()).markdown;
  expect(resumedNotes).toContain(resumedNote);
  expect(resumedNotes).not.toContain(privateNote);
  privateMode = false;
  await conversationOption(page, 'Nueva conversación');
  expect((await ask(page, '¿Qué preguntas anteriores mencionan Heliotropo?')).answer).toContain('No hay preguntas anteriores');
});

test('live creations, visual answers and wide tables work in a narrow chat and its history', async ({ page }, info) => {
  const w = await workspace(page.request);
  const api = origin + '/api/workspaces/' + w + '/scriba';
  const chimes = await observeChimes(page);
  const model = 'scriba-visual-test';
  expect((await page.request.patch(api + '?personal', { headers, data: { revision: 0, mode: 'ollama', model } })).ok()).toBeTruthy();
  let allowPage!: () => void, allowAnswer!: () => void;
  const beforePage = new Promise<void>(resolve => { allowPage = resolve; });
  const beforeAnswer = new Promise<void>(resolve => { allowAnswer = resolve; });
  const chart = { layout: 'bars', title: 'Balance semanal', unit: 'EUR', items: [{ label: 'Semana uno', value: -20 }, { label: 'Semana dos', value: 80 }] };
  const cards = { layout: 'metrics', title: 'Tareas completadas', unit: '', items: [{ label: 'Semana uno', value: 6 }, { label: 'Semana dos', value: 4 }] };
  const answer = '| Período de actividad | Ingresos previstos | Gastos de la semana | Ahorro programado | Balance disponible | Cuenta de origen |\n' +
    '| --- | ---: | ---: | ---: | ---: | --- |\n| Semana uno | 130 | 150 | 15 | -20 | Principal |';
  let calls = 0;
  const call = (name: string, args: object) => ({ id: randomUUID(), type: 'function', function: { name, arguments: JSON.stringify(args) } });
  await page.route('http://127.0.0.1:11434/**', async route => {
    const cors = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Allow-Private-Network': 'true' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (route.request().url().endsWith('/api/show')) return route.fulfill({ json: { capabilities: ['tools'] }, headers: cors });
    const body = route.request().postDataJSON();
    let toolCalls;
    switch (++calls) {
      case 1:
        toolCalls = [call('create_document', { kind: 'folder', title: 'Archivo de pruebas' })];
        break;
      case 2: {
        const result = body.messages.findLast((item: { role: string }) => item.role === 'tool');
        const folder = JSON.parse(result.content);
        await beforePage;
        toolCalls = [
          call('create_document', { title: 'Semanas de prueba', parentId: folder.id, navigationLabel: { text: 'Plan', color: '#386450' } }),
          call('create_document', { title: 'Sin destino', parentId: randomUUID() }),
          call('present_data', chart), call('present_data', cards),
        ];
        break;
      }
      default:
        await beforeAnswer;
    }
    const message = toolCalls ? { role: 'assistant', tool_calls: toolCalls } : { role: 'assistant', content: answer };
    return route.fulfill({ headers: cors, json: { choices: [{ index: 0, message, finish_reason: toolCalls ? 'tool_calls' : 'stop' }] } });
  });
  await page.goto(origin + '/app?workspace=' + w);
  const launcher = page.getByRole('button', { name: 'Abrir Ambar' });
  await launcher.click();
  const chat = page.getByRole('dialog', { name: 'Ambar', exact: true });
  await chat.getByRole('textbox').fill('Crea una carpeta con una página y compara estas cifras en la conversación.');
  await chat.getByRole('textbox').press('Enter');
  const results = chat.getByRole('region', { name: 'Resultados' });
  try {
    await expect.poll(() => calls).toBe(2);
    await expect(results).toHaveCount(0);
    await expect(chat.getByRole('button', { name: 'Detener respuesta' })).toBeEnabled();
    await expect(chat.locator('.scriba-activity')).toHaveCount(0);
    await expect(chat.getByRole('textbox')).toBeFocused();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(chat.locator('.scriba-phase i')).toHaveCSS('animation-name', 'none');
    await page.setViewportSize({ width: 390, height: 740 });
    allowPage();
    await expect.poll(() => calls).toBe(3);
    expect(await chimes()).toBe(0);
    allowAnswer();
    await expect(results.getByRole('button', { name: /Semanas de prueba.*Ver cambios/ })).toBeVisible();
    await expect(results.getByRole('button')).toHaveCount(2);
    await expect(results).not.toContainText('Sin destino');
    await expect(chat.getByRole('figure', { name: cards.title })).toContainText('6');
    await expect(chat.getByRole('figure', { name: chart.title })).toBeVisible();
    await info.attach('Ambar creando páginas', { body: await chat.screenshot({ animations: 'disabled' }), contentType: 'image/png' });
  } finally { allowPage(); allowAnswer(); }
  await expect(chat.getByRole('button', { name: 'Copiar respuesta' })).toBeVisible();
  await expect.poll(chimes).toBe(1);
  await page.reload();
  await launcher.click();
  await chat.getByRole('button', { name: 'Volver al último chat' }).click();
  await expect(results.getByRole('button')).toHaveCount(2);
  expect(await chimes()).toBe(0);
  const trace = await viewActivity(page, chat.locator('.scriba-reply'));
  await expect(trace.getByRole('link', { name: 'Abrir la página Semanas de prueba' })).toHaveAttribute('href', new RegExp('workspace=' + w + '&document='));
  await expect(trace.locator('li[data-state=failed]')).toHaveCount(1);
  await trace.getByRole('button', { name: 'Cerrar' }).click();
  const visual = chat.getByRole('figure', { name: chart.title });
  await expect(visual.locator('.scriba-bar-fill').first()).toHaveCSS('width', /.+px/);
  expect(await visual.locator('.scriba-bar-fill').first().evaluate(bar => bar.getBoundingClientRect().width / bar.parentElement!.getBoundingClientRect().width)).toBeCloseTo(.2);
  await visual.getByRole('button', { name: 'Ver como tabla' }).click();
  await expect(visual.getByRole('row', { name: /Semana uno.*-20/ })).toBeVisible();
  await visual.getByRole('button', { name: 'Ver como gráfica' }).click();
  await expect(visual.locator('.scriba-bars')).toBeVisible();
  const table = chat.getByRole('region', { name: 'Tabla de la respuesta' });
  const viewport = chat.getByRole('region', { name: 'Conversación con Ambar' });
  for (const width of [390, 320, 1100]) {
    await page.setViewportSize({ width, height: 740 });
    await expect.poll(() => table.evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(20);
    expect(await viewport.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await table.focus();
  await table.press('ArrowRight');
  await expect.poll(() => table.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
  const headerY = (await chat.locator('.scriba-heading').boundingBox())!.y;
  await viewport.evaluate(el => { el.scrollTop = 0; });
  expect((await chat.locator('.scriba-heading').boundingBox())!.y).toBe(headerY);
  await expect(chat.getByRole('textbox')).toBeInViewport();
});

test('the workspace load and first chat greeting follow readiness and visibility', async ({ page }) => {
  const w = await workspace(page.request);
  let allowWorkspace!: () => void, allowHistory!: () => void;
  const workspaceGate = new Promise<void>(resolve => { allowWorkspace = resolve; });
  const historyGate = new Promise<void>(resolve => { allowHistory = resolve; });
  await page.route('**/api/workspaces', async route => { await workspaceGate; await route.continue(); });
  await page.route('**/scriba?conversations**', async route => { await historyGate; await route.continue(); });
  await page.emulateMedia({ reducedMotion: 'no-preference', colorScheme: 'light' });
  await page.addInitScript(() => document.addEventListener('animationstart', event => {
    if (event.animationName === 'am-motion-hello') {
      const { dataset } = document.documentElement;
      dataset.greetings = String(Number(dataset.greetings ?? 0) + 1);
    }
  }));
  const toggle = page.getByRole('button', { name: 'Abrir Ambar' });
  const chat = page.getByRole('dialog', { name: 'Ambar', exact: true });
  const mark = chat.locator('.scriba-mark .am-motion-agent');
  try {
    await page.goto(origin + '/app?workspace=' + w);
    const loading = page.getByRole('dialog', { name: 'a·mate', exact: true });
    const disc = loading.locator('.am-loading__disc');
    await expect(loading.locator('.am-loading__mark')).toHaveCSS('height', '120px');
    await expect(disc).toHaveCSS('animation-name', 'am-loading-human');
    await expect(disc).toHaveCSS('animation-duration', '2.8s');
    await expect(async () => {
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(await disc.evaluate(node => getComputedStyle(node).animationPlayState)).toBe('paused');
    }).toPass({ timeout: 5000 });
    await page.evaluate(() => {
      Reflect.deleteProperty(document, 'visibilityState');
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(disc).toHaveCSS('animation-play-state', 'running');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(disc).toHaveCSS('animation-name', 'none');
    await expect(disc).toHaveCSS('opacity', '1');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    allowWorkspace();
    await expect(loading).toHaveCount(0);
    await expect(toggle.locator('svg')).toHaveCSS('width', '24px');
    await expect(toggle.locator('svg')).toHaveAttribute('data-motion', 'static');
    await toggle.click();
    await expect(chat.getByText('Cargando conversación…')).toBeVisible();
    await expect(mark).toHaveAttribute('data-motion', 'static');
    allowHistory();
    await expect(page.locator('html')).toHaveAttribute('data-greetings', '1');
    await expect(mark).toHaveAttribute('data-motion', 'static');
    await expect(mark).toHaveCSS('fill', 'rgb(32, 33, 31)');
    await chat.getByRole('button', { name: 'Cerrar', exact: true }).click();
    await toggle.click();
    await expect(chat.getByRole('combobox', { name: 'Añadir adjunto' })).toBeEnabled();
    await expect(mark).toHaveAttribute('data-motion', 'static');
    await expect(page.locator('html')).toHaveAttribute('data-greetings', '1');
  } finally {
    allowWorkspace();
    allowHistory();
  }
});

test('a minimized live turn stops animating on failure and keeps the error readable', async ({ page }) => {
  const w = await workspace(page.request);
  const turn: ScribaTurn = { requestId: randomUUID(), state: 'working', question: 'Prepara la gráfica', answer: null,
    steps: [{ id: 1, tool: 'read_database', state: 'running' }] };
  await page.route('**/scriba?conversations**', route => {
    const selected = new URL(route.request().url()).searchParams.get('conversation');
    return route.fulfill({ json: {
      conversations: [{ id: 'default', title: turn.question }], latest: 'default', selected,
      hasOlder: false, turns: selected === 'default' ? [turn] : [],
    } });
  });
  await page.goto(origin + '/app?workspace=' + w);
  const toggle = page.getByRole('button', { name: 'Abrir Ambar' });
  await toggle.click();
  const chat = page.getByRole('dialog', { name: 'Ambar', exact: true });
  await chat.getByRole('button', { name: 'Volver al último chat' }).click();
  await expect(chat.locator('.scriba-phase')).toHaveText('Consultando tu espacio…');
  await expect(chat.locator('.scriba-mark svg')).toHaveAttribute('data-motion', 'working');
  await chat.getByRole('button', { name: 'Cerrar', exact: true }).click();
  await expect(toggle.locator('svg')).toHaveAttribute('data-motion', 'working');
  await toggle.click();
  await expect(chat.locator('.scriba-question')).toHaveCount(1);
  await expect(chat.locator('.scriba-phase')).toHaveText('Consultando tu espacio…');
  await chat.getByRole('button', { name: 'Cerrar', exact: true }).click();
  turn.state = 'failed';
  turn.steps[0].state = 'failed';
  await expect(toggle.locator('svg')).toHaveAttribute('data-motion', 'static');
  await toggle.click();
  await expect(chat.getByRole('textbox')).toHaveValue(turn.question);
  await expect(chat.getByText('Esta consulta quedó incompleta.')).toBeVisible();
  await expect(chat.locator('.scriba-mark svg')).toHaveAttribute('data-motion', 'static');
});

test('an active conversation animates through one reply and preserves table focus and scroll', async ({ page }) => {
  const w = await workspace(page.request);
  const turn: ScribaTurn = {
    requestId: randomUUID(), question: 'Compara las semanas', state: 'working', answer: null,
    steps: [{ id: 0, tool: 'read_database', state: 'running' }],
  };
  await page.route('**/scriba?conversations**', route => {
    const selected = new URL(route.request().url()).searchParams.get('conversation');
    return route.fulfill({ json: {
      conversations: [{ id: 'default', title: turn.question }], latest: 'default', selected,
      hasOlder: false, turns: selected === 'default' ? [turn] : [],
    } });
  });
  await page.setViewportSize({ width: 320, height: 600 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto(origin + '/app?workspace=' + w);
  await page.getByRole('button', { name: 'Abrir Ambar' }).click();
  const chat = page.getByRole('dialog', { name: 'Ambar', exact: true });
  await chat.getByRole('button', { name: 'Volver al último chat' }).click();
  const mark = chat.locator('.scriba-mark .am-motion-agent');
  const eyes = mark.locator('.am-motion-agent-eyes-position');
  await expect(mark).toHaveAttribute('data-phase', 'reading');
  await expect(eyes).toHaveCSS('animation-name', 'am-motion-look');
  await expect(eyes).toHaveCSS('animation-duration', '3.2s');
  const looking = await eyes.evaluateHandle(el => el.getAnimations()[0]);
  turn.steps[0].state = 'done';
  turn.steps.push({ id: 1, tool: 'edit_section', state: 'running' });
  await expect(chat.locator('.scriba-phase')).toHaveText('Actualizando la página…');
  expect(await eyes.evaluate((el, animation) => el.getAnimations()[0] === animation, looking)).toBe(true);
  turn.steps[1].state = 'done';
  turn.answer = '| Semana de noviembre | Ingresos previstos | Gastos de la semana | Ahorro programado | Balance total |\n' +
    '| --- | --- | --- | --- | --- |\n| 23–29 noviembre | 100 | 20 | 10 | 80 |';
  const table = chat.getByRole('region', { name: 'Tabla de la respuesta' });
  await expect(chat.locator('.scriba-phase')).toHaveText('Escribiendo…');
  expect(await eyes.evaluate((el, animation) => el.getAnimations()[0] === animation, looking)).toBe(true);
  await table.focus();
  const scrolled = await table.evaluate(el => { el.scrollLeft = 70; return el.scrollLeft; });
  expect(scrolled).toBeGreaterThan(0);
  await mark.evaluate(el => el.addEventListener('animationstart', event => {
    const animation = event as AnimationEvent;
    if (animation.animationName === 'am-motion-nod') {
      const style = getComputedStyle(animation.target as Element);
      el.setAttribute('data-observed-nod', style.animationDuration + '/' + style.animationIterationCount);
    }
  }));
  turn.answer += '\n\nLa semana cerró con un balance positivo.';
  turn.state = 'done';
  await expect(chat.getByText('Respuesta lista')).toBeVisible();
  const body = mark.locator('.am-motion-agent-body');
  await expect(mark).toHaveAttribute('data-observed-nod', '0.48s/1');
  await expect(body).toHaveCSS('animation-name', 'none');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(body).toHaveCSS('animation-name', 'none');
  await expect(chat.getByText('La semana cerró con un balance positivo.')).toBeVisible();
  await expect(table).toBeFocused();
  expect(await table.evaluate(el => el.scrollLeft)).toBe(scrolled);
  const author = chat.locator('.scriba-author .am-motion-agent');
  await expect(author).toHaveCSS('width', '21px');
  await expect(author).toHaveAttribute('data-motion', 'static');
  await chat.getByRole('button', { name: 'Cerrar', exact: true }).click();
  await page.getByRole('button', { name: 'Abrir Ambar' }).click();
  await chat.getByRole('button', { name: 'Volver al último chat' }).click();
  await expect(chat.getByText('La semana cerró con un balance positivo.')).toBeVisible();
  await expect(body).toHaveCSS('animation-name', 'none');
  await expect(author).toHaveAttribute('data-motion', 'static');
});

test('source charts, verified deliverables and conflict-aware undo run through member chat', async ({ page, browser }, info) => {
  test.setTimeout(100_000);
  const w = await workspace(page.request), api = origin + '/api/workspaces/' + w + '/scriba';
  const doc = await (await page.request.post(origin + '/api/documents',{headers,data:{workspaceId:w,title:'Libro de gastos'}})).json();
  const db = randomUUID(), model = 'source-chart-test';
  await page.request.patch(api + '?personal',{headers,data:{revision:0,mode:'ollama',model}});
  let phase = 0;
  await page.route('http://127.0.0.1:11434/**',async route => {
    const cors = {'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'GET, POST, OPTIONS','Access-Control-Allow-Headers':'content-type','Access-Control-Allow-Private-Network':'true'};
    if (route.request().method() === 'OPTIONS') return route.fulfill({status:204,headers:cors});
    if (route.request().url().endsWith('/api/show')) return route.fulfill({ headers:cors, json:{ capabilities:['tools'] } });
    const call = (name:string, args:object) => ({role:'assistant',tool_calls:[{id:randomUUID(),type:'function',function:{name,arguments:JSON.stringify(args)}}]});
    const prior = route.request().postDataJSON().messages.findLast((m:{role:string})=>m.role==='tool');
    let message;
    if (phase === 0) message=call('plan_deliverables',{items:['Compras','Vínculo de ejemplo'],convention:'Pesos mexicanos'});
    else if (phase === 1) message=call('create_database',{id:doc.id,expectedRevision:doc.revision,operationId:db,name:'Compras',source:'records',
      properties:[{id:'amount',type:'number',name:'Importe'},{id:'category',type:'select',name:'Categoría',options:['Hogar']}],
      rows:[{id:'a',title:'A',values:{amount:40,category:'Hogar'}},{id:'b',title:'B',values:{amount:60,category:'Hogar'}}]});
    else if (phase === 2) message=call('update_database',{id:doc.id,blockId:db,expectedHash:JSON.parse(prior.content).hash,operationId:randomUUID(),changes:[{op:'put_row',row:{id:'a',title:'A',values:{amount:50,category:'Hogar'}}}]});
    else if (phase === 3) message=call('present_database_chart',{documentId:doc.id,blockId:db,title:'Gastos de hogar',operation:'sum',field:'amount',groupBy:'category',unit:'MXN'});
    else if (phase === 4) message=call('verify_deliverable',{label:'Compras',documentId:doc.id,blockId:db,rowId:'a',propertyId:'amount',equals:50});
    else if (phase === 5) message=call('verify_deliverable',{label:'Vínculo de ejemplo',documentId:doc.id,blockId:db,rowId:'a',propertyId:'amount',relatedRowId:'ausente'});
    else message={role:'assistant',content:'La gráfica y las compras están listas. El vínculo de ejemplo queda pendiente.'};
    phase++;
    return route.fulfill({headers:cors,json:{choices:[{index:0,message,finish_reason:'tool_calls' in message?'tool_calls':'stop'}]}});
  });
  await page.goto(origin+'/app?workspace='+w+'&document='+doc.id);
  await page.getByRole('button',{name:'Abrir Ambar'}).click();
  const turn = await ask(page,'Crea la base Compras y su gráfica.');
  const chat = page.getByRole('dialog',{name:'Ambar',exact:true});
  await expect(chat.getByRole('figure')).toContainText('110');
  await chat.getByRole('button',{name:/Ver cambios/}).last().click();
  let dialog = page.getByRole('dialog',{name:'Compras'});
  await expect(dialog).toContainText('40'); await expect(dialog).toContainText('50');
  await dialog.getByRole('button',{name:'Deshacer este cambio'}).click();
  await expect(dialog.getByText('Cambio deshecho')).toBeVisible();
  await dialog.getByRole('button',{name:'Cerrar',exact:true}).click();
  await chat.getByRole('button',{name:'Guardar como vista'}).click();
  await expect(chat.getByRole('link',{name:'Abrir la vista guardada'})).toBeVisible();
  const data=await (await page.request.get(origin+'/api/documents/'+doc.id+'/databases/'+db)).json();
  expect(data.rows[0].values.amount).toBe(40);
  expect(data.database.views).toContainEqual(expect.objectContaining({name:'Gastos de hogar',measure:expect.objectContaining({operation:'sum',field:'amount'})}));
  const colleague = await browser.newContext();
  try {
    const member = identity();
    await registerTestAccount(colleague.request, member);
    await joinTestWorkspace(page.request, colleague.request, w);
    const share = await page.request.post(origin+'/api/documents/'+doc.id+'/shares', {headers,data:{email:member.email,role:'editor'}});
    expect(share.ok()).toBe(true);
    const updated = await colleague.request.patch(origin+'/api/documents/'+doc.id+'/databases/'+db, {headers,data:{expectedHash:data.hash,operationId:randomUUID(),changes:[{op:'put_row',row:{id:'b',title:'B',values:{amount:75,category:'Hogar'}}}]}});
    expect(updated.ok()).toBe(true);
  } finally { await colleague.close(); }
  await chat.getByRole('button',{name:/Ver cambios/}).first().click();
  dialog = page.getByRole('dialog',{name:'Compras'});
  await expect(dialog.getByText(/Hay cambios posteriores/)).toBeVisible();
  await expect(dialog.getByRole('button',{name:'Deshacer este cambio'})).toHaveCount(0);
  await info.attach('Comparación con edición posterior',{body:await dialog.screenshot(),contentType:'image/png'});
  await dialog.getByRole('button',{name:'Cerrar',exact:true}).click();
  const history = await (await page.request.get(api)).json() as ScribaTurn[];
  expect(history.find(r=>r.requestId===turn.requestId)?.steps.some(s=>s.check?.status==='verified')).toBe(true);
  expect(history.find(r=>r.requestId===turn.requestId)?.steps.some(s=>s.check?.label==='Vínculo de ejemplo' && s.check.status==='pending')).toBe(true);
  expect((await (await page.request.get(origin+'/api/documents/'+doc.id+'/databases/'+db)).json()).rows[1].values.amount).toBe(75);
  await conversationOption(page, 'Renombrar conversación');
  await page.getByRole('dialog',{name:'Renombrar conversación'}).getByLabel('Título de la conversación').fill('Presupuesto de casa');
  await page.getByRole('dialog',{name:'Renombrar conversación'}).getByRole('button',{name:'Guardar'}).click();
  await expect.poll(async()=> (await (await page.request.get(api+'?conversations')).json()).conversations[0].title).toBe('Presupuesto de casa');
});

test('real Amber builds a live budget and a dashboard in a disposable workspace', async ({ page }, info) => {
  test.skip(process.env.AMATE_SCRIBA_RUNTIME !== 'codex-local','Uses the local ChatGPT connection in a disposable workspace.');
  test.setTimeout(750000);
  const w=await workspace(page.request);
  const doc=await (await page.request.post(origin+'/api/documents',{headers,data:{workspaceId:w,title:'Inicio de prueba'}})).json();
  await page.goto(origin+'/app?workspace='+w+'&document='+doc.id);
  await page.getByRole('button',{name:'Abrir Ambar'}).click();
  const turn=await ask(page,'En este espacio de prueba crea una página Fuentes. Dentro crea dos bases nativas: Movimientos con dos compras por 850 y 420 MXN, y Presupuestos con Alimentación y 4500 MXN. Relaciona ambos movimientos con el presupuesto por ID, calcula Gastado mediante una suma relacionada y Restante con fórmula. En la página actual Inicio de prueba inserta una vista enlazada a Presupuestos. Verifica que el restante es 3230, entrega los enlaces y no crees más páginas.',660000);
  const docs=await (await page.request.get(origin+'/api/documents?workspaceId='+w)).json() as {id:string; title:string}[];
  const source=docs.find(d=>/^Fuentes$/i.test(d.title));
  expect(source).toBeTruthy();
  const listing=await (await page.request.get(origin+'/api/documents/'+source!.id+'/databases')).json();
  const funds=listing.databases.find((b:{name:string})=>/movimiento/i.test(b.name));
  const budgets=listing.databases.find((b:{name:string})=>/presupuesto/i.test(b.name));
  expect(funds).toBeTruthy(); expect(budgets).toBeTruthy();
  const home=await (await page.request.get(origin+'/api/documents/'+doc.id+'/databases')).json();
  const dashboard=home.databases[0];
  const projection=async(id:string,block:string)=> (await page.request.get(origin+'/api/documents/'+id+'/databases/'+block)).json();
  let panel=await projection(doc.id,dashboard.blockId);
  expect(panel.blockId).toBe(budgets.blockId);
  const remaining=panel.database.properties.find((p:{type:string;name:string})=>p.type==='formula' && /restante/i.test(p.name));
  expect(panel.rows[0].values[remaining.id]).toBe(3230);
  const spending=await projection(source!.id,funds.blockId);
  const amount=spending.database.properties.find((p:{type:string;id:string})=>p.type==='number' && spending.database.rows.some((r:{values:Record<string,unknown>})=>r.values[p.id]===850));
  const purchase=spending.database.rows.find((r:{values:Record<string,unknown>})=>r.values[amount.id]===850);
  const changed=await page.request.patch(origin+'/api/documents/'+source!.id+'/databases/'+funds.blockId,{headers,data:{expectedHash:spending.hash,operationId:randomUUID(),changes:[{op:'put_row',row:{...purchase,values:{...purchase.values,[amount.id]:900}}}]}});
  expect(changed.ok()).toBe(true);
  panel=await projection(doc.id,dashboard.blockId);
  expect(panel.rows[0].values[remaining.id]).toBe(3180);
  await info.attach('Resultado de la consulta real',{body:turn.answer,contentType:'text/plain'});
});

test.describe('real Amber follows ICM from the workspace', () => {
  test.skip(process.env.AMATE_SCRIBA_RUNTIME !== 'codex-local', 'Uses the local ChatGPT connection in a disposable workspace.');
  type Node = { id: string; title: string; kind: string; parentId: string | null };
  const tree = async (page: Page, w: string) => (await (await page.request.get(origin + '/api/documents?workspaceId=' + w)).json()) as Node[];
  const inside = (nodes: Node[], id: string): Node[] =>
    nodes.filter(node => node.parentId === id).flatMap(node => [node, ...inside(nodes, node.id)]);
  const read = async (page: Page, id: string) => (await (await page.request.get(origin + '/api/documents/' + id)).json()) as { markdown: string };
  /** Resolve every relative link against the visible tree, whatever the model reported. */
  async function brokenLinks(page: Page, w: string, root: string) {
    const nodes = await tree(page, w);
    const path = (node: Node): string => {
      const parent = nodes.find(item => item.id === node.parentId);
      return parent && parent.id !== root ? path(parent) + '/' + node.title : node.title;
    };
    const contents = inside(nodes, root);
    const paths = new Set(contents.map(path));
    const broken: string[] = [];
    let links = 0;
    for (const node of contents.filter(item => item.kind === 'page')) {
      const prose = (await read(page, node.id)).markdown.replace(/```[\s\S]*?```|`[^`]*`/g, '');
      for (const [, href] of prose.matchAll(/\]\(<?([^)>\s]+)>?\)/g)) {
        if (/^(?:[a-z]+:|\/|#)/i.test(href!)) continue;
        links++;
        const target = new URL(href!, 'http://project/root/' + path(node)).pathname;
        if (!paths.has(decodeURIComponent(target).replace(/^\/root\//, '').replace(/\/$/, ''))) broken.push(path(node) + ' -> ' + href);
      }
    }
    return { links, broken };
  }
  async function start(page: Page) {
    const w = await workspace(page.request);
    const installed = await page.request.post(origin + '/api/skills/import', { headers, data: {
      workspaceId: w, parentId: null, enabled: true, operationId: randomUUID(),
      source: { kind: 'zip', base64: (await readFile('tests/fixtures/skills/icm-architect-8bc2f56.zip')).toString('base64') },
    } });
    expect(installed.ok(), await installed.text()).toBeTruthy();
    const { skillId } = (await installed.json()) as { skillId: string };
    const snapshot = await Promise.all(inside(await tree(page, w), skillId).filter(n => n.kind === 'page').map(async n => [n.id, (await read(page, n.id)).markdown]));
    return { w, skillId, untouched: async () => {
      for (const [id, markdown] of snapshot) expect((await read(page, id!)).markdown).toBe(markdown);
    } };
  }
  async function open(page: Page, w: string) {
    await page.goto(origin + '/app?workspace=' + w + '&view=all');
    await page.getByRole('button', { name: 'Abrir Ambar', exact: true }).click();
  }
  const tools = (turn: ScribaTurn) => turn.steps.filter(step => step.state === 'done').map(step => step.tool);

  test('Build creates a visible project with a working entry file', async ({ page }, info) => {
    test.setTimeout(1_500_000);
    const { w, skillId, untouched } = await start(page);
    const before = new Set((await tree(page, w)).map(node => node.id));
    await open(page, w);
    const turns = [await ask(page,
      'Usa la skill icm-architect en modo Build. Crea en la raíz una carpeta «Boletín semanal» para este proceso: 1) reunir notas de la semana, 2) escribir el borrador, 3) revisarlo y publicarlo. ' +
      'Cada semana es una edición nueva; la voz de marca (cercana, frases cortas) no cambia. Yo apruebo el borrador antes de publicar. El resultado es un boletín en Markdown. ' +
      'Ya tienes todo lo necesario: no me preguntes más. Deja el archivo de entrada, un contrato por etapa y la voz, con enlaces relativos, y comprueba los enlaces al final.', 700_000)];
    const project = async () => (await tree(page, w)).find(node => node.kind === 'folder' && !before.has(node.id) && /bolet[ií]n/i.test(node.title));
    if (!turns[0]!.steps.some(step => step.tool === 'check_project_links'))
      turns.push(await ask(page, 'Continúa hasta terminar el proyecto y comprueba sus enlaces.', 700_000));
    await info.attach('turns', { body: JSON.stringify(turns, null, 2), contentType: 'application/json' });
    const used = turns.flatMap(tools);
    expect(used).toContain('read_skill');
    expect(used).toContain('check_project_links');
    const folder = await project();
    expect(folder).toBeTruthy();
    expect(folder!.parentId).not.toBe(skillId);
    const contents = inside(await tree(page, w), folder!.id);
    await info.attach('project', { body: contents.map(node => node.kind + ' ' + node.title).join('\n'), contentType: 'text/plain' });
    const entry = contents.find(node => node.parentId === folder!.id && /^AGENTS(\.md)?$/i.test(node.title));
    expect(entry).toBeTruthy();
    expect((await read(page, entry!.id)).markdown).toMatch(/\]\([^)]+\)/);
    expect(contents.filter(node => /^CONTEXT(\.md)?$/i.test(node.title)).length).toBeGreaterThanOrEqual(3);
    const checked = await brokenLinks(page, w, folder!.id);
    expect(checked.broken).toEqual([]);
    expect(checked.links).toBeGreaterThan(3);
    await untouched();
    await page.getByRole('dialog', { name: 'Ambar', exact: true }).getByRole('button', { name: 'Cerrar', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Expandir Boletín semanal', exact: true })).toBeVisible();
  });

  test('Restructure moves the same pages and checks their references', async ({ page }, info) => {
    test.setTimeout(1_500_000);
    const { w, untouched } = await start(page);
    const create = async (title: string, kind: 'folder' | 'page', parentId?: string, markdown?: string) => {
      const response = await page.request.post(origin + '/api/documents', { headers, data: { workspaceId: w, title, kind, parentId, markdown } });
      expect(response.ok(), await response.text()).toBeTruthy();
      return (await response.json()).id as string;
    };
    const folder = await create('Podcast', 'folder');
    const pages = {
      voice: await create('voz.md', 'page', folder, '# Voz\n\nTono directo. Marca: QUETZAL-11.'),
      script: await create('guion.md', 'page', folder, '# Guion\n\nSigue la [voz](voz.md). Marca: QUETZAL-22.'),
      research: await create('investigacion.md', 'page', folder, '# Investigación\n\nAlimenta el [guion](guion.md). Marca: QUETZAL-33.'),
    };
    await open(page, w);
    const turns = [await ask(page,
      'Usa la skill icm-architect en modo Restructure con la carpeta «Podcast». Es un proceso: investigación, luego guion; la voz es referencia estable. ' +
      'Apruebo ya la reorganización: mueve las páginas existentes sin recrearlas ni borrarlas, conserva su contenido, crea el archivo de entrada y los contratos de cada etapa, corrige los enlaces relativos y compruébalos al final. No me preguntes más.', 700_000)];
    if (tools(turns[0]!).at(-1) !== 'check_project_links')
      turns.push(await ask(page, 'Continúa hasta terminar la reorganización. Comprueba los enlaces y corrige los que fallen.', 700_000));
    await info.attach('turns', { body: JSON.stringify(turns, null, 2), contentType: 'application/json' });
    const used = turns.flatMap(tools);
    expect(used).toContain('read_skill');
    expect(used).toContain('move_document');
    expect(used).toContain('check_project_links');
    const contents = inside(await tree(page, w), folder);
    await info.attach('project', { body: contents.map(node => node.kind + ' ' + node.title).join('\n'), contentType: 'text/plain' });
    for (const [id, mark] of [[pages.voice, 'QUETZAL-11'], [pages.script, 'QUETZAL-22'], [pages.research, 'QUETZAL-33']]) {
      const node = contents.find(item => item.id === id);
      expect(node, mark).toBeTruthy();
      expect(node!.parentId, mark).not.toBe(folder);
      expect((await read(page, id!)).markdown).toContain(mark);
    }
    expect(contents.some(node => node.parentId === folder && /^AGENTS(\.md)?$/i.test(node.title))).toBe(true);
    const checked = await brokenLinks(page, w, folder);
    expect(checked.broken).toEqual([]);
    expect(checked.links).toBeGreaterThan(3);
    await untouched();
  });
});
