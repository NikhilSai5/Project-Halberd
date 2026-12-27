import {
  formatFileSize,
  replaceExtension,
  type ConvertedFile,
  type ProgressCallback,
  type ToolResult,
} from './types';

export type ImageOutputFormat = 'png' | 'jpeg' | 'webp';

export interface ImageConverterOptions {
  format: ImageOutputFormat;
  quality?: number;
  maxWidth?: number;
  maxHeight?: number;
  backgroundColor?: string;
}

interface FormatMeta {
  mimeType: string;
  extension: string;
  label: string;
  lossy: boolean;
  supportsAlpha: boolean;
  defaultQuality: number;
}

const FORMAT_META: Record<ImageOutputFormat, FormatMeta> = {
  png: {
    mimeType: 'image/png',
    extension: 'png',
    label: 'PNG',
    lossy: false,
    supportsAlpha: true,
    defaultQuality: 1,
  },
  jpeg: {
    mimeType: 'image/jpeg',
    extension: 'jpg',
    label: 'JPEG',
    lossy: true,
    supportsAlpha: false,
    defaultQuality: 0.92,
  },
  webp: {
    mimeType: 'image/webp',
    extension: 'webp',
    label: 'WebP',
    lossy: true,
    supportsAlpha: true,
    defaultQuality: 0.92,
  },
};

const MAX_CANVAS_DIMENSION = 16384;
const MAX_CANVAS_AREA = 128_000_000;

interface DecodedImage {
  source: CanvasImageSource;
  width: number;
  height: number;
  cleanup: () => void;
}

function isSvgFile(file: File): boolean {
  const mime = file.type.toLowerCase();
  return mime === 'image/svg+xml' || file.name.toLowerCase().endsWith('.svg');
}

function clampQuality(quality: number | undefined, fallback: number): number {
  if (typeof quality !== 'number' || !Number.isFinite(quality)) return fallback;
  return Math.min(1, Math.max(0, quality));
}

function normalizeMaxDimension(value: number | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  return Math.floor(value);
}

function computeTargetDimensions(
  srcWidth: number,
  srcHeight: number,
  maxWidth: number | undefined,
  maxHeight: number | undefined,
): { width: number; height: number } {
  let scale = 1;
  if (maxWidth !== undefined && srcWidth > maxWidth) {
    scale = Math.min(scale, maxWidth / srcWidth);
  }
  if (maxHeight !== undefined && srcHeight > maxHeight) {
    scale = Math.min(scale, maxHeight / srcHeight);
  }

  let width = Math.max(1, Math.round(srcWidth * scale));
  let height = Math.max(1, Math.round(srcHeight * scale));

  // Guard against browser canvas dimension/area limits on huge images.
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
  if (file.size === 0) {
    throw new Error('File is empty.');
  }

  // SVGs are not supported by createImageBitmap in Chromium; go straight to HTMLImageElement.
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
      // Fall back to HTMLImageElement for formats/edge cases createImageBitmap rejects.
    }
  }

  return loadWithImageElement(file);
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality: number | undefined,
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

function getUniqueFilename(candidate: string, used: Set<string>): string {
  const lower = candidate.toLowerCase();
  if (!used.has(lower)) {
    used.add(lower);
    return candidate;
  }
  const lastDot = candidate.lastIndexOf('.');
  const base = lastDot > 0 ? candidate.slice(0, lastDot) : candidate;
  const ext = lastDot > 0 ? candidate.slice(lastDot) : '';
  let counter = 2;
  let next = `${base} (${counter})${ext}`;
  while (used.has(next.toLowerCase())) {
    counter += 1;
    next = `${base} (${counter})${ext}`;
  }
  used.add(next.toLowerCase());
  return next;
}

async function convertSingleImage(
  file: File,
  meta: FormatMeta,
  quality: number | undefined,
  maxWidth: number | undefined,
  maxHeight: number | undefined,
  backgroundColor: string,
): Promise<ConvertedFile> {
  let decoded: DecodedImage | null = null;
  let canvas: HTMLCanvasElement | null = null;

  try {
    decoded = await decodeImageFile(file);
    const { width, height } = computeTargetDimensions(
      decoded.width,
      decoded.height,
      maxWidth,
      maxHeight,
    );

    canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not initialize 2D canvas context.');
    }

    if (!meta.supportsAlpha) {
      ctx.fillStyle = backgroundColor;
      ctx.fillRect(0, 0, width, height);
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(decoded.source, 0, 0, width, height);

    const blob = await canvasToBlob(canvas, meta.mimeType, meta.lossy ? quality : undefined);
    const filename = replaceExtension(file.name, meta.extension);

    return {
      blob,
      filename,
      mimeType: blob.type || meta.mimeType,
      size: blob.size,
    };
  } finally {
    decoded?.cleanup();
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }
}

export async function convertImages(
  files: File[],
  options: ImageConverterOptions,
  onProgress?: ProgressCallback,
): Promise<ToolResult> {
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error('Please select at least one image file to convert.');
  }

  const meta = FORMAT_META[options.format];
  if (!meta) {
    throw new Error(`Unsupported output format: ${String(options.format)}`);
  }

  const quality = meta.lossy ? clampQuality(options.quality, meta.defaultQuality) : undefined;
  const maxWidth = normalizeMaxDimension(options.maxWidth);
  const maxHeight = normalizeMaxDimension(options.maxHeight);
  const backgroundColor = options.backgroundColor?.trim() || '#ffffff';

  const converted: ConvertedFile[] = [];
  const errors: string[] = [];
  const usedNames = new Set<string>();
  const total = files.length;
  let totalOutputBytes = 0;

  onProgress?.(0, `Preparing ${total} image${total === 1 ? '' : 's'}...`);

  for (let i = 0; i < total; i += 1) {
    const file = files[i];
    if (!file) continue;

    const startPercent = Math.round((i / total) * 95);
    onProgress?.(startPercent, `Converting ${file.name} (${i + 1}/${total})...`);

    try {
      const result = await convertSingleImage(
        file,
        meta,
        quality,
        maxWidth,
        maxHeight,
        backgroundColor,
      );
      const uniqueFilename = getUniqueFilename(result.filename, usedNames);
      const finalFile: ConvertedFile = {
        ...result,
        filename: uniqueFilename,
      };
      converted.push(finalFile);
      totalOutputBytes += finalFile.size;
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'Unknown conversion error.';
      errors.push(`${file.name}: ${reason}`);
    }

    const donePercent = Math.round(((i + 1) / total) * 95);
    onProgress?.(donePercent, `Converted ${converted.length} of ${total}...`);
  }

  if (converted.length === 0) {
    throw new Error(
      `Failed to convert image${total === 1 ? '' : 's'}. ${errors.join(' | ')}`,
    );
  }

  onProgress?.(100, 'Conversion complete.');

  const summary = `Converted ${converted.length} of ${total} image${total === 1 ? '' : 's'} to ${meta.label} (${formatFileSize(totalOutputBytes)} total).`;
  const warning =
    errors.length > 0
      ? `Skipped ${errors.length} file${errors.length === 1 ? '' : 's'}: ${errors.join(' | ')}`
      : undefined;

  return {
    files: converted,
    summary,
    ...(warning ? { warning } : {}),
  };
}
