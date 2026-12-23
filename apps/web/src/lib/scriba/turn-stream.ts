import { AppError } from '../errors';
import { privateHeaders } from '../http';
import type { ScribaEvent } from './activity';
import type { BrowserTransport } from './browser-step';

export function scribaStream(signal: AbortSignal, run: (transport: BrowserTransport, onEvent: (event: ScribaEvent | { type: 'accepted' }) => void) => Promise<unknown>) {
  const stopped = new AbortController();
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const active = AbortSignal.any([signal, stopped.signal]);
      const write = (value: unknown) => {
        if (active.aborted) return;
        controller.enqueue(encoder.encode(JSON.stringify(value) + '\n'));
      };
      try {
        write({ type: 'start' });
        const turn = await run({ signal: active, send: write }, write);
        write({ type: 'done', turn });
      } catch (error) {
        if (!active.aborted)
          write({
            type: 'error',
            message: error instanceof AppError ? error.message : 'No se pudo completar la consulta de Ambar.',
          });
      } finally {
        if (!stopped.signal.aborted) controller.close();
      }
    },
    cancel() {
      stopped.abort();
    },
  });
  return new Response(body, {
    headers: { ...privateHeaders, 'Content-Type': 'application/x-ndjson; charset=utf-8' },
  });
}
