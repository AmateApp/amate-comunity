'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

export type PreviewTarget = {
  documentId: string; blockId: string; applicationId: string | null; versionId: string | null;
  draftId?: string; title: string; files?: number; token: string; paused?: boolean; focus?: boolean;
};
export type PreviewPhase = 'selected' | 'saved' | 'loading' | 'compiled' | 'opened' | 'ready' | 'failed' | 'unavailable' | 'stopped';
type Session = { target: PreviewTarget; phase: PreviewPhase };
type SavedTarget = Pick<PreviewTarget, 'applicationId' | 'title' | 'versionId'> & { draftId: string };
type Preview = {
  session: Session | null;
  follow(target: PreviewTarget, fromMember?: boolean): void;
  reviewed(token: string, source: SavedTarget): void;
  report(token: string, phase: PreviewPhase): void;
  clear(): void;
  allowFollowing(): void;
  generating: boolean;
  setGenerating(value: boolean): void;
};
const PreviewContext = createContext<Preview | null>(null);
export const useApplicationPreview = () => useContext(PreviewContext);

export function ApplicationPreviewProvider({ documentId, children }: { documentId?: string; children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [generating, setGenerating] = useState(false);
  const selectedBlock = useRef<string | null>(null);
  const accepting = useRef(true);
  const page = useRef(documentId);
  const pending = useRef<PreviewTarget | null>(null);
  useEffect(() => {
    page.current = documentId; selectedBlock.current = null; accepting.current = true; setGenerating(false);
    const target = pending.current;
    if (documentId) pending.current = null;
    setSession(target && target.documentId === documentId ? { target, phase: 'saved' } : null);
  }, [documentId]);
  const follow = useCallback((target: PreviewTarget, fromMember = false) => {
    if (fromMember) { accepting.current = true; selectedBlock.current = target.blockId; }
    if (!accepting.current || (selectedBlock.current && selectedBlock.current !== target.blockId)) return;
    if (target.documentId !== page.current) {
      if (fromMember) pending.current = target;
      return;
    }
    setSession(previous => {
      if (previous?.target.token === target.token) return previous;
      if (!fromMember && previous?.target.blockId === target.blockId && previous.target.applicationId === target.applicationId) {
        if (previous.phase === 'stopped') return { target: { ...target, paused: true }, phase: 'stopped' };
        if (target.draftId && target.draftId === previous.target.draftId && target.versionId === previous.target.versionId) return previous;
      }
      return { target, phase: target.files ? 'saved' : 'selected' };
    });
  }, []);
  const reviewed = useCallback((token: string, source: SavedTarget) => {
    setSession(current => current?.target.token === token && (current.target.applicationId !== source.applicationId ||
      current.target.draftId !== source.draftId || current.target.title !== source.title || current.target.versionId !== source.versionId)
      ? { ...current, target: { ...current.target, ...source } } : current);
  }, []);
  const report = useCallback((token: string, phase: PreviewPhase) => {
    setSession(previous => {
      if (previous?.target.token !== token || previous.phase === phase) return previous;
      return phase === 'stopped' ? { target: { ...previous.target, paused: true }, phase } : { ...previous, phase };
    });
  }, []);
  const clear = useCallback(() => { accepting.current = false; pending.current = null; setGenerating(false); setSession(null); }, []);
  const allowFollowing = useCallback(() => { accepting.current = true; selectedBlock.current = null; }, []);
  const value = useMemo(() => ({ session: session?.target.documentId === documentId ? session : null, follow, reviewed, report, clear, generating, setGenerating, allowFollowing }), [session, documentId, follow, reviewed, report, clear, generating, allowFollowing]);
  return <PreviewContext.Provider value={value}>{children}</PreviewContext.Provider>;
}

export function showApplicationBlock(blockId: string, focus = false) {
  const region = document.querySelector<HTMLElement>('.workspace-main [data-block-id="' + CSS.escape(blockId) + '"] .amate-application');
  if (!region) return;
  region.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  if (focus) region.focus({ preventScroll: true });
}
