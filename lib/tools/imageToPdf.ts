import { PDFDocument, type PDFImage } from 'pdf-lib';
import {
  formatFileSize,
  replaceExtension,
  type ConvertedFile,
  type ProgressCallback,
  type ToolResult,
} from './types';

export type PdfPageSize = 'fit' | 'a4' | 'letter';
export type PdfOrientation = 'auto' | 'portrait' | 'landscape';

export interface ImageToPdfOptions {
  pageSize: PdfPageSize;
  orientation: PdfOrientation;
  marginPt?: number;
  outputName?: string;
}

const FIXED_PAGE_SIZES: Record<Exclude<PdfPageSize, 'fit'>, { width: number; height: number }> = {
  a4: { width: 595.28, height: 841.89 },
  letter: { width: 612, height: 792 },
};

// PDF 1.7 max user-space page dimension (200 inches at 72 pt/in).
const MAX_PDF_PAGE_PT = 14400;
const MAX_CANVAS_DIMENSION = 16384;
const MAX_CANVAS_AREA = 128_000_000;
const FALLBACK_JPEG_QUALITY = 0.92;

interface DecodedImage {
  source: CanvasImageSource;
  width: number;
  height: number;
  cleanup: () => void;
}

function hasPngSignature(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  );
}

function hasJpegSignature(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  );
}

function isSvgFile(file: File): boolean {
  const mime = file.type.toLowerCase();
  return mime === 'image/svg+xml' || file.name.toLowerCase().endsWith('.svg');
}

/**
 * Checks whether a JPEG contains an EXIF Orientation tag requiring rotation/flip (!= 1).
 * When true, we decode through Canvas so pdf-lib doesn't embed sideways phone photos.
 */
function jpegNeedsExifOrientation(bytes: Uint8Array): boolean {
  if (!hasJpegSignature(bytes)) return false;

  try {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let offset = 2;

    while (offset + 4 <= view.byteLength) {
      if (view.getUint8(offset) !== 0xff) return false;
      const marker = view.getUint8(offset + 1);
      offset += 2;

      // Start of Scan or End of Image: stop looking for metadata segments.
      if (marker === 0xda || marker === 0xd9) return false;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;

      if (offset + 2 > view.byteLength) return false;
      const segmentLength = view.getUint16(offset, false);
      if (segmentLength < 2 || offset + segmentLength > view.byteLength) return false;

      // APP1 segment with "Exif\0\0" header.
      if (marker === 0xe1 && segmentLength >= 14) {
        const exifStart = offset + 2;
        const isExif =
          view.getUint8(exifStart) === 0x45 && // E
          view.getUint8(exifStart + 1) === 0x78 && // x
          view.getUint8(exifStart + 2) === 0x69 && // i
          view.getUint8(exifStart + 3) === 0x66 && // f
          view.getUint8(exifStart + 4) === 0x00 &&
          view.getUint8(exifStart + 5) === 0x00;

        if (isExif) {
          const tiffStart = exifStart + 6;
          if (tiffStart + 8 > view.byteLength) return false;
          const byteOrder = view.getUint16(tiffStart, false);
          const littleEndian = byteOrder === 0x4949;
          if (!littleEndian && byteOrder !== 0x4d4d) return false;

          const ifdOffset = view.getUint32(tiffStart + 4, littleEndian);
          const ifdStart = tiffStart + ifdOffset;
          if (ifdStart + 2 > view.byteLength) return false;

          const entryCount = view.getUint16(ifdStart, littleEndian);
          for (let i = 0; i < entryCount; i += 1) {
            const entryOffset = ifdStart + 2 + i * 12;
            if (entryOffset + 12 > view.byteLength) break;
            const tag = view.getUint16(entryOffset, littleEndian);
            if (tag === 0x0112) {
              const orientation = view.getUint16(entryOffset + 8, littleEndian);
              return orientation >= 2 && orientation <= 8;
            }
          }
          return false;
        }
      }

      offset += segmentLength;
    }
  } catch {
    return false;
  }

  return false;
}

function loadWithImageElement(file: File): Promise<DecodedImage> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.decoding = 'async';

    let settled = false;
    const revoke = () => {
      URL.revokeObjectURL(objectUrl);
    };

    img.onload = () => {
      if (settled) return;
      settled = true;
      const width = img.naturalWidth;
      const height = img.naturalHeight;
      if (width <= 0 || height <= 0) {
        revoke();
        reject(new Error('Image has invalid or zero dimensions.'));
        return;
      }
      resolve({
        source: img,
        width,
        height,
        cleanup: () => {
          img.src = '';
          revoke();
        },
      });
    };

    img.onerror = () => {
      if (settled) return;
      settled = true;
      revoke();
      reject(new Error('Unsupported or corrupted image file.'));
    };

    img.src = objectUrl;
  });
}

