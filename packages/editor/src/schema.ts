import { Extension, Mark, Node as TiptapNode, getSchema, nodeInputRule, type JSONContent } from '@tiptap/core';
import { OrderedList } from '@tiptap/extension-list';
import { TableCell, TableHeader, TableKit } from '@tiptap/extension-table';
import TaskItem from '@tiptap/extension-task-item';
import TaskList from '@tiptap/extension-task-list';
import Image, { inputRegex as imageInputRegex } from '@tiptap/extension-image';
import { Markdown, MarkdownManager } from '@tiptap/markdown';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import StarterKit from '@tiptap/starter-kit';
import { isImageSource } from './images';
import { DocumentBlockMath, DocumentInlineMath, isValidLatex, MAX_LATEX_BYTES } from './mathematics';
import { DocumentMathTable } from './mathematics-table';
import { InvalidMarkdownError } from './errors';
import { APP_LANGUAGE, decodeAppRef } from './application';
import { DocumentApplication, applicationBlock } from './application-block';
import { DATABASE_LANGUAGE } from './database';
import { databaseBlock, decodeDatabase, DocumentDatabase } from './database-block';
import { DocumentVoiceNote, decodeVoiceNote, voiceNoteBlock, VOICE_NOTE_LANGUAGE } from './voice-note';
import { SkillProperties, SkillSource, SkillCode, SkillBinary, SkillImage, SkillInlineImage, SkillInline, isPackageLink } from './skill-nodes';
import { BlockIds, isBlockId } from './block-ids';

export { InvalidMarkdownError } from './errors';
export { MAX_LATEX_BYTES, isValidLatex } from './mathematics';

/**
 * Fence language of the agent block: page metadata written for AI agents. It
 * is an ordinary code block in Yjs and Markdown; the web app hides it from
 * people and the knowledge engine reads its fields.
 */
export const AGENT_BLOCK_LANGUAGE = 'amate';

/** The same schema is used in the browser, imports, exports and the MCP owner. */
export const SectionIds = Extension.create({
  name: 'amateSectionIds',
  addGlobalAttributes() {
    return [{
      types: ['heading'],
      attributes: {
        sectionId: {
          default: null,
          parseHTML: (element: HTMLElement) => element.getAttribute('data-section-id'),
          renderHTML: (attributes: Record<string, unknown>) => attributes.sectionId
            ? { 'data-section-id': attributes.sectionId }
            : {},
        },
      },
    }];
  },
  addProseMirrorPlugins() {
    return [new Plugin({
      key: new PluginKey('amate-section-ids'),
      appendTransaction(transactions, _oldState, newState) {
        if (!transactions.some(transaction => transaction.docChanged)) return null;
        const seen = new Set<string>();
        const transaction = newState.tr;
        newState.doc.descendants((node, position) => {
          if (node.type.name !== 'heading') return;
          const id: unknown = node.attrs.sectionId;
          if (typeof id !== 'string' || !id || seen.has(id)) {
            const next = crypto.randomUUID();
            transaction.setNodeMarkup(position, undefined, { ...node.attrs, sectionId: next });
            seen.add(next);
          } else {
            seen.add(id);
          }
        });
        return transaction.docChanged ? transaction : null;
      },
    })];
  },
});

/** Tables serialize line breaks as this exact safe inline syntax, never generic HTML. */
const MarkdownLineBreak = Extension.create({
  name: 'amateMarkdownLineBreak',
  markdownTokenName: 'amateLineBreak',
  markdownTokenizer: {
    name: 'amateLineBreak',
    level: 'inline',
    start: source => source.search(/<br[ \t]*\/?>/i),
    tokenize(source) {
      const match = /^<br[ \t]*\/?>/i.exec(source);
      return match ? { type: 'amateLineBreak', raw: match[0] } : undefined;
    },
  },
  parseMarkdown: () => ({ type: 'hardBreak' }),
});

/**
 * Tiptap's ordered-list tokenizer also accepts letter and roman markers, so
 * sentences such as "No. …" or "Sr. …" became lists. A tokenizer that never
 * matches defers to marked's CommonMark lists, which only accept digits.
 */
