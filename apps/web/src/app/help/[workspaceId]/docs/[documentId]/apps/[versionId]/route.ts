import { privateHeaders, httpError } from '@/lib/http';
import { publicApplicationSource } from '@/lib/publication/media';

export const dynamic = 'force-dynamic';
export async function GET(_: Request, { params }: { params: Promise<{ workspaceId: string; documentId: string; versionId: string }> }) {
  try {
    const { workspaceId, documentId, versionId } = await params;
    return Response.json(await publicApplicationSource(workspaceId, documentId, versionId), { headers: privateHeaders });
  } catch (error) { return httpError(error); }
}
