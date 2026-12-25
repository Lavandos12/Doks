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
  const onErrorAttr =
    'onerror="window.__DOKS_SHOW_BOOT_ERROR__&&window.__DOKS_SHOW_BOOT_ERROR__(\'Failed to load application module.\')"';
  return {
    name: 'doks-ios-webkit-html-loader',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        return html
          .replace(/<link\b([^>]*href="\/assets\/[^"]+"[^>]*)>/gi, (tag) =>
            tag.replace(/\s+crossorigin(?:="[^"]*")?/gi, '')
          )
          .replace(/<script\b([^>]*src="\/assets\/[^"]+"[^>]*)><\/script>/gi, (_match, rawAttrs: string) => {
            const cleaned = rawAttrs
              .replace(/\s+crossorigin(?:="[^"]*")?/gi, '')
              .replace(/\s+onerror="[^"]*"/gi, '');
            return `<script${cleaned} ${onErrorAttr}></script>`;
          });
      }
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
    dedupe: ['yjs', 'lib0', 'preact', '@preact/signals', '@preact/signals-core']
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
