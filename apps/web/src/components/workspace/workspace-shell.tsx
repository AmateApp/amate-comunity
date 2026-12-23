"use client";


import { appName } from '@/lib/app-name';
import { HighlightsProvider } from '../highlights/provider';
import { HighlightControl } from '../highlights/authors';
import { ApplicationPreviewProvider } from '../editor/applications/preview-context';
import { DatabaseProvider } from '../editor/databases/database-context';
import { useT, clientT as t } from "@/i18n/client";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ComponentProps, type CSSProperties, type ReactNode } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { agentsPath, pagePath, withMemoryFolderTitle } from "@/lib/workspace-links";
import { hasRole } from "@amate/db/roles";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowUpRight, Check, FileText, Folder, FolderOpen, FolderPlus, History, Loader2, Menu, MessageCircle, PanelLeftClose, PanelLeftOpen, Plus, Search, Upload, X } from "lucide-react";
import { authClient } from "@/lib/auth-client";
import { Button } from "@/components/ui/button";
import { Button as InterfaceButton } from "@ui-sdk/react/button";
import { Input as InterfaceInput } from "@ui-sdk/react/input";
import { Kbd } from "@/components/ui/kbd";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog } from "@/components/ui/dialog";
import { BrandWordmark } from "@/components/brand-mark";
import { AmateLoadingScreen, type AmateLoadingScreenProps } from "../brand-motion/AmateLoadingScreen";
import type { DocumentConnectionScreen } from "../editor/collaborative-editor";
import { startPage } from "./start-page";
import { TemplateDialog } from './template-dialog';
import { ImportDialog } from "./import-dialog";
import { TrashDialog } from "./trash-dialog";
import { ShareDialog } from "./share-dialog";
import { ReadingLayout } from "../editor/reading-layout";
import { ReadingSection, revealReadingSection } from "../editor/reading-section";
import { SidebarAccount, SidebarCreateMenu, SidebarNavigation, SidebarPreferencesDialog, SidebarSearch, WorkspaceSwitcher, type SidebarAction } from "./sidebar-navigation";
import { DocumentMenu } from "./document-menu";
import { DocumentNotice, SavingStatus } from "./document-status";
import type { SidebarItem } from "@/lib/sidebar-options";
import "./sidebar.css";
import { DocumentTree, visibleSidebarDocuments } from "./document-tree";
import { NavigationBadge } from "./navigation-badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/tabs';
import { TemporalHistory, type TemporalTarget } from '../temporal/history';
import { DocumentHeader, DocumentInfo } from "./document-header";
import { NavigationLabelDialog } from "./navigation-label-dialog";
import { OfflineDownloadDialog, OfflineNotice, useOfflineDownloads } from './offline-downloads';
import { clearOfflineAccount } from '@/lib/offline/storage';
import { WorkspaceBrandStyle } from "./workspace-brand";
import { hasBrandColors, hasBranding } from "@/lib/workspace-branding";
import { SettingsPage } from "./settings-page";
import { useCommunity } from "../community";
import { availableSettings, SettingsNavigation, type SettingsTab } from "./settings-navigation";
import { DocumentTasks, MyTasks } from '../tasks/document-tasks';
import { NotificationSoundContext } from './notification-sounds';
import { NotificationCenter, useNotificationSummary } from './notification-center';
import { SidebarResizeHandle, useSidebarWidth } from "./sidebar-resize";
import { ShortcutKbd, clientIsMac } from "./shortcut-kbd";
import { ariaShortcut, matchShortcut, type ShortcutId } from "@/lib/shortcuts";
import { useBlockEditorsPreference } from "@/components/editor/block-editors-preference";
import { OPEN_PAGE_EVENT, setPageTitles, titleKey, type OpenPageDetail } from "@/components/editor/wiki-links";
import { SkillDialog, type SkillDialogState } from './skill-dialog';
import { dateLabel, operationId, request, type DocumentDetail, type DocumentKind, type DocumentSummary, type SidebarDocument, type WorkspaceSidebarData, type Version, type Workspace } from "./types";

const InvitationTour = dynamic(() => import('./invitation-tour').then(module => module.InvitationTour), { ssr: false });
const ScribaChat = dynamic(() => import("../scriba/chat").then(module => module.ScribaChat));
const CollaborativeEditor = dynamic(() => import("@/components/editor/collaborative-editor").then((module) => module.CollaborativeEditor), { ssr: false, loading: () => <div className="editor-loading"><div className="skeleton skeleton-line" /><div className="skeleton skeleton-line short" /></div> });
const VersionPreview = dynamic(() => import("./version-preview"), { ssr: false, loading: () => <p role="status">{t("Cargando vista previa…")}</p> });
const DocumentComments = dynamic(() => import('@/components/comments/document-comments').then(module => module.DocumentComments), { ssr: false });

type Modal = "document-info" | "notifications" | "sidebar-preferences" | "import" | "workspace" | "search" | "history" | "temporal" | "trash" | null;
type Toast = { id: number; message: string; error?: boolean };

