'use client';

import { useId, useState } from 'react';
import { BookOpen, ChevronDown, Folder } from 'lucide-react';
import type { NavigationLabel } from '@amate/db';
import { useT } from '@/i18n/client';
import { NavigationBadge } from '@/components/workspace/navigation-badge';

type Guide = { id: string; title: string; kind: 'page' | 'folder'; parentId: string | null; navigationLabel: NavigationLabel | null };

export function GuideNavigation({ guides, base, current, suffix = '' }: { suffix?: string; guides: Guide[]; base: string; current: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const listId = useId();
  const children = new Map<string | null, Guide[]>();
  for (const guide of guides) {
    const siblings = children.get(guide.parentId) ?? [];
    siblings.push(guide); children.set(guide.parentId, siblings);
  }
  function items(parent: string | null, depth: number) {
    const entries = children.get(parent);
    if (!entries) return null;
    return <ul>{entries.map(guide => <li key={guide.id}>
      <a href={`${base}/docs/${guide.id}${suffix}`} aria-current={guide.id === current ? 'page' : undefined} title={guide.title} style={{ paddingInlineStart: 10 + Math.min(depth, 4) * 12 }}>
        {guide.kind === 'folder' ? <Folder size={15} /> : <BookOpen size={15} />}
        <span className="guide-name">{guide.title}</span><NavigationBadge label={guide.navigationLabel} />
      </a>{items(guide.id, depth + 1)}
    </li>)}</ul>;
  }
  return <nav className="guide-navigation" aria-label={t('Páginas públicas')} data-open={open}>
    <p>{t('Páginas públicas')}</p><button type="button" aria-expanded={open} aria-controls={listId} onClick={() => setOpen(!open)}>{t('Páginas públicas')}<ChevronDown size={16} /></button>
    <div id={listId}>{items(null, 0)}</div>
  </nav>;
}
