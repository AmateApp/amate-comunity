import type { ProviderMetadata } from 'ai';
import { nativeCatalog } from './model-provider';
import { AppError } from '../errors';
export type ModelPrice = { id: string; name: string; input: number; output: number; cached: number; toolUse?: boolean; vision?: boolean };
export async function models(): Promise<ModelPrice[]> { return nativeCatalog(); }
export async function gatewayModels(): Promise<ModelPrice[]> { return []; }
export function retailMicros(usd: number, markupBps: number) {
  return Math.ceil(Number((usd * (10000 + markupBps) * 100).toPrecision(14)));
}
export function modelRates(model: ModelPrice, markupBps: number, minorPerUsd: number) {
  const factor = (1_000_000 * (1 + markupBps / 10000) * minorPerUsd) / 100;
  return {
    id: model.id,
    name: model.name,
    inputPerMillion: model.input * factor,
    outputPerMillion: model.output * factor,
  };
}

export function generationUsage(model: ModelPrice, markup: number, usage: { inputTokens: number | undefined; outputTokens: number | undefined; inputTokenDetails?: { cacheReadTokens?: number } },
  providerMetadata: ProviderMetadata | undefined, responseId: string) {
  const input = usage.inputTokens,
    output = usage.outputTokens;
  if (input == null || output == null)
    throw new AppError('model_usage', 'El modelo no devolvió su consumo.', 502);
  const meta = providerMetadata?.gateway;
  const actual = typeof meta?.cost === 'string' || typeof meta?.cost === 'number' ? Number(meta.cost) : NaN;
  const cached = Math.min(input, usage.inputTokenDetails?.cacheReadTokens ?? 0);
  const cost =
    Number.isFinite(actual) && actual >= 0
      ? actual
      : (input - cached) * model.input + cached * model.cached + output * model.output;
  return {
    inputTokens: input,
    outputTokens: output,
    chargeMicros: retailMicros(cost, markup),
    generationId: typeof meta?.generationId === 'string' ? meta.generationId : responseId,
  };
}

export async function workspaceModelCatalog(w: string, country: string, source: 'workspace' | 'gateway' = 'workspace') {
  const list = source === 'workspace' ? await models() : [];
  return { currency: 'USD', models: list.filter(m => m.toolUse).map(m => modelRates(m, 0, 100)) };
}
