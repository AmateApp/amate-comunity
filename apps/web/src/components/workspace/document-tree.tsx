"use client";


import { useT } from "@/i18n/client";
import { BookOpen, ChevronRight, Download, Files, Folder, FolderPlus, MoreHorizontal, Pencil, Plus, Star, Tag, UserPlus } from "lucide-react";
import { hasRole } from "@amate/db/roles";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import * as Tooltip from "@radix-ui/react-tooltip";
import { Button } from "@/components/ui/button";
import { Button as InterfaceButton } from "@ui-sdk/react/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import type { DocumentKind, DocumentSummary, SidebarDocument } from "./types";
import { AccessIndicator, DocumentGlyph, HomePageBadge, TreeHint, visibilityLabels } from "./document-shortcuts";

export function visibleSidebarDocuments(documents: SidebarDocument[], showStarter: boolean, showMemory: boolean) {
  if (showStarter && showMemory) return documents;

  const children = new Map<string, string[]>();
  const hidden = new Set<string>();
  for (const item of documents) {
    if ((!showStarter && item.starterFolder) || (!showMemory && item.scribaMemoryEntry === "folder")) hidden.add(item.id);
    if (!item.parentId) continue;
    const siblings = children.get(item.parentId) ?? [];
    siblings.push(item.id);
    children.set(item.parentId, siblings);
  }
  // Set iteration visits newly added descendants and skips any already visited ids.
  for (const id of hidden) {
    for (const child of children.get(id) ?? []) hidden.add(child);
  }
  return documents.filter(item => !hidden.has(item.id));
}

type TreeActions = {
  selectedId?: string;
  homePageId?: string;
  /** Whether the person may organize the root of the workspace; each node carries its own role. */
  canEdit: boolean;
  /** Moving or deleting a node changes its container, so that is where the editor role is needed. */
  canRelocate: (document: DocumentSummary) => boolean;
  onShare: (document: DocumentSummary, trigger?: HTMLButtonElement) => void;
  onSelect: (document: DocumentSummary) => void;
  onFavorite: (document: SidebarDocument) => void;
  pendingFavorites: ReadonlySet<string>;
  onCreate: (parentId: string | null, kind: DocumentKind) => void;
  onRename: (document: DocumentSummary) => void;
  onSkill?: (document: DocumentSummary) => void;
  onLabel: (document: DocumentSummary) => void;
  onMove: (document: DocumentSummary) => void;
  onDelete: (document: DocumentSummary) => void;
  onDownload: (document: DocumentSummary) => void;
  downloaded?: ReadonlySet<string>;
};

const DOCUMENT_DRAG_TYPE = "application/x-amate-document";
type DragSession = { item: DocumentSummary; nonce: string };
type TreeDrag = {
  sourceId?: string;
  overId: string | null | undefined;
  enabled: boolean;
  active: boolean;
  isValid: (parentId: string | null) => boolean;
  start: (event: DragEvent<HTMLElement>, item: DocumentSummary) => void;
  over: (event: DragEvent<HTMLElement>, parentId: string | null) => void;
  leave: (event: DragEvent<HTMLElement>, parentId: string | null) => void;
  drop: (event: DragEvent<HTMLElement>, parentId: string | null) => void;
  end: () => void;
};

