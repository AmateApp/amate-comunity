"use client";


import { useT, clientT as t } from "@/i18n/client";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import dynamic from "next/dynamic";
import type { Editor } from "@tiptap/react";
import type { Transaction } from "@tiptap/pm/state";
import { Bot, Loader2, SquareTerminal } from "lucide-react";
import { Avatar, AvatarBadge, AvatarFallback, AvatarGroup, AvatarGroupCount, AvatarImage } from "@/components/ui/avatar";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { dateLabel, request } from "@/components/workspace/types";
import type { BlockEditDetail, BlockEditorActor, BlockEditorEntry, BlockEditorsResponse } from "@/lib/block-editors";
import { blockEditorsPluginKey, emptyBlockEditorAnchors, showBlockEditorFooters } from "./block-editors-decorations";

const VersionPreview = dynamic(() => import("@/components/workspace/version-preview"), {
  ssr: false,
  loading: () => <p role="status">{t("Cargando vista previa…")}</p>,
});

export const BlockEditorsVisibility = createContext(false);
const emptyBlocks: BlockEditorsResponse["blocks"] = [];

function useBlockEditors(editor: Editor, documentId: string, enabled: boolean) {
  const t = useT();
  const [blocks, setBlocks] = useState(emptyBlocks);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let pending = false;
    let changedTimer: ReturnType<typeof setTimeout> | undefined;
    async function refresh() {
      if (pending || controller.signal.aborted || globalThis.document.visibilityState !== "visible") return;
      pending = true;
      try {
        const result = await request<BlockEditorsResponse>(`/api/documents/${encodeURIComponent(documentId)}/block-editors`, { signal: controller.signal, cache: "no-store" });
        if (!controller.signal.aborted) { setBlocks(result.blocks); setError(""); }
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : t("No se pudieron cargar los editores."));
      } finally {
        pending = false;
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    setLoading(true);
    void refresh();
    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      if (!transaction.docChanged) return;
      clearTimeout(changedTimer);
      changedTimer = setTimeout(() => { void refresh(); }, 1800);
    };
    const onVisible = () => { if (globalThis.document.visibilityState === "visible") void refresh(); };
    editor.on("transaction", onTransaction);
    globalThis.document.addEventListener("visibilitychange", onVisible);
    const timer = setInterval(() => { void refresh(); }, 15000);
    return () => {
      controller.abort();
      clearTimeout(changedTimer);
      clearInterval(timer);
      editor.off("transaction", onTransaction);
      globalThis.document.removeEventListener("visibilitychange", onVisible);
    };
  }, [editor, documentId, retry, enabled]);
  return { blocks, loading, error, retry: () => setRetry(value => value + 1) };
}

type PreviewSelection = { blockId: string; entries: BlockEditorEntry[]; actorKey: string; overflow: boolean };