const NumericOrderedList = OrderedList.extend({
  markdownTokenizer: {
    name: 'orderedList',
    level: 'block',
    start: () => -1,
    tokenize: () => undefined,
  },
  // Tiptap's ordered-list parser treats marked's inline `text` item tokens as
  // literal text, so **bold**, *italic*, `code` and links were escaped. Parse
  // items through ListItem, like bullet lists, so inline marks are preserved.
  parseMarkdown: (token, helpers) => {
    if (token.type !== 'list' || !token.ordered) return [];
    const start = typeof token.start === 'number' ? token.start : 1;
    return {
      type: 'orderedList',
      ...(start !== 1 ? { attrs: { start } } : {}),
      content: token.items ? helpers.parseChildren(token.items) : [],
    };
  },
});

export const DocumentImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      align: {
        default: null,
        parseHTML: element => {
          const align = element.getAttribute('data-image-align');
          return align === 'left' || align === 'center' || align === 'right' ? align : null;
        },
        renderHTML: attrs => attrs.align ? { 'data-image-align': attrs.align } : {},
      },
    };
  },
  // Images are independent document blocks, outside list items and table cells.
  group: 'imageBlock',
  parseHTML() {
    return [{ tag: 'img[src]', getAttrs: element => isImageSource(element.getAttribute('src') ?? '') ? null : false }];
  },
  addInputRules() {
    return [nodeInputRule({
      find: imageInputRegex,
      type: this.type,
      getAttributes: match => {
        const [, , alt, src, title] = match;
        return src && isImageSource(src) ? { src, alt, title } : false;
      },
    })];
  },
  addNodeView() {
    const createView = this.parent?.();
    if (!createView) return null;
    return props => {
      const view = createView(props);
      // The resizable view only sizes the image on creation; apply widths
      // committed by other collaborators too. Height follows the aspect ratio.
      const image = (view as { element?: HTMLElement }).element;
      const update = view.update?.bind(view);
      if (!image || !update) return view;
      view.update = (node, ...rest) => {
        if (!update(node, ...rest)) return false;
        image.style.width = node.attrs.width ? `${node.attrs.width}px` : '';
        return true;
      };
      return view;
    };
  },
  renderMarkdown(node) {
    // Image's default renderer interpolates labels/titles without escaping them.
    // User descriptions and file names must not introduce new Markdown blocks.
    const alt = String(node.attrs?.alt ?? '').replace(/\\/g, '\\\\').replaceAll('[', '\\[').replaceAll(']', '\\]').replace(/[\r\n]/g, ' ');
    const src = String(node.attrs?.src ?? '').replace(/[<>()]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
    const title = String(node.attrs?.title ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]/g, ' ');
    return `![${alt}](${src}${title ? ` "${title}"` : ''})`;
  },
}).configure({
  inline: false, allowBase64: false, HTMLAttributes: { loading: 'lazy', decoding: 'async' },
  resize: { enabled: true, directions: ['left', 'right'], minWidth: 64, minHeight: 32, alwaysPreserveAspectRatio: true },
});

const DocumentRoot = TiptapNode.create({
  name: 'doc', topNode: true, content: '(block | imageBlock | databaseBlock | applicationBlock | voiceNote | skillBlock)+',
  renderMarkdown: (node, helpers) => helpers.renderChildren(node.content ?? [], '\n\n'),
});

const isTextColor = (value: unknown): value is string => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);

// Consume only our own paired tags. All child tokens still go through the HTML
// guard, and ordinary text such as "C++ and C++" keeps its original meaning.
// At overlapping mark boundaries Tiptap can reopen emphasis as a literal
// <strong> or <em>. Parse only those exact tags, never arbitrary attributes.
const MarkdownEmphasis = Extension.create({
  name: 'amateEmphasis',
  markdownTokenName: 'amateEmphasis',
  markdownTokenizer: {
    name: 'amateEmphasis', level: 'inline', start: source => source.search(/<(strong|em)>/),
    tokenize(source, _tokens, lexer) {
      const match = /^<(strong|em)>(.+?)<\/\1>/s.exec(source);
      if (match) return { type: 'amateEmphasis', raw: match[0], tag: match[1], tokens: lexer.inlineTokens(match[2]) };
    },
  },
  parseMarkdown: (token, helpers) => helpers.applyMark(token.tag === 'strong' ? 'bold' : 'italic', helpers.parseInline(token.tokens ?? [])),
});

