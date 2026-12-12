/**
 * Mobile & iOS WebKit memory management utilities.
 * iOS Safari and iOS Chrome (both WebKit) enforce strict per-tab GPU and <canvas>
 * pixel budgets (~224–384 MB). Exceeding the budget triggers a silent Jetsam tab
 * reload followed by a black screen. These helpers keep canvas and inline payload
 * memory well within safe mobile limits while preserving retina sharpness on desktop.
 */

export interface PdfRenderBudgetInput {
  isMobile: boolean;
  devicePixelRatio: number;
  pageWidthCssPx: number;
}

export interface PdfRenderBudget {
  pixelRatio: number;
  maxCanvasWidthPx: number;
  maxCanvasPixels: number;
  initialRenderPages: number;
  useOffscreenBuffer: boolean;
  unloadOffscreenPages: boolean;
  observerMarginPx: number;
}

/**
 * Detects iOS (iPhone, iPad, iPod, iPadOS desktop-UA) and constrained mobile browsers
 * where WebKit/mobile GPU memory limits require strict canvas budgeting.
 */
export function isConstrainedMobileBrowser(
  userAgent?: string,
  maxTouchPoints?: number
): boolean {
  const ua =
    userAgent !== undefined
      ? userAgent
      : typeof navigator !== 'undefined'
        ? navigator.userAgent || ''
        : '';
  const touchPoints =
    maxTouchPoints !== undefined
      ? maxTouchPoints
      : typeof navigator !== 'undefined'
        ? navigator.maxTouchPoints || 0
        : 0;

  if (/iPhone|iPad|iPod/i.test(ua)) return true;
  // iPadOS 13+ reports Macintosh in UA with multi-touch support
  if (/Macintosh/i.test(ua) && touchPoints > 1) return true;
  if (/Android.*Mobile|Mobile Safari|CriOS|FxiOS|EdgiOS/i.test(ua)) return true;
  return false;
}

/**
 * Computes safe PDF page canvas rendering limits for desktop vs. iOS/mobile WebKit.
 */
export function computePdfRenderBudget(input: PdfRenderBudgetInput): PdfRenderBudget {
  const dpr =
    Number.isFinite(input.devicePixelRatio) && input.devicePixelRatio > 0
      ? input.devicePixelRatio
      : 1;
  const safeW =
    Number.isFinite(input.pageWidthCssPx) && input.pageWidthCssPx > 0
      ? input.pageWidthCssPx
      : 380;

  if (input.isMobile) {
    // On iPhone (dpr=3), cap canvas backing width to 1024px (~5MB per page instead of 30MB),
    // render 1 page at a time directly into the visible canvas, and unload offscreen pages.
    const maxCanvasWidthPx = 1024;
    const maxCanvasPixels = 1_450_000;
    const desiredRatio = Math.min(1.5, Math.max(1, dpr * 0.55));
    const maxRatioByWidth = maxCanvasWidthPx / safeW;
    const pixelRatio = Math.max(0.75, Math.min(desiredRatio, maxRatioByWidth));
    return {
      pixelRatio,
      maxCanvasWidthPx,
      maxCanvasPixels,
      initialRenderPages: 1,
      useOffscreenBuffer: false,
      unloadOffscreenPages: true,
      observerMarginPx: 180
    };
  }

  const maxCanvasWidthPx = 2400;
  const maxCanvasPixels = 8_000_000;
  const desiredRatio = Math.max(1.75, Math.min(2.75, dpr * 1.5));
  const maxRatioByWidth = maxCanvasWidthPx / safeW;
  const pixelRatio = Math.max(1, Math.min(desiredRatio, maxRatioByWidth));

  return {
    pixelRatio,
    maxCanvasWidthPx,
    maxCanvasPixels,
    initialRenderPages: 3,
    useOffscreenBuffer: true,
    unloadOffscreenPages: false,
    observerMarginPx: 600
  };
}

/**
 * Clamps canvas pixel dimensions so no single page canvas ever exceeds the pixel area budget.
 */
export function clampCanvasDimensions(
  width: number,
  height: number,
  maxPixels: number
): { width: number; height: number } {
  const safeW = Math.max(1, Math.floor(Number.isFinite(width) ? width : 1));
  const safeH = Math.max(1, Math.floor(Number.isFinite(height) ? height : 1));
  const area = safeW * safeH;
  if (!Number.isFinite(maxPixels) || maxPixels <= 0 || area <= maxPixels) {
    return { width: safeW, height: safeH };
  }
  const scale = Math.sqrt(maxPixels / area);
  return {
    width: Math.max(1, Math.floor(safeW * scale)),
    height: Math.max(1, Math.floor(safeH * scale))
  };
}

