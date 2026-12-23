import { ZodError } from 'zod';
import { AppError } from './errors';
export const privateHeaders = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
export function httpError(error: unknown) {
  const e =
    error instanceof AppError
      ? error
      : error instanceof ZodError
        ? new AppError('input', 'Revisa los datos enviados.', 400)
        : new AppError('unavailable', 'El servicio no está disponible.', 503);
  return Response.json(
    { error: { code: e.code, message: e.message } },
    { status: e.status, headers: privateHeaders },
  );
}
export async function boundedBytes(request: Pick<Request, 'headers' | 'body'>, max: number) {
  if (Number(request.headers.get('content-length')) > max)
    throw new AppError('size', 'Solicitud demasiado grande.', 413);
  const stream = request.body?.getReader();
  if (!stream) throw new AppError('input', 'Solicitud vacía.');
  let length = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const chunk = await stream.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > max) {
        await stream.cancel();
        throw new AppError('size', 'Solicitud demasiado grande.', 413);
      }
      chunks.push(chunk.value);
    }
  } finally {
    stream.releaseLock();
  }
  return Buffer.concat(chunks);
}
export async function boundedBody(request: Request, max: number) {
  return (await boundedBytes(request, max)).toString('utf8');
}
