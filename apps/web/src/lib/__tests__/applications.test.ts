import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import * as esbuild from 'esbuild';
import { APP_ENGINE, APP_UI_CATALOG, APP_UI_MODULES, appLimits, appRequest, appSourceSchema, validateAppSize, type AppSource } from '@amate/editor/application';
import { applicationBlock, createDocument, parseMarkdown, readDocument, serializeMarkdown } from '@amate/editor';
import { applicationRuntime } from '../applications/config';
import { compileApplication } from '../applications/compiler';
import { acceptsHello, bridgeReader } from '../applications/bridge';
import { analyzeDocument } from '../knowledge/extract';
import { applicationInputProgress, publicStep, type ScribaEvent } from '../scriba/activity';

const sample: AppSource = { format: 1, title: 'Medidas', entry: 'App.tsx', dependencies: APP_ENGINE.catalog, capabilities: [],
  files: [{ path: 'App.tsx', content: "import React from 'react'; import { value } from './lib/value'; import './style.css'; export default () => <b>{value}</b>;" },
    { path: 'lib/value.ts', content: 'export const value: number = 7;' }, { path: 'style.css', content: 'b { color: green }' }] };

describe('Amate application format and compiler', () => {
  it('bundles static TSX, JS and CSS from the virtual filesystem without evaluating the result', async () => {
    const result = await compileApplication(esbuild, { ...sample, files: [...sample.files, { path: 'inert.js', content: 'throw new Error("no evaluation")' }] });
    expect(result.js).toContain('createRoot'); expect(result.css).toContain('green');
  });
  it('exposes the pinned shadcn registry modules only to manifests that select this catalog', async () => {
    const file = (content: string) => [{ path: 'App.tsx', content }];
    const withImports = Object.entries(APP_UI_MODULES).map(([module, names]) => `import { ${names.join(', ')} } from '@/components/ui/${module}';`).join('\n');
    const files = file(withImports + '\nexport default () => <Card><Button>OK</Button></Card>');
    expect((await compileApplication(esbuild, { ...sample, dependencies: APP_UI_CATALOG, files })).js).toContain('AmateLibraries.ui');
    await expect(compileApplication(esbuild, { ...sample, files })).rejects.toThrow();
    expect(appSourceSchema.safeParse({ ...sample, dependencies: { ...APP_UI_CATALOG, '@amate/shadcn-ui': 'latest' } }).success).toBe(false);
    for (const name of ['@/components/ui/dialog', '@/lib/service', '@radix-ui/react-checkbox', 'shadcn']) {
      await expect(compileApplication(esbuild, { ...sample, dependencies: APP_UI_CATALOG, files: file(`import '${name}'; export default () => null;`) })).rejects.toThrow();
    }
    await expect(compileApplication(esbuild, { ...sample, dependencies: APP_UI_CATALOG,
      files: file("import { Unknown } from '@/components/ui/button'; export default Unknown;") })).rejects.toThrow();
  });
  it.each(['../outside.ts', 'a//b.ts', 'https://a.test/x.js', '/App.tsx', 'node_modules/x.mjs', 'x.html', 'a\\b.ts'])('rejects source path %s', path => {
    expect(appSourceSchema.safeParse({ ...sample, files: [...sample.files, { path, content: '' }] }).success).toBe(false);
  });
  it('rejects duplicate files, undeclared capabilities, dependency ranges, compiler options and identity fields', () => {
    for (const change of [{ capabilities: ['fetch'] }, { dependencies: { ...sample.dependencies, react: 'latest' } },
      { files: [...sample.files, sample.files[0]] }, { entry: 'missing.js' }, { plugins: [] }, { userId: 'x' }])
      expect(appSourceSchema.safeParse({ ...sample, ...change }).success).toBe(false);
    for (const field of ['userId','workspaceId','permissions','bundle'])
      expect(appRequest.safeParse({ action: 'read-state', applicationId: randomUUID(), versionId: randomUUID(), [field]: 'other' }).success).toBe(false);
  });
  it('enforces configured source limits in UTF-8 bytes', () => {
    const limits = { ...appLimits(), fileBytes: 256, files: 1 };
    const source = { ...sample, files: [{ path: 'App.tsx', content: 'á'.repeat(128) }] };
    expect(() => validateAppSize(source, limits)).not.toThrow();
    expect(() => validateAppSize({ ...source, files: [{ ...source.files[0], content: 'á'.repeat(129) }] }, limits)).toThrow();
    expect(() => validateAppSize(sample, limits)).toThrow();
    expect(() => validateAppSize(source, { ...limits, sourceBytes: 200 })).toThrow();
  });
  it.each(["import 'unknown'", "export * from 'node:fs'", "import type { X } from '/unknown'", "import '../outer'", "import('./' + name)",
    "require('react')", "import value = require('module')"])('rejects unresolved or dynamic modules in any virtual file: %s', content => {
    return expect(compileApplication(esbuild, { ...sample, files: [...sample.files, { path: 'unused.ts', content }] })).rejects.toThrow();
  });
  it.each(["@import 'https://example.invalid/a.css';", "p{background:url(https://example.invalid/a.png)}"])('rejects external CSS resources', content => expect(compileApplication(esbuild, { ...sample, files: [...sample.files, { path: 'unused.css', content }] })).rejects.toThrow());
  it('keeps Markdown, Yjs imports and knowledge inert', () => {
    const title = '<script>throw new Error("inert")</script>';
    const ref = { format: 1 as const, applicationId: randomUUID(), versionId: randomUUID(), title, height: 240 };
    const markdown = serializeMarkdown({ type: 'doc', content: [applicationBlock(ref)] });
    const doc = createDocument(markdown); const view = readDocument(doc); doc.destroy();
    expect(view.markdown).toBe(markdown);
    expect(parseMarkdown(markdown).content?.[0]?.type).toBe('applicationBlock');
    expect(JSON.stringify(analyzeDocument('Página', view.sections))).toContain('inert');
    expect(parseMarkdown('```tsx\n' + title + '\n```').content?.[0]?.type).toBe('codeBlock');
    expect(parseMarkdown('```amate-app\n{}\n```').content?.[0]?.type).toBe('codeBlock');
    expect(() => parseMarkdown(title)).toThrow();
  });
});
describe('Ambar application progress', () => {
  it('meters only app tool input and never relays arguments, unfinished files or other tool activity', () => {
    const emitted: ScribaEvent[] = [];
    const progress = applicationInputProgress(e => emitted.push(e));
    progress.start('a','read_document'); progress.delta('a','private'.repeat(300)); progress.end('a');
    progress.start('b','update_application_draft'); progress.delta('b','é'.repeat(512));
    progress.delta('b','sensitive'); progress.delta('b','x'.repeat(600000)); progress.end('b'); progress.delta('b','x'.repeat(1024));
    expect(emitted).toEqual([0,1,512].map(kib => ({ type:'application-input', kib })));
  });
  it('only exposes a saved draft reference on a successful receipt', () => {
    const saved = { applicationId: randomUUID(), draftId: randomUUID(), versionId: null, files: 2 };
    const step = { tool:'create_application_draft', id:1, documentId:'page', blockId:'block', applicationDraft:saved, receipt:{ label:'Quiz' } };
    expect(publicStep({ ...step, state:'running' }).application).toBeUndefined();
    expect(publicStep({ ...step, state:'failed' }).application).toBeUndefined();
    expect(publicStep({ ...step, state:'done' }).application).toEqual({ ...saved, documentId:'page', blockId:'block', title:'Quiz' });
  });
});
describe('app runtime boundary', () => {
  const host = 'https://docs.example.co.uk';
  const config = (origin: string, hosts = host) => applicationRuntime(host, { AMATE_APP_ORIGIN: origin, AMATE_APP_HOSTS: hosts });
  it('requires exact host grants and independent HTTPS sites, including public and private suffixes', () => {
    expect(config('https://apps.example.net')).toBeTruthy();
    for (const origin of [host, 'http://apps.example.net', 'https://run.example.co.uk', 'https://apps.example.net/run','https://u:p@apps.example.net','https://*.example.net'])
      expect(config(origin)).toBeNull();
    expect(config('https://apps.example.net','*')).toBeNull();
    expect(config('https://apps.example.net',host + ',https://other.example.net')).toBeNull();
    const github = 'https://docs.team.github.io';
    expect(applicationRuntime(github, { AMATE_APP_HOSTS:github, AMATE_APP_ORIGIN:'https://run.team.github.io' })).toBeNull();
    expect(applicationRuntime(github, { AMATE_APP_HOSTS:github, AMATE_APP_ORIGIN:'https://other.github.io' })).toBeTruthy();
    expect(applicationRuntime('http://localhost:3080', { AMATE_APP_HOSTS: 'http://localhost:3080', AMATE_APP_ORIGIN: 'http://localhost:3081', AMATE_APP_LOCAL: '1' })).toBeNull();
  });
  it('limits gateway apps to exact private Connect endpoints and honors explicit runtime configuration', () => {
    const tail = 'https://editor.example.ts.net';
    const gateway = (provider: string, url: string, origin = '', editor = url) =>
      applicationRuntime(editor, { AMATE_CONNECT_PROVIDER: provider, AMATE_APP_HOSTS: url, AMATE_APP_ORIGIN: origin });
    for (const provider of ['tailscale', 'proxy']) {
      expect(gateway(provider, tail)?.origin).toBe(tail + '/_amate/apps');
      expect(gateway(provider, tail, '', host)).toBeNull();
      expect(gateway(provider, tail, tail)).toBeNull();
      expect(gateway(provider, tail, host)?.origin).toBe(host);
      for (const invalid of [host, tail + '.example.org', tail + ':443', tail + '/run', tail + ',' + host, 'http://editor.example.ts.net'])
        expect(gateway(provider, invalid)).toBeNull();
    }
    expect(gateway('cloudflare', tail)).toBeNull();
    expect(gateway('lan', 'https://192.168.0.2')?.origin).toBe('https://192.168.0.2/_amate/apps');
    expect(gateway('lan', 'https://192.168.example.net')).toBeNull();
    expect(gateway('lan', 'https://172.32.1.1')).toBeNull();
  });
  it('binds the exact child and protocol stage and rejects unsupported or oversized messages', () => {
    const child = {} as Window, nonce = randomUUID();
    const hello = { origin: 'null', source: child, data: 'amate:hello:' + nonce };
    expect(acceptsHello(hello, child, nonce, 'hello')).toBe(true);
    expect(acceptsHello({ ...hello, origin: host }, child, nonce, 'hello')).toBe(false);
    expect(acceptsHello(hello, {} as Window, nonce, 'hello')).toBe(false);
    expect(acceptsHello(hello, child, nonce, 'running')).toBe(false);
    const limits = { ...appLimits(), messagesPerSecond: 2 };
    const read = bridgeReader(limits);
    expect(read('{"type":"ready"}', 1000).type).toBe('ready');
    expect(bridgeReader(limits)('{"type":"ready","phase":"loaded"}', 1000)).toEqual({ type:'ready', phase:'loaded' });
    expect(bridgeReader(limits)('{"type":"interacted"}', 1000)).toEqual({ type:'interacted' });
    expect(read('{"type":"height","value":120}', 1001).type).toBe('height');
    expect(() => read('{"type":"ready"}', 1999)).toThrow();
    for (const value of [null, [], '{"type":"http"}','{"type":"ready","phase":"publish"}','{"type":"interacted","key":"A"}','{"type":"read-state","id":1,"userId":"other"}','{"type":"height","value":901}', 'a'.repeat(limits.messageBytes + 1)])
      expect(() => bridgeReader(limits)(value, 2000)).toThrow();
  });
});

it('accepts bounded shared changes and never lets the frame supply authority or select another app', () => {
  const read = bridgeReader(appLimits());
  const change = { scope: 'submission', expectedRevision: 0, managedRevision: 3, value: '{"vote":2}' };
  const write = { type: 'write-shared', id: 2, change };
  expect(read(JSON.stringify({ type: 'read-shared', id: 1 }), 0).type).toBe('read-shared');
  expect(read(JSON.stringify(write), 0)).toEqual(write);
  for (const invalid of [{ userId: 'other' }, { canManage: true }, { applicationId: randomUUID() }, { recipient: randomUUID() },
    { scope: 'delivery' }, { scope: 'unknown' }, { expectedRevision: -1 }, { value: '{' }, { value: JSON.stringify('Ω'.repeat(8192)) }]) {
    expect(() => read(JSON.stringify({ ...write, change: { ...change, ...invalid } }), 0)).toThrow();
  }
  expect(appSourceSchema.safeParse({ ...sample, capabilities: ['shared-state', 'shared-state'] }).success).toBe(false);
});
