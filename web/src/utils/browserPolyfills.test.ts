import test from 'node:test';
import assert from 'node:assert/strict';
import {
  installBrowserPolyfills,
  isPointerOnVerticalScrollbar,
  safeDisposeResource
} from './browserPolyfills';

test('browserPolyfills installs missing ES2024/ES2026 methods cleanly', async () => {
  class FakeMap<K, V> extends Map<K, V> {}
  class FakePromise<T> extends Promise<T> {}
  delete (FakeMap.prototype as any).getOrInsertComputed;
  delete (FakePromise as any).withResolvers;

  installBrowserPolyfills({
    Map: FakeMap as unknown as typeof Map,
    Promise: FakePromise as unknown as typeof Promise
  });

  const m = new FakeMap<string, number>();
  assert.equal((m as any).getOrInsertComputed('k', () => 7), 7);
  assert.equal((m as any).getOrInsertComputed('k', () => 9), 7);

  const { promise, resolve } = (FakePromise as any).withResolvers();
  resolve(123);
  assert.equal(await promise, 123);
});

test('safeDisposeResource and isPointerOnVerticalScrollbar behave safely', () => {
  assert.doesNotThrow(() => safeDisposeResource(() => false));
  assert.doesNotThrow(() =>
    safeDisposeResource(() => {
      throw new Error('boom');
    })
  );
  const el = {
    offsetWidth: 400,
    clientWidth: 385,
    getBoundingClientRect: () => ({ right: 500 } as DOMRect)
  };
  assert.equal(isPointerOnVerticalScrollbar(el, 250), false);
  assert.equal(isPointerOnVerticalScrollbar(el, 495), true);
});
