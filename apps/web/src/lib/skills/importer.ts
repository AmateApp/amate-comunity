import { posix } from 'node:path';
import { fromBufferPromise } from 'yauzl';
import { fileHash, pathKey, textFormat, validSkillPath, type FileFormat } from '@amate/db';
import { AppError } from '../errors';
import { maxArchive, maxFile, type PortableFile, type SkillImport } from './input';

const invalid = () =>
  new AppError('invalid_package', 'El paquete contiene una ruta, un archivo o una entrada ZIP no válida.');
const limit = () => new AppError('file_limit', 'El paquete supera los límites de importación.', 413);

export function fileBytes(file: PortableFile) {
  if (!validSkillPath(file.path)) throw invalid();
  const bytes = Buffer.from(file.content, file.encoding);
  if (bytes.length > maxFile) throw limit();
  if (file.encoding === 'base64' && bytes.toString('base64') !== file.content) throw invalid();
  return bytes;
}

export function describeFile(path: string, bytes: Buffer): { format: FileFormat; markdown?: string } {
  const format = textFormat(path);
  // UTF-8 decoding preserves an initial BOM. Binary formats always remain resources.
  if (!/\.(?:png|jpe?g|gif|webp|avif|ico|pdf|zip|woff2?|ttf|wasm|xlsx?|docx?|pptx?|mp[34]|wav)$/i.test(path)) {
    let text: string | undefined;
    try {
      text = new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      /* binary */
    }
    if (text !== undefined && !text.includes('\0')) {
      if (bytes.length > 2 * 1024 * 1024) throw limit();
      return { format, markdown: text };
    }
  }
  if (format === 'markdown') throw invalid();
  return { format: 'binary' };
}

class Archive {
  files = new Map<string, Buffer>();
  private names = new Map<string, { name: string; directory: boolean }>();
  private explicit = new Set<string>();
  private bytes = 0;
  add(path: string, bytes?: Buffer) {
    if (!validSkillPath(path) || this.explicit.has(path)) throw invalid();
    this.explicit.add(path);
    let current = '';
    for (const part of path.split('/')) {
      current = current ? current + '/' + part : part;
      const directory = current !== path || !bytes;
      const key = pathKey(current),
        prior = this.names.get(key);
      if (prior && (prior.name !== current || prior.directory !== directory)) throw invalid();
      this.names.set(key, { name: current, directory });
    }
    if (this.names.size > 513) throw limit();
    if (bytes) {
      this.bytes += bytes.length;
      if (bytes.length > maxFile || this.bytes > maxArchive) throw limit();
      this.files.set(path, bytes);
    }
  }
}

export async function unzipPackage(input: Buffer) {
  if (input.length > maxArchive) throw limit();
  const archive = new Archive();
  const zip = await fromBufferPromise(input, { lazyEntries: true, strictFileNames: true }).catch(() => {
    throw invalid();
  });
  let total = 0;
  try {
    if (zip.entryCount > 513) throw limit();
    for await (const entry of zip.eachEntry()) {
      const dir = entry.fileName.endsWith('/');
      const type = (entry.externalFileAttributes >>> 16) & 0xf000;
      if (entry.isEncrypted() || (type && type !== (dir ? 0x4000 : 0x8000)) || (dir && entry.uncompressedSize !== 0))
        throw invalid();
      if (
        entry.uncompressedSize > maxFile ||
        total + entry.uncompressedSize > maxArchive ||
        entry.uncompressedSize > 200 * Math.max(1, entry.compressedSize)
      )
        throw limit();
      if (dir) {
        archive.add(entry.fileName.slice(0, -1));
        continue;
      }
      const stream = await zip.openReadStreamPromise(entry);
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of stream) {
        size += chunk.length;
        total += chunk.length;
        if (size > entry.uncompressedSize || total > maxArchive || size > maxFile) throw limit();
        chunks.push(chunk);
      }
      if (size !== entry.uncompressedSize) throw invalid();
      archive.add(entry.fileName, Buffer.concat(chunks));
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw invalid();
  } finally {
    zip.close();
  }
  return archive.files;
}

async function githubBytes(url: URL, limitBytes: number, signal: AbortSignal) {
  for (let redirects = 0; redirects < 4; redirects++) {
    if (
      url.protocol !== 'https:' ||
      url.port ||
      url.username ||
      url.password ||
      !['api.github.com', 'codeload.github.com'].includes(url.hostname)
    )
      throw invalid();
    const response = await fetch(url, { redirect: 'manual', signal, headers: { 'User-Agent': 'Amate-skills' } });
    if (response.status >= 300 && response.status < 400 && response.headers.has('location')) {
      await response.body?.cancel();
      url = new URL(response.headers.get('location')!, url);
      continue;
    }
    if (!response.ok || !response.body)
      throw new AppError('github', 'No se pudo leer el repositorio público de GitHub.', 422);
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = response.body.getReader();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > limitBytes) throw limit();
        chunks.push(value);
      }
    } finally {
      await reader.cancel();
    }
    return Buffer.concat(chunks);
  }
  throw invalid();
}

export async function importSources({ source, directory }: Pick<SkillImport, 'source' | 'directory'>) {
  let files: Map<string, Buffer>, commit: string | undefined, repository: string | undefined;
  if (source.kind === 'github') {
    const match = /^https:\/\/github\.com\/([a-z0-9-]+)\/([a-z0-9_.-]+?)\/?$/i.exec(source.repository);
    if (!match || ['.', '..'].includes(match[2]!)) throw invalid();
    const slug = match[1] + '/' + match[2],
      signal = AbortSignal.timeout(25_000);
    repository = 'https://github.com/' + slug;
    const ref = source.ref ?? 'HEAD';
    if (/^[a-f0-9]{40}$/.test(ref)) commit = ref;
    else {
      const response = await githubBytes(
        new URL('https://api.github.com/repos/' + slug + '/commits/' + encodeURIComponent(ref)),
        512 * 1024,
        signal,
      );
      commit = JSON.parse(response.toString()).sha;
      if (!commit || !/^[a-f0-9]{40}$/.test(commit)) throw invalid();
    }
    files = await unzipPackage(
      await githubBytes(new URL('https://codeload.github.com/' + slug + '/zip/' + commit), maxArchive, signal),
    );
    files = new Map([...files].map(([path, bytes]) => [path.slice(path.indexOf('/') + 1), bytes]));
  } else if (source.kind === 'zip') files = await unzipPackage(Buffer.from(source.base64, 'base64'));
  else {
    const archive = new Archive();
    for (const file of source.files) archive.add(file.path, fileBytes(file));
    files = archive.files;
  }
  const candidates = [...files.keys()]
    .filter((path) => posix.basename(path) === 'SKILL.md')
    .map((path) => posix.dirname(path))
    .sort();
  const selected = directory ?? (candidates.length === 1 ? candidates[0] : undefined);
  if (!candidates.length || (selected && !candidates.includes(selected)))
    throw new AppError('missing_entry', 'Selecciona una carpeta que contenga SKILL.md.');
  if (selected === undefined) return { candidates };
  const prefix = selected === '.' ? '' : selected + '/';
  const entries = [...files]
    .filter(([p]) => p.startsWith(prefix))
    .map(([p, bytes]) => ({ path: p.slice(prefix.length), bytes, hash: fileHash(bytes), ...describeFile(p, bytes) }));
  return { entries, origin: { kind: source.kind, repository, commit, directory: selected } };
}
