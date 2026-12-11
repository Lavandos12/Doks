import test from 'node:test';
import assert from 'node:assert/strict';
import {
  escapeSvgXml,
  sanitizeSvgColor,
  sanitizeSvgPathData,
  sanitizeSvgNumber,
} from './svgExport.js';

test('escapeSvgXml escapes XML special characters and quotes', () => {
  const payload = '"><script>alert("xss")</script><img src=\'x\' onerror=1>&';
  const escaped = escapeSvgXml(payload);
  assert.ok(!escaped.includes('<'));
  assert.ok(!escaped.includes('>'));
  assert.ok(!escaped.includes('"'));
  assert.ok(!escaped.includes("'"));
  assert.equal(
    escaped,
    '&quot;&gt;&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;&lt;img src=&#39;x&#39; onerror=1&gt;&amp;'
  );
  assert.equal(escapeSvgXml(null), '');
  assert.equal(escapeSvgXml(undefined), '');
});

test('sanitizeSvgColor allows safe color formats and blocks injection payloads', () => {
  assert.equal(sanitizeSvgColor('#818cf8'), '#818cf8');
  assert.equal(sanitizeSvgColor('#fff'), '#fff');
  assert.equal(sanitizeSvgColor('rgb(10, 20, 30)'), 'rgb(10, 20, 30)');
  assert.equal(sanitizeSvgColor('rgba(10, 20, 30, 0.5)'), 'rgba(10, 20, 30, 0.5)');
  assert.equal(sanitizeSvgColor('hsl(220, 80%, 60%)'), 'hsl(220, 80%, 60%)');
  assert.equal(sanitizeSvgColor('rebeccapurple'), 'rebeccapurple');

  // Injection attempts must fall back safely
  assert.equal(sanitizeSvgColor('"><script>alert(1)</script>', '#6366f1'), '#6366f1');
  assert.equal(sanitizeSvgColor('red" onload="alert(1)', '#6366f1'), '#6366f1');
  assert.equal(sanitizeSvgColor('url(javascript:alert(1))', '#6366f1'), '#6366f1');
  assert.equal(sanitizeSvgColor('', '#6366f1'), '#6366f1');
  assert.equal(sanitizeSvgColor(123 as unknown as string, '#6366f1'), '#6366f1');
});

test('sanitizeSvgPathData preserves valid SVG path geometry and strips breakout characters', () => {
  const validPath = 'M 10 20 C 30 40, 50 60, 70 80 L 90.5 -12.25 Z';
  assert.equal(sanitizeSvgPathData(validPath), validPath);

  const maliciousPath = 'M 0 0" onload="alert(1)"/><script>alert(1)</script><path d="L 10 10';
  const cleaned = sanitizeSvgPathData(maliciousPath);
  assert.ok(!cleaned.includes('"'));
  assert.ok(!cleaned.includes('<'));
  assert.ok(!cleaned.includes('>'));
  assert.ok(!cleaned.includes('('));
  assert.ok(!cleaned.includes(')'));
  assert.ok(!cleaned.includes('='));
  assert.ok(!cleaned.includes('/'));
});

test('sanitizeSvgNumber rejects NaN and Infinity and clamps extreme values', () => {
  assert.equal(sanitizeSvgNumber(42.567), 42.57);
  assert.equal(sanitizeSvgNumber(NaN, 14), 14);
  assert.equal(sanitizeSvgNumber(Infinity, 14), 14);
  assert.equal(sanitizeSvgNumber('"><script>' as unknown as number, 4), 4);
  assert.equal(sanitizeSvgNumber(9e9), 1e6);
  assert.equal(sanitizeSvgNumber(-9e9), -1e6);
});
