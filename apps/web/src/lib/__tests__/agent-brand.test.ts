import { describe, expect, it } from 'vitest';
import { agentBrand } from '../agent-brand';

describe('agentBrand', () => {
  it('recognizes CIMD client_ids hosted by Claude or Anthropic', () => {
    for (const clientId of ['https://claude.ai/oauth/claude-code-client-metadata', 'https://claude.com/client.json', 'https://www.anthropic.com/mcp/client', 'https://CLAUDE.AI/x']) {
      expect(agentBrand(clientId)).toBe('claude');
    }
  });

  it('recognizes official Codex metadata URLs', () => {
    expect(agentBrand('https://chatgpt.com/oauth/codex/client.json')).toBe('codex');
    expect(agentBrand('https://chatgpt.com/oauth/codex/example-id/client.json')).toBe('codex');
    expect(agentBrand('https://chatgpt.com/share/client.json')).toBeNull();
    expect(agentBrand('https://chatgpt.com.example.org/oauth/codex/client.json')).toBeNull();
  });

  it('ignores self-declared names, DCR ids and look-alike origins', () => {
    for (const clientId of [null, undefined, '', 'Claude', 'claude-code', 'kQ8x3c1VZ0tYp', 'http://claude.ai/client', 'https://claude.ai.evil.example/client',
      'https://evilclaude.ai/client', 'https://claude.ai@evil.example/client', 'https://user:pass@claude.ai/client', 'https://claude.ai:8443/client', 'https://evil.example/claude.ai']) {
      expect(agentBrand(clientId)).toBeNull();
    }
  });
});
