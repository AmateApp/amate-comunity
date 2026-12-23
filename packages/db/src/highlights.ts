export type HighlightAuthor = {
  key: string; kind: 'human' | 'agent'; userId: string; clientId: string | null;
  source: 'member' | 'oauth' | 'companion'; name: string; image: string | null;
};

export type HighlightSegment = {
  blockId: string; sectionId: string;
  start: string; end: string; // encoded Y.RelativePosition
  exact: string; prefix: string; suffix: string;
  status: 'resolved' | 'detached' | 'ambiguous';
};

export type HighlightReceipt = {
  documentId: string; highlightId: string; operationId: string;
  effect: 'created' | 'updated' | 'deleted' | 'unchanged';
  annotationRevision: number; annotationsRevision: number; contentRevision: string;
};

export type HighlightReference = { documentId: string; authorKeys: string[] };

export type HighlightEvidence = HighlightReference & {
  title: string; link: string; baseWeight: 1;
  contentRevision: string; annotationsRevision: number; partial: boolean; nextOffset: number | null;
  quotes: {
    highlightId: string; annotationRevision: number; author: Omit<HighlightAuthor, 'image'>;
    color: string; blockId: string; sectionId: string; text: string; weight: 2; truncated?: true;
  }[];
};
