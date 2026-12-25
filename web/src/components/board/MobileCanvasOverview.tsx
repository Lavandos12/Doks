import { h, FunctionComponent } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { computeContinuousGrid } from '../../utils/canvasGrid.js';
import {
  getPortCoordinates,
  getEdgeEndpointAngles,
  type PortSide
} from '../../utils/connectorGeometry.js';
import {
  computeMobileOverviewCanvasSize,
  releaseCanvasMemory
} from '../../utils/mobileMemory.js';

export interface OverviewNodeItem {
  id: string;
  type: string;
  x: number;
  y: number;
  w: number;
  h: number;
  z?: number;
  text?: string;
  description?: string;
  color?: string;
  fileName?: string;
  fontSize?: number;
  shapeVariant?: string;
  svgPath?: string;
  points?: Array<{ x: number; y: number }>;
  strokeWidth?: number;
  opacity?: number;
  deleted?: boolean;
}

export interface OverviewEdgeItem {
  id: string;
  from: string;
  to: string;
  fromSide?: PortSide;
  toSide?: PortSide;
  color?: string;
  curveType?: 'bezier' | 'orthogonal' | 'straight';
  style?: 'solid' | 'dashed' | 'dotted' | 'animated';
  thickness?: number;
  direction?: 'forward' | 'both' | 'none';
  label?: string;
  deleted?: boolean;
}

interface ViewportRefLike {
  current: { x: number; y: number; zoom: number };
}

interface MobileCanvasOverviewProps {
  nodes: OverviewNodeItem[];
  edges: OverviewEdgeItem[];
  viewportRef: ViewportRefLike;
  containerSize: { width: number; height: number };
  gridType: 'dots' | 'lines' | 'none';
  canvasColors: Record<string, string>;
  redrawRef: { current: (() => void) | null };
  onDraw?: () => void;
}

function resolveColor(raw: string | undefined, palette: Record<string, string>): string {
  if (!raw || raw === 'default') return palette.default || '#d97706';
  if (palette[raw]) return palette[raw];
  if (raw.startsWith('#') || raw.startsWith('rgb')) return raw;
  return palette.default || '#d97706';
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
  } else if (clean.length >= 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
  }
  return `rgba(99, 102, 241, ${alpha})`;
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function getTypeBadge(node: OverviewNodeItem): string | null {
  const fn = (node.fileName || '').toLowerCase();
  if (node.type === 'image' || (fn.match(/\.(png|jpe?g|gif|webp)$/) && node.type !== 'note')) return 'IMG';
  if (fn.endsWith('.pdf')) return 'PDF';
  if (node.type === 'file') {
    const dot = fn.lastIndexOf('.');
    return dot !== -1 ? fn.slice(dot + 1, dot + 6).toUpperCase() : 'FILE';
  }
  if (node.type === 'note') return 'NOTE';
  if (node.type === 'checklist') return 'LIST';
  if (node.type === 'table') return 'TABLE';
  if (node.type === 'kanban') return 'BOARD';
  if (node.type === 'code') return 'CODE';
  if (node.type === 'chart') return 'CHART';
  return null;
}

