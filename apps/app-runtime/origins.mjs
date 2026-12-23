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
