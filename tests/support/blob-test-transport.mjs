import { createRequire } from 'node:module';
// This file is preloaded only by the test server. Product code has no test transport.
const web = createRequire(new URL('../../apps/web/package.json', import.meta.url));
const sdk = createRequire(web.resolve('@vercel/blob'));
const { Agent, setGlobalDispatcher } = sdk('undici');
const target = new URL(process.env.BLOB_TEST_URL);
if (!['127.0.0.1', 'localhost'].includes(target.hostname) || process.env.BLOB_READ_WRITE_TOKEN !== 'vercel_blob_rw_brandingtest_disposable') throw new Error('Disposable Blob transport requires an owned loopback API');
const agent = new Agent();
setGlobalDispatcher({
  dispatch(options, handler) {
    if (String(options.origin) === 'https://brandingtest.private.blob.vercel-storage.com') options = { ...options, origin: target.origin, path: `/objects${options.path}` };
    else if (String(options.origin).endsWith('.blob.vercel-storage.com') || (String(options.origin) === 'https://vercel.com' && options.path.startsWith('/api/blob'))) throw new Error('External Blob requests are disabled in browser tests');
    return agent.dispatch(options, handler);
  },
  close: (...args) => agent.close(...args), destroy: (...args) => agent.destroy(...args),
});
