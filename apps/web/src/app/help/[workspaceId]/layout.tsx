import type { Metadata } from 'next';
import { visitorSite } from '@/lib/publication/site-access';
import { SitePassword } from '@/components/publication/site-password';
import { notFound } from 'next/navigation';
import { publicHelpCenter } from '@/lib/publication/publication';
import { WorkspaceBrandStyle, WorkspaceLogo } from '@/components/workspace/workspace-brand';
export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: { absolute: 'Sitio público' },
  description: 'Páginas publicadas de este espacio.',
};
export default async function HelpLayout({ children, params }: { children: React.ReactNode; params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  const result = await visitorSite(workspaceId);
  if (result?.locked) return <SitePassword workspaceId={workspaceId} />;
  const center = await publicHelpCenter(workspaceId);
  if (!center) notFound();
  return <main className="help-center help-workspace">
    <WorkspaceBrandStyle workspaceId={workspaceId} branding={center.branding} published />
    <header className="help-head"><a href={`/help/${workspaceId}`}>{result?.site.logo ? <img src={result.site.logo} width={34} height={34} alt="" /> :
      <WorkspaceLogo workspaceId={workspaceId} name={center.name} branding={center.branding} published />}{center.name}</a></header>
    {children}
  </main>;
}
