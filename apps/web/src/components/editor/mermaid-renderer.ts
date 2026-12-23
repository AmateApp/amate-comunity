type DiagramTheme = 'default' | 'dark';

export const MAX_MERMAID_LENGTH = 50_000;

// Mermaid has global configuration. Keep initialization and rendering together,
// including when multiple documents or version previews render concurrently.
let queue: Promise<unknown> = Promise.resolve();

export function renderMermaid(source: string, theme: DiagramTheme): Promise<string> {
  const result = queue.then(async () => {
    if (!source.trim() || source.length > MAX_MERMAID_LENGTH) throw new Error('Invalid diagram size');
    const { default: mermaid } = await import('mermaid');
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      suppressErrorRendering: true,
      maxTextSize: MAX_MERMAID_LENGTH,
      maxEdges: 500,
      htmlLabels: false,
      theme,
      secure: ['secure', 'securityLevel', 'startOnLoad', 'suppressErrorRendering', 'maxTextSize', 'maxEdges', 'htmlLabels', 'dompurifyConfig'],
    });
    const container = document.createElement('div');
    container.setAttribute('aria-hidden', 'true');
    container.style.cssText = 'position:absolute;left:-100000px;top:0;visibility:hidden';
    document.body.append(container);
    try {
      const { svg } = await mermaid.render(`mermaid-${crypto.randomUUID()}`, source, container);
      return svg;
    } finally {
      container.remove();
    }
  });
  queue = result.catch(() => {});
  return result;
}
