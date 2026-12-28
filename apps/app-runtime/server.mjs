// This process only serves the fixed bootstrap. Its container has no Amate secrets or database connection.
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { privateRuntimeBase, runtimeHosts } from './origins.mjs';

const brand = new URL('../web/public/brand/', import.meta.url);
const font = file => readFileSync(new URL('fonts/' + file, brand)).toString('base64');
const script = readFileSync(new URL('./bootstrap.js', import.meta.url), 'utf8').replace('__MANROPE_WOFF2__', font('manrope.woff2')).replace('__MONO_WOFF2__', font('jetbrains-mono-400.woff2'));
const styles = readFileSync(new URL('amate-tokens.css', brand), 'utf8') +
  'body{margin:12px;font:400 16px var(--amate-font-sans);color:var(--amate-foreground);background:var(--amate-surface)}' +
  '[data-reduced-motion=true] *,[data-reduced-motion=true] *::before,[data-reduced-motion=true] *::after{animation-duration:.01ms!important;animation-iteration-count:1!important;transition-duration:.01ms!important;scroll-behavior:auto!important}' +
  'pre,code,kbd,samp{font-family:var(--amate-font-mono)}' +
  'input,button,select,textarea{font:inherit}input,button,select{font-weight:500}h1,h2,h3,h4,h5,h6,strong,b{font-weight:600}*{box-sizing:border-box}';
const digest = createHash('sha256').update(script).digest('base64');
const gateway = privateRuntimeBase(process.env);
const origin = gateway ?? process.env.AMATE_APP_ORIGIN;
const hosts = gateway ? [process.env.AMATE_APP_HOSTS] : runtimeHosts(origin, process.env.AMATE_APP_HOSTS, process.env.AMATE_APP_LOCAL);
const valid = hosts.length > 0;
const server = createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; sandbox");
  if (req.url === '/health' && req.method === 'GET') { res.end(valid ? 'ready' : 'disabled'); return; }
  const allowedFetch = gateway
    ? req.headers['sec-fetch-dest'] === 'iframe' && req.headers['sec-fetch-site'] === 'same-origin'
    : req.headers['sec-fetch-site'] === 'cross-site';
  if (!valid || !allowedFetch || req.headers.host !== new URL(origin).host || req.method !== 'GET' || req.headers.cookie || req.headers.authorization) {
    res.writeHead(403).end(); return;
  }
  let url;
  try { url = new URL(req.url, origin); } catch { res.writeHead(400).end(); return; }
  const host = url.searchParams.get('host');
  if (url.pathname !== (gateway ? '/_amate/apps/run' : '/run') || !hosts.includes(host)) { res.writeHead(404).end(); return; }
  res.setHeader('Content-Security-Policy', "sandbox allow-scripts; default-src 'none'; script-src 'sha256-" + digest +
    "' blob:; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; worker-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors " + host);
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), fullscreen=(), display-capture=(), clipboard-read=(), clipboard-write=(), accelerometer=(), gyroscope=(), magnetometer=(), publickey-credentials-get=(), storage-access=()');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>' + styles + '</style></head><body><main id="app"></main><script>' + script + '</script></body></html>');
});
server.listen(Number(process.env.AMATE_APP_PORT ?? 3081), process.env.AMATE_APP_BIND ?? '127.0.0.1');
