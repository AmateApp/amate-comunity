'use client';

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { LayoutGrid, MoreHorizontal } from 'lucide-react';
import * as Menu from '@radix-ui/react-dropdown-menu';
import type { AppRef } from '@amate/editor/application';
import type { ApplicationRuntime } from '@/lib/applications/config';
import { useT } from '@/i18n/client';
import { Button } from '../ui/button';
import { openApplication } from '../editor/applications/instance';
import { ApplicationSurface, InlineApplicationStatus } from '../editor/applications/application-surface';
import type { Admission } from '../editor/applications/slots';
import '../editor/applications/application.css';

export function PublicApplication({ reference, runtime, workspaceId, documentId }: {
  reference: AppRef; runtime: ApplicationRuntime | null; workspaceId: string; documentId: string;
}) {
  const t = useT(), container = useRef<HTMLDivElement>(null);
  const [run, setRun] = useState(1), [phase, setPhase] = useState<Admission | 'ready' | 'failed'>('deferred');
  const [error, setError] = useState('');
  const { applicationId, versionId, title, height } = reference;
  useEffect(() => {
    if (!run || !container.current || !runtime || !applicationId) return;
    return openApplication(container.current, { runtime, documentId, applicationId, versionId, title, height, consent: false,
      publicSourceUrl: `/help/${workspaceId}/docs/${documentId}/apps/${versionId ?? applicationId}` }, {
      scheduled: setPhase, ready: () => setPhase('ready'), compiled: () => {},
      error: message => { setError(message); setPhase('failed'); },
    });
  }, [run, runtime, applicationId, versionId, title, height, workspaceId, documentId]);
  function start() { setError(''); setPhase('deferred'); setRun(value => value + 1); }
  const available = !!runtime && !!applicationId;
  return <ApplicationSurface inline label={title}>{expand => <>
    <header className="application-header"><LayoutGrid size={17} aria-hidden="true"/><strong>{title}</strong><span className="application-spacer"/>{expand}
      {!!run && available && phase !== 'failed' && <Menu.Root modal={false}><Menu.Trigger className="application-icon" aria-label={t('Más opciones')} title={t('Más opciones')}><MoreHorizontal size={17}/></Menu.Trigger>
        <Menu.Content className="dropdown-content application-menu" align="end"><Menu.Item className="dropdown-item" onSelect={start}>{t('Reiniciar aplicación')}</Menu.Item>
          <Menu.Item className="dropdown-item" onSelect={() => setRun(0)}>{t('Detener aplicación')}</Menu.Item></Menu.Content></Menu.Root>}
    </header>
    <div className="application-preview" style={{ '--application-height': height + 'px' } as CSSProperties}>
      <div className="application-result" ref={container}/>
      {!available ? <p className="application-inline-status" role="status">{t('El entorno de aplicaciones no está disponible.')}</p> :
        !run ? <div className="application-standby"><Button size="sm" variant="outline" onClick={start}>{t('Reanudar aplicación')}</Button></div> :
        (phase === 'queued' || phase === 'loading') && <InlineApplicationStatus queued={phase === 'queued'}/>}
      {phase === 'failed' && <div className="application-notice" role="alert"><div><strong>{t('Necesita un ajuste.')}</strong>
        <details><summary>{t('Detalles técnicos')}</summary>{t(error)}</details><Button size="sm" variant="outline" onClick={start}>{t('Reintentar')}</Button></div></div>}
    </div>
  </>}</ApplicationSurface>;
}
