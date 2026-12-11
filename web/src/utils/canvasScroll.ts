/**
 * Pure scrollability, scrollbar hit-testing, and wheel/touch routing helpers
 * for infinite-canvas cards (stickies, shapes, text, notes, documents, widgets).
 */

export interface ScrollMetrics {
  scrollHeight: number;
  clientHeight: number;
  scrollWidth: number;
  clientWidth: number;
}

export interface ScrollableAxes {
  vertical: boolean;
  horizontal: boolean;
  any: boolean;
}

export interface ScrollbarHitMetrics extends ScrollMetrics {
  clientX: number;
  clientY: number;
  rectLeft: number;
  rectTop: number;
  rectWidth: number;
  rectHeight: number;
  offsetWidth: number;
  offsetHeight: number;
}

export interface TextareaPointerPolicyInput {
  isEditing: boolean;
  isLocked: boolean;
  isViewer: boolean;
  activeTool: string;
  isSpacePressed: boolean;
  isDragging: boolean;
  isResizing: boolean;
  isPanning: boolean;
}

export const SCROLLABLE_CARD_SELECTOR = [
  '.scrollable-card-content',
  '.note-card-content-view',
  '.node-doc-page-container',
  '.node-file-reader-body',
  '.excel-grid-scroll-area',
  '.node-table-wrapper',
  '.code-textarea-editor',
  '.node-inline-textarea',
  '.shape-inline-textarea'
].join(', ');

/**
 * Determines whether a container has meaningful scrollable overflow (> 1px tolerance
 * to ignore fractional sub-pixel rounding at arbitrary canvas zoom levels).
 */
export function isElementScrollable(metrics: ScrollMetrics): ScrollableAxes {
  const vertical = metrics.scrollHeight > metrics.clientHeight + 1;
  const horizontal = metrics.scrollWidth > metrics.clientWidth + 1;
  return {
    vertical,
    horizontal,
    any: vertical || horizontal
  };
}

/**
 * Checks whether a wheel gesture along (deltaX, deltaY) should be owned by a
 * scrollable card rather than panning the infinite canvas.
 */
export function shouldCardOwnWheel(metrics: ScrollMetrics, deltaX: number, deltaY: number): boolean {
  const axes = isElementScrollable(metrics);
  if (!axes.any) return false;
  if (Math.abs(deltaY) >= Math.abs(deltaX)) {
    return axes.vertical || (Math.abs(deltaX) > 0 && axes.horizontal);
  }
  return axes.horizontal || (Math.abs(deltaY) > 0 && axes.vertical);
}

/**
 * Zoom-invariant hit test for whether a pointer click landed on an element's
 * vertical or horizontal scrollbar gutter/thumb.
 * Accounts for CSS transform scale (rectWidth / offsetWidth) and thin/overlay scrollbars.
 */
export function isPointerOnScrollbar(m: ScrollbarHitMetrics): boolean {
  const axes = isElementScrollable(m);
  if (!axes.any) return false;

  const scaleX = m.rectWidth > 0 && m.offsetWidth > 0 ? m.rectWidth / m.offsetWidth : 1;
  const scaleY = m.rectHeight > 0 && m.offsetHeight > 0 ? m.rectHeight / m.offsetHeight : 1;
  const localX = (m.clientX - m.rectLeft) / scaleX;
  const localY = (m.clientY - m.rectTop) / scaleY;

  if (axes.vertical) {
    const nativeBarW = Math.max(0, m.offsetWidth - m.clientWidth);
    // Guarantee at least a 12px world-space hit strip for overlay or custom thin scrollbars
    const hitBarW = Math.max(nativeBarW, 12);
    if (localX >= m.offsetWidth - hitBarW && localX <= m.offsetWidth + 2) {
      return true;
    }
  }

  if (axes.horizontal) {
    const nativeBarH = Math.max(0, m.offsetHeight - m.clientHeight);
    const hitBarH = Math.max(nativeBarH, 12);
    if (localY >= m.offsetHeight - hitBarH && localY <= m.offsetHeight + 2) {
      return true;
    }
  }

  return false;
}

/**
 * Determines whether an inline card textarea (sticky, shape, text) should accept
 * direct pointer events so users can wheel-scroll and drag scrollbars even when
 * the card is locked or not in active text-editing mode.
 */
export function shouldEnableTextareaPointerEvents(input: TextareaPointerPolicyInput): boolean {
  if (input.isEditing) return true;
  if (input.isSpacePressed || input.isDragging || input.isResizing || input.isPanning) {
    return false;
  }
  if (input.isViewer) {
    // Viewer mode CSS blocks pointer events on inputs/textareas to avoid mobile keyboards;
    // wheel and touch scrolling are handled via board-node-box delegation.
    return false;
  }
  // In select mode (including locked cards), keep pointer events enabled so mouse wheel
  // and native scrollbar dragging work immediately without entering edit mode.
  return input.activeTool === 'select';
}

/**
 * Resolves the nearest overflowing scrollable element for an event target inside a canvas card.
 * Supports direct hits inside scrollable elements AND fallback lookup inside the enclosing
 * `.board-node-box` (for example when hovering over `.document-click-shield`, card padding,
 * or read-only viewer cards whose inner textarea has pointer-events: none).
 */
