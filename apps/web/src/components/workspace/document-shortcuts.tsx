import type { ReactElement } from 'react';
import * as Tooltip from '@radix-ui/react-tooltip';
import { FileText, Folder, Globe2, House, LockKeyhole, UsersRound } from 'lucide-react';
import { useT } from '@/i18n/client';
import type { SidebarDocument } from './types';

export const visibilityLabels = {
  workspace: 'Solo miembros del espacio',
  shared: 'Compartido con personas',
  published: 'Publicado',
  public: 'Publicado en la web',
  private: 'Solo tú',
} as const;

const accessStates = {
  workspace: { label: 'Compartido', icon: UsersRound },
  shared: { label: 'Compartido', icon: UsersRound },
  published: { label: 'Publicado', icon: Globe2 },
  public: { label: 'Público', icon: Globe2 },
  private: { label: 'Solo tú', icon: LockKeyhole },
} as const;

export function DocumentGlyph({ item }: { item: SidebarDocument }) {
  const Icon = item.kind === 'folder' ? Folder : FileText;
  return <Icon size={17} aria-hidden="true" />;
}

export function HomePageBadge() {
  const t = useT();
  return <span className="tree-home-badge" role="img" aria-label={t('Página de inicio')} title={t('Página de inicio')}>
    <House size={13} aria-hidden="true" />
  </span>;
}

export function TreeHint({ label, children }: { label: string; children: ReactElement }) {
  return <Tooltip.Root>
    <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
    <Tooltip.Portal><Tooltip.Content className="tree-hint" side="top" align="start" sideOffset={6} collisionPadding={8}>{label}</Tooltip.Content></Tooltip.Portal>
  </Tooltip.Root>;
}

export function AccessIndicator({ item, onOpen }: { item: SidebarDocument; onOpen: (trigger: HTMLButtonElement) => void }) {
  const t = useT();
  const { label, icon: Icon } = accessStates[item.visibility];
  const detail = item.scribaMemoryEntry ? t('Esta memoria es privada.')
    : item.visibility === 'private' ? t('Eres el único miembro del espacio.') : t(visibilityLabels[item.visibility]);
  const name = t('Ver acceso de «{{title}}»', { title: item.title });
  return <TreeHint label={detail}>
    <button type="button" className="tree-access" aria-label={name} aria-description={detail} aria-haspopup="dialog" onClick={event => onOpen(event.currentTarget)}>
      <Icon size={15} aria-hidden="true" /><span aria-hidden="true">{t(label)}</span>
    </button>
  </TreeHint>;
}

export function FavoriteDocuments({ documents, selectedId, homePageId, onSelect }: {
  documents: SidebarDocument[]; selectedId?: string | null; homePageId?: string | null; onSelect: (item: SidebarDocument) => void;
}) {
  const t = useT();
  const favorites = documents.filter(item => item.favorite);
  if (!favorites.length) return null;
  return <nav className="favorite-list" aria-label={t('Favoritos')}>
    <div className="dropdown-label">{t('Favoritos')}</div>
    {favorites.map(item => <button key={item.id} type="button" className="sidebar-nav-button"
      title={item.title} aria-description={t(visibilityLabels[item.visibility])}
      aria-current={selectedId === item.id ? 'page' : undefined} onClick={() => onSelect(item)}>
      <DocumentGlyph item={item} /><span className="truncate">{item.title}</span>{item.id === homePageId && <HomePageBadge />}
    </button>)}
  </nav>;
}
