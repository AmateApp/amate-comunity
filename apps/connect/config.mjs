import { isIP } from 'node:net';

// A single HTTPS identity for discovery, consent, the token audience and the socket.
// Never derive this value from a request header or a tunnel's login identity.
export function connectHost(provider, origin) {
  if (provider === 'lan') {
    const ip = typeof origin === 'string' && origin.startsWith('https://') ? origin.slice(8) : '';
    if (isIP(ip) !== 4 || !/^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(ip))
      throw new Error('LAN requires https:// followed by the private IPv4 address of the server, with no port or path.');
    return ip;
  }
  if (!['tailscale', 'cloudflare', 'proxy'].includes(provider)) {
    throw new Error('Set PROVIDER to lan, tailscale, cloudflare or proxy.');
  }
  const url = URL.parse(origin);
  if (!url || url.protocol !== 'https:' || url.origin !== origin || url.port ||
      url.hostname.length > 253 || !url.hostname.includes('.') || isIP(url.hostname) ||
      url.hostname.endsWith('.localhost') ||
      !url.hostname.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    throw new Error('Set ORIGIN to an exact HTTPS origin such as https://docs.example.org');
  }
  if (provider === 'tailscale' && !/^[^.]+\.[^.]+\.ts\.net$/.test(url.hostname)) {
    throw new Error('Use the DNS name of the node, such as https://amate.example.ts.net');
  }
  return url.hostname;
}

if (import.meta.main) {
  try {
    console.log(connectHost(process.env.PROVIDER, process.env.ORIGIN));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
