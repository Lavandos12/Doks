import * as Y from 'yjs';
import type {
  NoteMeta,
  BoardMeta,
  FolderMeta,
  AttachmentMeta,
  BoardNodeData,
  BoardEdgeData,
  WorkspaceScope
} from './types.js';

export const DOC_INDEX = 'doks-index';
export const DOC_NOTE_PREFIX = 'doks-note-';
export const DOC_BOARD_PREFIX = 'doks-board-';

export function getNoteDocName(id: string): string {
  return `${DOC_NOTE_PREFIX}${id}`;
}

export function getBoardDocName(id: string): string {
  return `${DOC_BOARD_PREFIX}${id}`;
}

export function isNoteDoc(name: string): boolean {
  const { entityName } = parseScopedDocName(name);
  return entityName.startsWith(DOC_NOTE_PREFIX) || entityName.startsWith('eluma-note-');
}

export function isBoardDoc(name: string): boolean {
  const { entityName } = parseScopedDocName(name);
  return entityName.startsWith(DOC_BOARD_PREFIX) || entityName.startsWith('eluma-board-');
}

export function getEntityIdFromDocName(name: string): string {
  const { entityName } = parseScopedDocName(name);
  if (entityName.startsWith(DOC_NOTE_PREFIX)) {
    return entityName.slice(DOC_NOTE_PREFIX.length);
  }
  if (entityName.startsWith('eluma-note-')) {
    return entityName.slice('eluma-note-'.length);
  }
  if (entityName.startsWith(DOC_BOARD_PREFIX)) {
    return entityName.slice(DOC_BOARD_PREFIX.length);
  }
  if (entityName.startsWith('eluma-board-')) {
    return entityName.slice('eluma-board-'.length);
  }
  return entityName;
}

export function parseScopedDocName(docName: string): { scope: WorkspaceScope; entityName: string } {
  if (docName.startsWith('solo:')) {
    return { scope: 'solo', entityName: docName.slice(5) };
  }
  if (docName.startsWith('team:')) {
    return { scope: 'team', entityName: docName.slice(5) };
  }
  return { scope: 'team', entityName: docName };
}

export function getScopedDocName(scope: WorkspaceScope, name: string): string {
  const parsed = parseScopedDocName(name);
  return `${scope}:${parsed.entityName}`;
}

export function isSoloDoc(docName: string): boolean {
  return docName.startsWith('solo:');
}

export function isTeamDoc(docName: string): boolean {
  return !isSoloDoc(docName);
}

export function getScopedIndexDocName(scope: WorkspaceScope): string {
  return `${scope}:${DOC_INDEX}`;
}

export function getScopedNoteDocName(scope: WorkspaceScope, id: string): string {
  return `${scope}:${DOC_NOTE_PREFIX}${id}`;
}

export function getScopedBoardDocName(scope: WorkspaceScope, id: string): string {
  return `${scope}:${DOC_BOARD_PREFIX}${id}`;
}

export interface IndexDocStructure {
  notes: Y.Map<NoteMeta>;
  boards: Y.Map<BoardMeta>;
  folders: Y.Map<FolderMeta>;
  attachments: Y.Map<AttachmentMeta>;
}

export function getIndexMaps(doc: Y.Doc): IndexDocStructure {
  return {
    notes: doc.getMap<NoteMeta>('notes'),
    boards: doc.getMap<BoardMeta>('boards'),
    folders: doc.getMap<FolderMeta>('folders'),
    attachments: doc.getMap<AttachmentMeta>('attachments')
  };
}

export function getNoteText(doc: Y.Doc): Y.Text {
  return doc.getText('text');
}

export interface BoardDocStructure {
  nodes: Y.Map<Y.Map<any>>;
  edges: Y.Map<BoardEdgeData>;
}

export function getBoardMaps(doc: Y.Doc): BoardDocStructure {
  return {
    nodes: doc.getMap<Y.Map<any>>('nodes'),
    edges: doc.getMap<BoardEdgeData>('edges')
  };
}

function safeFiniteNumber(value: unknown, fallback: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) ? num : fallback;
}

/**
 * Converts a child Y.Map node (or plain object fallback) to a standard BoardNodeData object.
 * Hardened against partially synced or malformed remote Yjs entries.
 */
