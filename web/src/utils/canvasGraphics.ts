/**
 * Pure graphics-engine geometry & LOD calculations for canvas selection,
 * zoom-invariant controls, edge hitboxes, and crisp high-DPI compositing.
 */

export interface NodeOverlayLodInput {
  nodeWidth: number;
  nodeHeight: number;
  zoom: number;
  isSelected: boolean;
  selectionCount: number;
  isArrowTool: boolean;
  isLocked: boolean;
  isViewer: boolean;
}

export interface NodeOverlayLod {
  invZoom: number;
  screenWidth: number;
  screenHeight: number;
  showCornerHandles: boolean;
  showHorizontalEdgeHandles: boolean; // n, s
  showVerticalEdgeHandles: boolean; // e, w
  cornerHandleScale: number;
  edgeHandleScale: number;
  showPorts: boolean;
  portOffsetWorld: number;
}

export interface EdgeZoomMetrics {
  invZoom: number;
  hitStrokeWidth: number;
  reconnectHandleRadius: number;
  reconnectHandleStroke: number;
  selectionHaloWidth: number;
}

export function computeInverseZoom(zoom: number): number {
  const safeZoom = Number.isFinite(zoom) ? Math.max(0.01, zoom) : 1;
  return 1 / safeZoom;
}

/**
 * Computes screen-space LOD visibility and scale factors for a node's
 * resize handles and magnetic connector ports so they never collide,
 * smother small cards when zoomed out, or drift off corners when zoomed in.
 */
export function computeNodeOverlayLod(input: NodeOverlayLodInput): NodeOverlayLod {
  const safeZoom = Number.isFinite(input.zoom) ? Math.max(0.01, input.zoom) : 1;
  const invZoom = 1 / safeZoom;
  const screenWidth = Math.max(0, input.nodeWidth) * safeZoom;
  const screenHeight = Math.max(0, input.nodeHeight) * safeZoom;
  const minScreenDim = Math.min(screenWidth, screenHeight);
  const maxScreenDim = Math.max(screenWidth, screenHeight);

  const canSingleEdit =
    input.isSelected &&
    !input.isLocked &&
    !input.isViewer &&
    input.selectionCount === 1;

  // Hide resize handles when card is smaller than 28px on screen so the card stays visible and draggable
  const showCornerHandles = canSingleEdit && minScreenDim >= 28;
  // Show edge bars only when there is clear spacing between the two corner handles
  const showHorizontalEdgeHandles = showCornerHandles && screenWidth >= 54;
  const showVerticalEdgeHandles = showCornerHandles && screenHeight >= 54;

  const compactFactor = minScreenDim < 48 ? 0.8 : 1;
  const cornerHandleScale = invZoom * compactFactor;
  const edgeHandleScale = invZoom;

  // Suppress per-card ports during multi-selection or extreme zoom-out unless arrow tool is explicitly active
  const showPorts =
    !input.isViewer &&
    !(input.isSelected && input.selectionCount > 1) &&
    (input.isArrowTool || maxScreenDim >= 42);

  // Constant 24px screen-space outward gap from node border across all zoom levels
  const portOffsetWorld = 24 * invZoom;

  return {
    invZoom,
    screenWidth,
    screenHeight,
    showCornerHandles,
    showHorizontalEdgeHandles,
    showVerticalEdgeHandles,
    cornerHandleScale,
    edgeHandleScale,
    showPorts,
    portOffsetWorld
  };
}

/**
 * Computes zoom-compensated SVG edge hit-target, glow halo, and reconnect handle geometry
 * so edges remain equally easy to click and reconnect from 10% to 400% zoom.
 */
export function computeEdgeZoomMetrics(zoom: number, baseStrokeWidth = 2): EdgeZoomMetrics {
  const safeZoom = Number.isFinite(zoom) ? Math.max(0.05, zoom) : 1;
  const invZoom = 1 / safeZoom;
  return {
    invZoom,
    hitStrokeWidth: Math.max(12, Math.min(80, 20 * invZoom)),
    reconnectHandleRadius: Math.max(2.5, Math.min(28, 6 * invZoom)),
    reconnectHandleStroke: Math.max(0.75, Math.min(10, 2 * invZoom)),
    selectionHaloWidth: baseStrokeWidth + Math.max(3, Math.min(20, 7 * invZoom))
  };
}

/**
 * Normalizes WheelEvent deltas across DOM_DELTA_PIXEL (0), DOM_DELTA_LINE (1), and DOM_DELTA_PAGE (2).
 */
export function normalizeWheelDelta(delta: number, deltaMode: number): number {
  if (!Number.isFinite(delta)) return 0;
  if (deltaMode === 1) return delta * 16;
  if (deltaMode === 2) return delta * 320;
  return delta;
}

/**
 * Determines whether `.board-transform-layer` should stay GPU-promoted (`will-change: transform`).
 * Keeping `will-change: transform` active while settled above 105% zoom causes Blink/WebKit
 * to upscale a 1x cached texture bitmap (blurry text, borders, and SVG arrows).
 * Dropping promotion when settled at >105% zoom triggers crisp native vector re-rasterization.
 */
export function shouldPromoteTransformLayer(
  zoom: number,
  isViewportAnimating: boolean,
  isDragging: boolean,
  isResizing: boolean
): boolean {
  if (zoom > 1.05) return false;
  return isViewportAnimating || isDragging || isResizing || zoom <= 1.05;
}

/**
 * Computes screen-consistent snapping threshold in world coordinates during node resizing.
 */
export function computeResizeSnapThreshold(zoom: number): number {
  const safeZoom = Number.isFinite(zoom) ? Math.max(0.01, zoom) : 1;
  return Math.min(24, Math.max(2, 5 / safeZoom));
}

/**
 * Converts window client coordinates into container-local coordinates for accurate pinch anchoring.
 */
export function computePinchAnchor(
  clientX: number,
  clientY: number,
  containerRect: { left: number; top: number }
): { x: number; y: number } {
  return {
    x: clientX - containerRect.left,
    y: clientY - containerRect.top
  };
}
