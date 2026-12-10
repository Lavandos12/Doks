import { Component, ComponentChildren } from 'preact';

export interface ErrorBoundaryProps {
  children: ComponentChildren;
  /** Optional custom fallback for inline subtrees (e.g. a single PDF viewer card). */
  fallback?: ComponentChildren | ((error: Error, reset: () => void) => ComponentChildren);
  /** Optional label describing the protected section. */
  section?: string;
  /** Optional callback invoked when an error is caught. */
  onError?: (error: Error) => void;
}

interface ErrorBoundaryState {
  error: Error | null;
}

async function clearLocalDoksCacheAndReload(): Promise<void> {
  try {
    if (typeof window !== 'undefined' && window.indexedDB) {
      await new Promise<void>((resolve) => {
        try {
          const req = window.indexedDB.deleteDatabase('doks_client_cache');
          req.onsuccess = () => resolve();
          req.onerror = () => resolve();
          req.onblocked = () => resolve();
          window.setTimeout(resolve, 1200);
        } catch {
          resolve();
        }
      });
    }
  } catch {
    // Ignore cache clear failures and still reload
  }
  if (typeof window !== 'undefined') {
    window.location.reload();
  }
}

/**
 * Preact ErrorBoundary preventing any single render error from blanking the app into a black screen.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error: error instanceof Error ? error : new Error(String(error || 'Unknown error')) };
  }

  componentDidCatch(error: Error): void {
    const normalized = error instanceof Error ? error : new Error(String(error || 'Unknown error'));
    console.error(`[ErrorBoundary${this.props.section ? `:${this.props.section}` : ''}]`, normalized);
    try {
      this.props.onError?.(normalized);
    } catch {
      // Ignore secondary errors in onError callback
    }
  }

  resetError = (): void => {
    this.setState({ error: null });
  };

  render() {
    const { error } = this.state;
    if (!error) {
      return this.props.children;
    }

    if (typeof this.props.fallback === 'function') {
      return this.props.fallback(error, this.resetError);
    }
    if (this.props.fallback !== undefined) {
      return this.props.fallback;
    }

    return (
      <div class="doks-error-boundary" role="alert" data-testid="error-boundary-fallback">
        <div class="doks-error-boundary-card">
          <div class="doks-error-boundary-title">Board display interrupted</div>
          <p class="doks-error-boundary-desc">
            A rendering error occurred while updating this board. Your data is safe.
          </p>
          <div class="doks-error-boundary-detail">{error.message}</div>
          <div class="doks-error-boundary-actions">
            <button
              type="button"
              class="doks-error-btn primary"
              onClick={this.resetError}
            >
              Try again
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
            <button
              type="button"
              class="doks-error-btn subtle"
              onClick={() => {
                clearLocalDoksCacheAndReload();
              }}
            >
              Reset local cache
            </button>
          </div>
        </div>
      </div>
    );
  }
}
