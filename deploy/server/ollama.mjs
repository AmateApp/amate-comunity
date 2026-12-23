const model = process.env.OLLAMA_MODEL;
const base = process.env.OLLAMA_BASE_URL.replace(/\/$/, '');
const response = await fetch(base + '/models', { redirect: 'error', signal: AbortSignal.timeout(10000) });
if (!response.ok) throw new Error('Amate Server could not reach Ollama.');
const { data } = await response.json();
if (!data.some(item => item.id === model)) {
  throw new Error('Install the model selected by OLLAMA_MODEL in Ollama.');
}
console.log('Amber · Ollama ·', model);
