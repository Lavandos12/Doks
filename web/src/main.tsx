import './utils/browserPolyfills.js';
import { render } from 'preact';
import { App } from './app.js';
import { ErrorBoundary } from './components/ErrorBoundary.js';
import './style.css';

const root = document.getElementById('app');
if (root) {
  render(
    <ErrorBoundary section="root">
      <App />
    </ErrorBoundary>,
    root
  );
}

