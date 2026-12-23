import { DOMSerializer } from '@tiptap/pm/model';
import { decodeSkillText, type SkillFormat, AGENT_BLOCK_LANGUAGE, documentSchema, parseMarkdown } from '@amate/editor';
import katex from 'katex';
import { brandPalette, hasBrandColors } from '@/lib/workspace-branding';
import { imageFormat, MAX_IMAGE_BYTES } from '@/lib/image-policy';
import { renderMermaid } from '@/components/editor/mermaid-renderer';
import { request, type DocumentDetail, type DocumentSummary, type Workspace } from '@/components/workspace/types';
import { changeDownloads, compressHtml, OFFLINE_LIMIT } from './storage';
import type { OfflineAccount, OfflineAsset, OfflineCollection, OfflinePage } from './types';
import { downloadNodes } from './policy';

export async function prepareOfflineReader() {
  if (!('serviceWorker' in navigator) || !('indexedDB' in window) || !window.isSecureContext) throw new Error('Este navegador no admite descargas sin conexión.');
  await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const channel = new MessageChannel();
  try {
    await Promise.race([(async () => {
      const registration = await navigator.serviceWorker.ready;
      await new Promise<void>((resolve, reject) => {
        channel.port1.onmessage = event => event.data === 'ready' ? resolve() : reject(new Error('No se pudo preparar la lectura sin conexión. Inténtalo de nuevo.'));
        registration.active!.postMessage({ type: 'prepare-offline' }, [channel.port2]);
      });
    })(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('No se pudo preparar la lectura sin conexión. Inténtalo de nuevo.')), 15000); })]);
  } finally { clearTimeout(timer); channel.port1.close(); channel.port2.close(); }
}

async function optimizedImage(blob: Blob, signal: AbortSignal): Promise<Blob> {
  // Already compressed small images and animated GIFs do not benefit from another encoding.
  if (blob.size < 48 * 1024 || blob.type === 'image/gif') return blob;
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image(); image.src = url; await image.decode(); signal.throwIfAborted();
    const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.round(image.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d'); if (!context) return blob;
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    let encoded = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', .78));
    if (blob.type === 'image/jpeg' && (!encoded || encoded.type !== 'image/webp' || encoded.size >= blob.size)) {
      const jpeg = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', .78));
      if (jpeg && (!encoded || jpeg.size < encoded.size)) encoded = jpeg;
    }
    canvas.width = canvas.height = 0;
    return encoded && encoded.size < blob.size ? encoded : blob;
  } catch { signal.throwIfAborted(); return blob; }
  finally { URL.revokeObjectURL(url); }
}

async function fetchImage(url: string, userId: string, signal: AbortSignal): Promise<OfflineAsset> {
  const parsed = new URL(url, location.origin);
  if (parsed.origin !== location.origin && parsed.protocol !== 'https:') throw new Error('Invalid image');
  const response = await fetch(parsed.href, { signal, credentials: parsed.origin === location.origin ? 'same-origin' : 'omit', referrerPolicy: 'no-referrer' });
  if (!response.ok || Number(response.headers.get('content-length')) > MAX_IMAGE_BYTES) throw new Error('Image unavailable');
  // Read with a hard cap even when the server omits Content-Length.
  const reader = response.body?.getReader(); if (!reader) throw new Error('Image unavailable');
  const chunks: Uint8Array<ArrayBuffer>[] = []; let length = 0;
  try {
    for (;;) { const { value, done } = await reader.read(); if (done) break; length += value.byteLength; if (length > MAX_IMAGE_BYTES) throw new Error('Image too large'); chunks.push(new Uint8Array(value)); }
  } finally { await reader.cancel().catch(() => {}); }
  const original = new Blob(chunks);
  const format = imageFormat(new Uint8Array(await original.slice(0, 32).arrayBuffer())); if (!format) throw new Error('Invalid image');
  const blob = await optimizedImage(original.slice(0, original.size, format.contentType), signal);
  return { userId, url, body: await blob.arrayBuffer(), contentType: blob.type };
}

async function documentHtml(markdown: string, image: (url: string) => Promise<boolean>, diagram: (source: string) => Promise<string>, signal: AbortSignal, format?: SkillFormat | null) {
  const json = format && format !== 'binary' ? decodeSkillText(markdown,format) : parseMarkdown(markdown);
  json.content = json.content?.filter(node => node.type !== 'codeBlock' || node.attrs?.language !== AGENT_BLOCK_LANGUAGE);
  const node = documentSchema.nodeFromJSON(json);
  const container = document.createElement('div');
  container.append(DOMSerializer.fromSchema(documentSchema).serializeFragment(node.content));
  for (const img of container.querySelectorAll('img')) {
    const url = img.getAttribute('src'); img.removeAttribute('src');
    if (url && await image(url)) img.dataset.offlineAsset = url;
  }
  for (const math of container.querySelectorAll<HTMLElement>('[data-latex]')) {
    math.innerHTML = katex.renderToString(math.dataset.latex ?? '', { output: 'mathml', displayMode: math.dataset.type === 'block-math', throwOnError: false, trust: false, maxExpand: 1000, maxSize: 20 });
  }
  for (const code of container.querySelectorAll<HTMLElement>('pre > code.language-mermaid')) {
    signal.throwIfAborted();
    try { const img = document.createElement('img'); img.dataset.offlineAsset = await diagram(code.textContent ?? ''); img.alt = 'Mermaid'; img.className = 'offline-diagram'; code.parentElement!.replaceWith(img); }
    catch { signal.throwIfAborted(); /* Invalid diagrams keep their readable source. */ }
  }
  // Wiki links are browser decorations in the editor; preserve navigation in the downloaded reader.
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = []; while (walker.nextNode()) textNodes.push(walker.currentNode as Text);
  for (const text of textNodes) {
    if (text.parentElement?.closest('pre,code,a,math')) continue;
    const value = text.textContent ?? ''; const matches = [...value.matchAll(/\[\[([^\]\n]{1,200})\]\]/g)]; if (!matches.length) continue;
    const fragment = document.createDocumentFragment(); let start = 0;
    for (const match of matches) { fragment.append(value.slice(start, match.index)); const a = document.createElement('a'); a.href = '#'; a.dataset.offlineTitle = match[1]; a.textContent = match[1]; fragment.append(a); start = match.index! + match[0].length; }
    fragment.append(value.slice(start)); text.replaceWith(fragment);
  }
  if (new Blob([container.innerHTML]).size > 16 * 1024 * 1024) throw new Error('El documento es demasiado grande para descargarlo.');
  return container.innerHTML;
}

