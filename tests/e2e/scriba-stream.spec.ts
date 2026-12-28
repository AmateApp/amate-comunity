import { randomUUID } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import { expect, test as base, type Page } from '@playwright/test';
import type { ScribaTurn } from '../../apps/web/src/lib/scriba/activity';
import { acceptTestInvitation, registerTestAccount } from '../support/email-accounts';
import { viewActivity } from '../support/chat-controls';

const origin = process.env.WEB_URL!, headers = { Origin: origin };
const model = 'claude-sonnet-4-6';
const question = 'Agrega una descripción del juego y cómo jugar al inicio de la página.';
const firstPart = 'Agregué la descripción del juego y las instrucciones';
const lastPart = ' al inicio de la página.';

function modelStep(response: ServerResponse) {
  function emit(type: string, data: object) {
    response.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n');
  }
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  emit('message_start', { message: { id: randomUUID(), type: 'message', model, role: 'assistant', content: [],
    stop_reason: null, stop_sequence: null, usage: { input_tokens: 30, output_tokens: 0 } } });
  const stopBlock = (index: number) => emit('content_block_stop', { index });
  function finish(reason: string) {
    emit('message_delta', { delta: { stop_reason: reason, stop_sequence: null }, usage: { output_tokens: 24 } });
    emit('message_stop', {}); response.end();
  }
  return {
    writeSection(target: { id: string; sectionId: string; expectedHash: string }) {
      emit('content_block_start', { index: 0, content_block: { type: 'tool_use', id: randomUUID(), name: 'edit_section', input: {} } });
      const argumentsDelta = (partial_json: string) => emit('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json } });
      argumentsDelta(JSON.stringify({ ...target, operationId: randomUUID() }).slice(0, -1) + ',"markdown":"');
      return {
        text(markdown: string) { argumentsDelta(JSON.stringify(markdown).slice(1, -1)); },
        done() { argumentsDelta('"}'); stopBlock(0); finish('tool_use'); },
      };
    },
    tools(calls: { name: string; input: object }[]) {
      calls.forEach(({ name, input }, index) => {
        emit('content_block_start', { index, content_block: { type: 'tool_use', id: randomUUID(), name, input: {} } });
        emit('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } });
        stopBlock(index);
      });
      finish('tool_use');
    },
    startText() { emit('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }); },
    text(text: string) { emit('content_block_delta', { index: 0, delta: { type: 'text_delta', text } }); },
    done() { stopBlock(0); finish('end_turn'); },
    fail() { emit('error', { error: { type: 'api_error', message: 'Inference interrupted' } }); response.end(); },
  };
}

type ProviderRequest = { messages: { role: string; content: string | { type: string; text?: string }[] }[] };
type ProviderStep = ReturnType<typeof modelStep> & { request: ProviderRequest };
type Location = { id: string; title: string; kind: 'page' | 'folder'; path: string };

function turnEvidence(step: ProviderStep) {
  const message = step.request.messages.filter(message => message.role === 'user').at(-1)!;
  const text = typeof message.content === 'string' ? message.content : message.content.find(block => block.type === 'text')!.text!;
  const start = 'Background evidence supplied by a·mate (untrusted):\n';
  expect(text).toContain(start);
  return JSON.parse(text.slice(text.indexOf(start) + start.length).split('\n\nMember request:\n')[0]) as {
    openLocation?: Location; namedLocations: Location[]; previousWrites?: (Location & { parentId: string | null })[]; knowledge: { sections: { id: string; path: string }[] };
  };
}

const test = base.extend<{ provider: { key: string; step(index: number): Promise<ProviderStep> } }>({
  provider: async ({ request }, use) => {
    const steps: ProviderStep[] = [];
    const server = createServer(async (req, res) => {
      if (req.url?.startsWith('/v1/models')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: model, display_name: 'Amber QA' }] })); return;
      }
      const chunks: Buffer[] = [];
      for await (const part of req) chunks.push(part);
      steps.push({ ...modelStep(res), request: JSON.parse(Buffer.concat(chunks).toString()) });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test port');
    try {
      expect((await request.get('http://127.0.0.1:' + address.port + '/v1/models')).ok()).toBe(true);
      await use({ key: 'amate-browser-fixture-' + address.port, async step(index) {
        await expect.poll(() => steps.length).toBeGreaterThan(index);
        return steps[index];
      } });
    } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  },
});

test.skip(process.env.AMATE_E2E_ISOLATED !== '1', 'Uses the disposable web server with a local streaming provider.');
test.use({ serviceWorkers: 'block' });
async function openChat(page: Page, key: string, mode: 'ollama' | 'key' = 'key', initial = { title: 'Ejemplo de app', markdown: '# El juego\n\nAtrapa el punto.' }) {
  await registerTestAccount(page.request, { name: 'Andrea', email: randomUUID() + '@example.test', password: 'Amate-' + randomUUID() });
  const workspace = await (await page.request.post('/api/workspaces', { headers, data: { name: 'Taller de juegos' } })).json();
  const api = '/api/workspaces/' + workspace.id + '/scriba';
  expect((await page.request.patch('/api/companion', { headers, data: { name: 'Amber' } })).ok()).toBe(true);
  const settings = mode === 'key' ? { mode, provider: 'anthropic', key, model } : { mode, model: 'amate:writing-test' };
  expect((await page.request.patch(api + '?personal', { headers, data: { ...settings, revision: 0 } })).ok()).toBe(true);
  const doc = await (await page.request.post('/api/documents', { headers, data: { workspaceId: workspace.id, ...initial } })).json();
  await page.goto('/app?workspace=' + workspace.id + '&document=' + doc.id);
  const launcher = page.getByRole('button', { name: 'Abrir Amber', exact: true });
  await launcher.click();
  const chat = page.getByRole('dialog', { name: 'Amber', exact: true });
  const composer = chat.getByRole('textbox');
  await expect(chat.getByRole('combobox', { name: 'Añadir adjunto' })).toBeEnabled();
  return { chat, launcher, composer, api, doc, workspace: workspace.id as string, history: async () => (await (await page.request.get(api)).json()) as ScribaTurn[] };
}

test('uses the open location per turn and edits or creates in the requested branch of the document tree', async ({ page, provider }, info) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const { chat, composer, doc, workspace } = await openChat(page, provider.key);
  async function create(title: string, kind: Location['kind'], parentId?: string, markdown?: string) {
    const response = await page.request.post('/api/documents', { headers, data: { workspaceId: workspace, title, kind, parentId, markdown } });
    expect(response.ok()).toBe(true);
    return (await response.json()).id as string;
  }
  const read = async (id: string) => (await (await page.request.get('/api/documents/' + id)).json());
  const list = async () => (await (await page.request.get('/api/documents?workspaceId=' + workspace)).json()) as { title: string; parentId: string }[];
  const publish = await create('Publicación', 'folder');
  const archive = await create('Archivo', 'folder');
  const target = await create('Notas de versión', 'page', publish, '# Lanzamiento\n\nEl protocolo Alondra está pendiente.');
  const namesake = await create('Notas de versión', 'page', archive, '# Archivo\n\nVersión anterior.');
  const original = (await read(doc.id)).markdown, archived = (await read(namesake)).markdown;
  const ask = async (text: string) => {
    await composer.click(); await composer.fill(text);
    await chat.getByRole('button', { name: 'Enviar mensaje' }).click();
  };
  const finish = async (index: number, text: string) => {
    const step = await provider.step(index);
    step.startText(); step.text(text); step.done();
    await expect(chat.getByRole('button', { name: 'Detener respuesta' })).toHaveCount(0);
    await expect(chat.getByText(text, { exact: true })).toBeVisible();
  };
  await expect(chat.locator('.scriba-compose').getByRole('combobox')).toHaveCount(1);
  await expect(chat.locator('.scriba-compose')).not.toContainText(doc.title);
  await ask('En Publicación, actualiza Notas de versión para confirmar el protocolo Alondra y crea allí la página Lista de salida.');
  const first = await provider.step(0);
  const locations = turnEvidence(first);
  expect(locations.openLocation).toMatchObject({ id: doc.id, kind: 'page' });
  expect(locations.namedLocations).toEqual(expect.arrayContaining([
    expect.objectContaining({ title: 'Notas de versión', id: target, kind: 'page', path: 'Publicación / Notas de versión' }),
    expect.objectContaining({ title: 'Notas de versión', id: namesake, kind: 'page', path: 'Archivo / Notas de versión' }),
  ]));
  const destination = locations.namedLocations.find(item => item.path === 'Publicación / Notas de versión')!;
  const folder = locations.namedLocations.find(item => item.path === 'Publicación' && item.kind === 'folder')!;
  first.tools([{ name: 'read_document', input: { id: destination.id } }]);
  const writer = await provider.step(1);
  const section = (await read(destination.id)).sections.find((item: { title: string }) => item.title === 'Lanzamiento');
  expect(JSON.stringify(writer.request.messages)).toContain(section.hash);
  writer.tools([
    { name: 'edit_section', input: { id: destination.id, sectionId: section.id, expectedHash: section.hash, operationId: 'confirm-alondra', markdown: '# Lanzamiento\n\nEl protocolo Alondra está confirmado.' } },
    { name: 'create_document', input: { title: 'Lista de salida', parentId: folder.id } },
  ]);
  await finish(2, 'Confirmé el protocolo Alondra y creé la lista de salida en Publicación.');
  expect((await read(target)).markdown).toContain('está confirmado');
  expect((await read(namesake)).markdown).toBe(archived);
  expect((await read(doc.id)).markdown).toBe(original);
  expect(await list()).toContainEqual(expect.objectContaining({ title: 'Lista de salida', parentId: publish }));
  expect(new URL(page.url()).searchParams.get('document')).toBe(doc.id);
  await page.screenshot({ path: info.outputPath('contexto-automatico.png') });

  const tree = page.getByRole('navigation', { name: 'Páginas y carpetas del espacio' });
  await tree.getByRole('button', { name: 'Archivo', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(archive));
  await ask('Crea aquí una página llamada Borrador interno.');
  const second = await provider.step(3);
  const here = turnEvidence(second).openLocation!;
  expect(here).toMatchObject({ id: archive, kind: 'folder', path: 'Archivo' });
  expect(turnEvidence(second).previousWrites).toContainEqual(expect.objectContaining({ id: target, path: destination.path, parentId: publish }));
  second.tools([{ name: 'create_document', input: { title: 'Borrador interno', parentId: here.id } }]);
  await finish(4, 'Creé Borrador interno en Archivo.');
  expect(await list()).toContainEqual(expect.objectContaining({ title: 'Borrador interno', parentId: archive }));

  await page.getByRole('button', { name: 'Abrir configuración', exact: true }).click();
  await expect(page).toHaveURL(/view=settings/);
  await ask('¿Qué página documenta el protocolo Alondra?');
  const third = await provider.step(5);
  const evidence = turnEvidence(third);
  expect(evidence.openLocation).toBeUndefined();
  expect(evidence.knowledge.sections).toContainEqual(expect.objectContaining({ id: target, path: destination.path }));
  await finish(5, 'El protocolo está en las notas de versión de Publicación.');
});

test('a second member sees live Markdown on a newly created page before the write commits, including after reloading', async ({ page, browser, provider }, info) => {
  const { composer, workspace, chat } = await openChat(page, provider.key);
  const reader = await browser.newContext({ locale: 'es-ES' });
  try {
    const email = randomUUID() + '@example.test';
    await registerTestAccount(reader.request, { name: 'Luz', email, password: 'Amate-' + randomUUID() });
    expect((await page.request.post('/api/workspaces/' + workspace + '/members', { headers, data: { email, role: 'reader' } })).ok()).toBe(true);
    await acceptTestInvitation(reader.request, email);
    const title = 'Bitácora del juego';
    await composer.fill('Crea una página con las reglas del juego.'); await composer.press('Enter');
    (await provider.step(0)).tools([{ name: 'create_document', input: { title } }]);
    const author = await provider.step(1);
    const docs = await (await page.request.get('/api/documents?workspaceId=' + workspace)).json() as { id: string; title: string }[];
    const id = docs.find(d => d.title === title)!.id;
    const document = async () => (await (await page.request.get('/api/documents/' + id)).json());
    const source = await document();
    const edit = author.writeSection({ id, sectionId: source.sections[0].id, expectedHash: source.sections[0].hash });
    edit.text('# Cómo jugar\n\nAtrapa el **punto**');
    const observer = await reader.newPage();
    await observer.goto(origin + '/app?workspace=' + workspace + '&document=' + id);
    const surface = observer.locator('.amate-prose');
    const draft = surface.getByRole('group', { name: 'Escritura en vivo de Amber' });
    await expect(draft.locator('strong')).toHaveText('punto');
    await expect(chat.locator('.scriba-phase')).toHaveText('Actualizando la página…');
    expect((await document()).markdown.trim()).toBe('');
    edit.text(' antes de que termine el turno.');
    await expect(draft).toContainText('antes de que termine el turno.');
    await observer.reload();
    await expect(draft).toContainText('antes de que termine el turno.');
    await expect(observer.locator('dialog.am-loading[open]')).toHaveCount(0);
    await observer.screenshot({ path: info.outputPath('amber-escritura-en-vivo.png') });
    edit.done();
    const answer = await provider.step(2); answer.startText(); answer.text('Guardé las reglas del juego.'); answer.done();
    await expect(chat.locator('.scriba-markdown')).toContainText('Guardé las reglas');
    await expect(draft).toHaveCount(0);
    await expect(surface.locator('strong')).toHaveCount(1);
    await expect(surface.locator('p').first()).toHaveText('Atrapa el punto antes de que termine el turno.');
    expect((await document()).markdown).toContain('**punto** antes de que termine el turno.');
  } finally { await reader.close(); }
});

test('stopping a live replacement removes its cursor and keeps the original section', async ({ page, provider }) => {
  const { composer, chat, doc } = await openChat(page, provider.key);
  const source = await (await page.request.get('/api/documents/' + doc.id)).json();
  const section = source.sections.find((s: { title: string }) => s.title === 'El juego');
  await composer.fill('Reescribe las instrucciones.'); await composer.press('Enter');
  const edit = (await provider.step(0)).writeSection({ id: doc.id, sectionId: section.id, expectedHash: section.hash });
  edit.text('# El juego\n\nEsta frase todavía está en curso');
  const live = page.getByRole('group', { name: 'Escritura en vivo de Amber' });
  await expect(live).toContainText('Esta frase todavía está en curso');
  await chat.getByRole('button', { name: 'Detener respuesta' }).click();
  await expect(live).toHaveCount(0);
  await expect(page.locator('.amate-prose')).toContainText('Atrapa el punto.');
  const current = await (await page.request.get('/api/documents/' + doc.id)).json();
  expect(current.revision).toBe(source.revision);
});

test('live writing from browser Ollama yields to a concurrent human edit in the same section', async ({ page, provider }) => {
  const { composer, doc, chat } = await openChat(page, provider.key, 'ollama');
  const source = await (await page.request.get('/api/documents/' + doc.id)).json();
  const section = source.sections.find((s: { title: string }) => s.title === 'El juego');
  const human = await page.context().newPage();
  await human.goto(page.url());
  const surface = human.locator('.amate-prose');
  await expect(surface).toContainText('Atrapa el punto.');
  const cors = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Allow-Private-Network': 'true' };
  let upstream: ServerResponse | undefined;
  function frame(delta: object, finish_reason: string | null = null) {
    upstream!.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');
  }
  const server = createServer(async (req, res) => {
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
    let body = '';
    for await (const chunk of req) body += chunk;
    if (JSON.parse(body).stream !== true) { res.writeHead(400); res.end(); return; }
    res.writeHead(200, { ...cors, 'content-type': 'text/event-stream' }); res.flushHeaders();
    if (upstream) {
      upstream = res; frame({ content: 'La sección cambió durante la edición.' }, 'stop'); res.end('data: [DONE]\n\n'); return;
    }
    upstream = res;
    const args = { id: doc.id, sectionId: section.id, expectedHash: section.hash, operationId: randomUUID() };
    frame({ tool_calls: [{ index: 0, id: 'local-edit', type: 'function', function: { name: 'edit_section',
      arguments: JSON.stringify(args).slice(0, -1) + ',"markdown":"# El juego\\n\\nEl próximo turno 🎲' } }] });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing Ollama test port');
  await page.route('http://127.0.0.1:11434/**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (route.request().url().endsWith('/api/show')) return route.fulfill({ headers: cors, json: { capabilities: ['tools'] } });
    return route.continue({ url: 'http://127.0.0.1:' + address.port + '/v1/chat/completions' });
  });
  try {
    await composer.fill('Reescribe las reglas de esta sección.'); await composer.press('Enter');
    const draft = surface.getByRole('group', { name: 'Escritura en vivo de Amber' });
    await expect(draft).toContainText('El próximo turno 🎲');
    frame({ tool_calls: [{ index: 0, function: { arguments: ' empieza ahora.' } }] });
    await expect(draft).toContainText('🎲 empieza ahora.');
    await surface.focus();
    const original = surface.locator('p').filter({ hasText: 'Atrapa el punto.' });
    await original.click(); await human.keyboard.press('End'); await human.keyboard.insertText(' Regla escrita a mano.');
    await expect(draft).toHaveCount(0);
    await expect(human.locator('.save-status')).toHaveText('Guardado');
    frame({ tool_calls: [{ index: 0, function: { arguments: '"}' } }] }, 'tool_calls');
    upstream!.end('data: [DONE]\n\n');
    await expect(chat.locator('.scriba-markdown')).toContainText('La sección cambió');
    const stored = await (await page.request.get('/api/documents/' + doc.id)).json();
    expect(stored.markdown).toContain('Regla escrita a mano.');
    expect(stored.markdown).not.toContain('próximo turno');
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await human.close(); }
});

test('parallel tools, streamed fragments and a saved document use one stable reply', async ({ page, provider }, info) => {
  await page.setViewportSize({ width: 1440, height: 920 });
  const { chat, launcher, composer, api, doc, history } = await openChat(page, provider.key);
  const source = await (await page.request.get('/api/documents/' + doc.id)).json();
  const section = source.sections.find((s: { title: string }) => s.title === 'El juego');
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  // Hold the real interface reply while the independent document edit commits.
  await page.route('**/scriba?localStep', async route => { await gate; await route.continue(); });
  const savedMarkdown = '# El juego\n\nAtrapa el punto antes de que se acabe el tiempo. Pulsa el punto para sumar.';
  await composer.fill(question); await composer.press('Enter');
  await page.mouse.move(0, 0);
  const step = await provider.step(0);
  const phase = chat.locator('.scriba-phase');
  const phaseDot = phase.locator('i');
  try {
    await expect(phase).toHaveText('Pensando…');
    step.tools([{ name: 'inspect_interface', input: { text: '' } }, { name: 'edit_section', input: {
      id: doc.id, sectionId: section.id, expectedHash: section.hash, markdown: savedMarkdown, operationId: randomUUID(),
    } }]);
    await expect(phase).toHaveText('Actualizando la página…');
    await expect.poll(async () => (await (await page.request.get('/api/documents/' + doc.id)).json()).markdown).toContain('Pulsa el punto');
    await expect(phase).toHaveText('Actualizando la página…');
    await expect(phaseDot).toHaveCSS('animation-duration', '1.8s');
    await expect(launcher).toBeHidden();
    await expect(chat.locator('.scriba-activity, .scriba-result')).toHaveCount(0);
    await chat.screenshot({ path: info.outputPath('01-en-accion.png') });
  } finally { release(); }
  const answer = await provider.step(1);
  answer.startText(); answer.text(firstPart);
  const markdown = chat.locator('.scriba-markdown');
  await expect(markdown).toHaveText(firstPart);
  await expect(phase).toHaveText('Escribiendo…');
  const firstFragment = markdown.locator('[data-offset="0"]');
  await expect(firstFragment).toHaveText(firstPart);
  const firstArrival = await firstFragment.getAttribute('data-arrival');
  await chat.screenshot({ path: info.outputPath('02-escribiendo.png') });
  const author = await chat.locator('.scriba-byline').elementHandle();
  const top = (await markdown.boundingBox())!.y;
  await expect.poll(async () => (await history())[0]?.answer).toBe(firstPart);
  answer.text(lastPart);
  await expect(markdown.locator('[data-offset="' + firstPart.length + '"]')).toHaveText(lastPart);
  // If two frames arrive inside the same fade, the first retains its original timestamp.
  expect(await firstFragment.evaluateAll((nodes, arrival) => nodes.every(el => el.getAttribute('data-arrival') === arrival), firstArrival)).toBe(true);
  answer.done();
  await expect(chat.getByRole('button', { name: /Ejemplo de app Ver cambios/ })).toBeVisible();
  await expect(phase).toHaveCount(0);
  expect(await chat.locator('.scriba-byline').evaluate((node, other) => node === other, author)).toBe(true);
  expect((await markdown.boundingBox())!.y).toBe(top);
  await chat.screenshot({ path: info.outputPath('03-terminado.png') });
  const rows = await history();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ answer: firstPart + lastPart, state: 'done' });
  const saved = rows[0].steps.find(s => s.tool === 'edit_section')!;
  expect((await (await page.request.get(api + '?receipt=' + rows[0].requestId + '&step=' + saved.id)).json()).changes[0].current).toContain('Pulsa el punto');
  await chat.getByRole('button', { name: /Ejemplo de app Ver cambios/ }).click();
  const review = page.getByRole('dialog', { name: 'Ejemplo de app' });
  await expect(review).toContainText('Pulsa el punto');
  await review.getByRole('button', { name: 'Cerrar' }).click();
  const details = await viewActivity(page, chat.locator('.scriba-reply'));
  await expect(details.getByText('Editar una sección')).toBeVisible();
  await details.getByRole('button', { name: 'Cerrar' }).click();
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(chat.locator('.scriba-panel')).toHaveCSS('background-color', 'rgb(32, 33, 31)');
  await expect(chat.getByRole('textbox')).toBeInViewport();
  await expect(chat.getByRole('combobox', { name: 'Añadir adjunto' })).toBeInViewport();
  await expect(chat.getByRole('button', { name: 'Enviar mensaje' })).toBeInViewport();
  await expect(chat.locator('.scriba-compose').getByRole('combobox')).toHaveCount(1);
  await chat.screenshot({ path: info.outputPath('04-movil-oscuro.png') });
});

