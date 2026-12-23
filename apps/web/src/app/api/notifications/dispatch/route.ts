import { resumePublications } from '@/lib/scriba/exchanges/publish';
import { jwtVerify } from 'jose';
import { dispatchNotifications } from '@/lib/notification-delivery';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 240;
export async function POST(request: Request) {
  const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  try {
    const secret = process.env.COLLABORATION_SECRET;
    const token = request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1];
    if (!secret || !token) throw new Error('unauthorized');
    const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), {
      algorithms: ['HS256'], issuer: 'amate-collab', audience: 'amate-notifications', subject: 'notification-dispatcher',
      maxTokenAge: '60s', requiredClaims: ['iat', 'exp'],
    });
    if (typeof payload.exp !== 'number' || typeof payload.iat !== 'number' || payload.exp - payload.iat > 60) throw new Error('unauthorized');
  } catch { return Response.json({ error: 'unauthorized' }, { status: 401, headers }); }
  // Render calls this authenticated endpoint every fifteen minutes, including on Hobby.
  try {
    const [result] = await Promise.all([dispatchNotifications(), resumePublications()]);
    return Response.json(result, { headers });
  }
  catch { return Response.json({ error: 'unavailable' }, { status: 503, headers }); }
}
