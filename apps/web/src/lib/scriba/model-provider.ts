import { createAmazonBedrock } from '@ai-sdk/amazon-bedrock';
import { defaultProvider } from '@aws-sdk/credential-provider-node';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { z } from 'zod';
import { ollamaCompletionFrame } from './ollama';

const rate = z.number().finite().nonnegative();
const priceList = z
  .array(
    z.object({
      id: z.string().regex(/^bedrock\/[a-zA-Z0-9.:-]+$/),
      name: z.string().min(1),
      input: rate,
      output: rate,
      cached: rate,
      toolUse: z.boolean(),
    }),
  )
  .min(1);

// Prices are USD per token. The AWS operator supplies its region's approved models and rates.
export function nativeCatalog() {
  switch (process.env.AMATE_AI_PROVIDER) {
    case 'bedrock':
      return priceList.parse(JSON.parse(process.env.AMATE_BEDROCK_MODELS || '[]'));
    case undefined:
    case 'ollama': {
      const name = process.env.OLLAMA_MODEL || 'qwen3:1.7b';
      return [{ id: 'ollama/' + name, name, input: 0, output: 0, cached: 0, toolUse: true }];
    }
    default:
      throw new Error('Unknown AMATE_AI_PROVIDER');
  }
}
const bedrockCredentials = defaultProvider();

export async function checkBedrockConnection(region: string) {
  const endpoint = 'https://bedrock-runtime.' + region + (region.startsWith('cn-') ? '.amazonaws.com.cn/' : '.amazonaws.com/');
  const [response] = await Promise.all([
    fetch(endpoint, { method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(5000), cache: 'no-store' }),
    bedrockCredentials(),
  ]);
  // The unsigned root endpoint returns 403 or 404 when the regional runtime is reachable.
  if (!(response.ok || response.status === 403 || response.status === 404)) throw new Error('Bedrock unavailable');
}

export function languageModel(id: string) {
  const catalog = nativeCatalog();
  if (!catalog.some((row) => row.id === id)) throw new Error('Model outside configured catalog');
  const name = id.slice(id.indexOf('/') + 1);
  if (process.env.AMATE_AI_PROVIDER === 'bedrock')
    return createAmazonBedrock({ region: process.env.AWS_REGION, credentialProvider: bedrockCredentials })(
      name,
    );
  return createOpenAICompatible({
    name: 'ollama',
    // Amber records token counts before committing a streamed turn or releasing tool calls.
    includeUsage: true,
    supportsStructuredOutputs: true,
    baseURL: process.env.OLLAMA_BASE_URL || 'http://ollama:11434/v1',
    fetch: async (url, init) => {
      const response = await fetch(url, init);
      if (response.ok && response.headers.get('content-type')?.includes('application/json') && JSON.parse(String(init?.body)).stream) {
        return new Response(ollamaCompletionFrame(await response.text()), { headers: { 'Content-Type': 'text/event-stream' } });
      }
      return response;
    },
  })(name);
}
