import zlib from 'node:zlib';
import {
  cleanWordXmlToMarkdown,
  extractTextFromDocxBuffer,
  extractTextFromLegacyDocBuffer
} from './docx-extractor.js';

export { cleanWordXmlToMarkdown, extractTextFromDocxBuffer, extractTextFromLegacyDocBuffer };

/**
 * Unescapes standard XML entities.
 */
function unescapeXml(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#([0-9]+);/g, (_, d) => String.fromCharCode(parseInt(d, 10)));
}

/**
 * Universal zero-dependency ZIP reader for OpenXML (.docx, .xlsx, .pptx)
 * and OpenDocument (.odt, .ods, .odp) containers.
 */
function readZipEntry(buf: Buffer, matcher: (filename: string) => boolean): string[] {
  const results: string[] = [];
  try {
    let eocdOffset = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
      if (buf.readUInt32LE(i) === 0x06054b50) {
        eocdOffset = i;
        break;
      }
    }
    if (eocdOffset === -1) return results;

    const cdOffset = buf.readUInt32LE(eocdOffset + 16);
    const cdEntries = Math.min(buf.readUInt16LE(eocdOffset + 10), 2048);
    if (cdOffset >= buf.length) return results;
    let ptr = cdOffset;

    for (let e = 0; e < cdEntries && ptr + 46 <= buf.length; e++) {
      if (buf.readUInt32LE(ptr) !== 0x02014b50) break;
      const method = buf.readUInt16LE(ptr + 10);
      const compSize = buf.readUInt32LE(ptr + 20);
      const nameLen = buf.readUInt16LE(ptr + 28);
      const extraLen = buf.readUInt16LE(ptr + 30);
      const commentLen = buf.readUInt16LE(ptr + 32);
      const localHeaderOffset = buf.readUInt32LE(ptr + 42);
      if (ptr + 46 + nameLen > buf.length) break;
      const name = buf.toString('utf8', ptr + 46, ptr + 46 + nameLen);

      if (matcher(name) && localHeaderOffset + 30 <= buf.length) {
        const lNameLen = buf.readUInt16LE(localHeaderOffset + 26);
        const lExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
        const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
        if (dataStart >= 0 && dataStart + compSize <= buf.length) {
          const slice = buf.subarray(dataStart, dataStart + compSize);
          const raw =
            method === 8
              ? zlib.inflateRawSync(slice, { maxOutputLength: 8 * 1024 * 1024 })
              : slice;
          results.push(raw.toString('utf8'));
        }
      }
      const nextPtr = ptr + 46 + nameLen + extraLen + commentLen;
      if (nextPtr <= ptr) break;
      ptr = nextPtr;
    }
  } catch {}
  return results;
}

export function extractTextFromDocx(buf: Buffer): string {
  return extractTextFromDocxBuffer(buf);
}

export function extractTextFromOdf(buf: Buffer): string {
  const xmls = readZipEntry(buf, (name) => name === 'content.xml');
  return xmls.length > 0 ? cleanXmlText(xmls[0]) : '';
}

/**
 * Zero-dependency ZIP directory parser mapping filenames to inflated XML strings.
 */
function readZipEntriesMap(buf: Buffer, matcher: (filename: string) => boolean): Map<string, string> {
  const map = new Map<string, string>();
  try {
    let eocdOffset = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
      if (buf.readUInt32LE(i) === 0x06054b50) {
        eocdOffset = i;
        break;
      }
    }
    if (eocdOffset === -1) return map;

    const cdOffset = buf.readUInt32LE(eocdOffset + 16);
    const cdEntries = Math.min(buf.readUInt16LE(eocdOffset + 10), 2048);
    if (cdOffset >= buf.length) return map;
    let ptr = cdOffset;

    for (let e = 0; e < cdEntries && ptr + 46 <= buf.length; e++) {
      if (buf.readUInt32LE(ptr) !== 0x02014b50) break;
      const method = buf.readUInt16LE(ptr + 10);
      const compSize = buf.readUInt32LE(ptr + 20);
      const nameLen = buf.readUInt16LE(ptr + 28);
      const extraLen = buf.readUInt16LE(ptr + 30);
      const commentLen = buf.readUInt16LE(ptr + 32);
      const localHeaderOffset = buf.readUInt32LE(ptr + 42);
      if (ptr + 46 + nameLen > buf.length) break;
      const rawName = buf.toString('utf8', ptr + 46, ptr + 46 + nameLen);
      const name = rawName.replace(/\\/g, '/');

      if (matcher(name) && localHeaderOffset + 30 <= buf.length) {
        try {
          const lNameLen = buf.readUInt16LE(localHeaderOffset + 26);
          const lExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
          const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
          if (dataStart >= 0 && dataStart + compSize <= buf.length) {
            const slice = buf.subarray(dataStart, dataStart + compSize);
            const raw =
              method === 8
                ? zlib.inflateRawSync(slice, { maxOutputLength: 8 * 1024 * 1024 })
                : slice;
            map.set(name, raw.toString('utf8'));
          }
        } catch {
          // Continue loop even if one entry fails
        }
      }
      const nextPtr = ptr + 46 + nameLen + extraLen + commentLen;
      if (nextPtr <= ptr) break;
      ptr = nextPtr;
    }
  } catch (err) {
    console.error('[OfficeExtractor] ZIP read error:', err);
  }
  return map;
}

