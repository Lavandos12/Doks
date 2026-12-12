import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isConstrainedMobileBrowser,
  computePdfRenderBudget,
  clampCanvasDimensions,
  releaseCanvasMemory,
  shouldInlineFileDataUrl
} from './mobileMemory';

test('isConstrainedMobileBrowser detects iPhone Safari, iPhone Chrome, iPadOS, and Android Mobile', () => {
  assert.equal(
    isConstrainedMobileBrowser(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
      5
    ),
    true
  );
  assert.equal(
    isConstrainedMobileBrowser(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.6478.35 Mobile/15E148 Safari/604.1',
      5
    ),
    true
  );
  // iPadOS 13+ desktop UA with multi-touch
  assert.equal(
    isConstrainedMobileBrowser(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
      5
    ),
    true
  );
  // Desktop macOS Safari / Chrome
  assert.equal(
    isConstrainedMobileBrowser(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      0
    ),
    false
  );
  // Desktop Windows Chrome
  assert.equal(
    isConstrainedMobileBrowser(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      0
    ),
    false
  );
});

test('computePdfRenderBudget enforces strict iOS canvas budget while preserving desktop retina quality', () => {
  const mobileBudget = computePdfRenderBudget({
    isMobile: true,
    devicePixelRatio: 3,
    pageWidthCssPx: 720
  });
  assert.equal(mobileBudget.maxCanvasWidthPx, 1024);
  assert.equal(mobileBudget.maxCanvasPixels, 1_450_000);
  assert.equal(mobileBudget.initialRenderPages, 1);
  assert.equal(mobileBudget.useOffscreenBuffer, false);
  assert.equal(mobileBudget.unloadOffscreenPages, true);
  assert.ok(mobileBudget.pixelRatio <= 1024 / 720 + 1e-6);

  const desktopBudget = computePdfRenderBudget({
    isMobile: false,
    devicePixelRatio: 2,
    pageWidthCssPx: 720
  });
  assert.equal(desktopBudget.maxCanvasWidthPx, 2400);
  assert.equal(desktopBudget.initialRenderPages, 3);
  assert.equal(desktopBudget.useOffscreenBuffer, true);
  assert.equal(desktopBudget.unloadOffscreenPages, false);
  assert.ok(desktopBudget.pixelRatio >= 1.75);
});

test('clampCanvasDimensions scales down oversized canvases to stay under maxPixels', () => {
  const clamped = clampCanvasDimensions(2400, 3200, 1_450_000);
  assert.ok(clamped.width * clamped.height <= 1_450_000);
  assert.ok(clamped.width > 0 && clamped.height > 0);
  // Aspect ratio preserved closely
  const originalRatio = 2400 / 3200;
  const clampedRatio = clamped.width / clamped.height;
  assert.ok(Math.abs(originalRatio - clampedRatio) < 0.02);

  // Within budget stays untouched
  const unchanged = clampCanvasDimensions(800, 1000, 1_450_000);
  assert.deepEqual(unchanged, { width: 800, height: 1000 });
});

test('releaseCanvasMemory zeroes width and height safely', () => {
  const fakeCanvas = { width: 1024, height: 1400 };
  releaseCanvasMemory(fakeCanvas);
  assert.equal(fakeCanvas.width, 0);
  assert.equal(fakeCanvas.height, 0);
  // Should not throw on null/undefined
  releaseCanvasMemory(null);
  releaseCanvasMemory(undefined);
});

test('shouldInlineFileDataUrl avoids bloating Yjs with server-stored PDFs and large attachments', () => {
  // PDFs with server hash must never be inlined as base64 in Yjs
  assert.equal(shouldInlineFileDataUrl(120_000, true, true), false);
  assert.equal(shouldInlineFileDataUrl(5_000_000, true, true), false);
  // Small images with server hash can stay inline
  assert.equal(shouldInlineFileDataUrl(200_000, true, false), true);
  // Large non-PDFs with server hash stay out of Yjs
  assert.equal(shouldInlineFileDataUrl(1_200_000, true, false), false);
  // Without server hash, cap at 2MB
  assert.equal(shouldInlineFileDataUrl(1_500_000, false, false), true);
  assert.equal(shouldInlineFileDataUrl(3_000_000, false, false), false);
});

test('mobile LOD helpers defer heavy PDFs, images, and tiny doc subtrees at 9-10% overview zoom', async () => {
  const {
    shouldMountHeavyPdfOnMobile,
    shouldMountImageOnMobile,
    shouldUseSimplifiedMobileCard,
    getMobileSafeTextRendering,
    shouldPersistDocToIndexedDb
  } = await import('./mobileMemory.js');

  // Desktop always mounts immediately
  assert.equal(shouldMountHeavyPdfOnMobile(false, 420, 540, 0.1, false), true);
  assert.equal(shouldMountImageOnMobile(false, 300, 200, 0.1), true);
  assert.equal(shouldUseSimplifiedMobileCard(false, 420, 540, 0.1, false), false);
  assert.equal(getMobileSafeTextRendering(false, 'geometricPrecision'), 'geometricPrecision');

  // iPhone at 10% zoom: 420x540 PDF is 54px tall -> defer until zoomed in or tapped
  assert.equal(shouldMountHeavyPdfOnMobile(true, 420, 540, 0.1, false), false);
  assert.equal(shouldMountHeavyPdfOnMobile(true, 420, 540, 0.1, true), true);
  assert.equal(shouldMountHeavyPdfOnMobile(true, 420, 540, 0.5, false), true);

  // iPhone at 10% zoom: 300x200 image is 30px -> defer; zoomed to 40% (120px) -> mount
  assert.equal(shouldMountImageOnMobile(true, 300, 200, 0.1), false);
  assert.equal(shouldMountImageOnMobile(true, 300, 200, 0.4), true);

  // iPhone at 10% zoom: small 420x540 card (54px) -> simplified; huge 1400x800 card (140px) -> visible
  assert.equal(shouldUseSimplifiedMobileCard(true, 420, 540, 0.1, false), true);
  assert.equal(shouldUseSimplifiedMobileCard(true, 420, 540, 0.1, true), false);
  assert.equal(shouldUseSimplifiedMobileCard(true, 1400, 800, 0.1, false), false);
  assert.equal(shouldUseSimplifiedMobileCard(true, 420, 540, 0.35, false), false);

  // Mobile always uses auto text-rendering (never geometricPrecision)
  assert.equal(getMobileSafeTextRendering(true, 'geometricPrecision'), 'auto');
  assert.equal(getMobileSafeTextRendering(true, 'auto'), 'auto');

  // Mobile viewers never duplicate board state into IndexedDB; mobile editors cap at 2MB
  assert.equal(shouldPersistDocToIndexedDb(true, true, 100_000), false);
  assert.equal(shouldPersistDocToIndexedDb(true, false, 500_000), true);
  assert.equal(shouldPersistDocToIndexedDb(true, false, 3_000_000), false);
  assert.equal(shouldPersistDocToIndexedDb(false, false, 10_000_000), true);
});

