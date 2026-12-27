import mammoth from 'mammoth';
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import type { PDFFont, PDFImage, PDFPage, RGB } from 'pdf-lib';
import {
  formatFileSize,
  isLegacyDocFile,
  replaceExtension,
} from './types';
import type { ProgressCallback, ToolResult } from './types';

export interface WordToPdfOptions {
  pageSize?: 'a4' | 'letter';
  marginPt?: number;
  fontSize?: number;
}

interface FontBundle {
  regular: PDFFont;
  bold: PDFFont;
  italic: PDFFont;
  boldItalic: PDFFont;
  mono: PDFFont;
}

interface TextStyle {
  bold: boolean;
  italic: boolean;
  code: boolean;
  link: boolean;
  underline: boolean;
  strike: boolean;
}

interface TextRun {
  kind: 'text';
  text: string;
  style: TextStyle;
}

interface BreakRun {
  kind: 'break';
}

type InlineRun = TextRun | BreakRun;

interface HeadingBlock {
  kind: 'heading';
  level: 1 | 2 | 3 | 4 | 5 | 6;
  runs: InlineRun[];
}

interface ParagraphBlock {
  kind: 'paragraph';
  runs: InlineRun[];
}

interface BlockquoteBlock {
  kind: 'blockquote';
  blocks: Block[];
}

interface CodeBlock {
  kind: 'code';
  text: string;
}

interface ListItemNode {
  blocks: Block[];
}

interface ListBlock {
  kind: 'list';
  ordered: boolean;
  start: number;
  items: ListItemNode[];
}

interface TableCellNode {
  isHeader: boolean;
  colSpan: number;
  rowSpan: number;
  blocks: Block[];
}

interface TableRowNode {
  isHeaderRow: boolean;
  cells: TableCellNode[];
}

interface TableBlock {
  kind: 'table';
  rows: TableRowNode[];
}

interface ImageBlock {
  kind: 'image';
  src: string;
  alt: string;
}

interface RuleBlock {
  kind: 'hr';
}

type Block =
  | HeadingBlock
  | ParagraphBlock
  | BlockquoteBlock
  | CodeBlock
  | ListBlock
  | TableBlock
  | ImageBlock
  | RuleBlock;

interface StyledSegment {
  text: string;
  font: PDFFont;
  size: number;
  color: RGB;
  underline: boolean;
  strike: boolean;
  isCode: boolean;
  width: number;
}

interface WrappedLine {
  segments: StyledSegment[];
  width: number;
  height: number;
}

interface RenderStats {
  replacedCharCount: number;
  skippedImageCount: number;
  convertedImageCount: number;
  tableCount: number;
}

interface RenderContext {
  pdfDoc: PDFDocument;
  fonts: FontBundle;
  supportedCodePoints: Set<number>;
  pageWidth: number;
  pageHeight: number;
  margin: number;
  baseFontSize: number;
  contentWidth: number;
  topY: number;
  bottomY: number;
  page: PDFPage;
  cursorY: number;
  stats: RenderStats;
}

const PAGE_SIZES: Record<'a4' | 'letter', readonly [number, number]> = {
  a4: [595.28, 841.89],
  letter: [612, 792],
};

const HEADING_SCALES: Record<1 | 2 | 3 | 4 | 5 | 6, number> = {
  1: 1.9,
  2: 1.5,
  3: 1.28,
  4: 1.12,
  5: 1.04,
  6: 0.96,
};

const COLORS = {
  text: rgb(0.118, 0.161, 0.231), // #1e293b
  heading: rgb(0.059, 0.09, 0.165), // #0f172a
  muted: rgb(0.392, 0.455, 0.545), // #64748b
  quoteText: rgb(0.2, 0.255, 0.333), // #334155
  quoteBar: rgb(0.58, 0.639, 0.722), // #94a3b8
  link: rgb(0.114, 0.306, 0.847), // #1d4ed8
  codeText: rgb(0.098, 0.145, 0.224), // #192539
  codeBg: rgb(0.945, 0.961, 0.976), // #f1f5f9
  codeBorder: rgb(0.886, 0.91, 0.941), // #e2e8f0
  tableHeaderBg: rgb(0.945, 0.961, 0.976), // #f1f5f9
  tableBorder: rgb(0.796, 0.835, 0.882), // #cbd5e1
  rule: rgb(0.82, 0.855, 0.898), // #d1dae5
};

const DEFAULT_STYLE: TextStyle = {
  bold: false,
  italic: false,
  code: false,
  link: false,
  underline: false,
  strike: false,
};

const INVISIBLE_CHARS = new Set<number>([
  0x00ad, // soft hyphen
  0x200b, // zero-width space
  0x200c, // zero-width non-joiner
  0x200d, // zero-width joiner
  0x2060, // word joiner
  0xfeff, // BOM
]);

const TYPOGRAPHY_MAP: Record<number, string> = {
  0x0009: '    ',
  0x00a0: ' ',
  0x2000: ' ',
  0x2001: ' ',
  0x2002: ' ',
  0x2003: ' ',
  0x2004: ' ',
  0x2005: ' ',
  0x2006: ' ',
  0x2007: ' ',
  0x2008: ' ',
  0x2009: ' ',
  0x200a: ' ',
  0x2028: ' ',
  0x2029: ' ',
  0x202f: ' ',
  0x205f: ' ',
  0x3000: ' ',
  0x2010: '-',
  0x2011: '-',
  0x2012: '-',
  0x2013: '-',
  0x2014: '-',
  0x2015: '-',
  0x2212: '-',
  0x2018: "'",
  0x2019: "'",
  0x201a: "'",
  0x201b: "'",
  0x2032: "'",
  0x201c: '"',
  0x201d: '"',
  0x201e: '"',
  0x201f: '"',
  0x2033: '"',
  0x2022: '*',
  0x2023: '*',
  0x2043: '-',
  0x25aa: '*',
  0x25ab: '*',
  0x25cf: '*',
  0x25e6: '*',
  0x2026: '...',
  0x2039: '<',
  0x203a: '>',
  0x2190: '<-',
  0x2192: '->',
  0x2194: '<->',
  0x21d2: '=>',
  0x2248: '~=',
  0x2260: '!=',
  0x2264: '<=',
  0x2265: '>=',
  0x2153: '1/3',
  0x2154: '2/3',
  0x215b: '1/8',
  0x2610: '[ ]',
  0x2611: '[x]',
  0x2713: '[x]',
  0x2714: '[x]',
  0x2717: '[!]',
  0x2718: '[!]',
  0xfb00: 'ff',
  0xfb01: 'fi',
  0xfb02: 'fl',
  0xfb03: 'ffi',
  0xfb04: 'ffl',
};

const MAX_INLINE_WARNINGS = 3;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function hasZipSignature(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 4) return false;
  const bytes = new Uint8Array(buffer, 0, 4);
  // Standard ZIP signatures: local file header, empty archive, spanned archive
  return (
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    ((bytes[2] === 0x03 && bytes[3] === 0x04) ||
      (bytes[2] === 0x05 && bytes[3] === 0x06) ||
      (bytes[2] === 0x07 && bytes[3] === 0x08))
  );
}

function sanitizeForWinAnsi(
  input: string,
  supportedCodePoints: Set<number>,
  stats: RenderStats,
): string {
  const normalized = input.normalize('NFC');
  let out = '';
  for (const ch of normalized) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;
    if (INVISIBLE_CHARS.has(cp)) continue;
    const mapped = TYPOGRAPHY_MAP[cp];
    if (mapped !== undefined) {
      out += mapped;
      continue;
    }
    if (supportedCodePoints.has(cp)) {
      out += ch;
      continue;
    }
    if (cp < 0x20 || cp === 0x7f) {
      continue;
    }
    stats.replacedCharCount += 1;
    out += '?';
  }
  return out;
}

