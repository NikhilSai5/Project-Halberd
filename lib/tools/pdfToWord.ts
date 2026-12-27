import {
  Document,
  HeadingLevel,
  Packer,
  PageBreak,
  Paragraph,
  TextRun,
} from 'docx';
import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  PDFPageProxy,
  TextItem,
  TextMarkedContent,
  TextStyle,
} from 'pdfjs-dist/types/src/display/api';
import { parsePageRange } from './pdfToImage';
import { getConfiguredPdfJs } from './pdfWorker';
import type { ConvertedFile, ProgressCallback, ToolResult } from './types';
import { replaceExtension } from './types';

export interface PdfToWordOptions {
  pageRange?: string;
  includePageBreaks?: boolean;
  preserveLayoutSpacing?: boolean;
}

const DOCX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PDF_MAGIC_HEADER = '%PDF-';
const BOLD_FONT_PATTERN = /bold|black|heavy|semibold|demibold|[-_]bd\b/i;
const ITALIC_FONT_PATTERN = /italic|oblique|[-_]it\b/i;
const LIST_ITEM_PATTERN = /^([•●▪◦\-*–—]\s+|\d{1,3}[.)]\s+)/;

interface PositionedItem {
  str: string;
  x: number;
  y: number;
  width: number;
  fontSize: number;
  bold: boolean;
  italic: boolean;
}

interface StyledRun {
  text: string;
  bold: boolean;
  italic: boolean;
  fontSize: number;
}

interface ExtractedLine {
  y: number;
  lineHeight: number;
  dominantFontSize: number;
  runs: StyledRun[];
  text: string;
}

interface ExtractedPage {
  pageNumber: number;
  lines: ExtractedLine[];
}

type HeadingLevelValue = (typeof HeadingLevel)[keyof typeof HeadingLevel];

function isTextItem(item: TextItem | TextMarkedContent): item is TextItem {
  return 'str' in item;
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

function detectFontFlags(
  fontName: string,
  styles: Record<string, TextStyle>,
): { bold: boolean; italic: boolean } {
  const fontFamily = styles[fontName]?.fontFamily ?? '';
  const hint = `${fontName} ${fontFamily}`;
  return {
    bold: BOLD_FONT_PATTERN.test(hint),
    italic: ITALIC_FONT_PATTERN.test(hint),
  };
}

function extractFontSize(item: TextItem): number {
  const a = Number(item.transform[0]) || 0;
  const b = Number(item.transform[1]) || 0;
  const transformSize = Math.hypot(a, b);
  if (transformSize > 0.5) return transformSize;

  const height = Math.abs(Number(item.height) || 0);
  if (height > 0.5) return height;

  return 12;
}

function computeWeightedMedian(entries: Array<{ value: number; weight: number }>, fallback: number): number {
  const valid = entries.filter((entry) => Number.isFinite(entry.value) && entry.value > 0 && entry.weight > 0);
  if (valid.length === 0) return fallback;

  valid.sort((a, b) => a.value - b.value);
  const totalWeight = valid.reduce((sum, entry) => sum + entry.weight, 0);
  const midpoint = totalWeight / 2;

  let cumulative = 0;
  for (const entry of valid) {
    cumulative += entry.weight;
    if (cumulative >= midpoint) {
      return entry.value;
    }
  }
  return valid[valid.length - 1]?.value ?? fallback;
}

function computeMedian(values: number[], fallback: number): number {
  if (values.length === 0) return fallback;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid] ?? fallback;
  }
  const left = sorted[mid - 1] ?? fallback;
  const right = sorted[mid] ?? fallback;
  return (left + right) / 2;
}

function appendRun(runs: StyledRun[], incoming: StyledRun): void {
  if (!incoming.text) return;
  const previous = runs[runs.length - 1];
  if (
    previous &&
    previous.bold === incoming.bold &&
    previous.italic === incoming.italic &&
    Math.abs(previous.fontSize - incoming.fontSize) < 0.4
  ) {
    previous.text += incoming.text;
  } else {
    runs.push({ ...incoming });
  }
}

