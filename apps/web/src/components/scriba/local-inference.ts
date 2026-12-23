import type { ApplicationSelection } from '@amate/editor/application';
import type { ScribaEvent } from '@/lib/scriba/activity';
import type { ReviewDraft } from '@/lib/scriba/exchanges/protocol';
import type { InterfaceCommand } from '@/lib/scriba/interface-protocol';
import type { ScribaMemoryEntry } from '@/lib/workspace-links';
import type { NotionImport } from '@amate/db';
import { clientT } from '@/i18n/client';
import { request } from '../workspace/types';
import type { workspaceInterface } from './workspace-interface';

// Only the browser talks to the member's loopback service. Never forward app cookies or follow redirects.
const ollamaOrigin = 'http://127.0.0.1:11434';
const localError = () =>
  new Error(clientT('Comprueba que Ollama está abierto y que OLLAMA_ORIGINS incluye el origen de Amate.'));
export async function installedModels(signal: AbortSignal): Promise<{ id: string; name: string }[]> {
  try {
    const result = await fetch(ollamaOrigin + '/api/tags', {
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    });
    if (!result.ok) throw localError();
    const body = (await result.json()) as { models: { name: string }[] };
    return body.models.filter((m) => typeof m.name === 'string').map((m) => ({ id: m.name, name: m.name }));
  } catch {
    throw localError();
  }
}
export async function checkLocalModel(model: string, signal: AbortSignal) {
  const result = await fetch(ollamaOrigin + '/api/show', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model }),
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
  }).catch(() => {
    throw localError();
  });
  if (!result.ok) throw localError();
  const info = await result.json();
  if (info.remote_model || info.remote_host || !info.capabilities?.includes('tools'))
    throw new Error(clientT('Elige un modelo instalado localmente que admita herramientas.'));
  return info.capabilities.includes('vision') as boolean;
}
async function localCompletion(body: string, signal: AbortSignal, sendChunk: (chunk: string, offset: number) => Promise<void>) {
  try {
    const result = await fetch(ollamaOrigin + '/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      signal: AbortSignal.any([signal, AbortSignal.timeout(110000)]),
      credentials: 'omit',
      redirect: 'error',
    });
    if (!result.ok) return { ok: false };
    if (result.body && result.headers.get('content-type')?.includes('text/event-stream')) {
      const reader = result.body.pipeThrough(new TextDecoderStream()).getReader();
      const encoder = new TextEncoder();
      let offset = 0, bytes = 0, pending = '';
      let sending: Promise<void> | undefined, failure: unknown;
      async function flush() {
        try {
          while (pending) {
            let size = Math.min(65536, pending.length);
            if (size < pending.length && /[\uD800-\uDBFF]/u.test(pending[size - 1])) size--;
            const chunk = pending.slice(0, size);
            pending = pending.slice(size);
            await sendChunk(chunk, offset);
            offset += encoder.encode(chunk).length;
          }
        } catch (error) { failure = error; await reader.cancel().catch(() => undefined); }
        finally { sending = undefined; }
      }
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) { await sending; return failure || !offset ? { ok: false } : { ok: true, streamed: true }; }
          bytes += encoder.encode(value).length;
          if (bytes > 4_000_000) return { ok: false };
          pending += value;
          if (!sending) sending = flush();
        }
      } finally { await reader.cancel().catch(() => undefined); await sending; reader.releaseLock(); }
    }
    const text = await result.text();
    return text.length <= 500000 ? { ok: true, body: text } : { ok: false };
  } catch {
    return { ok: false };
  }
}
export async function submitTurn<T>(
  url: string,
  input: { requestId: string; question: string; conversationId?: string; expectedMemoryEnabled?: boolean; documentId?: string;
    highlights?: import('@amate/db').HighlightReference; application?: ApplicationSelection; openMemoryEntry?: ScribaMemoryEntry; reviewDraft?: ReviewDraft; attachmentIds?: string[]; notionImport?: NotionImport },
  signal: AbortSignal,
  onEvent: (event: ScribaEvent) => void,
  onAccepted?: () => void,
  workspace?: string,
): Promise<T> {
  const response = await fetch(input.reviewDraft ? url + '?draft' : url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson', ...(workspace && { 'x-amate-interface': '1' }) },
    body: JSON.stringify(input),
    signal,
  });
  if (!response.ok || !response.body) {
    const data = await response.json().catch(() => null);
    throw new Error(clientT(data?.error?.message ?? 'No se pudo completar la consulta de Ambar.'));
  }
  if (response.headers.get('content-type')?.includes('application/json')) { onAccepted?.(); return response.json() as Promise<T>; }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let verifiedModel: string | undefined;
  let vision = false;
  let operate: ReturnType<typeof workspaceInterface> | undefined;
  const relayController = new AbortController();
  const relaySignal = AbortSignal.any([signal, relayController.signal]);
  let relayError: unknown;
  async function relay(event: { step: string } & ({ type: 'ollama'; body: string } | { type: 'interface'; command: InterfaceCommand })) {
    let reply;
    if (event.type === 'interface') {
      try {
        if (!workspace) throw new Error('Missing workspace');
        operate ??= (await import('./workspace-interface')).workspaceInterface(workspace, relaySignal);
        reply = { ok: true, body: JSON.stringify(await operate(event.command)) };
      } catch {
        reply = { ok: false };
      }
    } else {
      try {
        const { model, messages } = JSON.parse(event.body);
        if (model !== verifiedModel) {
          vision = await checkLocalModel(model, relaySignal);
          verifiedModel = model;
        }
        const imageInput = messages.some((m: { content?: unknown }) => Array.isArray(m.content) && m.content.some(part => part.type === 'image_url'));
        reply = imageInput && !vision ? { ok: false, reason: 'vision' } : await localCompletion(event.body, relaySignal, async (chunk, offset) => {
          await request(url + '?localStep', { method: 'POST', signal: relaySignal,
            body: JSON.stringify({ step: event.step, requestId: input.requestId, chunk, offset }) });
        });
      } catch {
        reply = { ok: false };
      }
    }
    await request(url + '?localStep', {
      method: 'POST',
      body: JSON.stringify({ step: event.step, requestId: input.requestId, reply }),
      signal: relaySignal,
    });
  }
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw relayError ?? new Error(clientT('Esta consulta quedó incompleta.'));
      buffer += value;
      let end;
      while ((end = buffer.indexOf('\n')) !== -1) {
        const event = JSON.parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if (event.type === 'accepted') onAccepted?.();
        if (event.type === 'error') throw new Error(clientT(event.message));
        if (event.type === 'done') return event.turn as T;
        if (event.type === 'text' || event.type === 'text-start' || event.type === 'step' || event.type === 'application-input' || event.type === 'document-writing') onEvent(event);
        if (event.type !== 'interface' && event.type !== 'ollama') continue;
        // Keep reading the stream while the browser runs a step so a stop from
        // another tab can end local inference as soon as the server finishes.
        void relay(event).catch(error => {
          if (relaySignal.aborted) return;
          relayError = error;
          void reader.cancel().catch(() => undefined);
        });
      }
    }
  } finally {
    relayController.abort();
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