function selectFont(fonts: FontBundle, style: TextStyle): PDFFont {
  if (style.code) return fonts.mono;
  if (style.bold && style.italic) return fonts.boldItalic;
  if (style.bold) return fonts.bold;
  if (style.italic) return fonts.italic;
  return fonts.regular;
}

function normalizeInlineRuns(runs: InlineRun[]): InlineRun[] {
  const result: InlineRun[] = [];
  let prevEndedWithSpace = true;

  for (const run of runs) {
    if (run.kind === 'break') {
      // Trim trailing space before an explicit line break
      const last = result[result.length - 1];
      if (last && last.kind === 'text') {
        last.text = last.text.replace(/ +$/, '');
        if (!last.text) result.pop();
      }
      result.push(run);
      prevEndedWithSpace = true;
      continue;
    }

    let collapsed = run.text.replace(/[ \t\r\n\f]+/g, ' ');
    if (prevEndedWithSpace) {
      collapsed = collapsed.replace(/^ +/, '');
    }
    if (!collapsed) continue;
    prevEndedWithSpace = collapsed.endsWith(' ');
    result.push({ kind: 'text', text: collapsed, style: run.style });
  }

  // Trim trailing spaces at end of block
  while (result.length > 0) {
    const last = result[result.length - 1];
    if (!last || last.kind !== 'text') break;
    last.text = last.text.replace(/ +$/, '');
    if (last.text) break;
    result.pop();
  }

  return result;
}

function hasVisibleRuns(runs: InlineRun[]): boolean {
  return runs.some((run) => run.kind === 'break' || (run.kind === 'text' && run.text.length > 0));
}

function collectInlineContent(
  parent: Node,
  style: TextStyle,
  runs: InlineRun[],
  blocks: Block[],
): void {
  const flushParagraph = () => {
    const normalized = normalizeInlineRuns(runs);
    runs.length = 0;
    if (hasVisibleRuns(normalized)) {
      blocks.push({ kind: 'paragraph', runs: normalized });
    }
  };

  for (const child of Array.from(parent.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      const value = child.nodeValue ?? '';
      if (value) {
        runs.push({ kind: 'text', text: value, style });
      }
      continue;
    }

    if (child.nodeType !== Node.ELEMENT_NODE) continue;
    const el = child as Element;
    const tag = el.tagName.toLowerCase();

    if (tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'template') {
      continue;
    }

    if (tag === 'br') {
      runs.push({ kind: 'break' });
      continue;
    }

    if (tag === 'img') {
      const src = (el.getAttribute('src') ?? '').trim();
      const alt = (el.getAttribute('alt') ?? '').trim();
      if (src) {
        flushParagraph();
        blocks.push({ kind: 'image', src, alt });
      }
      continue;
    }

    if (
      tag === 'p' ||
      tag === 'div' ||
      tag === 'h1' ||
      tag === 'h2' ||
      tag === 'h3' ||
      tag === 'h4' ||
      tag === 'h5' ||
      tag === 'h6' ||
      tag === 'ul' ||
      tag === 'ol' ||
      tag === 'blockquote' ||
      tag === 'pre' ||
      tag === 'table' ||
      tag === 'hr'
    ) {
      flushParagraph();
      blocks.push(...parseElementToBlocks(el));
      continue;
    }

    const nextStyle: TextStyle = { ...style };
    if (tag === 'strong' || tag === 'b') nextStyle.bold = true;
    else if (tag === 'em' || tag === 'i') nextStyle.italic = true;
    else if (tag === 'code' || tag === 'kbd' || tag === 'samp') nextStyle.code = true;
    else if (tag === 'a') {
      nextStyle.link = true;
      nextStyle.underline = true;
    } else if (tag === 'u') nextStyle.underline = true;
    else if (tag === 's' || tag === 'del' || tag === 'strike') nextStyle.strike = true;

    collectInlineContent(el, nextStyle, runs, blocks);
  }
}

function parseListItems(listEl: Element): ListItemNode[] {
  const items: ListItemNode[] = [];
  for (const child of Array.from(listEl.children)) {
    const tag = child.tagName.toLowerCase();
    if (tag === 'li') {
      const blocks = parseContainerToBlocks(child);
      if (blocks.length > 0) {
        items.push({ blocks });
      }
    } else if (tag === 'ul' || tag === 'ol') {
      const nestedBlocks = parseElementToBlocks(child);
      if (nestedBlocks.length > 0) {
        items.push({ blocks: nestedBlocks });
      }
    }
  }
  return items;
}

function parseTable(tableEl: Element): TableBlock | null {
  const rows: TableRowNode[] = [];

  const collectRows = (container: Element, inHead: boolean) => {
    for (const child of Array.from(container.children)) {
      const tag = child.tagName.toLowerCase();
      if (tag === 'thead') {
        collectRows(child, true);
      } else if (tag === 'tbody' || tag === 'tfoot') {
        collectRows(child, false);
      } else if (tag === 'tr') {
        const cells: TableCellNode[] = [];
        for (const cellChild of Array.from(child.children)) {
          const cellTag = cellChild.tagName.toLowerCase();
          if (cellTag !== 'th' && cellTag !== 'td') continue;
          const colSpanRaw = Number.parseInt(cellChild.getAttribute('colspan') ?? '1', 10);
          const rowSpanRaw = Number.parseInt(cellChild.getAttribute('rowspan') ?? '1', 10);
          const colSpan = Number.isFinite(colSpanRaw) && colSpanRaw > 0 ? colSpanRaw : 1;
          const rowSpan = Number.isFinite(rowSpanRaw) && rowSpanRaw > 0 ? rowSpanRaw : 1;
          const blocks = parseContainerToBlocks(cellChild);
          cells.push({
            isHeader: cellTag === 'th' || inHead,
            colSpan,
            rowSpan,
            blocks,
          });
        }
        if (cells.length > 0) {
          const isHeaderRow = inHead || cells.every((c) => c.isHeader);
          rows.push({ isHeaderRow, cells });
        }
      }
    }
  };

  collectRows(tableEl, false);
  if (rows.length === 0) return null;
  return { kind: 'table', rows };
}

