import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { AppError } from '../errors';
import type { BrowserSteps } from './browser-step';

function requireReply(result: Awaited<ReturnType<BrowserSteps>>) {
  if (result.ok) return result.body;
  if (result.reason === 'vision') throw new AppError('scriba_vision', 'El modelo seleccionado no admite imágenes. Elige un modelo con visión en Configuración → Ambar.', 409);
  throw new AppError('scriba_ollama', 'No se pudo consultar Ollama. Comprueba que está abierto, que admite el origen de Amate y que el modelo tiene herramientas.', 502);
}

// Some local OpenAI-compatible servers return a complete JSON choice even when asked for SSE.
export function ollamaCompletionFrame(body: string) {
  const completion = JSON.parse(body);
  const choices = completion.choices.map(({ message, ...choice }: { message: { tool_calls?: object[] }; index: number; finish_reason: string }) => ({
    ...choice, delta: { ...message, ...(message.tool_calls && { tool_calls: message.tool_calls.map((call, index) => ({ ...call, index })) }) },
  }));
  return 'data: ' + JSON.stringify({ ...completion, choices }) + '\n\ndata: [DONE]\n\n';
}

export function browserOllamaModel(model: string, exchange: BrowserSteps) {
  return createOpenAICompatible({
    name: 'ollama',
    supportsStructuredOutputs: true,
    baseURL: 'http://127.0.0.1:11434/v1',
    fetch: async (_url, init) => {
      const stopped = new AbortController();
      const signal = AbortSignal.any([stopped.signal, AbortSignal.timeout(120000), ...(init?.signal ? [init.signal] : [])]);
      const command = { type: 'ollama' as const, body: String(init?.body) };
      if (!JSON.parse(command.body).stream) return new Response(requireReply(await exchange(command, signal)), { headers: { 'Content-Type': 'application/json' } });
      const encoder = new TextEncoder();
      return new Response(new ReadableStream({
        async start(controller) {
          const write = (text: string) => controller.enqueue(encoder.encode(text));
          try {
            const body = requireReply(await exchange(command, signal, write));
            if (body) write(ollamaCompletionFrame(body));
            controller.close();
          } catch (error) { controller.error(error); }
        },
        cancel() { stopped.abort(); },
      }), { headers: { 'Content-Type': 'text/event-stream' } });
    },
  })(model);
}
