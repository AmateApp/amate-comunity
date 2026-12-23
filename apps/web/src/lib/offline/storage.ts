import { appName } from '../app-name';
import type { OfflineAccount, OfflineAsset, OfflineCollection, OfflineInventory, OfflinePage } from './types';

export const OFFLINE_DB = 'amate-offline-v1';
export const OFFLINE_LIMIT = 50 * 1024 * 1024;
const stores = ['meta', 'collections', 'pages', 'assets'] as const;
let opening: Promise<IDBDatabase> | undefined;

function database(): Promise<IDBDatabase> {
  return opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(OFFLINE_DB, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('meta');
      for (const name of ['collections', 'pages', 'assets']) request.result.createObjectStore(name, { keyPath: name === 'assets' ? ['userId', 'url'] : ['userId', 'id'] });
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); opening = undefined; };
      resolve(db);
    };
    request.onerror = () => { opening = undefined; reject(request.error); };
    request.onblocked = () => { opening = undefined; reject(new Error(`Cierra las otras pestañas de ${appName} e inténtalo de nuevo.`)); };
  });
}

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
}
function completed(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('No se pudo guardar la descarga en este navegador.'));
    transaction.onerror = event => reject((event.target as IDBRequest | null)?.error ?? transaction.error ?? new Error('No se pudo guardar la descarga en este navegador.'));
  });
}

export async function compressHtml(html: string): Promise<Pick<OfflinePage, 'body' | 'encoding' | 'originalBytes'>> {
  const plain = new Blob([html], { type: 'text/html;charset=utf-8' });
  if (typeof CompressionStream !== 'undefined') {
    const zipped = await new Response(plain.stream().pipeThrough(new CompressionStream('gzip'))).blob();
    if (zipped.size < plain.size) return { body: await zipped.arrayBuffer(), encoding: 'gzip', originalBytes: plain.size };
  }
  return { body: await plain.arrayBuffer(), encoding: 'identity', originalBytes: plain.size };
}
export async function readHtml(page: OfflinePage): Promise<string> {
  if (page.originalBytes > 16 * 1024 * 1024) throw new Error('La copia descargada es demasiado grande.');
  return page.encoding === 'gzip'
    ? new Response(new Blob([page.body]).stream().pipeThrough(new DecompressionStream('gzip'))).text()
    : new TextDecoder().decode(page.body);
}

export function storageBytes(collections: OfflineCollection[], pages: OfflinePage[], assets: OfflineAsset[]): number {
  if (!collections.length && !pages.length && !assets.length) return 0;
  return pages.reduce((sum, page) => sum + page.body.byteLength, 0) + assets.reduce((sum, asset) => sum + asset.body.byteLength, 0)
    + new Blob([JSON.stringify(collections), JSON.stringify(pages.map(({ body: _body, ...page }) => page)), JSON.stringify(assets.map(({ body: _body, ...asset }) => asset))]).size;
}

export async function inventory(): Promise<OfflineInventory> {
  const db = await database();
  const transaction = db.transaction([...stores], 'readonly');
  const done = completed(transaction);
  const [account, allCollections, allPages, allAssets] = await Promise.all([
    result<OfflineAccount | undefined>(transaction.objectStore('meta').get('account')),
    result<OfflineCollection[]>(transaction.objectStore('collections').getAll()),
    result<OfflinePage[]>(transaction.objectStore('pages').getAll()),
    result<OfflineAsset[]>(transaction.objectStore('assets').getAll()),
  ]);
  await done;
  const collections = allCollections.filter(row => row.userId === account?.userId);
  const pages = allPages.filter(row => row.userId === account?.userId);
  const assets = allAssets.filter(row => row.userId === account?.userId);
  return { account: account ?? null, collections, pages, assets, bytes: storageBytes(collections, pages, assets) };
}

/** Sidebar badges and permission polls only need metadata, not every image buffer. */
export async function offlineCollections(): Promise<Pick<OfflineInventory, 'account' | 'collections'>> {
  const db = await database(); const transaction = db.transaction(['meta', 'collections'], 'readonly'); const done = completed(transaction);
  const [account, collections] = await Promise.all([
    result<OfflineAccount | undefined>(transaction.objectStore('meta').get('account')),
    result<OfflineCollection[]>(transaction.objectStore('collections').getAll()),
  ]);
  await done;
  return { account: account ?? null, collections: collections.filter(root => root.userId === account?.userId) };
}

export async function setOfflineAccount(value: Omit<OfflineAccount, 'generation'>): Promise<OfflineAccount> {
  const db = await database();
  const transaction = db.transaction([...stores], 'readwrite');
  const done = completed(transaction);
  const previous = await result<OfflineAccount | undefined>(transaction.objectStore('meta').get('account'));
  if (previous?.userId !== value.userId) for (const name of ['collections', 'pages', 'assets']) transaction.objectStore(name).clear();
  const account = { ...value, generation: previous?.userId === value.userId ? previous.generation : crypto.randomUUID() };
  transaction.objectStore('meta').put(account, 'account');
  await done;
  if (previous?.userId !== value.userId) announce();
  return account;
}

