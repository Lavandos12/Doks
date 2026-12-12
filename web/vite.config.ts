import { defineConfig, type Plugin } from 'vite';
import preact from '@preact/preset-vite';
import path from 'node:path';

const targetPort = process.env.DOKS_WEB_PORT || '4780';

/**
 * iOS Safari / WKWebView loader hardening:
 * - Removes unnecessary `crossorigin` from same-origin stylesheet links so WebKit
 *   never drops cookies or hits opaque-origin CORS issues on static CSS.
 * - Preserves an inline onerror handler on the entry module script so any iOS
 *   script fetch/parse failure triggers the visible recovery screen instead of a blank page.
 */
function iosWebKitHtmlLoaderPlugin(): Plugin {
  return {
    name: 'doks-ios-webkit-html-loader',
    transformIndexHtml(html) {
      return html
        .replace(/<link rel="stylesheet"\s+crossorigin\s+href="(\/assets\/[^"]+)">/g, '<link rel="stylesheet" href="$1">')
        .replace(/<link rel="modulepreload"\s+crossorigin\s+href="(\/assets\/[^"]+)">/g, '<link rel="modulepreload" href="$1">')
        .replace(
          /<script type="module"\s+crossorigin\s+src="(\/assets\/[^"]+)"><\/script>/g,
          '<script type="module" src="$1" onerror="window.__DOKS_SHOW_BOOT_ERROR__&&window.__DOKS_SHOW_BOOT_ERROR__(\'Failed to load application module.\')"></script>'
        );
    }
  };
}

export default defineConfig({
  plugins: [preact(), iosWebKitHtmlLoaderPlugin()],
  server: {
    host: '0.0.0.0',
    port: 3000,
    strictPort: true,
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${targetPort}`,
        changeOrigin: true
      },
      '/ws': {
        target: `ws://127.0.0.1:${targetPort}`,
        ws: true
      }
    }
  },
  resolve: {
    alias: {
      '@doks/shared': path.resolve(__dirname, '../shared/src/index.ts')
    },
    dedupe: ['yjs', 'lib0', 'preact', '@preact/signals']
  },
  build: {
    target: ['es2020', 'safari15'],
    cssTarget: ['safari15'],
    modulePreload: false,
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('@codemirror') || id.includes('@lezer') || id.includes('y-codemirror')) {
            return 'vendor-editor';
          }
          if (id.includes('yjs') || id.includes('y-protocols') || id.includes('lib0')) {
            return 'vendor-yjs';
          }
          if (id.includes('minisearch')) {
            return 'vendor-search';
          }
          return undefined;
        }
      }
    }
  }
});
