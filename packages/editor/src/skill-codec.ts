import type { JSONContent } from '@tiptap/core';
import { isAlias, isMap, isNode, isScalar, parseDocument } from 'yaml';
import { InvalidMarkdownError, markdownManager, parseMarkdown, serializeMarkdown } from './schema';
import { isPackageLink, nodeText } from './skill-nodes';

/** Bump when the same document would produce different file text. Readers rebuild older projections. */
export const SKILL_CODEC_VERSION = 2;
export type SkillFormat = 'markdown' | 'code' | 'binary';
export type SkillMetadata = { name?: string; description?: string; license?: string };
export type SkillDiagnostic = { part: string; message: string; severity: 'error' | 'info' };
export const skillTextNode = (type: string, text: string, attrs?: JSONContent['attrs']): JSONContent => ({
  type,
  ...(attrs && { attrs }),
  ...(text && { content: [{ type: 'text', text }] }),
});
export const skillNamePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const frontmatter = /^(?:\uFEFF)?---[ \t]*\n([\s\S]*?)^(?:---|\.\.\.)[ \t]*(?=\n|$)/m;
const fields = ['name', 'description', 'license', 'compatibility', 'allowed-tools'] as const;

export function skillProperties(source: string) {
  const match = frontmatter.exec(source);
  const yaml = match?.index === 0 ? match[1]! : '';
  const parsed = parseDocument(yaml, { prettyErrors: false, strict: true });
  const messages: string[] = [];
  const values: Record<string, string> = {};
  if (!match || match.index !== 0 || match[0].length !== source.length) messages.push('frontmatter');
  if (parsed.errors.length || !isMap(parsed.contents))
    messages.push(...parsed.errors.map((error) => error.message.slice(0, 160)), 'YAML');
  if (isMap(parsed.contents)) {
    for (const key of fields) {
      const node = parsed.contents.get(key, true);
      const field = isAlias(node) ? node.resolve(parsed) : node;
      if (isScalar(field) && typeof field.value === 'string') values[key] = field.value;
      else if (field !== undefined) messages.push(key);
    }
    const metadata = parsed.contents.get('metadata', true);
    if (
      metadata !== undefined &&
      (!isMap(metadata) ||
        metadata.items.some(
          ({ key, value }) =>
            !isScalar(key) || typeof key.value !== 'string' || !isScalar(value) || typeof value.value !== 'string',
        ))
    )
      messages.push('metadata');
  }
  if (!skillNamePattern.test(values.name ?? '') || (values.name?.length ?? 0) > 64) messages.push('name');
  if (!values.description?.trim() || Array.from(values.description).length > 1024) messages.push('description');
  if (values.compatibility && Array.from(values.compatibility).length > 500) messages.push('compatibility');
  return {
    values,
    messages: [...new Set(messages)],
    yaml,
    parsed,
    editableFields: !source ||
      !!match &&
      match.index === 0 &&
      match[0] === source &&
      !parsed.errors.length &&
      (isMap(parsed.contents) || parsed.contents === null),
  };
}

/** Edit one scalar in place so comments, unfamiliar keys and complex sibling fields survive. */
export function setSkillProperty(source: string, key: (typeof fields)[number], value: string): string {
  if (!source) return '---\n' + key + ': ' + JSON.stringify(value) + '\n---';
  const { parsed, yaml, editableFields } = skillProperties(source);
  if (!editableFields) throw new InvalidMarkdownError('Corrige primero las propiedades YAML.');
  const start = source.indexOf('\n') + 1;
  const current = isMap(parsed.contents) ? parsed.contents.get(key, true) : null;
  const range = isNode(current) ? current.range : null;
  const scalar = JSON.stringify(value);
  if (!range)
    return source.slice(0, start + yaml.length) + key + ': ' + scalar + '\n' + source.slice(start + yaml.length);
  const old = yaml.slice(range[0], range[1]);
  return source.slice(0, start + range[0]) + scalar + (old.endsWith('\n') ? '\n' : '') + source.slice(start + range[1]);
}

function preserved(raw: string) {
  return skillTextNode('skillSource', raw.replace(/\n+$/, ''));
}

type Cell = { tokens: Token[] };
type Token = {
  type: string;
  raw: string;
  text?: string;
  lang?: string;
  tokens?: Token[];
  items?: Token[];
  header?: Cell[];
  rows?: Cell[][];
};

