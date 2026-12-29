import { z } from 'zod';
import { diagnostic, sharedChange, utf8Bytes, type AppLimits } from '@amate/editor/application';

const id = z.int().positive();
const message = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('ready'), phase: z.enum(['bootstrap','loaded','rendered']).optional(), protocol: z.literal(2).optional(), tracksInteraction: z.literal(true).optional() }),
  z.strictObject({ type: z.literal('interacted') }),
  z.strictObject({ type: z.literal('escape') }),
  z.strictObject({ type: z.literal('diagnostic'), text: diagnostic }),
  z.strictObject({ type: z.literal('height'), value: z.int().min(120).max(900) }),
  z.strictObject({ type: z.literal('read-shared'), id }),
  z.strictObject({ type: z.literal('write-shared'), id, change: sharedChange }),
  z.strictObject({ type: z.literal('read-state'), id }),
  z.strictObject({ type: z.literal('write-state'), id, value: z.string().max(32768) }),
]);
export function acceptsHello(event: Pick<MessageEvent, 'source' | 'data' | 'origin'>, child: Window | null, nonce: string, stage: string) {
  return event.origin === 'null' && !!child && event.source === child && stage === 'hello' && event.data === 'amate:hello:' + nonce;
}
export function bridgeReader(limits: AppLimits) {
  let windowStart = 0, count = 0;
  return (data: unknown, now: number) => {
    if (now - windowStart >= 1000) { windowStart = now; count = 0; }
    if (++count > limits.messagesPerSecond || typeof data !== 'string' || data.length > limits.messageBytes ||
        utf8Bytes(data) > limits.messageBytes) throw new Error('La aplicación superó los límites del canal.');
    const value = message.parse(JSON.parse(data));
    if (value.type === 'write-state' || value.type === 'write-shared') {
      const json = value.type === 'write-shared' ? value.change.value : value.value;
      if (utf8Bytes(json) > limits.stateBytes) throw new Error('El estado supera el límite.');
      JSON.parse(json);
    }
    return value;
  };
}
