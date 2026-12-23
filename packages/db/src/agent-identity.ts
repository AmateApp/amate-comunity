import { sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

type Ref = SQL | AnyPgColumn | string;
export const AGENT_FALLBACK_NAME = 'Agente MCP';
export const AGENT_NAME_LIMIT = 80;

/**
 * The name an agent identity goes by: the alias its person chose, else the name the agent declared,
 * else the OAuth client name. Web, MCP and collaboration all resolve it with the same SQL function
 * (migration 0060), so they never disagree and correlated column names can never bind to the wrong table.
 */
export function agentNameSql(clientId: Ref, userId: Ref): SQL<string> {
  return sql<string>`amate_agent_name(${clientId}, ${userId})`;
}
/** Same precedence for the picture; callers still validate it as an https URL before showing it. */
export function agentImageSql(clientId: Ref, userId: Ref): SQL<string | null> {
  return sql<string | null>`amate_agent_image(${clientId}, ${userId})`;
}
/** The OAuth client's own name, used to tell a renamed agent from the app that connected it. */
export function agentAppNameSql(clientId: Ref): SQL<string> {
  return sql<string>`coalesce((select nullif(trim(c.name), '') from oauth_client c where c.client_id = ${clientId}), ${AGENT_FALLBACK_NAME})`;
}

export interface LabelledIdentity { key: string; kind: 'human' | 'agent'; name: string; ownerName?: string | null }
/**
 * Two participants of one workspace must never look alike. When an agent shares its name with another
 * participant (two people's "Muse", or an agent called like a person), it is shown as «Muse de Ana».
 * People keep their names. If the owner's name does not tell them apart either, the label stays as is.
 */
export function disambiguate<T extends LabelledIdentity>(items: T[], others: readonly LabelledIdentity[] = []): T[] {
  const all = new Map<string, LabelledIdentity>();
  for (const item of [...others, ...items]) all.set(item.key, item);
  const counts = new Map<string, number>();
  for (const item of all.values()) counts.set(normalize(item.name), (counts.get(normalize(item.name)) ?? 0) + 1);
  return items.map(item => item.kind === 'agent' && item.ownerName && (counts.get(normalize(item.name)) ?? 0) > 1
    ? { ...item, name: `${item.name} de ${item.ownerName}`.slice(0, 200) } : item);
}
const normalize = (name: string) => name.trim().toLocaleLowerCase('es');