function parseElementToBlocks(el: Element): Block[] {
  const tag = el.tagName.toLowerCase();

  if (tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'template') {
    return [];
  }

  if (tag === 'hr') {
    return [{ kind: 'hr' }];
  }

  if (tag === 'img') {
    const src = (el.getAttribute('src') ?? '').trim();
    const alt = (el.getAttribute('alt') ?? '').trim();
    return src ? [{ kind: 'image', src, alt }] : [];
  }

  const headingMatch = /^h([1-6])$/.exec(tag);
  if (headingMatch) {
    const level = Number(headingMatch[1]) as 1 | 2 | 3 | 4 | 5 | 6;
    const runs: InlineRun[] = [];
    const blocks: Block[] = [];
    collectInlineContent(el, { ...DEFAULT_STYLE, bold: true }, runs, blocks);
    const normalized = normalizeInlineRuns(runs);
    if (hasVisibleRuns(normalized)) {
      return [{ kind: 'heading', level, runs: normalized }, ...blocks];
    }
    return blocks;
  }

  if (tag === 'pre') {
    const text = (el.textContent ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (text.trim().length === 0) return [];
    return [{ kind: 'code', text: text.replace(/\n+$/, '') }];
  }

  if (tag === 'blockquote') {
    const inner = parseContainerToBlocks(el);
    return inner.length > 0 ? [{ kind: 'blockquote', blocks: inner }] : [];
  }

  if (tag === 'ul' || tag === 'ol') {
    const startRaw = Number.parseInt(el.getAttribute('start') ?? '1', 10);
    const start = Number.isFinite(startRaw) ? startRaw : 1;
    const items = parseListItems(el);
    return items.length > 0 ? [{ kind: 'list', ordered: tag === 'ol', start, items }] : [];
  }

  if (tag === 'table') {
    const table = parseTable(el);
    return table ? [table] : [];
  }

  if (tag === 'p') {
    const runs: InlineRun[] = [];
    const blocks: Block[] = [];
    collectInlineContent(el, DEFAULT_STYLE, runs, blocks);
    const normalized = normalizeInlineRuns(runs);
    if (hasVisibleRuns(normalized)) {
      blocks.push({ kind: 'paragraph', runs: normalized });
    }
    return blocks;
  }

  // Generic container (div, section, article, main, span, etc.)
  return parseContainerToBlocks(el);
}

function parseContainerToBlocks(container: Node): Block[] {
  const blocks: Block[] = [];
  const runs: InlineRun[] = [];

  const flushRuns = () => {
    const normalized = normalizeInlineRuns(runs);
    runs.length = 0;
    if (hasVisibleRuns(normalized)) {
      blocks.push({ kind: 'paragraph', runs: normalized });
    }
  };

  for (const child of Array.from(container.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      const value = child.nodeValue ?? '';
      if (value) {
        runs.push({ kind: 'text', text: value, style: DEFAULT_STYLE });
      }
      continue;
    }

    if (child.nodeType !== Node.ELEMENT_NODE) continue;
    const el = child as Element;
    const tag = el.tagName.toLowerCase();

    const isBlockElement =
      tag === 'p' ||
      tag === 'div' ||
      tag === 'section' ||
      tag === 'article' ||
      tag === 'header' ||
      tag === 'footer' ||
      tag === 'main' ||
      tag === 'aside' ||
      tag === 'figure' ||
      tag === 'figcaption' ||
      tag === 'h1' ||
      tag === 'h2' ||
      tag === 'h3' ||
      tag === 'h4' ||
      tag === 'h5' ||
      tag === 'h6' ||
      tag === 'ul' ||
      tag === 'ol' ||
      tag === 'blockquote' ||
      tag === 'pre' ||
      tag === 'table' ||
      tag === 'hr' ||
      tag === 'img';

    if (isBlockElement) {
      flushRuns();
      blocks.push(...parseElementToBlocks(el));
    } else if (tag === 'br') {
      runs.push({ kind: 'break' });
    } else {
      const nextStyle: TextStyle = { ...DEFAULT_STYLE };
      if (tag === 'strong' || tag === 'b') nextStyle.bold = true;
      else if (tag === 'em' || tag === 'i') nextStyle.italic = true;
      else if (tag === 'code' || tag === 'kbd' || tag === 'samp') nextStyle.code = true;
      else if (tag === 'a') {
        nextStyle.link = true;
        nextStyle.underline = true;
      } else if (tag === 'u') nextStyle.underline = true;
      else if (tag === 's' || tag === 'del' || tag === 'strike') nextStyle.strike = true;

      collectInlineContent(el, nextStyle, runs, blocks);
    }
  }

  flushRuns();
  return blocks;
}

function parseHtmlToBlocks(html: string): Block[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  return parseContainerToBlocks(doc.body);
}

function createStyledSegment(
  text: string,
  font: PDFFont,
  size: number,
  color: RGB,
  style: TextStyle,
): StyledSegment {
  return {
    text,
    font,
    size,
    color,
    underline: style.underline,
    strike: style.strike,
    isCode: style.code,
    width: text ? font.widthOfTextAtSize(text, size) : 0,
  };
}

function breakLongToken(
  token: string,
  font: PDFFont,
  size: number,
  maxWidth: number,
): string[] {
  const chunks: string[] = [];
  let current = '';
  let currentWidth = 0;
  for (const ch of token) {
    const chWidth = font.widthOfTextAtSize(ch, size);
    if (current && currentWidth + chWidth > maxWidth) {
      chunks.push(current);
      current = ch;
      currentWidth = chWidth;
    } else {
      current += ch;
      currentWidth += chWidth;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

function wrapRuns(
  ctx: RenderContext,
  runs: InlineRun[],
  maxWidth: number,
  baseSize: number,
  defaultColor: RGB,
  lineHeightMultiplier: number,
  forceBold = false,
): WrappedLine[] {
  const safeMaxWidth = Math.max(24, maxWidth);
  const lineHeight = baseSize * lineHeightMultiplier;
  const lines: WrappedLine[] = [];

  let currentSegments: StyledSegment[] = [];
  let currentWidth = 0;

  const commitLine = (preserveEmpty = false) => {
    // Trim trailing whitespace segment
    while (currentSegments.length > 0) {
      const last = currentSegments[currentSegments.length - 1];
      if (!last) break;
      const trimmed = last.text.replace(/ +$/, '');
      if (trimmed.length === 0) {
        currentSegments.pop();
        continue;
      }
      if (trimmed.length !== last.text.length) {
        last.text = trimmed;
        last.width = last.font.widthOfTextAtSize(trimmed, last.size);
      }
      break;
    }

    if (currentSegments.length === 0 && !preserveEmpty) return;

    const width = currentSegments.reduce((sum, seg) => sum + seg.width, 0);
    lines.push({
      segments: currentSegments,
      width,
      height: lineHeight,
    });
    currentSegments = [];
    currentWidth = 0;
  };

  const appendSegment = (segment: StyledSegment) => {
    if (!segment.text) return;
    const prev = currentSegments[currentSegments.length - 1];
    if (
      prev &&
      prev.font === segment.font &&
      prev.size === segment.size &&
      prev.color === segment.color &&
      prev.underline === segment.underline &&
      prev.strike === segment.strike &&
      prev.isCode === segment.isCode
    ) {
      prev.text += segment.text;
      prev.width += segment.width;
    } else {
      currentSegments.push(segment);
    }
    currentWidth += segment.width;
  };

  for (const run of runs) {
    if (run.kind === 'break') {
      commitLine(true);
      continue;
    }

    const effectiveStyle: TextStyle = forceBold ? { ...run.style, bold: true } : run.style;
    const sanitized = sanitizeForWinAnsi(run.text, ctx.supportedCodePoints, ctx.stats);
    if (!sanitized) continue;

    const font = selectFont(ctx.fonts, effectiveStyle);
    const size = effectiveStyle.code ? baseSize * 0.9 : baseSize;
    const color = effectiveStyle.link
      ? COLORS.link
      : effectiveStyle.code
        ? COLORS.codeText
        : defaultColor;

    // Split into alternating whitespace and non-whitespace tokens
    const tokens = sanitized.match(/ +|[^ ]+/g) ?? [];
    for (const token of tokens) {
      const isSpace = token.startsWith(' ');
      if (isSpace) {
        if (currentSegments.length === 0) continue;
        const seg = createStyledSegment(token, font, size, color, effectiveStyle);
        if (currentWidth + seg.width <= safeMaxWidth) {
          appendSegment(seg);
        } else {
          commitLine(false);
        }
        continue;
      }

      const tokenWidth = font.widthOfTextAtSize(token, size);
      if (currentWidth + tokenWidth <= safeMaxWidth) {
        appendSegment(createStyledSegment(token, font, size, color, effectiveStyle));
        continue;
      }

      if (currentSegments.length > 0) {
        commitLine(false);
      }

      if (tokenWidth <= safeMaxWidth) {
        appendSegment(createStyledSegment(token, font, size, color, effectiveStyle));
      } else {
        const chunks = breakLongToken(token, font, size, safeMaxWidth);
        for (let i = 0; i < chunks.length; i += 1) {
          const chunk = chunks[i];
          if (!chunk) continue;
          if (i > 0) commitLine(false);
          appendSegment(createStyledSegment(chunk, font, size, color, effectiveStyle));
        }
      }
    }
  }

  if (currentSegments.length > 0) {
    commitLine(false);
  }

  return lines;
}

function wrapMonospaceLines(
  ctx: RenderContext,
  rawText: string,
  maxWidth: number,
  fontSize: number,
): WrappedLine[] {
  const safeMaxWidth = Math.max(24, maxWidth);
  const lineHeight = fontSize * 1.38;
  const lines: WrappedLine[] = [];
  const rawLines = rawText.split('\n');

  for (const rawLine of rawLines) {
    const sanitized = sanitizeForWinAnsi(rawLine, ctx.supportedCodePoints, ctx.stats);
    if (!sanitized) {
      lines.push({ segments: [], width: 0, height: lineHeight });
      continue;
    }
    const totalWidth = ctx.fonts.mono.widthOfTextAtSize(sanitized, fontSize);
    if (totalWidth <= safeMaxWidth) {
      lines.push({
        segments: [
          {
            text: sanitized,
            font: ctx.fonts.mono,
            size: fontSize,
            color: COLORS.codeText,
            underline: false,
            strike: false,
            isCode: true,
            width: totalWidth,
          },
        ],
        width: totalWidth,
        height: lineHeight,
      });
      continue;
    }

    const chunks = breakLongToken(sanitized, ctx.fonts.mono, fontSize, safeMaxWidth);
    for (const chunk of chunks) {
      const width = ctx.fonts.mono.widthOfTextAtSize(chunk, fontSize);
      lines.push({
        segments: [
          {
            text: chunk,
            font: ctx.fonts.mono,
            size: fontSize,
            color: COLORS.codeText,
            underline: false,
            strike: false,
            isCode: true,
            width,
          },
        ],
        width,
        height: lineHeight,
      });
    }
  }

  return lines;
}

function drawWrappedLine(
  page: PDFPage,
  line: WrappedLine,
  x: number,
  baselineY: number,
): void {
  let cursorX = x;
  for (const seg of line.segments) {
    if (seg.isCode) {
      const padX = 1.5;
      page.drawRectangle({
        x: cursorX - padX * 0.4,
        y: baselineY - seg.size * 0.22,
        width: seg.width + padX * 0.8,
        height: seg.size * 1.18,
        color: COLORS.codeBg,
      });
    }
    page.drawText(seg.text, {
      x: cursorX,
      y: baselineY,
      font: seg.font,
      size: seg.size,
      color: seg.color,
    });
    if (seg.underline) {
      const thickness = Math.max(0.5, seg.size * 0.055);
      page.drawLine({
        start: { x: cursorX, y: baselineY - seg.size * 0.14 },
        end: { x: cursorX + seg.width, y: baselineY - seg.size * 0.14 },
        thickness,
        color: seg.color,
      });
    }
    if (seg.strike) {
      const thickness = Math.max(0.5, seg.size * 0.055);
      page.drawLine({
        start: { x: cursorX, y: baselineY + seg.size * 0.28 },
        end: { x: cursorX + seg.width, y: baselineY + seg.size * 0.28 },
        thickness,
        color: seg.color,
      });
    }
    cursorX += seg.width;
  }
}

function addNewPage(ctx: RenderContext): void {
  ctx.page = ctx.pdfDoc.addPage([ctx.pageWidth, ctx.pageHeight]);
  ctx.cursorY = ctx.topY;
}

function isAtTopOfPage(ctx: RenderContext): boolean {
  return Math.abs(ctx.cursorY - ctx.topY) < 0.5;
}

function ensureSpace(ctx: RenderContext, requiredHeight: number): void {
  if (!isAtTopOfPage(ctx) && ctx.cursorY - requiredHeight < ctx.bottomY) {
    addNewPage(ctx);
  }
}

function estimateMinimumBlockHeight(ctx: RenderContext, block: Block, width: number): number {
  switch (block.kind) {
    case 'heading': {
      const size = ctx.baseFontSize * HEADING_SCALES[block.level];
      return size * 1.25;
    }
    case 'paragraph':
      return ctx.baseFontSize * 1.42;
    case 'blockquote': {
      const first = block.blocks[0];
      return first ? estimateMinimumBlockHeight(ctx, first, width - 18) : ctx.baseFontSize * 1.42;
    }
    case 'code':
      return ctx.baseFontSize * 0.88 * 1.38 + 14;
    case 'list':
      return ctx.baseFontSize * 1.42;
    case 'table':
      return ctx.baseFontSize * 1.4 + 12;
    case 'image':
      return Math.min(80, Math.max(40, width * 0.25));
    case 'hr':
      return 12;
  }
}

function parseDataImageUri(src: string): { mimeType: string; bytes: Uint8Array } | null {
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(src);
  if (!match) return null;
  const mimeType = (match[1] ?? '').toLowerCase();
  const base64 = (match[2] ?? '').replace(/\s+/g, '');
  if (!base64) return null;
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return { mimeType, bytes };
  } catch {
    return null;
  }
}

async function rasterizeImageToPng(bytes: Uint8Array, mimeType: string): Promise<Uint8Array | null> {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return null;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: mimeType });
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image decode failed'));
      el.src = objectUrl;
    });
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (width <= 0 || height <= 0) return null;

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const canvasCtx = canvas.getContext('2d');
    if (!canvasCtx) return null;
    canvasCtx.drawImage(img, 0, 0, width, height);

    const pngBlob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((result) => resolve(result), 'image/png');
    });
    if (!pngBlob) return null;
    return new Uint8Array(await pngBlob.arrayBuffer());
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function embedImageFromSrc(
  pdfDoc: PDFDocument,
  src: string,
): Promise<PDFImage | null> {
  const parsed = parseDataImageUri(src);
  if (!parsed) return null;

  const { mimeType, bytes } = parsed;
  if (mimeType === 'image/png') {
    try {
      return await pdfDoc.embedPng(bytes);
    } catch {
      const pngBytes = await rasterizeImageToPng(bytes, mimeType);
      return pngBytes ? pdfDoc.embedPng(pngBytes).catch(() => null) : null;
    }
  }

  if (mimeType === 'image/jpeg' || mimeType === 'image/jpg') {
    try {
      return await pdfDoc.embedJpg(bytes);
    } catch {
      const pngBytes = await rasterizeImageToPng(bytes, mimeType);
      return pngBytes ? pdfDoc.embedPng(pngBytes).catch(() => null) : null;
    }
  }

  // WebP, GIF, BMP, SVG (if browser canvas allows), etc.
  const pngBytes = await rasterizeImageToPng(bytes, mimeType);
  if (!pngBytes) return null;
  return pdfDoc.embedPng(pngBytes).catch(() => null);
}