export function DocumentTree({ documents, moving = false, onDropMove, ...actions }: TreeActions & {
  documents: SidebarDocument[];
  moving?: boolean;
  onDropMove: (item: DocumentSummary, parentId: string | null) => Promise<void>;
}) {
  const t = useT();
  const [dragging, setDragging] = useState<DragSession | null>(null);
  const [overId, setOverId] = useState<string | null | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const dragRef = useRef<DragSession | null>(null);
  const pendingRef = useRef(false);
  const mountedRef = useRef(false);
  const instructionsId = useId();
  const workspaceId = documents[0]?.workspaceId || "";
  const { children, byId } = useMemo(() => {
    const children = new Map<string | null, SidebarDocument[]>();
    const byId = new Map(documents.map((item) => [item.id, item]));
    for (const item of documents) {
      const parent = item.parentId && byId.has(item.parentId) ? item.parentId : null;
      const siblings = children.get(parent) || [];
      siblings.push(item); children.set(parent, siblings);
    }
    for (const [parent, siblings] of children) {
      // The sidebar response is ordered by creation time. Show the newest folder first at each level.
      const folders = siblings.filter(item => item.kind === "folder" && !item.scribaMemoryEntry).reverse();
      const memory = siblings.filter(item => item.scribaMemoryEntry === "folder");
      const pages = siblings.filter(item => item.kind === "page");
      children.set(parent, [...folders, ...memory, ...pages]);
    }
    return { children, byId };
  }, [documents]);

  const editable = actions.canEdit || documents.some((item) => hasRole(item.role, "editor"));

  const clearDrag = useCallback(() => {
    dragRef.current = null;
    setDragging(null); setOverId(undefined);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") clearDrag(); };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("dragend", clearDrag);
    window.addEventListener("drop", clearDrag);
    return () => {
      mountedRef.current = false;
      dragRef.current = null;
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("dragend", clearDrag);
      window.removeEventListener("drop", clearDrag);
    };
  }, [clearDrag]);

  useEffect(() => {
    const source = dragRef.current;
    if (source && (!editable || moving || source.item.workspaceId !== workspaceId || !byId.has(source.item.id))) clearDrag();
  }, [editable, moving, workspaceId, byId, clearDrag]);
  const activeBranch = useMemo(() => {
    const branch = new Set<string>();
    const selected = actions.selectedId ? byId.get(actions.selectedId) : undefined;
    let node = selected?.kind === "folder" ? selected : selected?.parentId ? byId.get(selected.parentId) : undefined;
    while (node && !branch.has(node.id)) {
      branch.add(node.id);
      node = node.parentId ? byId.get(node.parentId) : undefined;
    }
    return branch;
  }, [actions.selectedId, byId]);

  const selectionKey = [actions.selectedId, ...activeBranch].join(",");
  const [expansion, setExpansion] = useState(() => ({ selectionKey, overrides: new Map<string, boolean>() }));
  if (expansion.selectionKey !== selectionKey) {
    // A new selection reveals its branch again. Explicitly opened branches stay open.
    setExpansion({
      selectionKey,
      overrides: new Map([...expansion.overrides].filter(([, open]) => open)),
    });
  }

  function isOpen(id: string) {
    return expansion.overrides.get(id) ?? activeBranch.has(id);
  }

  function toggle(id: string, open: boolean) {
    setExpansion(current => {
      const overrides = new Map(current.overrides);
      if (open || activeBranch.has(id)) overrides.set(id, open);
      else overrides.delete(id);
      return { ...current, overrides };
    });
  }

  function select(item: DocumentSummary) {
    if (dragRef.current || pendingRef.current) return;
    if (item.kind === "folder" && item.id === actions.selectedId && !isOpen(item.id)) toggle(item.id, true);
    actions.onSelect(item);
  }

  function navigateTree(event: ReactKeyboardEvent<HTMLElement>) {
    const button = event.target;
    if (!(button instanceof HTMLButtonElement) || !button.matches('.tree-document') || event.altKey || event.ctrlKey || event.metaKey) return;
    const id = button.closest<HTMLElement>('[data-document-id]')?.dataset.documentId;
    if (!id) return;
    const nodes = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('.tree-document'));
    const index = nodes.indexOf(button);
    switch (event.key) {
      case 'ArrowUp': nodes[index - 1]?.focus(); break;
      case 'ArrowDown': nodes[index + 1]?.focus(); break;
      case 'Home': nodes[0]?.focus(); break;
      case 'End': nodes.at(-1)?.focus(); break;
      case 'ArrowRight':
        if (children.has(id)) {
          if (isOpen(id)) nodes[index + 1]?.focus();
          else toggle(id, true);
        }
        break;
      case 'ArrowLeft': {
        const parent = byId.get(id)?.parentId;
        if (children.has(id) && isOpen(id)) toggle(id, false);
        else if (parent) event.currentTarget.querySelector<HTMLButtonElement>(`[data-document-id="${CSS.escape(parent)}"] .tree-document`)?.focus();
        break;
      }
      default: return;
    }
    event.preventDefault();
  }

  function validDrop(parentId: string | null, session = dragRef.current) {
    if (!session || !editable || moving || pendingRef.current) return false;
    const source = session.item;
    if (!actions.canRelocate(source)) return false;
    if (source.workspaceId !== workspaceId || byId.get(source.id)?.workspaceId !== workspaceId || source.parentId === parentId) return false;
    if (parentId === null) return actions.canEdit;
    const target = byId.get(parentId);
    if (!target || target.scribaMemoryEntry || target.workspaceId !== source.workspaceId || !hasRole(target.role, "editor")) return false;
    const visited = new Set<string>(); let cursor: string | null = parentId;
    while (cursor) {
      if (cursor === source.id || visited.has(cursor)) return false;
      visited.add(cursor);
      const ancestor = byId.get(cursor);
      if (!ancestor || ancestor.workspaceId !== source.workspaceId) return false;
      cursor = ancestor.parentId;
    }
    return true;
  }

  function internalDrag(event: DragEvent<HTMLElement>) {
    return Boolean(dragRef.current && Array.from(event.dataTransfer.types).includes(DOCUMENT_DRAG_TYPE));
  }

  function startDrag(event: DragEvent<HTMLElement>, item: DocumentSummary) {
    if (!actions.canRelocate(item) || moving || pendingRef.current || byId.get(item.id)?.workspaceId !== workspaceId) { event.preventDefault(); return; }
    const session = { item: { ...item }, nonce: crypto.randomUUID() };
    event.stopPropagation();
    event.dataTransfer.clearData();
    event.dataTransfer.setData(DOCUMENT_DRAG_TYPE, JSON.stringify({ id: item.id, workspaceId: item.workspaceId, nonce: session.nonce }));
    event.dataTransfer.effectAllowed = "move";
    dragRef.current = session;
    setDragging(session); setOverId(undefined);
  }

  function dragOver(event: DragEvent<HTMLElement>, parentId: string | null) {
    event.stopPropagation();
    if (!internalDrag(event) || !validDrop(parentId)) { event.dataTransfer.dropEffect = "none"; setOverId(undefined); return; }
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    setOverId((current) => current === parentId ? current : parentId);
  }

  function dragLeave(event: DragEvent<HTMLElement>, parentId: string | null) {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    setOverId((current) => current === parentId ? undefined : current);
  }

  function drop(event: DragEvent<HTMLElement>, parentId: string | null) {
    event.preventDefault(); event.stopPropagation();
    // Capture the immutable start revision synchronously, before dragend clears the session.
    const session = dragRef.current;
    if (!session || !internalDrag(event) || !validDrop(parentId, session)) { clearDrag(); return; }
    try {
      const payload = JSON.parse(event.dataTransfer.getData(DOCUMENT_DRAG_TYPE)) as { id?: unknown; workspaceId?: unknown; nonce?: unknown };
      if (payload.id !== session.item.id || payload.workspaceId !== session.item.workspaceId || payload.nonce !== session.nonce) { clearDrag(); return; }
    } catch { clearDrag(); return; }
    pendingRef.current = true; setPending(true); clearDrag();
    void (async () => {
      try {
        await onDropMove(session.item, parentId);
        if (mountedRef.current && parentId) toggle(parentId, true);
      } catch { /* The workspace owns the mutation error and its notification. */ }
      finally { pendingRef.current = false; if (mountedRef.current) setPending(false); }
    })();
  }

  const drag: TreeDrag = { sourceId: dragging?.item.id, overId, enabled: editable && !moving && !pending, active: Boolean(dragging), isValid: validDrop, start: startDrag, over: dragOver, leave: dragLeave, drop, end: clearDrag };
  const announcement = dragging ? overId === undefined ? t("Arrastrando «{{value0}}». Elige una ubicación o pulsa Escape para cancelar.", { value0: dragging.item.title }) : t("Mover «{{value0}}» a {{value1}}.", { value0: dragging.item.title, value1: overId === null ? "la raíz del espacio" : `«${byId.get(overId)?.title || "la ubicación elegida"}»` }) : pending ? t("Moviendo elemento…") : "";

  return <Tooltip.Provider delayDuration={500}><nav aria-label={t("Páginas y carpetas del espacio")} aria-describedby={editable ? instructionsId : undefined} className="document-tree" aria-busy={moving || pending} onKeyDown={navigateTree} onDragLeave={(event) => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setOverId(undefined); }}>
    {editable && <p id={instructionsId} className="sr-only">{t("Arrastra una página o carpeta para moverla. Para teclado o pantalla táctil, usa Mover en su menú.")}</p>}
    <span className="sr-only" role="status" aria-live="polite">{announcement}</span>
    {(children.get(null) || []).map(item => <DocumentTreeNode key={item.id} item={item} childrenByParent={children}
      isOpen={isOpen} onToggle={toggle} depth={0} visited={new Set()} drag={drag} {...actions} onSelect={select} />)}
    <div role="group" aria-label={t("Mover a la raíz del espacio")} aria-disabled={!validDrop(null)} data-tree-root-drop data-drop-target="root" data-drop-active={overId === null ? "true" : undefined} data-drop-valid={dragging ? String(validDrop(null)) : undefined} hidden={!dragging || !actions.canEdit} className="tree-root-drop" onDragEnter={(event) => dragOver(event, null)} onDragOver={(event) => dragOver(event, null)} onDragLeave={(event) => dragLeave(event, null)} onDrop={(event) => drop(event, null)}><Folder size={15} /><span>{t("Raíz del espacio")}</span></div>
  </nav></Tooltip.Provider>;
}