async function decodeImageFile(file: File): Promise<DecodedImage> {
  if (!isSvgFile(file) && typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, {
        imageOrientation: 'from-image',
      });
      if (bitmap.width <= 0 || bitmap.height <= 0) {
        bitmap.close();
        throw new Error('Image has invalid or zero dimensions.');
      }
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => {
          bitmap.close();
        },
      };
    } catch {
      // Fall back to HTMLImageElement.
    }
  }

  return loadWithImageElement(file);
}

function clampCanvasDimensions(
  srcWidth: number,
  srcHeight: number,
): { width: number; height: number } {
  let width = Math.max(1, Math.round(srcWidth));
  let height = Math.max(1, Math.round(srcHeight));

  if (width > MAX_CANVAS_DIMENSION || height > MAX_CANVAS_DIMENSION) {
    const dimScale = Math.min(
      MAX_CANVAS_DIMENSION / width,
      MAX_CANVAS_DIMENSION / height,
    );
    width = Math.max(1, Math.floor(width * dimScale));
    height = Math.max(1, Math.floor(height * dimScale));
  }
  const area = width * height;
  if (area > MAX_CANVAS_AREA) {
    const areaScale = Math.sqrt(MAX_CANVAS_AREA / area);
    width = Math.max(1, Math.floor(width * areaScale));
    height = Math.max(1, Math.floor(height * areaScale));
  }

  return { width, height };
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality?: number,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error(`Browser failed to encode image as ${mimeType}.`));
          return;
        }
        resolve(blob);
      },
      mimeType,
      quality,
    );
  });
}

async function embedViaCanvas(
  pdfDoc: PDFDocument,
  file: File,
  preferJpeg: boolean,
): Promise<PDFImage> {
  let decoded: DecodedImage | null = null;
  let canvas: HTMLCanvasElement | null = null;

  try {
    decoded = await decodeImageFile(file);
    const { width, height } = clampCanvasDimensions(decoded.width, decoded.height);

    canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not initialize 2D canvas context.');
    }

    if (preferJpeg) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(decoded.source, 0, 0, width, height);

    if (preferJpeg) {
      const jpgBlob = await canvasToBlob(canvas, 'image/jpeg', FALLBACK_JPEG_QUALITY);
      const jpgBytes = new Uint8Array(await jpgBlob.arrayBuffer());
      return await pdfDoc.embedJpg(jpgBytes);
    }

    const pngBlob = await canvasToBlob(canvas, 'image/png');
    const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
    return await pdfDoc.embedPng(pngBytes);
  } finally {
    decoded?.cleanup();
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }
}

async function embedImageFile(pdfDoc: PDFDocument, file: File): Promise<PDFImage> {
  if (file.size === 0) {
    throw new Error('File is empty.');
  }

  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const lowerName = file.name.toLowerCase();
  const lowerType = file.type.toLowerCase();

  const looksLikePng =
    hasPngSignature(bytes) || lowerType === 'image/png' || lowerName.endsWith('.png');
  const looksLikeJpeg =
    hasJpegSignature(bytes) ||
    lowerType === 'image/jpeg' ||
    lowerType === 'image/jpg' ||
    lowerName.endsWith('.jpg') ||
    lowerName.endsWith('.jpeg');

  if (looksLikePng && hasPngSignature(bytes)) {
    try {
      return await pdfDoc.embedPng(bytes);
    } catch {
      // Fall through to canvas (handles APNG / unsupported PNG encodings).
    }
  }

  if (looksLikeJpeg && hasJpegSignature(bytes) && !jpegNeedsExifOrientation(bytes)) {
    try {
      return await pdfDoc.embedJpg(bytes);
    } catch {
      // Fall through to canvas (handles CMYK / unusual progressive JPEGs).
    }
  }

  // Fallback for WebP, GIF, BMP, SVG, AVIF, EXIF-rotated JPEGs, or rejected PNG/JPEG bytes.
  return embedViaCanvas(pdfDoc, file, looksLikeJpeg);
}

interface PageLayout {
  pageWidth: number;
  pageHeight: number;
  x: number;
  y: number;
  drawWidth: number;
  drawHeight: number;
}

