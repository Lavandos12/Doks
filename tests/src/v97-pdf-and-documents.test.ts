import { describe, it, expect } from 'vitest';
import {
  buildPdfIframeUrl,
  classifyDocumentKind,
  computeDocSheetLayout,
  computePdfRenderPixelRatio,
  formatCodeLanguageLabel,
  getFileExtension,
  isExtractableDocumentFile,
  parseWorkbookFromExtractedText,
  resolvePdfSourceUrl
} from '../../web/src/utils/documentViewer.js';
import {
  extractTextFromPptx,
  extractTextFromRtf
} from '../../agent/src/storage/office-extractor.js';

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function createZipBuffer(entries: { name: string; content: string }[]): Buffer {
  const localHeaders: Buffer[] = [];
  const cdHeaders: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const data = Buffer.from(entry.content, 'utf8');
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const crc = crc32(data);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(0, 8);
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);

    localHeaders.push(lh, nameBuf, data);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);

    cdHeaders.push(cd, nameBuf);
    offset += lh.length + nameBuf.length + data.length;
  }

  const cdStart = offset;
  const cdData = Buffer.concat(cdHeaders);
  const cdSize = cdData.length;

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(cdStart, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localHeaders, cdData, eocd]);
}

describe('v97 PDF Viewer & All Document Rendering Hardening', () => {
  describe('1. PDF Source Resolution & Viewer URL Parameters', () => {
    const validHash = 'a'.repeat(64);

    it('prefers HTTP /api/attachments/:hash over inline base64 data URL for streaming performance', () => {
      const url = resolvePdfSourceUrl('data:application/pdf;base64,JVBERi0xLjQ=', validHash);
      expect(url).toBe(`/api/attachments/${validHash}`);
    });

    it('falls back to safe data or blob PDF URL when fileHash is missing or invalid', () => {
      expect(resolvePdfSourceUrl('data:application/pdf;base64,JVBERi0xLjQ=', undefined)).toBe(
        'data:application/pdf;base64,JVBERi0xLjQ='
      );
      expect(resolvePdfSourceUrl('blob:http://localhost:3000/abc-123', 'bad-hash')).toBe(
        'blob:http://localhost:3000/abc-123'
      );
      expect(resolvePdfSourceUrl('javascript:alert(1)', undefined)).toBeUndefined();
    });

    it('appends toolbar=0, navpanes=0, and view=FitH to HTTP/blob PDF iframe URLs', () => {
      const iframeUrl = buildPdfIframeUrl(`/api/attachments/${validHash}`);
      expect(iframeUrl).toBe(`/api/attachments/${validHash}#toolbar=0&navpanes=0&scrollbar=1&view=FitH`);
      // Replaces any existing fragment cleanly
      expect(buildPdfIframeUrl(`/api/attachments/${validHash}#page=2`)).toBe(
        `/api/attachments/${validHash}#toolbar=0&navpanes=0&scrollbar=1&view=FitH`
      );
      // Preserves data: URLs intact without fragment corruption
      expect(buildPdfIframeUrl('data:application/pdf;base64,JVBERi0=')).toBe(
        'data:application/pdf;base64,JVBERi0='
      );
    });

    it('computes crisp bounded pixel ratio for PDF page canvases across card widths', () => {
      const ratioNormal = computePdfRenderPixelRatio(1, 420);
      expect(ratioNormal).toBeGreaterThanOrEqual(1.75);
      expect(ratioNormal).toBeLessThanOrEqual(2.75);

      const ratioRetina = computePdfRenderPixelRatio(2, 600);
      expect(ratioRetina).toBe(2.75);

      // Very wide cards cap backing resolution so memory stays bounded
      const ratioHuge = computePdfRenderPixelRatio(2, 2000);
      expect(ratioHuge).toBeCloseTo(1.2, 2);
    });
  });

  describe('2. Document Classification & Workbook Parsing', () => {
    it('classifies PDF, spreadsheets, code, plaintext, markdown/office, and binary attachments accurately', () => {
      expect(classifyDocumentKind('report.pdf', 'application/pdf', '')).toBe('pdf');
      expect(classifyDocumentKind('budget.xlsx', '', JSON.stringify({ sheets: [{ name: 'Q1', data: [['A', 'B']] }] }))).toBe('spreadsheet');
      expect(classifyDocumentKind('data.csv', 'text/csv', JSON.stringify([['Col1', 'Col2']]))).toBe('spreadsheet');
      expect(classifyDocumentKind('calc.ods', '', 'Plain ODF text without JSON matrix')).toBe('markdown');
      expect(classifyDocumentKind('script.py', 'text/plain', '# comment\nprint("hi")')).toBe('code');
      expect(classifyDocumentKind('config.json', 'application/json', '{"ok":true}')).toBe('code');
      expect(classifyDocumentKind('notes.txt', 'text/plain', 'Line 1\nLine 2')).toBe('plaintext');
      expect(classifyDocumentKind('spec.docx', '', '# Heading\n\nBody')).toBe('markdown');
      expect(classifyDocumentKind('slides.pptx', '', '## Slide 1\n\nIntro')).toBe('markdown');
      expect(classifyDocumentKind('archive.zip', 'application/zip', '')).toBe('binary');
      expect(classifyDocumentKind('legacy.bin', 'application/octet-stream', '')).toBe('binary');
    });

    it('recognizes extractable extensions including pptx, rtf, yaml, markdown, and code files', () => {
      expect(isExtractableDocumentFile('deck.pptx')).toBe(true);
      expect(isExtractableDocumentFile('letter.rtf')).toBe(true);
      expect(isExtractableDocumentFile('config.yaml')).toBe(true);
      expect(isExtractableDocumentFile('readme.markdown')).toBe(true);
      expect(isExtractableDocumentFile('archive.zip')).toBe(false);
      expect(getFileExtension('folder/my.report.PDF')).toBe('pdf');
      expect(formatCodeLanguageLabel('app.tsx')).toBe('TSX');
    });

    it('parses both multi-sheet workbook JSON and 2D array matrix JSON safely', () => {
      const wb = parseWorkbookFromExtractedText(
        JSON.stringify({ sheets: [{ name: 'Sales', data: [['Item', 'Qty'], ['Pen', '5']] }] })
      );
      expect(wb?.sheets.length).toBe(1);
      expect(wb?.sheets[0].name).toBe('Sales');

      const mat = parseWorkbookFromExtractedText(JSON.stringify([['A', 'B'], ['1', '2']]));
      expect(mat?.sheets.length).toBe(1);
      expect(mat?.sheets[0].data[1]).toEqual(['1', '2']);

      expect(parseWorkbookFromExtractedText('Not JSON text')).toBeNull();
    });
  });

  describe('3. Fluid Document Sheet Layout (No Transform Scale Cut-Off)', () => {
    it('scales typography and padding monotonically across narrow, standard, and wide cards', () => {
      const narrow = computeDocSheetLayout(320);
      const standard = computeDocSheetLayout(540);
      const wide = computeDocSheetLayout(960);

      expect(narrow.fontSizePx).toBeGreaterThanOrEqual(12.5);
      expect(narrow.fontSizePx).toBeLessThan(standard.fontSizePx);
      expect(standard.fontSizePx).toBeLessThanOrEqual(wide.fontSizePx);
      expect(wide.fontSizePx).toBeLessThanOrEqual(17.5);
      expect(narrow.padX).toBeLessThanOrEqual(standard.padX);
      expect(standard.padX).toBeLessThanOrEqual(wide.padX);
    });
  });

  describe('4. PPTX Numeric Slide Ordering & RTF Cyrillic/Unicode Decoding', () => {
    it('orders PPTX slides numerically (slide 1, 2, ..., 10) and ignores rels files', () => {
      const zipBuf = createZipBuffer([
        { name: 'ppt/slides/slide10.xml', content: '<p:sld><a:p><a:t>Tenth Slide</a:t></a:p></p:sld>' },
        { name: 'ppt/slides/slide2.xml', content: '<p:sld><a:p><a:t>Second Slide</a:t></a:p></p:sld>' },
        { name: 'ppt/slides/slide1.xml', content: '<p:sld><a:p><a:t>First Slide</a:t></a:p></p:sld>' },
        { name: 'ppt/slides/_rels/slide1.xml.rels', content: '<Relationships><Relationship Target="../notes.xml"/></Relationships>' }
      ]);

      const md = extractTextFromPptx(zipBuf);
      const idx1 = md.indexOf('First Slide');
      const idx2 = md.indexOf('Second Slide');
      const idx10 = md.indexOf('Tenth Slide');
      expect(idx1).toBeGreaterThan(-1);
      expect(idx2).toBeGreaterThan(idx1);
      expect(idx10).toBeGreaterThan(idx2);
      expect(md).toContain('## Slide 1');
      expect(md).toContain('## Slide 10');
      expect(md).not.toContain('Relationship');
    });

    it('decodes RTF Cyrillic Windows-1251 hex escapes and Unicode \\uN escapes while skipping font tables', () => {
      // CP1251 hex for "Привет" = cf f0 e8 e2 e5 f2
      const rtf =
        '{\\rtf1\\ansi\\ansicpg1251{\\fonttbl{\\f0\\fcharset204 Times New Roman;}}{\\colortbl;\\red0\\green0\\blue0;}' +
        '\\pard \\\'cf\\\'f0\\\'e8\\\'e2\\\'e5\\\'f2 \\u1084?\\u1080?\\u1088?!\\par Second line}';
      const text = extractTextFromRtf(Buffer.from(rtf, 'latin1'));
      expect(text).not.toContain('Times New Roman');
      expect(text).toContain('Привет мир!');
      expect(text).toContain('Second line');
    });
  });
});
