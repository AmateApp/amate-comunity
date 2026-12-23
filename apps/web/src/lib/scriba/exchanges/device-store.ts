import { from64, to64 } from './protocol';

let opening: Promise<IDBDatabase> | undefined;
async function database() {
  return opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('amate-scriba-devices-v1', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('local');
    req.onsuccess = () => { req.result.onversionchange = () => { req.result.close(); opening = undefined; }; resolve(req.result); };
    req.onerror = () => { opening = undefined; reject(req.error); };
  });
}
export async function get<T>(id: string): Promise<T | undefined> {
  const db = await database();
  return new Promise((resolve, reject) => { const req = db.transaction('local').objectStore('local').get(id);
    req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
}
export async function keys(prefix: string): Promise<string[]> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const req = db.transaction('local').objectStore('local').getAllKeys(IDBKeyRange.bound(prefix, prefix + '\uffff'));
    req.onsuccess = () => resolve(req.result.map(String)); req.onerror = () => reject(req.error);
  });
}
export async function write(entries: [string, unknown][], remove: string[] = []) {
  const db = await database();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction('local', 'readwrite'), store = tx.objectStore('local');
    for (const [id, data] of entries) store.put(data, id);
    for (const id of remove) store.delete(id);
    tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error);
  });
}
type Box = { iv: string; bytes: string };
export async function box(key: CryptoKey, id: string, value: unknown): Promise<Box> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(id) }, key, new TextEncoder().encode(JSON.stringify(value)));
  return { iv: to64(iv), bytes: to64(new Uint8Array(bytes)) };
}
export async function unbox<T>(key: CryptoKey, id: string): Promise<T | undefined> {
  const saved = await get<Box>(id);
  if (!saved) return undefined;
  const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: from64(saved.iv), additionalData: new TextEncoder().encode(id) }, key, from64(saved.bytes));
  return JSON.parse(new TextDecoder().decode(bytes));
}