export function findScrollableCardElement(
  target: HTMLElement | null,
  boundary: HTMLElement | null
): HTMLElement | null {
  if (!target) return null;

  // 1. Walk up directly from target to see if we are inside a scrollable card container
  let cur: HTMLElement | null = target;
  while (cur && cur !== boundary) {
    if (cur.matches && cur.matches(SCROLLABLE_CARD_SELECTOR)) {
      if (isElementScrollable(cur).any) {
        return cur;
      }
    }
    cur = cur.parentElement;
  }

  // 2. Fallback: if event hit an overlay shield or padding inside a `.board-node-box`,
  // check whether that card owns an overflowing scrollable body.
  const nodeBox = target.closest?.('.board-node-box') as HTMLElement | null;
  if (!nodeBox || (boundary && !boundary.contains(nodeBox))) {
    return null;
  }

  // Never intercept pointer/wheel on interactive chrome outside the body (ports, handles)
  if (target.closest?.('.magnetic-port, .resize-handle, .node-resize-handles-layer')) {
    return null;
  }

  const candidates = nodeBox.querySelectorAll<HTMLElement>(SCROLLABLE_CARD_SELECTOR);
  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    if (isElementScrollable(candidate).any) {
      return candidate;
    }
  }

  return null;
}

/**
 * Programmatically scrolls a card element by screen-space deltas converted to
 * card layout coordinates using the current canvas zoom.
 */
export function applyScrollDelta(
  el: HTMLElement,
  screenDeltaX: number,
  screenDeltaY: number,
  zoom: number
): boolean {
  const safeZoom = Math.max(0.05, zoom || 1);
  const axes = isElementScrollable(el);
  if (!axes.any) return false;

  const prevTop = el.scrollTop;
  const prevLeft = el.scrollLeft;

  if (axes.vertical && screenDeltaY !== 0) {
    const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
    el.scrollTop = Math.max(0, Math.min(maxTop, el.scrollTop + screenDeltaY / safeZoom));
  }

  if (axes.horizontal && screenDeltaX !== 0) {
    const maxLeft = Math.max(0, el.scrollWidth - el.clientWidth);
    el.scrollLeft = Math.max(0, Math.min(maxLeft, el.scrollLeft + screenDeltaX / safeZoom));
  }

  return el.scrollTop !== prevTop || el.scrollLeft !== prevLeft;
}

export interface DocumentBodyMouseDownPolicyInput {
  isOnScrollbar: boolean;
  isInteractiveTarget: boolean;
  isAltKey?: boolean;
}

/**
 * Decides whether a mousedown inside a scrollable document/note card body
 * (.md notes, markdown/docx/txt/code files) should stop propagation instead
 * of bubbling up to initiate board card selection and dragging.
 *
 * Returns true ONLY when the user interacts with a scrollbar thumb, clicks an
 * interactive element (links, checkboxes, buttons, inputs), or holds Alt to
 * highlight/select text. Normal left-click/drag bubbles so the card moves smoothly.
 */
export function shouldDocumentBodyStopMouseDown(input: DocumentBodyMouseDownPolicyInput): boolean {
  if (input.isOnScrollbar) return true;
  if (input.isInteractiveTarget) return true;
  if (input.isAltKey) return true;
  return false;
}

const INTERACTIVE_DOC_TARGET_SELECTOR =
  'a, button, input, textarea, select, option, label, summary, [contenteditable="true"]';

/**
 * Checks whether an event target inside a rendered document/markdown card is an
 * interactive control that should receive normal clicks instead of dragging the card.
 */
export function isInteractiveDocumentTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as HTMLElement).closest !== 'function') return false;
  return Boolean((target as HTMLElement).closest(INTERACTIVE_DOC_TARGET_SELECTOR));
}

/**
 * Shared onMouseDown handler for scrollable document/note card bodies.
 * Lets normal left-click drags bubble to the parent board node so `.md`, `.txt`,
 * `.docx`, `.code`, and note cards move seamlessly from anywhere on the card.
 */
export function handleScrollableDocBodyMouseDown(e: MouseEvent): void {
  if (e.button !== 0) return;
  const container = e.currentTarget as HTMLElement | null;
  let onScrollbar = false;
  if (container && typeof container.getBoundingClientRect === 'function') {
    const rect = container.getBoundingClientRect();
    onScrollbar = isPointerOnScrollbar({
      clientX: e.clientX,
      clientY: e.clientY,
      rectLeft: rect.left,
      rectTop: rect.top,
      rectWidth: rect.width,
      rectHeight: rect.height,
      offsetWidth: container.offsetWidth,
      offsetHeight: container.offsetHeight,
      clientWidth: container.clientWidth,
      clientHeight: container.clientHeight,
      scrollHeight: container.scrollHeight,
      scrollWidth: container.scrollWidth
    });
  }

  const stop = shouldDocumentBodyStopMouseDown({
    isOnScrollbar: onScrollbar,
    isInteractiveTarget: isInteractiveDocumentTarget(e.target),
    isAltKey: Boolean(e.altKey)
  });

  if (stop) {
    e.stopPropagation();
  } else {
    e.preventDefault();
  }
}