const DocumentUnderline = Mark.create({
  name: 'underline',
  parseHTML: () => [{ tag: 'u' }, { style: 'text-decoration', getAttrs: value => value.includes('underline') ? {} : false }],
  renderHTML: () => ['u', 0],
  addKeyboardShortcuts() { return { 'Mod-u': () => this.editor.commands.toggleMark(this.name) }; },
  markdownTokenizer: {
    name: 'underline', level: 'inline', start: source => source.indexOf('<u>'),
    tokenize(source, _tokens, lexer) {
      const match = /^<u>(.+?)<\/u>/s.exec(source);
      if (match) return { type: 'underline', raw: match[0], tokens: lexer.inlineTokens(match[1]) };
    },
  },
  parseMarkdown: (token, helpers) => helpers.applyMark('underline', helpers.parseInline(token.tokens ?? [])),
  renderMarkdown: (node, helpers) => '<u>' + helpers.renderChildren(node) + '</u>',
});

const TextColor = Mark.create({
  name: 'textColor',
  addAttributes: () => ({ color: { default: null, rendered: false } }),
  parseHTML: () => [{
    tag: 'span[data-text-color]',
    getAttrs: node => {
      const color = node.getAttribute('data-text-color');
      return isTextColor(color) ? { color } : false;
    },
  }],
  renderHTML({ mark }) {
    const color = mark.attrs.color;
    return ['span', isTextColor(color) ? { 'data-text-color': color, style: 'color:' + color } : {}, 0];
  },
  markdownTokenizer: {
    name: 'textColor', level: 'inline', start: source => source.indexOf('<span style="color:'),
    tokenize(source, _tokens, lexer) {
      const match = /^<span style="color:(#[\da-fA-F]{6})">(.+?)<\/span>/s.exec(source);
      if (match) return { type: 'textColor', raw: match[0], color: match[1], tokens: lexer.inlineTokens(match[2]) };
    },
  },
  parseMarkdown: (token, helpers) => helpers.applyMark('textColor', helpers.parseInline(token.tokens ?? []), { color: token.color }),
  renderMarkdown: (node, helpers) => '<span style="color:' + node.attrs?.color + '">' + helpers.renderChildren(node) + '</span>',
});

export const schemaExtensions = [
  StarterKit.configure({
    document: false,
    undoRedo: false,
    underline: false,
    orderedList: false,
    link: { openOnClick: false, protocols: ['http', 'https', 'mailto'] },
  }),
  DocumentUnderline,
  TextColor,
  NumericOrderedList,
  DocumentRoot,
  DocumentDatabase,
  DocumentApplication,
  DocumentVoiceNote,
  SkillProperties, SkillSource, SkillCode, SkillImage, SkillInlineImage, SkillBinary, SkillInline,
  TableKit.configure({
    table: false,
    tableCell: false,
    tableHeader: false,
  }),
  DocumentMathTable.configure({ resizable: false, allowTableNodeSelection: false }),
  // GFM cells contain one inline paragraph. Enforce this in the editing schema
  // so ordinary ProseMirror commands cannot create content the server rejects.
  TableCell.extend({ content: 'paragraph' }),
  TableHeader.extend({ content: 'paragraph' }),
  TaskList,
  TaskItem.configure({ nested: true }),
  // Size and alignment live in the Y.Doc; Markdown image syntax has neither.
  DocumentImage,
  DocumentBlockMath,
  DocumentInlineMath,
  BlockIds,
  SectionIds,
  MarkdownLineBreak,
  MarkdownEmphasis,
  Markdown,
];

export const documentSchema = getSchema(schemaExtensions);
export const markdownManager = new MarkdownManager({ extensions: schemaExtensions });

