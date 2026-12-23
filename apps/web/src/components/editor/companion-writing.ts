"use client";

import { Extension } from '@tiptap/react';
import { DOMSerializer, type Node } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { HocuspocusProvider } from '@hocuspocus/provider';
import { AGENT_BLOCK_LANGUAGE, APP_LANGUAGE, DATABASE_LANGUAGE, VOICE_NOTE_LANGUAGE, blockContentJson, companionWriting,
  documentSchema, parseMarkdown, sectionRanges, type CompanionWriting } from '@amate/editor';
import { clientT } from '@/i18n/client';

type Draft = CompanionWriting & { name: string; client: number };
type State = { drafts: Draft[]; ranges: ReturnType<typeof sectionRanges>; decorations: DecorationSet };
const key = new PluginKey<State>('amateCompanionWriting');
const empty: State = { drafts: [], ranges: [], decorations: DecorationSet.empty };
const hiddenFences = new Set([AGENT_BLOCK_LANGUAGE, APP_LANGUAGE, DATABASE_LANGUAGE, VOICE_NOTE_LANGUAGE]);

function preview(nodes: Node[], name: string) {
  const element = document.createElement('div');
  element.className = 'companion-writing';
  element.contentEditable = 'false';
  element.setAttribute('role', 'group');
  element.setAttribute('aria-label', clientT('Escritura en vivo de {{name}}', { name }));
  const serializer = DOMSerializer.fromSchema(documentSchema);
  for (const node of nodes) element.append(serializer.serializeNode(node));
  for (const control of element.querySelectorAll<HTMLElement>('a,input,button')) control.tabIndex = -1;
  const cursor = document.createElement('span');
  cursor.className = 'companion-writing-caret';
  cursor.setAttribute('aria-hidden', 'true');
  cursor.textContent = name;
  const last = element.lastElementChild;
  const tail = last?.matches('p,h1,h2,h3,h4,h5,h6') ? last : Array.from(last?.querySelectorAll('p') ?? []).at(-1);
  (tail ?? element).append(cursor);
  return element;
}

function draftDecorations(doc: Node, ranges: State['ranges'], drafts: Draft[]) {
  const decorations: Decoration[] = [];
  const positions: number[] = [];
  doc.forEach((_node, pos) => positions.push(pos));
  positions.push(doc.content.size);
  for (const draft of drafts) {
    const range = ranges.find(({ id, hash }) => id === draft.sectionId && hash === draft.expectedHash);
    if (!range) continue;
    let replacement: Node;
    try { replacement = documentSchema.nodeFromJSON(parseMarkdown(draft.markdown)); }
    catch { continue; } // An incomplete Markdown construct can become valid in the next frame.
    let first = 0;
    while (first < replacement.childCount && range.start + first < range.end &&
      JSON.stringify(blockContentJson(doc.child(range.start + first).toJSON())) === JSON.stringify(blockContentJson(replacement.child(first).toJSON()))) first++;
    if (first === replacement.childCount) continue;
    const from = range.start + first;
    // Leave embedded blocks and agent metadata to the saved document's normal renderer.
    const nodes = replacement.content.content.slice(first).filter(node =>
      !node.isAtom && !(node.type.name === 'codeBlock' && hiddenFences.has(node.attrs.language)));
    if (!nodes.length) continue;
    for (let i = from; i < range.end; i++) {
      decorations.push(Decoration.node(positions[i], positions[i + 1], { class: 'companion-writing-original' }));
    }
    decorations.push(Decoration.widget(positions[from], () => preview(nodes, draft.name), {
      side: -1, ignoreSelection: true, stopEvent: () => true,
    }));
  }
  return DecorationSet.create(doc, decorations);
}

export function companionWritingExtension(provider: HocuspocusProvider) {
  return Extension.create({
    name: 'companionWriting',
    addProseMirrorPlugins() {
      return [new Plugin<State>({
        key,
        state: {
          init: () => empty,
          apply(tr, previous) {
            const updated = tr.getMeta(key) as Draft[] | undefined;
            const drafts = updated ?? previous.drafts;
            if (!drafts.length) return empty;
            if (!tr.docChanged && !updated) return previous;
            const ranges = !previous.drafts.length || tr.docChanged ? sectionRanges(provider.document, tr.doc.toJSON()) : previous.ranges;
            return { drafts, ranges, decorations: draftDecorations(tr.doc, ranges, drafts) };
          },
        },
        props: { decorations: state => key.getState(state)?.decorations },
        view(view) {
          const awareness = provider.awareness;
          let previous = '[]';
          const update = () => {
            if (view.isDestroyed || !awareness) return;
            const drafts: Draft[] = [];
            for (const [client, state] of awareness.getStates()) {
              if (!state.companionWriting || typeof state.user?.id !== 'string' || !state.user.id.startsWith('companion:')) continue;
              const draft = companionWriting.safeParse(state.companionWriting);
              if (draft.success && typeof state.user?.name === 'string') drafts.push({ ...draft.data, client, name: state.user.name });
            }
            const signature = JSON.stringify(drafts);
            if (signature === previous) return;
            previous = signature;
            view.dispatch(view.state.tr.setMeta(key, drafts).setMeta('addToHistory', false));
          };
          awareness?.on('change', update);
          queueMicrotask(update); // A reader can open or reconnect to a page mid-edit.
          return { destroy() { awareness?.off('change', update); } };
        },
      })];
    },
  });
}
