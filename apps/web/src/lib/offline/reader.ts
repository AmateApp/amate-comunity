import { appName } from '../app-name';
import { changeDownloads, clearOfflineAccount, inventory, readHtml, OFFLINE_LIMIT } from './storage.js';
import type { OfflineAccount, OfflineCollection, OfflineInventory } from './types';

const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const words: Record<string, string> = {
  'Descargas': 'Downloads', 'EN ESTE NAVEGADOR': 'ON THIS BROWSER', 'Sin conexión': 'Offline', 'Con conexión': 'Online',
  'Volver al espacio': 'Back to workspace', 'Cambiar tema': 'Change theme', 'Eliminar descargas': 'Remove downloads',
  'Buscar en las descargas': 'Search downloads', 'Cargando descargas…': 'Loading downloads…', 'Eliminar': 'Remove',
  'Eliminar descarga de': 'Remove download of', 'Carpeta vacía.': 'Empty folder.', 'Sin resultados.': 'No results.',
  'Todavía no hay descargas en este navegador.': 'There are no downloads in this browser yet.',
  'Con internet, abre el menú de una página o carpeta y elige «Descargar sin conexión».': 'While online, open a page or folder menu and choose “Download for offline reading”.',
  'Este documento no está descargado en este navegador.': 'This document has not been downloaded in this browser.',
  'No se pudo abrir esta descarga. Vuelve a descargarla cuando tengas conexión.': 'This download could not be opened. Download it again when you are online.',
  'Imagen no descargada': 'Image not downloaded', 'Solo lectura · copia descargada': 'Read only · downloaded copy',
  'Actualiza la descarga desde el menú de la página o carpeta cuando tengas conexión.': 'Update the download from the page or folder menu while online.',
  'Las descargas se eliminan al cerrar sesión. Puedes borrarlas aquí sin eliminar los documentos del espacio.': 'Signing out removes downloads. Removing them here does not delete the workspace documents.',
  'páginas': 'pages', 'descargado': 'downloaded', 'imágenes no disponibles': 'unavailable images', 'de': 'of',
};
let state: OfflineInventory = { account: null, collections: [], pages: [], assets: [], bytes: 0 };
let locale: 'es' | 'en' = 'es';
let generation = 0;
let urls: string[] = [];
const t = (key: string) => locale === 'en' ? words[key] ?? key : key;
const size = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const date = (value: string) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
function text(tag: string, value: string, className?: string) { const node = document.createElement(tag); node.textContent = value; if (className) node.className = className; return node; }
function button(label: string, action: () => void, className?: string) { const node = text('button', label, className) as HTMLButtonElement; node.type = 'button'; node.addEventListener('click', action); return node; }
function revoke() { for (const url of urls) URL.revokeObjectURL(url); urls = []; }
function message(value: string) { element('message').textContent = value; }
function connection() { element('connection').textContent = t(navigator.onLine ? 'Con conexión' : 'Sin conexión'); element('back').hidden = !navigator.onLine; }
function translate() {
  document.documentElement.lang = locale;
  for (const [id, key] of Object.entries({ 'library-title': 'Descargas', eyebrow: 'EN ESTE NAVEGADOR', back: 'Volver al espacio', clear: 'Eliminar descargas', 'search-label': 'Buscar en las descargas' })) element(id).textContent = t(key);
  element<HTMLInputElement>('search').placeholder = t('Buscar en las descargas');
  element('theme').setAttribute('aria-label', t('Cambiar tema'));
  element('to-library').textContent = `← ${t('Descargas')}`;
  element('storage-help').textContent = t('Las descargas se eliminan al cerrar sesión. Puedes borrarlas aquí sin eliminar los documentos del espacio.');
  connection();
}

