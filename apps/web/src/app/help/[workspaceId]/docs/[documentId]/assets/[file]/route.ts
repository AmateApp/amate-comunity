import { IMAGE_FILE_NAME } from '@/lib/image-policy';
import { loadImage } from '@/lib/image-storage';
import { publicDocument } from '@/lib/publication/publication';
import { z } from 'zod';
import { containsVoiceAsset } from '@/lib/publication/media';
import { readVoiceAsset, voicePlayback } from '@/lib/voice-notes';
import { voiceWaveform } from '@/lib/voice-audio';
import { httpError, privateHeaders } from '@/lib/http';
export const dynamic = 'force-dynamic';
export async function GET(
  request: Request,
  { params }: { params: Promise<{ workspaceId: string; documentId: string; file: string }> },
) {
  const { workspaceId, documentId, file } = await params;
  if (file.endsWith('.wav')) {
    const asset = z.uuid().safeParse(file.slice(0, -4));
    if (!asset.success) return new Response(null, { status: 404 });
    try {
      const doc = await publicDocument(workspaceId, documentId);
      if (!doc || !containsVoiceAsset(doc.markdown, documentId, asset.data)) return new Response(null, { status: 404 });
      const wav = await readVoiceAsset(`images/${workspaceId}/${doc.mediaOrigins?.[file] ?? documentId}`, asset.data);
      if (new URL(request.url).searchParams.get('view') === 'waveform') {
        return Response.json(voiceWaveform(wav), { headers: privateHeaders });
      }
      return voicePlayback(wav, request.headers.get('range'));
    } catch (error) { return httpError(error); }
  }
  if (!IMAGE_FILE_NAME.test(file)) return new Response(null, { status: 404 });
  const doc = await publicDocument(workspaceId, documentId);
  if (!doc?.markdown.includes(`/api/documents/${documentId}/images/${file}`))
    return new Response(null, { status: 404 });
  const asset = await loadImage(`images/${workspaceId}/${doc.mediaOrigins?.[file] ?? documentId}/${file}`);
  if (!asset || asset.statusCode !== 200) return new Response(null, { status: 404 });
  return new Response(asset.stream, {
    headers: {
      ...privateHeaders,
      'Content-Type': asset.blob.contentType,
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  });
}