export function nodeMapToData(id: string, map: Y.Map<any> | Record<string, any> | null | undefined): BoardNodeData {
  const read = (key: string): any => {
    if (!map) return undefined;
    try {
      if (typeof (map as any).get === 'function') {
        return (map as Y.Map<any>).get(key);
      }
      return (map as Record<string, any>)[key];
    } catch {
      return undefined;
    }
  };

  const textVal = read('text');
  const textStr = typeof textVal === 'string'
    ? textVal
    : (textVal instanceof Y.Text ? textVal.toString() : '');
  const rawW = safeFiniteNumber(read('w'), 200);
  const rawH = safeFiniteNumber(read('h'), 120);

  return {
    id,
    type: read('type') || 'sticky',
    x: safeFiniteNumber(read('x'), 0),
    y: safeFiniteNumber(read('y'), 0),
    w: rawW > 0 ? rawW : 200,
    h: rawH > 0 ? rawH : 120,
    text: textStr,
    color: typeof read('color') === 'string' ? read('color') : '1',
    author: typeof read('author') === 'string' ? read('author') : '',
    done: Boolean(read('done')),
    noteId: read('noteId') || undefined,
    fileHash: read('fileHash') || undefined,
    fileName: typeof read('fileName') === 'string' ? read('fileName') : undefined,
    url: typeof read('url') === 'string' ? read('url') : undefined,
    z: safeFiniteNumber(read('z'), 1),
    locked: Boolean(read('locked')),
    fontSize: typeof read('fontSize') === 'number' && Number.isFinite(read('fontSize')) ? read('fontSize') : undefined,
    hasCheckbox: read('hasCheckbox') || undefined,
    shapeVariant: read('shapeVariant') || undefined,
    svgPath: typeof read('svgPath') === 'string' ? read('svgPath') : undefined,
    strokeWidth: typeof read('strokeWidth') === 'number' && Number.isFinite(read('strokeWidth')) ? read('strokeWidth') : undefined,
    opacity: typeof read('opacity') === 'number' && Number.isFinite(read('opacity')) ? read('opacity') : undefined,
    extractedText: typeof read('extractedText') === 'string' ? read('extractedText') : undefined,
    showPreview: read('showPreview') || undefined,
    deleted: Boolean(read('deleted')),
    deletedAt: typeof read('deletedAt') === 'number' ? read('deletedAt') : undefined,
    scope: read('scope') || undefined,
    originId: read('originId') || undefined,
    promotedAt: read('promotedAt') || undefined,
    promotedBy: read('promotedBy') || undefined,
    chartType: read('chartType') || undefined,
    chartData: read('chartData') || undefined,
    points: Array.isArray(read('points')) ? read('points') : undefined,
    drawMode: read('drawMode') || undefined,
    description: typeof read('description') === 'string' ? read('description') : undefined,
    codeLanguage: typeof read('codeLanguage') === 'string' ? read('codeLanguage') : undefined,
    fileDataUrl: typeof read('fileDataUrl') === 'string' ? read('fileDataUrl') : undefined,
    uploaderOrigin: typeof read('uploaderOrigin') === 'string' ? read('uploaderOrigin') : undefined,
    imageUrl: typeof read('imageUrl') === 'string' ? read('imageUrl') : undefined,
    reactions: read('reactions') || undefined
  };
}

/**
 * Gets or migrates the Y.Text instance for a node's text property.
 */
export function getNodeYText(nodeMap: Y.Map<any>): Y.Text {
  let yText = nodeMap.get('text');
  if (!(yText instanceof Y.Text)) {
    const initial = typeof yText === 'string' ? yText : '';
    yText = new Y.Text(initial);
    nodeMap.set('text', yText);
  }
  return yText as Y.Text;
}

/**
 * Applies a granular diff (longest common prefix & suffix) to a Y.Text
 * wrapped in an atomic transaction to prevent wiping the entire text and causing
 * duplication or character loss during concurrent edits.
 */
export function applyStringDiffToYText(yText: Y.Text, newStr: string): void {
  const oldStr = yText.toString();
  if (oldStr === newStr) return;

  let start = 0;
  const oldLen = oldStr.length;
  const newLen = newStr.length;

  // Longest common prefix
  while (start < oldLen && start < newLen && oldStr[start] === newStr[start]) {
    start++;
  }

  // Longest common suffix
  let oldEnd = oldLen;
  let newEnd = newLen;
  while (oldEnd > start && newEnd > start && oldStr[oldEnd - 1] === newStr[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }

  const deleteCount = oldEnd - start;
  const insertText = newStr.slice(start, newEnd);

  const performDiff = () => {
    if (deleteCount > 0) {
      yText.delete(start, deleteCount);
    }
    if (insertText.length > 0) {
      yText.insert(start, insertText);
    }
  };

  if (yText.doc) {
    yText.doc.transact(performDiff, 'apply-diff');
  } else {
    performDiff();
  }
}

export const applyTextDelta = applyStringDiffToYText;

/**
 * Creates a new Y.Map populated with BoardNodeData.
 */
export function createNodeMap(data: Partial<BoardNodeData>): Y.Map<any> {
  const nodeMap = new Y.Map<any>();
  for (const [key, val] of Object.entries(data)) {
    if (val !== undefined) {
      if (key === 'text') {
        nodeMap.set('text', new Y.Text(String(val ?? '')));
      } else {
        nodeMap.set(key, val);
      }
    }
  }
  return nodeMap;
}

/**
 * Sets properties on a node's Y.Map, ensuring each property is an individual key
 * so concurrent edits to different properties don't conflict.
 */
export function setNodeProperties(nodeMap: Y.Map<any>, data: Partial<BoardNodeData>): void {
  for (const [key, val] of Object.entries(data)) {
    if (val === undefined) {
      nodeMap.delete(key);
    } else if (key === 'text') {
      const yText = getNodeYText(nodeMap);
      const strVal = String(val ?? '');
      applyStringDiffToYText(yText, strVal);
    } else {
      nodeMap.set(key, val);
    }
  }
}

/**
 * Detects legacy dummy/preset notes created during early development & testing (e.g. November 4, 2026)
 * to safely purge them without affecting genuine user-created notes.
 */
export function isLegacyDummyNote(note: { title?: string; createdAt?: number }): boolean {
  if (!note || !note.title) return false;
  const t = note.title.trim().toLowerCase();

  if (t === 'training_program' || t === 'programma_trenirovok') return true;
  if (t.includes('дорожная карта eluma') || t.includes('eluma')) return true;
  if (t.includes('time__') || t.includes('вырвиглазную')) return true;

  // Specific legacy "Page" note from the early testing preset set
  if (t === 'page' && (typeof note.createdAt === 'number' ? note.createdAt <= 1794000000000 : true)) {
    return true;
  }

  return false;
}
