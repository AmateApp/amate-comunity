import { setTimeout as delay } from 'node:timers/promises';

for (let i = 0; i < 15; i++) {
  const response = await fetch('http://prometheus:9090/api/v1/query?query=probe_success').catch(() => null);
  const probes = response?.ok ? (await response.json()).data.result : [];
  const ready = probes.length === 5 && probes.every(probe => probe.value[1] === '1');
  if (ready || i === 14) {
    for (const probe of probes) console.log(probe.metric.instance, probe.value[1]);
    if (!ready) throw new Error('One or more of the five probes failed.');
    break;
  }
  await delay(2000);
}
