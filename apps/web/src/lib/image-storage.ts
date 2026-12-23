import { randomUUID } from 'node:crypto';
import { put, get, list, del, BlobNotFoundError } from '@vercel/blob';
import { AppError } from './errors';
import { imageFormat, MAX_IMAGE_BYTES } from './image-policy';

const s3 = () => process.env.AMATE_IMAGE_STORAGE === 's3';
function requireStorage() {
  if (s3() ? !process.env.S3_BUCKET : !process.env.BLOB_READ_WRITE_TOKEN && !process.env.BLOB_STORE_ID) {
    throw new AppError('storage_unavailable', 'El almacenamiento de imágenes todavía no está configurado.', 503);
  }
}

export async function putPrivateAsset(path: string, bytes: Uint8Array, contentType: string) {
  requireStorage();
  if (s3()) return (await import('@amate/storage/s3')).putObject(path, bytes, contentType);
  await put(path, Buffer.from(bytes), {
    access: 'private', contentType, addRandomSuffix: false, allowOverwrite: false, cacheControlMaxAge: 31536000,
  });
}

export async function storeImageAsset(directory: string, bytes: Uint8Array, declaredType: string) {
  if (!bytes.byteLength || bytes.byteLength > MAX_IMAGE_BYTES) throw new AppError('image_size', 'La imagen debe pesar entre 1 byte y 4 MB.', 413);
  const format = imageFormat(bytes);
  if (!format || format.contentType !== declaredType) throw new AppError('image_format', 'Selecciona una imagen PNG, JPG, WebP o GIF válida.', 415);
  const name = `${randomUUID()}.${format.extension}`;
  await putPrivateAsset(`${directory}/${name}`, bytes, format.contentType);
  return name;
}

export async function storeImage(directory: string, documentId: string, bytes: Uint8Array, declaredType: string) {
  const name = await storeImageAsset(directory, bytes, declaredType);
  return { src: `/api/documents/${documentId}/images/${name}` };
}

export async function deleteImageAssets(paths: string[], abortSignal?: AbortSignal) {
  if (!paths.length) return;
  requireStorage();
  if (s3()) return (await import('@amate/storage/s3')).deleteObjects(paths, abortSignal);
  try { await del(paths, { abortSignal }); }
  catch (error) {
    if (paths.length !== 1 || !(error instanceof BlobNotFoundError)) throw error;
  }
}
export async function listImageAssets(prefix: string, cursor?: string, limit = 1000, abortSignal?: AbortSignal) {
  requireStorage();
  if (s3()) return (await import('@amate/storage/s3')).listObjects(prefix, cursor, limit, abortSignal);
  return list({ prefix, cursor, limit, abortSignal });
}

export async function loadImage(pathname: string) {
  requireStorage();
  if (s3()) return (await import('@amate/storage/s3')).getObject(pathname);
  return get(pathname, { access: 'private' });
}

type CleanupPage = { blobs: { pathname: string; size: number; versionId?: string }[]; hasMore: boolean; cursor?: string };
export async function listCleanupAssets(prefix: string, cursor: string | undefined, limit: number, signal: AbortSignal): Promise<CleanupPage> {
  if (s3()) return (await import('@amate/storage/s3')).listCleanupObjects(prefix, cursor, limit, signal);
  return listImageAssets(prefix, cursor, limit, signal);
}
export async function deleteCleanupAsset(path: string, versionId: string, signal: AbortSignal) {
  if (versionId) return (await import('@amate/storage/s3')).deleteObjects([path], signal, versionId);
  return deleteImageAssets([path], signal);
}