function trimRuns(runs: StyledRun[]): StyledRun[] {
  const result = runs.map((run) => ({ ...run }));

  while (result.length > 0) {
    const first = result[0];
    if (!first) break;
    const trimmed = first.text.trimStart();
    if (!trimmed) {
      result.shift();
      continue;
    }
    first.text = trimmed;
    break;
  }

  while (result.length > 0) {
    const last = result[result.length - 1];
    if (!last) break;
    const trimmed = last.text.trimEnd();
    if (!trimmed) {
      result.pop();
      continue;
    }
    last.text = trimmed;
    break;
  }

  return result;
}

function groupItemsIntoLines(
  rawItems: Array<TextItem | TextMarkedContent>,
  styles: Record<string, TextStyle>,
  preserveLayoutSpacing: boolean,
): ExtractedLine[] {
  const positioned: PositionedItem[] = [];

  for (const raw of rawItems) {
    if (!isTextItem(raw)) continue;
    if (!raw.str) continue;

    const x = Number(raw.transform[4]) || 0;
    const y = Number(raw.transform[5]) || 0;
    const fontSize = extractFontSize(raw);
    const width = Math.max(0, Number(raw.width) || 0);
    const { bold, italic } = detectFontFlags(raw.fontName ?? '', styles);

    positioned.push({
      str: raw.str,
      x,
      y,
      width,
      fontSize,
      bold,
      italic,
    });
  }

  if (positioned.length === 0) return [];

  // PDF coordinate space has Y increasing upward, so sort top-to-bottom first.
  positioned.sort((a, b) => {
    const dy = b.y - a.y;
    if (Math.abs(dy) > 0.5) return dy;
    return a.x - b.x;
  });

  const clusters: Array<{ anchorY: number; maxFontSize: number; items: PositionedItem[] }> = [];

  for (const item of positioned) {
    let matchedCluster: (typeof clusters)[number] | undefined;
    let bestDistance = Number.POSITIVE_INFINITY;

    for (let i = clusters.length - 1; i >= 0; i -= 1) {
      const cluster = clusters[i];
      if (!cluster) continue;
      const distance = Math.abs(cluster.anchorY - item.y);
      const tolerance = Math.max(2, Math.min(item.fontSize, cluster.maxFontSize) * 0.45);
      if (distance <= tolerance && distance < bestDistance) {
        bestDistance = distance;
        matchedCluster = cluster;
      } else if (cluster.anchorY - item.y > Math.max(item.fontSize, cluster.maxFontSize) * 2) {
        // Clusters are ordered top-to-bottom, so older lines are strictly further away.
        break;
      }
    }

    if (matchedCluster) {
      matchedCluster.items.push(item);
      matchedCluster.maxFontSize = Math.max(matchedCluster.maxFontSize, item.fontSize);
      const count = matchedCluster.items.length;
      matchedCluster.anchorY = (matchedCluster.anchorY * (count - 1) + item.y) / count;
    } else {
      clusters.push({
        anchorY: item.y,
        maxFontSize: item.fontSize,
        items: [item],
      });
    }
  }

  clusters.sort((a, b) => b.anchorY - a.anchorY);

  const lines: ExtractedLine[] = [];

  for (const cluster of clusters) {
    cluster.items.sort((a, b) => a.x - b.x);

    const runs: StyledRun[] = [];
    let prev: PositionedItem | undefined;
    let prevEnd = 0;

    for (const item of cluster.items) {
      if (prev) {
        const gap = item.x - prevEnd;
        const refSize = Math.min(prev.fontSize, item.fontSize);
        const spaceThreshold = Math.max(1.5, refSize * 0.18);
        const alreadyHasSpace = /\s$/.test(prev.str) || /^\s/.test(item.str);

        if (gap > spaceThreshold && !alreadyHasSpace) {
          let spacer = ' ';
          if (preserveLayoutSpacing && gap > refSize * 1.2) {
            const avgCharWidth = Math.max(2, refSize * 0.28);
            const extraSpaces = Math.min(16, Math.max(1, Math.round(gap / avgCharWidth)));
            spacer = ' '.repeat(extraSpaces);
          }
          appendRun(runs, {
            text: spacer,
            bold: prev.bold,
            italic: prev.italic,
            fontSize: prev.fontSize,
          });
        }
      }

      appendRun(runs, {
        text: item.str,
        bold: item.bold,
        italic: item.italic,
        fontSize: item.fontSize,
      });

      const estimatedWidth = item.width > 0 ? item.width : item.str.length * item.fontSize * 0.5;
      prev = item;
      prevEnd = item.x + estimatedWidth;
    }

    const cleanedRuns = trimRuns(runs);
    const text = cleanedRuns.map((run) => run.text).join('').trim();
    if (!text) continue;

    let sizeWeightSum = 0;
    let totalWeight = 0;
    for (const run of cleanedRuns) {
      const weight = run.text.trim().length;
      if (weight > 0) {
        sizeWeightSum += run.fontSize * weight;
        totalWeight += weight;
      }
    }

    const dominantFontSize = totalWeight > 0 ? sizeWeightSum / totalWeight : cluster.maxFontSize;
    lines.push({
      y: cluster.anchorY,
      lineHeight: cluster.maxFontSize,
      dominantFontSize,
      runs: cleanedRuns,
      text,
    });
  }

  return lines;
}

