import type { BoardEdgeData, BoardNodeData, WorkspaceScope } from '@doks/shared';

export const DOKS_CLIPBOARD_MIME = 'application/x-doks-board';
export const DOKS_CLIPBOARD_TEXT_PREFIX = '__DOKS_CLIPBOARD_V1__:';
export const DOKS_LEGACY_MARKER = '__DOKS_INTERNAL_NODES__';
export const DOKS_CLIPBOARD_STORAGE_KEY = 'doks_board_clipboard_v1';

export interface BoardClipboardPayload {
  version: 1;
  token: string;
  copiedAt: number;
  sourceBoardId?: string;
  sourceScope?: WorkspaceScope;
  nodes: BoardNodeData[];
  edges: BoardEdgeData[];
}

export interface PasteBatchOptions {
  targetX?: number;
  targetY?: number;
  /** True when user explicitly clicked "Paste here" or cursor moved outside the original group */
  anchorToTarget?: boolean;
  /** 1-based paste sequence counter for cascading multiple pastes without invisible stacking */
  pasteIndex?: number;
  /** Highest z-index currently on the destination board */
  existingMaxZ?: number;
  /** Custom UUID generator for deterministic testing */
  generateId?: () => string;
}

export interface PastedBatchResult {
  nodes: BoardNodeData[];
  edges: BoardEdgeData[];
  idMap: Map<string, string>;
}

/**
 * Safe recursive deep clone for plain JSON-compatible board node/edge payloads.
 * Prevents shared mutable references (points, chartData, reactions, pagePreviews).
 */
export function deepClone<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => deepClone(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v !== undefined) {
      out[k] = deepClone(v);
    }
  }
  return out as T;
}

export function sanitizeNodeForClipboard(node: BoardNodeData): BoardNodeData {
  const cloned = deepClone(node) as BoardNodeData & Record<string, unknown>;
  cloned.deleted = false;
  delete cloned.deletedAt;
  delete cloned.promotedAt;
  delete cloned.promotedBy;
  return cloned as BoardNodeData;
}

export function sanitizeEdgeForClipboard(edge: BoardEdgeData): BoardEdgeData {
  const cloned = deepClone(edge) as BoardEdgeData & Record<string, unknown>;
  const from = (cloned.from || cloned.fromNode) as string;
  const to = (cloned.to || cloned.toNode) as string;
  cloned.from = from;
  cloned.to = to;
  cloned.deleted = false;
  delete cloned.deletedAt;
  delete cloned.fromNode;
  delete cloned.toNode;
  return cloned as BoardEdgeData;
}

/**
 * Collects all selected nodes, automatically expands any selected Frame to include
 * non-deleted child nodes whose centers sit inside that Frame, and gathers all
 * connecting edges whose endpoints both belong to the copied set.
 */
export function collectNodesAndEdgesForCopy(
  allNodes: BoardNodeData[],
  allEdges: BoardEdgeData[],
  selectedIds: Iterable<string>
): { nodes: BoardNodeData[]; edges: BoardEdgeData[] } {
  const activeNodes = allNodes.filter((n) => n && !n.deleted);
  const selectedSet = new Set<string>();
  for (const id of selectedIds) {
    if (id) selectedSet.add(id);
  }
  if (selectedSet.size === 0) {
    return { nodes: [], edges: [] };
  }

  // Expand selected Frames to capture child nodes inside them
  const selectedFrames = activeNodes.filter((n) => selectedSet.has(n.id) && n.type === 'frame');
  if (selectedFrames.length > 0) {
    for (const candidate of activeNodes) {
      if (selectedSet.has(candidate.id) || candidate.type === 'frame') continue;
      const cx = candidate.x + candidate.w / 2;
      const cy = candidate.y + candidate.h / 2;
      for (const frame of selectedFrames) {
        if (cx >= frame.x && cx <= frame.x + frame.w && cy >= frame.y && cy <= frame.y + frame.h) {
          selectedSet.add(candidate.id);
          break;
        }
      }
    }
  }

  const copiedNodes = activeNodes
    .filter((n) => selectedSet.has(n.id))
    .sort((a, b) => {
      // Keep frames first (underneath their children), then preserve relative z order
      if (a.type === 'frame' && b.type !== 'frame') return -1;
      if (a.type !== 'frame' && b.type === 'frame') return 1;
      return (a.z || 0) - (b.z || 0);
    })
    .map(sanitizeNodeForClipboard);

  const copiedIdSet = new Set(copiedNodes.map((n) => n.id));
  const copiedEdges: BoardEdgeData[] = [];
  const seenEdgeIds = new Set<string>();

  for (const edge of allEdges) {
    if (!edge || edge.deleted) continue;
    const from = edge.from || (edge as any).fromNode;
    const to = edge.to || (edge as any).toNode;
    if (!from || !to || from === to) continue;
    if (!copiedIdSet.has(from) || !copiedIdSet.has(to)) continue;
    if (seenEdgeIds.has(edge.id)) continue;
    seenEdgeIds.add(edge.id);
    copiedEdges.push(sanitizeEdgeForClipboard(edge));
  }

  return { nodes: copiedNodes, edges: copiedEdges };
}

