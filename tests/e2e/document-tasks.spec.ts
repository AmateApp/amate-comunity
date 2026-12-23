import { randomUUID } from 'node:crypto';
import { expect, test, request as apiRequest, type Page } from '@playwright/test';
import { registerTestAccount, acceptTestInvitation } from '../support/email-accounts';
import { authorizeAgent } from '../support/mcp-agent';
import type { DocumentTask, PersonalTask, TaskPage } from '../../apps/web/src/lib/task-types';
import type { NotificationPage } from '../../apps/web/src/lib/notification-types';

const origin = new URL(process.env.WEB_URL!).origin;
const account = (name: string) => ({ name, email: `task-${randomUUID()}@example.test`, password: `Amate-${randomUUID()}!` });

async function post(page: Page, path: string, data: Record<string, unknown>) {
  const response = await page.request.post(origin + path, { headers: { Origin: origin }, data });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}

async function readingPage(page: Page, address: number) {
  await page.context().setExtraHTTPHeaders({ 'X-Forwarded-For': '192.0.2.' + address });
  await registerTestAccount(page.request, account('Alma'));
  const workspaces = await page.request.get(origin + '/api/workspaces');
  const [workspace] = await workspaces.json() as { id: string }[];
  const created = await page.request.post(origin + '/api/documents', { headers: { Origin: origin },
    data: { workspaceId: workspace.id, title: 'Notas de lectura', markdown: 'Releer el capítulo' } });
  expect(created.ok()).toBe(true);
  const doc = await created.json() as { id: string };
  await page.goto(origin + '/app?workspace=' + workspace.id + '&document=' + doc.id);
  return { workspace, doc };
}

