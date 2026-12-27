import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  PDFPageProxy,
} from 'pdfjs-dist/types/src/display/api';
import { getConfiguredPdfJs } from './pdfWorker';
import type { ConvertedFile, ProgressCallback, ToolResult } from './types';
import { sanitizeBaseName } from './types';

export type PdfImageFormat = 'png' | 'jpeg' | 'webp';

export interface PdfToImageOptions {
  format: PdfImageFormat;
  scale?: number;
  quality?: number;
  pageRange?: string;
}

const MIN_SCALE = 0.5;
const MAX_SCALE = 4;
const DEFAULT_SCALE = 2;
const MIN_QUALITY = 0.1;
const MAX_QUALITY = 1;
const DEFAULT_QUALITY = 0.92;

// Conservative ceilings so huge blueprint/poster PDFs do not OOM the extension tab.
const MAX_CANVAS_DIMENSION = 16_384;
const MAX_CANVAS_AREA = 64_000_000;

const PDF_MAGIC_HEADER = '%PDF-';

const FORMAT_META: Record<PdfImageFormat, { mimeType: string; ext: string; lossy: boolean }> = {
  png: { mimeType: 'image/png', ext: 'png', lossy: false },
  jpeg: { mimeType: 'image/jpeg', ext: 'jpg', lossy: true },
  webp: { mimeType: 'image/webp', ext: 'webp', lossy: true },
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function hasPdfExtensionOrMime(file: File): boolean {
  const lowerName = file.name.toLowerCase();
  return lowerName.endsWith('.pdf') || file.type === 'application/pdf';
}

function containsPdfMagicHeader(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 1024);
  const headerLength = PDF_MAGIC_HEADER.length;
  for (let i = 0; i <= limit - headerLength; i += 1) {
    let matched = true;
    for (let j = 0; j < headerLength; j += 1) {
      if (bytes[i + j] !== PDF_MAGIC_HEADER.charCodeAt(j)) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
}

function readErrorName(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'name' in error) {
    const name = (error as { name: unknown }).name;
    if (typeof name === 'string') return name;
  }
  return '';
}

function mapPdfError(
  error: unknown,
  pdfjsLib: typeof import('pdfjs-dist'),
  fallbackMessage: string,
): Error {
  const name = readErrorName(error);
  if (error instanceof pdfjsLib.PasswordException || name === 'PasswordException') {
    return new Error('This PDF is password-protected or encrypted. Remove the password and try again.');
  }
  if (error instanceof pdfjsLib.InvalidPDFException || name === 'InvalidPDFException') {
    return new Error('This file appears to be corrupted or is not a valid PDF document.');
  }
  if (error instanceof Error && error.message.trim()) {
    return error;
  }
  return new Error(fallbackMessage);
}

async function readPdfBytes(file: File): Promise<Uint8Array> {
  if (file.size === 0) {
    throw new Error('The selected file is empty.');
  }
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (!containsPdfMagicHeader(bytes)) {
    throw new Error(
      hasPdfExtensionOrMime(file)
        ? 'This file does not appear to be a valid PDF document.'
        : 'Please select a valid PDF (.pdf) file.',
    );
  }
  return bytes;
}

/**
 * Parses a human-readable 1-based page range string such as `"1, 3-5, 8"`.
 * Returns a deduplicated, ascending list of page numbers within `[1, totalPages]`.
 * An empty or whitespace-only string selects all pages.
 */
export function parsePageRange(range: string, totalPages: number): number[] {
  if (!Number.isInteger(totalPages) || totalPages < 1) {
    throw new Error('Total page count must be a positive integer.');
  }

  const trimmed = range.trim();
  if (!trimmed) {
    return Array.from({ length: totalPages }, (_, index) => index + 1);
  }

  const pages = new Set<number>();
  const parts = trimmed.split(',');

  for (const rawPart of parts) {
    const part = rawPart.trim();
    if (!part) {
      throw new Error('Invalid page range syntax. Use examples like "1, 3-5, 8".');
    }

    const singleMatch = /^(\d+)$/.exec(part);
    if (singleMatch) {
      const pageNum = Number(singleMatch[1]);
      if (!Number.isInteger(pageNum) || pageNum < 1 || pageNum > totalPages) {
        throw new Error(`Page ${pageNum} is out of bounds. This PDF has ${totalPages} page${totalPages === 1 ? '' : 's'}.`);
      }
      pages.add(pageNum);
      continue;
    }

    const rangeMatch = /^(\d+)\s*-\s*(\d+)$/.exec(part);
    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      if (!Number.isInteger(start) || !Number.isInteger(end)) {
        throw new Error(`Invalid page range "${part}". Use examples like "1, 3-5, 8".`);
      }
      if (start > end) {
        throw new Error(`Invalid reversed page range "${part}". Start page must be less than or equal to end page.`);
      }
      if (start < 1 || end > totalPages) {
        throw new Error(
          `Page range "${part}" is out of bounds. This PDF has ${totalPages} page${totalPages === 1 ? '' : 's'}.`,
        );
      }
      for (let pageNum = start; pageNum <= end; pageNum += 1) {
        pages.add(pageNum);
      }
      continue;
    }

    throw new Error(`Invalid page range "${part}". Use examples like "1, 3-5, 8".`);
  }

  if (pages.size === 0) {
    throw new Error('No pages selected.');
  }

  return Array.from(pages).sort((a, b) => a - b);
}

