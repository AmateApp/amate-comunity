import { useCommunity } from '../community';
import { appName } from '@/lib/app-name';
import Link from 'next/link';
import { useRef, useState, type RefObject } from 'react';
import { Popover } from '@base-ui/react/popover';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Bell, BookOpen, Check, ChevronDown, Gauge, Download, Ellipsis, FilePlus2, Folder, FolderPlus, ListChecks, LogOut, Plus, Search, Settings, SlidersHorizontal, Trash2, Upload, UserRound, Users, type LucideIcon } from 'lucide-react';
import { Button as InterfaceButton } from '@ui-sdk/react/button';
import { useT } from '@/i18n/client';
import { avatarImage } from '@amate/db/avatar';
import { Avatar, AvatarImage, AvatarFallback } from '@/components/ui/avatar';
import { Dialog } from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { availableSidebarShortcuts, type SidebarItem, type SidebarShortcut } from '@/lib/sidebar-options';
import { myTasksPath, scribaMemoryPath } from '@/lib/workspace-links';
import { ariaShortcut } from '@/lib/shortcuts';
import { ShortcutKbd } from './shortcut-kbd';
import { roleLabel, type DocumentKind, type SidebarDocument, type Workspace } from './types';
import { WorkspaceLogo } from './workspace-brand';
import { FavoriteDocuments } from './document-shortcuts';

const tools = {
  search: { label: 'Buscar', icon: Search },
  all: { label: 'Todos los documentos', icon: BookOpen },
  tasks: { label: 'Mis tareas', icon: ListChecks },
  notifications: { label: 'Notificaciones', icon: Bell },
  members: { label: 'Miembros del espacio', icon: Users },
  downloads: { label: 'Descargas', icon: Download },
  memory: { label: 'Memoria {{companion}}', icon: Folder },
  import: { label: 'Importar archivo', icon: Upload },
  trash: { label: 'Papelera', icon: Trash2 },
} as const;

export type SidebarAction = Exclude<SidebarShortcut, 'downloads' | 'memory' | 'tasks'>;

export function WorkspaceSwitcher({ workspace, workspaces, branding, homeHref, onNavigate, onSelect, onCreate }: {
  workspace?: Workspace; workspaces: Workspace[]; branding: Workspace['branding'];
  homeHref: string; onNavigate: () => void;
  onSelect: (workspace: Workspace) => void; onCreate: () => void;
}) {
  const t = useT();
  return <div className="workspace-switcher">
    <Link className="workspace-home-link" href={homeHref} onNavigate={onNavigate}>
      <WorkspaceLogo workspaceId={workspace?.id ?? ''} branding={branding} name={workspace?.name || appName} />
      <strong>{workspace?.name || t('Tu espacio')}</strong>
    </Link>
    <DropdownMenu.Root>
      <DropdownMenu.Trigger className="workspace-switch-trigger" aria-label={t('Cambiar de espacio')} title={t('Cambiar de espacio')}>
        <ChevronDown size={16} aria-hidden="true" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal><DropdownMenu.Content className="dropdown-content workspace-dropdown" sideOffset={6} align="end" collisionPadding={8}>
        <DropdownMenu.Label className="dropdown-label">{t('Tus espacios')}</DropdownMenu.Label>
        {workspaces.map(item => <DropdownMenu.Item key={item.id} className="dropdown-item" aria-current={item.id === workspace?.id || undefined} onSelect={() => onSelect(item)}>
          <span className="menu-workspace-letter" aria-hidden="true">{item.name.slice(0, 1).toUpperCase()}</span>
          <span className="workspace-choice"><span>{item.name}</span><small>{t(item.access === 'shared' ? 'Compartido contigo' : roleLabel[item.role])}</small></span>
          {item.id === workspace?.id && <Check size={14} className="ml-auto" />}
        </DropdownMenu.Item>)}
        <DropdownMenu.Separator className="dropdown-separator" />
        <DropdownMenu.Item className="dropdown-item" onSelect={onCreate}><Plus size={16} />{t('Crear un espacio')}</DropdownMenu.Item>
      </DropdownMenu.Content></DropdownMenu.Portal>
    </DropdownMenu.Root>
  </div>;
}