function children(token: Token) {
  return (
    token.tokens ??
    token.items ??
    (token.header ? [...token.header, ...(token.rows ?? []).flat()].flatMap((cell) => cell.tokens) : [])
  );
}
function decodeBlock(token: Token): JSONContent[] {
  const raw = token.raw.replace(/\n+$/, '');
  if (
    token.type === 'html' ||
    token.type === 'def' ||
    /^(?: {0,3}:::+|\[\^[^\]]+\]:)/m.test(raw) ||
    /^(?:[ >\t-]*)(?:~~~+|\x60{3,})\s*(?:amate\S*|mermaid)\b/im.test(raw)
  )
    return [preserved(raw)];
  // Inline HTML, reference-style links and wikilinks have meaning that the
  // ordinary link/HTML parser cannot round-trip. Keep just those spans editable.
  const parts: string[] = [];
  let prefix = 'AMATESOURCE';
  while (raw.includes(prefix)) prefix += 'X';
  const mask = (value: string) => prefix + String(parts.push(value)) + 'END';
  function visit(item: Token): string {
    if (
      item.type === 'html' ||
      ((item.type === 'link' || item.type === 'image') && /^!?\[/.test(item.raw) && !item.raw.includes(']('))
    )
      return mask(item.raw);
    if (item.type === 'text' && !item.tokens?.length)
      return item.raw.replace(/\[\[[^\]\n]+\]\]|\[\^[^\]\n]+\]|\[[^\]\n]*\]\{[^}\n]+\}/g, mask);
    let result = '',
      cursor = 0;
    for (const child of children(item)) {
      const at = item.raw.indexOf(child.raw, cursor);
      if (at < 0) continue;
      result += item.raw.slice(cursor, at) + visit(child);
      cursor = at + child.raw.length;
    }
    return result + item.raw.slice(cursor);
  }
  try {
    const json = parseMarkdown(visit(token).replace(/\n+$/, ''), true);
    const restore = (node: JSONContent): JSONContent[] => {
      if (node.text && parts.length)
        return node.text
          .split(new RegExp('(' + prefix + '\\d+END)', 'g'))
          .filter(Boolean)
          .map((text) => {
            const index = new RegExp('^' + prefix + '(\\d+)END$').exec(text);
            return index ? skillTextNode('skillInline', parts[Number(index[1]) - 1]!) : { ...node, text };
          });
      return [{ ...node, ...(node.content && { content: node.content.flatMap(restore) }) }];
    };
    const nodes = json.content!.flatMap(restore);
    // A tokenizer may consume an unsupported block without producing a node.
    const rendered = serializeMarkdown({ type: 'doc', content: nodes });
    if (raw.trim() && !rendered.trim()) return [preserved(raw)];
    // Fenced code may have an info string or contain the serializer's own fence.
    if (token.type === 'code') {
      const tokens = markdownManager.instance.lexer(rendered).filter((t) => t.type !== 'space');
      if (
        tokens.length !== 1 ||
        tokens[0]?.type !== 'code' ||
        tokens[0].text !== token.text ||
        tokens[0].lang !== token.lang
      )
        return [preserved(raw)];
    }
    return nodes;
  } catch (error) {
    if (!(error instanceof InvalidMarkdownError)) throw error;
    return [preserved(raw)];
  }
}

export function decodeSkillText(source: string, format: Exclude<SkillFormat, 'binary'>, filename = ''): JSONContent {
  if (new TextEncoder().encode(source).length > 2 * 1024 * 1024 || source.includes('\0'))
    throw new InvalidMarkdownError('Archivo de texto no válido o superior a 2 MiB.');
  if (format === 'code')
    return {
      type: 'doc',
      content: [
        skillTextNode('skillCode', source, { language: filename.split('.').pop()?.slice(0, 100) || 'plaintext' }),
      ],
    };
  let body = source.replace(/\r\n?/g, '\n');
  const content: JSONContent[] = [];
  if (/^(?:\uFEFF)?---[ \t]*(?:\n|$)/.test(body)) {
    const properties = frontmatter.exec(body)?.[0] ?? body;
    content.push(skillTextNode('skillProperties', properties));
    body = body.slice(properties.length);
  } else if (filename === 'SKILL.md') content.push(skillTextNode('skillProperties', ''));
  let offset = 0;
  for (const token of markdownManager.instance.lexer(body)) {
    const at = body.indexOf(token.raw, offset);
    if (at === -1) {
      if (body.slice(offset).trim()) content.push(preserved(body.slice(offset)));
      offset = body.length;
      break;
    }
    if (body.slice(offset, at).trim()) content.push(preserved(body.slice(offset, at)));
    offset = at + token.raw.length;
    if (token.type !== 'space') content.push(...decodeBlock(token as Token));
  }
  if (body.slice(offset).trim()) content.push(preserved(body.slice(offset)));
  // Properties are edited through their fields. Leave a line for the body.
  if (content.every((node) => node.type === 'skillProperties')) content.push({ type: 'paragraph' });
  return { type: 'doc', content };
}

