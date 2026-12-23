import { appName } from '../app-name';
import { createOpenAI } from '@ai-sdk/openai';
import { wrapLanguageModel } from 'ai';
import { EventSourceParserStream } from 'eventsource-parser/stream';
import { AppError } from '../errors';
import { applicationInputProgress, type ScribaEvent } from './activity';
import type { LiveDocumentWrites } from './document-writing';

// ChatGPT plan grants require streaming, stateless Responses. Wait for the terminal event
// before passing a model step to Amber, so an interrupted tool call never executes.
async function planResponse(url: Parameters<typeof fetch>[0], init: RequestInit | undefined, onEvent?: (event: ScribaEvent) => void, writing?: LiveDocumentWrites) {
  const body = JSON.parse(String(init?.body));
  onEvent?.({ type: 'text-start' });
  const response = await fetch(url, {
    ...init,
    body: JSON.stringify({ ...body, stream: true }),
    redirect: 'error',
  });
  if (!response.ok || !response.body) return response;
  const events = response.body
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(new EventSourceParserStream({ maxBufferSize: 4_000_000 }));
  const reader = events.getReader();
  const messages = new Set<string>();
  const progress = onEvent && applicationInputProgress(onEvent);
  const edits = new Map<string, string>();
  type Tool = { name?: string; tools?: { name?: string }[] };
  const canShowEdit = writing && body.tools?.some((tool: Tool) => tool.name === 'edit_section' || tool.tools?.some(t => t.name === 'edit_section'));
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done || value.data === '[DONE]') break;
      const event = JSON.parse(value.data);
      if (event.type === 'response.output_item.added' && event.item?.type === 'function_call' && typeof event.item.id === 'string') {
        progress?.start(event.item.id, event.item.name);
        if (canShowEdit && event.item.name === 'edit_section' && typeof event.item.call_id === 'string') {
          edits.set(event.item.id, event.item.call_id);
          writing.start(event.item.call_id);
        }
      }
      if (event.type === 'response.function_call_arguments.delta' && typeof event.delta === 'string') {
        progress?.delta(event.item_id, event.delta);
        const id = edits.get(event.item_id);
        if (id) writing?.delta(id, event.delta);
      }
      if (event.type === 'response.output_item.done') progress?.end(event.item?.id);
      // Only relay visible assistant text. Tool arguments are consumed from the completed response.
      if (onEvent && event.type === 'response.output_item.added' && event.item?.type === 'message' && typeof event.item.id === 'string' &&
          event.item.role === 'assistant' && (!event.item.phase || event.item.phase === 'commentary' || event.item.phase === 'final_answer') &&
          (!event.item.channel || event.item.channel === 'final' || event.item.channel === 'commentary'))
        messages.add(event.item.id);
      if (event.type === 'response.output_text.delta' && messages.has(event.item_id) && typeof event.delta === 'string')
        onEvent?.({ type: 'text', delta: event.delta });
      if (event.type === 'response.completed' && event.response?.status === 'completed')
        return Response.json(event.response);
      if (['response.failed', 'response.incomplete', 'error'].includes(event.type)) {
        const code = event.response?.error?.code ?? event.code;
        if (
          code === 'subscription_sharing_usage_limit_exceeded' ||
          code === 'subscription_sharing_usage_unavailable'
        )
          throw new AppError(
            'scriba_quota',
            'Revisa la disponibilidad y el límite de tu plan en ChatGPT.',
            429,
          );
        break;
      }
    }
    throw new AppError('scriba_incomplete', 'ChatGPT interrumpió la respuesta.', 502);
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export function chatgptModel(id: string, accessToken: string, onEvent?: (event: ScribaEvent) => void, writing?: LiveDocumentWrites) {
  const model = createOpenAI({ apiKey: accessToken, baseURL: 'https://api.openai.com/v1', fetch: (url, init) => planResponse(url, init, onEvent, writing) })(
    id,
  );
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: 'v4',
      transformParams: async ({ params }) => ({
        ...params,
        maxOutputTokens: undefined,
        providerOptions: { openai: { store: false, systemMessageMode: 'developer' } },
        tools: params.tools?.map((tool) => ({
          ...tool,
          providerOptions: {
            openai: { namespace: { name: 'amate', description: `${appName} workspace tools` } },
          },
        })),
      }),
    },
  });
}
