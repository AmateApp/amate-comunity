'use client';

import { PanelRightClose, PanelRightOpen } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useT } from '@/i18n/client';
import { ReadingCopyButton } from './reading-copy-button';
import { revealReadingSection } from './reading-section';

const headingsSelector = 'h1,h2,h3,h4,h5,h6';
const sectionSelector = '[data-reading-section]';
const controls = '[data-reading-control], [hidden], [data-agent-block="true"], .ProseMirror-widget, .block-editors-footer, .collaboration-carets__caret, .mermaid-heading, .sr-only';
type Heading = { element: HTMLElement; text: string; level: number };

/** Copy the rendered human-readable page, including live edits, without editor widgets or discussions. */
function pageText(content: HTMLElement, title: string) {
  const copy = content.cloneNode(true) as HTMLElement;
  copy.querySelectorAll(controls).forEach(node => node.remove());
  copy.querySelectorAll<HTMLElement>('[data-latex]').forEach(node => node.replaceWith(node.dataset.latex ?? ''));
  copy.querySelectorAll('img').forEach(img => img.replaceWith(img.alt));
  copy.querySelectorAll('a[href]').forEach(link => {
    const url = (link as HTMLAnchorElement).href;
    if (link.textContent.trim() !== url) link.append(` (${url})`);
  });
  // List markers are painted by the browser and would disappear from plain text.
  copy.querySelectorAll('ul,ol').forEach(list => {
    Array.from(list.children).forEach((item, index) => {
      if (item.tagName !== 'LI' || item.querySelector(':scope > input, :scope > label > input, :scope > p > input')) return;
      const first = item.querySelector(':scope > p') ?? item;
      first.prepend(list instanceof HTMLOListElement ? `${list.start + index}. ` : '• ');
    });
  });
  copy.querySelectorAll('input[type="checkbox"]').forEach(input => input.replaceWith((input as HTMLInputElement).checked ? '☑ ' : '☐ '));
  copy.className = 'reading-clipboard';
  copy.removeAttribute('contenteditable');
  copy.setAttribute('aria-hidden', 'true');
  copy.inert = true;
  // innerText uses layout to preserve paragraph breaks, tables and preformatted whitespace.
  document.body.append(copy);
  try { return [title, copy.innerText].filter(Boolean).join('\n\n'); }
  finally { copy.remove(); }
}