function validateNodes(json: JSONContent): void {
  const seen = new Set<string>();
  let attributeBytes = 0;
  const nullableText = (value: unknown, max: number) => value === null || (typeof value === 'string' && new TextEncoder().encode(value).length <= max);
  const integer = (value: unknown, minimum: number, maximum: number) => typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
  const attributes = (attrs: unknown, specification: Record<string, unknown> | undefined) => {
    if (attrs === undefined) return;
    if (!attrs || typeof attrs !== 'object' || Array.isArray(attrs)) throw new InvalidMarkdownError('Los atributos del documento no son válidos.');
    for (const [name, value] of Object.entries(attrs)) {
      if (!specification || !Object.hasOwn(specification, name)) throw new InvalidMarkdownError(`El atributo ${name.slice(0, 80)} no está permitido.`);
      let valid = false;
      switch (name) {
        case 'blockId': valid = value === null || isBlockId(value); break;
        case 'reference':
          try { decodeAppRef(value); valid = true; } catch { valid = false; }
          break;
        case 'voice':
          try { decodeVoiceNote(value); valid = true; } catch { valid = false; }
          break;
        case 'spec':
          try { decodeDatabase(value); valid = true; } catch { valid = false; }
          break;
        case 'sectionId': valid = value === null || (typeof value === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(value)); break;
        case 'color': valid = isTextColor(value); break;
        case 'level': valid = integer(value, 1, 6); break;
        case 'digest': valid = typeof value === 'string' && /^[a-f0-9]{64}$/.test(value); break;
        case 'path': valid = isPackageLink(value); break;
        case 'language': valid = nullableText(value, 100); break;
        case 'start': valid = integer(value, 0, 0x7fffffff); break;
        case 'type': valid = value === null || ['1', 'a', 'A', 'i', 'I'].includes(value as string); break;
        case 'checked': valid = typeof value === 'boolean'; break;
        case 'colspan': case 'rowspan': valid = value === 1; break;
        case 'colwidth': valid = value === null || (Array.isArray(value) && value.length === 1 && integer(value[0], 0, 10000)); break;
        case 'align': valid = value === null || ['left', 'center', 'right'].includes(value as string); break;
        case 'href': valid = nullableText(value, 8192); break;
        case 'src': valid = typeof value === 'string' && isImageSource(value); break;
        case 'alt': valid = nullableText(value, 2048); break;
        case 'width': case 'height': valid = value === null || integer(value, 1, 10000); break;
        case 'target': valid = value === null || ['_blank', '_self', '_parent', '_top'].includes(value as string); break;
        case 'rel': valid = nullableText(value, 128); break;
        case 'class': valid = nullableText(value, 256); break;
        case 'title': valid = nullableText(value, 2048); break;
        case 'latex': valid = typeof value === 'string' && new TextEncoder().encode(value).length <= MAX_LATEX_BYTES; break;
      }
      if (!valid) throw new InvalidMarkdownError(`El valor del atributo ${name} no es válido.`);
    }
    attributeBytes += new TextEncoder().encode(JSON.stringify(attrs)).length;
    if (attributeBytes > 2 * 1024 * 1024) throw new InvalidMarkdownError('Los atributos del documento superan el límite de 2 MiB.');
  };
  const visit = (node: JSONContent) => {
    const type = node.type ? documentSchema.nodes[node.type] : undefined;
    if (!type) throw new InvalidMarkdownError('El documento contiene un tipo de bloque no permitido.');
    attributes(node.attrs, type.spec.attrs);
    if (node.type === 'applicationBlock' && !node.attrs?.reference) throw new InvalidMarkdownError('Falta la referencia de la aplicación.');
    if (node.type === 'voiceNote' && !node.attrs?.voice) throw new InvalidMarkdownError('Falta el contenido de la nota de voz.');
    if (node.type === 'databaseBlock' && !node.attrs?.spec) throw new InvalidMarkdownError('Falta la definición de la base de datos.');
    if ((node.type === 'inlineMath' || node.type === 'blockMath') && !isValidLatex(node.attrs?.latex, node.type)) {
      throw new InvalidMarkdownError('La fórmula no es válida: usa hasta 8192 bytes, sin espacios al principio o al final, escapa los dólares como \\$ y escribe las fórmulas en línea sin saltos ni una barra invertida final sin pareja.');
    }
    if (node.type === 'heading') {
      const id: unknown = node.attrs?.sectionId;
      if (typeof id === 'string' && id) {
        if (seen.has(id)) throw new InvalidMarkdownError('Los identificadores de sección deben ser únicos.');
        seen.add(id);
      }
    }
    if (node.type === 'tableCell' || node.type === 'tableHeader') {
      if (Number(node.attrs?.colspan ?? 1) !== 1 || Number(node.attrs?.rowspan ?? 1) !== 1) {
        throw new InvalidMarkdownError('Las tablas Markdown no admiten celdas combinadas.');
      }
      if (node.content?.length !== 1 || node.content[0]?.type !== 'paragraph') {
        throw new InvalidMarkdownError('Cada celda admite un solo párrafo.');
      }
    }
    for (const mark of node.marks ?? []) {
      const type = documentSchema.marks[mark.type];
      if (!type) throw new InvalidMarkdownError('El documento contiene un formato no permitido.');
      attributes(mark.attrs, type.spec.attrs);
      if (mark.type === 'textColor' && !isTextColor(mark.attrs?.color)) {
        throw new InvalidMarkdownError('El color debe tener seis dígitos hexadecimales.');
      }
      if (mark.type === 'link') {
        const rawHref = String(mark.attrs?.href ?? '');
        if (Array.from(rawHref).some(character => {
          const code = character.charCodeAt(0);
          return code <= 31 || (code >= 127 && code <= 159);
        })) {
          throw new InvalidMarkdownError('El enlace contiene caracteres de control no permitidos.');
        }
        // Match Tiptap/DOMPurify's whitespace normalization when checking schemes;
        // otherwise an invisible separator could disguise an executable protocol.
        const href = rawHref.replace(/[\u0020\u00A0\u1680\u180E\u2000-\u2029\u205F\u3000\uFEFF]/gu, '').trim();
        if (/^[a-z][a-z0-9+.-]*:/i.test(href) && !/^(https?:|mailto:)/i.test(href)) {
          throw new InvalidMarkdownError('El protocolo del enlace no está permitido.');
        }
      }
    }
    node.content?.forEach(visit);
  };
  visit(json);
  const blockIds = new Set<string>();
  for (const node of json.content ?? []) {
    const id: unknown = node.attrs?.blockId;
    if (!isBlockId(id)) continue;
    if (blockIds.has(id)) throw new InvalidMarkdownError('Los identificadores de bloque deben ser únicos.');
    blockIds.add(id);
  }
  try { documentSchema.nodeFromJSON(json).check(); }
  catch { throw new InvalidMarkdownError('La estructura de los bloques no es compatible con el documento.'); }
}