const meaning = (markdown: string) =>
  JSON.stringify(decodeSkillText(markdown, 'markdown').content, (key, value) =>
    key === 'blockId' || key === 'sectionId' ? undefined : value,
  );
const plainBlocks = new Map<string, string>();

/**
 * The shared serializer escapes defensively and pads tables. Agents read this text
 * literally, so drop each escape whose removal leaves the block's meaning intact.
 */
function plainMarkdown(source: string) {
  const markdown = source.replace(/^\n+|\n+$/g, '');
  const padded = /^\|.*\|$/m.test(markdown);
  const escape = /&(?:amp|lt|gt);|\\[~_$]/g;
  if (!padded && !escape.test(markdown)) return markdown;
  const known = plainBlocks.get(markdown);
  if (known !== undefined) return known;
  const expected = meaning(markdown);
  const unescaped = (value: string) =>
    ({ '&amp;': '&', '&lt;': '<', '&gt;': '>' })[value] ?? value.slice(1);
  let result = markdown;
  if (padded) {
    const compact = markdown.replace(/ {2,}\|/g, ' |').replace(/-{4,}/g, '---');
    if (meaning(compact) === expected) result = compact;
  }
  const all = result.replace(escape, unescaped);
  if (meaning(all) === expected) result = all;
  else {
    // Keep only the escapes that this block needs.
    const found = [...result.matchAll(escape)];
    if (found.length <= 64)
      for (const match of found.reverse()) {
        const next =
          result.slice(0, match.index) + unescaped(match[0]) + result.slice(match.index + match[0].length);
        if (meaning(next) === expected) result = next;
      }
  }
  if (plainBlocks.size >= 2000) plainBlocks.clear();
  plainBlocks.set(markdown, result);
  return result;
}

export function skillFileContent(json: JSONContent, format: SkillFormat) {
  const nodes = json.content ?? [];
  const [first, ...rest] = nodes;
  if (format !== 'markdown') {
    if (
      first?.type !== (format === 'code' ? 'skillCode' : 'skillBinary') ||
      rest.some((n) => n.type !== 'paragraph' || n.content?.length)
    )
      throw new InvalidMarkdownError('El recurso necesita su bloque de archivo.');
    return format === 'binary' ? String(first.attrs?.digest) : nodeText(first);
  }
  const hasPrivateBlock = (node: JSONContent): boolean =>
    ['skillCode', 'skillBinary', 'applicationBlock', 'databaseBlock', 'voiceNote'].includes(node.type!) ||
    (node.type === 'codeBlock' && node.attrs?.language === 'amate') ||
    (node.content?.some(hasPrivateBlock) ?? false);
  if (nodes.some(hasPrivateBlock))
    throw new InvalidMarkdownError('Usa un bloque de fuente visible dentro del archivo portable.');
  const portable = nodes.filter((node) => node.type !== 'skillProperties' || node.content?.length);
  while (portable.at(-1)?.type === 'paragraph' && !portable.at(-1)!.content?.length) portable.pop();
  return portable
    .map((node) => {
      const markdown = serializeMarkdown({ type: 'doc', content: [node] });
      return node.type === 'skillProperties' || node.type === 'skillSource' ? markdown : plainMarkdown(markdown);
    })
    .join('\n\n');
}

export function inspectSkill(json: JSONContent, entry: boolean) {
  const metadata: SkillMetadata = {};
  const diagnostics: SkillDiagnostic[] = [];
  const links = new Set<string>();
  const nodes = json.content ?? [];
  if (entry) {
    const { values, messages } = skillProperties(nodes[0]?.type === 'skillProperties' ? nodeText(nodes[0]) : '');
    for (const key of ['name', 'description', 'license'] as const)
      if (values[key])
        metadata[key] = Array.from(values[key])
          .slice(0, key === 'name' ? 64 : 1024)
          .join('');
    for (const message of messages.slice(0, 12)) diagnostics.push({ part: 'frontmatter', message, severity: 'error' });
  }
  const walk = (node: JSONContent, part: string) => {
    if ((node.type === 'skillSource' || node.type === 'skillInline') && diagnostics.length < 32)
      diagnostics.push({ part, message: 'source', severity: 'info' });
    const urls = [
      node.attrs?.path,
      ...(node.marks ?? []).filter((mark) => mark.type === 'link').map((mark) => mark.attrs?.href),
    ];
    for (const url of urls) if (isPackageLink(url)) links.add(url);
    node.content?.forEach((child) => walk(child, part));
  };
  nodes.forEach((node, index) => walk(node, String(index + 1)));
  return { metadata, diagnostics, links: [...links] };
}
