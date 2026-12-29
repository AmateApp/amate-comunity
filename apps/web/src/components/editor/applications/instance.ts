import { APP_ASSETS, utf8Bytes, type AppSource, type AppLimits, type AppRequest, type AppSnapshot, type ApplicationSourceSnapshot } from '@amate/editor/application';
import type { ApplicationRuntime } from '@/lib/applications/config';
import { acceptsHello, bridgeReader } from '@/lib/applications/bridge';
import { applicationAppearance, observeAppearance } from './appearance';
import { notifySlots, onAvailable, releaseSlot, reserveSlot, scheduleApplication, type Admission } from './slots';
import { request } from '@/components/workspace/types';

export function appCall<T>(documentId: string, input: AppRequest, signal?: AbortSignal) {
  return request<T>('/api/documents/' + encodeURIComponent(documentId) + '/applications', { method: 'POST', body: JSON.stringify(input), signal, cache: 'no-store' });
}

function compile(source: AppSource, limits: AppLimits, signal: AbortSignal) {
  return new Promise<{ js: string; css: string }>((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(APP_ASSETS + '/worker.js');
    const cleanup = () => { worker.terminate(); clearTimeout(timeout); signal.removeEventListener('abort', abort); };
    const abort = () => { cleanup(); reject(signal.reason); };
    const timeout = setTimeout(() => { cleanup(); reject(new Error('La compilación superó el tiempo disponible.')); }, limits.compileMs);
    signal.addEventListener('abort', abort, { once: true });
    worker.onmessage = ({ data }) => { cleanup(); if (data.error) reject(new Error(data.error)); else resolve(data); };
    worker.onerror = () => { cleanup(); reject(new Error('No se pudo iniciar el compilador.')); };
    worker.postMessage({ source, limits });
  });
}

type RunContext = {
  runtime: ApplicationRuntime; documentId: string; applicationId: string; versionId: string | null; draftId?: string;
  title: string; height: number; consent: boolean; collaborative?: boolean; publicSourceUrl?: string;
};
export type RunCallbacks = {
  ready(rendered: boolean): void;
  error(message: string, phase?: 'preview', previousVisible?: boolean): void;
  compiled(draftId: string, messages: string[]): void;
  scheduled(phase: Admission): void;
  waitingForSlot?(waiting: boolean): void;
};

async function loadSource(ctx: RunContext, signal: AbortSignal) {
  if (ctx.publicSourceUrl) return request<AppSource>(ctx.publicSourceUrl, { signal, credentials: 'omit', cache: 'no-store' });
  const snapshot = await appCall<AppSnapshot | ApplicationSourceSnapshot>(ctx.documentId, ctx.draftId ? { action: 'draft', applicationId: ctx.applicationId } :
    { action: 'source', applicationId: ctx.applicationId, versionId: ctx.versionId }, signal);
  if (ctx.draftId && (!('draftId' in snapshot) || ctx.draftId !== snapshot.draftId)) throw new Error('La aplicación cambió. Vuelve a leerla.');
  return snapshot.source;
}

