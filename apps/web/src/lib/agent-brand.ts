export type AgentBrand = 'claude' | 'codex';

const CLAUDE_HOSTS = ['claude.ai', 'claude.com', 'anthropic.com'];

/**
 * Brands are derived from the OAuth client_id, never from client_name: DCR
 * names are self-declared. A CIMD client_id is an HTTPS URL whose metadata
 * document the authorization server fetched, so its host proves the origin.
 */
export function agentBrand(clientId: string | null | undefined): AgentBrand | null {
  if (!clientId) return null;
  let url: URL;
  try { url = new URL(clientId); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  if (host === 'chatgpt.com' && /^\/oauth\/codex(?:\/[A-Za-z0-9_-]+)?\/client\.json$/.test(url.pathname)) return 'codex';
  return CLAUDE_HOSTS.some(allowed => host === allowed || host.endsWith(`.${allowed}`)) ? 'claude' : null;
}
