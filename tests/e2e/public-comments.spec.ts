import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { authenticatorCode } from '../support/authenticator';
import { emailLink, registerTestAccount } from '../support/email-accounts';

test('a guest can discover public comments, register, and return after an MFA sign-in', async ({ page, browser }) => {
  const origin = new URL(process.env.WEB_URL!).origin;
  const headers = { Origin: origin, 'X-Forwarded-For': '192.0.2.111' };
  const id = randomUUID();
  await registerTestAccount(page.request, {
    name: 'Administradora', email: `owner-${id}@example.test`, password: `Owner-${id}!`,
  });
  const workspaces = await (await page.request.get('/api/workspaces')).json();
  const workspaceId = workspaces[0].id;
  const created = await page.request.post('/api/documents', {
    headers, data: { workspaceId, title: 'Guía pública de prueba', markdown: 'Texto de la guía' },
  });
  expect(created.ok()).toBe(true);
  const { id: documentId } = await created.json();
  const publication = `/api/documents/${documentId}/publication`;
  expect((await page.request.patch(publication, { headers, data: { mode: 'public' } })).ok()).toBe(true);
  const guide = `/help/${workspaceId}/docs/${documentId}`;
  const endpoint = `/api${guide}/comments`;
  const privateComments = `/api/documents/${documentId}/comments`;
  expect((await page.request.post(privateComments, {
    headers, data: { id: randomUUID(), body: 'Comentario interno del equipo.' },
  })).ok()).toBe(true);

  const guest = await browser.newContext({ locale: 'es-MX', extraHTTPHeaders: { 'X-Forwarded-For': '192.0.2.112' } });
  try {
    const reader = await guest.newPage();
    await reader.setViewportSize({ width: 390, height: 844 });
    await reader.goto(guide);
    await reader.getByRole('link', { name: 'Comentarios', exact: true }).click();
    const discussion = reader.getByRole('region', { name: 'Comentarios' });
    const guestComposer = discussion.getByRole('group', { name: 'Escribe un comentario' });
    const signIn = guestComposer.getByRole('link', { name: 'Inicia sesión', exact: true });
    const signUp = guestComposer.getByRole('link', { name: 'crea una cuenta', exact: true });
    await expect(guestComposer).toContainText('Inicia sesión o crea una cuenta para comentar.');
    await expect(guestComposer).toHaveCSS('min-height', '90px');
    await expect(discussion).toContainText('Todavía no hay comentarios.');
    await expect(discussion).not.toContainText('Comentario interno del equipo.');
    await expect(signIn).toBeVisible();
    await expect(signUp).toBeVisible();
    await expect(signIn).toHaveCSS('text-decoration-line', 'underline');
    await expect(signUp).toHaveCSS('text-decoration-line', 'underline');
    await signIn.focus();
    await reader.keyboard.press('Tab');
    await expect(signUp).toBeFocused();
    await expect(discussion.getByRole('textbox')).toHaveCount(0);
    expect((await guest.request.post(endpoint, { headers, data: { body: 'Intento anónimo' } })).status()).toBe(401);
    expect((await guest.request.get(privateComments)).status()).toBe(401);
    await signUp.click();
    const email = `reader-${id}@example.test`, password = `Reader-${id}!`;
    await reader.getByLabel('Correo electrónico').fill(email);
    await reader.getByRole('button', { name: 'Enviar enlace de activación' }).click();
    await expect(reader.getByRole('heading', { name: 'Revisa tu correo.' })).toBeVisible();
    await reader.goto((await emailLink(guest.request, email)).toString());
    await reader.getByLabel('Nombre', { exact: true }).fill('Lectora registrada');
    await reader.getByLabel('Contraseña', { exact: true }).fill(password);
    await reader.getByLabel('Confirmar contraseña').fill(password);
    await reader.getByRole('button', { name: 'Activar mi cuenta' }).click();
    await expect(reader).toHaveURL(/activated=1/);
    await reader.getByLabel('Correo electrónico').fill(email);
    await reader.getByLabel('Contraseña', { exact: true }).fill(password);
    await reader.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
    await expect(reader).toHaveURL(`${origin}${guide}#comentarios`);
    const editor = discussion.getByRole('textbox', { name: 'Escribe un comentario' });
    await expect(editor).toHaveCSS('min-height', '90px');
    await editor.fill('Encontré lo que buscaba.');
    await discussion.getByRole('button', { name: 'Publicar comentario' }).click();
    await expect(discussion).toContainText('Encontré lo que buscaba.');
    expect((await guest.request.get(privateComments)).status()).not.toBe(200);
    const sameComment = { id: randomUUID(), body: 'Un comentario reenviado.' };
    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await guest.request.post(endpoint, { headers, data: sameComment })).status()).toBe(201);
    }
    const afterRetry = await (await page.request.get(endpoint)).json();
    expect(afterRetry.comments.filter((comment: { id: string }) => comment.id === sameComment.id)).toHaveLength(1);
    expect((await page.request.delete(endpoint, { headers, data: { id: sameComment.id } })).status()).toBe(204);

    await reader.setViewportSize({ width: 1280, height: 900 });
    await reader.goto('/app');
    await reader.getByRole('button', { name: 'Continuar', exact: true }).click();
    await reader.getByRole('button', { name: 'Continuar', exact: true }).click();
    await reader.getByRole('button', { name: 'Continuar', exact: true }).click();
    await expect(reader.getByRole('radio', { name: /Ollama/ })).toBeChecked();
    await reader.getByRole('button', { name: 'Continuar sin IA por ahora' }).click();
    await reader.getByRole('button', { name: 'Continuar sin instalar' }).click();
    await reader.getByRole('button', { name: /^Menú de cuenta de / }).click();
    await reader.getByRole('menuitem', { name: 'Perfil', exact: true }).click();
    const mfa = reader.getByRole('region', { name: 'Verificación en dos pasos' });
    await mfa.getByRole('button', { name: 'Configurar autenticador' }).click();
    await mfa.getByLabel('Contraseña actual').fill(password);
    await mfa.getByRole('button', { name: 'Generar código QR' }).click();
    await expect(mfa.getByRole('img', { name: 'Código QR para el autenticador' })).toBeVisible();
    const key = await mfa.getByLabel('Clave de configuración').inputValue();
    await mfa.getByLabel('Código del autenticador', { exact: true }).fill(authenticatorCode(key));
    await mfa.getByRole('button', { name: 'Activar verificación' }).click();
    const backup = await mfa.getByRole('listitem').first().innerText();
    await mfa.getByRole('button', { name: 'Ya guardé mis códigos' }).click();
    await expect(mfa.getByRole('button', { name: 'Desactivar verificación' })).toBeVisible();
    await reader.getByRole('button', { name: /^Menú de cuenta de / }).click();
    await reader.getByRole('menuitem', { name: 'Cerrar sesión', exact: true }).click();
    await expect(reader).toHaveURL(/\/sign-in$/);
    expect(await (await guest.request.get('/api/auth/get-session')).json()).toBeNull();

    await reader.goto(guide);
    await expect(discussion).toContainText('Encontré lo que buscaba.');
    await expect(discussion).not.toContainText(email);
    await signIn.click();
    await reader.getByLabel('Correo electrónico').fill(email);
    await reader.getByLabel('Contraseña', { exact: true }).fill(password);
    await reader.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
    await expect(reader).toHaveURL(/\/two-factor\?/);
    expect(await (await guest.request.get('/api/auth/get-session')).json()).toBeNull();
    await reader.getByRole('button', { name: 'Usar un código de recuperación' }).click();
    await reader.getByLabel('Código de recuperación').fill(backup);
    await reader.getByRole('button', { name: 'Verificar código' }).click();
    await expect(reader).toHaveURL(`${origin}${guide}#comentarios`);
    await expect(discussion.getByRole('textbox', { name: 'Escribe un comentario' })).toBeVisible();

    const listed = await (await page.request.get(endpoint)).json();
    expect(listed.comments).toHaveLength(1);
    expect(listed.comments[0]).toMatchObject({ name: 'Lectora registrada', canDelete: true });
    expect((await page.request.patch(publication, { headers, data: { mode: 'private' } })).ok()).toBe(true);
    expect((await guest.request.get(endpoint)).status()).toBe(404);
    expect((await guest.request.post(endpoint, { headers, data: { id: randomUUID(), body: 'Guía retirada' } })).status()).toBe(404);
  } finally { await guest.close(); }
});
