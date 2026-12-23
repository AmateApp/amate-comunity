export type OfflineAccount = { userId: string; name: string; locale: 'es' | 'en'; generation: string };
export type OfflineNode = { id: string; parentId: string | null; title: string; kind: 'page' | 'folder' };
export type OfflinePage = {
  userId: string; id: string; workspaceId: string; title: string; revision: string; updatedAt: string;
  body: ArrayBuffer; encoding: 'gzip' | 'identity'; originalBytes: number; assets: string[];
};
export type OfflineAsset = { userId: string; url: string; body: ArrayBuffer; contentType: string };
export type OfflineCollection = {
  userId: string; id: string; workspaceId: string; workspaceName: string; title: string; kind: 'page' | 'folder';
  nodes: OfflineNode[]; pageIds: string[]; downloadedAt: string; missingImages: number;
  palettes?: Record<'light' | 'dark', Record<string, string>>;
};
export type OfflineInventory = { account: OfflineAccount | null; collections: OfflineCollection[]; pages: OfflinePage[]; assets: OfflineAsset[]; bytes: number };
