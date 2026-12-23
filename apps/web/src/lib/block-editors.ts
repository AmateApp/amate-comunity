import type { AgentBrand } from './agent-brand';

/** Serializable REST contract; safe to import with `import type` from client components. */
export interface BlockEditorActor {
  key: string;
  kind: 'human' | 'agent';
  name: string;
  image: string | null;
  /** Verified agent origin (see `agentBrand`); null for people and other clients. */
  brand: AgentBrand | null;
  ownerName?: string;
}
export interface BlockEditorEntry {
  actor: BlockEditorActor;
  changeId: string;
  editedAt: string;
}
export interface BlockEditorsResponse {
  blocks: { blockId: string; editors: BlockEditorEntry[] }[];
}
export interface BlockEditDetail {
  id: string;
  blockId: string;
  actor: BlockEditorActor;
  editedAt: string;
  beforeMarkdown: string;
  afterMarkdown: string;
  changeKind: 'content' | 'format';
}
