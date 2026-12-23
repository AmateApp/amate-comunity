import { createHash } from 'node:crypto';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { verifyOAuthQueryParams } from '@better-auth/oauth-provider';
import { z } from 'zod';
import { getDb, schema } from '@amate/db';
import { appUrl, getAuth } from '@/lib/auth';

const bodySchema = z.object({ oauthQuery: z.string().min(1).max(20000), code: z.string().min(1).max(4096) });
export async function POST(request: Request) {
  const headers = { 'Cache-Control': 'no-store' };
  if (request.headers.get('origin') !== new URL(appUrl).origin) return Response.json({ error: 'Origen no permitido' }, { status: 403, headers });
  const auth = getAuth();
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return Response.json({ error: 'Inicia sesión' }, { status: 401, headers });
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  const { secret } = await auth.$context;
  if (!parsed.success || !await verifyOAuthQueryParams(parsed.data.oauthQuery, secret)) return Response.json({ error: 'Solicitud inválida o vencida' }, { status: 400, headers });
  const clientId = new URLSearchParams(parsed.data.oauthQuery).get('client_id');
  if (!clientId) return Response.json({ error: 'Cliente no válido' }, { status: 400, headers });
  // Better Auth 1.7 stores authorizationCodeId as SHA-256/base64url. Match this
  // exact exchange, rather than treating a previous grant as a new connection.
  const authorizationCodeId = createHash('sha256').update(parsed.data.code).digest('base64url');
  const db = getDb();
  const matches = await Promise.all([schema.oauthAccessToken, schema.oauthRefreshToken].map(table =>
    db.select({ id: table.id }).from(table).where(and(eq(table.userId, session.user.id), eq(table.clientId, clientId), eq(table.authorizationCodeId, authorizationCodeId), isNull(table.revoked), gt(table.expiresAt, new Date()))).limit(1)
  ));
  return Response.json({ connected: matches.some(rows => rows.length > 0) }, { headers });
}
