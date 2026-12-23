/** Extract selectable text in the browser. The original PDF never leaves the device. */
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';

export async function readPdf(file: File) {
  GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
  const task = getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    useWorkerFetch: false,
    useSystemFonts: false,
    disableFontFace: true,
    stopAtErrors: true,
  });
  const limit = 'El PDF supera el límite de 100 páginas o 400.000 caracteres.';
  try {
    const document = await task.promise;
    if (document.numPages > 100) throw new Error(limit);
    const pages: string[] = [];
    let size = 0;
    for (let i = 1; i <= document.numPages; i++) {
      const page = await document.getPage(i);
      const { items } = await page.getTextContent();
      const text = items
        .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : ''))
        .join('')
        .trim();
      size += text.length;
      if (size > 400000) throw new Error(limit);
      if (text) pages.push(text);
      page.cleanup();
    }
    if (pages.length) return pages.join('\n\n');
    throw new Error('Este PDF no tiene texto seleccionable. Importa una versión con texto.');
  } catch (error) {
    if (error instanceof Error && (error.message === limit || error.message.startsWith('Este PDF'))) throw error;
    throw new Error('No se pudo leer el PDF. Comprueba que se pueda abrir sin contraseña.');
  } finally {
    await task.destroy();
  }
}
