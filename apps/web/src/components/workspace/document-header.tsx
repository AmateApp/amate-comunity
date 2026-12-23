import { useEffect, useState, type ComponentProps, type RefObject } from "react";
import { CalendarCheck2, History } from "lucide-react";
import { clientLocale, useT } from "@/i18n/client";
import { format } from "@/i18n/messages";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { NavigationBadge } from "./navigation-badge";
import { relativeTime, type DocumentDetail } from "./types";

function DocumentEditTime({ updatedAt, onClick }: { updatedAt: string; onClick: (trigger: HTMLButtonElement) => void }) {
  const t = useT();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const relative = relativeTime(updatedAt, now);
  return <button type="button" className="document-edit-time" onClick={event => onClick(event.currentTarget)} aria-haspopup="dialog" title={t('Información del documento')}>
    <time dateTime={updatedAt}>{relative ? t('Editado {{when}}', { when: relative }) : t('Editado ahora')}</time>
  </button>;
}

export function DocumentInfo({ document, canInspect, onHistory, onTemporal, onClose, restoreFocus }: {
  document: DocumentDetail; canInspect: boolean; onHistory: () => void; onTemporal: () => void; onClose: () => void; restoreFocus: (event: Event) => void;
}) {
  const t = useT();
  const format = new Intl.DateTimeFormat(clientLocale(), { dateStyle: 'long', timeStyle: 'medium' });
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }} title={t('Información del documento')} description={document.title} className="document-info" onCloseAutoFocus={restoreFocus}>
    <dl className="document-facts">
      <dt>{t('Creación')}</dt><dd><time dateTime={document.createdAt}>{format.format(new Date(document.createdAt))}</time></dd>
      <dt>{t('Última edición')}</dt><dd><time dateTime={document.updatedAt}>{format.format(new Date(document.updatedAt))}</time></dd>
      {canInspect && <><dt>{t('Creado por')}</dt><dd>{document.creatorName || t('Autoría no disponible')}</dd></>}
    </dl>
    {canInspect && document.kind === 'page' && <div className="temporal-actions">
      <Button variant="outline" size="sm" onClick={onHistory}><History size={16} />{t('Historial de versiones')}</Button>
      {!document.scribaMemoryEntry && !document.skillFormat && <Button variant="outline" size="sm" onClick={onTemporal}><CalendarCheck2 size={16}/>{t('Vigencia')}</Button>}
    </div>}
  </Dialog>;
}

export function DocumentHeader({ document, canEdit, labelEdit, onChange, onInfo, headerRef }: {
  document: Pick<DocumentDetail, "kind" | "title" | "updatedAt" | "metadataRevision" | "navigationLabel">; canEdit: boolean; labelEdit?: ComponentProps<typeof NavigationBadge>['edit'];
  onChange: (title: string) => void; onInfo?: (trigger: HTMLButtonElement) => void; headerRef: RefObject<HTMLElement | null>;
}) {
  const t = useT();
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? document.title;
  useEffect(() => setDraft(current => current === document.title ? null : current), [document.title]);
  const folder = document.kind === 'folder';
  const defaultTitle = folder ? 'Carpeta sin título' : 'Sin título';
  const placeholder = t(defaultTitle);
  const provisional = document.metadataRevision === 0 &&
    (document.title === format('es', defaultTitle) || document.title === format('en', defaultTitle));
  return <header className="document-heading" ref={headerRef}>
    <div className="document-title-row">
      {document.navigationLabel && <div className="page-icon"><NavigationBadge label={document.navigationLabel} edit={labelEdit} /></div>}
      {canEdit ? <h1 className="document-title-field" aria-label={value || placeholder}>
        <span aria-hidden="true">{(value || placeholder) + ' '}</span>
        <textarea className="document-title" rows={1} autoFocus={!onInfo && provisional}
          onFocus={event => { if (!onInfo && provisional) event.currentTarget.select(); }} aria-label={t(folder ? 'Nombre de la carpeta' : 'Título de la página')}
          placeholder={provisional && draft === '' ? undefined : placeholder} value={value} maxLength={200}
          onPointerDown={event => {
            if (event.button === 0 && provisional && draft === null) setDraft('');
          }}
          onChange={event => setDraft(event.target.value.replace(/[\r\n]+/g, ' '))}
          onBlur={() => {
            if (draft === null) return;
            const next = draft.trim() || (provisional ? document.title : placeholder);
            setDraft(next === document.title ? null : next);
            if (next !== document.title) onChange(next);
          }}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.blur(); }
          }} />
      </h1> : <h1 className="document-title">{document.title}</h1>}
    </div>
    {onInfo && <DocumentEditTime updatedAt={document.updatedAt} onClick={onInfo} />}
  </header>;
}
