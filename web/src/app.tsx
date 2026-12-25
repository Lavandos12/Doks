import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import { HistoryScreen } from './components/history/history-screen.js';
import { Icon } from './ui/icons.js';
import {
  currentView,
  selectedBoardId,
  activeTabId,
  splitTabId,
  isSplitView,
  openTabs,
  boards,
  allBoards,
  allTrashBoards,
  theme,
  isImportWizardOpen,
  agentStatus,
  statusError,
  isViewerMode,
  setViewerMode,
  selectBoardWithScope,
  TEAM_MAIN_BOARD_ID,
  SOLO_MAIN_BOARD_ID,
  soloMaps,
  teamMaps,
  currentScope,
  yjsClient
} from './state/app-state.js';
import { resolveActiveBoardId } from './utils/boardSelection.js';
import { safeGetLocal, safeSetLocal, safeReplaceUrlPath } from './utils/safeStorage.js';
import { PasswordModal } from './components/layout/password-modal.js';
import { api } from './api/client.js';
import { TopRightBar } from './components/layout/top-right-bar.js';
import { NotesDrawer } from './components/layout/notes-drawer.js';
import { SettingsModal } from './components/layout/settings-modal.js';
import { ShareModal } from './components/layout/share-modal.js';
import { CommandPalette } from './components/layout/command-palette.js';
import { ImportWizardModal } from './components/board/import-wizard-modal.js';
import { AiExportModal } from './components/board/ai-export-modal.js';
import { DialogContainer } from './ui/dialogs.js';
import { ToastContainer } from './ui/toast.js';
import { BoardCanvas } from './components/board/board-canvas.js';
import { ErrorBoundary } from './components/ErrorBoundary.js';
import { showToast } from './ui/toast.js';
import { t } from './i18n/index.js';

function LazyNoteEditor({ noteId }: { noteId: string }) {
  const [EditorComp, setEditorComp] = useState<any>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    import('./components/notes/editor.js')
      .then((mod) => {
        if (active) setEditorComp(() => mod.NoteEditor);
      })
      .catch((err) => {
        if (active) setLoadErr(err?.message || 'Failed to load editor');
      });
    return () => {
      active = false;
    };
  }, []);

  if (loadErr) {
    return (
      <div class="doks-error-boundary">
        <div class="doks-error-boundary-card">
          <div class="doks-error-boundary-title">Editor failed to load</div>
          <div class="doks-error-boundary-detail">{loadErr}</div>
        </div>
      </div>
    );
  }
  if (!EditorComp) {
    return (
      <div class="doks-auth-loading">
        <div class="doks-auth-spinner" />
        <span>Loading editor...</span>
      </div>
    );
  }
  return <EditorComp noteId={noteId} />;
}