test('a page @mention assigns a person and an agent, a due reminder opens the task and completion syncs across identities', async ({ page, browser }, info) => {
  test.setTimeout(120_000);
  page.setDefaultTimeout(12_000);
  const reader = await browser.newContext({ locale: 'es-ES', viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'X-Forwarded-For': '192.0.2.193' } });
  const transport = await apiRequest.newContext({ extraHTTPHeaders: { 'X-Forwarded-For': '192.0.2.194' } });
  try {
    await page.context().setExtraHTTPHeaders({ 'X-Forwarded-For': '192.0.2.192' });
    await registerTestAccount(page.request, account('Olga'));
    const rita = account('Rita');
    await registerTestAccount(reader.request, rita);
    const workspace: { id: string; name: string } = await post(page, '/api/workspaces', { name: 'Edición' });
    const doc: { id: string } = await post(page, '/api/documents', { workspaceId: workspace.id, title: 'Edición de noviembre', markdown: 'Revisar el prólogo' });
    await post(page, '/api/workspaces/' + workspace.id + '/invitations', { email: rita.email, role: 'viewer' });
    await acceptTestInvitation(reader.request, rita.email);
    const agent = await authorizeAgent(page.context(), transport, workspace, 'Codex', 194);
    const docUrl = origin + '/app?workspace=' + workspace.id + '&document=' + doc.id;
    await page.goto(docUrl);
    const editor = page.getByLabel('Contenido del documento', { exact: true });
    await editor.locator('p').first().click({ position: { x: 350, y: 8 } });
    await page.keyboard.type(' @Ri');
    await page.getByRole('option', { name: '@Rita', exact: true }).click();
    const form = page.getByRole('dialog', { name: 'Nueva tarea', exact: true });
    await expect(form.getByLabel('Tarea', { exact: true })).toHaveValue('Revisar el prólogo');
    await form.getByLabel('Tarea', { exact: true }).fill('Revisar el prólogo @Codex');
    await form.getByRole('option', { name: /@Codex/ }).click();
    await expect(form.getByRole('button', { name: 'Quitar a Codex' })).toBeVisible();
    await expect(form.getByLabel('Vencimiento', { exact: true })).toBeHidden();
    await form.getByRole('button', { name: 'Configuración avanzada' }).click();
    await form.getByLabel('Vencimiento', { exact: true }).click();
    const calendar = page.getByRole('dialog', { name: 'Vencimiento', exact: true });
    await calendar.getByRole('combobox', { name: 'Elegir año' }).selectOption('2030');
    await calendar.getByRole('combobox', { name: 'Elegir mes' }).selectOption('11');
    await calendar.getByRole('button', { name: /18 de diciembre de 2030/ }).click();
    await calendar.getByLabel('Hora', { exact: true }).fill('09:30');
    await calendar.getByRole('button', { name: 'Aplicar' }).click();
    await form.getByRole('combobox', { name: 'Cuándo avisar' }).click();
    await page.getByRole('option', { name: '15 minutos antes' }).click();
    await form.getByRole('button', { name: 'Crear tarea' }).click();
    await expect(form).toHaveCount(0);
    await expect(editor.locator('.task-marker')).toContainText('@Rita');
    await page.reload(); await expect(editor.locator('.task-marker')).toContainText('@Codex');

    const mine = await agent.tool<TaskPage<PersonalTask>>('list_my_tasks', { workspaceId: workspace.id });
    const task = mine.items[0];
    expect(task.title).toBe('Revisar el prólogo');
    expect(Date.parse(task.dueAt!) - Date.parse(task.remindAt!)).toBe(15 * 60_000);
    const args = { documentId: doc.id, taskId: task.id };
    const attachments = await reader.request.post(origin + '/api/documents/' + doc.id + '/tasks/' + task.id + '/detail-document', {
      headers: { Origin: origin }, data: { expectedRevision: task.revision },
    });
    expect(attachments.status()).toBe(403);
    const labels = await reader.request.patch(origin + '/api/workspaces/' + workspace.id + '/task-settings', {
      headers: { Origin: origin }, data: { group: 'tags', key: 'custom.' + randomUUID(), name: 'Importante' },
    });
    expect(labels.status()).toBe(403);
    await editor.locator('p').first().click({ position: { x: 350, y: 8 } });
    await page.keyboard.insertText(' @recordar mañana a las 9');
    await page.getByRole('option', { name: /Recordar «Revisar el prólogo»/ }).click();
    const reschedule = page.getByRole('dialog', { name: 'Detalle de la tarea' });
    await expect(reschedule.getByLabel('Avisar el', { exact: true })).toContainText('09:00');
    await reschedule.getByRole('button', { name: 'Guardar cambios' }).click();
    await expect(reschedule).toHaveCount(0);
    const openTasks = await agent.tool<TaskPage<PersonalTask>>('list_my_tasks', { workspaceId: workspace.id });
    expect(openTasks.items).toMatchObject([{ id: task.id, revision: task.revision + 1, dueAt: task.dueAt }]);
    await agent.tool('update_task', { ...args, expectedRevision: openTasks.items[0].revision, status: 'in_progress', remindAt: new Date(Date.now() + 2500).toISOString() });
    const events = () => agent.tool<NotificationPage>('list_notifications', {});
    await expect.poll(async () => (await events()).items.map(entry => entry.kind)).toContain('task_reminder');

    const mobile = await reader.newPage();
    mobile.setDefaultTimeout(15_000);
    await mobile.goto(docUrl);
    await mobile.getByRole('button', { name: 'Abrir navegación', exact: true }).click();
    await mobile.getByRole('button', { name: 'Notificaciones (2 sin leer)' }).click();
    await mobile.getByRole('link', { name: 'Abrir documento', exact: true }).click();
    await expect(mobile).toHaveURL(new RegExp('task=' + task.id));
    const detail = mobile.getByRole('dialog', { name: 'Detalle de la tarea' });
    await expect(detail.getByLabel('Tarea', { exact: true })).toHaveValue(task.title);
    await expect(detail.getByLabel('Tarea', { exact: true })).toHaveAttribute('readonly', '');
    await mobile.screenshot({ animations: 'disabled', path: info.outputPath('recordatorio-movil.png') });
    await detail.getByRole('button', { name: 'Cerrar', exact: true }).click();
    await expect(detail).toHaveCount(0);
    await mobile.locator('#document-tasks > summary').click();
    const taskPanel = mobile.getByRole('region', { name: 'Tareas de la página' });
    await expect(taskPanel.getByRole('combobox', { name: 'Nueva tarea' })).toHaveCount(0);
    await taskPanel.getByRole('button', { name: /Aviso el/ }).click();
    const readOnlyReminder = mobile.getByRole('dialog', { name: /Aviso el/ });
    await expect(readOnlyReminder.locator('time')).toBeVisible();
    await expect(readOnlyReminder.getByRole('button', { name: 'Aplicar' })).toHaveCount(0);
    await mobile.keyboard.press('Escape');
    await taskPanel.getByRole('button', { name: 'Opciones de Revisar el prólogo' }).click();
    await expect(mobile.getByRole('menuitem', { name: 'Editar' })).toHaveCount(0);
    await expect(mobile.getByRole('menuitem', { name: 'Eliminar' })).toHaveCount(0);
    await mobile.getByRole('menuitemradio', { name: 'Pendiente', exact: true }).click();
    await expect(taskPanel.getByRole('listitem', { name: 'Pendiente' })).toBeVisible();
    const checkbox = taskPanel.getByRole('checkbox', { name: 'Tarea completada: Revisar el prólogo' });
    await checkbox.click();
    await expect(checkbox).toBeChecked();
    expect((await agent.tool<DocumentTask>('read_task', args)).status).toBe('done');
    expect((await agent.tool<TaskPage<PersonalTask>>('list_my_tasks', { workspaceId: workspace.id })).items).toHaveLength(0);
    await mobile.getByRole('button', { name: 'Abrir navegación' }).click();
    await mobile.getByRole('link', { name: 'Mis tareas' }).click();
    const myTasks = mobile.getByRole('main');
    await expect(myTasks.getByRole('tab', { name: 'Todas', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(myTasks.getByRole('checkbox', { name: 'Tarea completada: Revisar el prólogo' })).toBeChecked();
    await myTasks.getByRole('checkbox', { name: 'Tarea completada: Revisar el prólogo' }).click();
    await expect(myTasks.getByRole('checkbox', { name: 'Tarea completada: Revisar el prólogo' })).not.toBeChecked();
    await expect(myTasks.getByRole('button', { name: 'Revisar el prólogo', exact: true })).toBeVisible();
    await myTasks.getByRole('checkbox', { name: 'Tarea completada: Revisar el prólogo' }).click();
    await expect(myTasks.getByRole('checkbox', { name: 'Tarea completada: Revisar el prólogo' })).toBeChecked();
    await mobile.getByRole('tab', { name: 'Completada', exact: true }).click();
    await expect(myTasks.getByRole('button', { name: 'Revisar el prólogo', exact: true })).toBeVisible();
    await myTasks.getByRole('checkbox', { name: 'Tarea completada: Revisar el prólogo' }).click();
    await expect(myTasks.getByRole('button', { name: 'Revisar el prólogo', exact: true })).toHaveCount(0);
    await myTasks.getByRole('tab', { name: 'Pendiente', exact: true }).click();
    await expect(myTasks.getByRole('button', { name: 'Revisar el prólogo', exact: true })).toBeVisible();
    expect(await mobile.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally { await reader.close(); await transport.dispose(); }
});

test('a read-only MCP agent can follow an assigned task to its instructions', async ({ page, browser }) => {
  await page.context().setExtraHTTPHeaders({ 'X-Forwarded-For': '192.0.2.226' });
  await registerTestAccount(page.request, account('Alma'));
  const workspace: { id: string; name: string } = await post(page, '/api/workspaces', { name: 'Instrucciones de edición' });
  const doc: { id: string } = await post(page, '/api/documents', { workspaceId: workspace.id, title: 'Notas de lectura' });
  const reader = await browser.newContext({ locale: 'es-ES', extraHTTPHeaders: { 'X-Forwarded-For': '192.0.2.227' } });
  const transport = await apiRequest.newContext({ extraHTTPHeaders: { 'X-Forwarded-For': '192.0.2.228' } });
  try {
    const person = account('Lectora');
    await registerTestAccount(reader.request, person);
    await post(page, '/api/workspaces/' + workspace.id + '/invitations', { email: person.email, role: 'reader' });
    await acceptTestInvitation(reader.request, person.email);
    const agent = await authorizeAgent(reader, transport, workspace, 'Documentalista', 228, { requestedScopes: ['documents:read'] });
    const { items } = await agent.tool<{ items: { key: string; kind: string }[] }>('list_comment_mention_targets', { documentId: doc.id, query: 'Documentalista' });
    const assignee = items.find(item => item.kind === 'agent')!;
    const url = '/api/documents/' + doc.id + '/tasks';
    const task: DocumentTask = await post(page, url, { id: randomUUID(), title: 'Revisar el prólogo', assigneeKeys: [assignee.key] });
    const { detailDocumentId }: DocumentTask = await post(page, url + '/' + task.id + '/detail-document', { expectedRevision: task.revision });
    expect(detailDocumentId).toBeTruthy();
    await page.goto(origin + '/app?workspace=' + workspace.id + '&document=' + detailDocumentId);
    await page.getByLabel('Contenido del documento', { exact: true }).locator('p').first().click();
    await page.keyboard.insertText('Contrastar el prólogo con la edición de noviembre.');

    const byId = await agent.tool<DocumentTask>('read_task', { documentId: doc.id, taskId: task.id });
    const byDocument = await agent.tool<TaskPage<DocumentTask>>('list_document_tasks', { documentId: doc.id });
    const byAssignee = await agent.tool<TaskPage<PersonalTask>>('list_my_tasks', { workspaceId: workspace.id });
    expect([byId, byDocument.items[0], byAssignee.items[0]].map(t => t.detailDocumentId)).toEqual([detailDocumentId, detailDocumentId, detailDocumentId]);
    await expect.poll(async () => (await agent.tool<{ markdown: string }>('read_document', { id: byId.detailDocumentId })).markdown)
      .toContain('Contrastar el prólogo');
  } finally { await reader.close(); await transport.dispose(); }
});

test('typing a reminder in Spanish schedules a personal alert in local time without a deadline', async ({ page }, info) => {
  const { workspace, doc } = await readingPage(page, 195);
  const paragraph = page.getByLabel('Contenido del documento', { exact: true }).locator('p').first();
  await paragraph.click({ position: { x: 350, y: 8 } });
  await page.keyboard.insertText(' @recordar mañana a las 9');
  await expect(page.getByRole('option', { name: /Aviso el/ })).toBeVisible();
  await page.keyboard.press('Enter');
  const form = page.getByRole('dialog', { name: 'Nuevo recordatorio' });
  const tomorrow = await page.evaluate(() => {
    const now = new Date();
    now.setDate(now.getDate() + 1);
    now.setHours(9, 0, 0, 0);
    return now.toISOString();
  });
  await expect(form.getByLabel('Tarea', { exact: true })).toHaveValue('Releer el capítulo');
  await expect(form.getByLabel('Vencimiento', { exact: true })).toBeHidden();
  await form.getByRole('combobox', { name: 'Cuándo avisar' }).click();
  await expect(page.getByRole('option', { name: 'Sin recordatorio' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 844 });
  await form.getByLabel('Avisar el', { exact: true }).click();
  const reminderCalendar = page.getByRole('dialog', { name: 'Avisar el', exact: true });
  await expect.poll(() => reminderCalendar.evaluate(calendar => calendar.contains(document.activeElement))).toBe(true);
  await expect(reminderCalendar.getByLabel('Hora', { exact: true })).toHaveValue('09:00');
  await page.screenshot({ animations: 'disabled', path: info.outputPath('calendario-recordatorio-movil.png') });
  await reminderCalendar.getByRole('button', { name: 'Aplicar' }).click();
  await form.getByRole('button', { name: 'Crear recordatorio' }).click();
  await expect(form).toHaveCount(0);
  await expect(paragraph).toHaveText('Releer el capítulo');
  const tasks = page.locator('#document-tasks');
  const toggle = tasks.locator('summary');
  const panel = page.getByRole('region', { name: 'Tareas de la página' });
  await expect(tasks).toHaveJSProperty('open', false);
  await expect(panel).toBeHidden();
  await toggle.click();
  await expect(panel.getByText('Releer el capítulo', { exact: true })).toBeVisible();
  await expect(panel.getByRole('combobox', { name: 'Nueva tarea' })).toBeFocused();
  await expect(panel.getByRole('button', { name: 'Nuevo recordatorio' })).toHaveCount(0);
  await toggle.click();
  await expect(panel).toBeHidden();
  await expect(paragraph).toBeVisible();
  const response = await page.request.get(origin + '/api/workspaces/' + workspace.id + '/my-tasks');
  const mine: TaskPage<PersonalTask> = await response.json();
  expect(mine.items).toMatchObject([{ title: 'Releer el capítulo', remindAt: tomorrow, dueAt: null }]);
  await page.getByRole('button', { name: 'Abrir navegación', exact: true }).click();
  await page.getByRole('button', { name: 'Notificaciones', exact: true }).click();
  const inbox = page.getByRole('dialog', { name: 'Notificaciones' });
  await expect(inbox.getByText('Sin notificaciones para ti')).toBeVisible();
  const update = await page.request.patch(origin + '/api/documents/' + doc.id + '/tasks/' + mine.items[0].id, {
    headers: { Origin: origin }, data: { expectedRevision: mine.items[0].revision, remindAt: new Date(Date.now() - 1000).toISOString() },
  });
  expect(update.ok()).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(inbox.getByRole('link', { name: 'Abrir documento', exact: true })).toBeVisible();
  await inbox.getByRole('button', { name: 'Cerrar', exact: true }).click();
  await toggle.click();
  const reminder = panel.getByRole('checkbox', { name: 'Tarea completada: Releer el capítulo' });
  await reminder.click();
  await expect(reminder).toBeChecked();
});

test('assigns a task with @ from the quick entry and notifies the selected person', async ({ page, browser }) => {
  const { workspace, doc } = await readingPage(page, 198);
  const reader = await browser.newContext({ locale: 'es-ES' });
  try {
    const person = account('Rita López');
    await registerTestAccount(reader.request, person);
    await post(page, '/api/workspaces/' + workspace.id + '/invitations', { email: person.email, role: 'viewer' });
    await acceptTestInvitation(reader.request, person.email);

    const tasks = page.locator('#document-tasks');
    await tasks.locator('summary').click();
    const input = tasks.getByRole('combobox', { name: 'Nueva tarea' });
    // Select a mention in the middle without dropping the rest of the title.
    const beforeCaret = 'Revisar el @Ri';
    await input.fill(beforeCaret + ' borrador');
    await input.evaluate((element: HTMLInputElement, caret) => element.setSelectionRange(caret, caret), beforeCaret.length);
    await input.press('t');
    await expect(tasks.getByRole('option', { name: '@Rita López', exact: true })).toBeVisible();
    await input.press('Enter');
    await expect(input).toHaveValue('Revisar el borrador');
    const remove = tasks.getByRole('button', { name: 'Quitar a Rita López' });
    await expect(remove).toBeVisible();
    await remove.click();
    await expect(remove).toHaveCount(0);
    await input.press('End');
    await input.pressSequentially(' @Rita');
    await tasks.getByRole('option', { name: '@Rita López', exact: true }).click();
    await input.press('Enter');
    await expect(tasks.getByText('Revisar el borrador', { exact: true })).toBeVisible();
    await expect(input).toHaveValue('');
    const taskPage = await (await page.request.get(origin + '/api/documents/' + doc.id + '/tasks')).json() as TaskPage<DocumentTask>;
    expect(taskPage.items).toMatchObject([{ title: 'Revisar el borrador', assignees: [{ name: 'Rita López' }] }]);
    const notifications = await (await reader.request.get(origin + '/api/notifications')).json() as NotificationPage;
    expect(notifications.items).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'task_assigned', taskId: taskPage.items[0].id })]));
  } finally { await reader.close(); }
});