export function WorkspaceShell() {
  const t = useT();
  const router = useRouter();
  const params = useSearchParams();
  const { data: session, isPending: sessionPending } = authClient.useSession();
  const workspaceParam = params.get("workspace");
  const legacySection = params.get("support");
  const view = params.get("view");
  const legacyTab = legacySection === "plan" || legacySection === "settings" ? "plan"
    : legacySection || view === "agents" || view === "studio" ? "agents" : null;
  const settingsRoute = view === "settings" || view === "setting" || Boolean(legacyTab);
  const memoryRoute = view === "scriba-memory" && !legacySection;
  const entryParam = params.get("entry");
  const memoryEntry = entryParam === "notes" || entryParam === "guide" ? entryParam : "folder";
  const tasksRoute = view === "tasks";
  const showSettings = settingsRoute || memoryRoute;
  const documentParam = (showSettings || tasksRoute) ? null : params.get("document");
  const showAll = view === "all";
  const [loadedWorkspace, setLoadedWorkspace] = useState<string | null>(null);
  const [workspaceList, setWorkspaces] = useState<Workspace[]>();
  const workspaces = workspaceList ?? [];
  const [workspaceId, setWorkspaceId] = useState<string | null>(workspaceParam);
  const [listedDocuments, setDocuments] = useState<SidebarDocument[]>([]);
  const memoryTitle = t("Memoria {{companion}}");
  const documents = useMemo(() => listedDocuments.map(item => withMemoryFolderTitle(item, memoryTitle)), [listedDocuments, memoryTitle]);
  const sharedDocuments = useMemo(() => documents.filter(item => !item.scribaMemoryEntry), [documents]);
  const [shortcuts, setShortcuts] = useState<SidebarItem[]>([]);
  const [pendingPreferences, setPendingPreferences] = useState<ReadonlySet<string>>(new Set());
  const [settingsReturn, setSettingsReturn] = useState<{ workspaceId: string | null; path: string; documentId: string | null } | null>(null);
  const [openedDocument, setDocument] = useState<DocumentDetail | null>(null);
  const document = useMemo(() => openedDocument && withMemoryFolderTitle(openedDocument, memoryTitle), [openedDocument, memoryTitle]);
  const [showBlockEditors, setShowBlockEditors] = useBlockEditorsPreference(session?.user.id, document?.id);
  const [loading, setLoading] = useState(true);
  const [documentLoading, setDocumentLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [desktopCollapsed, setDesktopCollapsed] = useState(false);
  const desktopOpener = useRef<HTMLButtonElement>(null);
  const desktopCloser = useRef<HTMLButtonElement>(null);
  const sidebarTrigger = useRef<HTMLButtonElement>(null);
  const sidebarClose = useRef<HTMLButtonElement>(null);
  const sidebarInitialFocus = useRef<HTMLElement | null>(null);
  const settingsTrigger = useRef<HTMLButtonElement>(null);
  const settingsSearch = useRef<HTMLInputElement>(null);
  const sidebar = useSidebarWidth();
  useLayoutEffect(() => {
    sidebarInitialFocus.current?.focus({ preventScroll: true });
    sidebarInitialFocus.current = null;
  }, [sidebarOpen, desktopCollapsed]);
  const customizeTrigger = useRef<HTMLButtonElement | null>(null);
  const activeDocumentId = document?.id;
  const notification = useNotificationSummary(session?.user.id, document?.kind === 'page' && !document.scribaMemoryEntry ? document.id : undefined);
  const headerRef = useRef<HTMLElement>(null);
  const infoTrigger = useRef<HTMLButtonElement | null>(null);
  const topRef = useRef<HTMLDivElement>(null);
  const [scrolledDocument, setScrolledDocument] = useState<string>();
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const [notices, setNotices] = useState<HTMLDivElement | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [documentFailure, setDocumentFailure] = useState<{ id: string; title: string; detail: string; retry: () => Promise<void> } | null>(null);
  const [editorScreen, setEditorScreen] = useState<DocumentConnectionScreen | null>(null);
  const titleSaveSequence = useRef(0);
  const titleWrite = useRef<{ id: string; result: Promise<DocumentSummary> } | null>(null);
  const [titleSave, setTitleSave] = useState<{ id: string; error?: string; action?: string; retry?: () => void } | null>(null);
  const [skillDialog,setSkillDialog] = useState<SkillDialogState | null>(null);
  const [template, setTemplate] = useState<DocumentSummary | "library" | null>(null);
  const [modal, setModal] = useState<Modal>(null);
  const [moveTarget, setMoveTarget] = useState<DocumentSummary | null>(null);
  const [labelTarget, setLabelTarget] = useState<DocumentSummary | null>(null);
  const [labelHeaderTrigger, setLabelHeaderTrigger] = useState<HTMLButtonElement | null>(null);
  const [renameTarget, setRenameTarget] = useState<DocumentSummary | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DocumentSummary | null>(null);
  const [shareTargetId, setShareTargetId] = useState<string | null>(null);
  const [shareAnchor, setShareAnchor] = useState<HTMLButtonElement | null>(null);
  const [offlineTarget, setOfflineTarget] = useState<DocumentSummary | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<{ operationId: string; parentId: string | null; title: string; kind: DocumentKind; updatedAt: string; metadataRevision: number } | null>(null);
  const openingCreation = useRef<string | null>(null);
  const pendingTitle = useRef<string | null>(null);
  const creationLock = useRef(false);
  const [moving, setMoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const moveInFlight = useRef(false);
  const workspaceListGeneration = useRef(0);
  const documentListGeneration = useRef(0);
  const importRef = useRef<HTMLInputElement>(null);
  const viewGenerationRef = useRef(0);
  const activeWorkspaceRef = useRef(workspaceId);
  useEffect(() => { activeWorkspaceRef.current = workspaceId; }, [workspaceId]);
  const workspace = workspaces.find((item) => item.id === workspaceId);
  // Settings belong to Amate; only the identity preview uses the workspace's draft.
  const activeBranding = showSettings ? null : workspace?.branding;
  // Organizing the root, the trash and imports belong to members. Everything about
  // one page or folder follows the role on that node, which a share can raise.
  const guest = workspace?.access === "shared";
  const admin = !guest && workspace?.role === "admin";
  const community = useCommunity();
  const settingsSections = availableSettings(workspace, Boolean(community));
  const requestedTab = legacyTab ?? params.get("tab");
  const selectedSection = settingsSections.find(section => section.id === requestedTab) ?? settingsSections[0];
  const returnView = settingsReturn?.workspaceId === workspaceId ? settingsReturn : null;
  const sidebarDocumentId = settingsRoute ? returnView?.documentId : documentParam;
  const showStarter = guest || shortcuts.includes("welcome");
  const showMemory = shortcuts.includes("memory");
  const sidebarDocuments = useMemo(() => visibleSidebarDocuments(documents, showStarter, showMemory), [documents, showStarter, showMemory]);
  const canEdit = !guest && hasRole(workspace?.role, "editor");
  const roleById = useMemo(() => new Map(documents.map((item) => [item.id, item.role])), [documents]);
  // The tree is refreshed periodically, so a role change reaches a page that is already open.
  const documentRole = (document && roleById.get(document.id)) ?? document?.role;
  const canEditDocument = hasRole(documentRole, "editor");
  const privateMemory = Boolean(document?.scribaMemoryEntry);
  const temporalEvent = !privateMemory && !document?.skillFormat && document?.id === documentParam && workspaceId === document?.workspaceId
    ? params.get('temporalEvent') : null;
  function closeHistory() {
    setModal(null);
    if (temporalEvent) {
      const next = new URLSearchParams(params);
      for (const field of ['temporalEvent', 'knownAt', 'validAt']) next.delete(field);
      window.history.replaceState(null, '', '/app?' + next);
    }
  }
  const canEditDocumentDetails = canEditDocument && !privateMemory;
  const canInspect = hasRole(documentRole, "reader");
  const canEditItem = useCallback((item: DocumentSummary) => hasRole(roleById.get(item.id) ?? item.role, "editor"), [roleById]);
  const canRelocate = useCallback((item: DocumentSummary) => {
    const current = documents.find((entry) => entry.id === item.id) ?? item;
    return !current.scribaMemoryEntry && canEditItem(current) && (current.parentId ? hasRole(roleById.get(current.parentId), "editor") : canEdit);
  }, [documents, roleById, canEditItem, canEdit]);

  useEffect(() => {
    if (settingsRoute) return;
    const title = memoryRoute ? t("Memoria {{companion}}") : tasksRoute ? t("Mis tareas") : (draft ?? document)?.title;
    globalThis.document.title = title ? title + " · " + appName : t("Tu espacio · Amate");
  }, [document, draft, settingsRoute, memoryRoute, tasksRoute, t]);

  const notify = useCallback((message: string, error = false) => setToast({ id: Date.now(), message, error }), []);
  const offline = useOfflineDownloads(session?.user);
  useEffect(() => { if (!toast) return; const timer = window.setTimeout(() => setToast(null), 6500); return () => window.clearTimeout(timer); }, [toast]);
  useEffect(() => { if (!sessionPending && !session) router.replace("/sign-in"); }, [session, sessionPending, router]);
  useEffect(() => { if (workspaceParam) setWorkspaceId(workspaceParam); }, [workspaceParam]);
  useEffect(() => {
    if (!settingsRoute && (!workspaceParam || workspaceParam === workspaceId))
      setSettingsReturn({ workspaceId, path: '/app?' + params.toString() + window.location.hash, documentId: documentParam });
  }, [settingsRoute, workspaceId, workspaceParam, params, documentParam]);
  useEffect(() => {
    setShareTargetId(null);
    setModal(current => current === 'document-info' || current === 'history' || current === 'temporal' ? null : current);
  }, [workspaceId, documentParam, showSettings]);
  useEffect(() => {
    if (!legacyTab) return;
    const url = new URL(window.location.href);
    url.searchParams.set("view", "settings");
    url.searchParams.set("tab", legacyTab);
    url.searchParams.delete("support");
    window.history.replaceState(null, "", url);
  }, [legacyTab]);

  useEffect(() => {
    if (!memoryRoute || !workspaceId || loadedWorkspace !== workspaceId) return;
    const target = documents.find(item => item.scribaMemoryEntry === memoryEntry);
    if (target) router.replace(`/app?workspace=${encodeURIComponent(workspaceId)}&document=${encodeURIComponent(target.id)}`);
  }, [memoryRoute, memoryEntry, workspaceId, loadedWorkspace, documents, router]);

  const refreshWorkspaces = useCallback(async () => {
    const generation = ++workspaceListGeneration.current;
    const items = await request<Workspace[]>("/api/workspaces");
    if (generation !== workspaceListGeneration.current) return items;
    setWorkspaces(items);
    setWorkspaceId((current) => items.some((item) => item.id === current) ? current : items[0]?.id || null);
    return items;
  }, []);

  useEffect(() => {
    if (!session?.user.id) return;
    let cancelled = false;
    setLoadError("");
    void refreshWorkspaces().catch((cause) => { if (!cancelled) setLoadError(cause.message); }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [session?.user.id, refreshWorkspaces]);

  const refreshDocuments = useCallback(async (signal?: AbortSignal) => {
    if (!workspaceId || activeWorkspaceRef.current !== workspaceId) return [];
    // Polls and mutation refreshes may finish in a different order.
    const generation = ++documentListGeneration.current;
    const { documents: items, shortcuts: saved } = await request<WorkspaceSidebarData>(`/api/workspaces/${encodeURIComponent(workspaceId)}/sidebar`, { signal });
    if (!signal?.aborted && activeWorkspaceRef.current === workspaceId && generation === documentListGeneration.current) {
      setDocuments(items); setShortcuts(saved);
      void offline.prune(workspaceId, items).catch(() => {});
    }
    return items;
  }, [workspaceId, offline.prune]);

  async function retryWorkspace() {
    setLoading(true);
    setLoadError('');
    try { await refreshWorkspaces(); await refreshDocuments(); }
    catch (cause) { setLoadError((cause as Error).message); }
    finally { setLoading(false); }
  }

  useEffect(() => {
    setDocuments([]); setShortcuts([]); setDocument(null); setLoadedWorkspace(null);
    if (!workspaceId || !session?.user.id) return;
    const controller = new AbortController();
    setLoading(true); setLoadError("");
    void refreshDocuments(controller.signal).catch((cause) => { if (!controller.signal.aborted) setLoadError(cause.message); }).finally(() => { if (!controller.signal.aborted) { setLoading(false); setLoadedWorkspace(workspaceId); } });
    return () => controller.abort();
  }, [workspaceId, session?.user.id, refreshDocuments]);

  const invitationTour = params.get('tour') === 'invitation';
  const homePage = documents.find(item => item.id === workspace?.homeDocumentId && item.kind === 'page');
  const workspaceHomeHref = homePage ? pagePath(homePage.workspaceId, homePage.id)
    : workspaceId ? `/app?workspace=${encodeURIComponent(workspaceId)}&view=all` : '/app';
  useEffect(() => {
    if (documentParam || (showAll && !(invitationTour && homePage)) || showSettings || tasksRoute || loading || loadError || loadedWorkspace !== workspaceId || !workspaceId || !session?.user.id) return;
    const page = homePage ?? startPage(documents);
    if (page) router.replace(`/app?workspace=${encodeURIComponent(workspaceId)}&document=${encodeURIComponent(page.id)}${invitationTour ? '&tour=invitation' : ''}`);
  }, [documentParam, homePage, invitationTour, showAll, showSettings, tasksRoute, loading, loadError, loadedWorkspace, workspaceId, session?.user.id, documents, router]);

  useEffect(() => {
    if (!workspaceId) return;
    const timer = window.setInterval(() => { if (globalThis.document.visibilityState === "visible") { void refreshWorkspaces().catch(() => undefined); void refreshDocuments().catch(() => undefined); } }, 15000);
    return () => window.clearInterval(timer);
  }, [workspaceId, refreshDocuments, refreshWorkspaces]);

  useEffect(() => {
    setDocument((current) => {
      if (!current) return null;
      const latest = documents.find((item) => item.id === current.id);
      if (!latest) return current;
      const updatedAt = latest.updatedAt > current.updatedAt ? latest.updatedAt : current.updatedAt;
      if (latest.revision > current.metadataRevision) {
        return { ...current, title: latest.title, parentId: latest.parentId, metadataRevision: latest.revision, navigationLabel: latest.navigationLabel, updatedAt };
      }
      return updatedAt === current.updatedAt ? current : { ...current, updatedAt };
    });
  }, [documents, document?.id, document?.metadataRevision]);

  const pageRevision = document?.kind === "page" ? document.revision : undefined;
  useEffect(() => {
    if (!activeDocumentId || !pageRevision) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => void refreshDocuments(controller.signal).catch(() => undefined), 600);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [activeDocumentId, pageRevision, refreshDocuments]);

  useEffect(() => {
    const createdId = openingCreation.current;
    openingCreation.current = null;
    if (createdId && createdId === documentParam && session?.user.id && workspaceId) return;
    const generation = ++viewGenerationRef.current;
    setDraft(null);
    if (!documentParam || !workspaceId || !session?.user.id) { setDocument(null); setDocumentLoading(false); return; }
    const controller = new AbortController();
    const load = (): Promise<void> => {
      setDocumentLoading(true); setDocument(null); setDocumentFailure(null); setTitleSave(null);
      return request<DocumentDetail>(`/api/documents/${encodeURIComponent(documentParam)}`, { signal: controller.signal }).then((item) => {
        if (!controller.signal.aborted && viewGenerationRef.current === generation && item.workspaceId === workspaceId) setDocument(item);
      }).catch((cause) => {
        if (!controller.signal.aborted && viewGenerationRef.current === generation) setDocumentFailure({
          id: documentParam, title: [401, 403, 404].includes(cause.status) ? "No se pudo acceder al documento" : "No se pudo cargar el documento",
          detail: cause.message, retry: load,
        });
      }).finally(() => { if (!controller.signal.aborted && viewGenerationRef.current === generation) setDocumentLoading(false); });
    };
    void load();
    return () => controller.abort();
  }, [documentParam, workspaceId, loadAttempt, session?.user.id, settingsRoute, tasksRoute]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (event.defaultPrevented || target?.closest('[role="dialog"], [role="menu"], [role="listbox"]')) return;
      if (event.key === "Escape" && sidebarTrigger.current?.getAttribute("aria-expanded") === "true") {
        sidebarTrigger.current.focus({ preventScroll: true });
        setSidebarOpen(false);
      }
      if (event.altKey && target?.closest('input, textarea, select, [contenteditable="true"], [role="textbox"], [role="combobox"]')) return;
      const shortcut = matchShortcut(event, clientIsMac());
      if (shortcut && !event.repeat && runShortcut.current(shortcut)) event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // The create menu and keyboard shortcuts use the same writable destination.
  const runShortcut = useRef<(id: ShortcutId) => boolean>(() => false);
  const creationParent = !privateMemory && canEditDocument && document?.id === documentParam && (document.kind === "folder" || !canEdit)
    ? document.id : canEdit ? null : undefined;
  useEffect(() => {
    runShortcut.current = (id) => {
      if (modal || moveTarget || labelTarget || renameTarget || deleteTarget || shareTargetId) return false;
      if (settingsRoute && id === "search") {
        openSidebar(settingsSearch.current);
        return true;
      }
      if (!workspace || showSettings || tasksRoute) return false;
      if (id === "search") { setModal("search"); return true; }
      if (id === "importMarkdown") { if (!canEdit) return false; setModal("import"); return true; }
      const parentId = creationParent;
      if (parentId === undefined || documentLoading || loadedWorkspace !== workspaceId) return false;
      if (!creating) void createDocument(parentId, id === "newFolder" ? { kind: "folder" } : undefined);
      return true;
    };
  });

  const selectDocument = useCallback((item: DocumentSummary & { section?: string }) => {
    setSidebarOpen(false);
    const target = new URLSearchParams({ workspace: item.workspaceId, document: item.id });
    if (item.section) target.set('section', item.section);
    if (item.id === documentParam && item.workspaceId === workspaceId) {
      if (creationLock.current && !openingCreation.current) setLoadAttempt(value => value + 1);
      if (item.section || new URLSearchParams(window.location.search).has('section')) router.push('/app?' + target, { scroll: !item.section });
      return;
    }
    viewGenerationRef.current += 1;
    setDraft(null);
    setDocument(null); setDocumentLoading(true);
    router.push('/app?' + target);
    setWorkspaceId(item.workspaceId);
  }, [router, documentParam, workspaceId]);

  // `[[Title]]` links in a page open the page with that title in this workspace.
  useEffect(() => {
    setPageTitles(documents.length ? documents.map(item => item.title) : null);
    const onOpenPage = (event: Event) => {
      const { title } = (event as CustomEvent<OpenPageDetail>).detail;
      const key = titleKey(title);
      const target = documents.find(item => item.kind !== "folder" && titleKey(item.title) === key) ?? documents.find(item => titleKey(item.title) === key);
      if (target) selectDocument(target);
      else notify(t("La página «{{value0}}» todavía no existe.", { value0: title }));
    };
    window.addEventListener(OPEN_PAGE_EVENT, onOpenPage);
    return () => { window.removeEventListener(OPEN_PAGE_EVENT, onOpenPage); setPageTitles(null); };
  }, [documents, selectDocument, notify, t]);

  function selectWorkspace(item: Workspace) {
    setOfflineTarget(null); setLabelTarget(null);
    viewGenerationRef.current += 1;
    setDraft(null);
    setDocument(null); setDocumentLoading(false);
    setWorkspaceId(item.id); setSidebarOpen(false);
    router.push(settingsRoute && requestedTab === "agents" ? agentsPath(item.id) : `/app?workspace=${encodeURIComponent(item.id)}${settingsRoute ? "&view=settings" : ""}`);
  }

  async function createDocument(parentId: string | null, options?: { title?: string; markdown?: string; kind?: DocumentKind }) {
    if (!workspaceId || creationLock.current || !session) return;
    const previous = document;
    const generation = ++viewGenerationRef.current;
    const kind = options?.kind ?? "page";
    const title = options?.title || (kind === "folder" ? t("Carpeta sin título") : t("Sin título"));
    const operation = operationId();
    const body = JSON.stringify({ workspaceId, parentId, kind, title, markdown: options?.markdown, operationId: operation });
    const create = () => request<DocumentDetail & { warnings?: string[] }>("/api/documents", { method: "POST", body });
    creationLock.current = true;
    pendingTitle.current = null;
    setCreating(true);
    setSidebarOpen(false);
    setDocumentFailure(null);
    setTitleSave(null);
    setDocument(null);
    setDraft({ operationId: operation, parentId, kind, title, metadataRevision: 0, updatedAt: new Date().toISOString() });
    window.scrollTo({ top: 0, behavior: 'instant' });
    try {
      const receipt = await create().catch(error => {
        // A lost response can follow a committed insert. Replay only the same operation.
        if (error instanceof TypeError || error.status >= 500) return create();
        throw error;
      });
      // Existing receipts and rolling deployments can predate the role and timestamps.
      const item = receipt.role && receipt.createdAt && receipt.updatedAt ? receipt : {
        ...await request<DocumentDetail>('/api/documents/' + receipt.id), operationId: operation, warnings: receipt.warnings,
      };
      if (viewGenerationRef.current === generation && activeWorkspaceRef.current === workspaceId) {
        openingCreation.current = item.id;
        setDocument({ ...item, creatorName: session.user.name });
        setDraft(null);
        window.history.pushState(null, '', pagePath(workspaceId, item.id));
        if (pendingTitle.current) void renameDocument(pendingTitle.current, item);
      }
      void refreshDocuments().catch((cause) => notify(cause.message, true));
      if (options?.markdown !== undefined) notify(item.warnings?.length ? t("Importado. {{value0}}", { value0: item.warnings.join(" ") }) : t("Documento Markdown importado."));
    } catch (cause) {
      if (viewGenerationRef.current === generation) { setDocument(previous); setDraft(null); }
      notify((cause as Error).message, true);
    } finally {
      creationLock.current = false;
      setCreating(false);
    }
  }

  async function updateMetadata(target: DocumentSummary, changes: Partial<Pick<DocumentSummary, "title" | "navigationLabel">>, operation = operationId()) {
    const updated = await request<DocumentSummary>(`/api/documents/${target.id}`, { method: "PATCH", body: JSON.stringify({ ...changes, expectedRevision: target.revision, operationId: operation }) });
    setDocument(current => current?.id === target.id && current.metadataRevision <= updated.revision ? { ...current, title: updated.title, navigationLabel: updated.navigationLabel, metadataRevision: updated.revision, updatedAt: updated.updatedAt } : current);
    void refreshDocuments().catch(() => undefined);
    return updated;
  }

  async function updateTitle(target: DocumentSummary, title: string, operation = operationId()) {
    if (target.scribaMemoryEntry || !canEditItem(target) || title === target.title) return;
    await updateMetadata(target, { title: title.trim() || (target.kind === "folder" ? t("Carpeta sin título") : t("Sin título")) }, operation);
  }

  async function renameDocument(title: string, document = openedDocument) {
    if (!document || !hasRole(roleById.get(document.id) ?? document.role, "editor") || document.scribaMemoryEntry) return;
    const preceding = titleWrite.current?.id === document.id ? titleWrite.current.result : undefined;
    if (title === document.title && !preceding) {
      if (titleSave?.error) setTitleSave(null);
      return;
    }
    const target = { ...document, revision: document.metadataRevision };
    const operation = operationId();
    const generation = viewGenerationRef.current;
    const sequence = ++titleSaveSequence.current;
    async function save() {
      setTitleSave({ id: target.id });
      // Successive blurs can arrive before the first title is acknowledged.
      // Reuse its revision while preserving conflicts with edits made elsewhere.
      const result = (async () => {
        const ack = await preceding?.catch(() => undefined);
        const base = ack && ack.revision > target.revision ? ack : target;
        return title === base.title ? base : updateMetadata(base, { title }, operation);
      })();
      titleWrite.current = { id: target.id, result };
      try {
        await result;
        if (viewGenerationRef.current === generation && titleSaveSequence.current === sequence) setTitleSave(null);
      } catch (cause) {
        if (viewGenerationRef.current !== generation || titleSaveSequence.current !== sequence) return;
        const failure = cause as Error & { status?: number };
        const reload = failure.status && [401, 403, 404, 409].includes(failure.status);
        setTitleSave({ id: target.id, error: failure.message, action: reload ? "Cargar versión actual" : "Reintentar",
          retry: reload ? () => setLoadAttempt(value => value + 1) : save });
      } finally {
        if (titleWrite.current?.result === result) titleWrite.current = null;
      }
    }
    await save();
  }

  async function moveDocument(target: DocumentSummary, parentId: string | null) {
    if (!canRelocate(target) || target.workspaceId !== activeWorkspaceRef.current) throw new Error(t("No tienes permiso para mover este elemento."));
    if (moveInFlight.current) throw new Error(t("Espera a que termine el movimiento actual."));
    if (target.parentId === parentId) return;
    moveInFlight.current = true;
    documentListGeneration.current += 1;
    setMoving(true);
    try {
      // Use the revision captured when the gesture/dialog began. A concurrent
      // metadata change must be reviewed instead of silently overwritten.
      const updated = await request<DocumentSummary>(`/api/documents/${target.id}`, { method: "PATCH", body: JSON.stringify({ parentId, expectedRevision: target.revision, operationId: operationId() }) });
      documentListGeneration.current += 1;
      if (activeWorkspaceRef.current === target.workspaceId) {
        setDocuments((items) => items.map((item) => item.id === updated.id && item.revision <= updated.revision ? { ...item, ...updated } : item));
        notify(target.kind === "folder" ? t("Carpeta movida.") : t("Página movida."));
      }
      await refreshDocuments().catch(() => undefined);
    } catch (cause) {
      // Keep the tree authoritative after a conflict, revoked access or a
      // response lost during disconnection. Never apply an optimistic move.
      await Promise.allSettled([refreshDocuments(), refreshWorkspaces()]);
      throw cause;
    } finally {
      moveInFlight.current = false;
      setMoving(false);
    }
  }

  async function dropDocument(target: DocumentSummary, parentId: string | null) {
    try { await moveDocument(target, parentId); }
    catch (cause) {
      if (activeWorkspaceRef.current === target.workspaceId) notify((cause as Error).message, true);
      throw cause;
    }
  }

  async function exportDocument() {
    if (!document || document.kind === "folder" || !canInspect) return;
    try {
      if (document.skillFormat) {
        const link = globalThis.document.createElement('a');
        link.href = '/api/documents/'+document.id+'/skill-file?download'; link.download = document.title; link.click(); return;
      }
      const current = await request<DocumentDetail>(`/api/documents/${document.id}/export`);
      const link = globalThis.document.createElement("a");
      const url = URL.createObjectURL(new Blob([current.markdown], { type: "text/markdown;charset=utf-8" }));
      link.href = url; link.download = `${current.title.replace(/[\\/:*?"<>|]/g, "-") || "documento"}.md`; link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) { notify((cause as Error).message, true); }
  }

  async function importDocument(file?: File) {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { notify(t("El archivo debe pesar menos de 2 MB."), true); return; }
    try {
      const markdown = /\.pdf$/i.test(file.name)
        ? await (await import("@/lib/pdf-text")).readPdf(file)
        : await file.text();
      await createDocument(document?.id || null, { title: file.name.replace(/\.(md|markdown|txt|pdf)$/i, ""), markdown });
    } catch (error) { notify(t((error as Error).message),true); }
  }

  async function saveSidebarPreference(key: string, path: string, change: object, apply: () => void) {
    if (!workspaceId || loadedWorkspace !== workspaceId || pendingPreferences.has(key)) return;
    setPendingPreferences(previous => new Set(previous).add(key));
    try {
      await request(path, { method: "PATCH", body: JSON.stringify(change) });
      if (activeWorkspaceRef.current === workspaceId) {
        ++documentListGeneration.current;
        apply();
      }
    } catch (cause) {
      if (activeWorkspaceRef.current === workspaceId) {
        notify((cause as Error).message, true);
        void refreshDocuments().catch(() => undefined);
      }
    } finally {
      setPendingPreferences(previous => { const next = new Set(previous); next.delete(key); return next; });
    }
  }

  function toggleFavorite(item: SidebarDocument) {
    const favorite = !item.favorite;
    void saveSidebarPreference(item.id, `/api/documents/${item.id}/favorite`, { favorite }, () =>
      setDocuments(previous => previous.map(row => row.id === item.id ? { ...row, favorite } : row)));
  }
  function pinShortcut(shortcut: SidebarItem, pinned: boolean) {
    void saveSidebarPreference(shortcut, `/api/workspaces/${workspaceId}/sidebar`, { shortcut, pinned }, () =>
      setShortcuts(previous => pinned ? [...new Set([...previous, shortcut])] : previous.filter(key => key !== shortcut)));
  }
  function openTool(key: SidebarAction) {
    switch (key) {
      case "search": setModal("search"); break;
      case "all": router.push(`/app?workspace=${workspaceId || ""}&view=all`); break;
      case "notifications": case "trash": setModal(key); break;
      case "members": if (workspace) { setShareAnchor(null); setShareTargetId(workspace.id); } break;
      case "import": setModal("import"); break;
    }
  }
  function customizeSidebar(trigger: HTMLButtonElement | null) {
    customizeTrigger.current = trigger;
    setModal("sidebar-preferences");
  }

  function openSidebar(focusTarget: HTMLElement | null) {
    if (sidebarTrigger.current?.offsetWidth && !sidebarOpen) {
      sidebarInitialFocus.current = focusTarget;
      setSidebarOpen(true);
    } else if (desktopOpener.current?.offsetWidth) {
      sidebarInitialFocus.current = focusTarget;
      setDesktopCollapsed(false);
    } else {
      focusTarget?.focus({ preventScroll: true });
    }
  }

  function closeSidebar() {
    if (sidebarOpen && sidebarTrigger.current?.offsetWidth) sidebarTrigger.current.focus({ preventScroll: true });
    setSidebarOpen(false);
  }

  function selectSettingsTab(id: SettingsTab) {
    if (id === selectedSection.id) return;
    const url = new URL(window.location.href);
    url.searchParams.set("tab", id);
    window.history.pushState(null, "", url);
  }

  function openSettings(tab?: SettingsTab) {
    setModal(null);
    if (tab) closeSidebar();
    if (settingsRoute) {
      if (tab) selectSettingsTab(tab);
      else returnFromSettings();
      return;
    }
    const query = new URLSearchParams({ view: "settings" });
    if (workspaceId) query.set("workspace", workspaceId);
    if (tab) query.set("tab", tab);
    window.history.pushState(null, "", "/app?" + query);
  }
  function returnFromSettings() {
    if (sidebarTrigger.current?.offsetWidth) closeSidebar();
    else settingsTrigger.current?.focus({ preventScroll: true });
    window.history.pushState(null, "", returnView?.path ?? (workspaceId ? `/app?workspace=${encodeURIComponent(workspaceId)}` : "/app"));
  }

  async function signOut() {
    try {
      setOfflineTarget(null);
      try {
        if (session?.user.id) await clearOfflineAccount(session.user.id);
        if (indexedDB.databases) {
          for (const database of await indexedDB.databases()) if (database.name?.startsWith(`amate:${session?.user.id}:`)) indexedDB.deleteDatabase(database.name);
        }
      } catch { /* Disabled browser storage must not prevent server sign-out. */ }
      await authClient.signOut(); router.replace("/sign-in");
    } catch { notify(t("No se pudo cerrar la sesión. Vuelve a intentarlo."), true); }
  }

  function workspaceRemoved(removedId: string, action: "leave" | "workspace", warning?: string) {
    setOfflineTarget(null);
    void offline.prune(removedId, []).catch(() => {});
    workspaceListGeneration.current += 1;
    viewGenerationRef.current += 1;
    documentListGeneration.current += 1;
    const removedDocumentIds = new Set(documents.filter((item) => item.workspaceId === removedId).map((item) => item.id));
    if (indexedDB.databases) {
      const prefix = `amate:${session?.user.id}:`;
      void indexedDB.databases().then((databases) => {
        for (const database of databases) if (database.name?.startsWith(prefix) && removedDocumentIds.has(database.name.slice(prefix.length))) indexedDB.deleteDatabase(database.name);
      }).catch(() => undefined);
    }
    setDocument(null); setDocumentLoading(false); setDocuments([]); setLoadedWorkspace(null);
    const remaining = workspaces.filter((item) => item.id !== removedId);
    const nextId = remaining[0]?.id || null;
    setWorkspaces(remaining); setWorkspaceId(nextId);
    router.replace(`/app?view=settings${nextId ? `&workspace=${encodeURIComponent(nextId)}` : ""}`);
    notify(warning || (action === "leave" ? t("Has abandonado el espacio.") : t("Espacio eliminado permanentemente.")), Boolean(warning));
    void refreshWorkspaces().catch((cause) => notify(cause.message, true));
  }

  async function accountDeleted(warning?: string) {
    // Only remove local document copies belonging to the signed-in account.
    try {
      setOfflineTarget(null);
      if (session?.user.id) await clearOfflineAccount(session.user.id);
      if (indexedDB.databases) {
        for (const database of await indexedDB.databases()) if (database.name?.startsWith(`amate:${session?.user.id}:`)) indexedDB.deleteDatabase(database.name);
      }
    } catch { /* Account deletion has already committed; navigation must continue. */ }
    window.location.replace(`/sign-in?accountDeleted=1${warning ? "&cleanupPending=1" : ""}`);
  }

  async function refreshAfterRecovery(ids: string[]) {
    await refreshDocuments();
    if (!documentParam || !ids.includes(documentParam) || activeWorkspaceRef.current !== workspaceId) return;
    const generation = ++viewGenerationRef.current;
    setDocument(null); setDocumentLoading(true);
    try {
      const fresh = await request<DocumentDetail>(`/api/documents/${encodeURIComponent(documentParam)}`);
      if (viewGenerationRef.current === generation && activeWorkspaceRef.current === workspaceId) setDocument(fresh);
    } finally { if (viewGenerationRef.current === generation) setDocumentLoading(false); }
  }

  const parent = documents.find(item => item.id === (draft ?? document)?.parentId);
  useLayoutEffect(() => {
    const top = topRef.current;
    if (!top) return;
    const heading = headerRef.current;
    let observer: IntersectionObserver | undefined;
    function measure() {
      const height = top!.getBoundingClientRect().height;
      top!.parentElement?.style.setProperty('--workspace-top-height', height + 'px');
      observer?.disconnect();
      if (!heading) return;
      observer = new IntersectionObserver(([entry]) => {
        const above = !entry.isIntersecting && entry.boundingClientRect.bottom <= height;
        setScrolledDocument(above ? activeDocumentId : undefined);
      }, { rootMargin: `-${height}px 0px 0px` });
      observer.observe(heading);
    }
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(top);
    return () => { observer?.disconnect(); resize.disconnect(); };
  }, [activeDocumentId, loading, documentLoading, loadError]);
  const treeLoading = loading || Boolean(workspaceId && loadedWorkspace !== workspaceId);
  const activeTreeItem = loadedWorkspace === workspaceId ? documents.find(item => item.id === document?.id) : undefined;
  const currentSummary = document ? { ...document, revision: document.metadataRevision } : undefined;
  // A chosen navigation label can also be edited directly beside the title.
  const headerLabelEdit: ComponentProps<typeof NavigationBadge>["edit"] = canEditDocumentDetails && currentSummary ? {
    name: currentSummary.navigationLabel ? t("Editar etiqueta {{label}}", { label: currentSummary.navigationLabel.text }) : t("Elegir etiqueta de navegación"),
    onClick: event => { setLabelHeaderTrigger(event.currentTarget); setLabelTarget(currentSummary); },
  } : undefined;
  const isFolder = document?.kind === "folder";
  const browsing = !showSettings && !tasksRoute;
  const savingTitle = Boolean(titleSave && titleSave.id === activeDocumentId && !titleSave.error);
  const renderEditor = (linkedTask?: ReactNode) => document?.kind === "page" ? <>
    {linkedTask}
    <CollaborativeEditor documentId={document.id} canEdit={canEditDocument} canInspect={canInspect}
      toolbar={toolbar} notices={notices} savingTitle={savingTitle} showBlockEditors={canInspect && showBlockEditors} onLoadingChange={setEditorScreen}
      onRevision={revision => setDocument(current => current?.id === document.id && current.revision !== revision ? { ...current, revision } : current)} />
  </> : null;
  const defaultShareId = documentParam ? activeTreeItem?.id : guest ? undefined : workspace?.id;
  const sharingId = shareTargetId ?? (browsing ? defaultShareId : undefined);
  const sharingNode = documents.find(item => item.id === sharingId && item.workspaceId === workspaceId);
  const sharingWorkspace = !guest && workspace && sharingId === workspace.id;
  useEffect(() => {
    if (shareTargetId && !sharingNode && !sharingWorkspace) setShareTargetId(null);
  }, [shareTargetId, sharingNode, sharingWorkspace]);
  function shareFromTree(item: DocumentSummary, trigger?: HTMLButtonElement) {
    setShareAnchor(trigger ?? null);
    if (!trigger) setSidebarOpen(false);
    setShareTargetId(item.id);
  }

  function showDocumentInfo(trigger: HTMLButtonElement | null) {
    infoTrigger.current = trigger;
    setModal('document-info');
  }
  function restoreDocumentFocus(event: Event) {
    event.preventDefault();
    if (!globalThis.document.querySelector('[role="dialog"][data-state="open"]')) infoTrigger.current?.focus({ preventScroll: true });
  }
  function showComments() {
    requestAnimationFrame(() => {
      revealReadingSection('document-comments');
      const section = globalThis.document.getElementById('document-comments');
      section?.scrollIntoView({ block: 'start' });
      section?.querySelector('summary')?.focus({ preventScroll: true });
    });
  }

  function toggleHomePage() {
    if (!workspace || !document) return;
    const documentId = workspace.homeDocumentId === document.id ? null : document.id;
    void request('/api/workspaces/' + workspace.id + '/home', { method: 'PATCH', body: JSON.stringify({ documentId }) })
      .then(refreshWorkspaces).then(() => notify(t('Página de inicio actualizada.'))).catch(cause => notify(cause.message, true));
  }

  const opening = sessionPending || !session || (!workspaceList && !loadError);
  const openingHome = !draft && browsing && !documentParam && (!showAll || (invitationTour && homePage)) && (homePage || startPage(documents));
  let screen: AmateLoadingScreenProps = { state: 'ready' };
  if (opening) screen = { state: 'starting' };
  else if (loadError && (browsing || !workspaceList)) {
    screen = { state: 'error', message: t('No se pudo cargar el espacio'), detail: loadError, onRetry: retryWorkspace };
  } else if (documentFailure && documentFailure.id === documentParam) {
    screen = { state: 'error', message: t(documentFailure.title), detail: documentFailure.detail, onRetry: documentFailure.retry };
  } else if (treeLoading || (browsing && documentLoading) || openingHome) screen = { state: 'starting' };
  else if (document?.kind === 'page' && document.id === documentParam) {
    if (editorScreen?.documentId === document.id) screen = editorScreen;
    else if (!document.operationId) screen = { state: 'starting' };
    if (document.operationId && screen.state === 'starting') screen = { state: 'ready' };
  }
  let recoveryLink: AmateLoadingScreenProps['link'];
  if (screen.state === 'error' && !screen.onDismiss) {
    if (!navigator.onLine) recoveryLink = { href: '/offline.html', label: t('Abrir descargas'), target: '_blank' };
    else if (documentParam && workspaceId && !loadError) {
      recoveryLink = { href: `/app?workspace=${encodeURIComponent(workspaceId)}&view=all`, label: t('Volver al espacio') };
    }
  }
  const loadingScreen = <AmateLoadingScreen {...screen} link={recoveryLink} />;
  if (opening) return <>{loadingScreen}</>;

  const starterFolder = guest || treeLoading ? undefined : documents.find(item => item.starterFolder);

  const showDocument = Boolean(document && !showSettings && !tasksRoute);
  const showTitle = showDocument && scrolledDocument === document?.id;
  const hasComments = showDocument && !isFolder && !privateMemory;
  const visibleDocument = draft ?? document;
  const viewKey = visibleDocument?.operationId ?? document?.id;
  const editHeader = visibleDocument && <DocumentHeader key={viewKey} document={visibleDocument} canEdit={!!draft || canEditDocumentDetails}
    labelEdit={headerLabelEdit} headerRef={headerRef} onChange={title => {
      if (draft) pendingTitle.current = title;
      else void renameDocument(title);
    }} onInfo={draft ? undefined : showDocumentInfo} />;
  const withUnread = notification.unread > 0 ? t('Notificaciones ({{count}} sin leer)', { count: notification.unread }) : undefined;

  return <>{loadingScreen}<NotificationSoundContext.Provider value={notification.sounds}><ApplicationPreviewProvider key={session.user.id + ":" + workspaceId} documentId={canEditDocument && !guest && document?.id === documentParam ? document.id : undefined}><HighlightsProvider workspaceId={workspaceId ?? ''} user={session.user}
    documentId={document && canInspect && !isFolder && !privateMemory && document.id === documentParam && !settingsRoute ? document.id : undefined}>
    <DatabaseProvider key={workspaceId} workspace={workspaceId ?? ''} documents={sharedDocuments}><div className="workspace-shell" data-sidebar-collapsed={desktopCollapsed || undefined} data-ambar-workspace={workspace && !guest ? workspace.id : undefined} data-branding={hasBranding(activeBranding) || undefined} data-branding-colors={hasBrandColors(activeBranding) || undefined} style={{ "--sidebar-width": `${sidebar.width}px` } as CSSProperties}>
    <a href="#main-content" className="skip-link">{settingsRoute ? t("Ir a los ajustes") : t("Ir al documento")}</a>
    {sidebarOpen && <button className="sidebar-overlay" aria-label={t("Cerrar navegación")} onClick={closeSidebar} />}
    {workspace && !guest && workspace.id === workspaceParam && !treeLoading && invitationTour && (!homePage || Boolean(documentParam)) &&
      <InvitationTour workspaceName={workspace.name} />}
    {workspace && <WorkspaceBrandStyle workspaceId={workspace.id} branding={activeBranding} />}
    <aside id="workspace-sidebar" className={`sidebar ${sidebarOpen ? "sidebar-open" : ""}`} aria-label={t("Navegación principal")}>
      <div className="sidebar-brand">
        <Link href={workspaceId ? `/app?workspace=${encodeURIComponent(workspaceId)}` : "/app"} className="wordmark" onNavigate={closeSidebar}><BrandWordmark /></Link>
        <button ref={desktopCloser} className="icon-button sidebar-desktop-close" aria-label={t("Contraer barra lateral")} title={t("Contraer barra lateral")}
          aria-controls="workspace-sidebar" onClick={() => { sidebarInitialFocus.current = desktopOpener.current; setDesktopCollapsed(true); }}><PanelLeftClose size={17} /></button>
        <button ref={sidebarClose} className="icon-button mobile-only" aria-label={t("Cerrar navegación")} onClick={closeSidebar}><PanelLeftClose size={17} /></button>
      </div>
      <WorkspaceSwitcher workspace={workspace} workspaces={workspaces} branding={activeBranding} homeHref={workspaceHomeHref}
        onNavigate={closeSidebar} onSelect={selectWorkspace} onCreate={() => setModal("workspace")} />
      <div className="sidebar-content sidebar-browser" hidden={settingsRoute}>
        {shortcuts.includes("search") && <div className="sidebar-utilities"><SidebarSearch disabled={!workspace} onClick={() => setModal("search")} /></div>}
        <div className="sidebar-section-label">
          <span>{t("Documentos")}</span>
          {creationParent !== undefined && <SidebarCreateMenu destination={(creationParent && document?.title) || t("Raíz del espacio")}
            disabled={creating || treeLoading || documentLoading}
            onCreate={kind => void createDocument(creationParent, { kind })} onSkill={() => setSkillDialog({ parentId:creationParent })} onTemplate={canEdit ? () => setTemplate("library") : undefined} />}
        </div>
        <div className="sidebar-pages">
          {treeLoading ? <div className="tree-skeleton"><div className="skeleton" /><div className="skeleton" /><div className="skeleton" /></div>
            : <DocumentTree key={workspaceId} pendingFavorites={pendingPreferences} onFavorite={toggleFavorite}
              onDownload={item => { setSidebarOpen(false); setOfflineTarget(item); }} downloaded={offline.downloaded} documents={sidebarDocuments}
              moving={moving} onDropMove={dropDocument} selectedId={sidebarDocumentId ?? undefined} homePageId={homePage?.id} canEdit={canEdit} canRelocate={canRelocate}
              onSkill={folder => setSkillDialog({folder})} onShare={shareFromTree} onSelect={selectDocument} onCreate={(parentId, kind) => void createDocument(parentId, { kind })}
              onRename={setRenameTarget} onLabel={setLabelTarget} onMove={setMoveTarget} onDelete={setDeleteTarget} />}
          {!treeLoading && !documents.length && <p className="sidebar-empty">{guest ? t("Aquí aparecerá lo que compartan contigo.") : t("Todavía no hay documentos.")}</p>}
        </div>
        <SidebarNavigation key={workspaceId} workspace={workspace} preferencesReady={!treeLoading && !loadError} shortcuts={loadedWorkspace === workspaceId ? shortcuts : []}
          starterFolder={starterFolder} documents={documents} onSelect={selectDocument}
          memoryFolderId={treeLoading ? undefined : documents.find(item => item.scribaMemoryEntry === "folder")?.id}
          selectedId={documentParam} unread={notification.unread} onCustomize={customizeSidebar} onAction={openTool} onNavigate={() => setSidebarOpen(false)}
          memoryOpen={memoryRoute || privateMemory} allOpen={showAll} tasksOpen={tasksRoute} />
      </div>
      {settingsRoute && <SettingsNavigation items={settingsSections} active={selectedSection.id} search={settingsSearch}
        onSelect={selectSettingsTab} onNavigate={closeSidebar} onBack={returnFromSettings} />}
      <SidebarAccount user={session.user} admin={admin} settingsOpen={settingsRoute} settingsTrigger={settingsTrigger}
        onSettings={openSettings} onSignOut={() => void signOut()} />
      <SidebarResizeHandle width={sidebar.width} limit={sidebar.limit} onChange={sidebar.changeWidth} />
    </aside>

    <main className="workspace-main" id="main-content" tabIndex={-1}>
      <div className="workspace-top" ref={topRef}>
        <header className="workspace-header">
          <nav className="breadcrumb" aria-label={t('Ubicación')}>
            <InterfaceButton ref={desktopOpener} className="icon-button sidebar-desktop-open" data-ambar-control={desktopCollapsed ? "navigation" : undefined}
              aria-controls="workspace-sidebar" aria-expanded={false} aria-label={t("Abrir navegación")} title={t("Abrir navegación")}
              aria-description={withUnread} data-unread={notification.unread > 0 || undefined}
              onClick={() => openSidebar(desktopCloser.current)}><PanelLeftOpen size={19} /></InterfaceButton>
            <InterfaceButton data-ambar-control={sidebarOpen ? undefined : "navigation"} ref={sidebarTrigger} className="icon-button mobile-only"
              aria-label={t("Abrir navegación")} aria-controls="workspace-sidebar" aria-expanded={sidebarOpen} aria-description={withUnread}
              data-unread={(!sidebarOpen && notification.unread > 0) || undefined} onClick={() => openSidebar(sidebarClose.current)}><Menu size={21} /></InterfaceButton>
            {showTitle ? <span className="breadcrumb-current" title={document?.title}>{document?.title}</span> : <>
              <Link className="breadcrumb-space" href={workspaceHomeHref}>{workspace?.name || appName}</Link>
              {showDocument || draft ? parent && <span className="breadcrumb-parent"><span aria-hidden="true">/</span><button type="button" onClick={() => selectDocument(parent)}>{parent.title}</button></span>
                : <span className="breadcrumb-view"><span aria-hidden="true">/</span><span className="breadcrumb-current">{memoryRoute ? t("Memoria {{companion}}") : showSettings ? t("Configuración") : tasksRoute ? t("Mis tareas") : documentLoading ? t("Cargando…") : t("Todos los documentos")}</span></span>}
            </>}
          </nav>
          <div className="header-end">
            <HighlightControl/>
            {(draft || (isFolder && savingTitle)) && <SavingStatus state="saving" />}
            <div className="document-live-tools" ref={setToolbar} />
            {workspace && (sharingNode || sharingWorkspace) && <ShareDialog open={Boolean(shareTargetId)} anchor={shareAnchor}
              showTrigger={browsing && !draft} fallbackAnchor={topRef}
              onOpenChange={open => {
                if (open) setShareAnchor(null);
                setShareTargetId(open ? sharingId ?? null : null);
              }} onAccessChange={() => { void refreshDocuments().catch(() => undefined); }}
              node={sharingNode} workspace={workspace} documents={loadedWorkspace === workspace.id ? sharedDocuments : []} user={session.user} onWorkspace={() => setShareTargetId(workspace.id)} notify={notify} />}
            {!showDocument && !draft && browsing && workspace && <DocumentMenu folder={false} preferencesOnly />}
            {showDocument && document && currentSummary && <DocumentMenu key={document.id} folder={isFolder}
              skill={document.skillEnabled != null} onSkill={isFolder && !privateMemory && (document.skillEnabled != null ? canInspect : canEditDocumentDetails) ? () => setSkillDialog({ folder: { ...currentSummary, skillEnabled: document.skillEnabled } }) : undefined}
              favorite={activeTreeItem?.favorite} favoriteBusy={pendingPreferences.has(document.id)}
              onFavorite={activeTreeItem && (() => toggleFavorite(activeTreeItem))}
              onInfo={showDocumentInfo} onComments={hasComments ? showComments : undefined}
              editors={showBlockEditors} onEditors={canInspect && !isFolder ? () => setShowBlockEditors(!showBlockEditors) : undefined}
              home={workspace?.homeDocumentId === document.id} onHome={admin && !isFolder && !privateMemory ? toggleHomePage : undefined}
              onRename={canEditDocumentDetails ? () => setRenameTarget(currentSummary) : undefined}
              onMove={canRelocate(currentSummary) ? () => setMoveTarget(currentSummary) : undefined}
              onLabel={canEditDocumentDetails ? () => setLabelTarget(currentSummary) : undefined}
              onPage={canEditDocumentDetails ? () => void createDocument(document.id) : undefined}
              onFolder={canEditDocumentDetails ? () => void createDocument(document.id, { kind: 'folder' }) : undefined}
              downloaded={offline.downloaded.has(document.id)} onDownload={canInspect && !privateMemory ? () => setOfflineTarget(currentSummary) : undefined}
              onExport={canInspect && !isFolder && !privateMemory ? exportDocument : undefined}
              onTemplate={canEdit && !guest && !privateMemory ? () => setTemplate(currentSummary) : undefined}
              onDelete={canRelocate(currentSummary) ? () => setDeleteTarget(currentSummary) : undefined} />}
          </div>
        </header>
        <div ref={setNotices} />
        {titleSave && titleSave.id === activeDocumentId && titleSave.error && titleSave.retry && <DocumentNotice title={t('No se pudo guardar el título')}
          detail={titleSave.error} action={t(titleSave.action ?? 'Reintentar')} onAction={titleSave.retry} />}
        {!showDocument || isFolder ? <OfflineNotice /> : null}
      </div>
      {tasksRoute && workspace && !loading && !loadError ? <MyTasks key={workspace.id} workspaceId={workspace.id} /> : settingsRoute ? <SettingsPage key={`${session.user.id}:${workspaceId || ""}`} selected={selectedSection} admin={admin}
        loadingSelection={!workspace && loading && Boolean(requestedTab && requestedTab !== selectedSection.id)}
        account={session.user} workspace={workspace} workspaceLoading={loading}
        onCustomize={workspace && !treeLoading && !loadError ? customizeSidebar : undefined}
        onBrandingSaved={saved => { ++workspaceListGeneration.current; setWorkspaces(current => current?.map(item => item.id === workspaceId ? { ...item, ...saved } : item)); }}
        notify={notify} onWorkspaceRemoved={workspaceRemoved} onAccountDeleted={accountDeleted} />
        : memoryRoute ? <p role="status">{treeLoading || documents.some(item => item.scribaMemoryEntry === memoryEntry)
          ? t('Cargando…') : t('Acceso restringido al espacio.')}</p>
        : loadError || (documentFailure && documentFailure.id === documentParam) ? null : (documentLoading || loading || openingHome) ? <div className="document-paper"><div className="skeleton skeleton-title" /><div className="editor-loading"><div className="skeleton skeleton-line" /><div className="skeleton skeleton-line" /></div></div> : visibleDocument?.kind === "folder" ? <FolderView key={viewKey} items={documents.filter(item => item.parentId === document?.id)} documents={documents}
          canEdit={canEditDocument} creating={creating} loading={!!draft || loading} onSelect={selectDocument} onSearch={() => setModal("search")}
          onCreate={kind => { if (document) void createDocument(document.id, { kind }); }} heading={editHeader} />
        : visibleDocument ? <ReadingLayout title={visibleDocument.title} key={viewKey} section={params.get('section')} sections={document?.sections}><article className="document-paper reading-page" data-reading-page="">
        {editHeader}
        {!document ? null : privateMemory ? renderEditor() : <DocumentTasks workspaceId={document.workspaceId} documentId={document.id} canEdit={canEditDocument} focusTask={params.get('task')}>{renderEditor}</DocumentTasks>}
        {document && !privateMemory && <ReadingSection id="document-comments" title={t('Comentarios')} icon={<MessageCircle size={19} aria-hidden="true" />} defaultOpen revealKey={params.get('comment')}>
          <DocumentComments documentId={document.id} focusCommentId={params.get('comment')} />
        </ReadingSection>}
      </article></ReadingLayout> : <div className="overview"><div className="overview-heading"><div className="eyebrow"><span className="small-green-dot" />{t("TU ESPACIO, TUS IDEAS")}</div><h1>{documents.length ? t("Todos los documentos") : workspaces.length ? t("Todo empieza con una página.") : t("Un lugar para lo que piensas.")}</h1><div className="overview-actions">{workspace ? canEdit && <><Button aria-keyshortcuts={ariaShortcut("newPage")} onClick={() => void createDocument(null)} disabled={creating}><Plus size={16} />{t("Nueva página")}<ShortcutKbd id="newPage" className="h-[18px] text-[10px]" /></Button><Button variant="outline" aria-keyshortcuts={ariaShortcut("newFolder")} onClick={() => void createDocument(null, { kind: "folder" })} disabled={creating}><FolderPlus size={15} />{t("Nueva carpeta")}<ShortcutKbd id="newFolder" className="h-[18px] text-[10px]" /></Button></> : <Button onClick={() => setModal("workspace")}><Plus size={16} />{t("Crear mi primer espacio")}</Button>}{canEdit && <Button variant="outline" aria-keyshortcuts={ariaShortcut("importMarkdown")} onClick={() => setModal("import")}><Upload size={15} />{t("Importar documentos")}<ShortcutKbd id="importMarkdown" className="h-[18px] text-[10px]" /></Button>}
          {workspace && <FindDocument onSearch={() => setModal("search")} />}
        </div></div>
        {documents.length ? <div className="document-list-section"><div className="overview-section-heading"><h2>{t("En este espacio")}</h2><span>{contentCount(documents)}</span></div><DocumentList items={documents} documents={documents} onSelect={selectDocument} showParent /></div> : !loading && <div className="welcome-card"><span className="welcome-illustration"><FolderOpen size={34} strokeWidth={1.2} /><span>✦</span></span><div><h2>{t("Menos ruido. Más espacio para escribir.")}</h2><p>{workspace ? canEdit ? t("Crea una página, organiza tus carpetas o trae un archivo Markdown.") : guest ? t("Las páginas y carpetas que compartan contigo en este espacio aparecerán aquí.") : t("Las páginas y carpetas que cree tu equipo aparecerán aquí.") : t("Crea un espacio para tus documentos e invita a tu equipo cuando quieras.")}</p></div></div>}
        <hr className="overview-footer" />
      </div>}
    </main>

    {workspace && !guest && (!workspaceParam || workspace.id === workspaceParam) && <ScribaChat key={session.user.id + ":" + workspace.id + ":" + workspace.role} workspace={workspace.id} userId={session.user.id} userName={session.user.name}
            documents={documents} refreshDocuments={refreshDocuments} documentId={documentParam ?? undefined} requestedExchange={params.get("exchange")}
            onChange={changes => {
              if (changes.documents) void refreshDocuments().catch(() => {});
            }} />}

    {workspace && canEdit && <ImportDialog key={workspace.id + session.user.id} workspaceId={workspace.id} userId={session.user.id}
      parentId={privateMemory ? null : documentParam} destination={(!privateMemory && (document?.title || documents.find(item => item.id === documentParam)?.title)) || workspace.name}
      open={modal === "import" || !!params.get("notion")} oauthResult={params.get("notion")}
      onSkill={() => setSkillDialog({ parentId:creationParent ?? null })} onFile={() => importRef.current?.click()} onImported={() => { void refreshDocuments().catch(cause => notify(cause.message, true)); }}
      onProgress={() => {
        const next = new URLSearchParams(params.toString()); next.set("notion", "progress");
        window.history.replaceState(null, "", "/app?" + next.toString());
      }}
      onClose={() => {
        setModal(null);
        if (params.has("notion")) {
          const clean = new URLSearchParams(params.toString()); clean.delete("notion");
          router.replace("/app?" + clean.toString(), { scroll: false });
        }
      }} />}
    <input type="file" ref={importRef} accept=".md,.markdown,.txt,.pdf,text/markdown,text/plain,application/pdf" className="sr-only" aria-label={t("Importar Markdown, texto o PDF")} onChange={(event) => { void importDocument(event.target.files?.[0]); event.target.value = ""; }} />
    {offlineTarget && workspace && <OfflineDownloadDialog key={`${session.user.id}:${offlineTarget.id}`} account={offline.account} unavailable={offline.unavailable} workspace={workspace} target={offlineTarget} nodes={documents} onClose={() => setOfflineTarget(null)} onSaved={offline.refresh} notify={notify} />}
    <Dialog open={modal === "workspace"} onOpenChange={(open) => { if (!open) setModal(null); }} title={t("Un nuevo espacio")} description={t("Un hogar para tus documentos y las personas con quienes escribes.")}><WorkspaceForm onSubmit={async (name) => { const item = await request<Workspace>("/api/workspaces", { method: "POST", body: JSON.stringify({ name }) }); await refreshWorkspaces(); selectWorkspace(item); setModal(null); notify(t("Tu espacio está listo.")); }} /></Dialog>
    {workspace && modal === "sidebar-preferences" && <SidebarPreferencesDialog key={`sidebar-preferences:${workspace.id}`} workspace={workspace} shortcuts={shortcuts} starterFolder={starterFolder}
      pending={pendingPreferences} onPin={pinShortcut} onClose={() => setModal(null)} trigger={customizeTrigger.current} />}
    {skillDialog && workspace && <SkillDialog target={skillDialog} workspace={workspace} documents={documents} onClose={() => setSkillDialog(null)}
      onSaved={id => {
        setSkillDialog(null);
        void refreshDocuments().catch(cause => notify(cause.message,true));
        if (id) {
          router.push('/app?' + new URLSearchParams({ workspace:workspace.id, document:id }));
          if (id === document?.id) void request<DocumentDetail>('/api/documents/'+id).then(setDocument).catch(cause => notify(cause.message,true));
        }
      }} />}
    {template && workspace && <TemplateDialog key={workspace.id} workspace={workspace} documents={documents}
      initialParentId={creationParent ?? undefined} source={template === 'library' ? undefined : template} onClose={() => setTemplate(null)} onCreated={id => {
        setTemplate(null);
        if (!id) { notify(t('Plantilla guardada.')); return; }
        setSidebarOpen(false);
        void refreshDocuments().catch(cause => notify(cause.message, true));
        router.push('/app?' + new URLSearchParams({ workspace: workspace.id, document: id }));
      }} />}
    {workspaceId && modal === "search" && <SearchDialog key={workspaceId} documents={sharedDocuments} onClose={() => setModal(null)} workspaceId={workspaceId} onSelect={selectDocument} />}
    {modal === "document-info" && document && <DocumentInfo document={document} canInspect={canInspect}
      onHistory={() => setModal("history")} onTemporal={() => setModal("temporal")} onClose={() => setModal(null)} restoreFocus={restoreDocumentFocus} />}
    {modal === "notifications" && <NotificationCenter userId={session.user.id} onPreferences={() => openSettings("notifications")} onUnread={notification.updateUnread} onClose={() => setModal(null)} restoreFocus={() => {
      const target = [sidebarTrigger.current, desktopOpener.current, globalThis.document.querySelector<HTMLElement>('.sidebar-pinned [data-notifications], .sidebar .more-trigger')].find(item => item?.offsetWidth);
      target?.focus({ preventScroll: true });
    }} />}
    {canInspect && document && !isFolder && (modal === 'history' || modal === 'temporal' || temporalEvent) && <HistoryDialog
      key={[session.user.id,document.id,documentRole,temporalEvent,params.get('knownAt'),params.get('validAt')].join('/')}
      target={temporalEvent ? { eventId: temporalEvent, knownAt: params.get('knownAt') ?? undefined, validAt: params.get('validAt') ?? undefined }
        : modal === 'temporal' ? {} : undefined}
      restoreFocus={restoreDocumentFocus} onClose={closeHistory} document={document} canEdit={canEditDocument} notify={notify} onRestore={async () => { const fresh = await request<DocumentDetail>(`/api/documents/${document.id}`); setDocument(fresh); await refreshDocuments(); }} />}
    {labelTarget && labelTarget.workspaceId === workspaceId && canEditItem(labelTarget) && <NavigationLabelDialog key={labelTarget.id} target={labelTarget} branding={activeBranding} restoreFocus={labelHeaderTrigger} onSave={async navigationLabel => { await updateMetadata(labelTarget, { navigationLabel }); }} onClose={() => { setLabelHeaderTrigger(null); setLabelTarget(null); }} />}
    <Dialog open={Boolean(renameTarget)} onOpenChange={(open) => { if (!open) setRenameTarget(null); }} title={renameTarget?.kind === "folder" ? t("Renombrar carpeta") : t("Renombrar página")}>{renameTarget && <RenameForm key={renameTarget.id} target={renameTarget} onSubmit={async (title) => { await updateTitle(renameTarget, title); setRenameTarget(null); notify(t("Nombre actualizado.")); }} />}</Dialog>
    <Dialog open={Boolean(moveTarget)} onOpenChange={(open) => { if (!open) setMoveTarget(null); }} title={moveTarget?.kind === "folder" ? t("Mover carpeta") : t("Mover página")} description={t("Elige dónde aparecerá este elemento y todo su contenido.")}>{moveTarget && <MoveForm target={moveTarget} documents={documents} canUseRoot={canEdit} onSubmit={async (parentId) => { await moveDocument(moveTarget, parentId); setMoveTarget((current) => current?.id === moveTarget.id ? null : current); }} />}</Dialog>
    <Dialog open={Boolean(deleteTarget)} onOpenChange={(open) => { if (!open) setDeleteTarget(null); }} title={deleteTarget?.kind === "folder" ? t("Eliminar carpeta") : t("Eliminar página")} description={deleteTarget ? deleteTarget.kind === "folder" ? t("«{{value0}}», sus páginas y subcarpetas se eliminarán. Podrás recuperarlas desde la papelera durante 30 días.", { value0: deleteTarget.title }) : t("«{{value0}}» y sus subpáginas y carpetas se eliminarán. Podrás recuperarlas desde la papelera durante 30 días.", { value0: deleteTarget.title }) : ""}><div className="delete-warning">{deleteTarget?.kind === "folder" ? <Folder size={22} /> : <FileText size={22} />}<span>{deleteTarget?.title}</span></div><div className="dialog-actions"><Button variant="ghost" onClick={() => setDeleteTarget(null)}>{t("Cancelar")}</Button><Button variant="danger" disabled={busy} onClick={() => { if (!deleteTarget) return; setBusy(true); void request(`/api/documents/${deleteTarget.id}`, { method: "DELETE", body: JSON.stringify({ expectedRevision: deleteTarget.revision, operationId: operationId() }) }).then(async () => { const items = await refreshDocuments(); if (documentParam && !items.some((item) => item.id === documentParam)) router.replace(`/app?workspace=${workspaceId}`); setDeleteTarget(null); notify(deleteTarget.kind === "folder" ? t("Carpeta eliminada.") : t("Página eliminada.")); }).catch((cause) => notify(cause.message, true)).finally(() => setBusy(false)); }}>{busy ? t("Eliminando…") : deleteTarget?.kind === "folder" ? t("Eliminar carpeta") : t("Eliminar página")}</Button></div></Dialog>
    {modal === "trash" && workspace && canEdit && <TrashDialog key={workspace.id} workspaceId={workspace.id} workspaceName={workspace.name} onClose={() => setModal(null)} onRestore={refreshAfterRecovery} notify={notify} />}
    {toast && <div key={toast.id} className={`toast ${toast.error ? "toast-error" : ""}`} role={toast.error ? "alert" : "status"}>{toast.error ? <X size={16} /> : <Check size={16} />}<span>{t(toast.message)}</span><button className="icon-button" aria-label={t("Cerrar notificación")} onClick={() => setToast(null)}><X size={14} /></button></div>}
  </div></DatabaseProvider></HighlightsProvider></ApplicationPreviewProvider></NotificationSoundContext.Provider></>;
}

function contentCount(items: DocumentSummary[]) {
  const folders = items.filter((item) => item.kind === "folder").length;
  const pages = items.length - folders;
  return [pages ? `${pages} ${pages === 1 ? t("documento") : t("documentos")}` : "", folders ? `${folders} ${folders === 1 ? t("carpeta") : t("carpetas")}` : ""].filter(Boolean).join(" · ") || t("Sin contenido");
}

function DocumentList({ items, documents, onSelect, showParent = false }: { items: DocumentSummary[]; documents: DocumentSummary[]; onSelect: (item: DocumentSummary) => void; showParent?: boolean }) {
  const t = useT();
  const sorted = useMemo(() => [...items].sort((a, b) => a.kind !== b.kind ? a.kind === "folder" ? -1 : 1 : new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()), [items]);
  const { byId, children } = useMemo(() => {
    const byId = new Map(documents.map((item) => [item.id, item]));
    const children = new Map<string, DocumentSummary[]>();
    for (const item of documents) { if (item.parentId) { const siblings = children.get(item.parentId) || []; siblings.push(item); children.set(item.parentId, siblings); } }
    return { byId, children };
  }, [documents]);
  return <div className="document-list">{sorted.map((item) => {
    const isFolder = item.kind === "folder";
    const parent = item.parentId ? byId.get(item.parentId) : null;
    const detail = isFolder ? contentCount(children.get(item.id) || []) : showParent ? parent?.title || t("Página principal") : t("Documento Markdown");
    return <button className="document-list-item" key={item.id} onClick={() => onSelect(item)}><span className={`document-list-icon ${isFolder ? "document-list-icon-folder" : ""}`}>{isFolder ? <Folder size={21} /> : <FileText size={20} />}</span><span className="document-list-copy"><strong>{item.title}</strong><small>{detail}</small></span><NavigationBadge label={item.navigationLabel} /><time>{dateLabel(item.updatedAt)}</time><ArrowUpRight size={16} /></button>;
  })}</div>;
}

function FindDocument({ onSearch, compact = false }: { onSearch: () => void; compact?: boolean }) {
  const t = useT();
  return <Button variant="ghost" className="find-document" size={compact ? "sm" : "default"} aria-keyshortcuts={ariaShortcut('search')} onClick={onSearch}>
    <Search size={15} />{t('Buscar')}<ShortcutKbd id="search" className={compact ? "h-4 text-[9px]" : "h-[18px] text-[10px]"} />
  </Button>;
}

function FolderView({ items, documents, canEdit, creating, loading, onSelect, onCreate, onSearch, heading }: {
  items: DocumentSummary[];
  documents: DocumentSummary[];
  canEdit: boolean;
  creating: boolean;
  loading: boolean;
  onSelect: (item: DocumentSummary) => void;
  onCreate: (kind: DocumentKind) => void;
  onSearch: () => void;
  heading: ReactNode;
}) {
  const t = useT();
  return <article className="document-paper folder-view" aria-label={t("Contenido de la carpeta")}>
    {heading}
    <div className="folder-summary"><span>{contentCount(items)}</span>{!loading && !canEdit && <span className="folder-reader-label">{t("Solo lectura")}</span>}</div>
    <div className="folder-actions">{canEdit && <><Button size="sm" aria-keyshortcuts={ariaShortcut("newPage")} onClick={() => onCreate("page")} disabled={creating}><Plus size={15} />{t("Nueva página")}<ShortcutKbd id="newPage" className="h-4 text-[9px]" /></Button><Button variant="outline" size="sm" aria-keyshortcuts={ariaShortcut("newFolder")} onClick={() => onCreate("folder")} disabled={creating}><FolderPlus size={15} />{t("Nueva subcarpeta")}<ShortcutKbd id="newFolder" className="h-4 text-[9px]" /></Button></>}
      <FindDocument compact onSearch={onSearch} />
    </div>
    {loading ? <div className="folder-list-loading"><div className="skeleton skeleton-line" /><div className="skeleton skeleton-line short" /></div> : items.length ? <DocumentList items={items} documents={documents} onSelect={onSelect} /> : <div className="folder-empty"><FolderOpen size={30} strokeWidth={1.2} /><h2>{t("Esta carpeta está vacía.")}</h2><p>{canEdit ? t("Crea una página o una subcarpeta para empezar.") : t("Las páginas y subcarpetas de tu equipo aparecerán aquí.")}</p></div>}
  </article>;
}

function RenameForm({ target, onSubmit }: { target: DocumentSummary; onSubmit: (title: string) => Promise<void> }) {
  const t = useT();
  const [title, setTitle] = useState(target.title); const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  return <form onSubmit={(event) => { event.preventDefault(); setBusy(true); setError(""); void onSubmit(title.trim()).catch((cause) => setError(cause.message)).finally(() => setBusy(false)); }}><label className="field-label" htmlFor="rename-title">{t("Nombre")}</label><input id="rename-title" className="input" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200} required />{error && <p className="form-error" role="alert">{t(error)}</p>}<div className="dialog-actions"><Button type="submit" disabled={busy || !title.trim()}>{busy ? t("Guardando…") : t("Guardar nombre")}</Button></div></form>;
}

function WorkspaceForm({ onSubmit }: { onSubmit: (name: string) => Promise<void> }) {
  const t = useT();
  const [name, setName] = useState(""); const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  async function submit(event: FormEvent) { event.preventDefault(); setBusy(true); setError(""); try { await onSubmit(name.trim()); } catch (cause) { setError((cause as Error).message); } finally { setBusy(false); } }
  return <form onSubmit={(event) => void submit(event)}><label className="field-label" htmlFor="workspace-name">{t("Nombre del espacio")}</label><input className="input" id="workspace-name" value={name} onChange={(event) => setName(event.target.value)} required maxLength={100} placeholder={t("Por ejemplo, Estudio Norte")} />{error && <p className="form-error" role="alert">{t(error)}</p>}<div className="dialog-actions"><Button type="submit" disabled={busy || !name.trim()}>{busy ? t("Creando…") : t("Crear espacio")}<ArrowUpRight size={15} /></Button></div></form>;
}

function SearchDialog({ documents, onClose, workspaceId, onSelect }: { documents: DocumentSummary[]; onClose: () => void; workspaceId: string; onSelect: (item: DocumentSummary) => void }) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [response, setResponse] = useState<{ term: string; results: (DocumentSummary & { snippet?: string })[]; error?: string }>();
  const term = query.trim();
  const loading = Boolean(term && response?.term !== term);
  const recent = useMemo(() => [...documents].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 5), [documents]);
  useEffect(() => {
    if (!term) { setResponse(undefined); return; }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const results = await request<(DocumentSummary & { snippet?: string })[]>(`/api/search?workspaceId=${encodeURIComponent(workspaceId)}&q=${encodeURIComponent(term)}`, { signal: controller.signal });
        if (!controller.signal.aborted) setResponse({ term, results });
      } catch (cause) {
        if (!controller.signal.aborted) setResponse({ term, results: [], error: (cause as Error).message });
      }
    }, 220);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [term, workspaceId]);
  const current = response?.term === term ? response : undefined;
  const results: (DocumentSummary & { snippet?: string })[] = term ? current?.results ?? [] : recent;
  function choose(item: DocumentSummary) { onSelect(item); onClose(); }
  return <Dialog open onOpenChange={value => { if (!value) onClose(); }} title={t("Buscar documentos")}
    description={t("Busca en títulos y contenido de este espacio.")} className="search-dialog"
    closeButton={<InterfaceButton data-ambar-control="close-search" data-ambar-workspace={workspaceId}><X size={18} /></InterfaceButton>}>
    <div data-ambar-workspace={workspaceId} onKeyDown={event => {
      if (event.nativeEvent.isComposing || !results.length) return;
      if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
        event.preventDefault(); choose(results[0]);
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('input, .search-result'));
      const index = controls.indexOf(event.target as HTMLElement);
      controls[(index + (event.key === 'ArrowDown' ? 1 : -1) + controls.length) % controls.length].focus();
    }}>
      <div className="search-field"><Search size={19} aria-hidden="true" />
        <InterfaceInput className="input" autoFocus data-ambar-control="search-field" aria-label={t("Buscar documentos")} value={query}
          onValueChange={setQuery} placeholder={t("Buscar en títulos y contenido")} maxLength={200} />
        <Kbd aria-hidden="true">Esc</Kbd>
      </div>
      <div className="search-results" aria-busy={loading}>
        {!term && results.length > 0 && <p className="search-recent">{t('Recientes')}</p>}
        {loading ? <p className="search-hint" role="status"><Loader2 size={17} className="spin" />{t("Buscando…")}</p>
          : current?.error ? <p className="form-error" role="alert">{t(current.error)}</p>
          : results.length ? results.map(item => <InterfaceButton key={item.id} className="search-result"
            data-ambar-control="result" data-document-id={item.id} aria-label={item.title} onClick={() => choose(item)}>
            {item.kind === "folder" ? <Folder size={17} /> : <FileText size={17} />}
            <span><strong>{item.title}</strong>{item.snippet && <small>{item.snippet.replace(/<[^>]*>/g, "")}</small>}</span><ArrowUpRight size={15} />
          </InterfaceButton>) : <p className="search-hint" role="status">{term ? t("No encontramos documentos con esas palabras.") : t("Sin documentos")}</p>}
      </div>
    </div>
  </Dialog>;
}

