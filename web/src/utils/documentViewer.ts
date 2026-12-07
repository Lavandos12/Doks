export type DocumentRenderKind =
  | 'pdf'
  | 'spreadsheet'
  | 'code'
  | 'plaintext'
  | 'markdown'
  | 'binary';

export interface DocSheetLayout {
  fontSizePx: number;
  padY: number;
  padX: number;
  lineHeight: number;
}

export interface ParsedWorkbookData {
  sheets: { name: string; data: string[][] }[];
}

const HASH_64_RE = /^[a-f0-9]{64}$/i;

const CODE_EXTENSIONS = new Set([
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx',
  'py', 'rb', 'go', 'rs', 'java', 'kt', 'swift', 'c', 'h', 'cpp', 'hpp', 'cs', 'php',
  'json', 'yaml', 'yml', 'toml', 'ini', 'env', 'xml', 'sql', 'graphql',
  'html', 'htm', 'css', 'scss', 'less', 'sh', 'bash', 'zsh', 'ps1', 'bat', 'dockerfile'
]);

const PLAINTEXT_EXTENSIONS = new Set([
  'txt', 'log', 'cfg', 'conf', 'gitignore', 'editorconfig', 'license'
]);

const MARKDOWN_DOC_EXTENSIONS = new Set([
  'md', 'markdown', 'mdx',
  'docx', 'doc', 'odt', 'rtf', 'pptx', 'ppt', 'odp', 'ods'
]);

const EXTRACTABLE_EXTENSIONS = new Set([
  'pdf', 'docx', 'doc', 'xlsx', 'xls', 'csv', 'tsv', 'ods', 'odt', 'odp',
  'pptx', 'ppt', 'rtf', 'md', 'markdown', 'mdx', 'txt', 'log',
  ...CODE_EXTENSIONS
]);

export function getFileExtension(fileName?: string): string {
  if (!fileName) return '';
  const base = fileName.split(/[\\/]/).pop() || '';
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === base.length - 1) return '';
  return base.slice(dotIdx + 1).toLowerCase();
}

export function isExtractableDocumentFile(fileName?: string): boolean {
  const ext = getFileExtension(fileName);
  return ext.length > 0 && EXTRACTABLE_EXTENSIONS.has(ext);
}

/**
 * Parses workbook JSON (`{ sheets: [...] }`) or 2D array JSON (`[[...]]`) from extractedText.
 * Returns null if extractedText is not valid tabular data.
 */
export function parseWorkbookFromExtractedText(extractedText?: string): ParsedWorkbookData | null {
  if (!extractedText) return null;
  const trimmed = extractedText.trim();
  if (!trimmed) return null;

  if (trimmed.includes('"sheets"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && Array.isArray(parsed.sheets) && parsed.sheets.length > 0) {
        const validSheets: { name?: unknown; data: string[][] }[] = parsed.sheets.filter(
          (s: unknown): s is { name?: unknown; data: string[][] } =>
            Boolean(s && typeof s === 'object' && Array.isArray((s as { data?: unknown }).data))
        );
        if (validSheets.length > 0) {
          return {
            sheets: validSheets.map((s: { name?: unknown; data: string[][] }, idx: number) => ({
              name: typeof s.name === 'string' && s.name.trim() ? s.name : `Sheet ${idx + 1}`,
              data: s.data
            }))
          };
        }
      }
    } catch {
      // Not JSON workbook
    }
  }

  if (trimmed.startsWith('[[')) {
    try {
      const rawMatrix = JSON.parse(trimmed);
      if (Array.isArray(rawMatrix) && rawMatrix.length > 0 && Array.isArray(rawMatrix[0])) {
        return {
          sheets: [{ name: 'Sheet 1', data: rawMatrix }]
        };
      }
    } catch {
      // Not JSON matrix
    }
  }

  return null;
}

/**
 * Classifies how a file node should be rendered inside the canvas document card.
 */
