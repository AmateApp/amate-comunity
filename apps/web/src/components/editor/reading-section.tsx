'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

export function revealReadingSection(id: string) {
  const section = document.getElementById(id);
  if (section instanceof HTMLDetailsElement) section.open = true;
}

export function ReadingSection({ id, title, icon, defaultOpen = false, revealKey, onOpen, children }: {
  id: string; title: string; icon: ReactNode; defaultOpen?: boolean; revealKey?: string | null; onOpen?: () => void; children: ReactNode;
}) {
  const section = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    if (revealKey && section.current) section.current.open = true;
  }, [revealKey]);

  useEffect(() => {
    function revealFragment() {
      if (window.location.hash !== '#' + id || !section.current) return;
      section.current.open = true;
      section.current.scrollIntoView({ block: 'start' });
    }
    revealFragment();
    window.addEventListener('hashchange', revealFragment);
    return () => window.removeEventListener('hashchange', revealFragment);
  }, [id]);

  return <details className="reading-section" id={id} ref={section} open={defaultOpen}
    onToggle={event => { if (event.target === event.currentTarget && event.currentTarget.open) onOpen?.(); }}>
    <summary data-reading-section={id}>
      <h2>{icon}{title}</h2>
      <ChevronDown size={18} aria-hidden="true" />
    </summary>
    {children}
  </details>;
}
