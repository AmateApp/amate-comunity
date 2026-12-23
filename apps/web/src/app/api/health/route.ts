export function GET() { return Response.json({ status: 'ok', service: 'amate-web' }, { headers: { 'Cache-Control': 'no-store' } }); }
