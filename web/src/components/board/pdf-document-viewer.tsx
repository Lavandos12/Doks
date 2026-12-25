import { h } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  installBrowserPolyfills,
  isPointerOnVerticalScrollbar,
  safeDisposeResource
} from '../../utils/browserPolyfills.js';
import {
  clampCanvasDimensions,
  computePdfRenderBudget,
  isConstrainedMobileBrowser,
  releaseCanvasMemory,
  type PdfRenderBudget
} from '../../utils/mobileMemory.js';

type PdfJsModule = typeof import('pdfjs-dist/legacy/build/pdf.mjs');
type PDFDocumentProxy = Awaited<ReturnType<PdfJsModule['getDocument']>['promise']>;
type PDFPageProxy = Awaited<ReturnType<PDFDocumentProxy['getPage']>>;
type RenderTask = ReturnType<PDFPageProxy['render']>;

let pdfJsPromise: Promise<PdfJsModule> | null = null;

function loadPdfJs(): Promise<PdfJsModule> {
  if (!pdfJsPromise) {
    pdfJsPromise = (async () => {
      installBrowserPolyfills();
      const [mod, workerMod] = await Promise.all([
        import('pdfjs-dist/legacy/build/pdf.mjs'),
        // @ts-ignore Vite resolves ?url into a static worker asset URL at dev and build time
        import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')
      ]);
      if (workerMod && typeof workerMod.default === 'string' && workerMod.default) {
        const rawWorkerUrl = workerMod.default;
        let finalWorkerSrc = rawWorkerUrl;
        // Inject Promise.withResolvers polyfill inside the PDF.js module worker scope so
        // pdfjs-dist@4.10.38 never crashes on iOS Safari < 17.4 where main-thread polyfills do not reach Workers.
        if (
          typeof window !== 'undefined' &&
          typeof Blob !== 'undefined' &&
          typeof URL !== 'undefined' &&
          typeof URL.createObjectURL === 'function'
        ) {
          try {
            const absWorkerUrl = new URL(rawWorkerUrl, window.location.href).href;
            const bootstrap =
              'if(typeof Promise!=="undefined"&&typeof Promise.withResolvers!=="function"){' +
              'Promise.withResolvers=function(){var r,j;var p=new this(function(a,b){r=a;j=b;});return{promise:p,resolve:r,reject:j};};' +
              '}\nimport ' + JSON.stringify(absWorkerUrl) + ';\n';
            finalWorkerSrc = URL.createObjectURL(new Blob([bootstrap], { type: 'text/javascript' }));
          } catch {
            finalWorkerSrc = rawWorkerUrl;
          }
        }
        mod.GlobalWorkerOptions.workerSrc = finalWorkerSrc;
      }
      return mod;
    })().catch((err) => {
      // Allow retrying on transient network/module load failures
      pdfJsPromise = null;
      throw err;
    });
  }
  return pdfJsPromise;
}

