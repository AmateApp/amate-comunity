import { allowInternetPublishing } from '../installation-policy';
import { cache } from 'react';
import { headers, cookies } from 'next/headers';
import { SignJWT, jwtVerify } from 'jose';
import { and, eq, sql } from 'drizzle-orm';
import { getDb, communitySites as sites, communityReleases as copies, documents } from '@amate/db';
import { appUrl } from '../app-url';
import { communitySettings } from '../community';
import { validConnectOrigin } from '../connect-origin';
import { AppError } from '../errors';

export function destinations(workspaceId: string) {
  const provider = communitySettings()?.provider;
  if (!provider) return [];
  const origin = new URL(appUrl).origin;
  const targets = [{
    key: provider + '|' + origin, origin, provider, separate: false,
    internet: provider === 'proxy' || provider === 'cloudflare',
  }];
  const host = process.env.AMATE_PUBLISH_HOST;
  const owner = process.env.AMATE_PUBLISH_WORKSPACE;
  if ((!owner || owner === workspaceId) && host && validConnectOrigin('proxy', 'https://' + host) && host !== new URL(origin).hostname)
    targets.push({ key: 'publish|https://' + host, origin: 'https://' + host, provider: 'publish', internet: true, separate: true });
  return targets;
}
export type Destination = ReturnType<typeof destinations>[number];
export function destination(workspaceId: string, key: string) {
  const target = destinations(workspaceId).find(item => item.key === key);
  if (!target) throw new AppError('destination', 'La conexión cambió. Vuelve a revisar el destino.', 409);
  return target;
}

type Site = typeof sites.$inferSelect;
export const cookieName = (id: string) => 'amate-publish-' + id;
function secret() {
  const value = process.env.BETTER_AUTH_SECRET;
  if (!value || value.length < 32) throw new AppError('configuration', 'Falta configurar el servidor.', 503);
  return new TextEncoder().encode(value);
}
export async function visitorPass(site: Site) {
  return new SignJWT({ revision: site.revision }).setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setAudience('amate-publish:' + site.id).setIssuer(site.target).setIssuedAt().setExpirationTime('2h').sign(secret());
}

export async function findSite(workspaceId: string, host: string | null, separate = false) {
  const target = destinations(workspaceId).find(item => item.separate === separate && new URL(item.origin).host === host);
  if (!target || (target.internet && !allowInternetPublishing())) return;
  const [site] = await getDb().select().from(sites).where(and(eq(sites.workspaceId, workspaceId),
    eq(sites.target, target.key), eq(sites.enabled, true),
    sql`exists(select 1 from community_releases r where r.site_id = ${sites.id} and not r.hidden)`));
  if (site) return { site, target };
}

export const visitorSite = cache(async (workspaceId: string) => {
  const h = await headers();
  const result = await findSite(workspaceId, h.get('host'), h.get('x-amate-publish') === 'separate');
  if (!result) return;
  const { site } = result;
  if (!site.passwordHash) return { ...result, locked: false };
  const token = (await cookies()).get(cookieName(site.id))?.value;
  if (token) {
    try {
      const { payload } = await jwtVerify(token, secret(), {
        algorithms: ['HS256'], audience: 'amate-publish:' + site.id, issuer: site.target,
      });
      if (payload.revision === site.revision) return { ...result, locked: false };
    } catch { /* Expired or forged passes show the password prompt. */ }
  }
  return { ...result, locked: true };
});

// Recheck the site's configuration in the same SQL statement as the content.
// Never fall back to a legacy release, even when a new site has no copies.
export async function visitorFilter(workspaceId: string, comments = false) {
  const result = await visitorSite(workspaceId);
  if (!result || result.locked || (comments && !result.site.comments)) return;
  const { site } = result;
  const condition = and(eq(copies.siteId, site.id), eq(copies.hidden, false),
    eq(documents.workspaceId, workspaceId),
    sql`${documents.id} in (select document_id from support_public_tree(${workspaceId}))`,
    sql`exists (select 1 from community_sites s where s.id = ${site.id} and s.enabled and s.revision = ${site.revision})`);
  return { condition, siteId: site.id };
}
export const copiedTitle = sql<string>`case when ${copies.version} = 0 then ${documents.title} else ${copies.title} end`;
export const copiedMarkdown = sql<string>`case when ${copies.version} = 0 then ${documents.searchText} else ${copies.markdown} end`;
export const copiedLabel = sql<typeof documents.$inferSelect.navigationLabel>`case when ${copies.version} = 0 then ${documents.navigationLabel} else ${copies.navigationLabel} end`;