/**
 * Returns the total number of pages in a PDF file using the local offline PDF.js worker.
 */
export async function getPdfPageCount(file: File): Promise<number> {
  const bytes = await readPdfBytes(file);
  const pdfjsLib = await getConfiguredPdfJs();
  let loadingTask: PDFDocumentLoadingTask | null = null;
  let pdf: PDFDocumentProxy | null = null;

  try {
    loadingTask = pdfjsLib.getDocument({ data: bytes });
    pdf = await loadingTask.promise;
    return pdf.numPages;
  } catch (error: unknown) {
    throw mapPdfError(error, pdfjsLib, 'Failed to read PDF page count.');
  } finally {
    if (pdf) {
      await pdf.cleanup().catch(() => undefined);
    }
    if (loadingTask) {
      await loadingTask.destroy().catch(() => undefined);
    }
  }
}

function canvasToBlob(canvas: HTMLCanvasElement, mimeType: string, quality?: number): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error(`Failed to encode rendered page as ${mimeType}.`));
        }
      },
      mimeType,
      quality,
    );
  });
}

function getSafeViewport(page: PDFPageProxy, targetScale: number) {
  const rawViewport = page.getViewport({ scale: targetScale });
  const width = Math.max(1, rawViewport.width);
  const height = Math.max(1, rawViewport.height);

  const dimFactor = Math.min(1, MAX_CANVAS_DIMENSION / width, MAX_CANVAS_DIMENSION / height);
  const areaFactor = Math.min(1, Math.sqrt(MAX_CANVAS_AREA / (width * height)));
  const factor = Math.min(dimFactor, areaFactor);

  if (factor < 1) {
    return {
      viewport: page.getViewport({ scale: Math.max(0.1, targetScale * factor) }),
      downscaled: true,
    };
  }

  return { viewport: rawViewport, downscaled: false };
}

/**
 * Renders selected pages of a PDF file to PNG, JPEG, or WebP images strictly offline.
 */