export function SidebarSearch({ disabled, onClick }: { disabled?: boolean; onClick: () => void }) {
  const t = useT();
  return <InterfaceButton data-ambar-control="search" className="sidebar-nav-button sidebar-search" aria-label={t('Buscar documentos')}
    aria-keyshortcuts={ariaShortcut('search')} onClick={onClick} disabled={disabled}>
    <Search size={17} aria-hidden="true" /><span>{t('Buscar')}</span><ShortcutKbd id="search" className="ml-auto" />
  </InterfaceButton>;
}

export function SidebarCreateMenu({ destination, disabled, onCreate, onTemplate, onSkill }: {
  destination: string; disabled: boolean; onCreate: (kind: DocumentKind) => void; onTemplate?: () => void; onSkill?: () => void;
}) {
  const t = useT();
  return <DropdownMenu.Root>
    <DropdownMenu.Trigger className="icon-button sidebar-create" disabled={disabled} aria-label={t('Crear en Documentos')} title={t('Crear en Documentos')}>
      <Plus size={18} />
    </DropdownMenu.Trigger>
    <DropdownMenu.Portal><DropdownMenu.Content className="dropdown-content sidebar-create-menu" align="end" sideOffset={4}>
      <DropdownMenu.Label className="dropdown-label truncate">{destination}</DropdownMenu.Label>
      <DropdownMenu.Item className="dropdown-item" aria-keyshortcuts={ariaShortcut('newPage')} onSelect={() => onCreate('page')}>
        <FilePlus2 size={16} />{t('Nueva página')}<ShortcutKbd id="newPage" className="ml-auto" />
      </DropdownMenu.Item>
      <DropdownMenu.Item className="dropdown-item" aria-keyshortcuts={ariaShortcut('newFolder')} onSelect={() => onCreate('folder')}>
        <FolderPlus size={16} />{t('Nueva carpeta')}<ShortcutKbd id="newFolder" className="ml-auto" />
      </DropdownMenu.Item>
      {onSkill && <DropdownMenu.Item className="dropdown-item" onSelect={onSkill}><BookOpen size={16} />{t('Crear o importar habilidad')}</DropdownMenu.Item>}
      {onTemplate && <DropdownMenu.Item className="dropdown-item" onSelect={onTemplate}><BookOpen size={16} />{t('Crear desde plantilla')}</DropdownMenu.Item>}
    </DropdownMenu.Content></DropdownMenu.Portal>
  </DropdownMenu.Root>;
}