// Earlier downloads saved the resolved Amate defaults even for unbranded workspaces.
const previousDefaults = {
  light: { primary: '#E7A306', secondary: '#FDF8EF', accent: '#805600', background: '#FDF8EF', surface: '#FFFFFF' },
  dark: { primary: '#E7A306', secondary: '#211F1B', accent: '#E7A306', background: '#211F1B', surface: '#2E2A25' },
};
function applyPalette(collection?: OfflineCollection) {
  const saved = collection?.palettes;
  const previousAmate = saved && (['light', 'dark'] as const).every(mode =>
    Object.entries(previousDefaults[mode]).every(([key, value]) => saved[mode][key] === value));
  const palettes = previousAmate ? undefined : saved;
  document.documentElement.toggleAttribute('data-collection-palette', Boolean(palettes));
  const mapping: Record<string, string> = { bg: 'background', text: 'foreground', surface: 'surface', 'surface-text': 'surfaceText', primary: 'primary', 'primary-text': 'primaryText', link: 'link' };
  for (const [name, key] of Object.entries(mapping)) {
    const light = palettes?.light[key], dark = palettes?.dark[key];
    if (light && dark && /^#[0-9a-f]{6}$/i.test(light) && /^#[0-9a-f]{6}$/i.test(dark)) document.documentElement.style.setProperty(`--${name}`, `light-dark(${light},${dark})`);
    else document.documentElement.style.removeProperty(`--${name}`);
  }
}

function library(updateUrl = false) {
  generation++; revoke(); applyPalette();
  element('document-body').replaceChildren(); element('reader').hidden = true; element('library').hidden = false;
  document.querySelector('.amate-wordmark')?.setAttribute('aria-label', appName);
  document.title = `${t('Descargas')} · ${appName}`;
  if (updateUrl) history.pushState(null, '', '/offline.html');
  drawCollections();
}

function drawCollections() {
  const search = element<HTMLInputElement>('search').value.trim().toLocaleLowerCase(locale);
  const host = element('collections'); host.replaceChildren();
  element('clear').hidden = !state.collections.length;
  element('search').hidden = !state.collections.length;
  element('summary').textContent = `${state.pages.length} ${t('páginas')} · ${size(state.bytes)} ${t('de')} ${size(OFFLINE_LIMIT)}`;
  for (const collection of [...state.collections].sort((a, b) => b.downloadedAt.localeCompare(a.downloadedAt))) {
    const matching = collection.nodes.filter(node => node.title.toLocaleLowerCase(locale).includes(search));
    const collectionMatches = `${collection.title} ${collection.workspaceName}`.toLocaleLowerCase(locale).includes(search);
    if (search && !matching.length && !collectionMatches) continue;
    const card = text('section', '', 'collection');
    const heading = text('div', '', 'collection-heading'); const copy = text('div', '');
    copy.append(text('h2', `${collection.kind === 'folder' ? '▸ ' : ''}${collection.title}`), text('p', `${collection.workspaceName} · ${collection.pageIds.length} ${t('páginas')}`, 'muted'), text('p', `${t('descargado')} ${date(collection.downloadedAt)}`, 'muted'));
    if (collection.missingImages) copy.append(text('p', `${collection.missingImages} ${t('imágenes no disponibles')}`, 'muted'));
    const remove = button(t('Eliminar'), () => { if (state.account) void changeDownloads(state.account, { remove: collection.id }).then(() => refresh(false)).catch(cause => message(cause.message)); }, 'remove');
    remove.setAttribute('aria-label', `${t('Eliminar descarga de')} ${collection.title}`); heading.append(copy, remove); card.append(heading);
    const list = text('ul', '', 'pages');
    const nodes = new Map(collection.nodes.map(node => [node.id, node]));
    for (const node of collection.nodes) {
      if (node.id === collection.id && node.kind === 'folder' || search && !node.title.toLocaleLowerCase(locale).includes(search) && !collectionMatches) continue;
      let depth = 0; let parent = node.parentId; const seen = new Set<string>();
      while (parent && parent !== collection.id && nodes.has(parent) && !seen.has(parent)) { seen.add(parent); depth++; parent = nodes.get(parent)!.parentId; }
      const item = text('li', ''); item.style.paddingLeft = `${Math.min(depth, 12) * 14}px`;
      if (node.kind === 'folder') item.append(text('div', `▸ ${node.title}`, 'folder-label'));
      else item.append(button(`▤ ${node.title}`, () => { void showPage(node.id, true); }));
      list.append(item);
    }
    if (!collection.pageIds.length) list.append(text('li', t('Carpeta vacía.'), 'muted'));
    card.append(list); host.append(card);
  }
  if (!host.children.length) host.append(text('p', t(state.collections.length ? 'Sin resultados.' : 'Todavía no hay descargas en este navegador.'), 'muted'));
  if (!state.collections.length) host.append(text('p', t('Con internet, abre el menú de una página o carpeta y elige «Descargar sin conexión».'), 'muted'));
}

/** Stored HTML came from the document schema. Also constrain it before inserting it into the reader. */
function safeContent(html: string): DocumentFragment {
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  for (const node of parsed.querySelectorAll('script,style,iframe,object,embed,link,meta,base,form,video,audio,source,svg')) node.remove();
  for (const node of parsed.body.querySelectorAll('*')) {
    for (const attribute of [...node.attributes]) if (/^on/i.test(attribute.name) || ['src', 'srcset', 'formaction', 'action', 'contenteditable', 'autofocus'].includes(attribute.name)) node.removeAttribute(attribute.name);
    if (node instanceof HTMLInputElement) { node.disabled = true; node.type = 'checkbox'; }
    if (node instanceof HTMLAnchorElement) {
      const href = node.getAttribute('href') ?? '';
      if (!/^(?:https?:\/\/|mailto:|\/(?!\/)|#)/i.test(href)) node.removeAttribute('href');
      node.rel = 'noopener noreferrer';
    }
  }
  const fragment = document.createDocumentFragment(); fragment.append(...parsed.body.childNodes); return fragment;
}

async function showPage(id: string, updateUrl = false) {
  const token = ++generation; revoke(); message('');
  const page = state.pages.find(item => item.id === id);
  if (!page || !state.account) { library(); message(t('Este documento no está descargado en este navegador.')); return; }
  const root = state.collections.filter(item => item.pageIds.includes(id)).sort((a, b) => b.downloadedAt.localeCompare(a.downloadedAt))[0];
  try {
    const html = await readHtml(page);
    if (token !== generation) return;
    const fragment = safeContent(html);
    for (const image of fragment.querySelectorAll<HTMLImageElement>('img')) {
      const asset = state.assets.find(item => item.url === image.dataset.offlineAsset);
      if (asset) { const url = URL.createObjectURL(new Blob([asset.body], { type: asset.contentType })); urls.push(url); image.src = url; }
      else image.replaceWith(text('span', `${t('Imagen no descargada')}${image.alt ? `: ${image.alt}` : ''}`, 'missing-image'));
    }
    for (const table of fragment.querySelectorAll('table')) { const wrapper = text('div', '', 'table-scroll'); table.replaceWith(wrapper); wrapper.append(table); }
    applyPalette(root); element('document-body').replaceChildren(fragment);
    element('document-title').textContent = page.title;
    element('document-meta').textContent = `${root?.workspaceName ?? ''} · ${t('Solo lectura · copia descargada')}`;
    element('document-note').textContent = `${root ? date(root.downloadedAt) + '. ' : ''}${t('Actualiza la descarga desde el menú de la página o carpeta cuando tengas conexión.')}`;
    element('library').hidden = true; element('reader').hidden = false;
    document.title = `${page.title} · ${appName}`;
    if (updateUrl) history.pushState(null, '', `/offline.html?document=${encodeURIComponent(id)}`);
    element('document-title').focus(); window.scrollTo(0, 0);
  } catch { if (token === generation) { library(); message(t('No se pudo abrir esta descarga. Vuelve a descargarla cuando tengas conexión.')); } }
}

async function onlineAccess(account: OfflineAccount) {
  if (!navigator.onLine) return;
  const response = await fetch('/api/auth/get-session', { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(5000) });
  if (!response.ok && ![401, 403].includes(response.status)) return;
  const session = response.ok ? await response.json() : null;
  if (session?.user?.id !== account.userId) { await clearOfflineAccount(account.userId); return; }
  const spaces = [...new Set(state.collections.map(root => root.workspaceId))];
  for (const id of spaces) {
    const tree = await fetch(`/api/documents?workspaceId=${encodeURIComponent(id)}`, { cache: 'no-store', signal: AbortSignal.timeout(5000) });
    if (tree.ok || [403, 404].includes(tree.status)) {
      const nodes: { id: string; role: string }[] = tree.ok ? await tree.json() : [];
      await changeDownloads(account, { workspace: { id, readableIds: nodes.filter(node => ['admin', 'editor', 'reader'].includes(node.role)).map(node => node.id) } });
    }
  }
}

async function refresh(validate = true, hidePrevious = false) {
  const token = ++generation;
  if (hidePrevious) { revoke(); element('document-body').replaceChildren(); element('document-title').textContent = ''; element('reader').hidden = true; element('library').hidden = false; }
  try {
    state = await inventory();
    if (token !== generation) return;
    if (validate && state.account) {
      try { await onlineAccess(state.account); } catch { /* Network failures still allow reading the saved copy. */ }
      state = await inventory();
    }
    if (token !== generation) return;
    locale = state.account?.locale ?? (navigator.language.startsWith('en') ? 'en' : 'es'); translate();
    const selected = new URL(location.href).searchParams.get('document');
    if (selected) await showPage(selected); else library();
  } catch { element('summary').textContent = t('No se pudo abrir esta descarga. Vuelve a descargarla cuando tengas conexión.'); }
}

function theme() {
  let preference: string | null = null;
  try { preference = localStorage.getItem('amate-theme'); } catch { /* Use the system preference when storage is disabled. */ }
  if (preference === 'light' || preference === 'dark') document.documentElement.dataset.theme = preference;
  else delete document.documentElement.dataset.theme;
}
theme();
element('theme').addEventListener('click', () => {
  const preference = document.documentElement.dataset.theme;
  const next = preference === 'dark' || !preference && matchMedia('(prefers-color-scheme:dark)').matches ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('amate-theme', next); } catch { /* The choice still applies to the current tab. */ }
});
element('search').addEventListener('input', drawCollections);
element('to-library').addEventListener('click', () => { message(''); library(true); });
element('clear').addEventListener('click', () => { if (state.account) void changeDownloads(state.account, { clear: true }).then(() => { history.replaceState(null, '', '/offline.html'); return refresh(false); }).catch(cause => message(cause.message)); });
element('document-body').addEventListener('click', event => {
  const anchor = (event.target as Element).closest('a'); if (!anchor) return;
  const url = new URL(anchor.href, location.href);
  const title = anchor.dataset.offlineTitle;
  const current = state.pages.find(page => page.id === new URL(location.href).searchParams.get('document'));
  const id = title ? state.pages.find(page => page.workspaceId === current?.workspaceId && page.title.toLocaleLowerCase(locale) === title.toLocaleLowerCase(locale))?.id : url.origin === location.origin && url.pathname === '/app' ? url.searchParams.get('document') : null;
  if (title || id) { event.preventDefault(); if (id) void showPage(id, true); else element('document-note').textContent = t('Este documento no está descargado en este navegador.'); }
});
window.addEventListener('popstate', () => { void refresh(false); });
window.addEventListener('online', () => { connection(); void refresh(); });
window.addEventListener('offline', connection);
window.addEventListener('pagehide', revoke);
if (typeof BroadcastChannel !== 'undefined') { const channel = new BroadcastChannel('amate-offline'); channel.onmessage = () => { void refresh(false, true); }; }
void refresh();
