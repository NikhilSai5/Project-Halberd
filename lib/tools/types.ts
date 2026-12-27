import JSZip from 'jszip';

export type ToolId =
  | 'image-to-pdf'
  | 'pdf-to-image'
  | 'pdf-to-word'
  | 'word-to-pdf'
  | 'image-converter';

export interface ConvertedFile {
  blob: Blob;
  filename: string;
  mimeType: string;
  size: number;
}

export type ProgressCallback = (percent: number, message: string) => void;

export interface ToolResult {
  files: ConvertedFile[];
  warning?: string;
  summary?: string;
}

const INVALID_FILENAME_CHARS = /[<>:"/\\|?*\u0000-\u001F]/g;
const ZIP_MIME_TYPE = 'application/zip';

export function sanitizeBaseName(filename: string): string {
  const leaf = filename.split(/[/\\]/).pop() ?? filename;
  const lastDot = leaf.lastIndexOf('.');
  const withoutExt = lastDot > 0 ? leaf.slice(0, lastDot) : leaf;
  const cleaned = withoutExt
    .replace(INVALID_FILENAME_CHARS, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s-]+|[.\s-]+$/g, '');
  return cleaned || 'file';
}

export function replaceExtension(filename: string, ext: string): string {
  const base = sanitizeBaseName(filename);
  const cleanExt = ext.trim().replace(/^\.+/, '').replace(INVALID_FILENAME_CHARS, '');
  return cleanExt ? `${base}.${cleanExt}` : base;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const decimals = value >= 100 ? 0 : 1;
  return `${value.toFixed(decimals)} ${units[unitIndex] ?? 'GB'}`;
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}

function getUniqueZipEntryName(rawName: string, usedNames: Set<string>): string {
  const normalized = rawName.split(/[/\\]/).pop()?.replace(INVALID_FILENAME_CHARS, '-').trim() || 'file';
  if (!usedNames.has(normalized.toLowerCase())) {
    usedNames.add(normalized.toLowerCase());
    return normalized;
  }
  const lastDot = normalized.lastIndexOf('.');
  const base = lastDot > 0 ? normalized.slice(0, lastDot) : normalized;
  const ext = lastDot > 0 ? normalized.slice(lastDot) : '';
  let counter = 2;
  let candidate = `${base} (${counter})${ext}`;
  while (usedNames.has(candidate.toLowerCase())) {
    counter += 1;
    candidate = `${base} (${counter})${ext}`;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

export async function createZipFromFiles(
  files: ConvertedFile[],
  zipName: string,
): Promise<ConvertedFile> {
  const zip = new JSZip();
  const usedNames = new Set<string>();
  for (const file of files) {
    const entryName = getUniqueZipEntryName(file.filename, usedNames);
    zip.file(entryName, file.blob);
  }
  const blob = await zip.generateAsync({
    type: 'blob',
    mimeType: ZIP_MIME_TYPE,
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
  const filename = replaceExtension(zipName, 'zip');
  return {
    blob,
    filename,
    mimeType: ZIP_MIME_TYPE,
    size: blob.size,
  };
}

export function isLegacyDocFile(file: File): boolean {
  const lowerName = file.name.toLowerCase();
  if (lowerName.endsWith('.docx')) return false;
  return lowerName.endsWith('.doc') || file.type === 'application/msword';
}
