import { createAgent } from '@ui-sdk/react/agent';
import { elementOf } from '@ui-sdk/react/observe';
import { controlKind, controlLimit, type InterfaceCommand, type InterfaceControl } from '@/lib/scriba/interface-protocol';

export function workspaceInterface(workspace: string, signal: AbortSignal) {
  const shown = new Map<string, { element: HTMLElement; control: InterfaceControl }>();
  let requestedRef: string | undefined;
  function inWorkspace(element?: HTMLElement) {
    const selected = new URLSearchParams(location.search).get('workspace');
    return !signal.aborted && location.pathname === '/app' && (!selected || selected === workspace) &&
      element?.isConnected && element.closest<HTMLElement>('[data-ambar-workspace]')?.dataset.ambarWorkspace === workspace &&
      !element.closest('[hidden], [inert], [aria-hidden="true"], [data-agent-hidden], [data-agent-secret], [data-agent-confirm]') &&
      !element.matches(':disabled, [aria-disabled="true"]') && getComputedStyle(element).visibility === 'visible';
  }
  const documentId = (element: HTMLElement) => element.closest<HTMLElement>('[data-document-id]')?.dataset.documentId;
  const agent = createAgent({
    allow(step) {
      const target = shown.get(step.ref);
      const element = elementOf(step.ref);
      if (step.ref !== requestedRef || !target || target.element !== element || !inWorkspace(element) || step.confirm) return false;
      const { control } = target;
      if (element.dataset.ambarControl !== control.kind || documentId(element) !== control.documentId ||
        step.label?.slice(0, 240) !== control.label ||
        (control.expanded !== undefined && control.expanded !== (element.getAttribute('aria-expanded') === 'true'))) return false;
      return control.kind === 'search-field'
        ? step.component === 'input' && step.action === 'setValue' && step.args.length === 1 && typeof step.args[0] === 'string' && step.args[0].length <= 200
        : step.component === 'button' && step.action === 'press' && step.args.length === 0;
    },
  });
  return async (command: InterfaceCommand) => {
    signal.throwIfAborted();
    if (command.action === 'use') {
      const { ref, kind, label, documentId } = command.control;
      const control = shown.get(ref)?.control;
      if (!control || control.kind !== kind || control.label !== label || control.documentId !== documentId ||
        (kind === 'search-field') !== (command.value !== null)) return { applied: false };
      const step = command.value === null
        ? { ref, action: 'press' }
        : { ref, action: 'setValue', args: [command.value] };
      requestedRef = ref;
      try {
        const result = await agent.act({ steps: [step] }, { signal });
        return { applied: result.ok };
      } finally {
        requestedRef = undefined;
      }
    }
    const entries = command.text ? await agent.query({ text: command.text }) : agent.snapshot();
    if (!Array.isArray(entries)) throw new Error('Interface query failed');
    shown.clear();
    let more = entries.some(entry => entry.component === 'more');
    for (const entry of entries) {
      if (entry.offPage || entry.confirm || !entry.label || !entry.actions.length) continue;
      const element = elementOf(entry.ref);
      if (!inWorkspace(element)) continue;
      const kind = controlKind.safeParse(element.dataset.ambarControl);
      if (!kind.success || !entry.actions.includes(kind.data === 'search-field' ? 'setValue' : 'press')) continue;
      if (shown.size === controlLimit) { more = true; break; }
      const control: InterfaceControl = { ref: entry.ref, kind: kind.data, label: entry.label.slice(0, 240),
        documentId: documentId(element),
        current: element.getAttribute('aria-current') === 'page' || undefined,
        expanded: element.hasAttribute('aria-expanded') ? element.getAttribute('aria-expanded') === 'true' : undefined,
        value: kind.data === 'search-field' && element instanceof HTMLInputElement ? element.value.slice(0, 200) : undefined };
      shown.set(entry.ref, { element, control });
    }
    const busy = document.querySelector<HTMLElement>('.search-results[aria-busy="true"]');
    return { controls: Array.from(shown.values(), item => item.control), more, searching: Boolean(inWorkspace(busy ?? undefined)) };
  };
}
