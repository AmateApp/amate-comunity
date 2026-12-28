import { afterEach, expect, it, vi } from 'vitest';
import { discoverHostModels, verifyServerModel } from '../scriba/server-ollama';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('discovers Docker Desktop models without switching the configured endpoint', async () => {
  vi.stubEnv('OLLAMA_BASE_URL', 'http://ollama:11434/v1');
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ data: [{ id: 'llama:8b' }, { id: 'bad\nENV=1' }] }))
    .mockRejectedValueOnce(new Error('no gateway'));
  vi.stubGlobal('fetch', fetch);
  expect(await discoverHostModels()).toEqual(['llama:8b']);
  expect(fetch).toHaveBeenCalledWith('http://host.docker.internal:11434/v1/models', expect.objectContaining({ redirect: 'error' }));
  expect(await discoverHostModels()).toEqual([]);
  vi.stubEnv('OLLAMA_BASE_URL', 'http://private:11434/v1');
  expect(await discoverHostModels()).toEqual([]);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it.each([{ capabilities: [] }, { capabilities: ['tools'], remote_host: 'cloud' }])(
  'rejects unsuitable models before sending a prompt', async info => {
    const fetch = vi.fn().mockResolvedValue(Response.json(info));
    vi.stubGlobal('fetch', fetch);
    await expect(verifyServerModel('demo')).rejects.toMatchObject({ code: 'scriba_models' });
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);

it('requires an assistant response from the configured model, beyond catalog availability', async () => {
  vi.stubEnv('OLLAMA_BASE_URL', 'http://private:11434/v1/');
  const info = () => Response.json({ capabilities: ['tools'] });
  const fetch = vi.fn().mockResolvedValueOnce(info()).mockResolvedValueOnce(Response.json({ choices: [] }))
    .mockResolvedValueOnce(info()).mockResolvedValueOnce(Response.json({ choices: [{ message: { role: 'assistant', content: 'OK' } }] }));
  vi.stubGlobal('fetch', fetch);
  await expect(verifyServerModel('demo')).rejects.toMatchObject({ code: 'scriba_ollama_unavailable' });
  await verifyServerModel('demo');
  expect(fetch.mock.calls[3][0]).toBe('http://private:11434/v1/chat/completions');
  expect(JSON.parse(fetch.mock.calls[3][1].body).model).toBe('demo');
});
