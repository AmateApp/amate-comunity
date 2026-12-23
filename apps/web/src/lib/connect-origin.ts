// Only a canonical hostname or private LAN address can appear in the suggested shell command.
export function validConnectOrigin(provider: string, origin: string) {
  if (!['lan', 'tailscale', 'cloudflare', 'proxy'].includes(provider)) return false;
  if (!origin.startsWith('https://') || origin.length > 261) return false;
  const host = origin.slice(8);
  if (provider === 'lan') {
    return /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(host) &&
      host.split('.').length === 4 && host.split('.').every(part => /^(0|[1-9][0-9]{0,2})$/.test(part) && Number(part) <= 255);
  }
  if (!host.includes('.') || host.endsWith('.localhost') || !/[a-z]$/.test(host)) return false;
  if (!host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return false;
  if (!URL.canParse(origin) || new URL(origin).origin !== origin) return false;
  return provider !== 'tailscale' || /^[^.]+\.[^.]+\.ts\.net$/.test(host);
}
