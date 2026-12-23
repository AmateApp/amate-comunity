import { visitorSite } from '@/lib/publication/site-access';
import { notFound, redirect } from 'next/navigation';
import { ArrowUpRight, BookOpen, Folder } from 'lucide-react';
import { publicHelpCenter, publicNodes } from '@/lib/publication/publication';
import { NavigationBadge } from '@/components/workspace/navigation-badge';
import { getT } from '@/i18n/server';

export async function generateMetadata({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  const center = await publicHelpCenter(workspaceId);
  const result = await visitorSite(workspaceId);
  return { ...(result && { robots: { index: !result.locked && result.site.indexing, follow: !result.locked && result.site.indexing },
    description: !result.locked ? result.site.description : '' }), title: { absolute: center?.name || 'Sitio público' } };
}
export default async function HelpCenter({ params, searchParams }: { searchParams: Promise<{ preview?: string; index?: string }>; params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  const [center, nodes, t] = await Promise.all([publicHelpCenter(workspaceId), publicNodes(workspaceId), getT()]);
  const result = await visitorSite(workspaceId);
  if (result?.locked) return null;
  if (!center) notFound();
  const query = await searchParams;
  const suffix = query.preview === 'visitor' ? '?preview=visitor' : '';
  if (result?.site.home && !query.index && nodes.some(n => n.id === result.site.home))
    redirect(`/help/${workspaceId}/docs/${result.site.home}${suffix}`);
  const ids = new Set(nodes.map((n) => n.id));
  const roots = nodes.filter((n) => !n.parentId || !ids.has(n.parentId));
  return (
    <div className="help-content">
      <p className="help-eyebrow">{t('Sitio público')}</p>
      <h1>{result ? center.name : t('Documentación')}</h1>
      {result?.site.description && <p>{result.site.description}</p>}
      {result?.site.home && nodes.filter(node => node.id === result.site.home).map(node =>
        <a className="button button-default mt-4" key={node.id} href={`/help/${workspaceId}/docs/${node.id}${suffix}`}>{node.title}<ArrowUpRight size={16} /></a>)}
      {roots.length > 0 && (
        <section className="help-guides">
          <h2>{t('Páginas públicas')}</h2>
          {roots.map((n) => (
            <a key={n.id} href={`/help/${workspaceId}/docs/${n.id}${suffix}`}>
              {n.kind === 'folder' ? <Folder size={17} /> : <BookOpen size={17} />}
              <span>{n.title}</span>
              <NavigationBadge label={n.navigationLabel} />
              <ArrowUpRight size={15} />
            </a>
          ))}
        </section>
      )}
    </div>
  );
}
