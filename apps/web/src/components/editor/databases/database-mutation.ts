import { useRef } from 'react';
import type { DatabaseChange, DatabaseReceipt } from '@amate/editor';
import { request } from '@/components/workspace/types';

/** Keep the same operation id when a response is lost and the user retries. */
export function useDatabaseWrite(documentId: string, blockId: string) {
  const attempt = useRef<{ payload: string; id: string } | null>(null);
  return (expectedHash: string, change: DatabaseChange | DatabaseChange[]) => {
    const input = { expectedHash, changes: Array.isArray(change) ? change : [change] };
    const payload = JSON.stringify(input);
    if (attempt.current?.payload !== payload) attempt.current = { payload, id: crypto.randomUUID() };
    return request<DatabaseReceipt>('/api/documents/' + documentId + '/databases/' + blockId, {
      method: 'PATCH', body: JSON.stringify({ ...input, operationId: attempt.current.id }),
    }).then(receipt => { window.dispatchEvent(new Event('amate-database')); return receipt; });
  };
}
