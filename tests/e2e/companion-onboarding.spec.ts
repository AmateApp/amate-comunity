import { chooseSelect } from "../support/select-choice";
import { randomUUID } from 'node:crypto';
import { devices, expect, test, type Page } from '@playwright/test';
import { registerTestAccount } from '../support/email-accounts';

test('the companion follows the pointer and sleeps only after two idle minutes', async ({ page }) => {
  const id = randomUUID();
  await registerTestAccount(page.request, { email: `companion-gaze-${id}@example.test`, name: 'Rita', password: `Amate-${id}` });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.clock.install();
  await page.goto('/app');
  const trigger = page.locator('.scriba-trigger');
  const eyes = trigger.locator('.am-motion-agent-eyes-position');
  const snooze = trigger.locator('.companion-snooze');
  await expect(eyes).toBeVisible();
  await page.clock.fastForward(60_000);
  await page.mouse.move(100, 100);
  const gaze = () => eyes.evaluate(node => {
    const matrix = new DOMMatrix(getComputedStyle(node).transform);
    return [matrix.e, matrix.f];
  });
  await expect.poll(async () => (await gaze())[0]).toBeLessThan(0);
  await page.mouse.move(-10, -10);
  await expect.poll(gaze).toEqual([0, 0]);
  await page.mouse.move(200, 200);
  await expect.poll(async () => (await gaze())[0]).toBeLessThan(0);
  await page.clock.fastForward(70_000);
  await expect(snooze).toBeHidden();
  await page.clock.fastForward(51_000);
  await expect(snooze).toHaveText('zzz');
  await page.keyboard.press('Shift');
  await expect(snooze).toBeHidden();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.mouse.move(300, 200);
  await expect(eyes).toHaveCSS('transform', 'none');
  await expect.poll(() => trigger.evaluate(node => node.getAnimations({ subtree: true }).length)).toBe(0);
  await page.clock.fastForward(121_000);
  await expect(snooze).toBeVisible();
  await trigger.click();
  await expect(page.locator('.scriba-dock')).toBeVisible();
});

test('the companion button clears mobile edges and the chat fills the viewport', async ({ browser }) => {
  const mobile = await browser.newContext({ ...devices['iPhone 13'], baseURL: process.env.WEB_URL, locale: 'es-ES' });
  try {
    const id = randomUUID();
    await registerTestAccount(mobile.request, { email: `companion-mobile-${id}@example.test`, name: 'Rita', password: `Amate-${id}` });
    const page = await mobile.newPage();
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto('/app');
    const trigger = page.locator('.scriba-trigger');
    await expect(trigger).toBeVisible();
    const chat = page.locator('.scriba-dock');

    for (const viewport of [{ width: 320, height: 568 }, { width: 844, height: 390 }]) {
      await page.setViewportSize(viewport);
      await expect(trigger).toHaveCSS('bottom', '24px');
      await expect(trigger).toHaveCSS('right', '24px');
      await trigger.click();
      await expect.poll(() => chat.boundingBox()).toEqual({ x: 0, y: 0, ...viewport });
      await expect(trigger).toBeHidden();
      await expect(chat.getByRole('heading', { name: '¿En qué trabajamos?' })).toBeVisible();
      await expect(chat.getByRole('textbox')).toBeInViewport();
      await chat.getByRole('button', { name: 'Cerrar', exact: true }).click();
      await expect(chat).toBeHidden();
      await expect(trigger).toBeFocused();
    }

    await page.setViewportSize({ width: 1280, height: 900 });
    await trigger.click();
    await expect(chat).toHaveCSS('width', '456px');
    await expect(trigger).toBeHidden();
  } finally {
    await mobile.close();
  }
});