export function classifyDocumentKind(
  fileName?: string,
  mimeType?: string,
  extractedText?: string
): DocumentRenderKind {
  const ext = getFileExtension(fileName);
  const mime = (mimeType || '').toLowerCase();

  if (ext === 'pdf' || mime === 'application/pdf') {
    return 'pdf';
  }

  if (parseWorkbookFromExtractedText(extractedText)) {
    return 'spreadsheet';
  }

  if (CODE_EXTENSIONS.has(ext)) {
    return 'code';
  }

  if (PLAINTEXT_EXTENSIONS.has(ext) || mime === 'text/plain') {
    return 'plaintext';
  }

  if (MARKDOWN_DOC_EXTENSIONS.has(ext) || mime === 'text/markdown') {
    return 'markdown';
  }

  if (extractedText && extractedText.trim().length > 0) {
    return 'plaintext';
  }

  return 'binary';
}

/**
 * Resolves the cleanest source URL for PDF rendering.
 * Prefers the HTTP `/api/attachments/:hash` endpoint (supports Range requests,
 * avoids multi-MB base64 decode bloat in browser memory), falling back to safe data/blob URLs.
 */
export function resolvePdfSourceUrl(fileDataUrl?: string, fileHash?: string): string | undefined {
  if (fileHash && HASH_64_RE.test(fileHash.trim())) {
    return `/api/attachments/${fileHash.trim()}`;
  }
  if (fileDataUrl) {
    const trimmed = fileDataUrl.trim();
    if (
      trimmed.startsWith('blob:') ||
      /^\/api\/attachments\/[a-f0-9]{64}(?:\?.*)?$/i.test(trimmed) ||
      /^https?:\/\//i.test(trimmed) ||
      /^data:application\/pdf;base64,/i.test(trimmed)
    ) {
      return trimmed;
    }
  }
  return undefined;
}

/**
 * Appends standard Chromium/Firefox/Edge PDF viewer fragment parameters so
 * native iframe fallback opens cleanly fitted to width without sidebars or toolbars.
 */
export function buildPdfIframeUrl(url?: string): string | undefined {
  if (!url) return undefined;
  const trimmed = url.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('data:')) {
    return trimmed;
  }
  const base = trimmed.split('#')[0];
  return `${base}#toolbar=0&navpanes=0&scrollbar=1&view=FitH`;
}

/**
 * Computes responsive paper-sheet typography and padding for fluid-width documents.
 * Avoids CSS transform: scale() layout mismatch where scrollHeight breaks when
 * cards are resized narrower or wider than DOC_BASE_WIDTH.
 */
export function computeDocSheetLayout(cardWidth: number): DocSheetLayout {
  const safeW = Number.isFinite(cardWidth) && cardWidth > 0 ? cardWidth : 420;
  const ratio = Math.max(0.65, Math.min(1.25, safeW / 540));
  const fontSizePx = Math.round(Math.max(12.5, Math.min(17.5, 14 * ratio)) * 10) / 10;
  const padX = Math.round(Math.max(16, Math.min(44, safeW * 0.065)));
  const padY = Math.round(Math.max(16, Math.min(36, safeW * 0.055)));
  return {
    fontSizePx,
    padY,
    padX,
    lineHeight: 1.62
  };
}

/**
 * Computes crisp canvas pixel ratio for PDF page rendering based on card display width
 * and browser devicePixelRatio, preventing blurry upscaling while capping GPU/RAM cost.
 */
export function computePdfRenderPixelRatio(devicePixelRatio: number, pageWidthCssPx: number): number {
  const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  const safeW = Number.isFinite(pageWidthCssPx) && pageWidthCssPx > 0 ? pageWidthCssPx : 400;
  // Render at least 1.75x on standard displays so text remains sharp even when zoomed in slightly
  const targetRatio = Math.max(1.75, Math.min(2.75, dpr * 1.5));
  // Cap backing store width to 2400px per page so very wide cards don't blow canvas memory
  const maxRatioByWidth = 2400 / safeW;
  return Math.max(1, Math.min(targetRatio, maxRatioByWidth));
}

export function formatCodeLanguageLabel(fileName?: string): string {
  const ext = getFileExtension(fileName);
  if (!ext) return 'TEXT';
  return ext.toUpperCase();
}