/** Validate both imported Markdown and decoded collaborative documents. */
export function validateDocumentJson(json: JSONContent): void {
  validateNodes(json);
}

export function assignSectionIds(json: JSONContent): JSONContent {
  const visit = (node: JSONContent): JSONContent => ({
    ...node,
    ...(node.type === 'heading' ? { attrs: { ...node.attrs, sectionId: node.attrs?.sectionId || crypto.randomUUID() } } : {}),
    ...(node.content ? { content: node.content.map(visit) } : {}),
  });
  return visit(json);
}

/** Markdown images are inline tokens; the editing schema presents them as blocks. */
function imageBlocks(json: JSONContent): JSONContent {
  const visit = (node: JSONContent): JSONContent[] => {
    if (!node.content) return [node];
    const content = node.content.flatMap(visit);
    if (node.type === 'paragraph' && content.some(child => child.type === 'image' || child.type === 'skillImage')) {
      const blocks: JSONContent[] = [];
      let inline: JSONContent[] = [];
      const flush = () => { if (inline.length) { blocks.push({ ...node, content: inline }); inline = []; } };
      for (const child of content) {
        if (child.type === 'image' || child.type === 'skillImage') { flush(); blocks.push(child); }
        else inline.push(child);
      }
      flush();
      return blocks;
    }
    if (node.type !== 'doc' && content.some(child => child.type === 'image')) {
      throw new InvalidMarkdownError('Las imágenes deben añadirse como bloques independientes, fuera de listas, tablas, citas y encabezados.');
    }
    return [{ ...node, content }];
  };
  return visit(json)[0]!;
}