test('a new member resumes setup, chooses a connection and keeps their companion across visits', async ({ page, browser }, info) => {
  const account = { email: 'companion-' + randomUUID() + '@example.test', name: 'Rita', password: 'Amate-' + randomUUID() };
  await registerTestAccount(page.request, account, 'new');
  const [workspace] = await (await page.request.get('/api/workspaces')).json();
  const dest = '/app?view=agents&workspace=' + workspace.id;
  const personal = '/api/workspaces/' + workspace.id + '/scriba?personal';
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.addInitScript(() => document.addEventListener('animationstart', event => {
    if (event.animationName === 'am-motion-ring-enter') {
      const { dataset } = document.documentElement;
      dataset.entrances = String(Number(dataset.entrances ?? 0) + 1);
    }
  }));
  await page.goto(dest);
  await expect(page.getByRole('heading', { name: '¿Cómo se llama tu compañero?' })).toBeVisible();
  const wordmark = page.getByRole('img', { name: 'a·mate', exact: true });
  await expect(page.locator('html')).toHaveAttribute('data-entrances', '1');
  await expect(wordmark).toHaveCSS('height', '48px');
  const entrance = await wordmark.elementHandle();
  await expect(page.getByLabel('Nombre del compañero')).toHaveAttribute('placeholder', 'Amber');
  await page.screenshot({ path: info.outputPath('bienvenida-nombre.png') });
  await page.getByLabel('Nombre del compañero').fill('Nóra');
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await expect(page.getByRole('heading', { name: '¿Dónde guardarás tus documentos?' })).toBeVisible();
  await expect(page.getByRole('radio', { name: /En mi computadora/ })).toBeChecked();
  await page.getByRole('radio', { name: /En la nube/ }).check();
  await expect(page.getByLabel('Clave de acceso secreta')).toHaveAttribute('type', 'password');
  await page.getByRole('radio', { name: /En mi computadora/ }).check();
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Configura Amate Connect' })).toBeVisible();
  await page.getByRole('radio', { name: /Preparar acceso remoto/ }).check();
  const connectMethod = page.getByRole('combobox', { name: 'Método de conexión' });
  await chooseSelect(page, connectMethod, 'Cloudflare Tunnel');
  await chooseSelect(page, connectMethod, 'Tailscale');
  await page.getByLabel('Origen HTTPS').fill('https://example.com/unsafe');
  await expect(page.getByRole('button', { name: 'Continuar', exact: true })).toBeDisabled();
  await page.getByLabel('Origen HTTPS').fill('https://amate.mi-red.ts.net');
  await expect(page.getByText(/make connect PROVIDER=tailscale/)).toBeVisible();
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Elige un motor de IA' })).toBeVisible();
  expect(await entrance!.evaluate(svg => svg.isConnected)).toBe(true);
  await expect(wordmark).toHaveAttribute('data-motion', 'static');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(page.locator('html')).toHaveAttribute('data-entrances', '1');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Elige un motor de IA' })).toBeVisible();
  await expect(page.getByText('Nóra', { exact: true })).toBeVisible();
  const choices = page.getByRole('radio');
  const subscriptionsEnabled = process.env.SCRIBA_SUBSCRIPTIONS_ENABLED === 'true';
  await expect(choices).toHaveCount(subscriptionsEnabled ? 3 : 2);
  await expect(choices.first()).toHaveAccessibleName(/Ollama/);
  await expect(choices.first()).toBeChecked();
  await expect(page.getByText(/a·mate AI|Vercel/)).toHaveCount(0);
  await expect(page.getByRole('radio', { name: /Mi clave de API/ })).toBeVisible();
  await page.screenshot({ path: info.outputPath('bienvenida-motor.png') });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({ path: info.outputPath('bienvenida-escritorio.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  const provider = page.getByRole('combobox', { name: 'Proveedor' });
  const subscription = page.getByRole('radio', { name: /Mi suscripción/ });
  if (subscriptionsEnabled) {
    await subscription.check();
    await expect(provider).toHaveCount(0);
    await page.route('https://auth.openai.com/**', route => route.fulfill({ contentType: 'text/html', body: 'Test provider' }));
    await page.getByRole('button', { name: 'Continuar con ChatGPT' }).click();
    await expect(page).toHaveURL(/^https:\/\/auth\.openai\.com\//);
    const authorization = new URL(page.url()).searchParams;
    const callback = new URL(authorization.get('redirect_uri')!);
    callback.searchParams.set('state', authorization.get('state')!);
    callback.searchParams.set('error', 'access_denied');
    await page.goto(callback.href);
    await expect(page.getByText('Se canceló la conexión.')).toBeVisible();
    await expect(subscription).toBeChecked();
  } else {
    await expect(subscription).toHaveCount(0);
    await page.goto(dest + '&setupProvider=openai');
    await expect(choices.first()).toBeChecked();
    await expect(page.getByRole('button', { name: 'Continuar con ChatGPT' })).toHaveCount(0);
  }
  await page.getByRole('radio', { name: /Mi clave de API/ }).check();
  await chooseSelect(page, provider, 'Anthropic (Claude)');
  await expect(page.getByLabel('Clave de API', { exact: true })).toHaveAttribute('type', 'password');
  await chooseSelect(page, provider, 'OpenAI');
  await chooseSelect(page, provider, 'Google (Gemini)');
  await expect(page.getByLabel('Clave de API', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continuar', exact: true })).toBeDisabled();
  await offerInstall(page, 'dismissed');
  await page.getByRole('button', { name: 'Continuar sin IA por ahora' }).click();
  await expect(page.getByText('Paso 5 de 5')).toBeVisible();
  const install = page.getByRole('button', { name: 'Instalar Amate', exact: true });
  const skip = page.getByRole('button', { name: 'Continuar sin instalar' });
  await expect(install).toBeVisible();
  await expect(skip).toBeVisible();
  expect((await skip.boundingBox())!.y).toBeGreaterThan((await install.boundingBox())!.y);
  await install.click();
  await expect(page.locator('html')).toHaveAttribute('data-prompted', 'yes');
  await expect(page.getByText(/Cancelaste la instalación/)).toBeVisible();
  await skip.click();
  await expect(page.getByRole('heading', { name: 'Nóra', exact: true })).toBeVisible();
  expect((await (await page.request.get(personal)).json()).active).toMatchObject({ mode: 'off', hasCredential: false });
  await page.getByRole('button', { name: 'Abrir Nóra' }).click();
  const chat = page.getByRole('dialog', { name: 'Nóra' });
  const mark = chat.locator('.scriba-mark .am-motion-agent');
  await expect(mark).toHaveCSS('width', '24px');
  await expect(chat.getByRole('textbox', { name: 'Mensaje para Nóra' })).toBeVisible();
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await expect(mark).toHaveCSS('fill', 'rgb(242, 240, 233)');
  await expect(chat.locator('.scriba-mark')).toHaveCSS('background-color', 'rgb(32, 33, 31)');
  await page.screenshot({ path: info.outputPath('chat-oscuro.png') });
  const fresh = await browser.newContext({ baseURL: process.env.WEB_URL, locale: 'en-US' });
  try {
    const response = await fresh.request.post('/api/auth/sign-in/email', {
      headers: { Origin: new URL(process.env.WEB_URL!).origin }, data: { email: account.email, password: account.password },
    });
    expect(response.ok()).toBeTruthy();
    const next = await fresh.newPage();
    await next.goto(dest);
    await expect(next.getByRole('heading', { name: 'Nóra', exact: true })).toBeVisible();
    await next.getByRole('link', { name: 'Configure Nóra' }).click();
    await next.getByLabel('Companion name').fill('Luz');
    await next.getByRole('button', { name: 'Save name' }).click();
    await expect(next.getByRole('heading', { name: 'Luz', exact: true })).toBeVisible();
    await next.reload();
    await expect(next.getByRole('button', { name: 'Open Luz' })).toBeVisible();
  } finally { await fresh.close(); }
});

async function offerInstall(page: Page, outcome: 'accepted' | 'dismissed') {
  await page.evaluate(choice => {
    window.dispatchEvent(Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt: async () => { document.documentElement.dataset.prompted = 'yes'; },
      userChoice: Promise.resolve({ outcome: choice }),
    }));
  }, outcome);
}

for (const mode of ['accepted', 'standalone'] as const) {
  test(`installation during onboarding: ${mode}`, async ({ page }) => {
    const id = randomUUID();
    await registerTestAccount(page.request, { email: id + '@example.test', name: 'Rita', password: 'Amate-' + id }, 'new');
    if (mode === 'standalone') {
      await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
    }
    await page.goto('/app');
    for (const name of ['¿Cómo se llama tu compañero?', '¿Dónde guardarás tus documentos?', 'Configura Amate Connect']) {
      await expect(page.getByRole('heading', { name })).toBeVisible();
      await page.getByRole('button', { name: 'Continuar', exact: true }).click();
    }
    await expect(page.getByRole('heading', { name: 'Elige un motor de IA' })).toBeVisible();
    if (mode === 'accepted') await offerInstall(page, mode);
    await page.getByRole('button', { name: 'Continuar sin IA por ahora' }).click();
    if (mode === 'accepted') {
      await page.getByRole('button', { name: 'Instalar Amate', exact: true }).click();
      await expect(page.locator('html')).toHaveAttribute('data-prompted', 'yes');
    }
    await expect(page.locator('.scriba-trigger')).toBeVisible();
    await page.reload();
    await expect(page.locator('.scriba-trigger')).toBeVisible();
  });
}

test('preview host Ollama settings and recover from a failed server check', async ({ page }, info) => {
  await registerTestAccount(page.request, {
    email: 'host-' + randomUUID() + '@example.test', name: 'Rita', password: 'Amate-' + randomUUID(),
  }, 'new');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/scriba?personal&welcome', async route => {
    const request = route.request();
    if (request.method() === 'GET') {
      const response = await route.fetch();
      return route.fulfill({ response, json: {
        ...await response.json(), serverOllama: true, workspaceModel: 'ollama/demo:1b', hostModels: ['demo:8b'],
      } });
    }
    if (request.postDataJSON().mode === 'workspace')
      return route.fulfill({ status: 503, json: { error: 'Ollama offline' } });
    return route.continue();
  });
  await page.goto('/app');
  const next = page.getByRole('button', { name: 'Continuar', exact: true });
  await next.click();
  await expect(page.getByRole('heading', { name: 'Elige la base de datos' })).toBeVisible();
  await next.click();
  await expect(page.getByRole('heading', { name: '¿Dónde guardarás tus documentos?' })).toBeVisible();
  await next.click();
  await expect(page.getByRole('heading', { name: 'Configura Amate Connect' })).toBeVisible();
  await next.click();
  await page.getByText('Modelos de Ollama detectados en el servidor').click();
  const models = page.getByLabel('Modelo para la configuración del servidor');
  await models.selectOption('demo:8b');
  await expect(page.getByText(/OLLAMA_MODEL=demo:8b/)).toBeVisible();
  await expect(next).toBeDisabled();
  await page.setViewportSize({ width: 390, height: 1300 });
  await page.screenshot({ path: info.outputPath('ollama-host.png'), fullPage: true });
  await models.selectOption('');
  await next.click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByRole('button', { name: 'Continuar sin IA por ahora' }).click();
  await expect(page.getByRole('heading', { name: 'Elige un motor de IA' })).toHaveCount(0);
});
