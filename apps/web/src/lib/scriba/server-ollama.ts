import { z } from 'zod';
import { AppError } from '../errors';

const bundled = 'http://ollama:11434/v1';
const desktop = 'http://host.docker.internal:11434/v1';
const baseUrl = () => (process.env.OLLAMA_BASE_URL || bundled).replace(/\/$/, '');

export function usesHostOllama() {
  return baseUrl() === desktop;
}

export async function discoverHostModels() {
  if (baseUrl() !== bundled && !usesHostOllama()) return [];
  try {
    const response = await fetch(desktop + '/models', {
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(2500),
    });
    if (!response.ok) return [];
    const catalog = z.object({ data: z.array(z.object({ id: z.string() })) }).parse(await response.json());
    // The wizard renders these names in a dotenv example for the operator.
    return catalog.data.map(item => item.id).filter(id => /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,179}$/.test(id));
  } catch {
    // Docker Engine may have no host gateway. Bundled Ollama still works.
    return [];
  }
}

export async function verifyServerModel(model: string) {
  const base = baseUrl();
  const options = { method: 'POST', redirect: 'error', cache: 'no-store',
    headers: { 'Content-Type': 'application/json' } } as const;
  try {
    const info = await fetch(new URL('/api/show', base), {
      ...options, body: JSON.stringify({ model }), signal: AbortSignal.timeout(8000),
    });
    if (info.status === 404) throw new AppError('scriba_models', 'Elige un modelo disponible para esta conexión.', 422);
    if (!info.ok) throw new Error();
    const details = await info.json();
    if (details.remote_model || details.remote_host || !details.capabilities?.includes('tools'))
      throw new AppError('scriba_models', 'Elige un modelo instalado localmente que admita herramientas.', 422);

    // Exercise the same API as Amber, without sending any workspace content.
    const response = await fetch(base + '/chat/completions', {
      ...options, signal: AbortSignal.timeout(90000),
      body: JSON.stringify({
        model, stream: false, max_tokens: 32,
        messages: [{ role: 'user', content: 'Reply with OK.' }],
        tools: [{ type: 'function', function: {
          name: 'ping', description: 'Check the connection.', parameters: { type: 'object', properties: {} },
        } }],
      }),
    });
    if (!response.ok) throw new Error();
    const message = (await response.json()).choices?.[0]?.message;
    if (message?.role !== 'assistant' || !(message.content?.trim() || message.tool_calls?.length)) throw new Error();
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('scriba_ollama_unavailable', 'Ollama del servidor no respondió. Revisa la configuración o continúa sin IA.', 503);
  }
}
