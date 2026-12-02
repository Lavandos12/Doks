import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  computeInverseZoom,
  computeNodeOverlayLod,
  computeEdgeZoomMetrics,
  normalizeWheelDelta,
  shouldPromoteTransformLayer,
  computeCrispTransform,
  computeCanvasTextRendering,
  computeResizeSnapThreshold,
  computePinchAnchor
} from '../../web/src/utils/canvasGraphics.js';

describe('v94 Graphics Engine: Selection Geometry, Zoom LOD & High-DPI Compositing', () => {
  it('computes safe inverse zoom across extreme zoom bounds', () => {
    expect(computeInverseZoom(1)).toBe(1);
    expect(computeInverseZoom(4)).toBeCloseTo(0.25, 5);
    expect(computeInverseZoom(0.1)).toBeCloseTo(10, 5);
    expect(computeInverseZoom(0)).toBe(100);
    expect(computeInverseZoom(Number.NaN)).toBe(1);
  });

  it('hides smothering resize handles and ports on tiny cards at 11% zoom', () => {
    const lod = computeNodeOverlayLod({
      nodeWidth: 200,
      nodeHeight: 130,
      zoom: 0.11,
      isSelected: true,
      selectionCount: 1,
      isArrowTool: false,
      isLocked: false,
      isViewer: false
    });
    expect(lod.screenWidth).toBeCloseTo(22, 1);
    expect(lod.screenHeight).toBeCloseTo(14.3, 1);
    expect(lod.showCornerHandles).toBe(false);
    expect(lod.showHorizontalEdgeHandles).toBe(false);
    expect(lod.showVerticalEdgeHandles).toBe(false);
    expect(lod.showPorts).toBe(false);
  });

  it('keeps constant 24px screen-space port clearance at 400% and 100% zoom', () => {
    const lod400 = computeNodeOverlayLod({
      nodeWidth: 200,
      nodeHeight: 130,
      zoom: 4.0,
      isSelected: true,
      selectionCount: 1,
      isArrowTool: false,
      isLocked: false,
      isViewer: false
    });
    expect(lod400.showCornerHandles).toBe(true);
    expect(lod400.showHorizontalEdgeHandles).toBe(true);
    expect(lod400.showVerticalEdgeHandles).toBe(true);
    expect(lod400.portOffsetWorld * 4.0).toBeCloseTo(24, 5);
    expect(lod400.cornerHandleScale * 4.0).toBeCloseTo(1, 5);

    const lod100 = computeNodeOverlayLod({
      nodeWidth: 200,
      nodeHeight: 130,
      zoom: 1.0,
      isSelected: true,
      selectionCount: 1,
      isArrowTool: false,
      isLocked: false,
      isViewer: false
    });
    expect(lod100.portOffsetWorld * 1.0).toBeCloseTo(24, 5);
  });

  it('suppresses per-node resize handles and ports during multi-selection to avoid clutter', () => {
    const lod = computeNodeOverlayLod({
      nodeWidth: 200,
      nodeHeight: 130,
      zoom: 1.0,
      isSelected: true,
      selectionCount: 3,
      isArrowTool: false,
      isLocked: false,
      isViewer: false
    });
    expect(lod.showCornerHandles).toBe(false);
    expect(lod.showPorts).toBe(false);
  });

  it('keeps edge hit targets and reconnect handles screen-space proportional across zoom levels', () => {
    const high = computeEdgeZoomMetrics(4.0, 2);
    expect(high.reconnectHandleRadius * 4.0).toBeCloseTo(10, 2); // clamped min 2.5 world -> 10px screen
    expect(high.hitStrokeWidth).toBe(12); // tight hit target when zoomed in

    const low = computeEdgeZoomMetrics(0.25, 2);
    expect(low.hitStrokeWidth).toBe(80); // 20px screen hit target at 25% zoom
    expect(low.reconnectHandleRadius * 0.25).toBeCloseTo(6, 2); // 12px screen diameter
  });

  it('drops GPU layer promotion whenever scaled away from 1:1 (both zoom-in and zoom-out) for crisp text rasterization', () => {
    // Zoomed in: must drop promotion so 1x GPU texture is not upscaled blurrily
    expect(shouldPromoteTransformLayer(4.0, false, false, false)).toBe(false);
    expect(shouldPromoteTransformLayer(2.0, true, false, false)).toBe(false);
    expect(shouldPromoteTransformLayer(1.25, false, true, false)).toBe(false);

    // Zoomed out: must drop promotion so 1x GPU texture is not bilinearly downsampled into jagged letters
    expect(shouldPromoteTransformLayer(0.5, false, false, false)).toBe(false);
    expect(shouldPromoteTransformLayer(0.45, true, false, false)).toBe(false);
    expect(shouldPromoteTransformLayer(0.75, false, false, false, true)).toBe(false);

    // Near 1:1 scale: promote only during active pan/drag/resize/animation, drop when settled
    expect(shouldPromoteTransformLayer(1.0, false, false, false)).toBe(false);
    expect(shouldPromoteTransformLayer(1.0, true, false, false)).toBe(true);
    expect(shouldPromoteTransformLayer(1.0, false, true, false)).toBe(true);
    expect(shouldPromoteTransformLayer(1.0, false, false, false, true)).toBe(true);
  });

  it('snaps settled transforms to device pixels and uses geometricPrecision text rendering when scaled', () => {
    expect(computeCrispTransform(392.32, 260.56, 0.512, true, 1)).toBe('translate(392px, 261px) scale(0.512)');
    expect(computeCrispTransform(392.32, 260.56, 0.512, true, 2)).toBe('translate(392.5px, 260.5px) scale(0.512)');
    expect(computeCrispTransform(392.32, 260.56, 0.512, false, 1)).toBe('translate(392.32px, 260.56px) scale(0.512)');

    expect(computeCanvasTextRendering(0.5)).toBe('geometricPrecision');
    expect(computeCanvasTextRendering(0.35)).toBe('geometricPrecision');
    expect(computeCanvasTextRendering(1.5)).toBe('geometricPrecision');
    expect(computeCanvasTextRendering(1.0)).toBe('auto');
  });

  it('normalizes wheel deltas across pixel, line, and page modes and offsets pinch anchor', () => {
    expect(normalizeWheelDelta(100, 0)).toBe(100);
    expect(normalizeWheelDelta(3, 1)).toBe(48);
    expect(normalizeWheelDelta(1, 2)).toBe(320);
    expect(computePinchAnchor(250, 320, { left: 50, top: 20 })).toEqual({ x: 200, y: 300 });
    expect(computeResizeSnapThreshold(0.25)).toBe(20);
    expect(computeResizeSnapThreshold(4.0)).toBe(2);
  });

  it('verifies CSS removes transform transition lag on resize handles and magnetic ports and inherits text-rendering into controls', () => {
    const cssSrc = fs.readFileSync(path.join(process.cwd(), 'web/src/style.css'), 'utf8');
    const handleBlock = cssSrc.match(/\.resize-handle\s*\{([^}]+)\}/)?.[1] || '';
    const portBlock = cssSrc.match(/\.magnetic-port\s*\{([^}]+)\}/)?.[1] || '';
    expect(handleBlock).not.toContain('transition: transform');
    expect(portBlock).not.toContain('transform 0.15s');
    expect(cssSrc).toContain('.board-transform-layer input');
    expect(cssSrc).toContain('text-rendering: inherit;');
  });
});