function classifyHeading(line: ExtractedLine, medianBodySize: number): HeadingLevelValue | undefined {
  if (line.text.length > 240) return undefined;
  const ratio = line.dominantFontSize / medianBodySize;
  if (ratio >= 1.45 && line.text.length <= 200) {
    return HeadingLevel.HEADING_1;
  }
  if (ratio >= 1.2) {
    return HeadingLevel.HEADING_2;
  }
  return undefined;
}

function runsToTextRuns(runs: StyledRun[], heading: HeadingLevelValue | undefined): TextRun[] {
  return runs.map((run) => {
    const halfPoints = Math.min(96, Math.max(12, Math.round(run.fontSize * 2)));
    return new TextRun({
      text: run.text,
      bold: heading !== undefined ? true : run.bold || undefined,
      italics: run.italic || undefined,
      size: halfPoints,
    });
  });
}

function buildPageParagraphs(
  lines: ExtractedLine[],
  medianBodySize: number,
  preserveLayoutSpacing: boolean,
): Paragraph[] {
  if (lines.length === 0) return [];

  const bodyGaps: number[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const prev = lines[i - 1];
    const curr = lines[i];
    if (!prev || !curr) continue;
    const gap = prev.y - curr.y;
    if (gap > 0 && gap < medianBodySize * 2.5) {
      bodyGaps.push(gap);
    }
  }
  const medianLineGap = computeMedian(bodyGaps, medianBodySize * 1.35);
  const paragraphGapThreshold = preserveLayoutSpacing
    ? Math.max(medianLineGap * 1.25, medianBodySize * 1.45)
    : Math.max(medianLineGap * 1.45, medianBodySize * 1.75);

  const paragraphs: Paragraph[] = [];
  let bufferRuns: StyledRun[] = [];
  let bufferHeading: HeadingLevelValue | undefined;
  let prevLine: ExtractedLine | undefined;

  const flushParagraph = (): void => {
    const trimmed = trimRuns(bufferRuns);
    if (trimmed.length === 0) {
      bufferRuns = [];
      bufferHeading = undefined;
      return;
    }

    const spacingAfter = bufferHeading === HeadingLevel.HEADING_1
      ? 180
      : bufferHeading === HeadingLevel.HEADING_2
        ? 140
        : 120;

    paragraphs.push(
      new Paragraph({
        heading: bufferHeading,
        spacing: {
          before: bufferHeading !== undefined ? 200 : 0,
          after: spacingAfter,
        },
        children: runsToTextRuns(trimmed, bufferHeading),
      }),
    );

    bufferRuns = [];
    bufferHeading = undefined;
  };

  for (const line of lines) {
    const heading = classifyHeading(line, medianBodySize);
    const verticalGap = prevLine ? prevLine.y - line.y : 0;
    const isNewParagraphByGap = prevLine !== undefined && verticalGap > paragraphGapThreshold;
    const isListStart = LIST_ITEM_PATTERN.test(line.text);
    const headingChanged = prevLine !== undefined && (heading !== undefined || bufferHeading !== undefined);

    if (
      prevLine !== undefined &&
      (headingChanged || isNewParagraphByGap || isListStart || (preserveLayoutSpacing && verticalGap > medianBodySize * 1.4))
    ) {
      flushParagraph();
    }

    if (bufferRuns.length === 0) {
      bufferHeading = heading;
    } else {
      const lastRun = bufferRuns[bufferRuns.length - 1];
      if (lastRun && !/\s$/.test(lastRun.text)) {
        appendRun(bufferRuns, {
          text: ' ',
          bold: false,
          italic: false,
          fontSize: line.dominantFontSize,
        });
      }
    }

    for (const run of line.runs) {
      appendRun(bufferRuns, run);
    }

    prevLine = line;
  }

  flushParagraph();
  return paragraphs;
}

