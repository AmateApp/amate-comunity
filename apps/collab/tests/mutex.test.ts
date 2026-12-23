import { describe, expect, it } from 'vitest';
import { DocumentMutex } from '../src/mutex';

describe('document operation serialization', () => {
  it('orders writers for the same document while allowing another document to progress', async () => {
    const mutex = new DocumentMutex();
    const events: string[] = [];
    const release = await mutex.acquire('one');
    const second = mutex.run('one', async () => { events.push('second'); });
    await mutex.run('two', async () => { events.push('independent'); });
    expect(events).toEqual(['independent']);
    release(); await second;
    expect(events).toEqual(['independent', 'second']);
  });
  it('releases failed operations and ignores duplicate releases', async () => {
    const mutex = new DocumentMutex();
    await expect(mutex.run('one', async () => { throw new Error('database failed'); })).rejects.toThrow('database failed');
    const release = await mutex.acquire('one'); release(); release();
    await expect(mutex.run('one', async () => 42)).resolves.toBe(42);
  });
});
