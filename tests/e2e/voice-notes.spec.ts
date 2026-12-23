import { randomUUID } from 'node:crypto';
import { devices, expect, test, type Locator } from '@playwright/test';
import { emptyVoiceNote, VOICE_RATE } from '@amate/editor';
import { voiceWav } from '../../apps/web/src/lib/voice-audio';
import { registerTestAccount } from '../support/email-accounts';

const origin = new URL(process.env.WEB_URL ?? 'http://localhost:3000').origin;
const headers = { Origin: origin };
const emptyBlock = ['```amate-voice', JSON.stringify(emptyVoiceNote), '```'].join('\n');

function sampleAudio() {
  const pcm = Buffer.alloc(VOICE_RATE * 11 * 2);
  for (let i = 0; i < pcm.length / 2; i++) {
    pcm.writeInt16LE(Math.round(12000 * Math.sin(i / 14) * Math.sin(i / 10000) ** 4), i * 2);
  }
  return { name: 'nota.wav', mimeType: 'audio/wav', buffer: voiceWav(pcm) };
}

for (const mobile of [false, true]) {
  test(`voice note capture, playback and transcription on ${mobile ? 'mobile' : 'desktop'}`, async ({ browser }, info) => {
    test.setTimeout(90000);
    const context = await browser.newContext({
      ...(mobile ? { ...devices['iPhone 13'], viewport: { width: 320, height: 700 } } : { viewport: { width: 1280, height: 900 } }),
      locale: 'es-ES', colorScheme: mobile ? 'dark' : 'light', serviceWorkers: 'block',
    });
    try {
      const id = randomUUID();
      await registerTestAccount(context.request, { email: `voice-${id}@example.test`, password: `Voice-${id}!`, name: 'Lectora' });
      expect((await context.request.patch(origin + '/api/companion', { headers, data: { name: 'Luna' } })).ok()).toBeTruthy();
      const workspace = await (await context.request.post(origin + '/api/workspaces', { headers, data: { name: 'Audio' } })).json();
      const doc = await (await context.request.post(origin + '/api/documents', { headers, data: {
        workspaceId: workspace.id, title: 'Notas de la reunión', markdown: ['Antes.', emptyBlock, 'Después.', emptyBlock, '## Acuerdos', 'Próxima reunión.'].join('\n\n'),
      } })).json();

      // Feed a real MediaRecorder a local tone; releasing the permission prompt is under test control.
      await context.addInitScript(() => {
        Object.defineProperty(MediaDevices.prototype, 'getUserMedia', { configurable: true, value: async () => {
          const audio = new AudioContext();
          const ready = audio.resume();
          const permission = await new Promise<string>(resolve => window.addEventListener('test-microphone', event =>
            resolve((event as CustomEvent<string>).detail), { once: true }));
          if (permission === 'deny') { await audio.close(); throw new DOMException('Denied', 'NotAllowedError'); }
          await ready;
          const source = audio.createOscillator();
          const gain = audio.createGain();
          for (let i = 0; i < 80; i++) gain.gain.linearRampToValueAtTime(.02 + .4 * Math.sin(i / 3) ** 4, audio.currentTime + i * .12);
          const sink = audio.createMediaStreamDestination();
          source.connect(gain).connect(sink); source.start();
          return sink.stream;
        } });
      });
      const page = await context.newPage();
      const activate = (control: Locator) => mobile ? control.tap() : control.click();
      const microphone = (permission = 'allow') => page.evaluate(value =>
        window.dispatchEvent(new CustomEvent('test-microphone', { detail: value })), permission);
      const capture = page.locator('.voice-note').first(), attached = page.locator('.voice-note').nth(1);
      const caption = (block: Locator, name: string) => block.getByRole('button', { name, exact: true });
      async function snapshot(block: Locator, name: string) {
        if (name !== 'opciones') await block.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
        const smallTargets = await block.locator('button:visible, summary:visible, select:visible, input[type=range]:visible, a[href]:visible')
          .evaluateAll(controls => controls.filter(el => {
            const box = el.getBoundingClientRect();
            return box.width < 44 || box.height < 44;
          }).map(el => el.getAttribute('aria-label') ?? el.textContent));
        expect(smallTargets).toEqual([]);
        const actionRows = await block.locator('.voice-record-actions button').evaluateAll(buttons =>
          buttons.map(el => Math.round(el.getBoundingClientRect().top)));
        expect(new Set(actionRows).size).toBeLessThanOrEqual(1);
        await block.screenshot({ path: info.outputPath(name + '.png'), scale: 'css' });
      }
      const editor = page.getByLabel('Contenido del documento', { exact: true });
      await page.goto(origin + '/app?workspace=' + workspace.id + '&document=' + doc.id);
      await expect(page.locator('.save-status')).toHaveText('Guardado');
      await expect(capture).toContainText('Hasta 1 min');
      await expect(capture).toHaveCSS('border-radius', '12px');
      await snapshot(capture, 'crear');
      await activate(editor.getByText('Antes.', { exact: true }));
      await expect(page.getByRole('button', { name: /Negrita/ })).toBeVisible();
      await editor.evaluate(el => el.addEventListener('focus', () => el.setAttribute('data-voice-focus-leak', 'yes')));

      await activate(caption(capture, 'Grabar'));
      await expect(capture.getByRole('status')).toHaveText('Abriendo micrófono…');
      await microphone('deny');
      await expect(capture.getByRole('alert')).toContainText('Permite el acceso');
      await activate(caption(capture, 'Grabar')); await microphone();
      await expect(capture.getByRole('status')).toHaveText('Grabando');
      await expect(page.getByRole('button', { name: /Negrita/ })).toBeHidden();
      await expect(page.getByRole('toolbar', { name: 'Formato del documento' }).getByRole('button')).toHaveCount(2);
      await activate(caption(capture, 'Cancelar'));
      const confirm = page.getByRole('dialog', { name: '¿Descartar la grabación?' });
      await expect(confirm).toBeVisible();
      await activate(caption(confirm, 'Descartar'));
      await expect(caption(capture, 'Grabar')).toBeVisible();

      await activate(caption(capture, 'Grabar')); await microphone();
      await expect(capture.locator('time')).toHaveText(/0:0[2-9] \/ 1:00/);
      await expect.poll(() => capture.locator('.voice-record-wave i').evaluateAll(bars => bars.some(el => el.getBoundingClientRect().height > 5))).toBe(true);
      await snapshot(capture, 'grabar');
      await activate(caption(capture, 'Pausar'));
      await expect(capture.getByRole('status')).toHaveText('En pausa');
      const pausedTime = await capture.locator('time').innerText();
      await snapshot(capture, 'pausa');
      await activate(caption(capture, 'Cancelar')); await activate(caption(confirm, 'Conservar'));
      await expect(capture.locator('time')).toHaveText(pausedTime);
      await activate(caption(capture, 'Continuar')); await expect(capture.getByRole('status')).toHaveText('Grabando');

      const saves: string[] = [];
      let releaseUpload!: () => void;
      const upload = new Promise<void>(resolve => { releaseUpload = resolve; });
      await page.route('**/api/documents/' + doc.id + '/voice', async route => {
        saves.push(route.request().headers()['x-operation-id']);
        if (saves.length > 1) return route.continue();
        await upload;
        await route.fulfill({ status: 503, json: { error: { message: 'Guardado no disponible.' } } });
      });
      await activate(caption(capture, 'Terminar')); await expect(capture.getByRole('status')).toHaveText('Guardando audio…');
      releaseUpload();
      await expect(capture.getByRole('alert')).toHaveText('Guardado no disponible.');
      await activate(caption(capture, 'Reintentar guardado'));
      await expect(caption(capture, 'Reproducir audio')).toBeVisible();
      expect(saves).toHaveLength(2); expect(saves[1]).toBe(saves[0]);

      await attached.locator('input[type=file]').setInputFiles({
        name: 'larga.wav', mimeType: 'audio/wav', buffer: voiceWav(Buffer.alloc(VOICE_RATE * 61 * 2)),
      });
      await expect(attached.getByRole('alert')).toHaveText('Graba entre un segundo y un minuto de voz.');
      const choice = page.waitForEvent('filechooser');
      await activate(caption(attached, 'Adjuntar')); await (await choice).setFiles(sampleAudio());
      const seek = attached.getByRole('slider', { name: 'Posición del audio' });
      await expect(seek).toBeVisible(); await expect(attached.locator('.voice-player-time')).toHaveText('0:00 / 0:11');
      await snapshot(attached, 'escuchar');
      await activate(caption(attached, 'Reproducir audio')); await expect(caption(attached, 'Pausar audio')).toBeVisible();
      await activate(caption(attached, 'Pausar audio'));
      await seek.focus(); await seek.press('ArrowRight');
      await expect(attached.locator('.voice-player-time')).toContainText('0:01 / 0:11');
      await activate(caption(attached, 'Cambiar velocidad (1×)'));
      await expect(caption(attached, 'Cambiar velocidad (1.25×)')).toBeVisible();
      await activate(caption(attached, 'Opciones de audio'));
      const menu = page.getByRole('dialog', { name: 'Opciones de audio' });
      await expect(menu).toBeFocused();
      await expect(menu.getByRole('combobox')).not.toBeFocused();
      await expect(menu.getByRole('combobox')).toHaveValue('1.25');
      if (!mobile) {
        await page.keyboard.press('Tab');
        await expect(menu.getByRole('combobox')).toBeFocused();
      }
      await menu.getByRole('combobox').selectOption('1.5');
      const volume = menu.getByRole('slider', { name: 'Volumen' });
      await volume.focus(); await volume.press('Home'); await volume.press('ArrowRight');
      await expect.poll(() => attached.locator('audio').evaluate((el: HTMLAudioElement) => [el.playbackRate, el.volume])).toEqual([1.5, 0.1]);
      await snapshot(menu, 'opciones');
      const downloading = page.waitForEvent('download');
      await activate(menu.getByRole('link', { name: 'Descargar audio' }));
      expect((await downloading).suggestedFilename()).toBe('voice-note.wav');
      await menu.press('Escape'); await expect(caption(attached, 'Opciones de audio')).toBeFocused();

      // Exercise the transcription UI deterministically, including a slow response and a retry.
      const asset = await attached.locator('audio').getAttribute('src');
      let releaseTranscription!: () => void;
      const transcription = new Promise<void>(resolve => { releaseTranscription = resolve; });
      let attempts = 0;
      await page.route('**' + asset, async route => {
        if (route.request().method() !== 'POST') return route.continue();
        if (++attempts === 1) {
          await transcription;
          return route.fulfill({ status: 503, json: { error: { message: 'No se pudo transcribir el audio.' } } });
        }
        await route.fulfill({ json: { transcript: 'Nos reunimos el lunes.' } });
      });
      await activate(caption(attached, 'Transcribir con Luna'));
      await expect(attached.getByRole('status')).toHaveText('Luna está transcribiendo…');
      await snapshot(attached, 'procesando'); releaseTranscription();
      await expect(attached.getByRole('alert')).toBeVisible(); await snapshot(attached, 'error');
      await activate(caption(attached, 'Reintentar transcripción con Luna'));
      await expect(attached.getByText('Nos reunimos el lunes.')).toBeVisible(); await snapshot(attached, 'transcripcion');
      await expect(editor).not.toBeFocused();
      expect(await editor.getAttribute('data-voice-focus-leak')).toBeNull();
      await expect(page.locator('.save-status')).toHaveText('Guardado');
      const documentUrl = origin + '/api/documents/' + doc.id;
      await expect.poll(async () => (await (await context.request.get(documentUrl)).json()).markdown).toContain('Nos reunimos el lunes.');
      await activate(editor.getByText('Después.', { exact: true }));
      await expect(page.getByRole('button', { name: /Negrita/ })).toBeVisible();
      expect(await page.evaluate(() => window.document.documentElement.scrollWidth <= innerWidth)).toBe(true);

      const guest = await browser.newContext({ locale: 'es-ES' });
      try {
        const publicUrl = `${origin}/help/${workspace.id}/docs/${doc.id}`;
        const publicWave = publicUrl + '/assets/' + asset!.split('/').pop() + '.wav?view=waveform';
        expect((await guest.request.get(publicWave)).status()).toBe(404);
        expect((await context.request.patch(documentUrl + '/publication', { headers, data: { mode: 'public' } })).ok()).toBeTruthy();
        const reading = await guest.newPage();
        await reading.goto(publicUrl);
        const published = reading.locator('figure.voice-note').nth(1);
        await expect(caption(published, 'Reproducir audio')).toBeVisible();
        await expect(published.getByRole('button', { name: /transcrib/i })).toHaveCount(0);
        await published.locator('summary').click(); await expect(published.getByText('Nos reunimos el lunes.')).toBeVisible();
        expect((await context.request.patch(documentUrl + '/publication', { headers, data: { mode: 'private' } })).ok()).toBeTruthy();
        expect((await guest.request.get(publicWave)).status()).toBe(404);
      } finally { await guest.close(); }
    } finally { await context.close(); }
  });
}
