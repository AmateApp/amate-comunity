import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';

const bootstrap = readFileSync(new URL('../../../../app-runtime/bootstrap.js', import.meta.url), 'utf8')
  .replace('__MANROPE_WOFF2__', '').replace('__MONO_WOFF2__', '');

// Exercise the unbundled script actually served with the runtime CSP, including its exact start envelope.
function connect(synchronized: boolean, trackInteraction = false, shared = false) {
  const nonce = randomUUID(), origin = 'https://host.example';
  const parent = { postMessage: vi.fn() }, root = { dataset: {}, style: {}, lang: '' };
  const events = new Map<string, (event: unknown) => void>();
  const window = { addEventListener: (name: string, callback: (event: unknown) => void) => events.set(name, callback),
    removeEventListener: (name: string) => events.delete(name) };
  const document = { fonts: { add: vi.fn() }, documentElement: root, createElement: () => ({}),
    getElementById: () => ({ childElementCount: 1 }), head: { append: vi.fn() },
    body: { append: vi.fn(), getBoundingClientRect: () => ({ height: 268 }) } };
  const port = { onmessage: undefined as ((event: { data: unknown }) => void) | undefined, postMessage: vi.fn(), close: vi.fn() };
  runInNewContext(bootstrap, { location: new URL('https://runtime.example/run?host=' + origin + '&ready=loaded' + (synchronized ? '&protocol=2' : '') + (shared ? '&shared=1' : '') + (trackInteraction ? '&activity=1' : '') + '#' + nonce),
    parent, window, document, URL, atob, Blob, TextEncoder, clearTimeout, setTimeout, FontFace: class {}, ResizeObserver: class { observe() {} disconnect() {} },
    MutationObserver: class { observe() {} disconnect() {} }, getComputedStyle: () => ({ marginTop: '10px', marginBottom: '12px' }) });
  const handshake = events.get('message')!;
  handshake({ source: parent, origin, data: 'amate:probe', ports: [] });
  handshake({ source: parent, origin, data: 'amate:bind:' + nonce, ports: [port] });
  type RuntimeApi = { shared: null | {
    subscribe: (receive: (value: unknown) => void) => () => void;
    write: (change: unknown) => Promise<boolean>;
  } };
  return { api: () => (window as typeof window & { amate: RuntimeApi }).amate, root, events, messages: port.postMessage, send: (data: unknown) => port.onmessage!({ data }), started: document.body.append, hello: JSON.parse(port.postMessage.mock.calls[0][0]) };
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

it('coalesces shared state reads, refreshes after conflicts and releases subscriptions', async () => {
  vi.useFakeTimers();
  try {
    const isolated = connect(true);
    isolated.send({ ...start, appearance });
    expect(isolated.api().shared).toBeNull();
    const runtime = connect(true, true, true);
    runtime.send({ ...start, appearance });
    const shared = runtime.api().shared!, receive = vi.fn();
    const reply = (id: number, value: object) => runtime.send(JSON.stringify({ type: 'result', id, ok: true, value: JSON.stringify(value) }));
    const last = () => JSON.parse(runtime.messages.mock.lastCall![0]);
    const stop = shared.subscribe(receive);
    await vi.advanceTimersByTimeAsync(1);
    expect(last()).toEqual({ type: 'read-shared', id: 1 });
    runtime.send({ type: 'shared-changed' });
    runtime.send({ type: 'shared-changed' });
    await vi.advanceTimersByTimeAsync(300);
    expect(last().id).toBe(1);
    reply(1, { count: 1 });
    await vi.advanceTimersByTimeAsync(150);
    expect(last()).toEqual({ type: 'read-shared', id: 2 });
    reply(2, { count: 2 });
    await vi.advanceTimersByTimeAsync(1);
    expect(receive.mock.calls).toEqual([[{ count: 1 }], [{ count: 2 }]]);
    const change = { scope: 'entry', expectedRevision: 1, value: { count: 2 } };
    const result = shared.write(change);
    expect(last()).toEqual({ type: 'write-shared', id: 3, change: { ...change, value: '{"count":2}' } });
    reply(3, { applied: false });
    await expect(result).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(150);
    expect(last()).toEqual({ type: 'read-shared', id: 4 });
    stop();
    reply(4, { count: 3 });
    runtime.send({ type: 'shared-changed' });
    await vi.advanceTimersByTimeAsync(150);
    expect(receive).toHaveBeenCalledTimes(2);
    expect(last().id).toBe(4);
  } finally { vi.useRealTimers(); }
});
