'use client';

import './sharing.css';
import { type RefObject, useId, useRef, useState } from 'react';
import { Popover } from '@base-ui/react/popover';
import { Tabs } from '@base-ui/react/tabs';
import { ArrowLeft, FileText, Folder, Layers, X } from 'lucide-react';
import { useT } from '@/i18n/client';
import { CommunityPublish } from '../publication/community-publish';
import { ShareAccess, type SharingUser } from './share-access';
import type { DocumentSummary, Workspace } from './types';

type ShareProps = {
  node?: DocumentSummary; workspace: Workspace; documents: DocumentSummary[]; user: SharingUser;
  onAccessChange: () => void; onWorkspace: () => void; notify: (message: string) => void;
};

export function ShareDialog({ open, onOpenChange, anchor, showTrigger, fallbackAnchor, ...props }: ShareProps & {
  open: boolean; onOpenChange: (open: boolean) => void; anchor?: HTMLButtonElement | null;
  showTrigger: boolean; fallbackAnchor: RefObject<HTMLElement | null>;
}) {
  const t = useT();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const title = props.node?.scribaMemoryEntry ? t('Ver acceso de «{{title}}»', { title: props.node.title })
    : t(props.node ? props.node.kind === 'folder' ? 'Compartir carpeta' : 'Compartir página' : 'Compartir espacio');
  return <Popover.Root open={open} onOpenChange={onOpenChange} triggerId={showTrigger ? id : undefined}>
    {showTrigger && <Popover.Trigger id={id} ref={trigger} className="button button-outline button-sm share-trigger" aria-label={title} title={title}>
      <span>{t(props.node?.scribaMemoryEntry ? 'Acceso general' : 'Compartir')}</span>
    </Popover.Trigger>}
    <Popover.Portal className="share-portal"><Popover.Positioner anchor={anchor ?? (showTrigger ? trigger : fallbackAnchor)} positionMethod="fixed" align={anchor ? 'start' : 'end'} sideOffset={8} collisionPadding={8} className="share-positioner">
      <Popover.Popup className="share-panel" aria-label={title} finalFocus={() => anchor?.isConnected ? anchor : (trigger.current ?? true)}>
        {open && <ShareContents key={[props.node?.id ?? props.workspace.id, props.node?.role, props.workspace.role].join('/')} {...props} />}
      </Popover.Popup>
    </Popover.Positioner></Popover.Portal>
  </Popover.Root>;
}

function ShareContents({ node, workspace, user, onWorkspace, onAccessChange, notify }: ShareProps) {
  const t = useT();
  const [inviting, setInviting] = useState(false);
  const inviteTrigger = useRef<HTMLButtonElement>(null);
  const admin = !node?.scribaMemoryEntry && workspace.access !== 'shared' && workspace.role === 'admin';
  const Icon = node ? node.kind === 'folder' ? Folder : FileText : Layers;
  const title = node?.title ?? workspace.name;
  function finishInvite() {
    setInviting(false);
    requestAnimationFrame(() => inviteTrigger.current?.focus({ preventScroll: true }));
  }
  return <Tabs.Root defaultValue="share">
    <div className="share-heading">
      <Tabs.List hidden={inviting} className="share-tabs amate-tabs" aria-label={t('Compartir y publicar')}>
        <Tabs.Tab value="share">{t(node?.scribaMemoryEntry ? 'Acceso general' : 'Compartir')}</Tabs.Tab>
        {admin && <Tabs.Tab value="publish">{t('Publicar')}</Tabs.Tab>}
      </Tabs.List>
      {inviting && <button type="button" className="share-back" aria-label={t('Volver a compartir')} onClick={finishInvite}><ArrowLeft size={16} />{t('Invitar')}</button>}
      <span className="share-target" title={title}><Icon size={13} /><span>{title}</span></span>
      <Popover.Close className="icon-button" aria-label={t('Cerrar')}><X size={16} /></Popover.Close>
    </div>
    <Tabs.Panel value="share"><ShareAccess workspace={workspace} node={node} user={user} inviting={inviting} startInvite={() => setInviting(true)}
      finishInvite={finishInvite} inviteTrigger={inviteTrigger} onWorkspace={onWorkspace} onAccessChange={onAccessChange} notify={notify} /></Tabs.Panel>
    {admin && <Tabs.Panel value="publish"><CommunityPublish workspaceId={workspace.id} documentId={node?.id} onChange={onAccessChange} /></Tabs.Panel>}
  </Tabs.Root>;
}
