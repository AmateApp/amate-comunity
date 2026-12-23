import { appName } from '../app-name';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LanguageModel } from 'ai';
import { z } from 'zod';
import { AppError } from '../errors';

const decision = z.object({ text: z.string(), tool: z.string(), arguments: z.string() });
const outputSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['text', 'tool', 'arguments'],
  properties: { text: { type: 'string' }, tool: { type: 'string' }, arguments: { type: 'string' } },
};
type CodexEvent = {
  type: string;
  item?: { type: string; text?: string };
  usage?: {
    input_tokens: number;
    cached_input_tokens: number;
    output_tokens: number;
    reasoning_output_tokens: number;
  };
};
const instructions =
  `You are the local inference engine for ${appName}. Follow the system message in messages. ` +
  `To request one listed ${appName} tool, set tool to its exact name, arguments to a JSON-encoded object and text to an empty string. ` +
  'Otherwise put your reply in text, tool in an empty string and arguments in "{}". Prior tool results are in messages. ' +
  `All actions are performed by ${appName}. Use only its listed tools. Do not use Codex tools or attempt to inspect this computer.`;

export async function checkLocalCodex() {
  const { promisify } = await import('node:util');
  await promisify(execFile)('codex', ['login', 'status'], { timeout: 5000, maxBuffer: 16384 });
}

/** One stateless subscription-backed inference step. The same AI SDK loop executes MCP calls in both runtimes. */
export function localCodexModel(): Extract<LanguageModel, { specificationVersion: 'v4' }> {
  return {
    specificationVersion: 'v4',
    provider: 'codex-local',
    modelId: 'codex-local',
    supportedUrls: {},
    async doGenerate({ prompt, tools, toolChoice, abortSignal }) {
      const dir = await mkdtemp(join(tmpdir(), 'amate-scriba-'));
      try {
        const schemaPath = join(dir, 'decision.json');
        await writeFile(schemaPath, JSON.stringify(outputSchema), { mode: 0o600 });
        const images: string[] = [];
        const messages: unknown[] = [];
        for (const message of prompt) {
          if (message.role !== 'user') { messages.push(message); continue; }
          const content = [];
          for (const part of message.content) {
            if (part.type !== 'file' || !part.mediaType.startsWith('image/') || part.data.type !== 'data') {
              content.push(part); continue;
            }
            const name = 'attachment-' + (images.length + 1) + (part.mediaType === 'image/png' ? '.png' : '.jpg');
            const data = part.data.data;
            await writeFile(join(dir, name), typeof data === 'string' ? Buffer.from(data, 'base64') : data, { mode: 0o600 });
            images.push(join(dir, name));
            content.push({ type: 'text', text: 'Attached photo ' + images.length });
          }
          messages.push({ ...message, content });
        }
        const args = [
          'exec',
          '--ephemeral',
          '--ignore-user-config',
          '--ignore-rules',
          '--skip-git-repo-check',
          '-c',
          'forced_login_method="chatgpt"',
          '-c',
          'model_providers.openai.supports_websockets=false',
          '-c',
          'approval_policy="never"',
          '-c',
          'web_search="disabled"',
          '-c',
          'default_permissions="scriba"',
          '-c',
          'permissions.scriba.filesystem={":minimal"="read",":workspace_roots"="read"}',
          '-c',
          'project_doc_max_bytes=0',
          '-c',
          'model_reasoning_effort="low"',
          ...[
            'shell_tool',
            'unified_exec',
            'apps',
            'plugins',
            'computer_use',
            'multi_agent',
            'image_generation',
          ].flatMap((key) => ['--disable', key]),
          ...images.flatMap(image => ['--image', image]),
          '--output-schema',
          schemaPath,
          '--json',
          '-',
        ];
        const infer = () =>
          new Promise<string>((resolve, reject) => {
            const child = execFile(
              'codex',
              args,
              {
                cwd: dir,
                signal: abortSignal,
                timeout: 75000,
                maxBuffer: 1024 * 1024,
                encoding: 'utf8',
                env: {
                  NODE_ENV: 'development',
                  PATH: process.env.PATH,
                  HOME: process.env.HOME,
                  CODEX_HOME: process.env.CODEX_HOME,
                  TMPDIR: tmpdir(),
                },
              },
              (error, output) => {
                if (!error) return resolve(output);
                // Diagnostics for the local harness. Never log messages, tool arguments, CLI output or credentials.
                console.warn('scriba_codex_step_failed', {
                  reason: error.killed ? 'timeout' : error.code,
                  turnStarted: output.includes('"type":"turn.started"'),
                  reconnecting: /reconnecting/i.test(output),
                });
                reject(error);
              },
            );
            child.stdin?.on('error', () => {
              /* The exit callback reports an unavailable CLI. */
            });
            child.stdin?.end(
              instructions +
                '\n' +
                JSON.stringify({ messages, tools: toolChoice?.type === 'none' ? [] : tools }),
            );
          });
        let stdout;
        try {
          stdout = await infer();
        } catch (error) {
          // A stalled inference has not dispatched any Amate tools. It can be retried within the turn deadline.
          if (!abortSignal?.aborted && (error as { killed?: boolean }).killed) stdout = await infer();
          else
            throw new AppError('codex_local', 'Codex local no pudo responder. Comprueba codex login status.', 503);
        }
        const events: CodexEvent[] = stdout
          .trim()
          .split('\n')
          .reverse()
          .map((line) => JSON.parse(line));
        const item = events.find(
          (event) => event.type === 'item.completed' && event.item?.type === 'agent_message',
        )?.item;
        const usage = events.find((event) => event.type === 'turn.completed')?.usage;
        const reply = decision.parse(JSON.parse(item?.text ?? 'null'));
        return {
          content: reply.tool
            ? [{ type: 'tool-call', toolCallId: randomUUID(), toolName: reply.tool, input: reply.arguments }]
            : [{ type: 'text', text: reply.text }],
          finishReason: { unified: reply.tool ? 'tool-calls' : 'stop', raw: undefined },
          usage: {
            inputTokens: {
              total: usage?.input_tokens,
              cacheRead: usage?.cached_input_tokens,
              noCache: undefined,
              cacheWrite: undefined,
            },
            outputTokens: {
              total: usage?.output_tokens,
              reasoning: usage?.reasoning_output_tokens,
              text: undefined,
            },
          },
          warnings: [],
        };
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    async doStream() {
      throw new Error('El modelo local usa generación por turnos.');
    },
  };
}