export function BlockEditors({ editor, documentId }: { editor: Editor; documentId: string }) {
  const t = useT();
  const enabled = useContext(BlockEditorsVisibility);
  const summary = useBlockEditors(editor, documentId, enabled);
  const [selection, setSelection] = useState<PreviewSelection | null>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const byBlock = useMemo(() => new Map(summary.blocks.map(block => [block.blockId, block.editors])), [summary.blocks]);
  const blockIds = JSON.stringify(enabled ? summary.blocks.filter(block => block.editors.length).map(block => block.blockId) : []);
  useEffect(() => { showBlockEditorFooters(editor, JSON.parse(blockIds) as string[]); }, [editor, blockIds]);
  useEffect(() => () => { if (!editor.isDestroyed) showBlockEditorFooters(editor, []); }, [editor]);
  const subscribe = useCallback((listener: () => void) => {
    editor.on("transaction", listener);
    return () => { editor.off("transaction", listener); };
  }, [editor]);
  const snapshot = useCallback(() => editor.isDestroyed ? emptyBlockEditorAnchors : blockEditorsPluginKey.getState(editor.state)?.anchors ?? emptyBlockEditorAnchors, [editor]);
  const anchors = useSyncExternalStore(subscribe, snapshot, () => emptyBlockEditorAnchors);

  function openPreview(blockId: string, entries: BlockEditorEntry[], actorKey: string, overflow: boolean, trigger: HTMLElement) {
    returnFocus.current = trigger;
    setSelection({ blockId, entries, actorKey, overflow });
  }
  const selectedEntry = selection && ((byBlock.get(selection.blockId) ?? selection.entries).find(entry => entry.actor.key === selection.actorKey) ?? selection.entries[0]);

  if (!enabled) return null;
  return <>
    {Array.from(anchors, ([blockId, anchor]) => {
      const entries = byBlock.get(blockId);
      if (!entries?.length) return null;
      return createPortal(<AvatarGroup className="block-editors-avatar-group" aria-label={t("blockEditorsCount", { count: entries.length })}>
        {entries.slice(0, 5).map((entry, index) => <EditorAvatar key={entry.actor.key} documentId={documentId} entry={entry} order={entries.length - index} onSelect={trigger => openPreview(blockId, entries, entry.actor.key, false, trigger)} />)}
        {entries.length > 5 && <button type="button" className="block-editor-avatar-button block-editor-overflow" data-block-editors-overflow="" aria-label={t("Ver {{value0}} editores más de este bloque", { value0: entries.length - 5 })} title={t("{{value0}} editores más", { value0: entries.length - 5 })} onClick={event => openPreview(blockId, entries.slice(5), entries[5].actor.key, true, event.currentTarget)}><AvatarGroupCount>+{entries.length - 5}</AvatarGroupCount></button>}
      </AvatarGroup>, anchor, blockId);
    })}
    {summary.loading && !summary.blocks.length && <p className="block-editors-status" role="status"><Loader2 size={13} className="spin" />{t("Cargando editores de los bloques…")}</p>}
    {summary.error && <p className="block-editors-status" role="status">{t(summary.error)} <button type="button" onClick={summary.retry}>{t("Reintentar")}</button></p>}
    {!summary.loading && !summary.error && !summary.blocks.length && <p className="block-editors-status">{t("Los editores aparecerán debajo de cada bloque a partir de sus próximos cambios.")}</p>}
    <Dialog open={Boolean(selection)} onOpenChange={open => { if (!open) setSelection(null); }} title={selection?.overflow ? t("Más editores del bloque") : t("Último cambio de {{value0}}", { value0: selectedEntry ? editorName(selectedEntry.actor, t) : t("este editor") })} description={t("Consulta la última edición registrada de cada persona o agente en este bloque.")} className="block-editor-change-dialog" onCloseAutoFocus={event => {
      event.preventDefault();
      if (returnFocus.current?.isConnected) returnFocus.current.focus();
      else if (!editor.isDestroyed) editor.view.focus();
    }}>
      {selection?.overflow && <div className="block-editors-roster" aria-label={t("Otros editores del bloque")}>{selection.entries.map(entry => <button type="button" key={entry.actor.key} className="block-editor-roster-button" aria-pressed={selection.actorKey === entry.actor.key} onClick={() => setSelection({ ...selection, actorKey: entry.actor.key })}><EditorFace actor={entry.actor} /><span>{editorName(entry.actor, t)}<small>{entry.actor.kind === "agent" ? t("Agente") : t("Persona")}</small></span></button>)}</div>}
      {selectedEntry && <EditorChangePreview key={selectedEntry.actor.key} documentId={documentId} entry={selectedEntry} active={Boolean(selection)} />}
    </Dialog>
  </>;
}

function editorName(actor: BlockEditorActor, translate: ReturnType<typeof useT>) {
  return actor.ownerName ? translate("{{agent}} de {{owner}}", { agent: actor.name, owner: actor.ownerName }) : actor.name;
}

function initials(name: string) {
  return name.trim().split(/\s+/u).slice(0, 2).map(part => Array.from(part)[0] ?? "").join("").toLocaleUpperCase("es") || "?";
}

// Claude logo from Simple Icons (CC0). Shown only for verified Claude OAuth clients.
function ClaudeLogo() {
  return <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z" /></svg>;
}

function EditorFace({ actor }: { actor: BlockEditorActor }) {
  const claude = actor.kind === "agent" && actor.brand === "claude";
  return <Avatar className="block-editor-avatar" data-actor-kind={actor.kind} data-agent-brand={actor.brand ?? undefined} aria-hidden="true">
    {actor.image && <AvatarImage src={actor.image} referrerPolicy="no-referrer" alt="" />}
    <AvatarFallback>{claude ? <ClaudeLogo /> : actor.brand === "codex" ? <SquareTerminal aria-hidden="true" /> : initials(actor.name)}</AvatarFallback>
    {actor.kind === "agent" && <AvatarBadge className="block-editor-agent-badge"><Bot aria-hidden="true" /></AvatarBadge>}
  </Avatar>;
}

