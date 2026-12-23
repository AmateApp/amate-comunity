const model = process.env.OLLAMA_MODEL;
const base = process.env.OLLAMA_BASE_URL.replace(/\/$/, '');
const response = await fetch(base + '/models', { redirect: 'error', signal: AbortSignal.timeout(10000) });
if (!response.ok) throw new Error('No se pudo consultar Ollama desde Server.');
const { data } = await response.json();
if (!data.some(item => item.id === model)) {
  throw new Error('Ollama no tiene instalado el modelo elegido en OLLAMA_MODEL.');
}
console.log('Ambar · Ollama ·', model);
