import { describe, expect, it } from 'vitest';
import { codeLanguageLabel, codeLanguages } from '../code-languages';
import { highlightCode } from '../code-highlighting';

describe('document code', () => {
  it('highlights one-line declarations without overriding an explicit language', () => {
    expect(highlightCode('const n = 42;').detected).toBe('javascript');
    expect(highlightCode('console.log(1);').detected).toBe('javascript');
    expect(highlightCode('const n: number = 42;').detected).toBe('typescript');
    expect(highlightCode('def hello(name):').detected).toBe('python');
    expect(highlightCode('const n = 42;', 'plaintext').tokens.some(token => token.className)).toBe(false);
  });

  it('round trips every language and resolves aliases without rewriting the source', () => {
    const sample = '  <a>😀 55</a>\n// hello\n';
    for (const language of Object.keys(codeLanguages)) {
      expect(highlightCode(sample, language).tokens.map(token => token.text).join(''), language).toBe(sample);
    }
    expect(codeLanguageLabel('PY')).toBe('Python');
    expect(codeLanguageLabel('sh')).toBe('Bash');
    expect(codeLanguageLabel('custom')).toBe('custom');
    expect(highlightCode('def greet(name):', 'py').tokens).toContainEqual({ text: 'def', className: 'hljs-keyword' });
    expect(highlightCode('FROM node:22', 'dockerfile').tokens.some(t => t.className)).toBe(true);
    expect(highlightCode('let n = 123', 'plaintext').tokens.some(token => token.className)).toBe(false);
    expect(highlightCode('let n = 123', 'unknown').tokens).toEqual([]);
  });
});