function drawOverviewCardLabel(
  ctx: CanvasRenderingContext2D,
  rawLabel: string,
  x: number,
  y: number,
  w: number,
  h: number,
  zoom: number,
  isTitle: boolean,
  color: string
): void {
  const text = rawLabel.trim();
  if (!text || w < 22 || h < 12) return;
  const fontSize = Math.max(7, Math.min(isTitle ? 12 : 11, Math.round(h * (isTitle ? 0.24 : 0.34))));
  if (fontSize < 7 && zoom < 0.08) return;

  ctx.save();
  ctx.beginPath();
  ctx.rect(x + 3, y + 2, Math.max(0, w - 6), Math.max(0, h - 4));
  ctx.clip();
  ctx.fillStyle = color;
  ctx.font = `${isTitle ? '600 ' : '500 '}${fontSize}px -apple-system, BlinkMacSystemFont, sans-serif`;
  ctx.textBaseline = 'top';

  const padX = Math.max(4, Math.min(8, w * 0.06));
  const padY = Math.max(3, Math.min(7, h * 0.08));
  const maxWidth = Math.max(8, w - padX * 2);
  const lines = text.split('\n');
  let curY = y + padY;
  const lineH = fontSize * 1.25;
  const maxLines = Math.min(4, Math.max(1, Math.floor((h - padY * 2) / lineH)));

  let drawn = 0;
  for (let i = 0; i < lines.length && drawn < maxLines; i++) {
    let line = lines[i].trim();
    if (!line) {
      curY += lineH * 0.6;
      continue;
    }
    // Truncate long lines cheaply so we never call slow per-char measurement on huge notes
    if (line.length > 48) line = line.slice(0, 47) + '…';
    while (line.length > 4 && ctx.measureText(line).width > maxWidth) {
      line = line.slice(0, -2) + '…';
    }
    ctx.fillText(line, x + padX, curY);
    curY += lineH;
    drawn++;
  }
  ctx.restore();
}

function drawEdgeCurve(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  s1: PortSide,
  x2: number,
  y2: number,
  s2: PortSide,
  curveType: 'bezier' | 'orthogonal' | 'straight'
): void {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  if (curveType === 'straight') {
    ctx.lineTo(x2, y2);
    return;
  }
  if (curveType === 'orthogonal') {
    const mx = (x1 + x2) * 0.5;
    const my = (y1 + y2) * 0.5;
    if (s1 === 'left' || s1 === 'right') {
      ctx.lineTo(mx, y1);
      ctx.lineTo(mx, y2);
    } else {
      ctx.lineTo(x1, my);
      ctx.lineTo(x2, my);
    }
    ctx.lineTo(x2, y2);
    return;
  }
  const dist = Math.hypot(x2 - x1, y2 - y1);
  const offset = Math.min(Math.max(dist * 0.4, 8), 80);
  const dir = (s: PortSide) =>
    s === 'top' ? { dx: 0, dy: -1 } : s === 'right' ? { dx: 1, dy: 0 } : s === 'bottom' ? { dx: 0, dy: 1 } : { dx: -1, dy: 0 };
  const d1 = dir(s1);
  const d2 = dir(s2);
  ctx.bezierCurveTo(
    x1 + d1.dx * offset,
    y1 + d1.dy * offset,
    x2 + d2.dx * offset,
    y2 + d2.dy * offset,
    x2,
    y2
  );
}

function drawArrowHead(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angleDeg: number,
  size: number,
  color: string
): void {
  const rad = (angleDeg * Math.PI) / 180;
  const wing = size * 0.52;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rad);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(-size, -wing);
  ctx.lineTo(-size, wing);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/**
 * Single screen-space 2D HTML5 <canvas> renderer for iOS / constrained mobile overview (< 35% zoom).
 *
 * Guarantees constant ~4-8 MB GPU memory regardless of whether the board has 50 or 5,000 cards,
 * giant frames, 4K screenshots, or 100,000px world bounds — completely preventing iOS WebKit
 * GPUProcess / CoreAnimation Jetsam kills during zoomed-out navigation.
 */
