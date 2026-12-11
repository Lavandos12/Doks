/**
 * Pure sanitization helpers for SVG board export.
 * Prevents XML/script injection when exporting user-authored nodes, paths, colors, and coordinates.
 */

const SAFE_HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const SAFE_RGB_COLOR_RE = /^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/;
const SAFE_HSL_COLOR_RE = /^hsla?\(\s*\d{1,3}\s*,\s*\d{1,3}%\s*,\s*\d{1,3}%(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/;
const SAFE_NAMED_COLOR_RE = /^[a-zA-Z]{3,20}$/;

/**
 * Escapes characters with special meaning in XML text and attribute contexts.
 */
export function escapeSvgXml(input: unknown): string {
  if (typeof input !== 'string') return '';
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Validates an SVG color string against strict hex, rgb/rgba, hsl/hsla, or simple named colors.
 * Falls back to a safe default hex color on any untrusted or malformed input.
 */
export function sanitizeSvgColor(input: unknown, fallback: string = '#818cf8'): string {
  const safeFallback = SAFE_HEX_COLOR_RE.test(fallback) ? fallback : '#818cf8';
  if (typeof input !== 'string') return safeFallback;
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > 64) return safeFallback;
  if (
    SAFE_HEX_COLOR_RE.test(trimmed) ||
    SAFE_RGB_COLOR_RE.test(trimmed) ||
    SAFE_HSL_COLOR_RE.test(trimmed) ||
    SAFE_NAMED_COLOR_RE.test(trimmed)
  ) {
    return trimmed;
  }
  return safeFallback;
}

/**
 * Strips any character outside the valid SVG path `d` grammar (commands, numbers, separators).
 * Prevents attribute breakout such as `"><script>...` inside `<path d="...">`.
 */
export function sanitizeSvgPathData(input: unknown): string {
  if (typeof input !== 'string') return '';
  // Valid SVG path commands: M m L l H h V v C c S s Q q T t A a Z z, plus digits, ., +, -, e/E, comma, whitespace
  const cleaned = input.replace(/[^MmLlHhVvCcSsQqTtAaZz0-9.,+\-\s]/g, '').trim();
  return cleaned;
}

/**
 * Coerces a numeric SVG attribute value to a finite number, clamped to safe bounds.
 */
export function sanitizeSvgNumber(input: unknown, fallback: number = 0): number {
  const num = typeof input === 'number' ? input : Number(input);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(-1e6, Math.min(1e6, Math.round(num * 100) / 100));
}