export function App() {
  const [isAiExportOpen, setIsAiExportOpen] = useState(false);
  const [isNetworkOpen, setIsNetworkOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isBridgeOpen, setIsBridgeOpen] = useState(false);
  const [isNotesOpen, setIsNotesOpen] = useState(false);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);

  useEffect(() => {
    const handleOpenHistory = () => setIsHistoryOpen(true);
    const handleOpenNetwork = () => setIsNetworkOpen(true);
    const handleOpenBridge = () => setIsBridgeOpen(true);
    window.addEventListener('doks:open-history', handleOpenHistory);
    window.addEventListener('doks:open-network', handleOpenNetwork);
    window.addEventListener('doks:open-bridge', handleOpenBridge);

    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.get('openBridge') === '1') {
      setIsBridgeOpen(true);
    }

    return () => {
      window.removeEventListener('doks:open-history', handleOpenHistory);
      window.removeEventListener('doks:open-network', handleOpenNetwork);
      window.removeEventListener('doks:open-bridge', handleOpenBridge);
    };
  }, []);

  // Global Escape handler for top-level modals and drawers
  useEffect(() => {
    const handleGlobalEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (isSettingsOpen) {
        e.preventDefault();
        setIsSettingsOpen(false);
      } else if (isHistoryOpen) {
        e.preventDefault();
        setIsHistoryOpen(false);
      } else if (isAiExportOpen) {
        e.preventDefault();
        setIsAiExportOpen(false);
      } else if (isNetworkOpen) {
        e.preventDefault();
        setIsNetworkOpen(false);
      } else if (isBridgeOpen) {
        e.preventDefault();
        setIsBridgeOpen(false);
      } else if (isNotesOpen && !document.querySelector('.modal-backdrop')) {
        e.preventDefault();
        setIsNotesOpen(false);
      }
    };
    window.addEventListener('keydown', handleGlobalEscape);
    return () => window.removeEventListener('keydown', handleGlobalEscape);
  }, [isSettingsOpen, isHistoryOpen, isAiExportOpen, isNetworkOpen, isBridgeOpen, isNotesOpen]);
  const [gridType, setGridType] = useState<'dots' | 'lines' | 'none'>(() => {
    const saved = safeGetLocal('doks_grid_type');
    return (saved === 'dots' || saved === 'lines' || saved === 'none') ? (saved as any) : 'lines';
  });
  const [snapToGrid, setSnapToGrid] = useState(false);

  const handleSetGridType = (nextType: 'dots' | 'lines' | 'none') => {
    setGridType(nextType);
    safeSetLocal('doks_grid_type', nextType);
  };

  const activeTab = openTabs.value.find((t) => t.id === activeTabId.value);
  const splitTab = isSplitView.value ? openTabs.value.find((t) => t.id === splitTabId.value) : null;
  const isSplitMode = Boolean(isSplitView.value && splitTab);

  // Resolve active board ID without snapping back to Shared Team Canvas when a note tab opens
  // or while the remote board list is still hydrating on reload.
  const deletedBoardIds = new Set(allTrashBoards.value.map((b) => b.id));
  const activeBoardId = resolveActiveBoardId({
    activeTab,
    selectedBoardId: selectedBoardId.value,
    allBoards: allBoards.value,
    deletedBoardIds,
    currentScope: currentScope.value,
    isCloudHost: typeof window !== 'undefined' && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1',
    teamMainBoardId: TEAM_MAIN_BOARD_ID,
    soloMainBoardId: SOLO_MAIN_BOARD_ID
  });

  const currentBoard = allBoards.value.find((b) => b.id === activeBoardId) || boards.value.find((b) => b.id === activeBoardId);
  const openBoardTitle = (currentBoard?.title || (activeTab?.type === 'board' ? activeTab.title : '') || '').trim();

  // Universal Board URL routing (/b/:boardId or ?board=:id)
  useEffect(() => {
    const pathMatch = window.location.pathname.match(/\/b\/([a-zA-Z0-9_-]+)/);
    const queryMatch = new URLSearchParams(window.location.search).get('board');
    const requestedBoardId = pathMatch ? pathMatch[1] : (queryMatch || null);

    if (requestedBoardId) {
      const isKnownSolo = soloMaps.boards.has(requestedBoardId) || requestedBoardId === SOLO_MAIN_BOARD_ID;
      const isKnownTeam = teamMaps.boards.has(requestedBoardId) || requestedBoardId === TEAM_MAIN_BOARD_ID;
      const targetScope = isKnownSolo ? 'solo' : (isKnownTeam ? 'team' : currentScope.value);
      const existingMeta = (targetScope === 'solo' ? soloMaps.boards : teamMaps.boards).get(requestedBoardId);
      selectBoardWithScope(
        requestedBoardId,
        targetScope,
        existingMeta?.title || (targetScope === 'solo' ? 'Personal Board' : 'Shared Board')
      );
    } else {
      const isCloud = window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1';
      const targetScope = isCloud ? 'team' : 'solo';
      const validBoard =
        allBoards.value.find((b) => !b.deleted && (b.scope || 'solo') === targetScope) ||
        allBoards.value.find((b) => !b.deleted);

      if (validBoard) {
        selectBoardWithScope(validBoard.id, validBoard.scope || targetScope, validBoard.title);
      } else {
        const defaultId = isCloud ? TEAM_MAIN_BOARD_ID : SOLO_MAIN_BOARD_ID;
        selectBoardWithScope(defaultId, targetScope, isCloud ? 'Shared Team Canvas' : 'Personal Canvas');
      }
    }
  }, []);

  useEffect(() => {
    if (activeBoardId && activeBoardId !== 'default') {
      const newPath = `/b/${activeBoardId}`;
      if (window.location.pathname !== newPath) {
        const fullUrl = `${newPath}${window.location.search}${window.location.hash}`;
        safeReplaceUrlPath(fullUrl);
      }
    }
  }, [activeBoardId]);

  // Dynamically update document title to show Doks and open board title
  useEffect(() => {
    if (openBoardTitle) {
      document.title = `Doks — ${openBoardTitle}`;
    } else {
      document.title = 'Doks';
    }
  }, [openBoardTitle]);

  const handleDropNoteToCanvas = (noteId: string, title: string, text: string) => {
    // Notify user; BoardCanvas will capture or we can dispatch a custom event
    const event = new CustomEvent('doks:drop-note', {
      detail: { noteId, title, text }
    });
    window.dispatchEvent(event);
  };

  const isViewer = Boolean(isViewerMode.value || agentStatus.value?.viewerMode);
  const isCloudHost = typeof window !== 'undefined' && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1';
  const isAuthPending = isCloudHost && agentStatus.value === null;
  const isPasswordLocked = Boolean(agentStatus.value?.passwordRequired && !agentStatus.value?.authenticated);
  const isBoardGated = isPasswordLocked || isAuthPending;

  return (
    <div class={`app-layout theme-dark view-board-canvas ${isViewer ? 'is-viewer-mode' : ''}`}>
      {/* Compact Read-Only Indicator for Mobile/Bridge sessions with 3.2 unlock option */}
      {isViewer && !isBoardGated && (
        <div
          class="bridge-viewer-banner"
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            zIndex: 9999,
            background: 'rgba(30, 27, 75, 0.92)',
            color: '#c7d2fe',
            borderBottom: '1px solid rgba(139, 92, 246, 0.25)',
            padding: '5px 12px',
            fontSize: '11px',
            fontWeight: 600,
            textAlign: 'center',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '12px'
          }}
        >
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            <Icon name="smartphone" size={13} />
            <span>Mobile Viewer (Live Sync Active)</span>
          </div>
          <button
            type="button"
            class="viewer-unlock-btn"
            onClick={() => setViewerMode(false)}
            style={{
              background: 'rgba(255, 255, 255, 0.12)',
              border: '1px solid rgba(255, 255, 255, 0.25)',
              borderRadius: '4px',
              color: '#ffffff',
              fontSize: '10.5px',
              fontWeight: 600,
              padding: '2px 8px',
              cursor: 'pointer'
            }}
            title="Enable Editing"
          >
            Unlock Editing
          </button>
        </div>
      )}

      {/* Miro 100vw × 100dvh Unified Workspace — gated while password-locked or checking cloud auth so stale cached data never flashes */}
      <main class="main-viewport">
        {isBoardGated ? (
          <div
            class="password-gate-backdrop"
            style={{ width: '100%', height: '100%', background: '#0b0d14' }}
            aria-hidden={isPasswordLocked ? 'true' : undefined}
          >
            {isAuthPending && !isPasswordLocked && (
              <div class="doks-auth-loading" data-testid="auth-pending-state">
                {statusError.value ? (
                  <div class="doks-error-boundary-card">
                    <div class="doks-error-boundary-title">Connection interrupted</div>
                    <p class="doks-error-boundary-desc">
                      Could not reach the workspace server. Check your network and try again.
                    </p>
                    <div class="doks-error-boundary-detail">{statusError.value}</div>
                    <div class="doks-error-boundary-actions">
                      <button
                        type="button"
                        class="doks-error-btn primary"
                        onClick={() => yjsClient.retryStatusBootstrap()}
                      >
                        Retry
                      </button>
                      <button
                        type="button"
                        class="doks-error-btn"
                        onClick={() => {
                          if (typeof window !== 'undefined') window.location.reload();
                        }}
                      >
                        Reload page
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div class="doks-auth-spinner" />
                    <span>Connecting to workspace...</span>
                    <span style={{ fontSize: '11.5px', color: '#64748b' }}>
                      Cloud server may take a few seconds to wake up
                    </span>
                  </>
                )}
              </div>
            )}
          </div>
        ) : isSplitMode ? (
          <div class="split-view-container app-split-container">
            <div class="split-pane primary">
              <ErrorBoundary key={`eb-primary-${activeBoardId}`} section="board-primary">
                <BoardCanvas
                  key={`board-${activeBoardId}`}
                  boardId={activeBoardId}
                  gridType={gridType}
                  snapToGrid={snapToGrid}
                />
              </ErrorBoundary>
            </div>
            <div class="split-divider" />
            <div class="split-pane secondary">
              {splitTab && splitTab.type === 'note' ? (
                <ErrorBoundary key={`eb-note-${splitTab.id}`} section="note-secondary">
                  <LazyNoteEditor key={`note-${splitTab.id}`} noteId={splitTab.id} />
                </ErrorBoundary>
              ) : (
                <ErrorBoundary key={`eb-secondary-${splitTab?.id || activeBoardId}`} section="board-secondary">
                  <BoardCanvas
                    key={`board-${splitTab?.id || activeBoardId}`}
                    boardId={splitTab?.id || activeBoardId}
                    gridType={gridType}
                    snapToGrid={snapToGrid}
                  />
                </ErrorBoundary>
              )}
            </div>
          </div>
        ) : (
          <div class="single-view-container" style={{ width: '100%', height: '100%' }}>
            <ErrorBoundary key={`eb-main-${activeBoardId}`} section="board-main">
              <BoardCanvas
                key={`board-${activeBoardId}`}
                boardId={activeBoardId}
                gridType={gridType}
                snapToGrid={snapToGrid}
              />
            </ErrorBoundary>
          </div>
        )}
      </main>

      {/* Global Top-Right Island */}
      <TopRightBar
        onToggleNotes={() => setIsNotesOpen(!isNotesOpen)}
        onOpenAiExport={() => setIsAiExportOpen(true)}
        onOpenNetwork={() => setIsNetworkOpen(true)}
        onOpenSettings={() => setIsSettingsOpen(true)}
        onOpenBridge={() => setIsBridgeOpen(true)}
        onOpenTrash={() => setIsHistoryOpen(true)}
        isNotesOpen={isNotesOpen}
        isSplitMode={isSplitMode}
      />

      {/* Slide-Over Notes Drawer */}
      <NotesDrawer
        isOpen={isNotesOpen}
        onClose={() => setIsNotesOpen(false)}
        onDropNoteToCanvas={handleDropNoteToCanvas}
      />

      {/* AI Context Export Modal */}
      {isAiExportOpen && (
        <AiExportModal
          boardId={activeBoardId}
          onClose={() => setIsAiExportOpen(false)}
        />
      )}

      {/* Direct Connect & Cloud Sync Modal */}
      {isNetworkOpen && (
        <ShareModal
          isOpen={isNetworkOpen}
          onClose={() => setIsNetworkOpen(false)}
          initialTab="share"
        />
      )}

      {/* Bridge (Phone QR) Modal */}
      {isBridgeOpen && (
        <ShareModal
          isOpen={isBridgeOpen}
          onClose={() => setIsBridgeOpen(false)}
          initialTab="phone"
        />
      )}

      {/* Settings Modal */}
      {isSettingsOpen && (
        <SettingsModal
          isOpen={isSettingsOpen}
          onClose={() => setIsSettingsOpen(false)}
          gridType={gridType}
          onSetGridType={handleSetGridType}
          snapToGrid={snapToGrid}
          onSetSnapToGrid={setSnapToGrid}
          onExportJson={() => {
            window.dispatchEvent(new CustomEvent('doks:export-json'));
            setIsSettingsOpen(false);
          }}
          onExportSvg={() => {
            window.dispatchEvent(new CustomEvent('doks:export-svg'));
            setIsSettingsOpen(false);
          }}
        />
      )}

      {/* History and Trash Modal Dialog */}
      {isHistoryOpen && (
        <div
          class="modal-backdrop doks-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`${t('sidebar.history')} & ${t('topbar.trash')}`}
          onClick={() => setIsHistoryOpen(false)}
        >
          <div
            class="history-modal-dialog liquid-glass-surface"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '90vw',
              maxWidth: '960px',
              height: '80vh',
              maxHeight: '720px',
              background: '#0e1117',
              border: '1px solid #1e293b',
              borderRadius: '12px',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.7)'
            }}
          >
            <div style={{ flex: 1, overflow: 'auto' }}>
              <HistoryScreen onClose={() => setIsHistoryOpen(false)} />
            </div>
          </div>
        </div>
      )}

      {/* Team Password Protection Modal */}
      {isPasswordLocked && (
        <PasswordModal
          isOpen={true}
          onSuccess={(token) => {
            if (token) {
              api.setSessionToken(token);
            }
            if (agentStatus.value) {
              agentStatus.value = { ...agentStatus.value, authenticated: true, token: token || agentStatus.value.token };
            }
            yjsClient.notifyAuthenticated(token);
            api.getStatus().then((status) => {
              agentStatus.value = status;
            }).catch(() => {});
          }}
        />
      )}

      {/* Global Command Palette & Modals */}
      <CommandPalette />
      <ImportWizardModal
        isOpen={isImportWizardOpen.value}
        onClose={() => (isImportWizardOpen.value = false)}
      />
      <DialogContainer />
      <ToastContainer />
    </div>
  );
}
