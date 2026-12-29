// Runs before any application code. Only the embedding window can establish the private port.
(() => {
  const params = new URL(location.href).searchParams;
  const host = params.get('host'), notifyLoaded = params.get('ready') === 'loaded';
  const synchronized = notifyLoaded && params.get('protocol') === '2';
  const tracksInteraction = synchronized && params.get('activity') === '1';
  const nonce = location.hash.slice(1);
  if (parent === window || !host || !/^[a-f0-9-]{36}$/.test(nonce)) return;
  // The fixed bootstrap carries its own typeface so the document can render without a network request.
  function addFont(name, encoded, weight) {
    const bytes = Uint8Array.from(atob(encoded), byte => byte.charCodeAt(0));
    document.fonts.add(new FontFace(name, bytes, { weight }));
  }
  addFont('Manrope', '__MANROPE_WOFF2__', '400 600');
  addFont('JetBrains Mono', '__MONO_WOFF2__', '400');
  let stage = 'probe';
  const handshake = event => {
    if (event.source !== parent || event.origin !== host) return;
    if (stage === 'probe' && event.data === 'amate:probe' && event.ports.length === 0) {
      stage = 'bind';
      parent.postMessage('amate:hello:' + nonce, host);
      return;
    }
    if (stage !== 'bind' || event.data !== 'amate:bind:' + nonce || event.ports.length !== 1) return;
    window.removeEventListener('message', handshake);
    stage = 'start';
    const port = event.ports[0];
    const pending = new Map();
    let seq = 0, maxState = 0, maxMessage = 0;
    const send = data => port.postMessage(JSON.stringify(data));
    const report = text => send({ type: 'diagnostic', text: String(text).slice(0,600) || 'Error' });
    function request(type, value) {
      if (pending.size >= 4) return Promise.reject(new Error('Busy'));
      const id = ++seq;
      return new Promise((resolve, reject) => {
        const message = JSON.stringify(type === 'write-shared' ? { type, id, change: value } : { type, id, value });
        if (message.length > maxMessage || new TextEncoder().encode(message).length > maxMessage) { reject(new Error('Message too large')); return; }
        const timer = setTimeout(() => { pending.delete(id); reject(new Error('Request timed out')); }, 15000);
        pending.set(id, { resolve, reject, timer });
        port.postMessage(message);
      });
    }
    function serialize(value) {
      const json = JSON.stringify(value);
      if (typeof json !== 'string' || new TextEncoder().encode(json).length > maxState) throw new Error('Invalid state');
      return json;
    }
    // One authorized read per burst, even with multiple subscribers. An invalidation
    // while a read is pending queues another read so older replies never win.
    const subscribers = new Set();
    let refreshing = false, dirty = false, refreshTimer;
    const readShared = async () => JSON.parse(await request('read-shared'));
    function invalidate(delay = 100) {
      if (stage !== 'running' || !subscribers.size) return;
      dirty = true;
      if (refreshing || refreshTimer) return;
      refreshTimer = setTimeout(async () => {
        refreshTimer = undefined;
        if (!subscribers.size) return;
        dirty = false;
        refreshing = true;
        try {
          const snapshot = await readShared();
          for (const sub of subscribers) sub.receive(snapshot);
        } catch (error) {
          for (const sub of subscribers) sub.error?.(error);
        } finally {
          refreshing = false;
          if (dirty) invalidate();
        }
      }, delay);
    }
    const shared = synchronized && params.get('shared') === '1' ? Object.freeze({
      read: readShared,
      subscribe(receive, error) {
        const sub = { receive, error };
        subscribers.add(sub);
        invalidate(0);
        return () => { subscribers.delete(sub); };
      },
      async write(change) {
        const result = JSON.parse(await request('write-shared', { ...change, value: serialize(change.value) }));
        invalidate();
        return result.applied;
      },
    }) : null;
    function validAppearance(value) {
      return value && typeof value === 'object' && Object.keys(value).length === 3 &&
        (value.theme === 'dark' || value.theme === 'light') &&
        (value.language === 'en' || value.language === 'es') && typeof value.reducedMotion === 'boolean';
    }
    function applyAppearance(value) {
      const root = document.documentElement;
      root.dataset.theme = value.theme; root.style.colorScheme = value.theme;
      root.lang = value.language; root.dataset.reducedMotion = String(value.reducedMotion);
    }
    let sizeObserver, renderObserver, scriptUrl;
    port.onmessage = ({ data }) => {
      if (stage === 'start') {
        if (!data || data.type !== 'start' || typeof data.js !== 'string' || typeof data.css !== 'string' ||
          Object.keys(data).length !== (synchronized ? 6 : 5) || (synchronized && !validAppearance(data.appearance)) || data.js.length + data.css.length > 1048576 ||
          !Number.isSafeInteger(data.stateBytes) || data.stateBytes < 64 || data.stateBytes > 32768 ||
          !Number.isSafeInteger(data.messageBytes) || data.messageBytes < 1024 || data.messageBytes > 131072) return;
        if (synchronized) applyAppearance(data.appearance);
        stage = 'running'; maxState = data.stateBytes; maxMessage = data.messageBytes;
        if (tracksInteraction) {
          const inputs = ['pointerdown', 'keydown', 'click', 'input'];
          const interacted = event => {
            if (!event.isTrusted) return;
            for (const input of inputs) window.removeEventListener(input, interacted, true);
            send({ type: 'interacted' });
          };
          for (const input of inputs) window.addEventListener(input, interacted, true);
        }
        Object.defineProperty(window, 'amate', { value: Object.freeze({
          readState: async () => { const value = await request('read-state'); return value === null ? null : JSON.parse(value); },
          writeState: async value => { await request('write-state', serialize(value)); },
          shared,
        }) });
        if (synchronized) window.addEventListener('keydown', event => {
          if (event.isTrusted && event.key === 'Escape' && !event.defaultPrevented && !event.repeat) send({ type: 'escape' });
        });
        window.addEventListener('error', e => report(e.message));
        window.addEventListener('unhandledrejection', e => report(e.reason instanceof Error ? e.reason.message : 'Promise rejected'));
        const style = document.createElement('style'); style.textContent = data.css; document.head.append(style);
        let lastHeight = 0;
        function reportHeight() {
          const body = document.body, style = getComputedStyle(body);
          const value = Math.max(120, Math.min(900, Math.ceil(body.getBoundingClientRect().height +
            parseFloat(style.marginTop) + parseFloat(style.marginBottom))));
          if (value !== lastHeight) { lastHeight = value; send({ type: 'height', value }); }
        }
        const program = document.createElement('script');
        scriptUrl = URL.createObjectURL(new Blob([data.js], { type: 'text/javascript' }));
        program.src = scriptUrl;
        program.onload = () => {
          URL.revokeObjectURL(scriptUrl);
          if (!synchronized) { if (notifyLoaded) send({ type: 'ready', phase: 'loaded' }); return; }
          const root = document.getElementById('app');
          const hasOutput = () => {
            if (!root.childElementCount && !root.textContent.trim()) return;
            renderObserver?.disconnect();
            reportHeight();
            send({ type: 'ready', phase: 'rendered' });
          };
          renderObserver = new MutationObserver(hasOutput);
          renderObserver.observe(root, { childList: true, subtree: true, characterData: true });
          hasOutput();
        };
        program.onerror = () => { URL.revokeObjectURL(scriptUrl); report('Script load failed'); };
        sizeObserver = new ResizeObserver(reportHeight);
        sizeObserver.observe(document.body);
        document.body.append(program);
        return;
      }
      if (stage === 'running' && shared && data?.type === 'shared-changed') { invalidate(); return; }
      if (stage === 'running' && synchronized && data?.type === 'appearance' && Object.keys(data).length === 2 && validAppearance(data.appearance)) {
        applyAppearance(data.appearance); return;
      }
      if (stage !== 'running' || typeof data !== 'string' || data.length > maxMessage || new TextEncoder().encode(data).length > maxMessage) return;
      let reply;
      try { reply = JSON.parse(data); } catch { return; }
      if (!reply || Object.keys(reply).length !== 4 || reply.type !== 'result' || !Number.isSafeInteger(reply.id) || typeof reply.ok !== 'boolean' ||
        !(typeof reply.value === 'string' || reply.value === null)) return;
      const item = pending.get(reply.id);
      if (!item) return;
      pending.delete(reply.id); clearTimeout(item.timer);
      if (reply.ok) item.resolve(reply.value); else item.reject(new Error('State unavailable'));
    };
    window.addEventListener('pagehide', () => {
      stage = 'closed'; sizeObserver?.disconnect(); renderObserver?.disconnect(); port.close();
      clearTimeout(refreshTimer); subscribers.clear();
      if (scriptUrl) URL.revokeObjectURL(scriptUrl);
      for (const item of pending.values()) clearTimeout(item.timer);
      pending.clear();
    }, { once: true });
    send(synchronized ? { type: 'ready', phase: 'bootstrap', protocol: 2, ...(tracksInteraction && { tracksInteraction: true }) } : notifyLoaded ? { type: 'ready', phase: 'bootstrap' } : { type: 'ready' });
  };
  window.addEventListener('message', handshake);
})();
