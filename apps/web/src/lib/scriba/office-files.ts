import { posix } from 'node:path';
import { fromBufferPromise } from 'yauzl';
import { SaxesParser } from 'saxes';
import { AppError } from '../errors';

export type Cell = string | number | boolean | null;
export type Sheet = { name: string; rows: Cell[][] };
export const maxRows = 10000, maxColumns = 128, maxCells = 100000;
export const tooLarge = () => new AppError('file_limit', 'El archivo supera el límite de lectura. Divide su contenido.', 413);
export const invalidFile = () => new AppError('file_format', 'El contenido no corresponde a un archivo compatible.', 415);
export function utf8(bytes: Uint8Array) {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

// Read only the OOXML parts used for analysis. Nothing is extracted to disk.
// Check actual inflated bytes as they arrive, including when archive metadata is incorrect.
async function parts(bytes: Buffer, wanted: RegExp) {
  const zip = await fromBufferPromise(bytes, { lazyEntries: true, strictFileNames: true });
  const xml = new Map<string, string>();
  let total = 0;
  try {
    if (zip.entryCount > 600) throw tooLarge();
    for await (const entry of zip.eachEntry()) {
      if (entry.isEncrypted() || /vbaProject\.bin$/i.test(entry.fileName)) throw invalidFile();
      if (!wanted.test(entry.fileName)) continue;
      if (xml.has(entry.fileName)) throw invalidFile();
      if (entry.uncompressedSize > 6 * 1024 * 1024 || total + entry.uncompressedSize > 12 * 1024 * 1024) throw tooLarge();
      const stream = await zip.openReadStreamPromise(entry);
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of stream) {
        size += chunk.length; total += chunk.length;
        if (size > entry.uncompressedSize || total > 12 * 1024 * 1024) throw tooLarge();
        chunks.push(chunk);
      }
      xml.set(entry.fileName, utf8(Buffer.concat(chunks)));
    }
  } finally { zip.close(); }
  return xml;
}

function scan(xml: string | undefined, handlers: {
  open?: (tag: string, attrs: Record<string, string>, parent: string | undefined) => void;
  text?: (s: string, tag: string) => void;
  close?: (tag: string) => void;
}) {
  if (!xml) throw invalidFile();
  const parser = new SaxesParser();
  const stack: string[] = [];
  let count = 0;
  parser.on('doctype', () => { throw invalidFile(); });
  parser.on('opentag', node => {
    if (++count > 300000 || stack.length > 80) throw tooLarge();
    const tag = node.name.split(':').at(-1)!;
    handlers.open?.(tag, node.attributes, stack.at(-1));
    stack.push(tag);
  });
  const characters = (value: string) => handlers.text?.(value, stack.at(-1)!);
  parser.on('text', characters);
  parser.on('cdata', characters);
  parser.on('closetag', () => handlers.close?.(stack.pop()!));
  parser.write(xml).close();
}

export async function wordText(bytes: Buffer) {
  const xml = await parts(bytes, /^word\/document\.xml$/);
  const out: string[] = [];
  scan(xml.get('word/document.xml'), {
    text(value, tag) { if (tag === 't') out.push(value); },
    close(tag) { if (tag === 'p' || tag === 'br') out.push('\n'); else if (tag === 'tab') out.push('\t'); },
  });
  return out.join('').trim();
}