/**
 * Checks if a world point lies inside the bounding box of a node group.
 */
export function isPointInsideGroupBounds(
  nodes: Array<{ x: number; y: number; w: number; h: number }>,
  x: number,
  y: number,
  padding = 24
): boolean {
  if (nodes.length === 0 || !Number.isFinite(x) || !Number.isFinite(y)) return false;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + n.w);
    maxY = Math.max(maxY, n.y + n.h);
  }
  return x >= minX - padding && x <= maxX + padding && y >= minY - padding && y <= maxY + padding;
}

/**
 * Produces freshly-minted, deep-cloned nodes and remapped edges ready to insert into Yjs.
 */
export function buildPastedBatch(
  clipNodes: BoardNodeData[],
  clipEdges: BoardEdgeData[],
  options: PasteBatchOptions = {}
): PastedBatchResult {
  const idMap = new Map<string, string>();
  if (!clipNodes || clipNodes.length === 0) {
    return { nodes: [], edges: [], idMap };
  }

  const genId =
    options.generateId ||
    (() => (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `node-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`));

  const pasteIndex = Math.max(1, Math.floor(options.pasteIndex || 1));
  const step = 32;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of clipNodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + n.w);
    maxY = Math.max(maxY, n.y + n.h);
  }

  let dx = step * pasteIndex;
  let dy = step * pasteIndex;

  if (
    options.anchorToTarget &&
    options.targetX !== undefined &&
    options.targetY !== undefined &&
    Number.isFinite(options.targetX) &&
    Number.isFinite(options.targetY)
  ) {
    const groupCenterX = (minX + maxX) / 2;
    const groupCenterY = (minY + maxY) / 2;
    const cascade = (pasteIndex - 1) * 28;
    dx = options.targetX - groupCenterX + cascade;
    dy = options.targetY - groupCenterY + cascade;
  }

  const baseMaxZ = Number.isFinite(options.existingMaxZ) ? (options.existingMaxZ as number) : 1;
  let nextZ = Math.max(1, Math.floor(baseMaxZ) + 1);

  const pastedNodes: BoardNodeData[] = [];
  for (const raw of clipNodes) {
    const src = sanitizeNodeForClipboard(raw);
    const newId = genId();
    idMap.set(src.id, newId);

    const isFrame = src.type === 'frame';
    const assignedZ = isFrame ? Math.min(0, src.z ?? 0) : nextZ++;

    pastedNodes.push({
      ...src,
      id: newId,
      x: Math.round(src.x + dx),
      y: Math.round(src.y + dy),
      z: assignedZ,
      locked: false,
      deleted: false
    });
  }

  const pastedEdges: BoardEdgeData[] = [];
  for (const rawEdge of clipEdges || []) {
    const edge = sanitizeEdgeForClipboard(rawEdge);
    const fromId = idMap.get(edge.from);
    const toId = idMap.get(edge.to);
    if (!fromId || !toId || fromId === toId) continue;
    pastedEdges.push({
      ...edge,
      id: genId(),
      from: fromId,
      to: toId,
      deleted: false
    });
  }

  return { nodes: pastedNodes, edges: pastedEdges, idMap };
}