export function ReadingLayout({ title, children, section, sections }: { title: string; children: ReactNode; section?: string | null; sections?: { id: string }[] }) {
  const t = useT();
  const body = useRef<HTMLDivElement>(null);
  const outline = useRef<HTMLUListElement>(null);
  const jump = useRef<{ element: HTMLElement; scrollY: number } | null>(null);
  const outlineId = useId();
  const [expanded, setExpanded] = useState(false);
  const toggleLabel = expanded ? t('Ocultar secciones') : t('Mostrar secciones');
  const ToggleIcon = expanded ? PanelRightClose : PanelRightOpen;
  const [ready, setReady] = useState(false);
  const [headings, setHeadings] = useState<Heading[]>([]);
  const [active, setActive] = useState<HTMLElement | null>(null);

  useEffect(() => {
    const root = body.current;
    if (!section || !root) return;
    const ordinal = /^heading:(\d+)$/.exec(section);
    function reveal() {
      const content = root?.querySelector<HTMLElement>('[data-reading-content]');
      if (!content) return false;
      const index = ordinal ? Number(ordinal[1]) : sections?.filter(item => item.id !== 'preamble').findIndex(item => item.id === section);
      const target = section === 'preamble' ? content : content.querySelector<HTMLElement>('[data-section-id="' + CSS.escape(section!) + '"]')
        ?? (index !== undefined && index >= 0 ? content.querySelectorAll<HTMLElement>(headingsSelector)[index] : undefined);
      if (!target) return false;
      target.scrollIntoView({ block: 'center' });
      return true;
    }
    if (reveal()) return;
    const observer = new MutationObserver(() => { if (reveal()) observer.disconnect(); });
    observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-reading-content', 'data-section-id'] });
    return () => observer.disconnect();
  }, [section, sections]);

  useEffect(() => {
    const root = body.current!;
    const media = matchMedia('(min-width: 761px)');
    let headings: Heading[] = [];
    let tops: number[] = [];
    let frame = 0, listDirty = true, geometryDirty = true;
    function update() {
      frame = 0;
      if (!media.matches) return;
      if (listDirty) {
        const content = root.querySelector<HTMLElement>('[data-reading-content]');
        setReady(!!content);
        const next = Array.from(content?.querySelectorAll<HTMLElement>(headingsSelector) ?? [], element => {
          const clone = element.cloneNode(true) as HTMLElement;
          clone.querySelectorAll(controls).forEach(control => control.remove());
          return { element, text: clone.textContent.trim(), level: Number(element.tagName.slice(1)) };
        }).filter(heading => heading.text);
        for (const element of root.querySelectorAll<HTMLElement>(sectionSelector)) {
          next.push({ element, text: element.textContent.trim(), level: 0 });
        }
        if (next.length !== headings.length || next.some((h, i) => h.element !== headings[i].element || h.text !== headings[i].text || h.level !== headings[i].level)) {
          headings = next;
          setHeadings(next);
        }
        listDirty = false;
        geometryDirty = true;
      }
      if (geometryDirty) {
        tops = headings.map(({ element }) => element.getBoundingClientRect().top + window.scrollY);
        geometryDirty = false;
      }
      if (jump.current && jump.current.element.isConnected && Math.abs(jump.current.scrollY - window.scrollY) < 1) return;
      jump.current = null;
      const threshold = window.scrollY + 85;
      let index = 0;
      while (index + 1 < tops.length && tops[index + 1] <= threshold) index++;
      if (window.scrollY > 0 && window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) index = headings.length - 1;
      setActive(headings[index]?.element ?? null);
    }
    function queue() { if (!frame && media.matches) frame = requestAnimationFrame(update); }
    function measure() { geometryDirty = true; queue(); }
    function collect() { listDirty = true; queue(); }
    const labels = headingsSelector + ',' + sectionSelector;
    const relevant = labels + ',[data-reading-content]';
    const mutations = new MutationObserver(records => {
      if (records.some(record => {
        const parent = record.target instanceof Element ? record.target : record.target.parentElement;
        return parent?.closest(labels) || [...record.addedNodes, ...record.removedNodes].some(node =>
          node instanceof Element && (node.matches(relevant) || node.querySelector(relevant)));
      })) collect();
      else measure();
    });
    mutations.observe(root, { childList: true, characterData: true, subtree: true });
    const resize = new ResizeObserver(measure);
    resize.observe(root);
    root.addEventListener('load', measure, true);
    window.addEventListener('scroll', queue, { passive: true });
    window.addEventListener('resize', measure);
    media.addEventListener('change', collect);
    collect();
    return () => {
      cancelAnimationFrame(frame); mutations.disconnect(); resize.disconnect();
      root.removeEventListener('load', measure, true);
      window.removeEventListener('scroll', queue); window.removeEventListener('resize', measure);
      media.removeEventListener('change', collect);
    };
  }, []);

  useEffect(() => {
    if (!expanded) return;
    const list = outline.current;
    const button = list?.querySelector('[aria-current="location"]');
    if (!list || !button || list.scrollHeight <= list.clientHeight) return;
    const bounds = list.getBoundingClientRect(), selected = button.getBoundingClientRect();
    if (selected.top < bounds.top) list.scrollTop += selected.top - bounds.top;
    else if (selected.bottom > bounds.bottom) list.scrollTop += selected.bottom - bounds.bottom;
  }, [active, expanded]);

  const baseLevel = headings.reduce((level, h) => h.level ? Math.min(level, h.level) : level, 6);
  return <div className="reading-layout" data-outline={expanded && headings.length > 0 || undefined}>
    <div className="reading-body" ref={body}>{children}</div>
    <aside className="reading-rail" aria-label={t('Herramientas de lectura')}>
      {headings.length > 0 && <button className="reading-outline-toggle" type="button"
        aria-label={toggleLabel} title={toggleLabel} aria-expanded={expanded}
        aria-controls={outlineId} onClick={() => setExpanded(value => !value)}>
        {expanded && t('En esta página')}
        <ToggleIcon size={16} aria-hidden="true" />
      </button>}
      {headings.length > 0 && <nav id={outlineId} hidden={!expanded} aria-label={t('En esta página')}>
        <ul ref={outline}>{headings.map(({ element, text, level }, i) => <li key={element.dataset.readingSection || element.dataset.sectionId || i}>
          <button type="button" aria-current={element === active ? 'location' : undefined} style={{ paddingInlineStart: 12 + (level ? Math.min(level - baseLevel, 3) * 9 : 0) }}
            onClick={event => {
              const sectionId = element.dataset.readingSection;
              if (sectionId) revealReadingSection(sectionId);
              element.scrollIntoView({ block: 'start', behavior: 'instant' });
              if (!event.detail && !element.isContentEditable) {
                if (!sectionId) element.tabIndex = -1;
                element.focus({ preventScroll: true });
              }
              jump.current = { element, scrollY: window.scrollY };
              setActive(element);
            }}>{text}</button>
        </li>)}</ul>
      </nav>}
      {ready && <ReadingCopyButton page text={() => pageText(body.current!.querySelector<HTMLElement>('[data-reading-content]')!, title)} />}
    </aside>
  </div>;
}
