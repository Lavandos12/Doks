import { describe, it, expect } from 'vitest';
import {
  isElementScrollable,
  shouldCardOwnWheel,
  isPointerOnScrollbar,
  shouldEnableTextareaPointerEvents,
  applyScrollDelta
} from '../../web/src/utils/canvasScroll.js';

describe('v95: Locked & Non-Editing Card Scrolling Engine', () => {
  it('detects vertical and horizontal overflow with sub-pixel tolerance', () => {
    expect(
      isElementScrollable({ scrollHeight: 200, clientHeight: 200, scrollWidth: 300, clientWidth: 300 })
    ).toEqual({ vertical: false, horizontal: false, any: false });

    // Ignore 1px sub-pixel rounding at fractional zoom
    expect(
      isElementScrollable({ scrollHeight: 201, clientHeight: 200, scrollWidth: 300, clientWidth: 300 })
    ).toEqual({ vertical: false, horizontal: false, any: false });

    expect(
      isElementScrollable({ scrollHeight: 420, clientHeight: 200, scrollWidth: 300, clientWidth: 300 })
    ).toEqual({ vertical: true, horizontal: false, any: true });

    expect(
      isElementScrollable({ scrollHeight: 200, clientHeight: 200, scrollWidth: 640, clientWidth: 300 })
    ).toEqual({ vertical: false, horizontal: true, any: true });
  });

  it('routes wheel events to overflowing cards while letting short cards pass wheel to canvas pan', () => {
    const shortCard = { scrollHeight: 140, clientHeight: 140, scrollWidth: 260, clientWidth: 260 };
    expect(shouldCardOwnWheel(shortCard, 0, 120)).toBe(false);

    const tallCard = { scrollHeight: 520, clientHeight: 200, scrollWidth: 260, clientWidth: 260 };
    expect(shouldCardOwnWheel(tallCard, 0, 120)).toBe(true);
    expect(shouldCardOwnWheel(tallCard, 0, -80)).toBe(true);
    // Slight diagonal trackpad drift while reading tall card still scrolls card
    expect(shouldCardOwnWheel(tallCard, 40, 20)).toBe(true);
  });

  it('detects pointer clicks on vertical and horizontal scrollbars accurately across zoom levels', () => {
    // Card at 200% zoom: layout 300x200, rendered screen rect 600x400 at (100, 100)
    const baseMetrics = {
      rectLeft: 100,
      rectTop: 100,
      rectWidth: 600,
      rectHeight: 400,
      offsetWidth: 300,
      offsetHeight: 200,
      clientWidth: 294, // 6px custom webkit scrollbar
      clientHeight: 200,
      scrollHeight: 600,
      scrollWidth: 294
    };

    // Click in middle of text body (screenX = 350 -> localX = 125)
    expect(isPointerOnScrollbar({ ...baseMetrics, clientX: 350, clientY: 250 })).toBe(false);

    // Click on scrollbar thumb near right edge (screenX = 694 -> localX = 297 >= 288)
    expect(isPointerOnScrollbar({ ...baseMetrics, clientX: 694, clientY: 250 })).toBe(true);

    // Non-scrollable card never reports scrollbar hit even on right edge
    expect(
      isPointerOnScrollbar({
        ...baseMetrics,
        scrollHeight: 200,
        clientWidth: 300,
        clientX: 694,
        clientY: 250
      })
    ).toBe(false);

    // Overlay scrollbar (offsetWidth === clientWidth) still gets 12px hit strip on right edge
    expect(
      isPointerOnScrollbar({
        ...baseMetrics,
        clientWidth: 300,
        clientX: 688, // localX = 294 >= 288
        clientY: 250
      })
    ).toBe(true);
  });

  it('enables direct textarea pointer events on locked and non-editing cards in select tool, but disables during draw/pan/drag', () => {
    // Locked card in select mode: MUST allow pointer events so wheel and scrollbar drag work
    expect(
      shouldEnableTextareaPointerEvents({
        isEditing: false,
        isLocked: true,
        isViewer: false,
        activeTool: 'select',
        isSpacePressed: false,
        isDragging: false,
        isResizing: false,
        isPanning: false
      })
    ).toBe(true);

    // Unlocked non-editing card in select mode: MUST allow pointer events for wheel & scrollbar drag
    expect(
      shouldEnableTextareaPointerEvents({
        isEditing: false,
        isLocked: false,
        isViewer: false,
        activeTool: 'select',
        isSpacePressed: false,
        isDragging: false,
        isResizing: false,
        isPanning: false
      })
    ).toBe(true);

    // Drawing / panning / dragging / resizing / viewer: disable direct textarea pointer events
    expect(
      shouldEnableTextareaPointerEvents({
        isEditing: false,
        isLocked: false,
        isViewer: false,
        activeTool: 'draw',
        isSpacePressed: false,
        isDragging: false,
        isResizing: false,
        isPanning: false
      })
    ).toBe(false);

    expect(
      shouldEnableTextareaPointerEvents({
        isEditing: false,
        isLocked: true,
        isViewer: false,
        activeTool: 'select',
        isSpacePressed: true,
        isDragging: false,
        isResizing: false,
        isPanning: false
      })
    ).toBe(false);

    expect(
      shouldEnableTextareaPointerEvents({
        isEditing: false,
        isLocked: true,
        isViewer: true,
        activeTool: 'select',
        isSpacePressed: false,
        isDragging: false,
        isResizing: false,
        isPanning: false
      })
    ).toBe(false);
  });

  it('applies zoom-compensated scroll deltas and clamps to valid scroll range', () => {
    const mockEl = {
      scrollTop: 0,
      scrollLeft: 0,
      scrollHeight: 500,
      clientHeight: 200,
      scrollWidth: 300,
      clientWidth: 300
    } as unknown as HTMLElement;

    // At 200% zoom, 100px screen delta scrolls 50px in card layout coordinates
    expect(applyScrollDelta(mockEl, 0, 100, 2)).toBe(true);
    expect(mockEl.scrollTop).toBe(50);

    // Clamps at maxScroll (500 - 200 = 300)
    expect(applyScrollDelta(mockEl, 0, 1000, 1)).toBe(true);
    expect(mockEl.scrollTop).toBe(300);

    // Further scroll down returns false (already at bottom)
    expect(applyScrollDelta(mockEl, 0, 50, 1)).toBe(false);
    expect(mockEl.scrollTop).toBe(300);

    // Clamps at 0 going up
    expect(applyScrollDelta(mockEl, 0, -900, 1)).toBe(true);
    expect(mockEl.scrollTop).toBe(0);
  });
});