export function serializeBoardClipboard(payload: BoardClipboardPayload): string {
  return JSON.stringify(payload);
}

export function serializeBoardClipboardTextMarker(payload: BoardClipboardPayload): string {
  return `${DOKS_CLIPBOARD_TEXT_PREFIX}${payload.token}`;
}

export function parseBoardClipboard(raw: string | null | undefined): BoardClipboardPayload | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (
      !parsed ||
      parsed.version !== 1 ||
      !Array.isArray(parsed.nodes) ||
      parsed.nodes.length === 0
    ) {
      return null;
    }
    const validNodes = parsed.nodes
      .filter(
        (n: any) =>
          n &&
          typeof n.id === 'string' &&
          typeof n.type === 'string' &&
          typeof n.x === 'number' &&
          typeof n.y === 'number' &&
          typeof n.w === 'number' &&
          typeof n.h === 'number'
      )
      .map(sanitizeNodeForClipboard);

    if (validNodes.length === 0) return null;

    const validEdges = Array.isArray(parsed.edges)
      ? parsed.edges
          .filter((e: any) => e && typeof e.id === 'string' && (e.from || e.fromNode) && (e.to || e.toNode))
          .map(sanitizeEdgeForClipboard)
      : [];

    return {
      version: 1,
      token: typeof parsed.token === 'string' ? parsed.token : String(parsed.copiedAt || Date.now()),
      copiedAt: typeof parsed.copiedAt === 'number' ? parsed.copiedAt : Date.now(),
      sourceBoardId: typeof parsed.sourceBoardId === 'string' ? parsed.sourceBoardId : undefined,
      sourceScope: parsed.sourceScope,
      nodes: validNodes,
      edges: validEdges
    };
  } catch {
    return null;
  }
}

export function isDoksClipboardTextMarker(text: string | null | undefined): { isMarker: boolean; token?: string } {
  if (!text) return { isMarker: false };
  const trimmed = text.trim();
  if (trimmed === DOKS_LEGACY_MARKER) {
    return { isMarker: true };
  }
  if (trimmed.startsWith(DOKS_CLIPBOARD_TEXT_PREFIX)) {
    return { isMarker: true, token: trimmed.slice(DOKS_CLIPBOARD_TEXT_PREFIX.length) };
  }
  return { isMarker: false };
}

export function saveClipboardToStorage(payload: BoardClipboardPayload): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(DOKS_CLIPBOARD_STORAGE_KEY, serializeBoardClipboard(payload));
    }
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

export function loadClipboardFromStorage(): BoardClipboardPayload | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(DOKS_CLIPBOARD_STORAGE_KEY);
    return parseBoardClipboard(raw);
  } catch {
    return null;
  }
}

/**
 * Returns true if the focused DOM element is a text input, textarea, select,
 * contentEditable surface, or CodeMirror editor so board copy/paste shortcuts
 * never hijack text editing.
 */
export function isEditableElement(el: Element | null | undefined): boolean {
  if (!el) return false;
  const tag = (el.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    const inputType = (el.getAttribute('type') || '').toLowerCase();
    // Non-text inputs like checkboxes/buttons/color pickers shouldn't block board copy/paste
    if (tag === 'INPUT' && ['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'color', 'file'].includes(inputType)) {
      return false;
    }
    if ((tag === 'INPUT' || tag === 'TEXTAREA') && (el as HTMLInputElement | HTMLTextAreaElement).readOnly) {
      const ta = el as HTMLInputElement | HTMLTextAreaElement;
      const hasTextSelection =
        typeof ta.selectionStart === 'number' &&
        typeof ta.selectionEnd === 'number' &&
        ta.selectionEnd > ta.selectionStart;
      if (!hasTextSelection) return false;
    }
    return true;
  }
  if ((el as HTMLElement).isContentEditable) return true;
  if (el.getAttribute('contenteditable') === 'true' || el.getAttribute('contenteditable') === '') return true;
  if (typeof el.closest === 'function' && (el.closest('.cm-editor') || el.closest('[contenteditable="true"]'))) {
    return true;
  }
  return false;
}