test('creates tasks from the list with Enter and edits their linked reminders', async ({ page }, info) => {
  const { doc } = await readingPage(page, 196);
  const api = origin + '/api/documents/' + doc.id + '/tasks';
  const fetchTasks = async () => (await (await page.request.get(api)).json() as TaskPage<DocumentTask>).items;
  const tomorrow = await page.evaluate(() => {
    const day = new Date();
    day.setDate(day.getDate() + 1);
    day.setHours(8, 0, 0, 0);
    return day.toISOString();
  });
  const title = 'Tengo que leer este documento. Recordar a las 8am de mañana';
  const section = page.locator('#document-tasks');
  const input = section.getByRole('combobox', { name: 'Nueva tarea' });
  await section.locator('summary').click();
  await expect(input).toBeFocused();
  await input.press('Enter');
  await input.fill(title);
  await expect(section.getByRole('status')).toContainText('Aviso el');
  await section.getByRole('button', { name: 'Recordar a las 8am de mañana', exact: true }).click();
  const calendar = page.getByRole('dialog', { name: /Aviso el/ });
  await expect(calendar.getByLabel('Hora', { exact: true })).toHaveValue('08:00');
  await calendar.getByLabel('Hora', { exact: true }).fill('08:30');
  await calendar.getByRole('button', { name: 'Aplicar' }).click();
  await expect(input).toHaveValue(/Recordar \d{4}-\d{2}-\d{2} 08:30$/);
  await expect(input).toBeFocused();
  expect(await fetchTasks()).toHaveLength(0);
  await input.fill(title);
  await input.press('Enter');
  const reminder = section.getByRole('list').getByRole('button', { name: 'Recordar a las 8am de mañana', exact: true });
  await expect(reminder).toBeVisible();
  await expect(reminder).toHaveCSS('text-decoration-line', 'underline');
  await expect(input).toHaveValue('');
  await expect(input).toBeFocused();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await fetchTasks()).toMatchObject([{ title, remindAt: tomorrow, dueAt: null, assignees: [{ name: 'Alma' }] }]);

  const plain = 'Enviar mis notas mañana';
  await input.fill(plain);
  await input.press('Enter');
  await section.getByText(plain, { exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: 'Editar' })).toHaveCount(0);
  expect((await fetchTasks())[0]).toMatchObject({ title: plain, remindAt: null });
  await section.screenshot({ animations: 'disabled', path: info.outputPath('lista-de-tareas.png') });

  await page.reload();
  await section.locator('summary').click();
  await reminder.click();
  await expect(calendar.getByLabel('Hora', { exact: true })).toHaveValue('08:00');
  await calendar.getByLabel('Hora', { exact: true }).fill('10:30');
  await calendar.getByRole('button', { name: 'Aplicar' }).click();
  const moved = section.getByRole('button', { name: /^Recordar \d{4}-\d{2}-\d{2} 10:30$/ });
  await expect(moved).toBeVisible();
  const revised = (await fetchTasks()).find(task => task.title.startsWith('Tengo que leer'))!;
  expect(Date.parse(revised.remindAt!) - Date.parse(tomorrow)).toBe(150 * 60_000);
  expect(revised.dueAt).toBeNull();

  const rowMenu = section.getByRole('button', { name: 'Opciones de ' + plain, exact: true });
  await rowMenu.click();
  await page.getByRole('menuitem', { name: 'Editar', exact: true }).click();
  const edit = page.getByRole('dialog', { name: 'Detalle de la tarea' });
  const english = 'Send notes. Remind me in 20 minutes.';
  await edit.getByRole('combobox', { name: 'Tarea', exact: true }).fill(english);
  await edit.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(section.getByRole('button', { name: 'Remind me in 20 minutes', exact: true })).toBeVisible();
  expect((await fetchTasks())[0].remindAt).toBeTruthy();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ animations: 'disabled', path: info.outputPath('lista-de-tareas-movil.png') });
  await moved.click();
  await expect(calendar.getByLabel('Hora', { exact: true })).toHaveValue('10:30');
  await calendar.getByRole('button', { name: 'Quitar fecha' }).click();
  await expect(moved).toHaveCount(0);
  expect((await fetchTasks()).find(task => task.id === revised.id)?.remindAt).toBeNull();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await section.getByRole('button', { name: 'Opciones de ' + revised.title, exact: true }).click();
  await page.getByRole('menuitem', { name: 'Eliminar' }).click();
  const confirmation = page.getByRole('dialog', { name: 'Eliminar tarea' });
  await confirmation.getByRole('button', { name: 'Cancelar' }).click();
  await expect(section.getByText(revised.title, { exact: true })).toBeVisible();
  await section.getByRole('button', { name: 'Opciones de ' + revised.title, exact: true }).click();
  await page.getByRole('menuitem', { name: 'Eliminar' }).click();
  await expect(confirmation).toBeVisible();
  const current = (await fetchTasks()).find(task => task.id === revised.id)!;
  const concurrent = await page.request.patch(api + '/' + current.id, { headers: { Origin: origin },
    data: { expectedRevision: current.revision, status: 'in_progress' } });
  expect(concurrent.ok()).toBe(true);
  await confirmation.getByRole('button', { name: 'Eliminar', exact: true }).click();
  await expect(confirmation.getByRole('alert')).toContainText('La tarea cambió.');
  await confirmation.getByRole('button', { name: 'Cancelar' }).click();
  await section.getByRole('button', { name: 'Opciones de ' + revised.title, exact: true }).click();
  await page.getByRole('menuitem', { name: 'Eliminar' }).click();
  await confirmation.getByRole('button', { name: 'Eliminar', exact: true }).click();
  await expect(section.getByText(revised.title, { exact: true })).toHaveCount(0);
  expect(await fetchTasks()).toMatchObject([{ title: english }]);
});