export async function convertPdfToImages(
  file: File,
  options: PdfToImageOptions,
  onProgress?: ProgressCallback,
): Promise<ToolResult> {
  const formatMeta = FORMAT_META[options.format];
  const requestedScale =
    typeof options.scale === 'number' && Number.isFinite(options.scale)
      ? clamp(options.scale, MIN_SCALE, MAX_SCALE)
      : DEFAULT_SCALE;
  const quality = formatMeta.lossy
    ? clamp(
        typeof options.quality === 'number' && Number.isFinite(options.quality)
          ? options.quality
          : DEFAULT_QUALITY,
        MIN_QUALITY,
        MAX_QUALITY,
      )
    : undefined;

  onProgress?.(0, 'Reading PDF file...');
  const bytes = await readPdfBytes(file);
  const pdfjsLib = await getConfiguredPdfJs();

  let loadingTask: PDFDocumentLoadingTask | null = null;
  let pdf: PDFDocumentProxy | null = null;

  try {
    onProgress?.(5, 'Opening PDF document...');
    loadingTask = pdfjsLib.getDocument({ data: bytes });
    pdf = await loadingTask.promise;

    const totalPages = pdf.numPages;
    if (totalPages < 1) {
      throw new Error('This PDF contains no pages.');
    }

    const selectedPages = parsePageRange(options.pageRange ?? '', totalPages);
    const padWidth = Math.max(2, String(totalPages).length);
    const baseName = sanitizeBaseName(file.name);
    const files: ConvertedFile[] = [];
    const downscaledPages: number[] = [];

    for (let i = 0; i < selectedPages.length; i += 1) {
      const pageNum = selectedPages[i];
      if (pageNum === undefined) continue;

      const startPct = 10 + Math.round((i / selectedPages.length) * 85);
      onProgress?.(startPct, `Rendering page ${pageNum} (${i + 1}/${selectedPages.length})...`);

      let page: PDFPageProxy | null = null;
      const canvas = document.createElement('canvas');

      try {
        page = await pdf.getPage(pageNum);
        const { viewport, downscaled } = getSafeViewport(page, requestedScale);
        if (downscaled) {
          downscaledPages.push(pageNum);
        }

        const pixelWidth = Math.max(1, Math.floor(viewport.width));
        const pixelHeight = Math.max(1, Math.floor(viewport.height));
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;

        const ctx = canvas.getContext('2d');
        if (!ctx) {
          throw new Error('Canvas 2D rendering context is unavailable.');
        }

        if (options.format === 'jpeg') {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, pixelWidth, pixelHeight);
        }

        const renderTask = page.render({
          canvas,
          viewport,
          background: '#ffffff',
        });
        await renderTask.promise;

        const blob = await canvasToBlob(canvas, formatMeta.mimeType, quality);
        const paddedPage = String(pageNum).padStart(padWidth, '0');
        const filename = `${baseName}-page-${paddedPage}.${formatMeta.ext}`;

        files.push({
          blob,
          filename,
          mimeType: formatMeta.mimeType,
          size: blob.size,
        });
      } finally {
        page?.cleanup();
        canvas.width = 0;
        canvas.height = 0;
      }

      const endPct = 10 + Math.round(((i + 1) / selectedPages.length) * 88);
      onProgress?.(endPct, `Rendered page ${pageNum} (${i + 1}/${selectedPages.length})`);
    }

    onProgress?.(100, 'Done');

    const warning =
      downscaledPages.length > 0
        ? `Page${downscaledPages.length === 1 ? '' : 's'} ${downscaledPages.join(', ')} ${
            downscaledPages.length === 1 ? 'was' : 'were'
          } automatically downscaled to fit safe canvas memory limits.`
        : undefined;

    const label = options.format.toUpperCase();
    const summary = `Converted ${files.length} page${files.length === 1 ? '' : 's'} to ${label}`;

    return {
      files,
      summary,
      warning,
    };
  } catch (error: unknown) {
    throw mapPdfError(error, pdfjsLib, 'Failed to convert PDF to images.');
  } finally {
    if (pdf) {
      await pdf.cleanup().catch(() => undefined);
    }
    if (loadingTask) {
      await loadingTask.destroy().catch(() => undefined);
    }
  }
}