function getInlinePlainText(blocks: Block[]): string {
  const parts: string[] = [];
  for (const block of blocks) {
    if (block.kind === 'paragraph' || block.kind === 'heading') {
      for (const run of block.runs) {
        parts.push(run.kind === 'text' ? run.text : ' ');
      }
      parts.push(' ');
    } else if (block.kind === 'code') {
      parts.push(block.text, ' ');
    } else if (block.kind === 'list') {
      for (const item of block.items) {
        parts.push(getInlinePlainText(item.blocks), ' ');
      }
    } else if (block.kind === 'blockquote') {
      parts.push(getInlinePlainText(block.blocks), ' ');
    }
  }
  return parts.join('').replace(/\s+/g, ' ').trim();
}

function computeTableColumnWidths(
  rows: TableRowNode[],
  totalWidth: number,
): { colCount: number; widths: number[] } {
  let colCount = 0;
  const occupied: Set<string> = new Set();
  const maxContentLen: number[] = [];

  for (let r = 0; r < rows.length; r += 1) {
    const row = rows[r];
    if (!row) continue;
    let c = 0;
    for (const cell of row.cells) {
      while (occupied.has(`${r}:${c}`)) c += 1;
      const span = Math.max(1, cell.colSpan);
      const rowSpan = Math.max(1, cell.rowSpan);
      for (let dr = 0; dr < rowSpan; dr += 1) {
        for (let dc = 0; dc < span; dc += 1) {
          occupied.add(`${r + dr}:${c + dc}`);
        }
      }
      if (span === 1) {
        const len = Math.max(4, Math.min(48, getInlinePlainText(cell.blocks).length));
        const current = maxContentLen[c] ?? 4;
        maxContentLen[c] = Math.max(current, len);
      } else {
        for (let dc = 0; dc < span; dc += 1) {
          if (maxContentLen[c + dc] === undefined) {
            maxContentLen[c + dc] = 8;
          }
        }
      }
      c += span;
      if (c > colCount) colCount = c;
    }
  }

  if (colCount <= 0) {
    return { colCount: 0, widths: [] };
  }

  const weights: number[] = [];
  for (let i = 0; i < colCount; i += 1) {
    const len = maxContentLen[i] ?? 8;
    // Square-root damping balances short ID columns and long prose columns
    weights.push(Math.sqrt(len));
  }

  const totalWeight = weights.reduce((sum, w) => sum + w, 0) || colCount;
  const minColWidth = Math.min(36, totalWidth / colCount);
  const rawWidths = weights.map((w) => (w / totalWeight) * totalWidth);

  const clampedWidths = rawWidths.map((w) => Math.max(minColWidth, w));
  const clampedSum = clampedWidths.reduce((sum, w) => sum + w, 0);
  const scale = clampedSum > 0 ? totalWidth / clampedSum : 1;

  return {
    colCount,
    widths: clampedWidths.map((w) => w * scale),
  };
}

