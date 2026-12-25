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
  // Never auto-mount a PDF.js worker + canvas during zoomed-out board overviews,
  // even if the PDF card itself has large world-space dimensions.
  if (safeZoom < 0.4) return false;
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
  if (safeZoom < 0.16) return false;
  const maxScreenDim = Math.max(
    Number.isFinite(nodeWidth) ? nodeWidth : 0,
    Number.isFinite(nodeHeight) ? nodeHeight : 0
  ) * safeZoom;
  return maxScreenDim >= 56;
}

/**
 * Limits concurrent full-res decoded <img> elements on constrained mobile browsers (iOS WebKit)
 * so boards with dozens of screenshots cannot exhaust GPU CGImage memory.
 * Picks up to `maxDecoded` eligible image nodes closest to the current viewport center.
 */
export function selectMobileDecodedImageIds(
  isMobile: boolean,
  nodes: ReadonlyArray<{ id: string; type: string; x: number; y: number; w: number; h: number }>,
  viewportCenterWorldX: number,
  viewportCenterWorldY: number,
  zoom: number,
  maxDecoded = 10
): Set<string> | null {
  if (!isMobile) return null; // null = unrestricted on desktop
  const candidates: Array<{ id: string; distSq: number }> = [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n.type !== 'image') continue;
    if (!shouldMountImageOnMobile(true, n.w, n.h, zoom)) continue;
    const cx = n.x + n.w * 0.5;
    const cy = n.y + n.h * 0.5;
    const dx = cx - viewportCenterWorldX;
    const dy = cy - viewportCenterWorldY;
    candidates.push({ id: n.id, distSq: dx * dx + dy * dy });
  }
  if (candidates.length > maxDecoded) {
    candidates.sort((a, b) => a.distSq - b.distSq);
    candidates.length = maxDecoded;
  }
  const allowed = new Set<string>();
  for (let i = 0; i < candidates.length; i++) {
    allowed.add(candidates[i].id);
  }
  return allowed;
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
 * Universal mobile overview LOD for heavy interactive widgets (tables, spreadsheets, checklists,
 * kanban columns, code blocks, charts) regardless of world-space size when zoomed out (< 26%),
 * preventing hundreds of nested inputs/SVGs from blowing WebKit's CoreAnimation memory budget.
 */
export function shouldUseMobileWidgetLod(
  isMobile: boolean,
  zoom: number,
  isSelected: boolean
): boolean {
  if (!isMobile || isSelected) return false;
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  return safeZoom < 0.26;
}

/**
 * Renders sticky/text/shape nodes as lightweight static <div> blocks instead of native <textarea>
 * whenever the node is not actively being edited on mobile, read-only viewer, or locked nodes.
 * Eliminates iOS WebKit UIScrollView/CALayer backing-store explosion with identical visual appearance.
 */
export function shouldRenderStaticTextNode(
  isMobile: boolean,
  isViewer: boolean,
  isEditing: boolean,
  isLocked: boolean
): boolean {
  if (isEditing) return false;
  return isMobile || isViewer || isLocked;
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
 * On constrained mobile browsers (iOS Safari / Chrome iOS / WKWebView), render the entire
 * zoomed-out overview (< 35% zoom) on a single screen-space 2D <canvas> (~6-8 MB max)
 * instead of mounting scaled DOM cards + giant world-space SVGs that trigger GPUProcess Jetsam kills.
 */
export const MOBILE_CANVAS_OVERVIEW_ZOOM_THRESHOLD = 0.35;

export function shouldUseMobileCanvasOverview(
  isMobile: boolean,
  zoom: number
): boolean {
  if (!isMobile) return false;
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  return safeZoom < MOBILE_CANVAS_OVERVIEW_ZOOM_THRESHOLD;
}

/**
 * Computes strictly bounded backing-store dimensions for the mobile overview <canvas>
 * so even iPhone 13 Pro Max (3x DPR) stays well under ~8 MB RGBA.
 */
export function computeMobileOverviewCanvasSize(
  cssWidth: number,
  cssHeight: number,
  devicePixelRatio: number
): { width: number; height: number; dpr: number } {
  const safeW = Math.max(1, Math.round(Number.isFinite(cssWidth) ? cssWidth : 390));
  const safeH = Math.max(1, Math.round(Number.isFinite(cssHeight) ? cssHeight : 844));
  const rawDpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  const cappedDpr = Math.min(2, Math.max(1, rawDpr));
  const clamped = clampCanvasDimensions(safeW * cappedDpr, safeH * cappedDpr, 2_000_000);
  return {
    width: clamped.width,
    height: clamped.height,
    dpr: clamped.width / safeW
  };
}

/**
 * Finds the top-most node hit by a tap in world coordinates on the mobile overview canvas,
 * prioritizing content cards over background frames so users can tap directly into cards.
 */
export function hitTestOverviewNode<
  T extends { id: string; type: string; x: number; y: number; w: number; h: number; z?: number; deleted?: boolean }
>(nodes: ReadonlyArray<T>, worldX: number, worldY: number): T | null {
  let bestCard: T | null = null;
  let bestCardZ = -Infinity;
  let bestFrame: T | null = null;
  let bestFrameZ = -Infinity;

  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    if (n.deleted || n.type === 'drawing') continue;
    if (worldX < n.x || worldX > n.x + n.w || worldY < n.y || worldY > n.y + n.h) continue;
    const z = typeof n.z === 'number' && Number.isFinite(n.z) ? n.z : (n.type === 'frame' ? 1 : 10);
    if (n.type === 'frame') {
      if (!bestFrame || z > bestFrameZ) {
        bestFrame = n;
        bestFrameZ = z;
      }
    } else if (!bestCard || z > bestCardZ) {
      bestCard = n;
      bestCardZ = z;
    }
  }

  return bestCard || bestFrame;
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

