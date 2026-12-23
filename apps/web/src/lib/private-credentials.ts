import { hkdfSync } from 'node:crypto';
import { CompactEncrypt, compactDecrypt } from 'jose';
import type { z } from 'zod';
import { AppError } from './errors';

// Preserve the original key derivation for existing member credentials.
function encryptionKey(context: string) {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new AppError('configuration', 'Falta configurar el cifrado de credenciales.', 503);
  return new Uint8Array(hkdfSync('sha256', secret, 'amate-scriba-v1', context, 32));
}
export async function seal(value: unknown, context: string) {
  return new CompactEncrypt(Buffer.from(JSON.stringify(value)))
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .encrypt(encryptionKey(context));
}
export async function unseal<T>(ciphertext: string, context: string, schema: z.ZodType<T>) {
  const { plaintext } = await compactDecrypt(ciphertext, encryptionKey(context), {
    keyManagementAlgorithms: ['dir'],
    contentEncryptionAlgorithms: ['A256GCM'],
  });
  return schema.parse(JSON.parse(Buffer.from(plaintext).toString('utf8')));
}
