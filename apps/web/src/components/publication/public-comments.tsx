'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Trans } from 'react-i18next';
import { useT } from '@/i18n/client';
import { authClient } from '@/lib/auth-client';
import { commentAuthPath } from '@/lib/auth-destination';
import { publicCommentMaxLength, type PublicComment, type PublicCommentPage } from '@/lib/publication/public-comment-types';
import { dateLabel, request } from '@/components/workspace/types';
import { Button } from '@/components/ui/button';

export function PublicComments({ workspaceId, documentId, visitor = false }: { workspaceId: string; documentId: string; visitor?: boolean }) {
  const t = useT();
  const { data: session, isPending } = authClient.useSession();
  const registered = !visitor && session?.user.emailVerified ? session.user.id : undefined;
  const endpoint = `/api/help/${workspaceId}/docs/${documentId}/comments`;
  const [page, setPage] = useState<PublicCommentPage>();
  const [body, setBody] = useState('');
  const draftId = useRef<string>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [published, setPublished] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void request<PublicCommentPage>(endpoint, { signal: controller.signal, credentials: visitor ? 'omit' : 'same-origin' }).then(data => {
      if (!controller.signal.aborted) setPage(data);
    }).catch(cause => {
      if (!controller.signal.aborted) setError(cause.message);
    });
    return () => controller.abort();
  }, [endpoint, registered, visitor]);

  async function update(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    setPublished(false);
    try { await action(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : t('No se pudo conectar. Intenta de nuevo.')); }
    finally { setBusy(false); }
  }

  function post(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!body.trim() || busy) return;
    void update(async () => {
      const id = draftId.current ??= crypto.randomUUID();
      const comment = await request<PublicComment>(endpoint, { method: 'POST', body: JSON.stringify({ id, body }) });
      setPage(current => ({
        comments: [comment, ...(current?.comments ?? []).filter(row => row.id !== comment.id)], next: current?.next ?? null,
      }));
      draftId.current = undefined;
      setBody('');
      setPublished(true);
    });
  }

  function remove(id: string) {
    if (!window.confirm(t('¿Eliminar este comentario?'))) return;
    void update(async () => {
      await request(endpoint, { method: 'DELETE', body: JSON.stringify({ id }) });
      setPage(current => current && { ...current, comments: current.comments.filter(comment => comment.id !== id) });
    });
  }

  function loadMore(before: string) {
    void update(async () => {
      const older = await request<PublicCommentPage>(`${endpoint}?before=${encodeURIComponent(before)}`, { credentials: visitor ? 'omit' : 'same-origin' });
      setPage(current => ({ comments: [...(current?.comments ?? []), ...older.comments], next: older.next }));
    });
  }

  return <section id="comentarios" className="public-comments" aria-labelledby="public-comments-title">
    <h2 id="public-comments-title">{t('Comentarios')}</h2>
    {registered ? <form onSubmit={post} className="public-comment-form">
      <label htmlFor="public-comment-body" className="field-label">{t('Escribe un comentario')}</label>
      <textarea id="public-comment-body" className="input public-comment-input" required disabled={busy} maxLength={publicCommentMaxLength} rows={3}
        value={body} onChange={event => { draftId.current = undefined; setBody(event.target.value); }}
        aria-describedby="public-comment-visibility" />
      <p id="public-comment-visibility" className="field-help">{t('Tu nombre y tu comentario serán públicos.')}</p>
      <Button type="submit" disabled={busy || !body.trim() || !page}>{t('Publicar comentario')}</Button>
    </form> : <div className="public-comment-form">
      <p id="public-comment-guest-label" className="field-label">{t('Escribe un comentario')}</p>
      <div className="input public-comment-input" role="group" aria-labelledby="public-comment-guest-label">
        <Trans
          i18nKey="<login>Inicia sesión</login> o <signup>crea una cuenta</signup> para comentar."
          components={{
            login: <Link href={commentAuthPath('sign-in', workspaceId, documentId)} />,
            signup: <Link href={commentAuthPath('sign-up', workspaceId, documentId)} />,
          }}
        />
      </div>
    </div>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {published && <p role="status">{t('Comentario publicado.')}</p>}
    {!page && !error && <p role="status">{t('Cargando comentarios…')}</p>}
    {page?.comments.length === 0 && <p className="field-help">{t('Todavía no hay comentarios.')}</p>}
    {Boolean(page?.comments.length) && <ul className="public-comment-list">{page!.comments.map(comment => (
      <li key={comment.id}>
        <div className="public-comment-meta">
          <strong>{comment.name || t('Usuario de Amate')}</strong>
          <time dateTime={comment.createdAt}>{dateLabel(comment.createdAt)}</time>
          {registered && !isPending && comment.canDelete && <Button size="sm" variant="ghost" disabled={busy}
            onClick={() => remove(comment.id)}>{t('Eliminar comentario')}</Button>}
        </div>
        <p>{comment.body}</p>
      </li>
    ))}</ul>}
    {page?.next && <Button variant="outline" disabled={busy} onClick={() => loadMore(page.next!)}>{t('Ver más comentarios')}</Button>}
  </section>;
}