function MoveForm({ target, documents, canUseRoot, onSubmit }: { target: DocumentSummary; documents: DocumentSummary[]; canUseRoot: boolean; onSubmit: (parentId: string | null) => Promise<void> }) {
  const t = useT();
  const [parentId, setParentId] = useState(target.parentId || ""); const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  const excluded = new Set([target.id]); let changed = true;
  while (changed) { changed = false; for (const item of documents) if (item.parentId && excluded.has(item.parentId) && !excluded.has(item.id)) { excluded.add(item.id); changed = true; } }
  const byId = new Map(documents.map((item) => [item.id, item]));
  function destinationLabel(item: DocumentSummary) {
    const names = [item.title]; const visited = new Set([item.id]); let cursor = item.parentId;
    while (cursor && !visited.has(cursor)) { visited.add(cursor); const parent = byId.get(cursor); if (!parent) break; names.unshift(parent.title); cursor = parent.parentId; }
    const path = names.join(" / ");
    return item.kind === "folder" ? t("Carpeta: {{value0}}", { value0: path }) : path;
  }
  return <form onSubmit={(event) => { event.preventDefault(); setBusy(true); setError(""); void onSubmit(parentId || null).catch((cause) => setError(cause.message)).finally(() => setBusy(false)); }}><label className="field-label" htmlFor="move-parent">{t("Ubicación de destino")}</label><Select value={parentId || "__workspace_root__"} onValueChange={value => setParentId(value === "__workspace_root__" ? "" : value)}><SelectTrigger className="input" id="move-parent" ><SelectValue /></SelectTrigger><SelectContent>{(canUseRoot || !target.parentId) && <SelectItem value="__workspace_root__" disabled={!canUseRoot}>{t("Raíz del espacio")}</SelectItem>}{documents.filter((item) => !excluded.has(item.id) && !item.scribaMemoryEntry && hasRole(item.role, "editor")).map((item) => <SelectItem value={item.id} key={item.id}>{destinationLabel(item)}</SelectItem>)}</SelectContent></Select>{error && <p className="form-error" role="alert">{t(error)}</p>}<div className="dialog-actions"><Button type="submit" disabled={busy}>{busy ? t("Moviendo…") : target.kind === "folder" ? t("Mover carpeta") : t("Mover página")}</Button></div></form>;
}