function DocumentTreeNode({ item, childrenByParent, isOpen, onToggle, depth, visited, drag, ...actions }: TreeActions & {
  item: SidebarDocument;
  childrenByParent: Map<string | null, SidebarDocument[]>;
  isOpen: (id: string) => boolean;
  onToggle: (id: string, open: boolean) => void;
  depth: number;
  visited: Set<string>;
  drag: TreeDrag;
}) {
  const t = useT();
  if (visited.has(item.id)) return null;
  const children = childrenByParent.get(item.id) || [];
  const isFolder = item.kind === "folder";
  const expandable = children.length > 0;
  const privateMemory = Boolean(item.scribaMemoryEntry);
  const open = isOpen(item.id);
  const title = item.title || (isFolder ? t("Carpeta sin título") : t("Sin título"));
  const disclosure = expandable && <CollapsibleTrigger asChild>
    <InterfaceButton render={<Button variant="ghost" size="icon" />} data-ambar-control={privateMemory ? undefined : "expand"}
      className={isFolder ? "tree-toggle" : "tree-page-toggle"} aria-label={`${open ? t("Contraer") : t("Expandir")} ${title}`}>
      {isFolder ? <ChevronRight size={14} className={open ? "rotate-90" : ""} /> : <Files size={17} />}
    </InterfaceButton>
  </CollapsibleTrigger>;
  return <Collapsible open={open} onOpenChange={(value) => onToggle(item.id, value)}>
    <div data-document-id={item.id} data-dragging={drag.sourceId === item.id ? "true" : undefined} data-drop-active={drag.overId === item.id ? "true" : undefined} data-drop-target={drag.overId === item.id ? "true" : undefined} data-drop-valid={drag.active ? String(drag.isValid(item.id)) : undefined} draggable={drag.enabled && actions.canRelocate(item)} className={`tree-row ${isFolder ? "tree-row-folder" : ""} ${actions.selectedId === item.id ? "tree-row-active" : ""}`} style={{ "--tree-depth": depth } as CSSProperties} onDragStart={(event) => drag.start(event, item)} onDragEnd={drag.end} onDragEnter={(event) => drag.over(event, item.id)} onDragOver={(event) => drag.over(event, item.id)} onDragLeave={(event) => drag.leave(event, item.id)} onDrop={(event) => drag.drop(event, item.id)}>
      {expandable && isFolder ? disclosure : <span className="tree-toggle" aria-hidden="true" />}
      {expandable && !isFolder && disclosure}
      <TreeHint label={title}>
        <InterfaceButton render={<Button variant="ghost" size="sm" />} data-ambar-control={privateMemory ? undefined : item.kind}
          className="tree-document" aria-description={t(visibilityLabels[item.visibility])} aria-current={actions.selectedId === item.id ? "page" : undefined}
          onClick={() => actions.onSelect(item)}>
          {(isFolder || !expandable) && <DocumentGlyph item={item} />}<span className="tree-title">{title}</span>{item.skillEnabled != null && <span title={t('Habilidad')}><BookOpen size={13} aria-label={t('Habilidad')} /></span>}
          {item.id === actions.homePageId && <HomePageBadge />}
          {actions.downloaded?.has(item.id) && <span className="offline-download-badge" title={t('Disponible sin conexión')} aria-hidden="true"><Download size={12} /></span>}
        </InterfaceButton>
      </TreeHint>
      {item.favorite && <Star className="tree-star" size={12} fill="currentColor" aria-label={t("Favoritos")} />}
      <DropdownMenu.Root>
        <DropdownMenu.Trigger className="tree-menu icon-button" aria-label={t("Opciones de {{value0}}", { value0: item.title })}><MoreHorizontal size={15} /></DropdownMenu.Trigger>
        <DropdownMenu.Portal><DropdownMenu.Content className="dropdown-content" align="start" sideOffset={4}>
          <DropdownMenu.Item className="dropdown-item" disabled={actions.pendingFavorites.has(item.id)} onSelect={() => actions.onFavorite(item)}>
            <Star size={15} fill={item.favorite ? "currentColor" : "none"} />{t(item.favorite ? "Quitar de favoritos" : "Añadir a favoritos")}
          </DropdownMenu.Item>
          {!privateMemory && <>
            {hasRole(item.role, "reader") && <DropdownMenu.Item className="dropdown-item" onSelect={() => actions.onDownload(item)}>
              <Download size={15} />{t(actions.downloaded?.has(item.id) ? 'Actualizar descarga' : 'Descargar sin conexión')}
            </DropdownMenu.Item>}
            <DropdownMenu.Item className="dropdown-item" onSelect={() => actions.onShare(item)}><UserPlus size={14} />{t("Compartir")}</DropdownMenu.Item>
            {isFolder && actions.onSkill && (item.skillEnabled != null ? hasRole(item.role,'reader') : hasRole(item.role,'editor')) &&
              <DropdownMenu.Item className="dropdown-item" onSelect={() => actions.onSkill!(item)}><BookOpen size={14} />{t(item.skillEnabled != null ? 'Propiedades de la habilidad' : 'Usar como habilidad')}</DropdownMenu.Item>}
            {hasRole(item.role, "editor") && <>
              <DropdownMenu.Separator className="dropdown-separator" />
              <DropdownMenu.Item className="dropdown-item" onSelect={() => actions.onCreate(item.id, "page")}><Plus size={15} />{isFolder ? t("Crear página") : t("Crear subpágina")}</DropdownMenu.Item>
              <DropdownMenu.Item className="dropdown-item" onSelect={() => actions.onCreate(item.id, "folder")}><FolderPlus size={15} />{t("Crear subcarpeta")}</DropdownMenu.Item>
              <DropdownMenu.Separator className="dropdown-separator" />
              <DropdownMenu.Item className="dropdown-item" onSelect={() => actions.onRename(item)}><Pencil size={14} />{t("Renombrar")}</DropdownMenu.Item>
              <DropdownMenu.Item className="dropdown-item" onSelect={() => actions.onLabel(item)}><Tag size={14} />{t("Etiqueta de navegación")}</DropdownMenu.Item>
              {actions.canRelocate(item) && <>
                <DropdownMenu.Item className="dropdown-item" onSelect={() => actions.onMove(item)}>{isFolder ? t("Mover carpeta") : t("Mover página")}</DropdownMenu.Item>
                <DropdownMenu.Separator className="dropdown-separator" />
                <DropdownMenu.Item className="dropdown-item destructive" onSelect={() => actions.onDelete(item)}>{isFolder ? t("Eliminar carpeta") : t("Eliminar página")}</DropdownMenu.Item>
              </>}
            </>}
          </>}
        </DropdownMenu.Content></DropdownMenu.Portal>
      </DropdownMenu.Root>
      {item.accessBoundary && <AccessIndicator item={item} onOpen={trigger => actions.onShare(item, trigger)} />}
    </div>
    <CollapsibleContent className="tree-children">{children.map((child) => <DocumentTreeNode key={child.id} item={child} childrenByParent={childrenByParent} isOpen={isOpen} onToggle={onToggle} depth={depth + 1} visited={new Set([...visited, item.id])} drag={drag} {...actions} />)}</CollapsibleContent>
  </Collapsible>;
}
