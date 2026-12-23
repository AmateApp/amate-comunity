const endpoint = new URL('/api/maintenance/jobs', process.env.AMATE_INTERNAL_WEB_URL);
async function run(url = endpoint) {
  const response = await fetch(url, {
    headers: { authorization: 'Bearer ' + process.env.CRON_SECRET },
    redirect: 'error',
    signal: AbortSignal.timeout(185000),
  });
  await response.body?.cancel();
  if (!response.ok) throw new Error('Maintenance HTTP ' + response.status);
  if (url === endpoint) console.info(JSON.stringify({ event: 'maintenance_complete' }));
}
if (process.argv.includes('--loop')) {
  const { setTimeout: delay } = await import('node:timers/promises');
  if (process.env.AMATE_STORAGE_SYNC === '1') {
    const storage = new URL('?storage', endpoint);
    void (async () => {
      for (;;) {
        try { await run(storage); }
        catch { console.warn('Storage sync deferred'); }
        await delay(15000);
      }
    })();
  }
  for (;;) {
    try {
      await run();
      await delay(24 * 3600_000);
    } catch (err) {
      console.error('Maintenance deferred', err.message);
      await delay(60_000);
    }
  }
} else {
  await run();
}