export function SidebarNavigation({ workspace, shortcuts, starterFolder, memoryFolderId, documents, selectedId, preferencesReady, unread, onCustomize, onAction, onNavigate, onSelect, memoryOpen, allOpen, tasksOpen }: {
  workspace?: Workspace; shortcuts: SidebarItem[]; starterFolder?: SidebarDocument; memoryFolderId?: string; selectedId: string | null;
  documents: SidebarDocument[]; onSelect: (item: SidebarDocument) => void;
  unread: number; preferencesReady: boolean; onCustomize: (trigger: HTMLButtonElement | null) => void; onAction: (key: SidebarAction) => void;
  onNavigate: () => void; memoryOpen: boolean; allOpen: boolean; tasksOpen: boolean;
}) {
  const t = useT();
  const [more, setMore] = useState(false);
  const settingsTrigger = useRef<HTMLButtonElement>(null);
  const menuContainer = useRef<HTMLDivElement>(null);
  const navigating = useRef(false);
  const guest = workspace?.access === 'shared';
  const available: SidebarShortcut[] = workspace ? availableSidebarShortcuts(guest ? undefined : workspace.role) : ['all', 'downloads', 'notifications'];
  const pinned = available.filter(key => key !== 'search' && shortcuts.includes(key) && (key !== 'memory' || !memoryFolderId));
  const overflow = available.filter(key => !shortcuts.includes(key));
  const overflowFolder = starterFolder && !shortcuts.includes('welcome') ? starterFolder : undefined;
  function navigate() {
    navigating.current = true;
    setMore(false);
    onNavigate();
  }
  function folderPath(workspaceId: string, id: string) {
    return `/app?workspace=${encodeURIComponent(workspaceId)}&document=${encodeURIComponent(id)}`;
  }
  function renderTool(key: SidebarShortcut) {
    const { label, icon: Icon } = tools[key];
    if (key === 'search') return <SidebarSearch key={key} onClick={() => { navigate(); onAction(key); }} />;
    if (key === 'memory' || key === 'tasks') {
      if (!workspace) return null;
      const href = key === 'tasks' ? myTasksPath(workspace.id) : memoryFolderId ? folderPath(workspace.id, memoryFolderId) : scribaMemoryPath(workspace.id);
      const active = key === 'tasks' ? tasksOpen : memoryOpen;
      return <Link key={key} className="sidebar-nav-button" href={href} aria-current={active ? 'page' : undefined}
        onNavigate={navigate}><Icon size={16} aria-hidden="true" />{t(label)}</Link>;
    }
    if (key === 'downloads') return <a key={key} className="sidebar-nav-button" href="/offline.html"
      onClick={navigate}><Icon size={16} />{t(label)}</a>;
    return <button key={key} type="button" className={`sidebar-nav-button${key === 'import' ? ' sidebar-import' : ''}`}
      data-notifications={key === 'notifications' || undefined}
      aria-label={key === 'notifications' && unread > 0 ? t('Notificaciones ({{count}} sin leer)', { count: unread }) : undefined}
      aria-current={key === 'all' && allOpen ? 'page' : undefined} aria-keyshortcuts={key === 'import' ? ariaShortcut('importMarkdown') : undefined}
      onClick={() => { navigate(); onAction(key); }}>
      <Icon size={16} /><span>{t(label)}</span>
      {key === 'notifications' && unread > 0 && <small className="sidebar-unread" aria-hidden="true">{unread > 99 ? '99+' : unread}</small>}
      {key === 'import' && <ShortcutKbd id="importMarkdown" className="ml-auto" />}
    </button>;
  }
  return <>
    {pinned.length > 0 && <div role="group" aria-label={t('Accesos fijados')} className="sidebar-pinned">{pinned.map(renderTool)}</div>}
    <div className="sidebar-more-row" ref={menuContainer}>
      <Popover.Root modal={false} open={more} onOpenChange={open => { navigating.current = false; setMore(open); }}>
        <Popover.Trigger className="sidebar-nav-button more-trigger">
          <Ellipsis size={17} /><span>{t('Más del espacio')}</span>
        </Popover.Trigger>
        <Popover.Portal container={menuContainer}>
          <Popover.Positioner positionMethod="fixed" side="top" align="start" sideOffset={6} collisionPadding={8} className="sidebar-more-positioner">
            <Popover.Popup className="dropdown-content sidebar-more-panel" aria-label={t('Más del espacio')} finalFocus={() => !navigating.current}>
              {overflowFolder && <Link className="sidebar-nav-button" href={folderPath(overflowFolder.workspaceId, overflowFolder.id)}
                aria-current={selectedId === overflowFolder.id ? 'page' : undefined} onNavigate={navigate}><Folder size={16} aria-hidden="true" />{overflowFolder.title}</Link>}
              {overflow.map(renderTool)}
              <FavoriteDocuments documents={documents} selectedId={selectedId} homePageId={workspace?.homeDocumentId} onSelect={item => { navigate(); onSelect(item); }} />
              {overflow.length === 0 && !overflowFolder && <button type="button" className="sidebar-nav-button" onClick={() => { navigating.current = true; setMore(false); onCustomize(settingsTrigger.current); }}>
                <SlidersHorizontal size={16} />{t('Personalizar barra lateral')}
              </button>}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
      {workspace && <button type="button" ref={settingsTrigger} className="icon-button sidebar-customize" title={t('Personalizar barra lateral')}
        aria-label={t('Personalizar barra lateral')} disabled={!preferencesReady} onClick={() => onCustomize(settingsTrigger.current)}><SlidersHorizontal size={16} /></button>}
    </div>
  </>;
}