/**
 * Converts Excel column letters (e.g. "A", "B", "Z", "AA") to zero-based index.
 */
function colLetterToIndex(colStr: string): number {
  let idx = 0;
  const upper = (colStr || 'A').toUpperCase();
  for (let i = 0; i < upper.length; i++) {
    idx = idx * 26 + (upper.charCodeAt(i) - 64);
  }
  return idx - 1;
}

/**
 * Extracts all worksheets with their exact human-readable names and column-aligned
 * cells from Excel .xlsx files and serializes as a multi-sheet workbook JSON payload.
 */
export function extractTextFromXlsx(buf: Buffer): string {
  let entries: Map<string, string> | undefined;
  try {
    entries = readZipEntriesMap(buf, (name) =>
      name.includes('workbook.xml') ||
      name.includes('sharedStrings.xml') ||
      name.includes('worksheets/sheet')
    );

    // 1. Parse sharedStrings dictionary
    const sharedStrings: string[] = [];
    let sstXml: string | undefined;
    for (const [key, val] of entries) {
      if (key.includes('sharedStrings.xml')) {
        sstXml = val;
        break;
      }
    }
    if (sstXml) {
      const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
      let siMatch: RegExpExecArray | null;
      while ((siMatch = siRegex.exec(sstXml)) !== null) {
        const tMatches = siMatch[1].match(/<t\b[^>]*>([\s\S]*?)<\/t>/g);
        const val = tMatches ? tMatches.map((t) => unescapeXml(t.replace(/<[^>]+>/g, ''))).join('') : '';
        sharedStrings.push(val);
      }
    }

    // 2. Parse workbook relationships (rId -> sheet path)
    const relMap: Record<string, string> = {};
    let relsXml: string | undefined;
    for (const [key, val] of entries) {
      if (key.includes('workbook.xml.rels')) {
        relsXml = val;
        break;
      }
    }
    if (relsXml) {
      const relRegex = /<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g;
      let rMatch: RegExpExecArray | null;
      while ((rMatch = relRegex.exec(relsXml)) !== null) {
        relMap[rMatch[1]] = rMatch[2].replace(/\\/g, '/');
      }
    }

    // 3. Parse sheets list from workbook.xml
    let workbookXml: string | undefined;
    for (const [key, val] of entries) {
      if (key.endsWith('workbook.xml') && !key.includes('.rels')) {
        workbookXml = val;
        break;
      }
    }
    const sheetsMeta: { name: string; target: string }[] = [];
    if (workbookXml) {
      const sheetRegex = /<sheet\b[^>]*name="([^"]+)"[^>]*sheetId="(\d+)"[^>]*(?:r:id="([^"]+)")?/g;
      let sMatch: RegExpExecArray | null;
      while ((sMatch = sheetRegex.exec(workbookXml)) !== null) {
        const name = unescapeXml(sMatch[1]);
        const sheetId = sMatch[2];
        const rId = sMatch[3];
        let target = rId && relMap[rId] ? relMap[rId] : `worksheets/sheet${sheetId}.xml`;
        if (target.startsWith('/')) target = target.slice(1);
        if (!target.startsWith('xl/')) target = `xl/${target}`;
        sheetsMeta.push({ name, target });
      }
    }

    // Fallback: if workbook.xml is absent, scan all sheet entries directly
    if (sheetsMeta.length === 0) {
      for (const key of entries.keys()) {
        if (key.includes('worksheets/sheet')) {
          const matchNum = key.match(/sheet(\d+)\.xml/);
          const baseName = matchNum ? `Sheet ${matchNum[1]}` : 'Sheet 1';
          sheetsMeta.push({ name: baseName, target: key });
        }
      }
    }

    // 4. Parse each worksheet into row/col matrix
    const workbookResult: { name: string; data: string[][] }[] = [];

    for (const meta of sheetsMeta) {
      let sheetXml = entries.get(meta.target);
      if (!sheetXml) {
        for (const [key, val] of entries) {
          if (key === meta.target || key.endsWith(meta.target.replace(/^xl\//, ''))) {
            sheetXml = val;
            break;
          }
        }
      }
      if (!sheetXml) continue;

      const rows: string[][] = [];
      const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
      let rowMatch: RegExpExecArray | null;

      while ((rowMatch = rowRegex.exec(sheetXml)) !== null) {
        const rowContent = rowMatch[1];
        const cellRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
        let cellMatch: RegExpExecArray | null;
        const cellMap: Record<number, string> = {};
        let maxCol = 0;
        let seqCol = 0;

        while ((cellMatch = cellRegex.exec(rowContent)) !== null) {
          const attrs = cellMatch[1];
          const inner = cellMatch[2];

          const rMatch = attrs.match(/\br="([A-Za-z]+)\d+"/);
          const tMatch = attrs.match(/\bt="([a-z]+)"/i);
          const type = tMatch ? tMatch[1].toLowerCase() : '';

          const cIdx = rMatch ? colLetterToIndex(rMatch[1]) : seqCol++;
          maxCol = Math.max(maxCol, cIdx + 1);

          const vMatch = inner.match(/<v>([\s\S]*?)<\/v>/);
          const isMatch = inner.match(/<is>[\s\S]*?<t[^>]*>([\s\S]*?)<\/t>[\s\S]*?<\/is>/);

          let textVal = vMatch ? vMatch[1] : (isMatch ? isMatch[1] : '');
          if (type === 's') {
            const sIdx = parseInt(textVal, 10);
            textVal = (!isNaN(sIdx) && sharedStrings[sIdx] !== undefined) ? sharedStrings[sIdx] : textVal;
          } else if (type === 'b') {
            textVal = textVal === '1' ? 'TRUE' : 'FALSE';
          }
          cellMap[cIdx] = unescapeXml(textVal).trim();
        }

        const alignedRow: string[] = [];
        for (let c = 0; c < maxCol; c++) {
          alignedRow.push(cellMap[c] || '');
        }
        if (alignedRow.some((val) => val.length > 0)) {
          rows.push(alignedRow);
        }
      }

      // Pad rows to match column width
      if (rows.length > 0) {
        const maxWidth = Math.max(...rows.map((r) => r.length));
        for (const r of rows) {
          while (r.length < maxWidth) r.push('');
        }
        workbookResult.push({ name: meta.name, data: rows });
      }
    }

    if (workbookResult.length > 0) {
      entries.clear();
      return JSON.stringify({ type: 'workbook', sheets: workbookResult });
    }
  } catch (err) {
    console.error('[OfficeExtractor] XLSX workbook extraction failed:', err);
  } finally {
    try { entries?.clear(); } catch {}
  }
  return '';
}

/**
 * Universal CSV parser supporting comma, semicolon, and tab delimiters,
 * quoted fields, and escaped quotes ("").
 */
export function parseCsvToGrid(csvText: string): string[][] {
  const lines: string[][] = [];
  const clean = csvText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!clean.trim()) return [];

  const firstLine = clean.split('\n')[0] || '';
  const commaCount = (firstLine.match(/,/g) || []).length;
  const semiCount = (firstLine.match(/;/g) || []).length;
  const tabCount = (firstLine.match(/\t/g) || []).length;
  let delimiter = ',';
  if (semiCount > commaCount && semiCount > tabCount) delimiter = ';';
  else if (tabCount > commaCount && tabCount > semiCount) delimiter = '\t';

  let row: string[] = [];
  let current = '';
  let inQuotes = false;
  let i = 0;

  while (i < clean.length) {
    const char = clean[i];
    if (inQuotes) {
      if (char === '"') {
        if (i + 1 < clean.length && clean[i + 1] === '"') {
          current += '"';
          i += 2;
          continue;
        } else {
          inQuotes = false;
        }
      } else {
        current += char;
      }
    } else {
      if (char === '"') {
        inQuotes = true;
      } else if (char === delimiter) {
        row.push(current.trim());
        current = '';
      } else if (char === '\n') {
        row.push(current.trim());
        if (row.some((c) => c.length > 0)) {
          lines.push(row);
        }
        row = [];
        current = '';
      } else {
        current += char;
      }
    }
    i++;
  }
  if (current || row.length > 0) {
    row.push(current.trim());
    if (row.some((c) => c.length > 0)) {
      lines.push(row);
    }
  }

  if (lines.length === 0) return [];

  const maxRows = Math.min(lines.length, 100);
  const trimmed = lines.slice(0, maxRows);
  const maxCols = Math.min(Math.max(...trimmed.map((r) => r.length), 1), 50);

  return trimmed.map((r) => {
    const res = [...r.slice(0, maxCols)];
    while (res.length < maxCols) res.push('');
    return res;
  });
}