function buildCellLines(
  ctx: RenderContext,
  cell: TableCellNode,
  innerWidth: number,
  fontSize: number,
): WrappedLine[] {
  const lines: WrappedLine[] = [];
  const lineHeight = fontSize * 1.32;

  const appendBlocks = (blocks: Block[], indent: number) => {
    for (let i = 0; i < blocks.length; i += 1) {
      const block = blocks[i];
      if (!block) continue;
      if (block.kind === 'paragraph' || block.kind === 'heading') {
        const blockLines = wrapRuns(
          ctx,
          block.runs,
          innerWidth - indent,
          block.kind === 'heading' ? fontSize * 1.05 : fontSize,
          cell.isHeader ? COLORS.heading : COLORS.text,
          1.32,
          cell.isHeader || block.kind === 'heading',
        );
        lines.push(...blockLines);
        if (i < blocks.length - 1) {
          lines.push({ segments: [], width: 0, height: fontSize * 0.45 });
        }
      } else if (block.kind === 'code') {
        lines.push(...wrapMonospaceLines(ctx, block.text, innerWidth - indent, fontSize * 0.9));
      } else if (block.kind === 'list') {
        for (let idx = 0; idx < block.items.length; idx += 1) {
          const item = block.items[idx];
          if (!item) continue;
          const marker = block.ordered ? `${block.start + idx}. ` : '* ';
          const first = item.blocks[0];
          if (first && first.kind === 'paragraph') {
            const merged: InlineRun[] = [
              { kind: 'text', text: marker, style: { ...DEFAULT_STYLE, bold: cell.isHeader } },
              ...first.runs,
            ];
            lines.push(
              ...wrapRuns(
                ctx,
                merged,
                innerWidth - indent,
                fontSize,
                cell.isHeader ? COLORS.heading : COLORS.text,
                1.32,
                cell.isHeader,
              ),
            );
            if (item.blocks.length > 1) {
              appendBlocks(item.blocks.slice(1), indent + 8);
            }
          } else {
            appendBlocks(item.blocks, indent + 8);
          }
        }
      } else if (block.kind === 'blockquote') {
        appendBlocks(block.blocks, indent + 6);
      } else if (block.kind === 'image') {
        const placeholder = block.alt ? `[Image: ${block.alt}]` : '[Image]';
        lines.push(
          ...wrapRuns(
            ctx,
            [{ kind: 'text', text: placeholder, style: { ...DEFAULT_STYLE, italic: true } }],
            innerWidth - indent,
            fontSize * 0.92,
            COLORS.muted,
            1.32,
          ),
        );
      } else if (block.kind === 'table') {
        const text = getInlinePlainText(block.rows.flatMap((r) => r.cells.flatMap((c) => c.blocks)));
        if (text) {
          lines.push(
            ...wrapRuns(
              ctx,
              [{ kind: 'text', text, style: DEFAULT_STYLE }],
              innerWidth - indent,
              fontSize,
              COLORS.text,
              1.32,
            ),
          );
        }
      }
    }
  };

  appendBlocks(cell.blocks, 0);
  if (lines.length === 0) {
    lines.push({ segments: [], width: 0, height: lineHeight });
  }
  return lines;
}

interface PositionedCell {
  colStart: number;
  colSpan: number;
  x: number;
  width: number;
  isHeader: boolean;
  lines: WrappedLine[];
}

interface PreparedTableRow {
  isHeaderRow: boolean;
  cells: PositionedCell[];
  totalHeight: number;
}

function drawTableRowSlice(
  ctx: RenderContext,
  row: PreparedTableRow,
  startX: number,
  tableWidth: number,
  colWidths: number[],
  padX: number,
  padY: number,
  fontSize: number,
  lineOffsets: number[],
  maxRowHeight: number,
): { heightDrawn: number; done: boolean } {
  const topY = ctx.cursorY;
  const availableContentH = Math.max(fontSize * 1.32, maxRowHeight - padY * 2);

  let usedContentH = 0;
  let allDone = true;
  const drawCounts: number[] = [];

  for (let i = 0; i < row.cells.length; i += 1) {
    const cell = row.cells[i];
    if (!cell) {
      drawCounts.push(0);
      continue;
    }
    const startIdx = lineOffsets[i] ?? 0;
    let h = 0;
    let count = 0;
    for (let li = startIdx; li < cell.lines.length; li += 1) {
      const line = cell.lines[li];
      if (!line) continue;
      if (count > 0 && h + line.height > availableContentH) {
        allDone = false;
        break;
      }
      h += line.height;
      count += 1;
    }
    if (startIdx + count < cell.lines.length) {
      allDone = false;
    }
    drawCounts.push(count);
    if (h > usedContentH) usedContentH = h;
  }

  const rowHeight = usedContentH + padY * 2;
  const bottomY = topY - rowHeight;

  // Background fill for header rows
  if (row.isHeaderRow) {
    ctx.page.drawRectangle({
      x: startX,
      y: bottomY,
      width: tableWidth,
      height: rowHeight,
      color: COLORS.tableHeaderBg,
    });
  }

  // Draw cell text
  for (let i = 0; i < row.cells.length; i += 1) {
    const cell = row.cells[i];
    if (!cell) continue;
    const startIdx = lineOffsets[i] ?? 0;
    const count = drawCounts[i] ?? 0;
    let lineTopY = topY - padY;

    for (let offset = 0; offset < count; offset += 1) {
      const line = cell.lines[startIdx + offset];
      if (!line) continue;
      const baselineY = lineTopY - fontSize * 0.92;
      drawWrappedLine(ctx.page, line, startX + cell.x + padX, baselineY);
      lineTopY -= line.height;
    }

    lineOffsets[i] = startIdx + count;
  }

  // Outer & horizontal borders
  ctx.page.drawRectangle({
    x: startX,
    y: bottomY,
    width: tableWidth,
    height: rowHeight,
    borderColor: COLORS.tableBorder,
    borderWidth: 0.5,
  });

  // Vertical dividers respecting colSpan
  if (row.cells.length > 0) {
    for (let i = 1; i < row.cells.length; i += 1) {
      const cell = row.cells[i];
      if (!cell) continue;
      ctx.page.drawLine({
        start: { x: startX + cell.x, y: topY },
        end: { x: startX + cell.x, y: bottomY },
        thickness: 0.5,
        color: COLORS.tableBorder,
      });
    }
  } else {
    let xAcc = startX;
    for (let c = 0; c < colWidths.length - 1; c += 1) {
      xAcc += colWidths[c] ?? 0;
      ctx.page.drawLine({
        start: { x: xAcc, y: topY },
        end: { x: xAcc, y: bottomY },
        thickness: 0.5,
        color: COLORS.tableBorder,
      });
    }
  }

  ctx.cursorY = bottomY;
  return { heightDrawn: rowHeight, done: allDone };
}

