import { visitorSite } from '@/lib/publication/site-access';
import { notFound } from 'next/navigation';
import { ArrowLeft, BookOpen, Folder } from 'lucide-react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { publicDocument, publicNodes } from '@/lib/publication/publication';
import { getT } from '@/i18n/server';
import { appUrl } from '@/lib/app-url';
import { IMAGE_FILE_NAME } from '@/lib/image-policy';
import { GuideNavigation } from '@/components/publication/guide-navigation';
import { PublicApplication } from '@/components/publication/public-application';
import { applicationRuntime } from '@/lib/applications/config';
import { PublicComments } from '@/components/publication/public-comments';
import { NavigationBadge } from '@/components/workspace/navigation-badge';
import { CodeToolbar } from '@/components/editor/code-toolbar';
import { VoicePlayer } from '@/components/editor/voice-player';
import { DocumentMinimap } from '@/components/editor/document-minimap';
import { ReadingLayout } from '@/components/editor/reading-layout';
import { AGENT_BLOCK_LANGUAGE, APP_LANGUAGE, decodeAppRef, VOICE_NOTE_LANGUAGE, decodeVoiceNote, DATABASE_LANGUAGE, decodeDatabase } from '@amate/editor';
import { DatabaseContent } from '@/components/editor/databases/database-node';
import { highlightCode } from '@/lib/code-highlighting';
type Props = { searchParams: Promise<{ preview?: string }>; params: Promise<{ workspaceId: string; documentId: string }> };
export async function generateMetadata({ params }: Props) {
  const { workspaceId, documentId } = await params;
  const result = await visitorSite(workspaceId);
  return { ...(result && { robots: { index: !result.locked && result.site.indexing, follow: !result.locked && result.site.indexing } }), title: { absolute: (await publicDocument(workspaceId, documentId))?.title || 'Sitio público' } };
}
export default async function HelpDocument({ params, searchParams }: Props) {
  const { workspaceId: w, documentId: id } = await params;
  const [doc, nodes, t] = await Promise.all([publicDocument(w, id), publicNodes(w), getT()]);
  const result = await visitorSite(w);
  if (result?.locked) return null;
  const comments = !result || result.site.comments;
  if (!doc) notFound();
  const visitor = (await searchParams).preview === 'visitor';
  const suffix = visitor ? '?preview=visitor' : '';
  const base = `/help/${w}`,
    children = nodes.filter((n) => n.parentId === id);
  const href = (raw?: string) => {
    if (!raw) return undefined;
    if (raw.startsWith('#')) return raw;
    try {
      const u = new URL(raw, appUrl);
      if (!['https:', 'http:'].includes(u.protocol)) return undefined;
      if (u.origin === new URL(appUrl).origin) {
        if (u.pathname !== '/app' || (u.searchParams.get('workspace') && u.searchParams.get('workspace') !== w))
          return undefined;
        const target = nodes.find((n) => n.id === u.searchParams.get('document'));
        return target ? `${base}/docs/${target.id}${suffix}` : undefined;
      }
      return u.href;
    } catch {
      return undefined;
    }
  };
  const runtime = applicationRuntime(new URL(appUrl).origin);
  const publishedIds = new Set(nodes.map(node => node.id));
  const guides = nodes.map(node => ({ ...node, parentId: node.parentId && publishedIds.has(node.parentId) ? node.parentId : null }));
  const content = (
    <div className="help-content help-article" data-reading-page="">
      <a className="help-back" href={result?.site.home ? base + '?index=1' + (visitor ? '&preview=visitor' : '') : base + suffix}>
        <ArrowLeft size={15} />
        {t('Sitio público')}
      </a>
      {doc.navigationLabel && <div className="help-document-label"><NavigationBadge label={doc.navigationLabel} /></div>}
      <h1>{doc.title}</h1>
      {comments && doc.kind === 'page' && <a href="#comentarios" className="help-back">{t('Comentarios')}</a>}
      {doc.kind === 'page' && (
        <article data-reading-content="" data-reading-extent="">
          <Markdown
            remarkPlugins={[remarkGfm]}
            skipHtml
            components={{
              table: ({ children }) => <div className="tableWrapper"><table>{children}</table></div>,
              th: ({ children, style }) => <th style={style}><div className="table-cell-content">{children}</div></th>,
              td: ({ children, style }) => <td style={style}><div className="table-cell-content">{children}</div></td>,
              pre: ({ node, children }) => {
                const code = node?.children[0];
                if (code?.type !== 'element' || code.tagName !== 'code') return <pre>{children}</pre>;
                const classes = code.properties.className;
                const language = Array.isArray(classes) ? classes.find(c => typeof c === 'string' && c.startsWith('language-'))?.toString().slice(9) : '';
                if (language?.toLowerCase() === AGENT_BLOCK_LANGUAGE) return null;
                const source = code.children.map(child => child.type === 'text' ? child.value : '').join('').replace(/\n$/, '');
                if (language === APP_LANGUAGE) {
                  try {
                    const ref = decodeAppRef(source);
                    return ref.applicationId && (ref.versionId || doc.releaseVersion === null)
                      ? <PublicApplication reference={ref} runtime={runtime} workspaceId={w} documentId={id} /> : null;
                  }
                  catch { /* Keep ordinary code fences readable. */ }
                }
                if (language === VOICE_NOTE_LANGUAGE) {
                  try {
                    const note = decodeVoiceNote(source);
                    if (!note.source || !publishedIds.has(note.source.documentId)) return null;
                    return <figure className="voice-note" aria-label={t('Nota de voz')}>
                      <VoicePlayer url={`${base}/docs/${note.source.documentId}/assets/${note.source.assetId}.wav`} />
                      {note.transcript && <details className="voice-note-transcript"><summary>{t('Transcripción')}</summary><p>{note.transcript}</p></details>}
                    </figure>;
                  } catch { /* Historical code samples stay readable. */ }
                }
                if (language === DATABASE_LANGUAGE) {
                  try { return <div className="amate-prose"><DatabaseContent db={decodeDatabase(source)} /></div>; }
                  catch { /* Historical code samples may use the reserved language. */ }
                }
                const { tokens, detected } = highlightCode(source, language);
                return <div className="code-block"><CodeToolbar source={source} language={language} detected={detected} /><pre>{tokens.some(token => token.className) ? <code className={language ? `language-${language}` : undefined}>
                  {tokens.map(({ text, className }, index) => className ? <span className={className} key={index}>{text}</span> : text)}{'\n'}
                </code> : children}</pre></div>;
              },
              a: ({ href: raw, children }) =>
                href(raw) ? (
                  <a href={href(raw)} rel="noreferrer">
                    {children}
                  </a>
                ) : (
                  <span>{children}</span>
                ),
              img: ({ src, alt }) => {
                const prefix = `/api/documents/${id}/images/`;
                if (
                  typeof src !== 'string' ||
                  !src.startsWith(prefix) ||
                  !IMAGE_FILE_NAME.test(src.slice(prefix.length))
                )
                  return <span>{alt}</span>;
                return (
                  <img
                    src={`${base}/docs/${id}/assets/${src.slice(prefix.length)}`}
                    alt={alt ?? ''}
                    loading="lazy"
                  />
                );
              },
            }}
          >
            {doc.markdown}
          </Markdown>
          <DocumentMinimap />
        </article>
      )}
      {children.length > 0 && (
        <nav className="help-guides">
          {children.map((n) => (
            <a key={n.id} href={`${base}/docs/${n.id}${suffix}`}>
              {n.kind === 'folder' ? <Folder size={16} /> : <BookOpen size={16} />}
              <span>{n.title}</span>
              <NavigationBadge label={n.navigationLabel} />
            </a>
          ))}
        </nav>
      )}
      {comments && doc.kind === 'page' && <PublicComments key={id} workspaceId={w} documentId={id} visitor={visitor} />}
    </div>
  );
  return <div className="guide-layout"><GuideNavigation suffix={suffix} guides={guides} base={base} current={id} />
    {doc.kind === 'page' ? <ReadingLayout title={doc.title}>{content}</ReadingLayout> : content}
  </div>;
}