export function parseMarkdown(markdown: string, portable = false): JSONContent {
  if (new TextEncoder().encode(markdown).length > 2 * 1024 * 1024) {
    throw new InvalidMarkdownError('El documento supera el límite de 2 MiB.');
  }
  // Dedicated tokenizers consume only the exact syntax for breaks and approved inline marks.
  // All remaining HTML is rejected; images use the validated Image node.
  const tokens = markdownManager.instance.lexer(markdown);
  const inspectTokens = (items: unknown[]) => {
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const token = item as Record<string, unknown>;
      if (token.type === 'html') {
        throw new InvalidMarkdownError('HTML arbitrario no es compatible. Usa <br>, <u> o un color hexadecimal de seis dígitos.');
      }
      for (const value of Object.values(token)) {
        if (Array.isArray(value)) inspectTokens(value);
      }
    }
  };
  inspectTokens(tokens);
  const parsed = markdownManager.parse(markdown);
  function portableImages(node: JSONContent, depth = 0) {
    for (const child of node.content ?? []) {
      if (child.type === 'image' && isPackageLink(child.attrs?.src)) {
        const standalone = depth === 0 || (depth === 1 && node.type === 'paragraph' && node.content?.length === 1);
        child.type = standalone ? 'skillImage' : 'skillInlineImage';
        child.attrs = { path: child.attrs!.src, alt: child.attrs!.alt ?? '', title: child.attrs!.title ?? null };
      } else portableImages(child, depth + 1);
    }
  }
  if (portable) portableImages(parsed);
  const json = assignSectionIds(imageBlocks(parsed));
  json.content = json.content?.map(node => {
    if (portable) return node;
    if (node.type === 'codeBlock' && node.attrs?.language === VOICE_NOTE_LANGUAGE) {
      try { return voiceNoteBlock(decodeVoiceNote(node.content?.map(part => part.text).join(''))); }
      catch { return node; }
    }
    if (node.type === 'codeBlock' && node.attrs?.language === APP_LANGUAGE) {
      try { return applicationBlock(decodeAppRef(node.content?.map(part => part.text).join(''))); }
      catch { return node; }
    }
    if (node.type !== 'codeBlock' || node.attrs?.language !== DATABASE_LANGUAGE) return node;
    try { return databaseBlock(decodeDatabase(node.content?.map(part => part.text).join(''))); }
    // Keep older code samples and future versions readable and lossless.
    catch { return node; }
  });
  if (!json.content?.length) json.content = [{ type: 'paragraph' }];
  validateNodes(json);
  return json;
}

/** Only numeric markers parse back as lists, so lettered and roman lists export numerically. */
function numericOrderedLists(node: JSONContent): JSONContent {
  const attrs = node.type === 'orderedList' && node.attrs?.type ? { ...node.attrs, type: null } : node.attrs;
  return { ...node, ...(attrs ? { attrs } : {}), ...(node.content ? { content: node.content.map(numericOrderedLists) } : {}) };
}

export function serializeMarkdown(json: JSONContent): string {
  validateNodes(json);
  // File sources are literal editable text. The generic Markdown renderer trims and escapes it.
  if (json.content?.some(node => node.type?.startsWith('skill'))) {
    const nodes = json.content.filter(node => node.type !== 'skillProperties' || node.content?.length);
    // The line offered below the properties is an editing aid, not file content.
    while (nodes.at(-1)?.type === 'paragraph' && !nodes.at(-1)!.content?.length) nodes.pop();
    return nodes.map(node => {
      const block = { type: 'doc', content: [node] };
      if (!node.type?.startsWith('skill')) return serializeMarkdown(block);
      if (node.type === 'skillImage' || node.type === 'skillBinary') return markdownManager.serialize(block);
      return (node.content ?? []).map(part => part.text ?? '').join('');
    }).join('\n\n');
  }
  // Tiptap's Markdown serializer escapes other delimiters, but not dollars.
  // Protect literal text before rendering so only math nodes produce raw $.
  // A collision-free placeholder avoids touching code, URLs or LaTeX attrs.
  const source = JSON.stringify(json);
  let marker: string;
  do { marker = `\uE000${crypto.randomUUID()}\uE001`; } while (source.includes(marker));
  const dollar = `${marker}d`;
  const protectDollars = (node: JSONContent, inCode = false, previous?: JSONContent): JSONContent => {
    const code = inCode || node.type === 'skillInline' || node.type === 'codeBlock' || Boolean(node.marks?.some(mark => mark.type === 'code'));
    let text = node.text;
    if (node.type === 'text' && !code) {
      text = text?.replaceAll('$', dollar);
      // A raw digit immediately after $ would make the closing delimiter
      // ambiguous with currency. A normal Markdown entity keeps the text exact.
      if (previous?.type === 'inlineMath' && /^\d/.test(text ?? '')) text = `${marker}${text![0]}${text!.slice(1)}`;
    }
    return {
      ...node,
      ...(node.type === 'text' && !code ? { text } : {}),
      ...(node.content ? { content: node.content.map((child, index) => protectDollars(child, code, node.content![index - 1])) } : {}),
    };
  };
  let serialized = markdownManager.serialize(numericOrderedLists(protectDollars(json))).replaceAll(dollar, '\\$');
  for (let digit = 0; digit <= 9; digit++) serialized = serialized.replaceAll(`${marker}${digit}`, `&#${48 + digit};`);
  return serialized;
}