function renderTable(
  ctx: RenderContext,
  table: TableBlock,
  x: number,
  width: number,
): void {
  const { colCount, widths: colWidths } = computeTableColumnWidths(table.rows, width);
  if (colCount === 0 || table.rows.length === 0) return;

  ctx.stats.tableCount += 1;
  const cellFontSize = Math.max(7.5, ctx.baseFontSize * 0.88);
  const padX = 5.5;
  const padY = 4.5;

  const colOffsets: number[] = [];
  let acc = 0;
  for (const w of colWidths) {
    colOffsets.push(acc);
    acc += w;
  }

  const occupied = new Set<string>();
  const preparedRows: PreparedTableRow[] = [];

  for (let r = 0; r < table.rows.length; r += 1) {
    const row = table.rows[r];
    if (!row) continue;
    const positionedCells: PositionedCell[] = [];
    let c = 0;
    let maxContentHeight = cellFontSize * 1.32;

    for (const cell of row.cells) {
      while (occupied.has(`${r}:${c}`)) c += 1;
      const span = Math.max(1, Math.min(cell.colSpan, colCount - c));
      const rowSpan = Math.max(1, cell.rowSpan);
      for (let dr = 0; dr < rowSpan; dr += 1) {
        for (let dc = 0; dc < span; dc += 1) {
          occupied.add(`${r + dr}:${c + dc}`);
        }
      }

      const cellX = colOffsets[c] ?? 0;
      let cellWidth = 0;
      for (let dc = 0; dc < span; dc += 1) {
        cellWidth += colWidths[c + dc] ?? 0;
      }
      const lines = buildCellLines(ctx, cell, Math.max(14, cellWidth - padX * 2), cellFontSize);
      const cellContentHeight = lines.reduce((sum, l) => sum + l.height, 0);
      if (cellContentHeight > maxContentHeight) {
        maxContentHeight = cellContentHeight;
      }

      positionedCells.push({
        colStart: c,
        colSpan: span,
        x: cellX,
        width: cellWidth,
        isHeader: cell.isHeader,
        lines,
      });
      c += span;
    }

    preparedRows.push({
      isHeaderRow: row.isHeaderRow,
      cells: positionedCells,
      totalHeight: maxContentHeight + padY * 2,
    });
  }

  const headerRows: PreparedTableRow[] = [];
  for (const row of preparedRows) {
    if (!row.isHeaderRow) break;
    headerRows.push(row);
  }
  const printableHeight = ctx.topY - ctx.bottomY;
  const headerTotalHeight = headerRows.reduce((sum, r) => sum + r.totalHeight, 0);
  const repeatHeaders = headerRows.length > 0 && headerTotalHeight < printableHeight * 0.35;

  // Small top spacing before table
  if (!isAtTopOfPage(ctx)) {
    ctx.cursorY -= ctx.baseFontSize * 0.35;
  }

  // Avoid starting a table with only space for a tiny sliver
  const firstRow = preparedRows[0];
  if (firstRow) {
    const initialNeeded = repeatHeaders && preparedRows.length > headerRows.length
      ? headerTotalHeight + (preparedRows[headerRows.length]?.totalHeight ?? 0)
      : firstRow.totalHeight;
    if (!isAtTopOfPage(ctx) && ctx.cursorY - Math.min(initialNeeded, printableHeight * 0.6) < ctx.bottomY) {
      addNewPage(ctx);
    }
  }

  for (let ri = 0; ri < preparedRows.length; ri += 1) {
    const row = preparedRows[ri];
    if (!row) continue;

    let remaining = ctx.cursorY - ctx.bottomY;
    const needsNewPage = !isAtTopOfPage(ctx) && row.totalHeight > remaining;

    if (needsNewPage) {
      addNewPage(ctx);
      if (repeatHeaders && ri >= headerRows.length) {
        for (const hRow of headerRows) {
          const offsets = hRow.cells.map(() => 0);
          drawTableRowSlice(
            ctx,
            hRow,
            x,
            width,
            colWidths,
            padX,
            padY,
            cellFontSize,
            offsets,
            Math.max(hRow.totalHeight, ctx.cursorY - ctx.bottomY),
          );
        }
      }
    }

    const lineOffsets = row.cells.map(() => 0);
    let safety = 0;
    while (safety < 200) {
      safety += 1;
      remaining = ctx.cursorY - ctx.bottomY;
      const result = drawTableRowSlice(
        ctx,
        row,
        x,
        width,
        colWidths,
        padX,
        padY,
        cellFontSize,
        lineOffsets,
        remaining,
      );
      if (result.done) break;
      addNewPage(ctx);
      if (repeatHeaders && ri >= headerRows.length) {
        for (const hRow of headerRows) {
          const hOffsets = hRow.cells.map(() => 0);
          drawTableRowSlice(
            ctx,
            hRow,
            x,
            width,
            colWidths,
            padX,
            padY,
            cellFontSize,
            hOffsets,
            Math.max(hRow.totalHeight, ctx.cursorY - ctx.bottomY),
          );
        }
      }
    }
  }

  ctx.cursorY -= ctx.baseFontSize * 0.6;
}

function drawBulletMarker(
  page: PDFPage,
  x: number,
  baselineY: number,
  fontSize: number,
  depth: number,
): void {
  const cy = baselineY + fontSize * 0.32;
  const cx = x + fontSize * 0.45;
  const r = Math.max(1.5, fontSize * 0.16);
  if (depth === 0) {
    page.drawCircle({ x: cx, y: cy, size: r, color: COLORS.text });
  } else if (depth === 1) {
    page.drawCircle({
      x: cx,
      y: cy,
      size: r,
      borderColor: COLORS.text,
      borderWidth: 0.75,
    });
  } else {
    page.drawRectangle({
      x: cx - r * 0.85,
      y: cy - r * 0.85,
      width: r * 1.7,
      height: r * 1.7,
      color: COLORS.muted,
    });
  }
}

