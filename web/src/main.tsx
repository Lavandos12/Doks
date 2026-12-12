import './utils/browserPolyfills.js';
import { render } from 'preact';
import { App } from './app.js';
import { ErrorBoundary } from './components/ErrorBoundary.js';
import { isConstrainedMobileBrowser } from './utils/mobileMemory.js';
import './style.css';

if (typeof window !== 'undefined' && typeof (window as any).__DOKS_TRACE__ === 'function') {
  (window as any).__DOKS_TRACE__('04_module_exec');
}

if (typeof document !== 'undefined' && isConstrainedMobileBrowser()) {
  document.documentElement.classList.add('doks-mobile-lite');
}

const root = typeof document !== 'undefined' ? document.getElementById('app') : null;
if (root) {
  try {
    root.innerHTML = '';
    render(
      <ErrorBoundary section="root">
        <App />
      </ErrorBoundary>,
      root
    );
    if (typeof window !== 'undefined') {
      (window as any).__DOKS_BOOTED__ = true;
      try {
        window.sessionStorage?.removeItem('doks_chunk_retry_v1');
      } catch {}
      if (typeof (window as any).__DOKS_TRACE__ === 'function') {
        (window as any).__DOKS_TRACE__('06_preact_mounted');
      }
    }
  } catch (err: any) {
    console.error('[main] Failed to mount Doks:', err);
    if (typeof window !== 'undefined' && typeof (window as any).__DOKS_TRACE__ === 'function') {
      (window as any).__DOKS_TRACE__('err_mount', err?.message || String(err));
    }
    if (typeof window !== 'undefined' && typeof (window as any).__DOKS_SHOW_BOOT_ERROR__ === 'function') {
      (window as any).__DOKS_SHOW_BOOT_ERROR__(err?.message || String(err));
    }
  }
}