function dateStyles(xml: string | undefined) {
  const styles: boolean[] = [], custom = new Set<number>();
  if (xml) scan(xml, { open(tag, a, parent) {
    const id = Number(a.numFmtId);
    if (tag === 'numFmt' && /[ymdhis]/i.test((a.formatCode ?? '').replace(/"[^"]*"|\\.|\[[^\]]*\]/g, ''))) custom.add(id);
    if (tag === 'xf' && parent === 'cellXfs') styles.push(custom.has(id) || (id >= 14 && id <= 22) || (id >= 45 && id <= 47));
  } });
  return styles;
}

export async function workbook(bytes: Buffer): Promise<Sheet[]> {
  const xml = await parts(bytes, /^xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|styles\.xml|sharedStrings\.xml|worksheets\/[\w.-]+\.xml)$/);
  const refs: { name: string; rel: string }[] = [], paths = new Map<string, string>();
  let date1904 = false;
  scan(xml.get('xl/workbook.xml'), { open(tag, a) {
    if (tag === 'workbookPr') date1904 = ['1', 'true'].includes(a.date1904);
    if (tag === 'sheet') refs.push({ name: a.name, rel: a['r:id'] });
    if (refs.length > 32) throw tooLarge();
  } });
  scan(xml.get('xl/_rels/workbook.xml.rels'), { open(tag, a) {
    if (tag === 'Relationship' && a.Type?.endsWith('/worksheet') && a.TargetMode !== 'External') {
      paths.set(a.Id, a.Target.startsWith('/') ? a.Target.slice(1) : posix.join('xl', a.Target));
    }
  } });
  const strings: string[] = [];
  if (xml.has('xl/sharedStrings.xml')) {
    let value = '', phonetic = false;
    scan(xml.get('xl/sharedStrings.xml'), {
      open(tag) { if (tag === 'si') value = ''; if (tag === 'rPh') phonetic = true; },
      text(text, tag) { if (tag === 't' && !phonetic) value += text; },
      close(tag) { if (tag === 'si') strings.push(value); if (tag === 'rPh') phonetic = false; },
    });
  }
  const dates = dateStyles(xml.get('xl/styles.xml'));
  let cellCount = 0, textSize = 0;
  return refs.filter(ref => paths.has(ref.rel)).map(ref => {
    const rows: Cell[][] = [];
    let row = 0, column = 0, cell: Record<string, string> | undefined, raw = '', formula = false, phonetic = false;
    scan(xml.get(paths.get(ref.rel)!), {
      open(tag, a) {
        if (tag === 'row') {
          row = a.r ? Number(a.r) : row + 1;
          if (!Number.isSafeInteger(row) || row < 1 || row > maxRows) throw tooLarge();
          column = 0;
        } else if (tag === 'c') {
          if (!row || ++cellCount > maxCells) throw tooLarge();
          cell = a; raw = ''; formula = false;
          if (a.r) {
            const m = /^([A-Z]{1,3})(\d+)$/.exec(a.r);
            if (!m || Number(m[2]) !== row) throw invalidFile();
            column = [...m[1]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
          } else column++;
          if (column > maxColumns) throw tooLarge();
        } else if (tag === 'f') formula = true;
        else if (tag === 'rPh') phonetic = true;
      },
      text(s, tag) { if (cell && (tag === 'v' || (tag === 't' && !phonetic))) raw += s; },
      close(tag) {
        if (tag === 'rPh') phonetic = false;
        if (tag !== 'c' || !cell) return;
        let value: Cell = raw;
        if (!raw && formula) throw new AppError('file_formula', 'Guarda el Excel con las fórmulas calculadas o expórtalo a CSV.');
        if (cell.t === 's') {
          if (!/^\d+$/.test(raw) || strings[Number(raw)] === undefined) throw invalidFile();
          value = strings[Number(raw)];
        } else if (cell.t === 'b') value = raw === '1' || raw === 'true';
        else if (!raw) value = null;
        else if (!cell.t || cell.t === 'n') {
          value = Number(raw);
          if (!Number.isFinite(value)) throw invalidFile();
          if (dates[Number(cell.s ?? 0)]) {
            const day = date1904 ? value - 24107 : value - (value < 60 ? 25568 : 25569);
            value = new Date(Math.round(day * 86400000)).toISOString().replace(/T00:00:00\.000Z$/, '');
          }
        }
        if (typeof value === 'string') {
          textSize += value.length;
          if (value.length > 6000 || textSize > 2_000_000) throw tooLarge();
        }
        if (value !== null) (rows[row - 1] ??= [])[column - 1] = value;
        cell = undefined;
      },
    });
    return { name: ref.name, rows: Array.from(rows, row => row ? Array.from(row, cell => cell ?? null) : []) };
  });
}
