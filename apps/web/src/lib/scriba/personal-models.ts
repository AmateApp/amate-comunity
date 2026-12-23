import { createOpenAI } from '@ai-sdk/openai';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { defaultSettingsMiddleware, wrapLanguageModel } from 'ai';
import { z } from 'zod';
import { AppError } from '../errors';
import { chatgptModel } from './subscription-model';
import type { ScribaEvent } from './activity';
import type { LiveDocumentWrites } from './document-writing';
import type { Provider } from './preferences';

export type ModelOption = { id: string; name: string };
type Credential = { key: string } | { token: string; project: string | null };
const origins = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  google: 'https://generativelanguage.googleapis.com/v1beta',
};
function googleHeaders(auth: Credential): Record<string, string> {
  if ('key' in auth) return { 'x-goog-api-key': auth.key };
  if (!auth.project)
    throw new AppError('scriba_project', 'Indica el proyecto de Google Cloud que pagará el consumo.');
  return { authorization: 'Bearer ' + auth.token, 'x-goog-user-project': auth.project };
}
const listedModel = z.object({ id: z.string(), display_name: z.string().optional() });
const geminiEntry = z.object({
  name: z.string(),
  displayName: z.string().optional(),
  supportedGenerationMethods: z.array(z.string()).optional(),
});
const chatgptEntry = z.object({ slug: z.string(), display_name: z.string(), visibility: z.string() });
export async function personalCatalog(provider: Provider, auth: Credential): Promise<ModelOption[]> {
  const url = new URL(origins[provider] + '/models');
  let headers: Record<string, string>;
  if (provider === 'anthropic' && 'key' in auth) {
    url.searchParams.set('limit', '1000');
    headers = { 'x-api-key': auth.key, 'anthropic-version': '2023-06-01' };
  } else if (provider === 'google') {
    url.searchParams.set('pageSize', '1000');
    headers = googleHeaders(auth);
  } else headers = { authorization: 'Bearer ' + ('key' in auth ? auth.key : auth.token) };
  const response = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(10000),
    redirect: 'error',
    cache: 'no-store',
  });
  if (!response.ok)
    throw new AppError(
      'scriba_catalog',
      'El proveedor rechazó la consulta de modelos. Revisa la credencial, el proyecto y sus permisos.',
      422,
    );
  const body: unknown = await response.json();
  if (provider === 'openai' && 'token' in auth) {
    return z
      .object({ models: z.array(chatgptEntry) })
      .parse(body)
      .models.filter((m) => m.visibility === 'list')
      .map((m) => ({ id: m.slug, name: m.display_name }));
  }
  if (provider === 'google')
    return z
      .object({ models: z.array(geminiEntry) })
      .parse(body)
      .models.filter(
        (m) => m.supportedGenerationMethods?.includes('generateContent') && !/image|tts|robotics/i.test(m.name),
      )
      .map((m) => ({ id: m.name.replace(/^models\//, ''), name: m.displayName ?? m.name }));
  return z
    .object({ data: z.array(listedModel) })
    .parse(body)
    .data.filter(
      (m) =>
        provider === 'anthropic' ||
        (/^(gpt-|o\d|chatgpt-|ft:)/.test(m.id) &&
          !/image|audio|realtime|transcribe|tts|search-preview/.test(m.id)),
    )
    .map((m) => ({ id: m.id, name: m.display_name ?? m.id }));
}

export function personalModel(provider: Provider, id: string, auth: Credential, onEvent?: (event: ScribaEvent) => void, writing?: LiveDocumentWrites) {
  if (provider === 'google') {
    // Google SDK normally loads an ambient API key. OAuth must send only the member's bearer and quota project.
    return createGoogleGenerativeAI({
      apiKey: 'key' in auth ? auth.key : '',
      baseURL: origins.google,
      headers: { 'x-goog-api-key': undefined, ...googleHeaders(auth) },
    })(id);
  }
  if (provider === 'anthropic' && 'key' in auth)
    return createAnthropic({ apiKey: auth.key, baseURL: origins.anthropic })(id);
  if (provider === 'openai') {
    if ('token' in auth) return chatgptModel(id, auth.token, onEvent, writing);
    return wrapLanguageModel({
      model: createOpenAI({ apiKey: auth.key, baseURL: origins.openai })(id),
      middleware: defaultSettingsMiddleware({ settings: { providerOptions: { openai: { store: false } } } }),
    });
  }
  throw new AppError('scriba_credential', 'Vuelve a conectar el proveedor de Ambar.', 409);
}
