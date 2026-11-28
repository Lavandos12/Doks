import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { BoardEdgeData, BoardNodeData } from '@doks/shared';
import {
  DOKS_CLIPBOARD_TEXT_PREFIX,
  DOKS_LEGACY_MARKER,
  buildPastedBatch,
  collectNodesAndEdgesForCopy,
  deepClone,
  isDoksClipboardTextMarker,
  isPointInsideGroupBounds,
  parseBoardClipboard,
  serializeBoardClipboard,
  serializeBoardClipboardTextMarker,
  type BoardClipboardPayload
} from '../../web/src/utils/boardClipboard.js';

function makeNode(overrides: Partial<BoardNodeData> & { id: string }): BoardNodeData {
  return {
    type: 'sticky',
    x: 100,
    y: 100,
    w: 200,
    h: 130,
    text: 'Card',
    color: 'indigo',
    author: 'tester',
    z: 1,
    deleted: false,
    locked: false,
    ...overrides
  };
}

describe('v93: Board Clipboard Overhaul & Arrow Color / Display Fixes', () => {
  it('deep-clones nested arrays/objects so mutating originals never corrupts clipboard', () => {
    const original = makeNode({
      id: 'n1',
      type: 'chart',
      chartData: [{ id: 's1', label: 'Q1', value: 42, color: '#38bdf8' }],
      points: [{ x: 0, y: 0 }, { x: 10, y: 20 }],
      reactions: { thumbs_up: ['alice'] }
    });

    const { nodes } = collectNodesAndEdgesForCopy([original], [], ['n1']);
    expect(nodes).toHaveLength(1);

    // Mutate original nested structures after copy
    original.chartData![0].value = 999;
    original.points!.push({ x: 99, y: 99 });
    original.reactions!.thumbs_up.push('bob');

    expect(nodes[0].chartData![0].value).toBe(42);
    expect(nodes[0].points).toHaveLength(2);
    expect(nodes[0].reactions!.thumbs_up).toEqual(['alice']);
    expect(deepClone({ a: [1, 2] })).toEqual({ a: [1, 2] });
  });

  it('expands selected Frames to include contained child cards and connecting edges', () => {
    const frame = makeNode({ id: 'f1', type: 'frame', x: 0, y: 0, w: 600, h: 400, z: 0 });
    const childA = makeNode({ id: 'c1', x: 50, y: 60, w: 180, h: 120, z: 2 });
    const childB = makeNode({ id: 'c2', x: 320, y: 60, w: 180, h: 120, z: 3 });
    const outside = makeNode({ id: 'out', x: 900, y: 900, w: 180, h: 120, z: 4 });

    const edgeInside: BoardEdgeData = {
      id: 'e1',
      from: 'c1',
      to: 'c2',
      color: '#fb7185',
      curveType: 'bezier',
      deleted: false
    };
    const edgeToOutside: BoardEdgeData = {
      id: 'e2',
      from: 'c2',
      to: 'out',
      deleted: false
    };

    const { nodes, edges } = collectNodesAndEdgesForCopy(
      [frame, childA, childB, outside],
      [edgeInside, edgeToOutside],
      ['f1']
    );

    expect(nodes.map((n) => n.id)).toEqual(['f1', 'c1', 'c2']);
    expect(edges).toHaveLength(1);
    expect(edges[0].id).toBe('e1');
    expect(edges[0].color).toBe('#fb7185');
  });

  it('remaps IDs, unlocks nodes, cascades repeated pastes, and keeps frames beneath children', () => {
    const frame = makeNode({ id: 'f1', type: 'frame', x: 100, y: 100, w: 500, h: 300, z: 0, locked: true });
    const n1 = makeNode({ id: 'n1', x: 140, y: 150, w: 160, h: 100, z: 2, locked: true });
    const n2 = makeNode({ id: 'n2', x: 360, y: 150, w: 160, h: 100, z: 3 });
    const edge: BoardEdgeData = { id: 'e1', from: 'n1', to: 'n2', color: '#34d399', deleted: false };

    let seq = 1;
    const genId = () => `new-${seq++}`;

    const first = buildPastedBatch([frame, n1, n2], [edge], {
      pasteIndex: 1,
      anchorToTarget: false,
      existingMaxZ: 10,
      generateId: genId
    });
    const second = buildPastedBatch([frame, n1, n2], [edge], {
      pasteIndex: 2,
      anchorToTarget: false,
      existingMaxZ: 13,
      generateId: genId
    });

    // Fresh IDs & unlocked
    expect(first.nodes.every((n) => !n.locked)).toBe(true);
    expect(first.nodes[0].type).toBe('frame');
    expect(first.nodes[0].z).toBeLessThanOrEqual(0);
    expect(first.nodes[1].z).toBeGreaterThan(10);
    expect(first.nodes[2].z).toBeGreaterThan(first.nodes[1].z!);

    // Connecting edge remapped to new node IDs and retains custom color
    expect(first.edges).toHaveLength(1);
    expect(first.edges[0].from).toBe(first.idMap.get('n1'));
    expect(first.edges[0].to).toBe(first.idMap.get('n2'));
    expect(first.edges[0].color).toBe('#34d399');

    // Cascading offset prevents second paste from stacking invisibly on top of first
    expect(first.nodes[1].x).toBe(140 + 32);
    expect(second.nodes[1].x).toBe(140 + 64);
    expect(second.nodes[1].y).toBe(150 + 64);
  });

  it('anchors pasted batch accurately around explicit target coordinates (including origin 0,0)', () => {
    const n1 = makeNode({ id: 'n1', x: 400, y: 300, w: 200, h: 100 });
    const batch = buildPastedBatch([n1], [], {
      targetX: 0,
      targetY: 0,
      anchorToTarget: true,
      pasteIndex: 1,
      generateId: () => 'pasted-origin'
    });

    expect(batch.nodes[0].x).toBe(-100);
    expect(batch.nodes[0].y).toBe(-50);
    expect(isPointInsideGroupBounds([n1], 500, 350)).toBe(true);
    expect(isPointInsideGroupBounds([n1], 0, 0)).toBe(false);
  });

  it('round-trips structured clipboard payload & parses text markers', () => {
    const payload: BoardClipboardPayload = {
      version: 1,
      token: 'tok-abc-123',
      copiedAt: 1700000000000,
      sourceBoardId: 'solo-main',
      sourceScope: 'solo',
      nodes: [makeNode({ id: 'n1', text: 'Cross-tab sticky' })],
      edges: []
    };

    const raw = serializeBoardClipboard(payload);
    const parsed = parseBoardClipboard(raw);
    expect(parsed).not.toBeNull();
    expect(parsed!.token).toBe('tok-abc-123');
    expect(parsed!.nodes[0].text).toBe('Cross-tab sticky');

    const marker = serializeBoardClipboardTextMarker(payload);
    expect(marker).toBe(`${DOKS_CLIPBOARD_TEXT_PREFIX}tok-abc-123`);
    expect(isDoksClipboardTextMarker(marker)).toEqual({ isMarker: true, token: 'tok-abc-123' });
    expect(isDoksClipboardTextMarker(DOKS_LEGACY_MARKER)).toEqual({ isMarker: true });
    expect(isDoksClipboardTextMarker('regular external text')).toEqual({ isMarker: false });
    expect(parseBoardClipboard('not-json')).toBeNull();
  });

  it('enforces canvas rendering & arrow color invariants in source files', () => {
    const canvasSrc = readFileSync(resolve(process.cwd(), 'web/src/components/board/board-canvas.tsx'), 'utf8');
    const edgesSrc = readFileSync(resolve(process.cwd(), 'web/src/components/CanvasEdgesLayer.tsx'), 'utf8');
    const styleSrc = readFileSync(resolve(process.cwd(), 'web/src/style.css'), 'utf8');

    // 1. Empty canvas double-click must NOT create a sticky note
    expect(canvasSrc).not.toContain("target.classList.contains('board-container') || target.classList.contains('board-transform-layer')");

    // 2. nodesBoxMap must read live nodeLookup values (not culled visibleNodes)
    expect(canvasSrc).toContain('for (const n of nodeLookup.values())');

    // 3. Selected arrow CSS must NOT force stroke: var(--accent) !important
    expect(styleSrc).not.toMatch(/\.canvas-edge-path\.selected\s*\{[^}]*stroke:\s*var\(--accent\)\s*!important/);

    // 4. Screen-space EdgeInspectorBar and custom color pickers exist
    expect(edgesSrc).toContain('export const EdgeInspectorBar');
    expect(edgesSrc).toContain('type="color"');
    expect(canvasSrc).toContain('<EdgeInspectorBar');
    expect(canvasSrc).toContain('data-testid="arrow-flyout-menu"');
  });
});