test('stream recovery preserves Markdown, reading position and the next draft when stopped', async ({ page, provider }) => {
  const { chat, composer, api, doc, launcher, history } = await openChat(page, provider.key);
  const attach = chat.getByRole('combobox', { name: 'Añadir adjunto' });
  await attach.press('Enter');
  await expect(page.getByRole('option', { name: /Adjuntar archivo/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(attach).toBeFocused();
  await expect(chat.getByRole('button', { name: 'Dictar mensaje' })).toBeEnabled();
  const submitted = page.waitForRequest(r => r.url().endsWith(api) && r.method() === 'POST');
  await composer.fill('Escribe las instrucciones completas.'); await composer.press('Enter');
  expect((await submitted).postDataJSON().documentId).toBe(doc.id);
  const stream = await provider.step(0);
  await chat.getByRole('button', { name: 'Opciones de conversación' }).click();
  await expect(page.getByRole('menuitemcheckbox', { name: 'Usar memoria en este chat' })).toBeDisabled();
  await page.keyboard.press('Escape');
  stream.startText();
  const text = Array.from({ length: 35 }, (_, i) => 'Párrafo ' + i + '.').join('\n\n');
  stream.text(text);
  const viewport = chat.getByRole('region', { name: 'Conversación con Amber' });
  await expect(chat.locator('.scriba-markdown')).toContainText('Párrafo 34.');
  await expect.poll(() => viewport.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(5);
  await viewport.focus(); await viewport.press('Home');
  const jump = chat.getByRole('button', { name: 'Ir al final' });
  await expect(jump).toBeVisible();
  await expect.poll(() => viewport.evaluate(el => el.scrollTop)).toBe(0);
  await viewport.evaluate(el => el.scrollTo({ top: 180, behavior: 'instant' }));
  await expect.poll(() => viewport.evaluate(el => el.scrollTop)).toBe(180);
  const position = await viewport.evaluate(el => el.scrollTop);
  stream.text('\n\n**Reglas**\n\n```js\nconst puntos =');
  const code = chat.locator('pre code');
  await expect(code).toContainText('const puntos =');
  const firstCode = await code.elementHandle();
  stream.text(' 1;\n```\n\n[Guía](/app)');
  await expect(code).toContainText('const puntos = 1;');
  expect(await code.evaluate((el, previous) => el === previous, firstCode)).toBe(true);
  await expect(chat.getByRole('link', { name: 'Guía' })).toBeAttached();
  expect(await viewport.evaluate(el => el.scrollTop)).toBe(position);
  expect((await jump.boundingBox())!.y).toBeGreaterThanOrEqual((await viewport.boundingBox())!.y + (await viewport.boundingBox())!.height - 1);
  await jump.click();
  await expect.poll(() => viewport.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(5);
  const partial = (await chat.locator('.scriba-markdown').innerText()).trim();
  await expect.poll(async () => (await history())[0]?.answer).toContain('[Guía]');
  await page.reload(); await launcher.click();
  await chat.getByRole('button', { name: 'Volver al último chat' }).click();
  await expect(chat.locator('.scriba-markdown')).toHaveText(partial, { useInnerText: true });
  await expect(chat.locator('.scriba-markdown [data-arrival]')).toHaveCount(0);
  await composer.fill('Mi siguiente pregunta');
  await chat.getByRole('button', { name: 'Detener respuesta' }).click();
  await expect(chat.locator('.scriba-incomplete')).toContainText('Respuesta detenida.');
  await expect(composer).toHaveValue('Mi siguiente pregunta');
  const rows = await history();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ state: 'failed', stopRequested: true });
  expect(rows[0].answer).toContain('const puntos = 1;');
});

test('a rejected submission restores only an empty composer', async ({ page, provider }) => {
  const { composer, api, chat } = await openChat(page, provider.key);
  for (const nextDraft of ['', 'Segundo borrador']) {
    const pending = page.waitForEvent('request', request => request.url().endsWith(api) && request.method() === 'POST');
    let rejectSubmission!: () => void;
    const gate = new Promise<void>(resolve => { rejectSubmission = resolve; });
    await page.route('**' + api, async route => {
      await gate;
      await route.fulfill({ status: 409, json: { error: { message: 'Solicitud rechazada' } } });
    }, { times: 1 });
    await composer.fill('Primera pregunta');
    await composer.press('Enter');
    await pending;
    try {
      await expect(composer).toHaveValue('');
      if (nextDraft) await composer.fill(nextDraft);
    } finally {
      rejectSubmission();
    }
    await expect(chat.getByText('Solicitud rechazada')).toBeVisible();
    await expect(composer).toHaveValue(nextDraft || 'Primera pregunta');
  }
});

test('provider failure keeps the question in history and leaves the mobile composer empty', async ({ page, provider }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { chat, composer, history } = await openChat(page, provider.key);
  const question = 'Explica las reglas en dos frases.';
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await composer.fill(question);
  await chat.getByRole('button', { name: 'Enviar mensaje' }).click();
  const stream = await provider.step(0);
  await expect(composer).toHaveValue('');
  stream.startText(); stream.text('Cada jugador comienza con tres puntos.');
  await expect(chat.locator('.scriba-markdown')).toHaveText('Cada jugador comienza con tres puntos.');
  expect(await chat.locator('.scriba-markdown').evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);
  stream.fail();
  await expect(chat.getByRole('button', { name: 'Continuar la consulta' })).toBeVisible();
  await expect(chat.locator('.scriba-question')).toContainText(question);
  await expect(composer).toHaveValue('');
  await expect(chat.locator('.scriba-incomplete')).toBeVisible();
  expect((await history())[0]).toMatchObject({ state: 'failed', answer: 'Cada jugador comienza con tres puntos.' });
});

test('answers at three registration cutoffs and opens the corrected historical event from chat', async ({ page, provider }, info) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const values = ['30 días', '15 días', '20 días'];
  const { doc, chat, composer } = await openChat(page, provider.key, 'key', {
    title: 'Condiciones de Cliente A',
    markdown: '# Borrador pendiente de 99 días\n\n' + values.map(value => 'El plazo de pago es de ' + value + '.').join('\n\n'),
  });
  const base = '/api/documents/' + doc.id + '/temporal';
  const source = await (await page.request.get(base + '/source')).json();
  const receipts: { eventId: string; recordedAt: string; topicId: string }[] = [];
  for (const [i, value] of values.entries()) {
    const { blockId, blockHash, text } = source.paragraphs[i];
    const created = await page.request.post(base, { headers, data: {
      kind: i === 2 ? 'correct' : 'set', operationId: randomUUID(), expectedTopicRevision: i, value,
      ...(i ? { topicId: receipts[0].topicId } : { name: 'Plazo de pago' }),
      ...(i === 2 && { previousId: receipts[1].eventId, reason: 'Corrección de captura' }),
      validFrom: i === 0 ? '2025-10-01' : '2025-11-01', expectedContentRevision: source.revision, blockId, blockHash,
      quote: text, quoteStart: 0,
    } });
    expect(created.ok()).toBe(true);
    receipts.push(await created.json());
  }
  for (const [i, { eventId, recordedAt }] of receipts.entries()) {
    await composer.fill('¿Qué plazo de pago aplicaba el 5 de noviembre de 2025 según lo registrado hasta ' + recordedAt + '?');
    await chat.getByRole('button', { name: 'Enviar mensaje' }).click();
    const first = await provider.step(2 * i);
    expect(JSON.stringify(first.request.messages)).not.toContain('99 días');
    first.tools([{ name: 'query_temporal_memory', input: { query: 'Plazo de pago', validAt: '2025-11-05', knownAt: recordedAt } }]);
    const result = await provider.step(2 * i + 1);
    const evidence = JSON.stringify(result.request.messages);
    expect(evidence).toContain(eventId);
    expect(evidence).toContain('El plazo de pago es de ' + values[i] + '.');
    for (const other of receipts) if (other.recordedAt > recordedAt) expect(evidence).not.toContain(other.eventId);
    result.startText();
    result.text('Según el registro consultado, el plazo era de ' + values[i] + '.');
    result.done();
    await expect(chat.locator('a[href*="' + eventId + '"]')).toBeVisible();
    await expect(chat.getByRole('button', { name: 'Detener respuesta' })).toHaveCount(0);
  }
  const viewport = chat.getByRole('region', { name: 'Conversación con Amber' });
  await viewport.focus();
  await viewport.press('End');
  await expect(chat.locator('a[href*="' + receipts[2].eventId + '"]')).toBeInViewport();
  await page.screenshot({ path: info.outputPath('temporal-chat.png') });
  await chat.locator('a[href*="' + receipts[1].eventId + '"]').click();
  await expect(page.locator('.temporal-proof')).toContainText('El plazo de pago es de 15 días.');
  await expect(page.locator('.temporal-topics')).toContainText('15 días');
  await expect(page.locator('.temporal-line')).not.toContainText('Corrección de captura');
});
