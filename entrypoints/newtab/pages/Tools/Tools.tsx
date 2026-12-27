"use client";

import { useEffect, useId, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import {
  convertImages,
  type ImageOutputFormat,
} from "@/lib/tools/imageConverter";
import {
  convertImagesToPdf,
  type PdfOrientation,
  type PdfPageSize,
} from "@/lib/tools/imageToPdf";
import {
  convertPdfToImages,
  getPdfPageCount,
  type PdfImageFormat,
} from "@/lib/tools/pdfToImage";
import { convertPdfToWord } from "@/lib/tools/pdfToWord";
import { convertWordToPdf } from "@/lib/tools/wordToPdf";
import {
  createZipFromFiles,
  downloadBlob,
  formatFileSize,
  isLegacyDocFile,
  sanitizeBaseName,
  type ConvertedFile,
  type ToolId,
  type ToolResult,
} from "@/lib/tools/types";

interface ToolsProps {
  onClose?: () => void;
}

interface ToolDefinition {
  id: ToolId;
  icon: string;
  label: string;
  description: string;
  multiple: boolean;
  accept: string;
  dropHint: string;
  fileNote?: string;
}

interface SelectedFileEntry {
  id: string;
  file: File;
}

const IMAGE_ACCEPT =
  "image/png,image/jpeg,image/webp,image/gif,image/bmp,image/svg+xml,image/avif,.png,.jpg,.jpeg,.webp,.gif,.bmp,.svg,.avif";

const TOOLS: ToolDefinition[] = [
  {
    id: "image-to-pdf",
    icon: "image",
    label: "Image to PDF",
    description: "Combine images into a single PDF",
    multiple: true,
    accept: IMAGE_ACCEPT,
    dropHint: "Drop images here or click to browse (PNG, JPG, WebP, GIF, BMP, SVG, AVIF)",
  },
  {
    id: "pdf-to-image",
    icon: "picture_as_pdf",
    label: "PDF to Image",
    description: "Export PDF pages as PNG, JPG, or WebP",
    multiple: false,
    accept: "application/pdf,.pdf",
    dropHint: "Drop a PDF file here or click to browse",
  },
  {
    id: "pdf-to-word",
    icon: "description",
    label: "PDF to Word",
    description: "Convert selectable PDF text to .docx",
    multiple: false,
    accept: "application/pdf,.pdf",
    dropHint: "Drop a PDF file here or click to browse",
    fileNote: "Best for PDFs with selectable text. Scanned image-only PDFs are not OCR-processed locally.",
  },
  {
    id: "word-to-pdf",
    icon: "article",
    label: "Word to PDF",
    description: "Convert .docx documents to PDF",
    multiple: false,
    accept: "application/vnd.openxmlformats-officedocument.wordprocessingml.document,.docx",
    dropHint: "Drop a .docx file here or click to browse",
    fileNote: "Supports .docx files only (legacy .doc is not supported).",
  },
  {
    id: "image-converter",
    icon: "transform",
    label: "Image Converter",
    description: "Convert & resize PNG, JPG, or WebP",
    multiple: true,
    accept: IMAGE_ACCEPT,
    dropHint: "Drop images here or click to browse (PNG, JPG, WebP, GIF, BMP, SVG, AVIF)",
  },
];

function formatErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  return "Conversion failed. Please try again with a different file.";
}

function parseOptionalPositiveInt(value: string): number | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return parsed;
}

function isImageFile(file: File): boolean {
  if (file.type.startsWith("image/")) return true;
  return /\.(png|jpe?g|webp|gif|bmp|svg|avif)$/i.test(file.name);
}

function isPdfFile(file: File): boolean {
  return file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
}

function isDocxFile(file: File): boolean {
  return (
    file.type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    file.name.toLowerCase().endsWith(".docx")
  );
}

let nextEntryId = 1;
function createFileEntry(file: File): SelectedFileEntry {
  return { id: `tool-file-${nextEntryId++}`, file };
}