async function renderBlock(
  ctx: RenderContext,
  block: Block,
  x: number,
  width: number,
  nextBlock: Block | undefined,
  listDepth: number,
  quoteDepth: number,
): Promise<void> {
  if (block.kind === 'hr') {
    ensureSpace(ctx, 14);
    const y = ctx.cursorY - 7;
    ctx.page.drawLine({
      start: { x, y },
      end: { x: x + width, y },
      thickness: 0.75,
      color: COLORS.rule,
    });
    ctx.cursorY -= 14;
    return;
  }

  if (block.kind === 'heading') {
    const size = ctx.baseFontSize * HEADING_SCALES[block.level];
    const spaceBefore = isAtTopOfPage(ctx)
      ? 0
      : block.level <= 2
        ? size * 0.75
        : size * 0.65;
    const spaceAfter = size * 0.34;
    const lines = wrapRuns(ctx, block.runs, width, size, COLORS.heading, 1.24, true);
    if (lines.length === 0) return;

    const headingHeight = lines.reduce((sum, l) => sum + l.height, 0);
    const nextMinHeight = nextBlock
      ? Math.min(ctx.baseFontSize * 3, estimateMinimumBlockHeight(ctx, nextBlock, width))
      : 0;
    const keepWithNext = spaceBefore + headingHeight + spaceAfter + nextMinHeight;

    if (!isAtTopOfPage(ctx) && ctx.cursorY - keepWithNext < ctx.bottomY) {
      addNewPage(ctx);
    } else {
      ctx.cursorY -= spaceBefore;
    }

    for (const line of lines) {
      ensureSpace(ctx, line.height);
      const baselineY = ctx.cursorY - size * 0.92;
      drawWrappedLine(ctx.page, line, x, baselineY);
      ctx.cursorY -= line.height;
    }
    ctx.cursorY -= spaceAfter;
    return;
  }

  if (block.kind === 'paragraph') {
    const size = ctx.baseFontSize;
    const lines = wrapRuns(ctx, block.runs, width, size, COLORS.text, 1.42);
    if (lines.length === 0) return;

    for (const line of lines) {
      ensureSpace(ctx, line.height);
      const baselineY = ctx.cursorY - size * 0.95;
      drawWrappedLine(ctx.page, line, x, baselineY);
      ctx.cursorY -= line.height;
    }
    ctx.cursorY -= size * 0.52;
    return;
  }

  if (block.kind === 'code') {
    const size = Math.max(7.5, ctx.baseFontSize * 0.88);
    const padX = 8;
    const padY = 6;
    const lines = wrapMonospaceLines(ctx, block.text, width - padX * 2, size);
    if (lines.length === 0) return;

    let idx = 0;
    while (idx < lines.length) {
      if (!isAtTopOfPage(ctx) && ctx.cursorY - (size * 1.38 + padY * 2) < ctx.bottomY) {
        addNewPage(ctx);
      }
      const available = ctx.cursorY - ctx.bottomY - padY * 2;
      let chunkHeight = 0;
      let count = 0;
      while (idx + count < lines.length) {
        const line = lines[idx + count];
        if (!line) break;
        if (count > 0 && chunkHeight + line.height > available) break;
        chunkHeight += line.height;
        count += 1;
      }
      const boxHeight = chunkHeight + padY * 2;
      const boxBottomY = ctx.cursorY - boxHeight;

      ctx.page.drawRectangle({
        x,
        y: boxBottomY,
        width,
        height: boxHeight,
        color: COLORS.codeBg,
        borderColor: COLORS.codeBorder,
        borderWidth: 0.5,
      });

      let lineTop = ctx.cursorY - padY;
      for (let i = 0; i < count; i += 1) {
        const line = lines[idx + i];
        if (!line) continue;
        const baselineY = lineTop - size * 0.92;
        drawWrappedLine(ctx.page, line, x + padX, baselineY);
        lineTop -= line.height;
      }

      ctx.cursorY = boxBottomY;
      idx += count;
      if (idx < lines.length) {
        addNewPage(ctx);
      }
    }

    ctx.cursorY -= ctx.baseFontSize * 0.55;
    return;
  }

  if (block.kind === 'blockquote') {
    const indent = 14;
    const barX = x + 3;
    const innerX = x + indent;
    const innerWidth = Math.max(40, width - indent);
    const firstInner = block.blocks[0];
    if (firstInner) {
      ensureSpace(ctx, Math.min(ctx.baseFontSize * 2, estimateMinimumBlockHeight(ctx, firstInner, innerWidth)));
    }
    const startPageIndex = ctx.pdfDoc.getPageCount() - 1;
    const startY = ctx.cursorY;

    for (let i = 0; i < block.blocks.length; i += 1) {
      const inner = block.blocks[i];
      if (!inner) continue;
      const nextInner = block.blocks[i + 1];
      if (inner.kind === 'paragraph') {
        const size = ctx.baseFontSize;
        const lines = wrapRuns(ctx, inner.runs, innerWidth, size, COLORS.quoteText, 1.42);
        for (const line of lines) {
          ensureSpace(ctx, line.height);
          const baselineY = ctx.cursorY - size * 0.95;
          drawWrappedLine(ctx.page, line, innerX, baselineY);
          ctx.cursorY -= line.height;
        }
        ctx.cursorY -= size * 0.42;
      } else {
        await renderBlock(ctx, inner, innerX, innerWidth, nextInner, listDepth, quoteDepth + 1);
      }
    }

    const endPageIndex = ctx.pdfDoc.getPageCount() - 1;
    const endY = ctx.cursorY;
    const pages = ctx.pdfDoc.getPages();
    for (let pi = startPageIndex; pi <= endPageIndex; pi += 1) {
      const p = pages[pi];
      if (!p) continue;
      const segTop = pi === startPageIndex ? startY : ctx.topY;
      const segBottom = pi === endPageIndex ? endY : ctx.bottomY;
      if (segTop - segBottom > 2) {
        p.drawRectangle({
          x: barX,
          y: segBottom,
          width: 2.2,
          height: segTop - segBottom,
          color: COLORS.quoteBar,
        });
      }
    }

    ctx.cursorY -= ctx.baseFontSize * 0.28;
    return;
  }

  if (block.kind === 'list') {
    const size = ctx.baseFontSize;
    const indentStep = block.ordered ? 22 : 16;
    const itemX = x + indentStep;
    const itemWidth = Math.max(40, width - indentStep);

    for (let idx = 0; idx < block.items.length; idx += 1) {
      const item = block.items[idx];
      if (!item) continue;

      ensureSpace(ctx, size * 1.42);
      const firstBaselineY = ctx.cursorY - size * 0.95;

      if (block.ordered) {
        const rawLabel = `${block.start + idx}.`;
        const label = sanitizeForWinAnsi(rawLabel, ctx.supportedCodePoints, ctx.stats);
        const labelWidth = ctx.fonts.regular.widthOfTextAtSize(label, size);
        const labelX = itemX - 5 - labelWidth;
        ctx.page.drawText(label, {
          x: Math.max(x, labelX),
          y: firstBaselineY,
          font: ctx.fonts.regular,
          size,
          color: COLORS.text,
        });
      } else {
        drawBulletMarker(ctx.page, x + 2, firstBaselineY, size, listDepth);
      }

      for (let bi = 0; bi < item.blocks.length; bi += 1) {
        const inner = item.blocks[bi];
        if (!inner) continue;
        const nextInner = item.blocks[bi + 1];
        if (inner.kind === 'paragraph') {
          const lines = wrapRuns(ctx, inner.runs, itemWidth, size, COLORS.text, 1.4);
          for (const line of lines) {
            ensureSpace(ctx, line.height);
            const baselineY = ctx.cursorY - size * 0.95;
            drawWrappedLine(ctx.page, line, itemX, baselineY);
            ctx.cursorY -= line.height;
          }
          ctx.cursorY -= size * 0.25;
        } else {
          await renderBlock(ctx, inner, itemX, itemWidth, nextInner, listDepth + 1, quoteDepth);
        }
      }
    }

    if (listDepth === 0) {
      ctx.cursorY -= size * 0.35;
    }
    return;
  }

  if (block.kind === 'table') {
    renderTable(ctx, block, x, width);
    return;
  }

  if (block.kind === 'image') {
    const embedded = await embedImageFromSrc(ctx.pdfDoc, block.src);
    if (!embedded) {
      ctx.stats.skippedImageCount += 1;
      const label = block.alt ? `[Image omitted: ${block.alt}]` : '[Image omitted]';
      const fallbackLines = wrapRuns(
        ctx,
        [{ kind: 'text', text: label, style: { ...DEFAULT_STYLE, italic: true } }],
        width,
        ctx.baseFontSize * 0.9,
        COLORS.muted,
        1.4,
      );
      for (const line of fallbackLines) {
        ensureSpace(ctx, line.height);
        drawWrappedLine(ctx.page, line, x, ctx.cursorY - ctx.baseFontSize * 0.88);
        ctx.cursorY -= line.height;
      }
      ctx.cursorY -= ctx.baseFontSize * 0.45;
      return;
    }

    ctx.stats.convertedImageCount += 1;
    const printableHeight = ctx.topY - ctx.bottomY;
    const maxHeight = printableHeight * 0.9;
    const scale = Math.min(1, width / embedded.width, maxHeight / embedded.height);
    const drawWidth = embedded.width * scale;
    const drawHeight = embedded.height * scale;

    ensureSpace(ctx, drawHeight + 4);
    ctx.page.drawImage(embedded, {
      x,
      y: ctx.cursorY - drawHeight,
      width: drawWidth,
      height: drawHeight,
    });
    ctx.cursorY -= drawHeight + ctx.baseFontSize * 0.6;
  }
}

