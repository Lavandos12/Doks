import './utils/browserPolyfills.js';
import { render } from 'preact';
import { App } from './app.js';
import { ErrorBoundary } from './components/ErrorBoundary.js';
import { isConstrainedMobileBrowser } from './utils/mobileMemory.js';
import './style.css';

if (typeof document !== 'undefined' && isConstrainedMobileBrowser()) {
  document.documentElement.classList.add('doks-mobile-lite');
}

const root = document.getElementById('app');
if (root) {
  render(
    <ErrorBoundary section="root">
      <App />
    </ErrorBoundary>,
    root
  );
}

