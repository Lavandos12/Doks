import type { BoardMeta, WorkspaceScope } from '@doks/shared';

export interface MinimalTab {
  id: string;
  type: 'note' | 'board';
  title: string;
}

export interface ResolveActiveBoardIdInput {
  activeTab: MinimalTab | null | undefined;
  selectedBoardId: string | null | undefined;
  allBoards: BoardMeta[];
  deletedBoardIds?: ReadonlySet<string>;
  currentScope: WorkspaceScope;
  isCloudHost: boolean;
  teamMainBoardId: string;
  soloMainBoardId: string;
}

/**
 * Resolves which board should remain displayed on the main canvas.
 *
 * Key invariants:
 * 1. If the user is actively viewing a board tab that has NOT been deleted, keep it
 *    (even while the remote board index is still hydrating on reload).
 * 2. If the active tab switches to a note (e.g. opening NotesDrawer, clicking Edit,
 *    or creating a note), keep `selectedBoardId` on the canvas instead of snapping
 *    back to Shared Team Canvas (`team-main`) or the most recently modified board.
 * 3. Only fall back to scope/default boards when no valid non-deleted board is selected.
 */
export function resolveActiveBoardId(input: ResolveActiveBoardIdInput): string {
  const {
    activeTab,
    selectedBoardId,
    allBoards,
    deletedBoardIds,
    currentScope,
    isCloudHost,
    teamMainBoardId,
    soloMainBoardId
  } = input;

  const isExplicitlyDeleted = (id: string): boolean => {
    if (deletedBoardIds?.has(id)) return true;
    const match = allBoards.find((b) => b.id === id);
    return Boolean(match?.deleted);
  };

  if (activeTab?.type === 'board' && activeTab.id && !isExplicitlyDeleted(activeTab.id)) {
    return activeTab.id;
  }

  if (selectedBoardId && !isExplicitlyDeleted(selectedBoardId)) {
    return selectedBoardId;
  }

  const activeInScope = allBoards.find((b) => (b.scope || 'solo') === currentScope && !b.deleted);
  if (activeInScope) return activeInScope.id;

  const anyValid = allBoards.find((b) => !b.deleted);
  if (anyValid) return anyValid.id;

  return isCloudHost ? teamMainBoardId : soloMainBoardId;
}

/**
 * Picks the board tab to keep on the left pane when entering split view.
 * Always prefers `selectedBoardId` instead of defaulting to index 0 (`team-main`).
 */
export function resolveSplitBoardTab(
  openTabs: MinimalTab[],
  selectedBoardId: string | null | undefined,
  deletedBoardIds?: ReadonlySet<string>
): MinimalTab | undefined {
  const boardTabs = openTabs.filter((t) => t.type === 'board' && !deletedBoardIds?.has(t.id));
  if (boardTabs.length === 0) return undefined;

  if (selectedBoardId) {
    const preferred = boardTabs.find((t) => t.id === selectedBoardId);
    if (preferred) return preferred;
  }

  // Prefer the most recently opened board tab rather than the boot default at index 0
  return boardTabs[boardTabs.length - 1];
}
