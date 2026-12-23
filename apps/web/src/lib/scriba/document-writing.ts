import { HocuspocusProvider } from '@hocuspocus/provider';
import { companionWriting, EDITOR_PROTOCOL_VERSION } from '@amate/editor';
import { parsePartialJson } from 'ai';
import { z } from 'zod';
import { collaborationToken } from '../collaboration';
import { documentAccess, type Actor } from '../service';

const destination = companionWriting.extend({ id: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/) }).strip();
type Call = {
  input: string;
  publishing: boolean;
  timer?: ReturnType<typeof setTimeout>;
  target?: { id: string; sectionId: string; expectedHash: string };
  provider?: HocuspocusProvider;
};

/** A separate presence per tool call. Only validated, completed tools can change the shared Y.Doc. */
export function liveDocumentWrites(actor: Actor, name: () => Promise<string>, signal: AbortSignal, onWriting: (active: boolean) => void) {
  const calls = new Map<string, Call>();
  let writing = false;
  function reportWriting() {
    const active = Array.from(calls.values()).some(call => call.provider);
    if (writing !== active) { writing = active; onWriting(active); }
  }
  function end(id: string) {
    const call = calls.get(id);
    if (!call) return;
    calls.delete(id);
    clearTimeout(call.timer);
    call.provider?.destroy();
    call.provider?.document.destroy();
    reportWriting();
  }
  function clear() { for (const id of calls.keys()) end(id); }
  signal.addEventListener('abort', clear, { once: true });

  async function publish(id: string, call: Call) {
    const input = call.input;
    call.publishing = true;
    try {
      const parsed = destination.safeParse((await parsePartialJson(input)).value);
      if (!parsed.success || signal.aborted || calls.get(id) !== call) return;
      const { id: documentId, sectionId, expectedHash, markdown } = parsed.data;
      if (call.target && (documentId !== call.target.id || sectionId !== call.target.sectionId || expectedHash !== call.target.expectedHash)) {
        end(id);
        return;
      }
      if (!call.provider) {
        const { document, identity } = await documentAccess(actor, documentId, 'editor');
        if (document.kind !== 'page') return end(id);
        const companionName = await name();
        if (signal.aborted || calls.get(id) !== call) return;
        const url = new URL(process.env.COLLABORATION_HTTP_URL!);
        url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
        url.searchParams.set('editorProtocol', String(EDITOR_PROTOCOL_VERSION));
        call.target = { id: documentId, sectionId, expectedHash };
        call.provider = new HocuspocusProvider({
          url: url.toString(), name: documentId,
          token: () => collaborationToken({ ...identity, name: companionName, companionWriter: true }, '5m'),
          onAuthenticationFailed: () => end(id),
        });
      }
      const draft = { sectionId, expectedHash, markdown };
      // Keep room for the authenticated presence envelope under collab's 3 MiB message limit.
      if (Buffer.byteLength(JSON.stringify(draft)) > 3 * 1024 * 1024 - 4096) return;
      call.provider.setAwarenessField('companionWriting', draft);
      reportWriting();
    } catch {
      // Presence is optional. The actual tool rechecks permissions and reports its own result.
      end(id);
    } finally {
      call.publishing = false;
      if (input !== call.input && calls.get(id) === call) schedule(id, call);
    }
  }
  function schedule(id: string, call: Call) {
    if (call.publishing || call.timer) return;
    // Coalesce arriving input while parsing or connecting. Each update is the latest real snapshot.
    call.timer = setTimeout(() => {
      call.timer = undefined;
      void publish(id, call);
    }, Math.max(60, Math.floor(call.input.length / 2048)));
  }
  return {
    start(id: string) {
      if (!signal.aborted && !calls.has(id)) calls.set(id, { input: '', publishing: false });
    },
    delta(id: string, text: string) {
      const call = calls.get(id);
      if (!call || !text) return;
      // A valid one-million-character Markdown argument can be JSON-escaped as six characters per unit.
      if (call.input.length + text.length > 6_010_000) return end(id);
      call.input += text;
      schedule(id, call);
    },
    end, clear,
    close() { signal.removeEventListener('abort', clear); clear(); },
  };
}
export type LiveDocumentWrites = ReturnType<typeof liveDocumentWrites>;