function decodeBase64PdfDataUrl(dataUrl: string): Uint8Array | null {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return null;
  try {
    const b64 = dataUrl.slice(commaIdx + 1);
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

interface PdfPageSlotProps {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  targetWidth: number;
  aspectRatio: number;
  scrollRoot: HTMLDivElement | null;
  budget: PdfRenderBudget;
}

function PdfPageSlot({ pdfDoc, pageNumber, targetWidth, aspectRatio, scrollRoot, budget }: PdfPageSlotProps) {
  const slotRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [isNearViewport, setIsNearViewport] = useState(pageNumber <= budget.initialRenderPages);
  const [hasRendered, setHasRendered] = useState(false);

  // Release GPU backing-store memory when page unmounts (critical on iOS WebKit)
  useEffect(() => {
    return () => {
      releaseCanvasMemory(canvasRef.current);
    };
  }, []);

  useEffect(() => {
    const el = slotRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setIsNearViewport(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setIsNearViewport(true);
          } else if (budget.unloadOffscreenPages) {
            setIsNearViewport(false);
            setHasRendered(false);
            releaseCanvasMemory(canvasRef.current);
          }
        }
      },
      {
        root: scrollRoot || undefined,
        rootMargin: `${budget.observerMarginPx}px 0px`
      }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [scrollRoot, budget.unloadOffscreenPages, budget.observerMarginPx]);

  useEffect(() => {
    if (!isNearViewport) return;
    let cancelled = false;
    let renderTask: RenderTask | null = null;
    let activePage: PDFPageProxy | null = null;

    const renderPage = async () => {
      let bufferCanvas: HTMLCanvasElement | null = null;
      try {
        const page = await pdfDoc.getPage(pageNumber);
        activePage = page;
        if (cancelled) return;
        const canvas = canvasRef.current;
        if (!canvas) return;

        const baseViewport = page.getViewport({ scale: 1 });
        const displayWidth = Math.max(200, targetWidth);
        const rawCssScale = displayWidth / Math.max(1, baseViewport.width);
        const rawScale = rawCssScale * budget.pixelRatio;
        const rawViewport = page.getViewport({ scale: rawScale });
        const clamped = clampCanvasDimensions(rawViewport.width, rawViewport.height, budget.maxCanvasPixels);
        const clampedScale = rawScale * (clamped.width / Math.max(1, rawViewport.width));
        const renderViewport = page.getViewport({ scale: clampedScale });

        const targetPixelW = Math.max(1, Math.floor(renderViewport.width));
        const targetPixelH = Math.max(1, Math.floor(renderViewport.height));

        if (budget.useOffscreenBuffer) {
          // Desktop: offscreen canvas prevents white flash during resize, then immediately freed
          bufferCanvas = document.createElement('canvas');
          bufferCanvas.width = targetPixelW;
          bufferCanvas.height = targetPixelH;
          const bufferCtx = bufferCanvas.getContext('2d', { alpha: false });
          if (!bufferCtx) return;

          bufferCtx.fillStyle = '#ffffff';
          bufferCtx.fillRect(0, 0, targetPixelW, targetPixelH);

          renderTask = page.render({
            canvasContext: bufferCtx,
            viewport: renderViewport
          });
          await renderTask.promise;
          if (cancelled) return;

          canvas.width = targetPixelW;
          canvas.height = targetPixelH;
          const mainCtx = canvas.getContext('2d', { alpha: false });
          if (mainCtx) {
            mainCtx.drawImage(bufferCanvas, 0, 0);
          }
          releaseCanvasMemory(bufferCanvas);
          bufferCanvas = null;
        } else {
          // Mobile / iOS WebKit: render directly into visible canvas to halve peak GPU memory
          canvas.width = targetPixelW;
          canvas.height = targetPixelH;
          const mainCtx = canvas.getContext('2d', { alpha: false });
          if (!mainCtx) return;

          mainCtx.fillStyle = '#ffffff';
          mainCtx.fillRect(0, 0, targetPixelW, targetPixelH);

          renderTask = page.render({
            canvasContext: mainCtx,
            viewport: renderViewport
          });
          await renderTask.promise;
          if (cancelled) return;
        }

        setHasRendered(true);
        // Drop decoded per-page intermediate buffers after rasterizing to canvas
        safeDisposeResource(() => (page as any).cleanup?.());
      } catch (err: any) {
        if (err?.name === 'RenderingCancelledException' || cancelled) return;
      } finally {
        if (bufferCanvas) {
          releaseCanvasMemory(bufferCanvas);
          bufferCanvas = null;
        }
      }
    };

    renderPage();

    return () => {
      cancelled = true;
      if (renderTask) {
        safeDisposeResource(() => renderTask?.cancel());
      }
      if (activePage) {
        safeDisposeResource(() => (activePage as any).cleanup?.());
      }
    };
  }, [pdfDoc, pageNumber, targetWidth, isNearViewport, budget]);

  const estimatedHeight = Math.max(120, Math.round(targetWidth * aspectRatio));

  return (
    <div
      ref={slotRef}
      class="pdf-page-sheet"
      data-pdf-page={pageNumber}
      style={{
        width: '100%',
        minHeight: hasRendered ? undefined : `${estimatedHeight}px`,
        aspectRatio: `${1 / Math.max(0.2, aspectRatio)}`
      }}
    >
      <canvas
        ref={canvasRef}
        class="pdf-page-canvas"
        aria-label={`Page ${pageNumber}`}
      />
      {!hasRendered && (
        <div class="pdf-page-skeleton" aria-hidden="true">
          <span>{pageNumber}</span>
        </div>
      )}
    </div>
  );
}

export interface PdfDocumentViewerProps {
  src: string;
  fallbackSrc?: string;
  title: string;
  cardWidth: number;
  onWheelCheck?: (el: HTMLElement, deltaX: number, deltaY: number) => boolean;
  onPageInfo?: (info: { currentPage: number; totalPages: number }) => void;
  onLoadError?: () => void;
}

export function PdfDocumentViewer({
  src,
  fallbackSrc,
  title,
  cardWidth,
  onWheelCheck,
  onPageInfo,
  onLoadError
}: PdfDocumentViewerProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [pageRatios, setPageRatios] = useState<number[]>([]);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadFailed, setLoadFailed] = useState<boolean>(false);
  const [renderWidth, setRenderWidth] = useState<number>(() => Math.max(240, Math.round(cardWidth - 28)));
  const resizeTimerRef = useRef<number | null>(null);
  const isMobile = useMemo(() => isConstrainedMobileBrowser(), []);
  const budget = useMemo(
    () =>
      computePdfRenderBudget({
        isMobile,
        devicePixelRatio: typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
        pageWidthCssPx: renderWidth
      }),
    [isMobile, renderWidth]
  );

  // Debounce width updates so resizing the card stays silky smooth and re-renders crisp on settle
  useEffect(() => {
    const el = scrollRef.current;
    const computeInnerWidth = () => {
      const measured = el ? el.clientWidth - 24 : cardWidth - 28;
      return Math.max(220, Math.round(measured));
    };

    const scheduleWidthUpdate = () => {
      const next = computeInnerWidth();
      if (resizeTimerRef.current !== null) {
        window.clearTimeout(resizeTimerRef.current);
      }
      resizeTimerRef.current = window.setTimeout(() => {
        setRenderWidth((prev) => (Math.abs(prev - next) >= 12 ? next : prev));
      }, 110);
    };

    scheduleWidthUpdate();

    if (!el || typeof ResizeObserver === 'undefined') {
      return () => {
        if (resizeTimerRef.current !== null) window.clearTimeout(resizeTimerRef.current);
      };
    }

    const ro = new ResizeObserver(scheduleWidthUpdate);
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (resizeTimerRef.current !== null) window.clearTimeout(resizeTimerRef.current);
    };
  }, [cardWidth]);

  useEffect(() => {
    let destroyed = false;
    let activeDoc: PDFDocumentProxy | null = null;
    let activeTask: ReturnType<PdfJsModule['getDocument']> | null = null;

    const loadFromSource = async (pdfjsLib: PdfJsModule, urlToLoad: string): Promise<PDFDocumentProxy> => {
      if (urlToLoad.startsWith('data:')) {
        const bytes = decodeBase64PdfDataUrl(urlToLoad);
        if (!bytes) throw new Error('Invalid base64 PDF data URL');
        activeTask = pdfjsLib.getDocument({
          data: bytes,
          disableAutoFetch: isMobile
        });
      } else {
        activeTask = pdfjsLib.getDocument({
          url: urlToLoad,
          withCredentials: true,
          disableAutoFetch: isMobile
        });
      }
      return await activeTask.promise;
    };

    const run = async () => {
      setLoading(true);
      setLoadFailed(false);
      setPdfDoc(null);
      setPageRatios([]);
      setCurrentPage(1);

      try {
        const pdfjsLib = await loadPdfJs();
        if (destroyed) return;

        let doc: PDFDocumentProxy;
        try {
          doc = await loadFromSource(pdfjsLib, src);
        } catch (primaryErr) {
          if (fallbackSrc && fallbackSrc !== src) {
            doc = await loadFromSource(pdfjsLib, fallbackSrc);
          } else {
            throw primaryErr;
          }
        }
        if (destroyed) {
          safeDisposeResource(() => doc.cleanup());
          return;
        }
        activeDoc = doc;

        // Read first page aspect ratio; on mobile only probe page 1 to keep memory tiny
        const numPages = doc.numPages;
        const firstPage = await doc.getPage(1);
        const firstVp = firstPage.getViewport({ scale: 1 });
        const defaultRatio = firstVp.height / Math.max(1, firstVp.width);

        const ratios: number[] = new Array(numPages).fill(defaultRatio);
        const probeLimit = isMobile ? 1 : Math.min(numPages, 6);
        for (let p = 2; p <= probeLimit; p++) {
          try {
            const pg = await doc.getPage(p);
            const vp = pg.getViewport({ scale: 1 });
            ratios[p - 1] = vp.height / Math.max(1, vp.width);
          } catch {
            // Keep defaultRatio
          }
        }

        if (destroyed) {
          safeDisposeResource(() => doc.cleanup());
          return;
        }

        setPageRatios(ratios);
        setPdfDoc(doc);
        setLoading(false);
        onPageInfo?.({ currentPage: 1, totalPages: numPages });
      } catch {
        if (destroyed) return;
        setLoading(false);
        setLoadFailed(true);
        onLoadError?.();
      }
    };

    run();

    return () => {
      destroyed = true;
      safeDisposeResource(() => activeTask?.destroy());
      safeDisposeResource(() => activeDoc?.cleanup());
    };
  }, [src, fallbackSrc, isMobile]);

  const handleScroll = () => {
    const container = scrollRef.current;
    if (!container || pageRatios.length === 0) return;
    const slots = container.querySelectorAll<HTMLElement>('[data-pdf-page]');
    const containerTop = container.getBoundingClientRect().top;
    const containerMid = containerTop + container.clientHeight * 0.35;
    let bestPage = 1;
    let bestDist = Number.POSITIVE_INFINITY;

    slots.forEach((slot) => {
      const rect = slot.getBoundingClientRect();
      const mid = rect.top + rect.height / 2;
      const dist = Math.abs(mid - containerMid);
      if (dist < bestDist) {
        bestDist = dist;
        const p = Number(slot.dataset.pdfPage || '1');
        if (Number.isFinite(p) && p >= 1) bestPage = p;
      }
    });

    if (bestPage !== currentPage) {
      setCurrentPage(bestPage);
      onPageInfo?.({ currentPage: bestPage, totalPages: pageRatios.length });
    }
  };

  const totalPages = pageRatios.length;

  return (
    <div
      class="pdf-viewer-root"
      data-testid="pdf-canvas-viewer"
      data-pdf-pages={totalPages}
      data-pdf-current-page={currentPage}
      data-pdf-mobile-budget={isMobile ? '1' : '0'}
      aria-label={title}
    >
      <div
        ref={scrollRef}
        class="pdf-pages-scroll-container scrollable-card-content"
        onScroll={handleScroll}
        onWheel={(e) => {
          if (!e.ctrlKey && !e.metaKey && (!onWheelCheck || onWheelCheck(e.currentTarget, e.deltaX, e.deltaY))) {
            e.stopPropagation();
          }
        }}
        onMouseDown={(e) => {
          // Only stop propagation when dragging the vertical scrollbar thumb so clicking
          // the PDF body still allows selecting, unlocking, erasing, or deleting the card.
          if (isPointerOnVerticalScrollbar(e.currentTarget, e.clientX)) {
            e.stopPropagation();
          }
        }}
      >
        {loading && (
          <div class="pdf-viewer-loading" role="status">
            <div class="pdf-loading-sheet" />
            <span class="pdf-loading-label">Loading PDF...</span>
          </div>
        )}
        {!loading && loadFailed && (
          <div class="pdf-viewer-error" role="alert">
            <span>Unable to render PDF pages</span>
          </div>
        )}
        {!loading && pdfDoc && totalPages > 0 && (
          <div class="pdf-pages-stack">
            {isMobile ? (
              <PdfPageSlot
                key={`mobile-page-${currentPage}`}
                pdfDoc={pdfDoc}
                pageNumber={currentPage}
                targetWidth={renderWidth}
                aspectRatio={pageRatios[currentPage - 1] || 1.414}
                scrollRoot={null}
                budget={budget}
              />
            ) : (
              pageRatios.map((ratio, idx) => (
                <PdfPageSlot
                  key={`${idx + 1}`}
                  pdfDoc={pdfDoc}
                  pageNumber={idx + 1}
                  targetWidth={renderWidth}
                  aspectRatio={ratio}
                  scrollRoot={scrollRef.current}
                  budget={budget}
                />
              ))
            )}
          </div>
        )}
      </div>

      {!loading && totalPages > 0 && (
        <div class="pdf-page-indicator" aria-live="polite" style={isMobile && totalPages > 1 ? { pointerEvents: 'auto', display: 'inline-flex', alignItems: 'center', gap: '8px' } : undefined}>
          {isMobile && totalPages > 1 && (
            <button
              type="button"
              disabled={currentPage <= 1}
              onClick={(e) => {
                e.stopPropagation();
                const next = Math.max(1, currentPage - 1);
                setCurrentPage(next);
                onPageInfo?.({ currentPage: next, totalPages });
              }}
              style={{ background: 'transparent', border: 'none', color: '#e2e8f0', cursor: 'pointer', padding: '0 4px', fontSize: '12px' }}
              aria-label="Previous page"
            >
              ‹
            </button>
          )}
          <span>{currentPage} / {totalPages}</span>
          {isMobile && totalPages > 1 && (
            <button
              type="button"
              disabled={currentPage >= totalPages}
              onClick={(e) => {
                e.stopPropagation();
                const next = Math.min(totalPages, currentPage + 1);
                setCurrentPage(next);
                onPageInfo?.({ currentPage: next, totalPages });
              }}
              style={{ background: 'transparent', border: 'none', color: '#e2e8f0', cursor: 'pointer', padding: '0 4px', fontSize: '12px' }}
              aria-label="Next page"
            >
              ›
            </button>
          )}
        </div>
      )}
    </div>
  );
}
