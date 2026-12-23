// Loaded only in the disposable web process. The browser tests control a local
// provider's SSE frames while the real agent, tools and persistence run normally.
const upstream = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.origin === 'https://api.anthropic.com') {
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    const match = /^amate-browser-fixture-(\d+)$/.exec(headers.get('x-api-key') ?? '');
    if (match) return upstream('http://127.0.0.1:' + match[1] + url.pathname + url.search, init);
  }
  return upstream(input, init);
};
