import type { ScribaAttachment, ScribaStep } from '@amate/db';

export type SavedApplication = NonNullable<ScribaStep['applicationDraft']> & { documentId: string; blockId: string; title: string };
export type PublicScribaStep = Pick<ScribaStep, 'id' | 'tool' | 'state' | 'parallelGroup' | 'exchangeKind' | 'presentation' | 'plan' | 'check' | 'note'> & {
  application?: SavedApplication;
  editingApplication?: Omit<SavedApplication, 'files'>;
  createdDocumentId?: string; skillDocumentId?: string;
  highlight?: { documentId: string; highlightId: string; label: string };
  change?: { title: string; documentId: string; blockId?: string; undone?: boolean; parts?: NonNullable<ScribaStep['receipt']>['parts'] };
  target?: { documentId: string; blockId?: string };
};
export type ScribaChanges = { documents: boolean; memory?: boolean };
export type ScribaTurn = {
  requestId: string; question: string; answer: string | null; state: 'working' | 'done' | 'failed';
  stopRequested?: boolean;
  highlights?: import('@amate/db').HighlightReference & { partial: boolean; count: number };
  attachments?: ScribaAttachment[]; steps: PublicScribaStep[]; changes?: ScribaChanges;
};
export type ScribaEvent = { type: 'step'; step: PublicScribaStep } | { type: 'text'; delta: string } | { type: 'text-start' } | { type: 'application-input'; kib: number } | { type: 'document-writing'; active: boolean };

// The model may stream unfinished JSON for minutes. Only bounded counts cross the chat stream.
export function applicationInputProgress(emit: (event: ScribaEvent) => void) {
  const calls = new Map<string, { bytes: number; reported: number }>();
  return {
    start(id: string, name: string) {
      if (name !== 'create_application_draft' && name !== 'update_application_draft') return;
      calls.set(id, { bytes: 0, reported: 0 });
      emit({ type: 'application-input', kib: 0 });
    },
    delta(id: string, delta: string) {
      const call = calls.get(id);
      if (!call || call.bytes >= 512 * 1024) return;
      call.bytes = Math.min(512 * 1024, call.bytes + new TextEncoder().encode(delta).length);
      const kib = Math.floor(call.bytes / 1024);
      if (kib > call.reported) { call.reported = kib; emit({ type: 'application-input', kib }); }
    },
    end(id: string) { calls.delete(id); },
  };
}

export function publicStep({ id, tool, state, parallelGroup, documentId, blockId, presentation, exchangeKind, receipt, plan, check, note, applicationDraft, targetTitle }: ScribaStep): PublicScribaStep {
  return { id, tool, state, ...(parallelGroup !== undefined && { parallelGroup }), ...(state === 'done' && exchangeKind && { exchangeKind }),
    ...(state === 'failed' && note && { note }),
    ...(state === 'done' && plan && { plan }), ...(state === 'done' && check && { check, note, ...(documentId && { target: { documentId, blockId } }) }),
    ...(state === 'done' && receipt?.highlightId && documentId && { highlight: { documentId, highlightId: receipt.highlightId, label: receipt.label } }),
    ...(state === 'done' && receipt && !receipt.highlightId && documentId && { change: { title: receipt.label, documentId, blockId, undone: receipt.undone, parts: receipt.parts } }),
    ...(state === 'done' && applicationDraft && receipt && documentId && blockId && { application: { ...applicationDraft, documentId, blockId, title: receipt.label } }),
    ...(state === 'done' && tool === 'read_application_draft' && applicationDraft && targetTitle && documentId && blockId && {
      editingApplication: { applicationId: applicationDraft.applicationId, draftId: applicationDraft.draftId, versionId: applicationDraft.versionId, documentId, blockId, title: targetTitle },
    }),
    ...(state === 'done' && ['read_skill','read_skill_resource','register_skill','import_skill','update_skill_file'].includes(tool) && documentId && { skillDocumentId:documentId }),
    ...(state === 'done' && tool === 'create_document' && documentId && { createdDocumentId: documentId }),
    ...(state === 'done' && tool === 'present_data' && presentation && { presentation }),
  };
}

export function scribaActivity(emit?: (event: ScribaEvent) => void, persist?: (steps: ScribaStep[]) => Promise<void>, signal?: AbortSignal) {
  const steps: ScribaStep[] = [];
  let saving = Promise.resolve();
  function checkpoint() {
    if (persist) saving = saving.catch(() => {}).then(() => persist(structuredClone(steps)));
    return saving;
  }
  async function run<T>(tool: string, action: (step: ScribaStep) => Promise<T>) {
    signal?.throwIfAborted();
    const step: ScribaStep = { id: steps.length, tool, state: 'running' };
    const concurrent = steps.find(item => item.state === 'running');
    if (concurrent) step.parallelGroup = concurrent.parallelGroup ?? concurrent.id;
    steps.push(step);
    emit?.({ type: 'step', step: publicStep(step) });
    try {
      const result = await action(step);
      step.state = 'done';
      return result;
    } catch (error) {
      step.state = 'failed';
      throw error;
    } finally {
      if (step.receipt || step.plan || step.check || step.presentation) await checkpoint();
      emit?.({ type: 'step', step: publicStep(step) });
    }
  }
  return { steps, run, checkpoint };
}
export type ScribaActivity = ReturnType<typeof scribaActivity>;

/** A passing check for one row cannot hide a failing assertion for another row. */
export function deliveryChecks(steps: PublicScribaStep[]) {
  const latest = new Map(steps.filter(s => s.check).map(s => [s.check!.assertion ?? s.check!.label, s]));
  const byLabel = new Map<string, PublicScribaStep>();
  for (const step of latest.values()) {
    const label = step.check!.label;
    if (byLabel.get(label)?.check?.status !== 'verified' && byLabel.has(label) && step.check?.status === 'verified') continue;
    byLabel.set(label, step);
  }
  return byLabel;
}
export function hasPendingDeliverables(turn?: ScribaTurn) {
  if (!turn) return false;
  const checks = deliveryChecks(turn.steps);
  return Array.from(checks.values()).some(s => s.check?.status === 'pending') ||
    turn.steps.some(s => s.plan?.items.some(label => !checks.has(label)));
}
