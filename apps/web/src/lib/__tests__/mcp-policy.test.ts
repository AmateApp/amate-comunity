import { describe, it, expect } from 'vitest';
import { requestedToolScope, tokenScopes, effectiveScopes, missingMcpScopes } from '../mcp-policy';
describe('MCP scope boundary',()=>{
  it('requires delete independently of write',()=>{
    expect(requestedToolScope({method:'tools/call',params:{name:'delete_document'}})).toBe('documents:delete');
    expect(tokenScopes('documents:read documents:write')).not.toContain('documents:delete');
  });
  it('keeps annotation scopes separate from document deletion', () => {
    expect(requestedToolScope({ method:'tools/call', params:{ name:'query_temporal_memory' } })).toBe('documents:read');
    expect(missingMcpScopes('query_temporal_memory', ['documents:write'])).toEqual(['documents:read']);
    expect(missingMcpScopes('list_document_highlights', ['documents:read'])).toEqual([]);
    for (const name of ['create_highlight', 'delete_highlight', 'update_highlight']) {
      expect(missingMcpScopes(name, ['documents:read'])).toEqual(['documents:write']);
      expect(missingMcpScopes(name, ['documents:read', 'documents:write'])).toEqual([]);
    }
  });
  it('classifies section writes and reads',()=>{
    expect(requestedToolScope({method:'tools/call',params:{name:'edit_section'}})).toBe('documents:write');
    expect(requestedToolScope({method:'tools/call',params:{name:'search_documents'}})).toBe('documents:read');
  });
  it('immediately removes revoked consent scopes from an otherwise valid JWT',()=>{
    expect(effectiveScopes('documents:read documents:write documents:delete',['documents:read'])).toEqual(['documents:read']);
    expect(effectiveScopes('documents:read',['documents:read','documents:write'])).toEqual(['documents:read']);
    expect(effectiveScopes('documents:read documents:write',null)).toEqual([]);
  });
  it('requires a current document read grant for discovery and every write', () => {
    expect(missingMcpScopes('list_workspaces', [])).toEqual(['documents:read']);
    expect(missingMcpScopes('edit_section', ['documents:write'])).toEqual(['documents:read']);
    expect(missingMcpScopes('delete_document', ['documents:read', 'documents:write'])).toEqual(['documents:delete']);
  });
  it('requires write access for app drafts and their diagnostics', () => {
    expect(missingMcpScopes('read_application_pattern', ['documents:read'])).toEqual([]);
    for (const tool of ['create_application_draft', 'read_application_draft', 'update_application_draft', 'application_diagnostics']) {
      expect(missingMcpScopes(tool, ['documents:read'])).toEqual(['documents:write']);
    }
  });
  it('does not crash on malformed JSON-RPC inputs',()=>{
    for(const value of [null,[],{},true,{method:'tools/call',params:null},{method:'tools/call',params:{name:{}}}]) expect(requestedToolScope(value)).toBeUndefined();
    expect(tokenScopes(['documents:write'])).toEqual([]);
  });
});