function mountFrame(container: HTMLElement, ctx: RunContext, bundle: { js: string; css: string }, signal: AbortSignal, events: {
  ready(rendered: boolean): void; error: RunCallbacks['error']; retain(): void;
}) {
  const { limits } = ctx.runtime;
  const shared = !!(ctx.collaborative && ctx.versionId && !ctx.draftId && !ctx.publicSourceUrl);
  const frame = document.createElement('iframe');
  const nonce = crypto.randomUUID();
  let stage = 'loading', port: MessagePort | undefined;
  const timer = setTimeout(() => events.error(stage === 'starting' ? 'La aplicación no mostró contenido.' : 'No se pudo conectar con el entorno de aplicaciones.', stage === 'starting' ? 'preview' : undefined), 12000);
  signal.addEventListener('abort', () => {
    clearTimeout(timer); port?.close(); frame.onload = null; frame.remove();
  }, { once: true });
  function ready(rendered: boolean) {
    stage = 'running'; clearTimeout(timer);
    frame.removeAttribute('data-preparing'); frame.inert = false;
    events.ready(rendered);
  }
  function bind(event: MessageEvent) {
    if (!acceptsHello(event, frame.contentWindow, nonce, stage) || event.ports.length) return;
    stage = 'bound';
    const channel = new MessageChannel();
    port = channel.port1;
    const read = bridgeReader(limits);
    let inFlight = 0, lastId = 0, synchronized = false, awaitingInteraction = false;
    port.onmessage = async event => {
      if (signal.aborted) return;
      try {
        const msg = read(event.data, performance.now());
        if (msg.type === 'ready' && stage === 'bound' && (!msg.phase || msg.phase === 'bootstrap')) {
          stage = 'starting';
          synchronized = msg.protocol === 2;
          awaitingInteraction = synchronized && !ctx.draftId && msg.tracksInteraction === true;
          if (!awaitingInteraction) events.retain();
          const start = { type: 'start', ...bundle, stateBytes: limits.stateBytes, messageBytes: limits.messageBytes };
          port!.postMessage(synchronized ? { ...start, appearance: applicationAppearance() } : start);
          if (synchronized) observeAppearance(() => port!.postMessage({ type: 'appearance', appearance: applicationAppearance() }), signal);
          if (shared) {
            const refresh = () => port!.postMessage({ type: 'shared-changed' });
            window.addEventListener('amate-application-sync', event => {
              const { documentId, versionId } = (event as CustomEvent).detail;
              if (documentId === ctx.documentId && (!versionId || versionId === ctx.versionId)) refresh();
            }, { signal });
            window.addEventListener('focus', refresh, { signal });
            window.addEventListener('online', refresh, { signal });
          }
          if (!msg.phase) ready(false);
          return;
        }
        if (msg.type === 'ready' && stage === 'starting' && msg.phase === (synchronized ? 'rendered' : 'loaded')) {
          ready(synchronized); return;
        }
        if ((stage !== 'starting' && stage !== 'running') || msg.type === 'ready') throw new Error();
        if (msg.type === 'interacted') {
          if (!awaitingInteraction) throw new Error();
          awaitingInteraction = false; events.retain(); return;
        }
        if (msg.type === 'escape') {
          if (synchronized && stage === 'running' && document.activeElement === frame)
            container.dispatchEvent(new Event('amate-application-escape', { bubbles: true }));
          return;
        }
        if (msg.type === 'height') { frame.height = String(msg.value); return; }
        if (msg.type === 'diagnostic') { events.error(msg.text, 'preview'); return; }
        if (msg.id <= lastId || inFlight >= 4) throw new Error();
        lastId = msg.id; inFlight++;
        let ok = false, value = null;
        try {
          if (msg.type === 'read-shared' || msg.type === 'write-shared') {
            if (shared && ctx.versionId) {
              const result = await appCall(ctx.documentId, { applicationId: ctx.applicationId, versionId: ctx.versionId,
                ...(msg.type === 'write-shared' ? { action: 'write-shared', change: msg.change } : { action: 'read-shared' }) }, signal);
              value = JSON.stringify(result); ok = true;
            }
          } else if (!ctx.publicSourceUrl && ctx.versionId && !ctx.draftId && ctx.consent) {
            const result = await appCall<{ value?: string | null }>(ctx.documentId, { applicationId: ctx.applicationId, versionId: ctx.versionId,
              ...(msg.type === 'write-state' ? { action: 'write-state', value: msg.value } : { action: 'read-state' }) }, signal);
            value = result.value ?? null; ok = true;
          }
        } catch { /* Only the success flag crosses the boundary. */ }
        finally { inFlight--; }
        if (!signal.aborted) {
          const reply = JSON.stringify({ type: 'result', id: msg.id, ok, value });
          port!.postMessage(utf8Bytes(reply) <= limits.messageBytes ? reply : JSON.stringify({ type: 'result', id: msg.id, ok: false, value: null }));
        }
      } catch { events.error('La aplicación envió un mensaje no permitido.'); }
    };
    port.onmessageerror = () => events.error('La aplicación envió un mensaje no permitido.');
    frame.contentWindow!.postMessage('amate:bind:' + nonce, '*', [channel.port2]);
  }
  frame.title = ctx.title; frame.height = String(ctx.height); frame.referrerPolicy = 'no-referrer';
  frame.dataset.preparing = ''; frame.inert = true;
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('credentialless', '');
  frame.setAttribute('allow', "camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; fullscreen 'none'; payment 'none'");
  window.addEventListener('message', bind, { signal });
  frame.onload = () => {
    if (stage !== 'loading') { events.error('La aplicación navegó a otra página. Vuelve a ejecutarla.'); return; }
    stage = 'hello';
    frame.contentWindow?.postMessage('amate:probe', '*');
  };
  frame.src = ctx.runtime.origin + '/run?host=' + encodeURIComponent(location.origin) + '&ready=loaded&protocol=2' + (ctx.draftId ? '' : '&activity=1') + (shared ? '&shared=1' : '') + '#' + nonce;
  container.append(frame);
}