function EditorAvatar({ documentId, entry, order, onSelect }: { documentId: string; entry: BlockEditorEntry; order: number; onSelect: (trigger: HTMLElement) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return <HoverCard open={open} onOpenChange={setOpen} openDelay={350} closeDelay={120}>
    {/* Focus restoration must not reopen the preview; keyboard activation opens the dialog. */}
    <HoverCardTrigger asChild onFocus={event => event.preventDefault()}><button type="button" className="block-editor-avatar-button" data-block-editor={entry.actor.key} style={{ zIndex: order }} aria-label={t("Ver último cambio de {{value0}}{{value1}}", { value0: editorName(entry.actor, t), value1: entry.actor.kind === "agent" ? t(", agente") : "" })} onClick={event => { setOpen(false); onSelect(event.currentTarget); }}><EditorFace actor={entry.actor} /></button></HoverCardTrigger>
    <HoverCardContent className="block-editor-hover-card" align="start" side="bottom" sideOffset={8} collisionPadding={12} role="region" aria-label={t("Último cambio de {{value0}}", { value0: editorName(entry.actor, t) })} data-block-editor-preview="">
      <EditorChangePreview documentId={documentId} entry={entry} active={open} />
      <p className="block-editor-hover-hint">{t("Pulsa el avatar para abrir el detalle.")}</p>
    </HoverCardContent>
  </HoverCard>;
}

function EditorChangePreview({ documentId, entry, active }: { documentId: string; entry: BlockEditorEntry; active: boolean }) {
  const t = useT();
  const [result, setResult] = useState<{ key: string; data?: BlockEditDetail; error?: string } | null>(null);
  const [retry, setRetry] = useState(0);
  const key = `${entry.changeId}:${entry.editedAt}`;
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    setResult(null);
    void request<BlockEditDetail>(`/api/documents/${encodeURIComponent(documentId)}/block-edits/${encodeURIComponent(entry.changeId)}`, { signal: controller.signal, cache: "no-store" }).then(data => {
      if (!controller.signal.aborted) setResult({ key, data });
    }).catch(cause => {
      if (!controller.signal.aborted) setResult({ key, error: cause instanceof Error ? cause.message : t("No se pudo cargar este cambio.") });
    });
    return () => controller.abort();
  }, [documentId, entry.changeId, key, active, retry]);
  const current = result?.key === key ? result : null;
  const detail = current?.data;
  return <div className="block-editor-change-preview">
    <div className="block-editor-preview-author"><EditorFace actor={detail?.actor ?? entry.actor} /><span><strong>{t("{{name}} actualizó este bloque.", { name: editorName(detail?.actor ?? entry.actor, t) })}</strong><small>{entry.actor.kind === "agent" ? t("Agente") : t("Persona")} · <time dateTime={detail?.editedAt ?? entry.editedAt}>{dateLabel(detail?.editedAt ?? entry.editedAt)}</time></small></span></div>
    {current?.error ? <div className="block-editor-preview-error" role="alert"><p>{current.error}</p><Button size="sm" variant="outline" onClick={() => setRetry(value => value + 1)}>{t("Reintentar")}</Button></div> : !detail ? <p className="block-editors-status" role="status"><Loader2 size={13} className="spin" />{t("Cargando último cambio…")}</p> : <>
      {detail.changeKind === "format" && <p className="block-editor-format-note">{t("Este cambio modificó el formato del bloque.")}</p>}
      <div className="block-editor-change-sections"><section aria-label={t("Antes del cambio")}><h3>{t("Antes")}</h3><div className="block-editor-change-content">{detail.beforeMarkdown.trim() ? <VersionPreview markdown={detail.beforeMarkdown} /> : <p className="block-editor-empty">{t("Bloque vacío")}</p>}</div></section><section aria-label={t("Después del cambio")}><h3>{t("Después")}</h3><div className="block-editor-change-content">{detail.afterMarkdown.trim() ? <VersionPreview markdown={detail.afterMarkdown} /> : <p className="block-editor-empty">{t("Bloque vacío")}</p>}</div></section></div>
    </>}
  </div>;
}
