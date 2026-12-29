"use client";


import { clientT, useT } from "@/i18n/client";
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useEditor, useEditorState, type Editor } from "@tiptap/react";
import type { Node } from "@tiptap/pm/model";
import { NodeSelection } from "@tiptap/pm/state";
import Collaboration from "@tiptap/extension-collaboration";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import { HocuspocusProvider } from "@hocuspocus/provider";
import { IndexeddbPersistence } from "y-indexeddb";
import * as Y from "yjs";
import { isPackageLink, BlockIds, EDITOR_PROTOCOL_VERSION, isDurable, readDocument } from "@amate/editor";
import { InkExtension } from '../highlights/ink';
import { InkLayer } from '../highlights/layer';
import { Marker } from '../highlights/marker';
import { invalidateHighlights } from '../highlights/provider';
import { TextColor } from "./text-color";
import { Bold, Italic, Underline, Strikethrough, Heading1, Heading2, List, ListOrdered, ListChecks, Quote, Code2, GitFork, Sigma, Link as LinkIcon, Table2, ImagePlus, Undo2, Redo2 } from "lucide-react";
import { DocumentNotice, SavingStatus } from "@/components/workspace/document-status";
import type { AmateLoadingScreenProps } from "@/components/brand-motion/AmateLoadingScreen";
import { collaborationConnectionTimeoutMs } from "@/lib/collaboration-timeout";
import { readableText } from "@/lib/workspace-branding";
import { request } from "@/components/workspace/types";
import { Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { TaskMarkers } from './task-markers';
import { BlockEditor } from "./block-editor";
import { FormulaDialog, type FormulaDialogHandle } from "./formula-dialog";
import { BlockEditorsVisibility } from "./block-editors";
import { BlockEditorsExtension } from "./block-editors-decorations";
import { companionWritingExtension } from "./companion-writing";
import { DocumentMinimap } from "./document-minimap";
import { EditingSurface, useEditorEditing } from "./editing-surface";
import { clientSchemaExtensions, mermaidBlock } from "./mermaid-code-block";
import { changeBlock } from "./block-history";
import { isSingleBlockFile, SkillFileGuard } from "./skill-guard";

type CollaborationSession = { skillEntry?: boolean; fileFormat?: string | null; url: string; token: string; user: { id: string; name: string; color: string } };
type PresenceUser = { id?: string; name: string; color: string };
type ConnectionFailure = { title: string; detail: string; kind?: 'save' | 'version' };
type Connection = { skillEntry?: boolean; fileFormat?: string | null; document: Y.Doc; provider: HocuspocusProvider; user: CollaborationSession["user"]; cache?: IndexeddbPersistence };
export type DocumentConnectionScreen = AmateLoadingScreenProps & { documentId: string };

function presenceColors(background: unknown) {
  if (typeof background === "string" && /^#[0-9a-f]{6}$/i.test(background)) {
    return { backgroundColor: background, color: readableText(background) };
  }
  return { backgroundColor: "var(--amate-brand)", color: "var(--amate-on-brand)" };
}

function renderCollaborationCaret(user: Record<string, unknown>) {
  const { backgroundColor, color } = presenceColors(user.color);
  const caret = document.createElement("span");
  caret.className = "collaboration-carets__caret";
  caret.style.borderColor = backgroundColor;

  const label = document.createElement("span");
  label.className = "collaboration-carets__label";
  label.style.backgroundColor = backgroundColor;
  label.style.color = color;
  label.textContent = typeof user.name === "string" ? user.name : "";
  caret.append(label);
  return caret;
}

function coversDocument(stateVector: Uint8Array, revision: string, document: Y.Doc) {
  try {
    return isDurable(Y.encodeStateVector(document), stateVector) && readDocument(document).revision === revision;
  } catch { return false; }
}

function clickedEditorLink(root: HTMLElement, event: MouseEvent) {
  if (event.button !== 0 || event.shiftKey || event.altKey || !(event.target instanceof Element)) return null;
  const link = event.target.closest<HTMLAnchorElement>("a[href]");
  return link?.getAttribute("href") && link.closest("[contenteditable]") === root ? link : null;
}

export function CollaborativeEditor({ documentId, canEdit, canInspect, onRevision, onLoadingChange, toolbar, notices, savingTitle, showBlockEditors = false }: {
  documentId: string; canEdit: boolean; canInspect: boolean; showBlockEditors?: boolean;
  toolbar: HTMLElement | null; notices: HTMLElement | null; savingTitle: boolean;
  onRevision: (revision: string) => void;
  onLoadingChange: (screen: DocumentConnectionScreen | null) => void;
}) {
  const t = useT();
  const [connection, setConnection] = useState<Connection | null>(null);
  const [ready, setReady] = useState(false);
  const [connectionState, setConnectionState] = useState<'starting' | 'reconnecting' | 'online' | 'offline'>('starting');
  const [saveState, setSaveState] = useState<'saving' | 'saved' | null>(null);
  const pending = saveState === 'saving';
  const [people, setPeople] = useState<PresenceUser[]>([]);
  const [error, setError] = useState<ConnectionFailure | null>(null);
  const [retry, setRetry] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const reconnectInPlace = useRef<(() => boolean) | null>(null);
  const retryAttempt = useRef<{ promise: Promise<void>; finish: () => void } | null>(null);
  const retryCopy = useRef<{ userId: string; documentId: string; update: Uint8Array } | null>(null);
  const revisionCallback = useRef(onRevision);
  useEffect(() => { revisionCallback.current = onRevision; }, [onRevision]);

  useEffect(() => {
    let disposed = false;
    let active: Connection | null = null;
    let latestVector: Uint8Array | undefined;
    let latestRevision = "";
    let connected = false;
    let synchronized = false;
    let terminalError = false;
    let offlineClosePending = false;
    let onlineReconnectPending = false;
    let deadline: number | undefined;
    let refreshTimer: ReturnType<typeof setInterval> | undefined;
    let tokenRequestError: unknown;
    const controller = new AbortController();
    const requestSession = () => request<CollaborationSession>(`/api/documents/${documentId}/session`, {
      method: "POST", body: "{}", signal: controller.signal,
    });
    setConnection(null); setReady(false); setError(null); setSaveState(retryCopy.current ? 'saving' : null); setPeople([]);
    function clearDeadline() {
      window.clearTimeout(deadline);
      deadline = undefined;
    }
    function waitingState() { return synchronized || retryAttempt.current ? 'reconnecting' : 'starting'; }
    function waitForServer() {
      if (!navigator.onLine) { setConnectionState('offline'); return; }
      // Automatic socket retries share a deadline until this document synchronizes.
      if (deadline !== undefined) return;
      setConnectionState(waitingState());
      deadline = window.setTimeout(() => {
        if (!disposed && !terminalError) setConnectionState('offline');
      }, collaborationConnectionTimeoutMs);
    }
    function showTimeout() {
      // Keep the timeout visible across automatic socket retries until sync or a manual retry.
      waitForServer();
      setConnectionState('offline');
    }
    function handleSessionFailure(cause: unknown) {
      if (disposed) return;
      const status = (cause as { status?: number })?.status;
      if (!navigator.onLine || status === 408 || status === 504) { showTimeout(); return; }
      clearDeadline();
      terminalError = true;
      const title = status && [401, 403, 404].includes(status) ? "No se pudo acceder al documento" : "No se pudo cargar el editor";
      setError({ title, detail: cause instanceof Error ? cause.message : clientT("No se pudo abrir el editor.") });
    }
    function resumeConnection() {
      if (disposed || terminalError || !navigator.onLine || !active) return;
      waitForServer();
      void active.provider.connect().catch(() => { /* The deadline covers failed socket attempts. */ });
    }
    reconnectInPlace.current = () => {
      if (!active || terminalError) return false;
      clearDeadline();
      waitForServer();
      const socket = active.provider.configuration.websocketProvider.webSocket;
      if (socket && socket.readyState !== WebSocket.CLOSED) {
        onlineReconnectPending = true;
        active.provider.disconnect();
      } else {
        resumeConnection();
      }
      return true;
    };
    function onOffline() {
      clearDeadline();
      offlineClosePending ||= connected;
      onlineReconnectPending = false;
      connected = false;
      active?.provider.disconnect();
      setPeople([]); setConnectionState('offline');
    }
    function onOnline() {
      if (disposed || terminalError) return;
      if (!active) { setRetry(value => value + 1); return; }
      onlineReconnectPending = offlineClosePending;
      resumeConnection();
    }
    async function connect() {
      waitForServer();
      if (!navigator.onLine) return;
      try {
        const session = await requestSession();
        if (disposed) return;
        clearDeadline();
        setConnectionState(navigator.onLine ? waitingState() : 'offline');
        const document = new Y.Doc();
        const cache = canEdit ? new IndexeddbPersistence(`amate:${session.user.id}:${documentId}`, document) : undefined;
        if (cache) await cache.whenSynced;
        if (disposed) { await cache?.destroy(); document.destroy(); return; }
        const copy = retryCopy.current;
        if (canEdit && copy?.userId === session.user.id && copy.documentId === documentId) Y.applyUpdate(document, copy.update);
        retryCopy.current = null;
        if (document.getXmlFragment("default").length) setReady(true);
        let originalToken = session.token;
        const socketUrl = new URL(session.url, window.location.href);
        socketUrl.searchParams.set('editorProtocol', String(EDITOR_PROTOCOL_VERSION));
        waitForServer();
        const provider = new HocuspocusProvider({
          url: socketUrl.toString(),
          name: documentId,
          document,
          token: async () => {
            if (originalToken) { const token = originalToken; originalToken = ""; return token; }
            try { return (await requestSession()).token; }
            catch (cause) { tokenRequestError = cause; throw cause; }
          },
          onStatus: ({ status }) => {
            if (disposed) return;
            const retryAfterClose = status === "disconnected" && onlineReconnectPending;
            if (status === "disconnected" || status === "connected") {
              offlineClosePending = false;
              onlineReconnectPending = false;
            }
            connected = status === "connected";
            if (!connected) {
              setPeople([]);
              if (!terminalError) waitForServer();
            }
            // online may arrive before disconnect() delivers the old socket's close.
            // Retry once after the SDK has finished closing, preserving its normal backoff.
            if (retryAfterClose) queueMicrotask(resumeConnection);
          },
          onSynced: ({ state }) => {
            if (disposed || terminalError || !state) return;
            synchronized = true;
            window.dispatchEvent(new CustomEvent('amate-application-sync', { detail: { documentId } }));
            invalidateHighlights(documentId);
            clearDeadline();
            setConnectionState(navigator.onLine ? 'online' : 'offline');
            setDismissed(false);
            setReady(true);
            if (latestVector && coversDocument(latestVector, latestRevision, document)) {
              setSaveState("saved");
            }
          },
          onStateless: ({ payload }) => {
            if (disposed || terminalError) return;
            try {
              const message = JSON.parse(payload) as { type: string; versionId?: string; code?: string; stateVector?: string; revision?: string; message?: string };
              if (message.type === 'application-state-changed' && typeof message.versionId === 'string') {
                window.dispatchEvent(new CustomEvent('amate-application-sync', { detail: { documentId, versionId: message.versionId } }));
              }
              if (message.type === 'highlights-changed') invalidateHighlights(documentId);
              if (message.type === 'durable' && latestRevision && latestRevision !== message.revision) invalidateHighlights(documentId, 650);
              if (message.type === "save-error") {
                terminalError = true;
                offlineClosePending = onlineReconnectPending = false;
                setError(message.code === "editor_version_mismatch"
                  ? { kind: 'version', title: "No se pudo cargar el editor", detail: "Recarga la página para abrir este bloque con la versión actual del editor." }
                  : { kind: 'save', title: "No se pudo guardar", detail: message.message || "No pudimos confirmar tus cambios. Reconecta para volver a sincronizarlos." });
              }
              if (message.type === "durable" && message.stateVector) {
                latestVector = Uint8Array.from(atob(message.stateVector), character => character.charCodeAt(0));
                latestRevision = message.revision || "";
                if (coversDocument(latestVector, latestRevision, document)) {
                  setSaveState("saved");
                  if (message.revision) revisionCallback.current(message.revision);
                } else if (canEdit && synchronized && !isDurable(Y.encodeStateVector(document), latestVector)) {
                  // The local document includes changes the server has not acknowledged yet.
                  setSaveState("saving");
                }
              }
            } catch { /* Ignore unrelated provider messages. */ }
          },
          onAuthenticationFailed: () => {
            if (disposed) return;
            // The provider also reports local token-request failures as authentication failures.
            if (tokenRequestError) {
              active?.provider.disconnect();
              handleSessionFailure(tokenRequestError);
              tokenRequestError = undefined;
              return;
            }
            terminalError = true;
            offlineClosePending = onlineReconnectPending = false;
            setReady(false);
            setError({ title: "No se pudo acceder al documento", detail: "Tu acceso cambió o la sesión caducó. Vuelve a abrir el documento." });
          },
          onClose: ({ event }) => {
            if (!disposed && !terminalError && event.code === 4408) {
              showTimeout();
              return;
            }
            if (disposed || !([4401, 4403].includes(event.code) || (event.code === 1000 && event.reason))) return;
            terminalError = true;
            offlineClosePending = onlineReconnectPending = false;
            connected = false;
            if (event.code === 4401 || event.code === 4403) {
              setReady(false);
              setError({ title: "No se pudo acceder al documento", detail: "Tu acceso cambió o la sesión caducó. Vuelve a abrir el documento." });
              return;
            }
            // The server sends save-error before closing a rejected update. Keep
            // that explanation instead of replacing it with a generic close.
            setError(current => current ?? { title: "Se cerró la sesión del documento", detail: "El servidor cerró la sesión de este documento. Vuelve a conectar para revisar tu acceso y sincronizar tus cambios pendientes." });
          },
          onAwarenessUpdate: ({ states }) => {
            if (disposed) return;
            const seen = new Set<string>();
            const users: PresenceUser[] = [];
            for (const state of states) {
              const user = state.user as PresenceUser | undefined;
              if (!user?.name || user.id === session.user.id) continue;
              const key = user.id || `${user.name}:${user.color}`;
              if (!seen.has(key)) { seen.add(key); users.push(user); }
            }
            setPeople(users);
          },
        });
        document.on("update", (_update, _origin, _doc, transaction) => {
          if (disposed || terminalError) return;
          if (latestVector && coversDocument(latestVector, latestRevision, document)) {
            setSaveState("saved");
            revisionCallback.current(latestRevision);
          } else if (transaction.local && canEdit) {
            setSaveState("saving");
          }
        });
        active = { document, skillEntry:session.skillEntry, fileFormat: session.fileFormat, provider, user: session.user, cache };
        refreshTimer = setInterval(() => { if (connected && !disposed) void provider.sendToken(); }, 4 * 60 * 1000);
        setConnection(active);
      } catch (cause) { handleSessionFailure(cause); }
    }
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    void connect();
    return () => {
      disposed = true;
      reconnectInPlace.current = null;
      window.removeEventListener("offline", onOffline); window.removeEventListener("online", onOnline);
      clearDeadline(); clearInterval(refreshTimer); controller.abort();
      active?.provider.destroy(); void active?.cache?.destroy(); active?.document.destroy();
    };
  }, [documentId, canEdit, retry]);

  const retrySession = useCallback(() => {
    if (retryAttempt.current) return retryAttempt.current.promise;
    if (!navigator.onLine) return Promise.resolve();
    let finish!: () => void;
    const promise = new Promise<void>(resolve => { finish = resolve; });
    retryAttempt.current = { promise, finish };
    setDismissed(false);
    setConnectionState('reconnecting');
    if (!reconnectInPlace.current?.()) {
      // A rejected session needs new credentials. Keep unacknowledged edits through the retry.
      if (pending && canEdit && connection) retryCopy.current = {
        userId: connection.user.id, documentId, update: Y.encodeStateAsUpdate(connection.document),
      };
      setRetry(value => value + 1);
    }
    return promise;
  }, [pending, canEdit, connection, documentId]);

  const dismissScreen = useCallback(() => setDismissed(true), []);
  const offline = connectionState === 'offline';
  const state = error || connectionState === 'offline' ? 'error' : connectionState === 'online' ? 'ready' : connectionState;
  const usable = Boolean(connection && ready && !error);
  const screenState = error?.kind || (dismissed && usable) ? 'ready' : state;
  const message = screenState === 'error' ? t(error?.title ?? 'Sin conexión') : undefined;
  const detail = screenState === 'error' ? [error && t(error.detail), pending && t('pendingSyncChanges')].filter(Boolean).join(' · ') || undefined : undefined;
  const onRetry = screenState !== 'ready' && navigator.onLine ? retrySession : undefined;
  const onDismiss = usable && (screenState === 'error' || screenState === 'reconnecting') ? dismissScreen : undefined;
  useLayoutEffect(() => {
    if (state === 'ready' || state === 'error') {
      retryAttempt.current?.finish();
      retryAttempt.current = null;
    }
  }, [state]);
  useLayoutEffect(() => {
    onLoadingChange({ documentId, state: screenState, message, detail, onRetry, onDismiss });
  }, [onLoadingChange, documentId, screenState, message, detail, onRetry, onDismiss]);
  useLayoutEffect(() => () => {
    retryAttempt.current?.finish();
    retryAttempt.current = null;
    onLoadingChange(null);
  }, [onLoadingChange, documentId]);
  const status = savingTitle ? 'saving' : connectionState === 'online' ? saveState : null;
  return <>
    {toolbar && createPortal(<>
      {status && (!error || savingTitle) && <SavingStatus state={status} />}
      {!error && !offline && canInspect && people.length > 0 && <div className="presence-list" role="group"
        data-remaining={people.length > 1 ? '+' + (people.length - 1) : undefined} title={people.map(person => person.name).join(', ')}
        aria-label={t("Personas en este documento")}>
        {people.slice(0, 3).map(person => <span key={person.id || person.name} title={person.name} aria-label={person.name} className="presence-avatar"
          style={presenceColors(person.color)}>{person.name.slice(0, 1).toUpperCase()}</span>)}
        {people.length > 3 && <span className="presence-avatar presence-overflow" title={people.slice(3).map(person => person.name).join(", ")}>+{people.length - 3}</span>}
      </div>}
    </>, toolbar)}
    {notices && createPortal(error?.kind
      ? <DocumentNotice title={t(error.title)} detail={[t(error.detail), pending ? t("pendingSyncChanges") : ""].filter(Boolean).join(" · ")}
          action={t(error.kind === 'version' ? "Recargar la página" : "Volver a conectar")}
          onAction={error.kind === 'version' ? () => window.location.reload() : retrySession} />
      : offline && dismissed && usable ? <DocumentNotice offline title={t("Sin conexión")} detail={pending ? t("pendingSyncChanges") : undefined}
          action={navigator.onLine ? t("Volver a conectar") : undefined} onAction={retrySession} /> : null, notices)}
    {connection && ready && (!error || error.kind === 'save')
      ? <BlockEditorsVisibility.Provider value={canInspect && showBlockEditors}><TiptapEditor key={documentId + retry + (error?.kind ?? '')} documentId={documentId} connection={connection} canEdit={canEdit && !error} canInspect={canInspect} readOnlyRole={!canEdit} /></BlockEditorsVisibility.Provider>
      : !error && <div className="editor-loading"><div className="skeleton skeleton-line" /><div className="skeleton skeleton-line" /><div className="skeleton skeleton-line short" /></div>}
  </>;
}

// Save acknowledgements and presence must not reconfigure the ProseMirror view.
// y-tiptap retains a structural migration plan until its next transaction;
// replaying that view on each acknowledgement can publish the plan repeatedly.
// Attribution visibility travels through context, keeping this memo stable too.
const TiptapEditor = memo(function TiptapEditor({ connection, canEdit, canInspect, readOnlyRole, documentId }: { connection: Connection; canEdit: boolean; canInspect: boolean; readOnlyRole: boolean; documentId: string }) {
  const t = useT();
  const formulaDialog = useRef<FormulaDialogHandle>(null);
  const editor = useEditor({
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    editable: canEdit,
    extensions: [
      ...clientSchemaExtensions.map(extension => extension.name === "starterKit" && (!canEdit || !!connection.fileFormat)
        // A keyboard landing paragraph after the last database is an editing aid.
        // In a reader session it would be an unsolicited write to the shared Y.Doc.
        ? extension.configure({ trailingNode: false })
        : extension.name === "skillProperties" ? extension.configure({ entry:connection.skillEntry })
        : extension.name === "skillImage" || extension.name === "skillInlineImage" || extension.name === "skillBinary" ? extension.configure({ documentId, canInspect })
        : (extension.name === "databaseBlock" || extension.name === "applicationBlock" || extension.name === "voiceNote") ? extension.configure({ documentId }) : extension.name === "amateBlockIds"
        ? BlockIds.configure({ document: connection.document, enabled: canEdit })
        : extension.name === "inlineMath" || extension.name === "blockMath"
          ? extension.configure({ onClick: canEdit ? (node: Node, position: number) => formulaDialog.current?.editFormula(node, position) : undefined })
          : extension),
      InkExtension,
      TaskMarkers.configure({ document: connection.document }),
      BlockEditorsExtension.configure({ document: connection.document }),
      SkillFileGuard.configure({ portable: !!connection.fileFormat }),
      companionWritingExtension(connection.provider),
      Collaboration.configure({ document: connection.document, field: "default" }),
      ...(canInspect ? [CollaborationCaret.configure({ provider: connection.provider, user: connection.user, render: renderCollaborationCaret })] : []),
    ],
    editorProps: {
      attributes: { class: "amate-prose", "data-reading-content": "", "aria-label": canEdit ? t("Contenido del documento") : t("Contenido del documento, solo lectura"), spellcheck: "true" },
      handleDOMEvents: {
        mousedown(view, event) {
          if (!view.editable || !clickedEditorLink(view.dom, event)) return false;
          // Keep the click from focusing the editable surface and moving the link.
          event.preventDefault();
          return true;
        },
        click(view, event) {
          const link = (view.editable || connection.fileFormat) && clickedEditorLink(view.dom, event);
          if (!link) return false;
          // Browsers treat an ordinary click in contenteditable as editing.
          event.preventDefault();
          const href = link.getAttribute('href');
          const target = isPackageLink(href) && (connection.fileFormat || view.state.doc.firstChild?.type.name === 'skillProperties')
            ? '/api/documents/' + documentId + '/skill-file?open&target=' + encodeURIComponent(href) : link.href;
          window.open(target, event.metaKey || event.ctrlKey ? "_blank" : link.target || "_self", "noopener,noreferrer");
          return true;
        },
      },
      handleKeyDown(view, event) {
        const { selection } = view.state;
        if (canEdit && (event.key === "Enter" || event.key === " ") && selection instanceof NodeSelection && (selection.node.type.name === "inlineMath" || selection.node.type.name === "blockMath")) {
          event.preventDefault();
          formulaDialog.current?.editFormula(selection.node, selection.from);
          return true;
        }
        return false;
      },
    },
  });
  return <EditingSurface editor={editor} canEdit={canEdit}>{editor && canInspect && <InkLayer editor={editor} doc={connection.document}/>}{editor && <BlockEditor editor={editor} documentId={documentId} portable={!!connection.fileFormat} canEdit={canEdit} canInspect={canInspect} toolbar={openImage => <EditorToolbar doc={connection.document} userId={connection.user.id} editor={editor} portable={!!connection.fileFormat} onImage={openImage} onFormula={() => formulaDialog.current?.openFormula()} />} />}{editor && <DocumentMinimap />}{canEdit && editor && <FormulaDialog editor={editor} ref={formulaDialog} />}{readOnlyRole && <div className="readonly-note">{t("Tienes acceso de lectura a este documento.")}</div>}</EditingSurface>;
});

function EditorToolbar({ editor, doc, userId, portable, onImage, onFormula }: { editor: Editor; doc: Y.Doc; userId: string; portable: boolean; onImage: () => void; onFormula: () => void }) {
  const t = useT();
  const editing = useEditorEditing();
  const state = useEditorState({ editor, selector: ({ editor: current }) => ({
    underline: current.isActive('underline'), color: current.getAttributes('textColor').color as string | undefined,
    bold: current.isActive("bold"), italic: current.isActive("italic"), strike: current.isActive("strike"),
    h1: current.isActive("heading", { level: 1 }), h2: current.isActive("heading", { level: 2 }),
    list: current.isActive("bulletList"), ordered: current.isActive("orderedList"), tasks: current.isActive("taskList"),
    quote: current.isActive("blockquote"), code: current.isActive("codeBlock"), mermaid: current.isActive("codeBlock", { language: "mermaid" }), formula: current.isActive("inlineMath") || current.isActive("blockMath"), link: current.isActive("link"), table: current.isActive("table"),
    undo: current.can().undo(), redo: current.can().redo(),
    plain: isSingleBlockFile(current.state.doc) || (current.state.selection instanceof NodeSelection && current.state.selection.node.type.name === 'voiceNote'),
  }) });
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkValue, setLinkValue] = useState("");
  const actions = [
    ...(state.plain ? [] : [
      { label: t("Negrita · ⌘B"), icon: Bold, active: state.bold, action: () => editor.chain().focus().toggleBold().run() },
      { label: t("Cursiva · ⌘I"), icon: Italic, active: state.italic, action: () => editor.chain().focus().toggleItalic().run() },
      { label: t("Subrayado · ⌘U"), icon: Underline, active: state.underline, action: () => editor.chain().focus().toggleMark('underline').run() },
      { label: t("Tachado"), icon: Strikethrough, active: state.strike, action: () => editor.chain().focus().toggleStrike().run() },
      { label: t("Encabezado 1"), icon: Heading1, active: state.h1, action: () => editor.chain().focus().toggleHeading({ level: 1 }).run(), divider: true },
      { label: t("Encabezado 2"), icon: Heading2, active: state.h2, action: () => editor.chain().focus().toggleHeading({ level: 2 }).run() },
      { label: t("Lista"), icon: List, active: state.list, action: () => editor.chain().focus().toggleBulletList().run(), divider: true },
      { label: t("Lista numerada"), icon: ListOrdered, active: state.ordered, action: () => editor.chain().focus().toggleOrderedList().run() },
      { label: t("Lista de tareas"), icon: ListChecks, active: state.tasks, action: () => editor.chain().focus().toggleTaskList().run() },
      { label: t("Cita"), icon: Quote, active: state.quote, action: () => editor.chain().focus().toggleBlockquote().run(), divider: true },
      { label: t("Bloque de código"), icon: Code2, active: state.code, action: () => editor.chain().focus().toggleCodeBlock().run() },
      { label: t("Insertar diagrama Mermaid"), icon: GitFork, active: state.mermaid, action: () => changeBlock(editor, () => editor.chain().focus().insertContent(mermaidBlock()).run()) },
      { label: t("Insertar fórmula"), icon: Sigma, active: state.formula, action: onFormula },
      { label: t("Enlace"), icon: LinkIcon, active: state.link, action: () => { setLinkValue(editor.getAttributes("link").href || ""); setLinkOpen(true); } },
      { label: t("Insertar tabla"), icon: Table2, active: state.table, action: () => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
      { label: t("Insertar imagen"), icon: ImagePlus, active: false, action: onImage },
    ]),
    { label: t("Deshacer · ⌘Z"), icon: Undo2, active: false, disabled: !state.undo, action: () => editor.chain().focus().undo().run(), divider: !state.plain },
    { label: t("Rehacer · ⌘⇧Z"), icon: Redo2, active: false, disabled: !state.redo, action: () => editor.chain().focus().redo().run() },
  ];
  return <>
    <div className={`editor-toolbar ${editing ? "" : "editor-toolbar-inactive"}`} role="toolbar" aria-label={t("Formato del documento")} aria-hidden={!editing} inert={!editing}>{actions.map(({ label, icon: Icon, active, action, divider, disabled }) =>
      <Fragment key={label}>
        <button type="button" className={`toolbar-button ${active ? "is-active" : ""} ${divider ? "toolbar-divider" : ""}`}
          aria-label={label} title={label} aria-pressed={active} onClick={action} disabled={disabled}><Icon size={16} /></button>
        {Icon === Strikethrough && <><TextColor editor={editor} active={state.color} userId={userId} /><Marker editor={editor} userId={userId} doc={doc}/></>}
      </Fragment>)}</div>
    {/* Keep this slot mounted: moving a cell between mousedown and mouseup loses the caret. */}
    <div className={`table-toolbar ${editing && state.table ? "" : "table-toolbar-inactive"}`} role="toolbar" aria-label={t("Editar tabla")} aria-hidden={!editing || !state.table} inert={!editing || !state.table} onMouseDown={(event) => event.preventDefault()}><button type="button" onClick={() => editor.chain().focus().addRowAfter().run()}>{t("+ Fila")}</button><button type="button" onClick={() => editor.chain().focus().addColumnAfter().run()}>{t("+ Columna")}</button><button type="button" onClick={() => editor.chain().focus().deleteRow().run()}>{t("Eliminar fila")}</button><button type="button" onClick={() => editor.chain().focus().deleteColumn().run()}>{t("Eliminar columna")}</button><button type="button" onClick={() => editor.chain().focus().deleteTable().run()}>{t("Eliminar tabla")}</button></div>
    <Dialog open={linkOpen} onOpenChange={setLinkOpen} title={t("Añadir enlace")} description={t(portable ? "Usa una dirección web, un correo o la ruta de un archivo de la carpeta." : "Usa una dirección web, correo o enlace relativo.")}><form onSubmit={(event) => { event.preventDefault(); if (linkValue && !/^(https?:\/\/|mailto:|\/|#)/i.test(linkValue) && !(portable && isPackageLink(linkValue))) return; if (linkValue) editor.chain().focus().extendMarkRange("link").setLink({ href: linkValue }).run(); else editor.chain().focus().extendMarkRange("link").unsetLink().run(); setLinkOpen(false); }}><label className="field-label" htmlFor="document-link">{t("Dirección")}</label><input id="document-link" className="input" placeholder="https://…" value={linkValue} onChange={(event) => setLinkValue(event.target.value)} pattern={portable ? undefined : "(https?://|mailto:|/|#).*"} /><div className="dialog-actions"><Button variant="ghost" onClick={() => setLinkOpen(false)}>{t("Cancelar")}</Button><Button type="submit">{linkValue ? t("Guardar enlace") : t("Quitar enlace")}</Button></div></form></Dialog>
  </>;
}
