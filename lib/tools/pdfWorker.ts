import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

type PdfJsModule = typeof import('pdfjs-dist');

let pdfJsPromise: Promise<PdfJsModule> | null = null;

/**
 * Lazily loads pdfjs-dist and points its worker at the locally bundled
 * extension asset so PDF parsing/rendering works offline under MV3 CSP.
 */
export async function getConfiguredPdfJs(): Promise<PdfJsModule> {
  if (!pdfJsPromise) {
    pdfJsPromise = import('pdfjs-dist').then((pdfjsLib) => {
      pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
      return pdfjsLib;
    }).catch((error: unknown) => {
      pdfJsPromise = null;
      throw error;
    });
  }
  return pdfJsPromise;
}
