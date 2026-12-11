import test from 'node:test';
import assert from 'node:assert/strict';
import {
  shouldDocumentBodyStopMouseDown,
  isInteractiveDocumentTarget,
  isPointerOnScrollbar,
} from './canvasScroll.js';

test('shouldDocumentBodyStopMouseDown lets normal body clicks bubble for card dragging', () => {
  assert.equal(
    shouldDocumentBodyStopMouseDown({
      isOnScrollbar: false,
      isInteractiveTarget: false,
      isAltKey: false,
    }),
    false
  );
});

test('shouldDocumentBodyStopMouseDown stops propagation for scrollbars, interactive targets, and Alt-select', () => {
  assert.equal(
    shouldDocumentBodyStopMouseDown({
      isOnScrollbar: true,
      isInteractiveTarget: false,
      isAltKey: false,
    }),
    true
  );

  assert.equal(
    shouldDocumentBodyStopMouseDown({
      isOnScrollbar: false,
      isInteractiveTarget: true,
      isAltKey: false,
    }),
    true
  );

  assert.equal(
    shouldDocumentBodyStopMouseDown({
      isOnScrollbar: false,
      isInteractiveTarget: false,
      isAltKey: true,
    }),
    true
  );
});

test('isInteractiveDocumentTarget identifies links/inputs/buttons and ignores plain text nodes', () => {
  assert.equal(isInteractiveDocumentTarget(null), false);
  assert.equal(
    isInteractiveDocumentTarget({
      closest: (sel: string) => (sel.includes('a') ? ({} as Element) : null),
    } as unknown as EventTarget),
    true
  );
  assert.equal(
    isInteractiveDocumentTarget({
      closest: () => null,
    } as unknown as EventTarget),
    false
  );
});

test('isPointerOnScrollbar detects vertical scrollbar gutter under zoom', () => {
  const base = {
    rectLeft: 100,
    rectTop: 50,
    rectWidth: 210, // 0.5x zoom of 420px card
    rectHeight: 270,
    offsetWidth: 420,
    offsetHeight: 540,
    clientWidth: 406,
    clientHeight: 540,
    scrollHeight: 1400,
    scrollWidth: 406,
  };
  // Center of card -> NOT on scrollbar
  assert.equal(isPointerOnScrollbar({ ...base, clientX: 200, clientY: 150 }), false);
  // Right edge scrollbar gutter -> ON scrollbar
  assert.equal(isPointerOnScrollbar({ ...base, clientX: 308, clientY: 150 }), true);
});