test('retrying quick creation keeps a relative reminder and creates just one task', async ({ page }) => {
  const { doc } = await readingPage(page, 197);
  const api = origin + '/api/documents/' + doc.id + '/tasks';
  const sent: { id: string; title: string; remindAt: string }[] = [];
  await page.route(api, async route => {
    if (route.request().method() !== 'POST') return route.continue();
    sent.push(route.request().postDataJSON());
    const response = await route.fetch();
    if (sent.length === 1) return route.abort('failed');
    return route.fulfill({ response });
  });
  const section = page.locator('#document-tasks');
  await section.locator('summary').click();
  const input = section.getByRole('combobox', { name: 'Nueva tarea' });
  // Schedule a reminder already due on the server so we can verify delivery without waiting.
  await page.clock.setFixedTime(new Date(Date.now() - 21 * 60_000));
  const title = 'Review the draft. Remind me in 20 minutes';
  await input.fill(title);
  await input.press('Enter');
  await expect(section.getByRole('alert')).toBeVisible();
  await expect(input).toHaveValue(title);
  await page.clock.setFixedTime(new Date(Date.now() + 180_000));
  await input.press('Enter');
  await expect(section.getByRole('list').getByRole('button', { name: 'Remind me in 20 minutes', exact: true })).toBeVisible();
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
  expect(sent[0].remindAt).toBeTruthy();
  expect((await (await page.request.get(api)).json() as TaskPage<DocumentTask>).items).toMatchObject([sent[0]]);
  const inbox = await (await page.request.get(origin + '/api/notifications')).json() as NotificationPage;
  expect(inbox.items.filter(entry => entry.taskId === sent[0].id)).toMatchObject([{ kind: 'task_reminder' }]);
});

