import { eq, sql } from 'drizzle-orm';
import { aiUsage, getDb, workspaceLock } from '@amate/db';
import { AppError } from '../errors';
import type { Tx } from '../usage/resources';
import type { ModelPrice } from './model';

export type StepBilling = { workspaceId: string; id: string };

export async function reserveModelStep(b: StepBilling, _tokens: number, authorize: (tx: Tx) => Promise<void>) {
  return getDb().transaction(async tx => {
    await workspaceLock(tx, b.workspaceId);
    await authorize(tx);
    return null;
  });
}

export async function recordModelStep(b: StepBilling, model: ModelPrice, id: string | null,
  result: { inputTokens: number; outputTokens: number; chargeMicros: number; generationId: string }) {
  const { inputTokens, outputTokens, chargeMicros } = result;
  if (![inputTokens, outputTokens, chargeMicros].every(n => Number.isSafeInteger(n) && n >= 0))
    throw new AppError('model_usage', 'El modelo no devolvió su consumo.', 502);
  await getDb().transaction(async tx => {
    await tx.update(aiUsage).set({
      model: model.id,
      chargeMicros: sql`${aiUsage.chargeMicros} + ${chargeMicros}`,
      inputTokens: sql`${aiUsage.inputTokens} + ${inputTokens}`,
      outputTokens: sql`${aiUsage.outputTokens} + ${outputTokens}`,
      generationId: result.generationId,
    }).where(eq(aiUsage.id, b.id));
  });
}
