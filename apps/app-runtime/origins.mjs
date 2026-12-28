import { getDomain } from 'tldts';

function exactOrigin(value) {
  const url = new URL(value);
  if (url.origin !== value || value.includes('*') || url.hostname.endsWith('.')) throw new Error('Invalid application origin');
  return url;
}

/** Both HTTP services must agree before a browser can open the sandbox. */
export function runtimeHosts(origin, hosts, local) {
  try {
    const runtime = exactOrigin(origin);
    const accepted = hosts.split(',').map(value => exactOrigin(value.trim()));
    const loopback = url => ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    const domain = url => getDomain(url.hostname, { allowPrivateDomains: true });
    for (const editor of accepted) {
      if (editor.hostname === runtime.hostname) return [];
      if (local === '1' && loopback(runtime) && loopback(editor) &&
          [editor, runtime].every(url => ['http:', 'https:'].includes(url.protocol))) continue;
      if (editor.protocol !== 'https:' || runtime.protocol !== 'https:' || !domain(editor) || !domain(runtime) || domain(editor) === domain(runtime)) return [];
    }
    return accepted.map(url => url.origin);
  } catch { return []; }
}

// Only Connect's private HTTPS endpoints may serve the fixed sandbox through the gateway.
// Never reinterpret a misconfigured external runtime as permission to use this route.
export function privateRuntimeBase(env) {
  const { AMATE_APP_HOSTS: host, AMATE_CONNECT_PROVIDER: provider } = env;
  if (env.AMATE_APP_ORIGIN || !host) return null;
  try {
    const url = exactOrigin(host);
    if (url.protocol !== 'https:' || url.port) return null;
    const lan = provider === 'lan' && /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(url.hostname)
      && /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname);
    const tailnet = (provider === 'tailscale' || provider === 'proxy')
      && /^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(url.hostname);
    return lan || tailnet ? host + '/_amate/apps' : null;
  } catch { return null; }
}