export default function Tools({ onClose }: ToolsProps) {
  const idPrefix = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);
  const sessionTokenRef = useRef(0);
  const pageCountTokenRef = useRef(0);
  const selectedPreviewUrlsRef = useRef<Map<string, string>>(new Map());
  const isMountedRef = useRef(true);

  const [activeToolId, setActiveToolId] = useState<ToolId | null>(null);
  const [selectedEntries, setSelectedEntries] = useState<SelectedFileEntry[]>([]);
  const [selectedPreviewTick, setSelectedPreviewTick] = useState(0);
  const [isDragActive, setIsDragActive] = useState(false);

  const [pdfPageCount, setPdfPageCount] = useState<number | null>(null);
  const [isLoadingPageCount, setIsLoadingPageCount] = useState(false);

  const [isConverting, setIsConverting] = useState(false);
  const [isZipping, setIsZipping] = useState(false);
  const [progressPercent, setProgressPercent] = useState(0);
  const [progressMessage, setProgressMessage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [result, setResult] = useState<ToolResult | null>(null);
  const [resultPreviewUrls, setResultPreviewUrls] = useState<string[]>([]);

  // Image to PDF options
  const [imgPdfPageSize, setImgPdfPageSize] = useState<PdfPageSize>("a4");
  const [imgPdfOrientation, setImgPdfOrientation] = useState<PdfOrientation>("auto");
  const [imgPdfMarginPt, setImgPdfMarginPt] = useState<number>(36);
  const [imgPdfOutputName, setImgPdfOutputName] = useState("");

  // PDF to Image options
  const [pdfImgFormat, setPdfImgFormat] = useState<PdfImageFormat>("png");
  const [pdfImgQuality, setPdfImgQuality] = useState<number>(92);
  const [pdfImgScale, setPdfImgScale] = useState<number>(2);
  const [pdfImgPageRange, setPdfImgPageRange] = useState("");

  // PDF to Word options
  const [pdfWordPageRange, setPdfWordPageRange] = useState("");
  const [pdfWordPageBreaks, setPdfWordPageBreaks] = useState(true);
  const [pdfWordPreserveSpacing, setPdfWordPreserveSpacing] = useState(false);

  // Word to PDF options
  const [wordPdfPageSize, setWordPdfPageSize] = useState<"a4" | "letter">("a4");
  const [wordPdfMarginPt, setWordPdfMarginPt] = useState<number>(54);
  const [wordPdfFontSize, setWordPdfFontSize] = useState<number>(10.5);

  // Image Converter options
  const [imgFormat, setImgFormat] = useState<ImageOutputFormat>("webp");
  const [imgQuality, setImgQuality] = useState<number>(90);
  const [imgMaxWidth, setImgMaxWidth] = useState("");
  const [imgMaxHeight, setImgMaxHeight] = useState("");
  const [imgBackgroundColor, setImgBackgroundColor] = useState("#ffffff");

  const activeTool = activeToolId ? TOOLS.find((tool) => tool.id === activeToolId) ?? null : null;

  // Track mount status & revoke all remaining object URLs on unmount
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      sessionTokenRef.current += 1;
      pageCountTokenRef.current += 1;
      for (const url of selectedPreviewUrlsRef.current.values()) {
        URL.revokeObjectURL(url);
      }
      selectedPreviewUrlsRef.current.clear();
    };
  }, []);

  // Keep thumbnail object URLs in sync with selected image entries without flickering on reorder
  useEffect(() => {
    const activeIds = new Set(selectedEntries.map((entry) => entry.id));
    let changed = false;

    for (const [id, url] of selectedPreviewUrlsRef.current.entries()) {
      if (!activeIds.has(id)) {
        URL.revokeObjectURL(url);
        selectedPreviewUrlsRef.current.delete(id);
        changed = true;
      }
    }

    const showThumbnails = activeToolId === "image-to-pdf" || activeToolId === "image-converter";
    if (showThumbnails) {
      for (const entry of selectedEntries) {
        if (!selectedPreviewUrlsRef.current.has(entry.id) && isImageFile(entry.file)) {
          selectedPreviewUrlsRef.current.set(entry.id, URL.createObjectURL(entry.file));
          changed = true;
        }
      }
    } else if (selectedPreviewUrlsRef.current.size > 0) {
      for (const url of selectedPreviewUrlsRef.current.values()) {
        URL.revokeObjectURL(url);
      }
      selectedPreviewUrlsRef.current.clear();
      changed = true;
    }

    if (changed) {
      setSelectedPreviewTick((tick) => tick + 1);
    }
  }, [activeToolId, selectedEntries]);

  // Create & strictly revoke preview URLs for converted image outputs
  useEffect(() => {
    if (!result || result.files.length === 0) {
      setResultPreviewUrls([]);
      return;
    }
    const urls = result.files.map((file) =>
      file.mimeType.startsWith("image/") ? URL.createObjectURL(file.blob) : "",
    );
    setResultPreviewUrls(urls);
    return () => {
      for (const url of urls) {
        if (url) URL.revokeObjectURL(url);
      }
    };
  }, [result]);

  const resetWorkspaceState = () => {
    sessionTokenRef.current += 1;
    pageCountTokenRef.current += 1;
    dragDepthRef.current = 0;
    setIsDragActive(false);
    setSelectedEntries([]);
    setPdfPageCount(null);
    setIsLoadingPageCount(false);
    setIsConverting(false);
    setIsZipping(false);
    setProgressPercent(0);
    setProgressMessage("");
    setError(null);
    setWarning(null);
    setResult(null);
    setImgPdfOutputName("");
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const handleSelectTool = (toolId: ToolId) => {
    resetWorkspaceState();
    setActiveToolId(toolId);
  };

  const handleBackToDirectory = () => {
    resetWorkspaceState();
    setActiveToolId(null);
  };

  const loadPageCountForPdf = async (file: File) => {
    const token = ++pageCountTokenRef.current;
    const sessionToken = sessionTokenRef.current;
    setPdfPageCount(null);
    setIsLoadingPageCount(true);
    try {
      const count = await getPdfPageCount(file);
      if (!isMountedRef.current || pageCountTokenRef.current !== token || sessionTokenRef.current !== sessionToken) {
        return;
      }
      setPdfPageCount(count);
    } catch (err: unknown) {
      if (!isMountedRef.current || pageCountTokenRef.current !== token || sessionTokenRef.current !== sessionToken) {
        return;
      }
      setError(formatErrorMessage(err));
      setPdfPageCount(null);
    } finally {
      if (isMountedRef.current && pageCountTokenRef.current === token && sessionTokenRef.current === sessionToken) {
        setIsLoadingPageCount(false);
      }
    }
  };

  const applyIncomingFiles = (incoming: File[]) => {
    if (!activeTool || incoming.length === 0) return;

    setError(null);
    setWarning(null);
    setResult(null);
    setProgressPercent(0);
    setProgressMessage("");

    if (activeTool.id === "word-to-pdf") {
      const file = incoming[0];
      if (!file) return;
      if (isLegacyDocFile(file)) {
        setSelectedEntries([]);
        setError("Legacy .doc files are not supported in-browser. Please save the file as .docx first.");
        return;
      }
      if (!isDocxFile(file)) {
        setSelectedEntries([]);
        setError("Please select a valid .docx Word document.");
        return;
      }
      setSelectedEntries([createFileEntry(file)]);
      return;
    }

    if (activeTool.id === "pdf-to-image" || activeTool.id === "pdf-to-word") {
      const file = incoming[0];
      if (!file) return;
      if (!isPdfFile(file)) {
        setSelectedEntries([]);
        setPdfPageCount(null);
        setError("Please select a valid PDF (.pdf) file.");
        return;
      }
      setSelectedEntries([createFileEntry(file)]);
      if (activeTool.id === "pdf-to-image") {
        setPdfImgPageRange("");
      } else {
        setPdfWordPageRange("");
      }
      void loadPageCountForPdf(file);
      return;
    }

    const validImages = incoming.filter(isImageFile);
    const rejectedCount = incoming.length - validImages.length;
    if (validImages.length === 0) {
      setError("No supported image files found. Choose PNG, JPG, WebP, GIF, BMP, SVG, or AVIF images.");
      return;
    }

    const newEntries = validImages.map(createFileEntry);
    setSelectedEntries((prev) => [...prev, ...newEntries]);

    if (activeTool.id === "image-to-pdf" && !imgPdfOutputName.trim() && selectedEntries.length === 0) {
      const first = validImages[0];
      if (first) {
        setImgPdfOutputName(`${sanitizeBaseName(first.name)}.pdf`);
      }
    }

    if (rejectedCount > 0) {
      setWarning(
        `Skipped ${rejectedCount} unsupported ${rejectedCount === 1 ? "file" : "files"}. Only image files were added.`,
      );
    }
  };

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = "";
    applyIncomingFiles(files);
  };

  const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (isConverting) return;
    dragDepthRef.current += 1;
    setIsDragActive(true);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (isConverting) return;
    event.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragActive(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = 0;
    setIsDragActive(false);
    if (isConverting) return;
    const files = Array.from(event.dataTransfer.files);
    applyIncomingFiles(files);
  };

  const handleRemoveEntry = (id: string) => {
    setSelectedEntries((prev) => {
      const next = prev.filter((entry) => entry.id !== id);
      if (next.length === 0 && (activeToolId === "pdf-to-image" || activeToolId === "pdf-to-word")) {
        pageCountTokenRef.current += 1;
        setPdfPageCount(null);
        setIsLoadingPageCount(false);
      }
      return next;
    });
    setResult(null);
    setError(null);
    setWarning(null);
  };

  const handleMoveEntry = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    setSelectedEntries((prev) => {
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const currentItem = next[index];
      const swapItem = next[target];
      if (!currentItem || !swapItem) return prev;
      next[index] = swapItem;
      next[target] = currentItem;
      return next;
    });
  };

  const handleConvert = async () => {
    if (!activeTool || selectedEntries.length === 0 || isConverting || isZipping) return;

    const files = selectedEntries.map((entry) => entry.file);
    const token = ++sessionTokenRef.current;

    setIsConverting(true);
    setProgressPercent(0);
    setProgressMessage("Preparing conversion...");
    setError(null);
    setWarning(null);
    setResult(null);

    const onProgress = (percent: number, message: string) => {
      if (!isMountedRef.current || sessionTokenRef.current !== token) return;
      const clamped = Math.max(0, Math.min(100, Math.round(percent)));
      setProgressPercent(clamped);
      setProgressMessage(message);
    };

    try {
      let output: ToolResult;

      switch (activeTool.id) {
        case "image-to-pdf":
          output = await convertImagesToPdf(
            files,
            {
              pageSize: imgPdfPageSize,
              orientation: imgPdfPageSize === "fit" ? "auto" : imgPdfOrientation,
              marginPt: imgPdfMarginPt,
              outputName: imgPdfOutputName.trim() || undefined,
            },
            onProgress,
          );
          break;
        case "pdf-to-image": {
          const pdfFile = files[0];
          if (!pdfFile) throw new Error("Please select a PDF file.");
          output = await convertPdfToImages(
            pdfFile,
            {
              format: pdfImgFormat,
              scale: pdfImgScale,
              quality: pdfImgFormat === "png" ? undefined : pdfImgQuality / 100,
              pageRange: pdfImgPageRange.trim() || undefined,
            },
            onProgress,
          );
          break;
        }
        case "pdf-to-word": {
          const pdfFile = files[0];
          if (!pdfFile) throw new Error("Please select a PDF file.");
          output = await convertPdfToWord(
            pdfFile,
            {
              pageRange: pdfWordPageRange.trim() || undefined,
              includePageBreaks: pdfWordPageBreaks,
              preserveLayoutSpacing: pdfWordPreserveSpacing,
            },
            onProgress,
          );
          break;
        }
        case "word-to-pdf": {
          const docFile = files[0];
          if (!docFile) throw new Error("Please select a .docx file.");
          output = await convertWordToPdf(
            docFile,
            {
              pageSize: wordPdfPageSize,
              marginPt: wordPdfMarginPt,
              fontSize: wordPdfFontSize,
            },
            onProgress,
          );
          break;
        }
        case "image-converter": {
          const rawMaxW = imgMaxWidth.trim();
          const rawMaxH = imgMaxHeight.trim();
          const maxWidth = parseOptionalPositiveInt(rawMaxW);
          const maxHeight = parseOptionalPositiveInt(rawMaxH);
          if (rawMaxW && maxWidth === undefined) {
            throw new Error("Max width must be a positive whole number of pixels.");
          }
          if (rawMaxH && maxHeight === undefined) {
            throw new Error("Max height must be a positive whole number of pixels.");
          }
          output = await convertImages(
            files,
            {
              format: imgFormat,
              quality: imgFormat === "png" ? undefined : imgQuality / 100,
              maxWidth,
              maxHeight,
              backgroundColor: imgFormat === "jpeg" ? imgBackgroundColor : undefined,
            },
            onProgress,
          );
          break;
        }
      }

      if (!isMountedRef.current || sessionTokenRef.current !== token) return;

      setResult(output);
      if (output.warning) {
        setWarning(output.warning);
      }
      setProgressPercent(100);
      setProgressMessage("Conversion complete");
    } catch (err: unknown) {
      if (!isMountedRef.current || sessionTokenRef.current !== token) return;
      setError(formatErrorMessage(err));
      setProgressPercent(0);
      setProgressMessage("");
    } finally {
      if (isMountedRef.current && sessionTokenRef.current === token) {
        setIsConverting(false);
      }
    }
  };

  const handleDownloadAllZip = async () => {
    if (!result || result.files.length <= 1 || isZipping || isConverting) return;
    const token = sessionTokenRef.current;
    setIsZipping(true);
    setError(null);
    try {
      const sourceBase = selectedEntries[0]?.file.name ?? activeTool?.label ?? "converted-files";
      const zipFile = await createZipFromFiles(result.files, `${sanitizeBaseName(sourceBase)}-converted`);
      if (!isMountedRef.current || sessionTokenRef.current !== token) return;
      downloadBlob(zipFile.blob, zipFile.filename);
    } catch (err: unknown) {
      if (!isMountedRef.current || sessionTokenRef.current !== token) return;
      setError(formatErrorMessage(err));
    } finally {
      if (isMountedRef.current && sessionTokenRef.current === token) {
        setIsZipping(false);
      }
    }
  };

  const handleDownloadSingle = (file: ConvertedFile) => {
    downloadBlob(file.blob, file.filename);
  };

  const handleClear = () => {
    if (isConverting || isZipping) return;
    resetWorkspaceState();
  };

  const renderCloseButton = () => {
    if (onClose) {
      return (
        <button
          type="button"
          onClick={onClose}
          aria-label="Close tools"
          title="Close tools"
          className="tools-icon-btn icon-button"
        >
          <span className="material-symbols-outlined icon-action" aria-hidden="true">close</span>
        </button>
      );
    }
    return (
      <button
        type="button"
        aria-disabled="true"
        aria-label="Close tools, unavailable. Use the navigation dock to switch pages."
        title="Closing tools is not available yet — use the navigation dock to switch pages"
        className="control-unavailable tools-close-btn icon-button"
      >
        <span className="material-symbols-outlined icon-action" aria-hidden="true">close</span>
      </button>
    );
  };

  const renderToolOptions = (toolId: ToolId) => {
    switch (toolId) {
      case "image-to-pdf":
        return (
          <div className="tools-options-grid">
            <div className="tools-field">
              <label htmlFor={`${idPrefix}-imgpdf-size`} className="tools-field-label label-copy">
                Page size
              </label>
              <select
                id={`${idPrefix}-imgpdf-size`}
                value={imgPdfPageSize}
                onChange={(event) => setImgPdfPageSize(event.target.value as PdfPageSize)}
                disabled={isConverting}
                className="tools-control form-control"
              >
                <option value="fit">Fit to image</option>
                <option value="a4">A4</option>
                <option value="letter">Letter</option>
              </select>
            </div>
            <div className="tools-field">
              <label htmlFor={`${idPrefix}-imgpdf-orient`} className="tools-field-label label-copy">
                Orientation
              </label>
              <select
                id={`${idPrefix}-imgpdf-orient`}
                value={imgPdfOrientation}
                onChange={(event) => setImgPdfOrientation(event.target.value as PdfOrientation)}
                disabled={isConverting || imgPdfPageSize === "fit"}
                className="tools-control form-control"
              >
                <option value="auto">Auto</option>
                <option value="portrait">Portrait</option>
                <option value="landscape">Landscape</option>
              </select>
            </div>
            <div className="tools-field">
              <label htmlFor={`${idPrefix}-imgpdf-margin`} className="tools-field-label label-copy">
                Margin
              </label>
              <select
                id={`${idPrefix}-imgpdf-margin`}
                value={String(imgPdfMarginPt)}
                onChange={(event) => setImgPdfMarginPt(Number(event.target.value))}
                disabled={isConverting}
                className="tools-control form-control"
              >
                <option value="0">None (0 pt)</option>
                <option value="20">Small (20 pt)</option>
                <option value="36">Normal (36 pt)</option>
                <option value="54">Wide (54 pt)</option>
              </select>
            </div>
            <div className="tools-field">
              <label htmlFor={`${idPrefix}-imgpdf-name`} className="tools-field-label label-copy">
                Output filename
              </label>
              <input
                id={`${idPrefix}-imgpdf-name`}
                type="text"
                value={imgPdfOutputName}
                onChange={(event) => setImgPdfOutputName(event.target.value)}
                disabled={isConverting}
                placeholder="images.pdf"
                className="tools-control form-control"
              />
            </div>
          </div>
        );

      case "pdf-to-image":
        return (
          <div className="tools-options-grid">
            <div className="tools-field">
              <label htmlFor={`${idPrefix}-pdfimg-format`} className="tools-field-label label-copy">
                Output format
              </label>
              <select
                id={`${idPrefix}-pdfimg-format`}
                value={pdfImgFormat}
                onChange={(event) => setPdfImgFormat(event.target.value as PdfImageFormat)}
                disabled={isConverting}
                className="tools-control form-control"
              >
                <option value="png">PNG</option>
                <option value="jpeg">JPG</option>
                <option value="webp">WebP</option>
              </select>
            </div>
            <div className="tools-field">
              <label htmlFor={`${idPrefix}-pdfimg-scale`} className="tools-field-label label-copy">
                Scale / resolution
              </label>
              <select
                id={`${idPrefix}-pdfimg-scale`}
                value={String(pdfImgScale)}
                onChange={(event) => setPdfImgScale(Number(event.target.value))}
                disabled={isConverting}
                className="tools-control form-control"
              >
                <option value="1">1× (Draft)</option>
                <option value="1.5">1.5× (Balanced)</option>
                <option value="2">2× (Sharp)</option>
                <option value="3">3× (High-DPI)</option>
              </select>
            </div>
            <div className="tools-field tools-field--wide">
              <label htmlFor={`${idPrefix}-pdfimg-range`} className="tools-field-label label-copy">
                Page range
                {pdfPageCount !== null && (
                  <span className="tools-field-meta">
                    {` (${pdfPageCount} ${pdfPageCount === 1 ? "page" : "pages"} total)`}
                  </span>
                )}
              </label>
              <input
                id={`${idPrefix}-pdfimg-range`}
                type="text"
                value={pdfImgPageRange}
                onChange={(event) => setPdfImgPageRange(event.target.value)}
                disabled={isConverting}
                placeholder="e.g. 1, 3-5 (leave blank for all pages)"
                className="tools-control form-control"
              />
            </div>
            {pdfImgFormat !== "png" && (
              <div className="tools-field tools-field--wide">
                <div className="tools-slider-header">
                  <label htmlFor={`${idPrefix}-pdfimg-quality`} className="tools-field-label label-copy">
                    Quality
                  </label>
                  <span className="tools-field-meta label-copy">{pdfImgQuality}%</span>
                </div>
                <input
                  id={`${idPrefix}-pdfimg-quality`}
                  type="range"
                  min={10}
                  max={100}
                  step={1}
                  value={pdfImgQuality}
                  onChange={(event) => setPdfImgQuality(Number(event.target.value))}
                  disabled={isConverting}
                  className="tools-slider w-full"
                />
              </div>
            )}
          </div>
        );

      case "pdf-to-word":
        return (
          <div className="tools-options-grid">
            <div className="tools-field tools-field--wide">
              <label htmlFor={`${idPrefix}-pdfword-range`} className="tools-field-label label-copy">
                Page range
                {pdfPageCount !== null && (
                  <span className="tools-field-meta">
                    {` (${pdfPageCount} ${pdfPageCount === 1 ? "page" : "pages"} total)`}
                  </span>
                )}
              </label>
              <input
                id={`${idPrefix}-pdfword-range`}
                type="text"
                value={pdfWordPageRange}
                onChange={(event) => setPdfWordPageRange(event.target.value)}
                disabled={isConverting}
                placeholder="e.g. 1, 3-5 (leave blank for all pages)"
                className="tools-control form-control"
              />
            </div>
            <label className="tools-checkbox-row tools-field--wide" htmlFor={`${idPrefix}-pdfword-breaks`}>
              <input
                id={`${idPrefix}-pdfword-breaks`}
                type="checkbox"
                checked={pdfWordPageBreaks}
                onChange={(event) => setPdfWordPageBreaks(event.target.checked)}
                disabled={isConverting}
                className="tools-checkbox"
              />
              <span className="body-copy text-text-primary">Include page breaks</span>
            </label>
            <label className="tools-checkbox-row tools-field--wide" htmlFor={`${idPrefix}-pdfword-spacing`}>
              <input
                id={`${idPrefix}-pdfword-spacing`}
                type="checkbox"
                checked={pdfWordPreserveSpacing}
                onChange={(event) => setPdfWordPreserveSpacing(event.target.checked)}
                disabled={isConverting}
                className="tools-checkbox"
              />
              <span className="body-copy text-text-primary">Preserve layout spacing</span>
            </label>
          </div>
        );

      case "word-to-pdf":
        return (
          <div className="tools-options-grid">
            <div className="tools-field">
              <label htmlFor={`${idPrefix}-wordpdf-size`} className="tools-field-label label-copy">
                Page size
              </label>
              <select
                id={`${idPrefix}-wordpdf-size`}
                value={wordPdfPageSize}
                onChange={(event) => setWordPdfPageSize(event.target.value as "a4" | "letter")}
                disabled={isConverting}
                className="tools-control form-control"
              >
                <option value="a4">A4</option>
                <option value="letter">Letter</option>
              </select>
            </div>
            <div className="tools-field">
              <label htmlFor={`${idPrefix}-wordpdf-margin`} className="tools-field-label label-copy">
                Margin
              </label>
              <select
                id={`${idPrefix}-wordpdf-margin`}
                value={String(wordPdfMarginPt)}
                onChange={(event) => setWordPdfMarginPt(Number(event.target.value))}
                disabled={isConverting}
                className="tools-control form-control"
              >
                <option value="36">Small (36 pt)</option>
                <option value="54">Normal (54 pt)</option>
                <option value="72">Wide (72 pt)</option>
              </select>
            </div>
            <div className="tools-field">
              <label htmlFor={`${idPrefix}-wordpdf-font`} className="tools-field-label label-copy">
                Base font size
              </label>
              <select
                id={`${idPrefix}-wordpdf-font`}
                value={String(wordPdfFontSize)}
                onChange={(event) => setWordPdfFontSize(Number(event.target.value))}
                disabled={isConverting}
                className="tools-control form-control"
              >
                <option value="9">9 pt</option>
                <option value="10.5">10.5 pt</option>
                <option value="12">12 pt</option>
              </select>
            </div>
          </div>
        );

      case "image-converter":
        return (
          <div className="tools-options-grid">
            <div className="tools-field">
              <label htmlFor={`${idPrefix}-img-format`} className="tools-field-label label-copy">
                Output format
              </label>
              <select
                id={`${idPrefix}-img-format`}
                value={imgFormat}
                onChange={(event) => setImgFormat(event.target.value as ImageOutputFormat)}
                disabled={isConverting}
                className="tools-control form-control"
              >
                <option value="png">PNG</option>
                <option value="jpeg">JPG</option>
                <option value="webp">WebP</option>
              </select>
            </div>
            {imgFormat === "jpeg" && (
              <div className="tools-field">
                <label htmlFor={`${idPrefix}-img-bg`} className="tools-field-label label-copy">
                  JPG background color
                </label>
                <div className="tools-color-control">
                  <input
                    id={`${idPrefix}-img-bg`}
                    type="color"
                    value={imgBackgroundColor}
                    onChange={(event) => setImgBackgroundColor(event.target.value)}
                    disabled={isConverting}
                    className="tools-color-input"
                  />
                  <span className="body-copy text-text-secondary">{imgBackgroundColor.toUpperCase()}</span>
                </div>
              </div>
            )}
            <div className="tools-field">
              <label htmlFor={`${idPrefix}-img-maxw`} className="tools-field-label label-copy">
                Max width (px)
              </label>
              <input
                id={`${idPrefix}-img-maxw`}
                type="number"
                min={1}
                step={1}
                value={imgMaxWidth}
                onChange={(event) => setImgMaxWidth(event.target.value)}
                disabled={isConverting}
                placeholder="Original"
                className="tools-control form-control"
              />
            </div>
            <div className="tools-field">
              <label htmlFor={`${idPrefix}-img-maxh`} className="tools-field-label label-copy">
                Max height (px)
              </label>
              <input
                id={`${idPrefix}-img-maxh`}
                type="number"
                min={1}
                step={1}
                value={imgMaxHeight}
                onChange={(event) => setImgMaxHeight(event.target.value)}
                disabled={isConverting}
                placeholder="Original"
                className="tools-control form-control"
              />
            </div>
            {imgFormat !== "png" && (
              <div className="tools-field tools-field--wide">
                <div className="tools-slider-header">
                  <label htmlFor={`${idPrefix}-img-quality`} className="tools-field-label label-copy">
                    Quality
                  </label>
                  <span className="tools-field-meta label-copy">{imgQuality}%</span>
                </div>
                <input
                  id={`${idPrefix}-img-quality`}
                  type="range"
                  min={10}
                  max={100}
                  step={1}
                  value={imgQuality}
                  onChange={(event) => setImgQuality(Number(event.target.value))}
                  disabled={isConverting}
                  className="tools-slider w-full"
                />
              </div>
            )}
          </div>
        );
    }
  };

  // Prevent unused-state warning while keeping tick-based re-render for preview URL map
  void selectedPreviewTick;

  const fileInputId = `${idPrefix}-file-input`;

  return (
    <div className="page-shell page-shell--centered flex flex-col font-body-main text-text-primary antialiased selection:bg-primary-container selection:text-on-primary-container relative overflow-hidden">
      <main className="page-main page-main--raised flex-1 min-h-0 flex flex-col items-center justify-center z-10">
        <div className="workspace-surface workspace-wide tools-panel w-full overflow-hidden flex flex-col">
          <header className="page-header tools-header border-b border-border-subtle bg-surface-secondary">
            <div className="tools-header-left">
              {activeTool && (
                <button
                  type="button"
                  onClick={handleBackToDirectory}
                  aria-label="Back to tools"
                  title="Back to tools"
                  className="tools-icon-btn icon-button"
                >
                  <span className="material-symbols-outlined icon-action" aria-hidden="true">arrow_back</span>
                </button>
              )}
              {activeTool && (
                <span className="material-symbols-outlined icon-action tools-header-icon" aria-hidden="true">
                  {activeTool.icon}
                </span>
              )}
              <h1 className="page-title tools-title text-text-primary">
                {activeTool ? activeTool.label : "Tools"}
              </h1>
            </div>
            {renderCloseButton()}
          </header>

          <div className="tools-body">
            {!activeTool ? (
              <section className="tools-section flex flex-col gap-4" aria-labelledby="tools-converters-heading">
                <div className="tools-section-header">
                  <h2 id="tools-converters-heading" className="section-heading text-text-primary">
                    File Converters
                  </h2>
                  <p id="tools-converters-note" className="body-copy text-text-secondary">
                    All conversions run locally in your browser — files never leave your device.
                  </p>
                </div>
                <div
                  className="tools-converter-list nested-surface flex flex-col overflow-hidden bg-surface-white"
                  role="list"
                  aria-describedby="tools-converters-note"
                >
                  {TOOLS.map((tool, index) => (
                    <button
                      key={tool.id}
                      type="button"
                      role="listitem"
                      onClick={() => handleSelectTool(tool.id)}
                      className={`tools-converter-row tools-converter-row--interactive list-row w-full text-left ${
                        index < TOOLS.length - 1 ? "border-b border-border-subtle" : ""
                      }`}
                    >
                      <div className="tools-row-content">
                        <span className="material-symbols-outlined icon-action tools-row-icon" aria-hidden="true">
                          {tool.icon}
                        </span>
                        <div className="tools-row-text">
                          <span className="tools-row-label body-copy">{tool.label}</span>
                          <span className="tools-row-desc label-copy">{tool.description}</span>
                        </div>
                      </div>
                      <div className="tools-row-trailing">
                        <span className="tools-status-badge tools-status-badge--ready caption-copy">
                          Ready
                        </span>
                        <span className="material-symbols-outlined icon-action tools-chevron" aria-hidden="true">
                          chevron_right
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              </section>
            ) : (
              <div className="tools-workspace">
                <input
                  ref={fileInputRef}
                  id={fileInputId}
                  type="file"
                  accept={activeTool.accept}
                  multiple={activeTool.multiple}
                  onChange={handleFileInputChange}
                  disabled={isConverting}
                  className="sr-only"
                />

                <div
                  className={`tools-dropzone${isDragActive ? " is-drag-active" : ""}${isConverting ? " is-disabled" : ""}`}
                  onDragEnter={handleDragEnter}
                  onDragOver={handleDragOver}
                  onDragLeave={handleDragLeave}
                  onDrop={handleDrop}
                  onClick={() => {
                    if (!isConverting) fileInputRef.current?.click();
                  }}
                >
                  <span className="material-symbols-outlined tools-dropzone-icon" aria-hidden="true">
                    upload_file
                  </span>
                  <div className="tools-dropzone-copy">
                    <button
                      type="button"
                      disabled={isConverting}
                      onClick={(event) => {
                        event.stopPropagation();
                        fileInputRef.current?.click();
                      }}
                      className="tools-dropzone-button section-heading"
                    >
                      {activeTool.multiple
                        ? selectedEntries.length > 0
                          ? "Add more files"
                          : "Choose files"
                        : selectedEntries.length > 0
                          ? "Replace file"
                          : "Choose file"}
                    </button>
                    <p className="tools-dropzone-hint label-copy text-text-secondary">
                      {activeTool.dropHint}
                    </p>
                    {activeTool.fileNote && (
                      <p className="tools-dropzone-note caption-copy text-text-secondary">
                        {activeTool.fileNote}
                      </p>
                    )}
                  </div>
                </div>

                {selectedEntries.length > 0 && (
                  <section className="tools-subsection" aria-label="Selected files">
                    <div className="tools-subsection-header">
                      <h2 className="section-heading text-text-primary">
                        {selectedEntries.length === 1
                          ? "Selected file"
                          : `Selected files (${selectedEntries.length})`}
                      </h2>
                      {(activeTool.id === "pdf-to-image" || activeTool.id === "pdf-to-word") && (
                        <span className="tools-field-meta label-copy">
                          {isLoadingPageCount
                            ? "Reading pages…"
                            : pdfPageCount !== null
                              ? `${pdfPageCount} ${pdfPageCount === 1 ? "page" : "pages"}`
                              : ""}
                        </span>
                      )}
                    </div>
                    <ul className="tools-file-list nested-surface bg-surface-white">
                      {selectedEntries.map((entry, index) => {
                        const previewUrl = selectedPreviewUrlsRef.current.get(entry.id);
                        return (
                          <li
                            key={entry.id}
                            className={`tools-file-row${
                              index < selectedEntries.length - 1 ? " border-b border-border-subtle" : ""
                            }`}
                          >
                            {previewUrl ? (
                              <img
                                src={previewUrl}
                                alt=""
                                className="tools-file-thumb"
                              />
                            ) : (
                              <span className="material-symbols-outlined tools-file-icon" aria-hidden="true">
                                {activeTool.icon}
                              </span>
                            )}
                            <div className="tools-file-meta">
                              <span className="tools-file-name body-copy text-text-primary">
                                {entry.file.name}
                              </span>
                              <span className="caption-copy text-text-secondary">
                                {formatFileSize(entry.file.size)}
                              </span>
                            </div>
                            <div className="tools-file-actions">
                              {activeTool.id === "image-to-pdf" && selectedEntries.length > 1 && (
                                <>
                                  <button
                                    type="button"
                                    disabled={isConverting || index === 0}
                                    onClick={() => handleMoveEntry(index, -1)}
                                    aria-label={`Move ${entry.file.name} up`}
                                    title="Move up"
                                    className="tools-mini-btn"
                                  >
                                    <span className="material-symbols-outlined" aria-hidden="true">arrow_upward</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isConverting || index === selectedEntries.length - 1}
                                    onClick={() => handleMoveEntry(index, 1)}
                                    aria-label={`Move ${entry.file.name} down`}
                                    title="Move down"
                                    className="tools-mini-btn"
                                  >
                                    <span className="material-symbols-outlined" aria-hidden="true">arrow_downward</span>
                                  </button>
                                </>
                              )}
                              <button
                                type="button"
                                disabled={isConverting}
                                onClick={() => handleRemoveEntry(entry.id)}
                                aria-label={`Remove ${entry.file.name}`}
                                title="Remove file"
                                className="tools-mini-btn tools-mini-btn--danger"
                              >
                                <span className="material-symbols-outlined" aria-hidden="true">close</span>
                              </button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                )}

                <section className="tools-subsection" aria-label="Conversion options">
                  <h2 className="section-heading text-text-primary">Options</h2>
                  {renderToolOptions(activeTool.id)}
                </section>

                <div className="tools-action-bar">
                  <button
                    type="button"
                    onClick={() => void handleConvert()}
                    disabled={selectedEntries.length === 0 || isConverting || isZipping}
                    className="button-primary tools-convert-btn section-heading"
                  >
                    {isConverting && (
                      <span className="material-symbols-outlined tools-spinner icon-inline" aria-hidden="true">
                        progress_activity
                      </span>
                    )}
                    {isConverting ? "Converting…" : `Convert to ${
                      activeTool.id === "image-to-pdf" || activeTool.id === "word-to-pdf"
                        ? "PDF"
                        : activeTool.id === "pdf-to-word"
                          ? "Word"
                          : activeTool.id === "pdf-to-image"
                            ? pdfImgFormat === "jpeg" ? "JPG" : pdfImgFormat.toUpperCase()
                            : imgFormat === "jpeg" ? "JPG" : imgFormat.toUpperCase()
                    }`}
                  </button>
                  <button
                    type="button"
                    onClick={handleClear}
                    disabled={
                      isConverting ||
                      isZipping ||
                      (selectedEntries.length === 0 && !result && !error && !warning)
                    }
                    className="button-secondary tools-clear-btn body-copy"
                  >
                    Clear
                  </button>
                </div>

                {isConverting && (
                  <div className="tools-progress" role="status" aria-live="polite">
                    <div className="tools-progress-header">
                      <span className="label-copy text-text-primary">
                        {progressMessage || "Converting…"}
                      </span>
                      <span className="label-copy text-text-secondary">{progressPercent}%</span>
                    </div>
                    <div
                      className="tools-progress-track"
                      role="progressbar"
                      aria-valuenow={progressPercent}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-label="Conversion progress"
                    >
                      <div
                        className="tools-progress-fill"
                        style={{ width: `${progressPercent}%` }}
                      />
                    </div>
                  </div>
                )}

                {error && (
                  <div className="tools-alert tools-alert--error" role="alert">
                    <span className="material-symbols-outlined tools-alert-icon" aria-hidden="true">
                      error
                    </span>
                    <p className="body-copy tools-alert-text">{error}</p>
                  </div>
                )}

                {warning && (
                  <div className="tools-alert tools-alert--warning" role="status">
                    <span className="material-symbols-outlined tools-alert-icon" aria-hidden="true">
                      warning
                    </span>
                    <p className="body-copy tools-alert-text">{warning}</p>
                  </div>
                )}

                {result && result.files.length > 0 && (
                  <section className="tools-subsection tools-results" aria-label="Converted files">
                    <div className="tools-results-header">
                      <div className="tools-results-title">
                        <h2 className="section-heading text-text-primary">
                          {result.files.length === 1
                            ? "Converted file"
                            : `Converted files (${result.files.length})`}
                        </h2>
                        {result.summary && (
                          <p className="label-copy text-text-secondary">{result.summary}</p>
                        )}
                      </div>
                      <div className="tools-results-actions">
                        {result.files.length > 1 && (
                          <button
                            type="button"
                            onClick={() => void handleDownloadAllZip()}
                            disabled={isZipping || isConverting}
                            className="button-primary button-compact tools-zip-btn label-copy"
                          >
                            <span className="material-symbols-outlined icon-inline" aria-hidden="true">
                              folder_zip
                            </span>
                            {isZipping ? "Zipping…" : "Download all as ZIP"}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={handleClear}
                          disabled={isZipping || isConverting}
                          className="button-secondary button-compact label-copy"
                        >
                          Convert more
                        </button>
                      </div>
                    </div>

                    <ul className="tools-file-list nested-surface bg-surface-white">
                      {result.files.map((file, index) => {
                        const previewUrl = resultPreviewUrls[index];
                        return (
                          <li
                            key={`${file.filename}-${index}`}
                            className={`tools-file-row${
                              index < result.files.length - 1 ? " border-b border-border-subtle" : ""
                            }`}
                          >
                            {previewUrl ? (
                              <img
                                src={previewUrl}
                                alt={`Preview of ${file.filename}`}
                                className="tools-file-thumb"
                              />
                            ) : (
                              <span className="material-symbols-outlined tools-file-icon" aria-hidden="true">
                                {file.mimeType === "application/pdf" ? "picture_as_pdf" : "description"}
                              </span>
                            )}
                            <div className="tools-file-meta">
                              <span className="tools-file-name body-copy text-text-primary">
                                {file.filename}
                              </span>
                              <span className="caption-copy text-text-secondary">
                                {formatFileSize(file.size)}
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleDownloadSingle(file)}
                              className="button-secondary button-compact tools-download-btn label-copy"
                            >
                              <span className="material-symbols-outlined icon-inline" aria-hidden="true">
                                download
                              </span>
                              Download
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                )}
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