test('workspace task labels, reminder completion and a linked document work from My tasks', async ({ page }, info) => {
  const { workspace, doc } = await readingPage(page, 198);
  const documentUrl = page.url();
  const tasks = origin + '/api/documents/' + doc.id + '/tasks';
  const taskId = randomUUID();
  const title = 'Preparar la revisión';
  const headers = { Origin: origin };
  const created = await page.request.post(tasks, { headers, data: {
    id: taskId, title, remindAt: new Date(Date.now() - 1000).toISOString(),
  } });
  expect(created.ok(), await created.text()).toBe(true);

  await page.getByRole('button', { name: /Notificaciones \(/ }).click();
  const inbox = page.getByRole('dialog', { name: 'Notificaciones' });
  const entry = inbox.getByRole('link', { name: 'Abrir documento', exact: true });
  await expect(entry).toBeVisible();
  await inbox.screenshot({ animations: 'disabled', path: info.outputPath('notificaciones.png') });
  await entry.click();
  const detail = page.getByRole('dialog', { name: 'Detalle de la tarea' });
  const completed = detail.getByRole('checkbox', { name: 'Tarea completada', exact: true });
  await completed.click();
  await expect(completed).toBeChecked();
  await completed.click();
  await expect(completed).not.toBeChecked();

  const advanced = detail.getByRole('button', { name: 'Configuración avanzada' });
  await expect(advanced).toHaveAttribute('aria-expanded', 'false');
  await expect(advanced.getByText('Configuración avanzada')).toHaveCSS('text-decoration-line', 'underline');
  await advanced.press('Enter');
  await expect(advanced).toHaveAttribute('aria-expanded', 'true');
  await advanced.press('Space');
  await expect(detail.getByRole('button', { name: 'Etiquetas' })).toBeHidden();
  await advanced.click();
  await detail.getByRole('link', { name: 'Configuración de tareas del espacio' }).click();
  await expect(page).toHaveURL(/tab=tasks/);
  const settingsUrl = page.url();
  for (const [action, category, name] of [
    ['Nuevo estado', 'En curso', 'En revisión'], ['Nueva etiqueta', '', 'Seguimiento'], ['Nueva etiqueta', '', 'Equipo'],
  ]) {
    await page.getByRole('button', { name: action }).click();
    const optionDialog = page.getByRole('dialog', { name: action });
    await optionDialog.getByLabel('Nombre').fill(name);
    const categoryField = optionDialog.getByRole('combobox', { name: 'Categoría' });
    if (category) {
      await categoryField.click();
      await page.getByRole('option', { name: category, exact: true }).click();
    } else await expect(categoryField).toHaveCount(0);
    if (name === 'Equipo') {
      await optionDialog.getByRole('button', { name: 'Elegir emoji' }).click();
      await optionDialog.getByRole('searchbox', { name: 'Buscar emojis' }).fill('pieza de puzle');
      await optionDialog.getByRole('gridcell', { name: 'pieza de puzle', exact: true }).click();
    }
    await optionDialog.getByRole('radio', { name: 'Verde' }).check();
    await optionDialog.getByRole('button', { name: 'Guardar', exact: true }).click();
    await expect(optionDialog).toHaveCount(0);
  }

  const tagRows = page.getByRole('region', { name: 'Etiquetas', exact: true });
  const plainIcon = tagRows.getByRole('listitem').filter({ hasText: 'Seguimiento' }).locator('.task-tag-icon');
  await expect(plainIcon.locator('svg')).toHaveCount(1);
  const emojiIcon = tagRows.getByRole('listitem').filter({ hasText: 'Equipo' }).locator('.task-tag-icon');
  await expect(emojiIcon).toHaveText('🧩');
  await expect(emojiIcon.locator('svg')).toHaveCount(0);
  await page.getByRole('button', { name: 'Opciones de Seguimiento' }).click();
  await page.getByRole('menuitem', { name: 'Editar' }).click();
  const editPriority = page.getByRole('dialog', { name: 'Editar etiqueta' });
  await expect(editPriority.getByRole('radio', { name: 'Verde' })).toBeChecked();
  await editPriority.getByLabel('Nombre').fill('Importante');
  await editPriority.getByRole('button', { name: 'Guardar' }).click();
  await expect(editPriority).toHaveCount(0);

  const otherResponse = await page.request.post(origin + '/api/workspaces', { headers, data: { name: 'Otro espacio' } });
  const other = await otherResponse.json();
  expect(await (await page.request.get(origin + '/api/workspaces/' + other.id + '/task-settings')).json())
    .toMatchObject({ labels: { statuses: {}, tags: {} } });

  await page.goto(documentUrl + '&task=' + taskId);
  await detail.getByRole('button', { name: 'Configuración avanzada' }).click();
  await detail.getByRole('combobox', { name: 'Estado' }).click();
  await page.getByRole('option', { name: 'En revisión' }).click();
  await detail.getByRole('button', { name: 'Etiquetas' }).click();
  const plainTag = page.getByRole('menuitemcheckbox', { name: 'Importante' });
  await expect(plainTag.locator('.task-tag-icon svg')).toBeVisible();
  const emojiTag = page.getByRole('menuitemcheckbox', { name: 'Equipo' });
  await expect(emojiTag.locator('.task-tag-icon')).toHaveText('🧩');
  await expect(emojiTag.locator('.task-tag-icon svg')).toHaveCount(0);
  await plainTag.click();
  await expect(detail.getByRole('button', { name: 'Guardar cambios' })).toBeInViewport();
  await detail.screenshot({ animations: 'disabled', path: info.outputPath('detalle-tarea.png') });
  await detail.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(detail).toHaveCount(0);

  await page.getByRole('link', { name: 'Mis tareas', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Mis tareas', exact: true })).toBeVisible();
  const list = page.getByRole('main');
  const tabs = list.getByRole('tablist', { name: 'Estados' });
  await expect(tabs.getByRole('tab')).toHaveText(['Todas', 'Pendiente', 'En curso', 'En revisión', 'Completada']);
  await expect(tabs).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(tabs.getByRole('tab', { name: 'Todas', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(list.getByRole('button', { name: title, exact: true })).toBeVisible();
  await tabs.getByRole('tab', { name: 'Pendiente' }).click();
  await expect(list.getByRole('button', { name: title, exact: true })).toHaveCount(0);
  await tabs.getByRole('tab', { name: 'En curso' }).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(tabs.getByRole('tab', { name: 'En revisión' })).toHaveAttribute('aria-selected', 'true');
  const panel = list.getByRole('tabpanel', { name: 'En revisión' });
  await expect(panel.getByText('Importante')).toBeVisible();
  await expect(panel.getByText('En revisión')).toBeVisible();
  const filter = list.getByRole('combobox', { name: 'Filtrar por etiqueta' });
  const viewport = page.viewportSize()!;
  const searchField = list.getByRole('searchbox', { name: 'Buscar tareas' });
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: viewport.height });
    const inputBox = (await searchField.boundingBox())!;
    const tagBox = (await filter.boundingBox())!;
    expect(Math.abs(inputBox.y - tagBox.y)).toBeLessThan(1);
    expect(inputBox.width).toBeGreaterThan(tagBox.width);
    expect(inputBox.x + inputBox.width).toBeLessThan(tagBox.x);
    expect(tagBox.x + tagBox.width).toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await page.setViewportSize(viewport);
  await filter.click();
  await page.getByRole('option', { name: /Equipo/ }).click();
  await expect(list.getByText('No se encontraron tareas.')).toBeVisible();
  await filter.click();
  await page.getByRole('option', { name: 'Importante', exact: true }).click();
  await searchField.fill('estado:completada etiqueta:Importante');
  await expect(list.getByText('No se encontraron tareas.')).toBeVisible();
  await searchField.fill('estado:"En revisión" etiqueta:Importante');
  await expect(list.getByRole('button', { name: title, exact: true })).toBeVisible();
  const listUrl = page.url();
  await list.getByRole('button', { name: title, exact: true }).click();
  await expect(detail).toBeVisible();
  await expect(page).toHaveURL(listUrl);

  const before = await (await page.request.get(tasks + '/' + taskId)).json() as DocumentTask;
  const creation = page.waitForResponse(tasks + '/' + taskId + '/detail-document');
  await detail.getByRole('button', { name: 'Crear documento de la tarea' }).click();
  const response = await creation;
  expect(response.ok()).toBe(true);
  const { detailDocumentId: childId } = await response.json() as DocumentTask;
  expect(childId).toBeTruthy();
  const href = '/app?' + new URLSearchParams({ workspace: workspace.id, document: childId! });
  await expect(page).toHaveURL(origin + href);
  await expect(detail).toHaveCount(0);
  const duplicate = await page.request.post(tasks + '/' + taskId + '/detail-document', {
    headers, data: { expectedRevision: before.revision },
  });
  expect(await duplicate.json()).toMatchObject({ detailDocumentId: childId, revision: before.revision + 1 });
  const child = await (await page.request.get(origin + '/api/documents/' + childId)).json();
  expect(child).toMatchObject({ title, parentId: doc.id, workspaceId: workspace.id, publication: 'private' });
  const editor = page.getByLabel('Contenido del documento', { exact: true });
  await editor.locator('p').first().click();
  await page.keyboard.insertText('Notas para la revisión');
  await expect.poll(async () => (await (await page.request.get(origin + '/api/documents/' + childId)).json()).markdown)
    .toContain('Notas para la revisión');
  await page.getByRole('link', { name: 'Mis tareas', exact: true }).click();
  await tabs.getByRole('tab', { name: 'En revisión' }).click();
  const linkedTitle = list.getByRole('link', { name: title, exact: true });
  await expect(linkedTitle).toHaveAttribute('href', href);
  await list.screenshot({ animations: 'disabled', path: info.outputPath('mis-tareas.png') });
  await linkedTitle.click();
  await expect(page).toHaveURL(origin + href);
  await expect(detail).toHaveCount(0);
  const taskHeader = page.locator('.linked-task-header');
  await expect(taskHeader).toBeVisible();
  const headerTop = (await taskHeader.boundingBox())!.y;
  const metadata = (await page.locator('.document-edit-time').boundingBox())!;
  expect(headerTop).toBeGreaterThanOrEqual(metadata.y + metadata.height);
  await page.getByRole('checkbox', { name: 'Tarea completada: ' + title }).click();
  await expect(page.getByRole('checkbox', { name: 'Tarea completada: ' + title })).toBeChecked();
  await page.getByRole('button', { name: 'Cambiar estado de ' + title }).click();
  await page.getByRole('menuitemradio', { name: 'En revisión' }).click();
  const picker = page.getByRole('button', { name: 'Etiquetas', exact: true });
  await picker.click();
  await page.getByRole('menuitemcheckbox', { name: 'Equipo' }).click();
  await expect(picker).toContainText('Equipo');
  await expect(picker).toContainText('Importante');
  await page.reload();
  await expect(picker).toContainText('Equipo');
  await page.getByRole('button', { name: 'Detalle de la tarea' }).click();
  await expect(detail.getByLabel('Tarea', { exact: true })).toHaveValue(title);
  await expect(page).toHaveURL(origin + href);
  await detail.getByRole('button', { name: 'Cerrar' }).click();
  await page.goto(settingsUrl);
  for (const name of ['Pendiente', 'En curso', 'Completada']) {
    await page.getByRole('button', { name: 'Opciones de ' + name, exact: true }).click();
    const remove = page.getByRole('menuitem', { name: 'Eliminar' });
    await expect(remove).toBeDisabled();
    await remove.locator('..').hover();
    const tooltip = page.getByRole('tooltip', { name: 'a·mate necesita esta opción predeterminada.' });
    await expect(tooltip).toBeVisible();
    await expect(page.locator('.task-protected-tooltip')).toBeInViewport();
    await page.mouse.move(2, 2);
    await expect(tooltip).toBeHidden();
    await expect(page.getByRole('menuitem', { name: 'Editar' })).toBeEnabled();
    await page.keyboard.press('Escape');
  }
  for (const [group, key] of [['statuses', 'todo']]) {
    const rejected = await page.request.patch(origin + '/api/workspaces/' + workspace.id + '/task-settings', {
      headers, data: { group, key, remove: true },
    });
    expect(rejected.status()).toBe(400);
  }
  const tagSettings = await (await page.request.get(origin + '/api/workspaces/' + workspace.id + '/task-settings')).json();
  const importantId = Object.keys(tagSettings.labels.tags).find(id => tagSettings.labels.tags[id] === 'Importante');
  const secondId = randomUUID();
  expect((await page.request.post(tasks, { headers, data: { id: secondId, title: 'Otra tarea', tagIds: [importantId] } })).ok()).toBe(true);
  for (const name of ['En revisión', 'Importante']) {
    await page.getByRole('button', { name: 'Opciones de ' + name }).click();
    await page.getByRole('menuitem', { name: 'Eliminar' }).click();
    const confirm = page.getByRole('dialog', { name: 'Eliminar opción' });
    await confirm.getByRole('button', { name: 'Eliminar' }).click();
    await expect(confirm).toHaveCount(0);
  }
  await page.goto(origin + href);
  await expect(page.getByRole('button', { name: 'Cambiar estado de ' + title })).toHaveText('Pendiente');
  await expect(picker).toContainText('Equipo');
  await expect(picker).not.toContainText('Importante');
  expect((await (await page.request.get(tasks + '/' + secondId)).json()).tagIds).toEqual([]);
  await expect(picker).toContainText('🧩');
  await page.goto(settingsUrl);
  await page.getByRole('button', { name: 'Opciones de Equipo' }).click();
  await page.getByRole('menuitem', { name: 'Eliminar' }).click();
  const lastTag = page.getByRole('dialog', { name: 'Eliminar opción' });
  await lastTag.getByRole('button', { name: 'Eliminar' }).click();
  await expect(lastTag).toHaveCount(0);
  await page.goto(origin + href);
  await expect(picker).toContainText('Sin etiqueta');
});