export function SidebarPreferencesDialog({ workspace, shortcuts, starterFolder, pending, onPin, onClose, trigger }: {
  workspace: Workspace; shortcuts: SidebarItem[]; starterFolder?: SidebarDocument; pending: ReadonlySet<string>;
  onPin: (key: SidebarItem, pinned: boolean) => void; onClose: () => void; trigger: HTMLButtonElement | null;
}) {
  const t = useT();
  const available = availableSidebarShortcuts(workspace.access === 'shared' ? undefined : workspace.role);
  function renderPreference(key: SidebarItem, label: string, Icon: LucideIcon) {
    return <label className="shortcut-option" key={key}>
      <Icon size={16} aria-hidden="true" /><span>{label}</span>
      <Switch aria-label={label} checked={shortcuts.includes(key)} disabled={pending.has(key)} onCheckedChange={value => onPin(key, value)} />
    </label>;
  }
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }} className="sidebar-preferences" title={t('Personalizar barra lateral')}
      description={t('Activa un elemento para mostrarlo en la barra lateral. Al desactivarlo lo encontrarás en Más del espacio.')}
      onCloseAutoFocus={event => { event.preventDefault(); trigger?.focus({ preventScroll: true }); }}>
      <div className="shortcut-options">
        {starterFolder && renderPreference('welcome', starterFolder.title, Folder)}
        {available.includes('memory') && renderPreference('memory', t(tools.memory.label), tools.memory.icon)}
        {available.filter(key => key !== 'memory').map(key => renderPreference(key, t(tools[key].label), tools[key].icon))}
      </div>
  </Dialog>;
}

export function SidebarAccount({ user, admin, settingsOpen, settingsTrigger, onSettings, onSignOut }: {
  user: { name: string; email: string; pixelAvatar?: string | null; image?: string | null }; admin: boolean;
  settingsOpen: boolean; settingsTrigger: RefObject<HTMLButtonElement | null>;
  onSettings: (tab?: 'profile' | 'notifications' | 'plan') => void; onSignOut: () => void;
}) {
  const community = useCommunity();
  const t = useT();
  const settingsLabel = settingsOpen ? t('Cerrar configuración') : t('Abrir configuración');
  const names = (user.name.trim() || user.email).split(/\s+/);
  const initials = (names[0].slice(0, 1) + (names.length > 1 ? names.at(-1)!.slice(0, 1) : '')).toLocaleUpperCase();
  return <div className="sidebar-account">
    <DropdownMenu.Root>
      <DropdownMenu.Trigger className="user-menu" aria-label={t('Menú de cuenta de {{name}}', { name: user.name })}>
        <Avatar><AvatarImage src={avatarImage(user.pixelAvatar, user.image) ?? undefined} referrerPolicy="no-referrer" alt="" /><AvatarFallback className="user-avatar">{initials}</AvatarFallback></Avatar>
        <strong title={user.name}>{names[0]}</strong><ChevronDown size={14} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal><DropdownMenu.Content className="dropdown-content account-dropdown" side="top" align="start" sideOffset={8}>
        <DropdownMenu.Label className="dropdown-label truncate">{user.email}</DropdownMenu.Label>
        <DropdownMenu.Item className="dropdown-item" onSelect={() => onSettings('profile')}><UserRound size={15} />{t('Perfil')}</DropdownMenu.Item>
        <DropdownMenu.Item className="dropdown-item" onSelect={() => onSettings('notifications')}><Bell size={15} />{t('Notificaciones')}</DropdownMenu.Item>
        {admin && <DropdownMenu.Item className="dropdown-item" onSelect={() => onSettings('plan')}><Gauge size={15} />{t(community ? 'Consumo' : 'Plan y consumo')}</DropdownMenu.Item>}
        <DropdownMenu.Separator className="dropdown-separator" />
        <DropdownMenu.Item className="dropdown-item" onSelect={onSignOut}><LogOut size={15} />{t('Cerrar sesión')}</DropdownMenu.Item>
      </DropdownMenu.Content></DropdownMenu.Portal>
    </DropdownMenu.Root>
    <button ref={settingsTrigger} type="button" className="icon-button sidebar-settings" title={settingsLabel} aria-label={settingsLabel} aria-pressed={settingsOpen}
      onClick={() => onSettings()}><Settings size={18} /></button>
  </div>;
}