// The panel owns this player across presentation changes. Only a different source or an explicit
// restart opens a candidate. Abort owns every worker, listener, port, timer and iframe in a run.
export function applicationPlayer(container: HTMLElement) {
  let live: AbortController | undefined, pending: AbortController | undefined;
  let admission: AbortController | undefined;
  let replacePreview: (() => void) | undefined;
  let reserved = 0, scope = '';
  function reserve(limit: number) {
    if (!reserveSlot(limit)) return false;
    reserved++;
    return true;
  }
  function release() { reserved--; releaseSlot(); }
  function cancelCandidate() {
    if (!pending) return;
    pending.abort(); pending = undefined;
    if (!live || reserved === 2) release();
  }
  function clearFrames() {
    cancelCandidate(); live?.abort(); live = undefined;
    if (reserved) release();
    container.style.removeProperty('min-height');
  }
  function cancelPending() {
    admission?.abort(); admission = undefined;
    cancelCandidate();
  }
  function stop() {
    cancelPending(); clearFrames();
    scope = '';
  }
  function open(ctx: RunContext, callbacks: RunCallbacks) {
    const { limits } = ctx.runtime;
    // Editing sessions have no personal state, so a new revision can replace the
    // running preview after rendering. Reader sessions keep consent tied to one version.
    const nextScope = JSON.stringify([ctx.documentId, ctx.applicationId, ctx.draftId ? 'editor' : ctx.versionId, ctx.consent, ctx.collaborative, ctx.runtime, ctx.publicSourceUrl]);
    cancelPending();
    if (scope !== nextScope || !ctx.draftId) clearFrames();
    scope = nextScope;
    const request = new AbortController();
    admission = request;
    const surface = container.closest<HTMLElement>('.amate-application') ?? container;
    scheduleApplication(ctx.draftId ? null : surface, request.signal, {
      start(retain) {
        if (!reserved && !reserve(limits.activeApps)) return false;
        run(ctx, callbacks, retain, request);
        return true;
      },
      suspend() {
        const height = container.offsetHeight;
        if (height) container.parentElement?.style.setProperty('--application-placeholder-height', height + 'px');
        clearFrames();
      },
      status: callbacks.scheduled,
    });
  }
  function run(ctx: RunContext, callbacks: RunCallbacks, retain: () => void, request: AbortController) {
    const { limits } = ctx.runtime;
    const candidate = new AbortController();
    pending = candidate;
    const { signal } = candidate;
    function fail(message: string, phase?: 'preview') {
      if (signal.aborted) return;
      if (live === candidate) {
        live.abort(); live = undefined;
        if (reserved === 2) release();
        if (pending) { notifySlots(); return; } // The candidate can use the vacated slot.
      } else cancelCandidate();
      request.abort();
      if (!live) clearFrames();
      callbacks.error(message, phase, !!live);
    }
    async function prepare() {
      const source = await loadSource(ctx, signal);
      let bundle;
      try { bundle = await compile(source, limits, signal); }
      catch (error) {
        if (ctx.draftId && !signal.aborted) callbacks.compiled(ctx.draftId, [(error as Error).message.slice(0, 600)]);
        throw error;
      }
      signal.throwIfAborted();
      if (ctx.draftId) callbacks.compiled(ctx.draftId, []);
      if (live && !reserve(limits.activeApps)) {
        // Keep the interactive result until another app frees a slot. Only a member's
        // explicit replacement can retire that result before the new frame renders.
        callbacks.waitingForSlot?.(true);
        await new Promise<void>((resolve, reject) => {
          const waiting = new AbortController();
          function clean() {
            replacePreview = undefined;
            waiting.abort();
            signal.removeEventListener('abort', abort);
          }
          function acquire() {
            if (live && !reserve(limits.activeApps)) return;
            clean(); resolve();
          }
          function abort() { clean(); reject(signal.reason); }
          replacePreview = () => {
            container.style.minHeight = container.offsetHeight + 'px';
            live?.abort(); live = undefined; acquire();
          };
          onAvailable(acquire, waiting.signal);
          signal.addEventListener('abort', abort, { once: true });
        });
        signal.throwIfAborted();
        callbacks.waitingForSlot?.(false);
      }
      mountFrame(container, ctx, bundle, signal, {
        retain,
        ready(rendered) {
          live?.abort();
          if (reserved === 2) release();
          container.style.removeProperty('min-height');
          live = candidate; pending = undefined; callbacks.ready(rendered);
        },
        error: fail,
      });
    }
    void prepare().catch(error => fail(error instanceof Error ? error.message : 'No se pudo iniciar la aplicación.'));
  }
  return { open, stop, replacePreview: () => replacePreview?.() };
}

export function openApplication(container: HTMLElement, ctx: RunContext, callbacks: RunCallbacks) {
  const player = applicationPlayer(container);
  player.open(ctx, callbacks);
  return player.stop;
}
