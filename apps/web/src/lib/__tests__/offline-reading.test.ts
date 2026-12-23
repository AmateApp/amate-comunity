import { describe, expect, it, vi } from 'vitest';
import { downloadNodes } from '../offline/policy';
import { compressHtml, readHtml, storageBytes } from '../offline/storage';
import type { DocumentSummary } from '@/components/workspace/types';
import type { OfflinePage } from '../offline/types';

const node = (id: string, kind: 'page' | 'folder', parentId: string | null = null): DocumentSummary => ({ id, kind, parentId, title: id, workspaceId: 'workspace', revision: 1, updatedAt: '2026-01-01', role: 'reader' });
describe('explicit offline reading copies', () => {
  it('includes nested folders and page descendants, excluding siblings and inaccessible nodes', () => {
    const root = node('root', 'folder');
    const nodes = [node('other', 'folder'), root, node('page', 'page', 'root'), node('nested', 'folder', 'root'), node('child', 'page', 'nested'), node('subpage', 'page', 'page'), node('unrelated', 'page', 'other')];
    expect(downloadNodes(nodes, root).map(item => item.id)).toEqual(['root', 'page', 'subpage', 'nested', 'child']);
    expect(downloadNodes(nodes, nodes[2]).map(item => item.id)).toEqual(['page']);
  });
  it('terminates safely on a malformed cyclic tree', () => {
    const root = node('a', 'folder', 'b');
    expect(downloadNodes([root, node('b', 'folder', 'a')], root).map(item => item.id)).toEqual(['a', 'b']);
  });
  it('compresses reading content and preserves Unicode and formatting exactly', async () => {
    const html = `<h1>Guía para el avión ✈️</h1>${'<p>Información del equipo: <strong>ñ, 中文, áéíóú</strong></p>'.repeat(500)}`;
    const compressed = await compressHtml(html);
    expect(compressed.encoding).toBe('gzip');
    expect(compressed.body.byteLength).toBeLessThan(compressed.originalBytes / 10);
    expect(await readHtml({ ...compressed } as OfflinePage)).toBe(html);
  });
  it('counts stored bytes and metadata without counting decompressed text as disk usage', async () => {
    const compressed = await compressHtml('<p>Contenido largo</p>'.repeat(500));
    const page: OfflinePage = { userId: 'user', id: 'page', workspaceId: 'space', title: 'Página', revision: '1', updatedAt: '', assets: [], ...compressed };
    const bytes = storageBytes([], [page], [{ userId: 'user', url: 'image', body: new ArrayBuffer(400), contentType: 'image/png' }]);
    expect(bytes).toBeGreaterThan(compressed.body.byteLength + 400);
    expect(bytes).toBeLessThan(compressed.originalBytes);
  });
  it('keeps reading available when native compression is not supported', async () => {
    vi.stubGlobal('CompressionStream', undefined);
    try {
      const html = '<p>Lectura sin conexión.</p>';
      const packed = await compressHtml(html);
      expect(packed.encoding).toBe('identity');
      expect(await readHtml(packed as OfflinePage)).toBe(html);
    } finally { vi.unstubAllGlobals(); }
  });
});