function computePageLayout(
  imgWidth: number,
  imgHeight: number,
  pageSize: PdfPageSize,
  orientation: PdfOrientation,
  rawMarginPt: number,
): PageLayout {
  const safeMargin = Math.max(0, Number.isFinite(rawMarginPt) ? rawMarginPt : 0);

  if (pageSize === 'fit') {
    const margin = Math.min(safeMargin, MAX_PDF_PAGE_PT * 0.25);
    const maxContent = MAX_PDF_PAGE_PT - margin * 2;
    let drawWidth = imgWidth;
    let drawHeight = imgHeight;

    if (drawWidth > maxContent || drawHeight > maxContent) {
      const scale = Math.min(maxContent / drawWidth, maxContent / drawHeight);
      drawWidth *= scale;
      drawHeight *= scale;
    }

    return {
      pageWidth: drawWidth + margin * 2,
      pageHeight: drawHeight + margin * 2,
      x: margin,
      y: margin,
      drawWidth,
      drawHeight,
    };
  }

  const base = FIXED_PAGE_SIZES[pageSize];
  const useLandscape =
    orientation === 'landscape' ||
    (orientation === 'auto' && imgWidth > imgHeight);

  const pageWidth = useLandscape ? Math.max(base.width, base.height) : Math.min(base.width, base.height);
  const pageHeight = useLandscape ? Math.min(base.width, base.height) : Math.max(base.width, base.height);

  const margin = Math.min(safeMargin, Math.min(pageWidth, pageHeight) * 0.45);
  const availWidth = Math.max(1, pageWidth - margin * 2);
  const availHeight = Math.max(1, pageHeight - margin * 2);

  const fitScale = Math.min(availWidth / imgWidth, availHeight / imgHeight);
  const drawWidth = imgWidth * fitScale;
  const drawHeight = imgHeight * fitScale;

  return {
    pageWidth,
    pageHeight,
    x: (pageWidth - drawWidth) / 2,
    y: (pageHeight - drawHeight) / 2,
    drawWidth,
    drawHeight,
  };
}

function resolveOutputFilename(files: File[], outputName?: string): string {
  const trimmed = outputName?.trim();
  if (trimmed) {
    return replaceExtension(trimmed, 'pdf');
  }
  if (files.length === 1 && files[0]) {
    return replaceExtension(files[0].name, 'pdf');
  }
  return 'images.pdf';
}

export async function convertImagesToPdf(
  files: File[],
  options: ImageToPdfOptions,
  onProgress?: ProgressCallback,
): Promise<ToolResult> {
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error('Please select at least one image file to convert to PDF.');
  }

  const defaultMargin = options.pageSize === 'fit' ? 0 : 24;
  const marginPt =
    typeof options.marginPt === 'number' && Number.isFinite(options.marginPt)
      ? Math.max(0, options.marginPt)
      : defaultMargin;

  onProgress?.(0, `Preparing ${files.length} image${files.length === 1 ? '' : 's'}...`);

  const pdfDoc = await PDFDocument.create();
  const total = files.length;
  const errors: string[] = [];
  let addedPages = 0;

  for (let i = 0; i < total; i += 1) {
    const file = files[i];
    if (!file) continue;

    const progress = Math.round(5 + (i / total) * 85);
    onProgress?.(progress, `Adding ${file.name} (${i + 1}/${total})...`);

    try {
      const embedded = await embedImageFile(pdfDoc, file);
      if (embedded.width <= 0 || embedded.height <= 0) {
        throw new Error('Image has invalid or zero dimensions.');
      }

      const layout = computePageLayout(
        embedded.width,
        embedded.height,
        options.pageSize,
        options.orientation,
        marginPt,
      );

      const page = pdfDoc.addPage([layout.pageWidth, layout.pageHeight]);
      page.drawImage(embedded, {
        x: layout.x,
        y: layout.y,
        width: layout.drawWidth,
        height: layout.drawHeight,
      });
      addedPages += 1;
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'Unknown error.';
      errors.push(`${file.name}: ${reason}`);
    }
  }

  if (addedPages === 0) {
    throw new Error(
      `Failed to create PDF from the selected image${total === 1 ? '' : 's'}. ${errors.join(' | ')}`,
    );
  }

  onProgress?.(94, 'Saving PDF document...');
  const pdfBytes = await pdfDoc.save();
  const blob = new Blob([pdfBytes.slice()], { type: 'application/pdf' });
  const filename = resolveOutputFilename(files, options.outputName);

  const outputFile: ConvertedFile = {
    blob,
    filename,
    mimeType: 'application/pdf',
    size: blob.size,
  };

  onProgress?.(100, 'PDF created.');

  const summary = `Created ${filename} with ${addedPages} page${addedPages === 1 ? '' : 's'} (${formatFileSize(blob.size)}).`;
  const warning =
    errors.length > 0
      ? `Skipped ${errors.length} file${errors.length === 1 ? '' : 's'}: ${errors.join(' | ')}`
      : undefined;

  return {
    files: [outputFile],
    summary,
    ...(warning ? { warning } : {}),
  };
}
