/**
 * Safe browser storage, cookie, header, and history helpers for iOS WebKit
 * (Safari, Chrome iOS, Google App WKWebView, Private Browsing, and restricted
 * cookie/storage environments where direct localStorage/sessionStorage access
 * throws SecurityError and aborts module evaluation).
 */

export function safeGetLocal(key: string): string | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function safeSetLocal(key: string, value: string): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function safeRemoveLocal(key: string): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export function safeGetSession(key: string): string | null {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

export function safeSetSession(key: string, value: string): boolean {
  try {
    if (typeof sessionStorage === 'undefined') return false;
    sessionStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function safeRemoveSession(key: string): boolean {
  try {
    if (typeof sessionStorage === 'undefined') return false;
    sessionStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export function safeGetDocumentCookie(): string {
  try {
    if (typeof document === 'undefined') return '';
    return document.cookie || '';
  } catch {
    return '';
  }
}

/**
 * Ensures an HTTP header value only contains ISO-8859-1 characters without
 * CR/LF control characters. Fetch's Headers.set() throws a TypeError in WebKit
 * and Chromium whenever a header contains non-Latin-1 code points (e.g. Cyrillic).
 */
export function safeHeaderValue(value: string): string {
  const cleaned = String(value || '').replace(/[\r\n]+/g, ' ').trim();
  if (!cleaned) return '';
  let needsEncoding = false;
  for (let i = 0; i < cleaned.length; i++) {
    const code = cleaned.charCodeAt(i);
    if (code < 0x20 || code > 0xff) {
      needsEncoding = true;
      break;
    }
  }
  return needsEncoding ? encodeURIComponent(cleaned) : cleaned;
}

export function safeReplaceUrlPath(url: string): void {
  try {
    if (typeof window !== 'undefined' && window.history && typeof window.history.replaceState === 'function') {
      window.history.replaceState(null, '', url);
    }
  } catch {
    // Ignore SecurityError in sandboxed WebViews or opaque origins
  }
}

export function safeCopyText(text: string): boolean {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(text).catch(() => {});
      return true;
    }
  } catch {}
  try {
    if (typeof document !== 'undefined' && document.body) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    }
  } catch {}
  return false;
}