function addPageFooters(ctx: RenderContext): void {
  const pages = ctx.pdfDoc.getPages();
  const total = pages.length;
  const footerSize = 8.5;
  const footerY = Math.max(12, ctx.margin * 0.42);

  for (let i = 0; i < total; i += 1) {
    const page = pages[i];
    if (!page) continue;
    const label = `Page ${i + 1} of ${total}`;
    const labelWidth = ctx.fonts.regular.widthOfTextAtSize(label, footerSize);
    page.drawText(label, {
      x: (ctx.pageWidth - labelWidth) / 2,
      y: footerY,
      font: ctx.fonts.regular,
      size: footerSize,
      color: COLORS.muted,
    });
  }
}

function formatMammothWarning(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

function toFriendlyDocxError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  const lower = message.toLowerCase();
  if (
    lower.includes('central directory') ||
    lower.includes('zip') ||
    lower.includes('corrupted') ||
    lower.includes('end of data') ||
    lower.includes('magic')
  ) {
    return new Error(
      'Could not read this file as a valid .docx archive. It may be corrupted, password-protected, or saved in an unsupported format.',
    );
  }
  return new Error(`Failed to convert Word document: ${message}`);
}

export async function convertWordToPdf(
  file: File,
  options?: WordToPdfOptions,
  onProgress?: ProgressCallback,
): Promise<ToolResult> {
  if (isLegacyDocFile(file)) {
    throw new Error(
      'Legacy .doc files are not supported in-browser. Please save the file as .docx first.',
    );
  }

  if (file.size === 0) {
    throw new Error('The selected Word file is empty.');
  }

  onProgress?.(5, 'Reading .docx file...');
  const arrayBuffer = await file.arrayBuffer();
  if (!hasZipSignature(arrayBuffer)) {
    throw new Error(
      'This file does not appear to be a valid .docx document. Please verify it is an unencrypted .docx file (not a renamed .doc or other format).',
    );
  }

  onProgress?.(20, 'Parsing document structure...');
  let htmlResult: Awaited<ReturnType<typeof mammoth.convertToHtml>>;
  try {
    htmlResult = await mammoth.convertToHtml(
      { arrayBuffer },
      { convertImage: mammoth.images.dataUri },
    );
  } catch (error) {
    throw toFriendlyDocxError(error);
  }

  onProgress?.(40, 'Preparing PDF layout...');
  const blocks = parseHtmlToBlocks(htmlResult.value);

  const pageSizeKey = options?.pageSize ?? 'a4';
  const [pageWidth, pageHeight] = PAGE_SIZES[pageSizeKey];
  const margin = clamp(options?.marginPt ?? 54, 24, 120);
  const baseFontSize = clamp(options?.fontSize ?? 10.5, 7, 20);
  const contentWidth = pageWidth - margin * 2;
  const topY = pageHeight - margin;
  // Reserve room at the bottom for the subtle page number footer
  const bottomY = margin + 12;

  const pdfDoc = await PDFDocument.create();
  const [regular, bold, italic, boldItalic, mono] = await Promise.all([
    pdfDoc.embedFont(StandardFonts.Helvetica),
    pdfDoc.embedFont(StandardFonts.HelveticaBold),
    pdfDoc.embedFont(StandardFonts.HelveticaOblique),
    pdfDoc.embedFont(StandardFonts.HelveticaBoldOblique),
    pdfDoc.embedFont(StandardFonts.Courier),
  ]);

  const fonts: FontBundle = { regular, bold, italic, boldItalic, mono };
  const supportedCodePoints = new Set<number>(regular.getCharacterSet());
  const firstPage = pdfDoc.addPage([pageWidth, pageHeight]);

  const ctx: RenderContext = {
    pdfDoc,
    fonts,
    supportedCodePoints,
    pageWidth,
    pageHeight,
    margin,
    baseFontSize,
    contentWidth,
    topY,
    bottomY,
    page: firstPage,
    cursorY: topY,
    stats: {
      replacedCharCount: 0,
      skippedImageCount: 0,
      convertedImageCount: 0,
      tableCount: 0,
    },
  };

  const totalBlocks = blocks.length;
  for (let i = 0; i < totalBlocks; i += 1) {
    const block = blocks[i];
    if (!block) continue;
    if (i % 5 === 0 || i === totalBlocks - 1) {
      const pct = 45 + Math.round(((i + 1) / Math.max(1, totalBlocks)) * 40);
      onProgress?.(pct, `Rendering section ${i + 1} of ${totalBlocks}...`);
    }
    await renderBlock(ctx, block, margin, contentWidth, blocks[i + 1], 0, 0);
  }

  onProgress?.(90, 'Adding page numbers and saving PDF...');
  addPageFooters(ctx);

  const pdfBytes = await pdfDoc.save();
  const outputBuffer = new ArrayBuffer(pdfBytes.byteLength);
  new Uint8Array(outputBuffer).set(pdfBytes);
  const blob = new Blob([outputBuffer], { type: 'application/pdf' });
  const filename = replaceExtension(file.name, 'pdf');
  const pageCount = pdfDoc.getPageCount();

  const warnings: string[] = [];
  if (ctx.stats.replacedCharCount > 0) {
    warnings.push(
      `Replaced ${ctx.stats.replacedCharCount} unsupported character${ctx.stats.replacedCharCount === 1 ? '' : 's'} (e.g. emojis or non-Latin symbols) with '?' because built-in PDF fonts use WinAnsi encoding.`,
    );
  }
  if (ctx.stats.skippedImageCount > 0) {
    warnings.push(
      `Omitted ${ctx.stats.skippedImageCount} unsupported or external image${ctx.stats.skippedImageCount === 1 ? '' : 's'}.`,
    );
  }
  if (blocks.length === 0) {
    warnings.push('No readable text or images were found in this document.');
  }

  const mammothMessages = Array.from(
    new Set(
      htmlResult.messages
        .map((m) => formatMammothWarning(m.message))
        .filter((msg) => msg.length > 0),
    ),
  );
  if (mammothMessages.length > 0) {
    const preview = mammothMessages.slice(0, MAX_INLINE_WARNINGS).join('; ');
    const extra =
      mammothMessages.length > MAX_INLINE_WARNINGS
        ? ` (+${mammothMessages.length - MAX_INLINE_WARNINGS} more)`
        : '';
    warnings.push(`Document notes: ${preview}${extra}`);
  }

  const summaryParts = [
    `${pageCount} PDF page${pageCount === 1 ? '' : 's'}`,
    formatFileSize(blob.size),
  ];
  if (ctx.stats.tableCount > 0) {
    summaryParts.push(`${ctx.stats.tableCount} table${ctx.stats.tableCount === 1 ? '' : 's'}`);
  }
  if (ctx.stats.convertedImageCount > 0) {
    summaryParts.push(
      `${ctx.stats.convertedImageCount} image${ctx.stats.convertedImageCount === 1 ? '' : 's'}`,
    );
  }

  onProgress?.(100, 'Done');
  return {
    files: [
      {
        blob,
        filename,
        mimeType: 'application/pdf',
        size: blob.size,
      },
    ],
    summary: `Converted to ${summaryParts.join(' • ')}`,
    ...(warnings.length > 0 ? { warning: warnings.join(' ') } : {}),
  };
}