export function extractMatrixFromCsv(buf: Buffer): string {
  const grid = parseCsvToGrid(buf.toString('utf8'));
  if (grid.length === 0) {
    return JSON.stringify([['Column 1', 'Column 2', 'Column 3'], ['', '', ''], ['', '', '']]);
  }
  return JSON.stringify(grid);
}

export function extractTextFromPptx(buf: Buffer): string {
  const entries = readZipEntriesMap(buf, (name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name));
  const sortedSlides = Array.from(entries.entries())
    .map(([name, xml]) => {
      const m = name.match(/slide(\d+)\.xml$/i);
      return { num: m ? parseInt(m[1], 10) : 0, xml };
    })
    .sort((a, b) => a.num - b.num);

  return sortedSlides
    .map((slide, idx) => {
      const body = cleanXmlText(slide.xml);
      return body ? `## Slide ${slide.num || idx + 1}\n\n${body}` : '';
    })
    .filter(Boolean)
    .join('\n\n---\n\n');
}

// Windows-1251 byte (0x80..0xFF) to Unicode lookup table for Cyrillic RTF documents
const CP1251_HIGH_TABLE: number[] = [
  0x0402, 0x0403, 0x201a, 0x0453, 0x201e, 0x2026, 0x2020, 0x2021,
  0x20ac, 0x2030, 0x0409, 0x2039, 0x040a, 0x040c, 0x040b, 0x040f,
  0x0452, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014,
  0x0020, 0x2122, 0x0459, 0x203a, 0x045a, 0x045c, 0x045b, 0x045f,
  0x00a0, 0x040e, 0x045e, 0x0408, 0x00a4, 0x0490, 0x00a6, 0x00a7,
  0x0401, 0x00a9, 0x0404, 0x00ab, 0x00ac, 0x00ad, 0x00ae, 0x0407,
  0x00b0, 0x00b1, 0x0406, 0x0456, 0x0491, 0x00b5, 0x00b6, 0x00b7,
  0x0451, 0x2116, 0x0454, 0x00bb, 0x0458, 0x0405, 0x0455, 0x0457,
  0x0410, 0x0411, 0x0412, 0x0413, 0x0414, 0x0415, 0x0416, 0x0417,
  0x0418, 0x0419, 0x041a, 0x041b, 0x041c, 0x041d, 0x041e, 0x041f,
  0x0420, 0x0421, 0x0422, 0x0423, 0x0424, 0x0425, 0x0426, 0x0427,
  0x0428, 0x0429, 0x042a, 0x042b, 0x042c, 0x042d, 0x042e, 0x042f,
  0x0430, 0x0431, 0x0432, 0x0433, 0x0434, 0x0435, 0x0436, 0x0437,
  0x0438, 0x0439, 0x043a, 0x043b, 0x043c, 0x043d, 0x043e, 0x043f,
  0x0440, 0x0441, 0x0442, 0x0443, 0x0444, 0x0445, 0x0446, 0x0447,
  0x0448, 0x0449, 0x044a, 0x044b, 0x044c, 0x044d, 0x044e, 0x044f
];

