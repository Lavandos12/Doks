/**
 * Decodes raw bytes from a text file (.txt, .md, .log, .csv, code files) into a clean UTF-8 string.
 * Supports:
 * - UTF-8 with or without BOM
 * - UTF-16LE / UTF-16BE with BOM (common on Windows Notepad)
 * - Windows-1251 (CP1251) fallback for legacy Russian/Cyrillic .txt files
 */
export function decodeTextBuffer(input: Uint8Array | ArrayBuffer): string {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length === 0) return '';

  // 1. UTF-8 BOM (EF BB BF)
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return normalizeDecodedText(new TextDecoder('utf-8').decode(bytes.subarray(3)));
  }

  // 2. UTF-16LE BOM (FF FE)
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    try {
      return normalizeDecodedText(new TextDecoder('utf-16le').decode(bytes.subarray(2)));
    } catch {
      // Fall through
    }
  }

  // 3. UTF-16BE BOM (FE FF)
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    try {
      return normalizeDecodedText(new TextDecoder('utf-16be').decode(bytes.subarray(2)));
    } catch {
      // Fall through
    }
  }

  // 4. Heuristic BOM-less UTF-16LE / UTF-16BE detection (even length, frequent zero bytes on one parity)
  if (bytes.length >= 4 && bytes.length % 2 === 0) {
    const sampleLen = Math.min(bytes.length, 512);
    let evenZeros = 0;
    let oddZeros = 0;
    for (let i = 0; i < sampleLen; i += 2) {
      if (bytes[i] === 0) evenZeros++;
      if (bytes[i + 1] === 0) oddZeros++;
    }
    const pairs = sampleLen / 2;
    if (oddZeros > pairs * 0.35 && evenZeros < pairs * 0.05) {
      try {
        return normalizeDecodedText(new TextDecoder('utf-16le').decode(bytes));
      } catch {
        // Fall through
      }
    } else if (evenZeros > pairs * 0.35 && oddZeros < pairs * 0.05) {
      try {
        return normalizeDecodedText(new TextDecoder('utf-16be').decode(bytes));
      } catch {
        // Fall through
      }
    }
  }

  // 5. Strict UTF-8 first
  try {
    return normalizeDecodedText(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    // Not valid UTF-8 — likely Windows-1251 (CP1251) or legacy single-byte encoding
  }

  // 6. Windows-1251 fallback (Cyrillic Notepad .txt files)
  try {
    return normalizeDecodedText(new TextDecoder('windows-1251').decode(bytes));
  } catch {
    // Minimal runtime without windows-1251 ICU data
  }

  // 7. Non-fatal UTF-8 last resort
  return normalizeDecodedText(new TextDecoder('utf-8').decode(bytes));
}

function normalizeDecodedText(text: string): string {
  return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

const TEXT_EXTRACTABLE_EXT_RE =
  /\.(txt|md|markdown|mdx|log|ini|cfg|conf|env|toml|json|xml|yaml|yml|js|mjs|cjs|jsx|ts|tsx|py|rb|go|rs|java|c|cpp|h|hpp|cs|php|html|htm|css|scss|less|sql|sh|bash|zsh|bat|ps1|dockerfile|gitignore)$/i;

export function isPlainTextFileName(fileName?: string, mimeType?: string): boolean {
  if (fileName && TEXT_EXTRACTABLE_EXT_RE.test(fileName.trim())) {
    return true;
  }
  if (mimeType && mimeType.toLowerCase().startsWith('text/')) {
    return true;
  }
  return false;
}