/**
 * Immediately frees GPU/backing-store memory held by an HTMLCanvasElement.
 * Critical on iOS WebKit where detached or unmounted canvases retain backing memory until GC.
 */
export function releaseCanvasMemory(
  canvas: Pick<HTMLCanvasElement, 'width' | 'height'> | null | undefined
): void {
  if (!canvas) return;
  try {
    canvas.width = 0;
    canvas.height = 0;
  } catch {
    // Ignore errors on detached nodes
  }
}

/**
 * Decides whether to embed a base64 `fileDataUrl` directly inside the synced Yjs document.
 * When the server already persisted the attachment by content hash, avoid bloating Yjs
 * with multi-megabyte base64 PDFs that cause iOS WebKit sync/IndexedDB OOM crashes.
 */
export function shouldInlineFileDataUrl(
  fileSizeBytes: number,
  hasServerHash: boolean,
  isPdf: boolean
): boolean {
  if (!Number.isFinite(fileSizeBytes) || fileSizeBytes <= 0) return false;
  if (hasServerHash) {
    // PDFs always stream directly from /api/attachments/:hash (supports HTTP Range)
    if (isPdf) return false;
    // Small images/files (<= 512 KB) can stay inline for instant P2P preview
    return fileSizeBytes <= 512 * 1024;
  }
  return fileSizeBytes <= 2 * 1024 * 1024;
}

/**
 * On constrained mobile browsers (iOS Safari / WKWebView / Telegram in-app browser),
 * avoid mounting PDF.js workers + canvases when zoomed out to an overview (e.g. 9-15%)
 * where the card is too small to read. Mount only when zoomed in or tapped by the user.
 */
export function shouldMountHeavyPdfOnMobile(
  isMobile: boolean,
  nodeWidth: number,
  nodeHeight: number,
  zoom: number,
  userForcedOpen: boolean
): boolean {
  if (!isMobile) return true;
  if (userForcedOpen) return true;
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const maxScreenDim = Math.max(
    Number.isFinite(nodeWidth) ? nodeWidth : 0,
    Number.isFinite(nodeHeight) ? nodeHeight : 0
  ) * safeZoom;
  return maxScreenDim >= 180;
}

/**
 * On constrained mobile browsers, defer full RGBA image decoding when the image card
 * occupies only a tiny thumbnail area on screen during zoomed-out board overviews.
 */
export function shouldMountImageOnMobile(
  isMobile: boolean,
  nodeWidth: number,
  nodeHeight: number,
  zoom: number
): boolean {
  if (!isMobile) return true;
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const maxScreenDim = Math.max(
    Number.isFinite(nodeWidth) ? nodeWidth : 0,
    Number.isFinite(nodeHeight) ? nodeHeight : 0
  ) * safeZoom;
  return maxScreenDim >= 56;
}

/**
 * On constrained mobile browsers, simplify heavy nested card subtrees (markdown notes,
 * rich documents, spreadsheets, code blocks) into lightweight preview shells while zoomed
 * far out (< 22% zoom and small on screen) to avoid CoreAnimation tile/DOM OOM crashes.
 */
export function shouldUseSimplifiedMobileCard(
  isMobile: boolean,
  nodeWidth: number,
  nodeHeight: number,
  zoom: number,
  isSelected: boolean
): boolean {
  if (!isMobile || isSelected) return false;
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  if (safeZoom >= 0.22) return false;
  const maxScreenDim = Math.max(
    Number.isFinite(nodeWidth) ? nodeWidth : 0,
    Number.isFinite(nodeHeight) ? nodeHeight : 0
  ) * safeZoom;
  return maxScreenDim < 110;
}

/**
 * iOS WebKit disables CoreText glyph caching when `text-rendering: geometricPrecision`
 * is active, tessellating every character into GPU vector paths on every pan/pinch frame.
 * Always use `auto` on constrained mobile browsers.
 */
export function getMobileSafeTextRendering(
  isMobile: boolean,
  desktopMode: 'geometricPrecision' | 'auto'
): 'geometricPrecision' | 'auto' {
  return isMobile ? 'auto' : desktopMode;
}

/**
 * Prevents post-sync `Y.encodeStateAsUpdate` + IndexedDB structured-clone RAM spikes
 * from crashing constrained iOS WebKit tabs (especially read-only mobile viewers).
 */
export function shouldPersistDocToIndexedDb(
  isMobile: boolean,
  isViewer: boolean,
  byteLength: number
): boolean {
  if (!Number.isFinite(byteLength) || byteLength <= 0) return false;
  if (isMobile) {
    if (isViewer) return false;
    return byteLength <= 2 * 1024 * 1024;
  }
  return byteLength <= 25 * 1024 * 1024;
}

