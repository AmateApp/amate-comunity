import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';

const bootstrap = readFileSync(new URL('../../../../app-runtime/bootstrap.js', import.meta.url), 'utf8')
  .replace('__MANROPE_WOFF2__', '').replace('__MONO_WOFF2__', '');

// Exercise the unbundled script actually served with the runtime CSP, including its exact start envelope.
function connect(synchronized: boolean, trackInteraction = false) {
  const nonce = randomUUID(), origin = 'https://host.example';
  const parent = { postMessage: vi.fn() }, root = { dataset: {}, style: {}, lang: '' };
  const events = new Map<string, (event: unknown) => void>();
  const window = { addEventListener: (name: string, callback: (event: unknown) => void) => events.set(name, callback),
    removeEventListener: (name: string) => events.delete(name) };
  const document = { fonts: { add: vi.fn() }, documentElement: root, createElement: () => ({}),
    getElementById: () => ({ childElementCount: 1 }), head: { append: vi.fn() },
    body: { append: vi.fn(), getBoundingClientRect: () => ({ height: 268 }) } };
  const port = { onmessage: undefined as ((event: { data: unknown }) => void) | undefined, postMessage: vi.fn(), close: vi.fn() };
  runInNewContext(bootstrap, { location: new URL('https://runtime.example/run?host=' + origin + '&ready=loaded' + (synchronized ? '&protocol=2' : '') + (trackInteraction ? '&activity=1' : '') + '#' + nonce),
    parent, window, document, URL, atob, Blob, FontFace: class {}, ResizeObserver: class { observe() {} disconnect() {} },
    MutationObserver: class { observe() {} disconnect() {} }, getComputedStyle: () => ({ marginTop: '10px', marginBottom: '12px' }) });
  const handshake = events.get('message')!;
  handshake({ source: parent, origin, data: 'amate:probe', ports: [] });
  handshake({ source: parent, origin, data: 'amate:bind:' + nonce, ports: [port] });
  return { root, events, messages: port.postMessage, send: (data: unknown) => port.onmessage!({ data }), started: document.body.append, hello: JSON.parse(port.postMessage.mock.calls[0][0]) };
}

const start = { type: 'start', js: '', css: '', stateBytes: 512, messageBytes: 2048 };
const appearance = { theme: 'dark', language: 'es', reducedMotion: true };
it('negotiates the start shape and applies only validated appearance updates', () => {
  const runtime = connect(true);
  expect(runtime.hello).toEqual({ type: 'ready', phase: 'bootstrap', protocol: 2 });
  const invalid = [{ ...appearance, language: 'fr' }, { ...appearance, theme: 'auto' }, { ...appearance, reducedMotion: 'yes' }, { ...appearance, extra: true }];
  runtime.send(start);
  for (const value of invalid) runtime.send({ ...start, appearance: value });
  runtime.send({ ...start, appearance, unexpected: true });
  expect(runtime.started).not.toHaveBeenCalled();
  runtime.send({ ...start, appearance });
  expect(runtime.started).toHaveBeenCalledTimes(1);
  expect(runtime.root).toMatchObject({ dataset: { theme: 'dark', reducedMotion: 'true' }, lang: 'es' });
  for (const value of invalid) runtime.send({ type: 'appearance', appearance: value });
  expect(runtime.root.dataset).toEqual({ theme: 'dark', reducedMotion: 'true' });
  runtime.send({ type: 'appearance', appearance: { theme: 'light', language: 'en', reducedMotion: false } });
  expect(runtime.root).toMatchObject({ dataset: { theme: 'light', reducedMotion: 'false' }, lang: 'en' });
  expect(runtime.started).toHaveBeenCalledTimes(1);
});
it('accepts the original five-field start from an older host', () => {
  const runtime = connect(false);
  expect(runtime.hello).toEqual({ type: 'ready', phase: 'bootstrap' });
  runtime.send({ ...start, appearance });
  expect(runtime.started).not.toHaveBeenCalled();
  runtime.send(start);
  expect(runtime.started).toHaveBeenCalledTimes(1);
});
it('signals the first trusted interaction once when the embedding page requests it', () => {
  const runtime = connect(true, true);
  expect(runtime.hello.tracksInteraction).toBe(true);
  runtime.send({ ...start, appearance });
  runtime.events.get('pointerdown')!({ isTrusted: false });
  expect(runtime.messages).toHaveBeenCalledTimes(1);
  runtime.events.get('input')!({ isTrusted: true });
  expect(runtime.messages.mock.lastCall).toEqual([JSON.stringify({ type: 'interacted' })]);
  expect(runtime.events.has('pointerdown')).toBe(false);
  expect(runtime.events.has('input')).toBe(false);
});
it('reports the rendered height before revealing a new inline app', () => {
  const runtime = connect(true);
  runtime.send({ ...start, appearance });
  const script = runtime.started.mock.lastCall![0];
  script.onload();
  expect(runtime.messages.mock.calls.slice(-2).map(([message]) => JSON.parse(message))).toEqual([
    { type: 'height', value: 290 }, { type: 'ready', phase: 'rendered' },
  ]);
});