export const MobileCanvasOverview: FunctionComponent<MobileCanvasOverviewProps> = ({
  nodes,
  edges,
  viewportRef,
  containerSize,
  gridType,
  canvasColors,
  redrawRef,
  onDraw
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const nodesRef = useRef(nodes);
  const edgesRef = useRef(edges);
  const gridTypeRef = useRef(gridType);
  const colorsRef = useRef(canvasColors);
  const sizeRef = useRef(containerSize);
  const rafRef = useRef<number | null>(null);

  nodesRef.current = nodes;
  edgesRef.current = edges;
  gridTypeRef.current = gridType;
  colorsRef.current = canvasColors;
  sizeRef.current = containerSize;

  useEffect(() => {
    const paint = () => {
      rafRef.current = null;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const { width: cssW, height: cssH } = sizeRef.current;
      if (cssW <= 0 || cssH <= 0) return;

      const rawDpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
      const backing = computeMobileOverviewCanvasSize(cssW, cssH, rawDpr);
      if (canvas.width !== backing.width || canvas.height !== backing.height) {
        canvas.width = backing.width;
        canvas.height = backing.height;
      }

      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) return;

      ctx.setTransform(backing.dpr, 0, 0, backing.dpr, 0, 0);

      // 1. Background fill
      ctx.fillStyle = '#090a0f';
      ctx.fillRect(0, 0, cssW, cssH);

      const vp = viewportRef.current;
      const zoom = vp.zoom > 0 ? vp.zoom : 0.1;
      const panX = vp.x;
      const panY = vp.y;

      // 2. Grid drawn straight to canvas (zero extra DOM/SVG layers)
      const gType = gridTypeRef.current;
      if (gType !== 'none') {
        const grid = computeContinuousGrid(zoom, panX, panY);
        const step = Math.max(12, grid.coarseStep);
        const ox = ((grid.coarseOffsetX % step) + step) % step;
        const oy = ((grid.coarseOffsetY % step) + step) % step;
        if (gType === 'lines') {
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          for (let gx = ox; gx < cssW; gx += step) {
            const px = Math.round(gx) + 0.5;
            ctx.moveTo(px, 0);
            ctx.lineTo(px, cssH);
          }
          for (let gy = oy; gy < cssH; gy += step) {
            const py = Math.round(gy) + 0.5;
            ctx.moveTo(0, py);
            ctx.lineTo(cssW, py);
          }
          ctx.stroke();
        } else if (gType === 'dots') {
          ctx.fillStyle = 'rgba(255, 255, 255, 0.18)';
          for (let gx = ox; gx < cssW; gx += step) {
            for (let gy = oy; gy < cssH; gy += step) {
              ctx.fillRect(gx - 0.75, gy - 0.75, 1.5, 1.5);
            }
          }
        }
      }

      const activeNodes = nodesRef.current;
      const palette = colorsRef.current;
      const worldLeft = -panX / zoom;
      const worldTop = -panY / zoom;
      const worldRight = worldLeft + cssW / zoom;
      const worldBottom = worldTop + cssH / zoom;

      const nodeMap = new Map<string, OverviewNodeItem>();
      const frames: OverviewNodeItem[] = [];
      const cards: OverviewNodeItem[] = [];
      const drawings: OverviewNodeItem[] = [];

      for (let i = 0; i < activeNodes.length; i++) {
        const n = activeNodes[i];
        if (n.deleted) continue;
        nodeMap.set(n.id, n);
        if (n.type === 'drawing') {
          drawings.push(n);
        } else if (n.type === 'frame') {
          frames.push(n);
        } else {
          cards.push(n);
        }
      }

      frames.sort((a, b) => (a.z ?? 1) - (b.z ?? 1));
      cards.sort((a, b) => (a.z ?? 10) - (b.z ?? 10));

      // 3. Frames (behind edges and cards)
      for (let i = 0; i < frames.length; i++) {
        const f = frames[i];
        if (f.x + f.w < worldLeft || f.x > worldRight || f.y + f.h < worldTop || f.y > worldBottom) continue;
        const sx = f.x * zoom + panX;
        const sy = f.y * zoom + panY;
        const sw = Math.max(2, f.w * zoom);
        const sh = Math.max(2, f.h * zoom);

        ctx.save();
        roundRectPath(ctx, sx, sy, sw, sh, Math.min(8, sw * 0.08));
        ctx.fillStyle = 'rgba(26, 29, 37, 0.36)';
        ctx.fill();
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();

        if (f.text && sw >= 36 && sh >= 18) {
          drawOverviewCardLabel(ctx, f.text, sx, sy, sw, Math.min(24, sh), zoom, true, 'rgba(226, 232, 240, 0.85)');
        }
      }

      // 4. Edges (drawn strictly in screen space on the same 6MB canvas!)
      const activeEdges = edgesRef.current;
      for (let i = 0; i < activeEdges.length; i++) {
        const edge = activeEdges[i];
        if (!edge || edge.deleted || !edge.from || !edge.to || edge.from === edge.to) continue;
        const fromNode = nodeMap.get(edge.from);
        const toNode = nodeMap.get(edge.to);
        if (!fromNode || !toNode) continue;

        const s1: PortSide = edge.fromSide || 'right';
        const s2: PortSide = edge.toSide || 'left';
        const p1w = getPortCoordinates(
          { id: fromNode.id, x: fromNode.x, y: fromNode.y, width: fromNode.w, height: fromNode.h },
          s1
        );
        const p2w = getPortCoordinates(
          { id: toNode.id, x: toNode.x, y: toNode.y, width: toNode.w, height: toNode.h },
          s2
        );
        const x1 = p1w.x * zoom + panX;
        const y1 = p1w.y * zoom + panY;
        const x2 = p2w.x * zoom + panX;
        const y2 = p2w.y * zoom + panY;

        const pad = 60;
        if (
          Math.max(x1, x2) < -pad ||
          Math.min(x1, x2) > cssW + pad ||
          Math.max(y1, y2) < -pad ||
          Math.min(y1, y2) > cssH + pad
        ) {
          continue;
        }

        const edgeColor = edge.color || '#818cf8';
        ctx.save();
        ctx.strokeStyle = edgeColor;
        ctx.lineWidth = Math.max(1, Math.min(2.5, (edge.thickness || 2) * Math.max(0.55, zoom * 2)));
        if (edge.style === 'dashed') ctx.setLineDash([5, 4]);
        else if (edge.style === 'dotted') ctx.setLineDash([2, 3]);
        drawEdgeCurve(ctx, x1, y1, s1, x2, y2, s2, edge.curveType || 'bezier');
        ctx.stroke();
        ctx.restore();

        const dir = edge.direction || 'forward';
        if (Math.hypot(x2 - x1, y2 - y1) >= 16) {
          const { startAngle, endAngle } = getEdgeEndpointAngles(x1, y1, s1, x2, y2, s2, edge.curveType || 'bezier');
          const arrowSize = Math.max(5, Math.min(9, 6 + zoom * 10));
          if (dir === 'forward' || dir === 'both') {
            drawArrowHead(ctx, x2, y2, endAngle, arrowSize, edgeColor);
          }
          if (dir === 'both') {
            drawArrowHead(ctx, x1, y1, startAngle, arrowSize, edgeColor);
          }
        }
      }

      // 5. Cards (sticky, note, file, pdf, image, shape, widgets, text)
      for (let i = 0; i < cards.length; i++) {
        const n = cards[i];
        if (n.x + n.w < worldLeft || n.x > worldRight || n.y + n.h < worldTop || n.y > worldBottom) continue;
        const sx = n.x * zoom + panX;
        const sy = n.y * zoom + panY;
        const sw = Math.max(2, n.w * zoom);
        const sh = Math.max(2, n.h * zoom);

        const accent = resolveColor(n.color, palette);

        if (n.type === 'text') {
          const textColor =
            !n.color || n.color === 'default'
              ? '#f1f5f9'
              : n.color === '6'
              ? '#94a3b8'
              : accent;
          drawOverviewCardLabel(ctx, n.text || '', sx, sy, sw, sh, zoom, false, textColor);
          continue;
        }

        const isSticky = n.type === 'sticky';
        const isImage = n.type === 'image' || Boolean((n.fileName || '').match(/\.(png|jpe?g|gif|webp)$/i));
        const isWidget =
          n.type === 'table' || n.type === 'kanban' || n.type === 'chart' || n.type === 'checklist';

        ctx.save();
        if (n.type === 'shape' && n.shapeVariant === 'diamond') {
          ctx.beginPath();
          ctx.moveTo(sx + sw * 0.5, sy);
          ctx.lineTo(sx + sw, sy + sh * 0.5);
          ctx.lineTo(sx + sw * 0.5, sy + sh);
          ctx.lineTo(sx, sy + sh * 0.5);
          ctx.closePath();
        } else if (n.type === 'shape' && (n.shapeVariant === 'circle' || n.shapeVariant === 'pill')) {
          roundRectPath(ctx, sx, sy, sw, sh, Math.min(sw, sh) * 0.5);
        } else {
          roundRectPath(ctx, sx, sy, sw, sh, Math.max(2, Math.min(8, sw * 0.08)));
        }

        if (isSticky) {
          ctx.fillStyle = hexToRgba(accent, 0.24);
          ctx.strokeStyle = hexToRgba(accent, 0.72);
        } else if (isImage) {
          ctx.fillStyle = 'rgba(24, 28, 42, 0.9)';
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
        } else if (isWidget) {
          ctx.fillStyle = 'rgba(18, 21, 32, 0.92)';
          ctx.strokeStyle = hexToRgba(accent, 0.55);
        } else if (n.type === 'file') {
          ctx.fillStyle = 'rgba(20, 22, 32, 0.94)';
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
        } else if (n.type === 'note') {
          ctx.fillStyle = 'rgba(20, 23, 34, 0.94)';
          ctx.strokeStyle = hexToRgba(accent, 0.65);
        } else {
          ctx.fillStyle = 'rgba(22, 26, 38, 0.9)';
          ctx.strokeStyle = hexToRgba(accent, 0.68);
        }

        ctx.fill();
        ctx.lineWidth = sw >= 10 ? 1 : 0.6;
        ctx.stroke();

        // Compact type badge & skeleton preview bars so large boards remain readable at 5-25%
        if (sw >= 26 && sh >= 18) {
          const badge = getTypeBadge(n);
          const headerOffset = badge && sh >= 28 ? 14 : 0;
          if (badge && sh >= 28) {
            ctx.fillStyle = 'rgba(255, 255, 255, 0.05)';
            ctx.fillRect(sx + 1, sy + 1, Math.max(0, sw - 2), headerOffset);
            ctx.fillStyle = badge === 'PDF' ? '#fca5a5' : badge === 'IMG' ? '#7dd3fc' : '#a5b4fc';
            ctx.font = '600 7px -apple-system, BlinkMacSystemFont, sans-serif';
            ctx.textBaseline = 'middle';
            ctx.fillText(badge, sx + 5, sy + headerOffset * 0.5 + 1);
          }

          const rawTitle = n.fileName || (n.type === 'checklist' ? '' : n.text) || '';
          const headerText =
            n.type === 'checklist'
              ? n.fileName || 'Checklist'
              : rawTitle;
          let contentTop = sy + headerOffset;
          if (headerText) {
            const firstLine = headerText.split('\n')[0] || '';
            const usedTitleH =
              n.type === 'checklist' || n.type === 'kanban' || n.type === 'note'
                ? Math.min(20, Math.max(12, sh - headerOffset))
                : Math.max(12, sh - headerOffset);
            drawOverviewCardLabel(
              ctx,
              n.type === 'checklist' || n.type === 'kanban' || n.type === 'note' ? firstLine : headerText,
              sx,
              contentTop,
              sw,
              usedTitleH,
              zoom,
              true,
              '#e2e8f0'
            );
            contentTop += usedTitleH;
          }

          // Render compact content preview lines for checklists, kanban, notes, and tables
          const bodyAvailH = sy + sh - contentTop - 3;
          if (bodyAvailH >= 12 && sw >= 34) {
            let previewLines: string[] = [];
            if (n.type === 'checklist' && n.text) {
              previewLines = n.text
                .split('\n')
                .map((l) => l.trim())
                .filter(Boolean)
                .slice(0, 6)
                .map((l) => {
                  const done = /^-\s*\[[xX]\]/.test(l);
                  const clean = l.replace(/^-\s*\[[ xX]\]\s*/, '').trim();
                  return `${done ? '[x]' : '[ ]'} ${clean}`;
                });
            } else if (n.type === 'kanban' && n.description) {
              previewLines = n.description
                .split('\n')
                .map((l) => l.trim())
                .filter(Boolean)
                .slice(0, 6)
                .map((l) => `• ${l}`);
            } else if (n.type === 'note' && n.text) {
              previewLines = n.text
                .split('\n')
                .slice(1)
                .map((l) => l.trim())
                .filter(Boolean)
                .slice(0, 5);
            }

            if (previewLines.length > 0) {
              drawOverviewCardLabel(
                ctx,
                previewLines.join('\n'),
                sx,
                contentTop,
                sw,
                bodyAvailH,
                zoom,
                false,
                'rgba(203, 213, 225, 0.82)'
              );
            } else if (!headerText && sh >= 36) {
              ctx.fillStyle = 'rgba(148, 163, 184, 0.2)';
              const lineW = Math.max(8, sw - 16);
              ctx.fillRect(sx + 8, sy + headerOffset + 12, lineW * 0.85, 3);
              ctx.fillRect(sx + 8, sy + headerOffset + 20, lineW * 0.6, 3);
            } else if (n.type === 'table' && bodyAvailH >= 20) {
              ctx.fillStyle = 'rgba(148, 163, 184, 0.16)';
              const rows = Math.min(4, Math.floor(bodyAvailH / 10));
              for (let r = 0; r < rows; r++) {
                ctx.fillRect(sx + 6, contentTop + 4 + r * 9, Math.max(8, sw - 12), 2);
              }
            }
          }
        }
        ctx.restore();
      }

      // 6. Freehand ink strokes
      for (let i = 0; i < drawings.length; i++) {
        const d = drawings[i];
        const pts = d.points;
        if (!pts || pts.length < 2) continue;
        ctx.save();
        ctx.strokeStyle = d.color || '#818cf8';
        ctx.lineWidth = Math.max(1, (d.strokeWidth || 4) * zoom);
        ctx.globalAlpha = typeof d.opacity === 'number' ? d.opacity : 1;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo((d.x + pts[0].x) * zoom + panX, (d.y + pts[0].y) * zoom + panY);
        for (let p = 1; p < pts.length; p++) {
          ctx.lineTo((d.x + pts[p].x) * zoom + panX, (d.y + pts[p].y) * zoom + panY);
        }
        ctx.stroke();
        ctx.restore();
      }

      onDraw?.();
    };

    const schedulePaint = () => {
      if (rafRef.current !== null) return;
      rafRef.current = requestAnimationFrame(paint);
    };

    redrawRef.current = schedulePaint;
    paint();

    return () => {
      redrawRef.current = null;
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [nodes, edges, gridType, containerSize.width, containerSize.height, viewportRef, redrawRef, canvasColors, onDraw]);

  // Immediately release GPU backing store when switching out of overview or unmounting
  useEffect(() => {
    return () => {
      releaseCanvasMemory(canvasRef.current);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      class="mobile-canvas-overview"
      data-testid="mobile-canvas-overview"
      aria-label="Board overview"
      style={{
        position: 'absolute',
        inset: 0,
        width: `${Math.max(1, containerSize.width)}px`,
        height: `${Math.max(1, containerSize.height)}px`,
        display: 'block',
        pointerEvents: 'none',
        zIndex: 1
      }}
    />
  );
};