function decodeRtfHexByte(byteVal: number, isCyrillic: boolean): string {
  if (byteVal < 0x80) return String.fromCharCode(byteVal);
  if (isCyrillic) {
    return String.fromCharCode(CP1251_HIGH_TABLE[byteVal - 0x80] ?? byteVal);
  }
  return String.fromCharCode(byteVal);
}

const RTF_SKIP_DESTINATIONS = new Set([
  'fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'datafield',
  'fldinst', 'header', 'footer', 'headerl', 'headerr', 'headerf',
  'footerl', 'footerr', 'footerf', 'listtable', 'listoverridetable',
  'revtbl', 'rsidtbl', 'mmathPr', 'generator', 'xmlnstbl', 'themedata',
  'colorschememapping', 'latentstyles', 'datastore', 'pnseclvl'
]);

export function extractTextFromRtf(buf: Buffer): string {
  const str = buf.toString('latin1');
  const isCyrillic = /\\ansicpg1251\b|\\fcharset204\b/i.test(str);

  let out = '';
  let i = 0;
  let ucCount = 1;
  const stack: { skip: boolean; uc: number }[] = [];
  let skipCurrent = false;

  while (i < str.length) {
    const ch = str[i];
    if (ch === '{') {
      stack.push({ skip: skipCurrent, uc: ucCount });
      i++;
      // Check if group immediately starts with \* or a known non-text destination
      if (str[i] === '\\' && str[i + 1] === '*') {
        skipCurrent = true;
        i += 2;
      }
      continue;
    }
    if (ch === '}') {
      const prev = stack.pop();
      skipCurrent = prev ? prev.skip : false;
      ucCount = prev ? prev.uc : 1;
      i++;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      i++;
      continue;
    }
    if (ch === '\\') {
      const next = str[i + 1];
      if (!next) break;

      if (next === '\\' || next === '{' || next === '}') {
        if (!skipCurrent) out += next;
        i += 2;
        continue;
      }
      if (next === '~') {
        if (!skipCurrent) out += ' ';
        i += 2;
        continue;
      }
      if (next === '_' || next === '-') {
        if (!skipCurrent) out += '-';
        i += 2;
        continue;
      }
      if (next === "'") {
        const hex = str.slice(i + 2, i + 4);
        if (/^[0-9a-f]{2}$/i.test(hex)) {
          if (!skipCurrent) {
            out += decodeRtfHexByte(parseInt(hex, 16), isCyrillic);
          }
          i += 4;
          continue;
        }
        i += 2;
        continue;
      }
      if (next === '\r' || next === '\n') {
        if (!skipCurrent) out += '\n';
        i += 2;
        continue;
      }

      // Control word: \[a-z]+(-?\d+)?[ ]?
      const match = str.slice(i + 1).match(/^([a-zA-Z]+)(-?\d+)? ?/);
      if (match) {
        const word = match[1];
        const param = match[2] !== undefined ? parseInt(match[2], 10) : undefined;
        i += 1 + match[0].length;

        if (RTF_SKIP_DESTINATIONS.has(word)) {
          skipCurrent = true;
          continue;
        }
        if (word === 'uc' && param !== undefined && param >= 0) {
          ucCount = param;
          continue;
        }
        if (word === 'u' && param !== undefined) {
          if (!skipCurrent) {
            const codePoint = param < 0 ? param + 65536 : param;
            out += String.fromCharCode(codePoint);
          }
          // Skip ucCount replacement characters following \uN
          let skipped = 0;
          while (skipped < ucCount && i < str.length) {
            if (str[i] === '\\' && str[i + 1] === "'") {
              i += 4;
            } else if (str[i] === '{' || str[i] === '}') {
              break;
            } else {
              i += 1;
            }
            skipped++;
          }
          continue;
        }
        if (!skipCurrent) {
          if (word === 'par' || word === 'line') out += '\n';
          else if (word === 'tab') out += '\t';
          else if (word === 'emdash') out += '\u2014';
          else if (word === 'endash') out += '\u2013';
          else if (word === 'lquote' || word === 'rquote') out += "'";
          else if (word === 'ldblquote' || word === 'rdblquote') out += '"';
          else if (word === 'bullet') out += '- ';
        }
        continue;
      }

      i += 2;
      continue;
    }

    if (!skipCurrent) {
      out += ch;
    }
    i++;
  }

  return out
    .split('\n')
    .map((l) => l.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function cleanXmlText(xml: string): string {
  return xml
    .replace(/<\/w:p>|<\/text:p>|<\/a:p>/g, '\n\n')
    .replace(/<w:br[^>]*\/>|<text:line-break\/>/g, '\n')
    .replace(/<w:tab[^>]*\/>|<text:tab\/>/g, '\t')
    .replace(/<\/w:tc>|<\/table:table-cell>/g, ' | ')
    .replace(/<\/w:tr>|<\/table:table-row>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
