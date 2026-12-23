import { AppError } from './errors';
import { MAX_IMAGE_BYTES } from './image-policy';

export const imageHeaders = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };

export function imageError(error: unknown) {
  if ((error as {cause?: {code?: string}})?.cause?.code === 'P4001') return Response.json({error:{code:'storage_limit',message:'Se alcanzó el límite de almacenamiento del espacio.'}},{status:413,headers:imageHeaders});
  if (error instanceof AppError) return Response.json({ error: { code: error.code, message: error.message } }, { status: error.status, headers: imageHeaders });
  console.error('Image request failed', error instanceof Error ? error.name : 'UnknownError');
  return Response.json({ error: { code: 'image_storage', message: 'No se pudo acceder a la imagen. Intenta de nuevo.' } }, { status: 502, headers: imageHeaders });
}

export async function readBoundedMultipart(request: Request, maximum: number, sizeMessage: string): Promise<FormData> {
  const contentType = request.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().startsWith('multipart/form-data;')) throw new AppError('content_type', 'Se requiere un archivo de imagen.', 415);
  if (Number(request.headers.get('content-length') ?? 0) > maximum) throw new AppError('image_size', sizeMessage, 413);
  // Bound chunked bodies too, before the multipart parser allocates the file.
  const reader = request.body?.getReader();
  if (!reader) throw new AppError('image_file', 'Selecciona una imagen.', 400);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximum) {
        await reader.cancel();
        throw new AppError('image_size', sizeMessage, 413);
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  let form: FormData;
  try {
    form = await new Response(Buffer.concat(chunks), { headers: { 'Content-Type': contentType } }).formData();
  } catch { throw new AppError('image_file', 'El archivo recibido no es válido.', 400); }
  return form;
}

export async function readImageUpload(request: Request): Promise<File> {
  const form = await readBoundedMultipart(request, MAX_IMAGE_BYTES + 64 * 1024, 'La imagen no debe superar 4 MB.');
  const file = form.get('file');
  if (!(file instanceof File) || form.getAll('file').length !== 1) throw new AppError('image_file', 'Selecciona una sola imagen.', 400);
  if (!file.size || file.size > MAX_IMAGE_BYTES) throw new AppError('image_size', 'La imagen debe pesar entre 1 byte y 4 MB.', 413);
  return file;
}