export async function clearOfflineAccount(userId: string): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const db = await database();
  const transaction = db.transaction([...stores], 'readwrite');
  const done = completed(transaction);
  const account = await result<OfflineAccount | undefined>(transaction.objectStore('meta').get('account'));
  // A late logout from another tab must not erase a newly signed-in account.
  if (account?.userId === userId) for (const name of stores) transaction.objectStore(name).clear();
  await done;
  announce();
}

type Change = { collection?: OfflineCollection; pages?: OfflinePage[]; assets?: OfflineAsset[]; remove?: string; clear?: boolean; workspace?: { id: string; readableIds: string[] } };
/** One transaction replaces a complete collection; failed refreshes retain its previous copy. */
export async function changeDownloads(account: OfflineAccount, change: Change, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (change.workspace && !change.collection && !change.remove && !change.clear && !change.pages?.length && !change.assets?.length) {
    const current = await offlineCollections();
    if (current.account?.userId !== account.userId || current.account.generation !== account.generation) throw new Error('La sesión cambió. Vuelve a iniciar la descarga.');
    const readable = new Set(change.workspace.readableIds);
    if (current.collections.filter(root => root.workspaceId === change.workspace!.id).every(root => readable.has(root.id) && root.nodes.every(node => readable.has(node.id)) && root.pageIds.every(id => readable.has(id)))) return;
  }
  const db = await database();
  const transaction = db.transaction([...stores], 'readwrite');
  const done = completed(transaction);
  const abort = () => { try { transaction.abort(); } catch { /* The write already finished. */ } };
  signal?.addEventListener('abort', abort, { once: true });
  // Install an error handler before issuing requests, including intentional aborts below.
  void done.catch(() => {});
  try {
    const [active, collections, pages, assets] = await Promise.all([
      result<OfflineAccount | undefined>(transaction.objectStore('meta').get('account')),
      result<OfflineCollection[]>(transaction.objectStore('collections').getAll()),
      result<OfflinePage[]>(transaction.objectStore('pages').getAll()),
      result<OfflineAsset[]>(transaction.objectStore('assets').getAll()),
    ]);
    if (active?.userId !== account.userId || active.generation !== account.generation) throw new Error('La sesión cambió. Vuelve a iniciar la descarga.');
    signal?.throwIfAborted();
    if (change.collection && change.collection.userId !== account.userId || change.pages?.some(page => page.userId !== account.userId) || change.assets?.some(asset => asset.userId !== account.userId)) throw new Error('La sesión cambió. Vuelve a iniciar la descarga.');
    const roots = new Map(collections.filter(row => row.userId === account.userId).map(row => [row.id, row]));
    const documents = new Map(pages.filter(row => row.userId === account.userId).map(row => [row.id, row]));
    const images = new Map(assets.filter(row => row.userId === account.userId).map(row => [row.url, row]));
    if (change.workspace && !change.collection && !change.remove && !change.clear && !change.pages?.length && !change.assets?.length) {
      const readable = new Set(change.workspace.readableIds);
      if ([...roots.values()].filter(root => root.workspaceId === change.workspace!.id).every(root => readable.has(root.id) && root.nodes.every(node => readable.has(node.id)) && root.pageIds.every(id => readable.has(id)))) {
        await done; return; // Polling unchanged permissions must not rewrite every stored image.
      }
    }
    if (change.clear) roots.clear();
    if (change.remove) roots.delete(change.remove);
    if (change.collection) roots.set(change.collection.id, change.collection);
    for (const page of change.pages ?? []) documents.set(page.id, page);
    for (const asset of change.assets ?? []) images.set(asset.url, asset);
    if (change.workspace) {
      const readable = new Set(change.workspace.readableIds);
      for (const [id, root] of roots) if (root.workspaceId === change.workspace.id) {
        if (!readable.has(id)) roots.delete(id);
        else roots.set(id, { ...root, pageIds: root.pageIds.filter(pageId => readable.has(pageId)), nodes: root.nodes.filter(node => readable.has(node.id)) });
      }
    }
    const retainedPages = new Set([...roots.values()].flatMap(root => root.pageIds));
    for (const id of documents.keys()) if (!retainedPages.has(id)) documents.delete(id);
    const retainedAssets = new Set([...documents.values()].flatMap(page => page.assets));
    for (const url of images.keys()) if (!retainedAssets.has(url)) images.delete(url);
    if (storageBytes([...roots.values()], [...documents.values()], [...images.values()]) > OFFLINE_LIMIT) throw new Error('Las descargas superan 50 MB. Elimina alguna copia o elige una carpeta más pequeña.');
    signal?.throwIfAborted();
    for (const name of ['collections', 'pages', 'assets']) transaction.objectStore(name).clear();
    for (const root of roots.values()) transaction.objectStore('collections').put(root);
    for (const page of documents.values()) transaction.objectStore('pages').put(page);
    for (const image of images.values()) transaction.objectStore('assets').put(image);
    await done;
    announce();
  } catch (cause) {
    try { transaction.abort(); } catch { /* Already aborted or completed. */ }
    await done.catch(() => {});
    if (cause instanceof DOMException && cause.name === 'QuotaExceededError') throw new Error('El navegador no tiene espacio. Elimina alguna descarga e inténtalo de nuevo.');
    throw cause;
  } finally { signal?.removeEventListener('abort', abort); }
}

function announce() {
  if (typeof BroadcastChannel !== 'undefined') { const channel = new BroadcastChannel('amate-offline'); channel.postMessage('changed'); channel.close(); }
}