function HistoryDialog({ target, onClose, document, canEdit, notify, onRestore, restoreFocus }: { restoreFocus: (event: Event) => void; target?: TemporalTarget; onClose: () => void; document: DocumentDetail; canEdit: boolean; notify: (message: string, error?: boolean) => void; onRestore: () => Promise<void> }) {
  const t = useT();
  const [tab, setTab] = useState(target ? 'temporal' : 'versions');
  const open = tab === 'versions';
  const eligible = !document.skillFormat && !document.scribaMemoryEntry;
  const [versions, setVersions] = useState<Version[]>([]); const [selected, setSelected] = useState<Version | null>(null); const [loading, setLoading] = useState(false); const [busy, setBusy] = useState(false); const [confirming, setConfirming] = useState(false); const [error, setError] = useState("");
  const [preview, setPreview] = useState<{ versionId: string; markdown?: string; content?: import('@tiptap/react').JSONContent; error?: string } | null>(null); const [restoreRevision, setRestoreRevision] = useState(document.revision);
  const previewLoading = Boolean(selected && preview?.versionId !== selected.id);
  const revisionRef = useRef(document.revision);
  useEffect(() => { revisionRef.current = document.revision; }, [document.revision]);
  useEffect(() => { if (!open) return; const controller = new AbortController(); setLoading(true); setSelected(null); setConfirming(false); setRestoreRevision(revisionRef.current); setError(""); void request<Version[]>(`/api/documents/${document.id}/versions`, { signal: controller.signal }).then((items) => { setVersions(items); setSelected(items[0] || null); }).catch((cause) => { if (!controller.signal.aborted) setError(cause.message); }).finally(() => { if (!controller.signal.aborted) setLoading(false); }); return () => controller.abort(); }, [open, document.id]);
  useEffect(() => {
    if (!open || !selected) { setPreview(null); return; }
    if (selected.markdown !== undefined) { setPreview({ versionId: selected.id, markdown: selected.markdown }); return; }
    const controller = new AbortController();
    void request<{ markdown: string; content?: import('@tiptap/react').JSONContent }>(`/api/documents/${document.id}/versions/${selected.id}`, { signal: controller.signal }).then((version) => { if (!controller.signal.aborted) setPreview({ versionId: selected.id, markdown: version.markdown, content:version.content }); }).catch((cause) => { if (!controller.signal.aborted) setPreview({ versionId: selected.id, error: cause.message }); });
    return () => controller.abort();
  }, [open, selected, document.id]);
  async function restore() { if (!selected) return; setBusy(true); setError(""); try { await request(`/api/documents/${document.id}/restore`, { method: "POST", body: JSON.stringify({ versionId: selected.id, expectedRevision: restoreRevision }) }); await onRestore(); notify(t("Versión restaurada. El historial anterior se conserva.")); onClose(); } catch (cause) { setError((cause as Error).message); setConfirming(false); } finally { setBusy(false); } }
  return <Dialog open onCloseAutoFocus={restoreFocus} onOpenChange={(value) => { if (!value) onClose(); }} title={t("Cada idea tiene una historia")}
    description={open ? t("Consulta versiones anteriores y vuelve a ellas cuando lo necesites.") : document.title} className="history-dialog">
    <Tabs value={tab} onValueChange={value => setTab(String(value))}>
      {eligible && <TabsList aria-label={t('Historial')}>
        <TabsTrigger value="versions">{t('Versiones')}</TabsTrigger>
        <TabsTrigger value="temporal">{t('Vigencia')}</TabsTrigger>
      </TabsList>}
      {eligible && <TabsContent value="temporal"><TemporalHistory workspaceId={document.workspaceId} documentId={document.id} canEdit={canEdit} target={target ?? {}}/></TabsContent>}
      <TabsContent value="versions">{error && <p className="form-error" role="alert">{t(error)}</p>}{loading ? <p className="muted">{t("Cargando historial…")}</p> : versions.length ? <><div className="history-layout"><div className="version-list">{versions.map((item) => <button key={item.id} className={`version-item ${selected?.id === item.id ? "version-active" : ""}`} onClick={() => { setSelected(item); setConfirming(false); }}><History size={15} /><span><strong>{dateLabel(item.createdAt)}</strong><small>{item.authorName || item.label || ({ created: t("Primera versión"), automatic: t("Guardado automático"), disconnect: t("Al cerrar el documento"), "before-restore": t("Antes de restaurar"), "before-delete": t("Antes de eliminar"), restore: t("Restauración"), manual: t("Versión manual") }[item.reason || ""] || t("Guardado automático"))}</small></span></button>)}</div><div className="version-preview" role="region" aria-label={t("Vista previa de la versión")} aria-busy={previewLoading}>{previewLoading ? <p role="status">{t("Cargando versión…")}</p> : preview?.error ? <p className="form-error" role="alert">{t(preview.error)}</p> : selected && preview?.versionId === selected.id ? <VersionPreview key={selected.id} snapshot={preview.content} markdown={preview.markdown ?? ""} /> : <p>{t("Selecciona una versión.")}</p>}</div></div>{canEdit && <div className="history-restore">{confirming ? <><p>{t("Se creará una versión nueva con este contenido. Las ediciones posteriores deberán revisarse.")}</p><div className="dialog-actions"><Button variant="ghost" onClick={() => setConfirming(false)}>{t("Cancelar")}</Button><Button onClick={() => void restore()} disabled={busy}>{busy ? t("Restaurando…") : t("Confirmar restauración")}</Button></div></> : <Button variant="outline" onClick={() => setConfirming(true)} disabled={!selected}><History size={15} />{t("Restaurar esta versión")}</Button>}</div>}</> : <div className="history-empty"><History size={25} /><p>{t("La historia empieza aquí.")}</p><small>{t("Las versiones aparecerán conforme trabajes en el documento.")}</small></div>}</TabsContent>
    </Tabs>
  </Dialog>;
}
