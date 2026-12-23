import { gzip, gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import { parse } from 'csv-parse/sync';
import sharp from 'sharp';
import type { ScribaAttachment } from '@amate/db';
import { AppError } from '../errors';
import { imageFormat } from '../image-policy';
import { fileKind, fileLimit } from './file-policy';
import { invalidFile, maxCells, maxColumns, maxRows, tooLarge, utf8, wordText, workbook, type Sheet } from './office-files';

const zip = promisify(gzip), unzip = promisify(gunzip);
const maxContent = 3 * 1024 * 1024;
export type FileContent = { text: string } | { sheets: Sheet[] };

function textContent(bytes: Buffer) {
  const text = utf8(bytes);
  for (const c of text) {
    if (c.charCodeAt(0) < 32 && !'\n\r\t'.includes(c)) throw invalidFile();
  }
  return text.replaceAll('\r\n', '\n');
}

function delimited(text: string, tsv: boolean): Sheet[] {
  const delimiters = tsv ? ['\t'] : [',', ';', '\t'];
  // Infer the separator from parsed header fields, so quoted delimiters stay inside their cell.
  const delimiter = delimiters.map(d => {
    try { return { d, count: parse(text.slice(0, 16001), { delimiter: d, to: 1, skip_empty_lines: true, max_record_size: 16000 })[0]?.length ?? 0 }; }
    catch { return { d, count: 0 }; }
  }).sort((a, b) => b.count - a.count)[0].d;
  let cells = 0;
  const rows = parse(text, { delimiter, bom: true, skip_empty_lines: true, relax_column_count: true, max_record_size: 16000,
    on_record(row: string[], context: { records: number }) {
      cells += row.length;
      if (context.records > maxRows || row.length > maxColumns || cells > maxCells) throw tooLarge();
      return row;
    },
  }) as string[][];
  return [{ name: '1', rows }];
}

export async function prepareFile(name: string, bytes: Buffer): Promise<{ kind: ScribaAttachment['kind']; bytes: Buffer; mediaType: string }> {
  const kind = fileKind(name);
  if (!kind) throw invalidFile();
  if (!bytes.length || bytes.length > fileLimit) throw tooLarge();
  const extension = name.split('.').at(-1)!.toLowerCase();
  try {
    if (kind === 'archive') {
      const { unzipPackage } = await import('../skills/importer');
      await unzipPackage(bytes);
      return { kind, bytes, mediaType: 'application/zip' };
    }
    if (kind === 'image') {
      const format = imageFormat(bytes);
      if (format?.extension !== (extension === 'jpeg' ? 'jpg' : extension)) throw invalidFile();
      // Decode and re-encode on the server, stripping metadata and embedded payloads.
      const image = sharp(bytes, { limitInputPixels: 50_000_000, failOn: 'warning' }).autoOrient()
        .resize({ width: 1920, height: 1920, fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#fff' });
      const jpeg = await image.clone().jpeg({ quality: 82, mozjpeg: true }).toBuffer();
      if (format.extension === 'png' && bytes.length < jpeg.length) {
        const png = await image.png({ compressionLevel: 9, palette: true }).toBuffer();
        if (png.length < jpeg.length) return { kind, bytes: png, mediaType: 'image/png' };
      }
      return { kind, bytes: jpeg, mediaType: 'image/jpeg' };
    }
    let content: FileContent;
    if (kind === 'table') {
      const sheets = extension === 'xlsx' ? await workbook(bytes) : delimited(textContent(bytes), extension === 'tsv');
      if (!sheets.some(sheet => sheet.rows.some(row => row.length > 0))) throw invalidFile();
      for (const sheet of sheets) for (const row of sheet.rows) {
        if (JSON.stringify(row).length > 12000) throw tooLarge();
      }
      content = { sheets };
    } else {
      const text = extension === 'docx' ? await wordText(bytes) : textContent(bytes);
      if (!text.trim()) throw invalidFile();
      content = { text };
    }
    const json = Buffer.from(JSON.stringify(content));
    if (json.length > maxContent) throw tooLarge();
    return { kind, bytes: await zip(json), mediaType: 'application/gzip' };
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw invalidFile();
  }
}

export async function unpackContent(bytes: Uint8Array): Promise<FileContent> {
  return JSON.parse((await unzip(bytes, { maxOutputLength: maxContent })).toString('utf8'));
}

export function filePage(content: FileContent, sheet = 1, offset = 0) {
  if ('text' in content) {
    const excerpt = content.text.slice(offset, offset + 6000);
    return { text: excerpt, nextOffset: offset + excerpt.length < content.text.length ? offset + excerpt.length : null };
  }
  const selected = content.sheets[sheet - 1];
  if (!selected) throw new AppError('file_sheet', 'No se encontró la hoja.');
  const rows = [];
  let length = 0;
  for (const row of selected.rows.slice(offset, offset + 40)) {
    const size = JSON.stringify(row).length;
    if (rows.length && length + size > 6000) break;
    rows.push(row); length += size;
  }
  return { sheets: content.sheets.map((s, i) => ({ sheet: i + 1, name: s.name, rowCount: s.rows.length })),
    sheet: selected.name, offset, rows, nextOffset: offset + rows.length < selected.rows.length ? offset + rows.length : null };
}