/**
 * Extracts selectable text and basic heading/formatting structure from a PDF
 * and generates a `.docx` Word document strictly offline.
 */
export async function convertPdfToWord(
  file: File,
  options: PdfToWordOptions = {},
  onProgress?: ProgressCallback,
): Promise<ToolResult> {
  const includePageBreaks = options.includePageBreaks !== false;
  const preserveLayoutSpacing = options.preserveLayoutSpacing === true;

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
    const extractedPages: ExtractedPage[] = [];
    const fontSizeWeights: Array<{ value: number; weight: number }> = [];
    let totalCharacters = 0;

    for (let i = 0; i < selectedPages.length; i += 1) {
      const pageNum = selectedPages[i];
      if (pageNum === undefined) continue;

      onProgress?.(
        10 + Math.round((i / selectedPages.length) * 65),
        `Extracting text from page ${pageNum} (${i + 1}/${selectedPages.length})...`,
      );

      let page: PDFPageProxy | null = null;
      try {
        page = await pdf.getPage(pageNum);
        const textContent = await page.getTextContent();
        const lines = groupItemsIntoLines(textContent.items, textContent.styles, preserveLayoutSpacing);

        for (const line of lines) {
          const nonSpaceLen = line.text.replace(/\s+/g, '').length;
          totalCharacters += nonSpaceLen;
          if (nonSpaceLen > 0) {
            fontSizeWeights.push({ value: line.dominantFontSize, weight: nonSpaceLen });
          }
        }

        extractedPages.push({ pageNumber: pageNum, lines });
      } finally {
        page?.cleanup();
      }
    }

    onProgress?.(80, 'Building Word document...');

    const medianBodySize = computeWeightedMedian(fontSizeWeights, 12);
    const children: Paragraph[] = [];

    for (let i = 0; i < extractedPages.length; i += 1) {
      const page = extractedPages[i];
      if (!page) continue;

      if (i > 0 && includePageBreaks) {
        children.push(
          new Paragraph({
            children: [new PageBreak()],
          }),
        );
      }

      const pageParagraphs = buildPageParagraphs(page.lines, medianBodySize, preserveLayoutSpacing);
      children.push(...pageParagraphs);
    }

    if (children.length === 0) {
      children.push(new Paragraph({}));
    }

    const doc = new Document({
      sections: [
        {
          properties: {},
          children,
        },
      ],
    });

    onProgress?.(92, 'Packing .docx archive...');
    const rawBlob = await Packer.toBlob(doc);
    const blob = rawBlob.type === DOCX_MIME_TYPE
      ? rawBlob
      : new Blob([rawBlob], { type: DOCX_MIME_TYPE });

    const converted: ConvertedFile = {
      blob,
      filename: replaceExtension(file.name, 'docx'),
      mimeType: DOCX_MIME_TYPE,
      size: blob.size,
    };

    onProgress?.(100, 'Done');

    if (totalCharacters === 0) {
      return {
        files: [converted],
        summary: `Created blank Word document from ${selectedPages.length} page${selectedPages.length === 1 ? '' : 's'}`,
        warning:
          'No selectable text was found in the selected PDF pages. This PDF appears to be scanned or image-only, and offline OCR is not included.',
      };
    }

    return {
      files: [converted],
      summary: `Extracted text from ${selectedPages.length} page${selectedPages.length === 1 ? '' : 's'} into Word document`,
    };
  } catch (error: unknown) {
    throw mapPdfError(error, pdfjsLib, 'Failed to convert PDF to Word.');
  } finally {
    if (pdf) {
      await pdf.cleanup().catch(() => undefined);
    }
    if (loadingTask) {
      await loadingTask.destroy().catch(() => undefined);
    }
  }
}