export async function downloadForOffline(options: {
  account: OfflineAccount; workspace: Workspace; target: DocumentSummary; includeImages: boolean; signal: AbortSignal;
  progress: (done: number, total: number) => void;
}): Promise<OfflineCollection> {
  const { account, workspace, target, includeImages, signal, progress } = options;
  await prepareOfflineReader(); signal.throwIfAborted();
  const nodes = await request<DocumentSummary[]>(`/api/documents?workspaceId=${encodeURIComponent(workspace.id)}`, { signal });
  const root = nodes.find(node => node.id === target.id);
  if (!root || !['admin', 'editor', 'reader'].includes(root.role ?? '')) throw new Error('Ya no tienes permiso para descargar este documento.');
  const selected = downloadNodes(nodes, root);
  const readable = selected.filter(node => node.kind === 'page');
  const pages: OfflinePage[] = []; const assets = new Map<string, OfflineAsset>();
  const fetched = new Map<string, Promise<boolean>>(); const diagrams = new Map<string, Promise<string>>();
  let missingImages = 0; let downloadedBytes = 0;
  function checkSize(bytes: number) { downloadedBytes += bytes; if (downloadedBytes > OFFLINE_LIMIT) throw new Error('Las descargas superan 50 MB. Elimina alguna copia o elige una carpeta más pequeña.'); }
  const image = (url: string) => {
    if (!includeImages) { missingImages++; return Promise.resolve(false); }
    let pending = fetched.get(url);
    if (!pending) { pending = fetchImage(url, account.userId, signal).then(asset => { checkSize(asset.body.byteLength); assets.set(url, asset); return true; }).catch(cause => { signal.throwIfAborted(); if (cause instanceof Error && cause.message.includes('50 MB')) throw cause; missingImages++; return false; }); fetched.set(url, pending); }
    return pending;
  };
  const diagram = (source: string) => {
    let pending = diagrams.get(source);
    if (!pending) { pending = renderMermaid(source, 'default').then(svg => { signal.throwIfAborted(); const url = `diagram:${crypto.randomUUID()}`; const body = new TextEncoder().encode(svg).buffer; checkSize(body.byteLength); assets.set(url, { userId: account.userId, url, body, contentType: 'image/svg+xml' }); return url; }); diagrams.set(source, pending); }
    return pending;
  };
  progress(0, readable.length);
  // Sequential pages keep peak memory bounded even for large folders.
  for (const item of readable) {
    signal.throwIfAborted();
    const detail = await request<DocumentDetail>(`/api/documents/${item.id}`, { signal });
    if (!['admin', 'editor', 'reader'].includes(detail.role)) throw new Error('Ya no tienes permiso para descargar este documento.');
    const html = await documentHtml(detail.markdown, image, diagram, signal, detail.skillFormat);
    const compressed = await compressHtml(html); signal.throwIfAborted(); checkSize(compressed.body.byteLength);
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    pages.push({ userId: account.userId, id: item.id, workspaceId: workspace.id, title: detail.title, revision: detail.revision, updatedAt: detail.updatedAt, ...compressed, assets: [...parsed.querySelectorAll<HTMLElement>('[data-offline-asset]')].map(img => img.dataset.offlineAsset!) });
    progress(pages.length, readable.length);
  }
  const collection: OfflineCollection = {
    userId: account.userId, id: root.id, workspaceId: workspace.id, workspaceName: workspace.name, title: root.title, kind: root.kind,
    nodes: selected.map(node => ({ id: node.id, title: node.title, kind: node.kind, parentId: node.id === root.id ? null : node.parentId })),
    pageIds: pages.map(page => page.id), downloadedAt: new Date().toISOString(), missingImages,
    palettes: workspace.branding && hasBrandColors(workspace.branding)
      ? { light: brandPalette(workspace.branding.light, 'light'), dark: brandPalette(workspace.branding.dark, 'dark') }
      : undefined,
  };
  const latest = await request<DocumentSummary[]>(`/api/documents?workspaceId=${encodeURIComponent(workspace.id)}`, { signal });
  const allowed = new Set(latest.filter(node => ['admin', 'editor', 'reader'].includes(node.role ?? '')).map(node => node.id));
  if (!allowed.has(root.id) || pages.some(page => !allowed.has(page.id))) throw new Error('Ya no tienes permiso para descargar este documento.');
  signal.throwIfAborted(); await changeDownloads(account, { collection, pages, assets: [...assets.values()] }, signal);
  void navigator.storage?.persist?.().catch(() => false);
  return collection;
}
