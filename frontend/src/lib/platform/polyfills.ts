/**
 * Small polyfills for the oldest WebViews LamSuite supports:
 * WebView2 109 (Windows 7/8/8.1, Chromium 109) and WKWebView on macOS 10.15+
 * (Safari 15.0+). Vite's `build.target` only rewrites syntax; it never adds
 * missing built-in methods, so anything newer than those engines goes here.
 *
 * - `Array.prototype.at`, `String.prototype.at` and the typed-array `at`
 *   arrived in Safari 15.4. A PNG decoder inside the PDF libraries calls `.at()`.
 * - `Object.hasOwn` arrived in Safari 15.4.
 * - `Array.prototype.findLast` / `findLastIndex` arrived in Safari 15.4.
 *
 * Imported first in `main.tsx`, before any other module runs.
 */

function define(target: object, name: string, value: unknown): void {
  if (Object.prototype.hasOwnProperty.call(target, name)) return;
  Object.defineProperty(target, name, { value, writable: true, configurable: true, enumerable: false });
}

function relativeIndex(length: number, index: number): number {
  const n = Math.trunc(Number(index)) || 0;
  return n < 0 ? length + n : n;
}

function at(this: ArrayLike<unknown>, index: number): unknown {
  const length = this.length >>> 0;
  const k = relativeIndex(length, index);
  return k < 0 || k >= length ? undefined : this[k];
}

function stringAt(this: string, index: number): string | undefined {
  const s = String(this);
  const k = relativeIndex(s.length, index);
  return k < 0 || k >= s.length ? undefined : s.charAt(k);
}

function findLastIndex(
  this: ArrayLike<unknown>,
  predicate: (value: unknown, index: number, array: ArrayLike<unknown>) => unknown,
  thisArg?: unknown,
): number {
  for (let i = (this.length >>> 0) - 1; i >= 0; i -= 1) {
    if (predicate.call(thisArg, this[i], i, this)) return i;
  }
  return -1;
}

function findLast(
  this: ArrayLike<unknown>,
  predicate: (value: unknown, index: number, array: ArrayLike<unknown>) => unknown,
  thisArg?: unknown,
): unknown {
  const i = findLastIndex.call(this, predicate, thisArg);
  return i === -1 ? undefined : this[i];
}

export function installPolyfills(): void {
  define(Array.prototype, "at", at);
  define(String.prototype, "at", stringAt);
  define(Array.prototype, "findLast", findLast);
  define(Array.prototype, "findLastIndex", findLastIndex);

  // All typed arrays share one prototype.
  const typedArrayProto = Object.getPrototypeOf(Int8Array.prototype) as object | null;
  if (typedArrayProto) {
    define(typedArrayProto, "at", at);
    define(typedArrayProto, "findLast", findLast);
    define(typedArrayProto, "findLastIndex", findLastIndex);
  }

  define(Object, "hasOwn", (obj: object, key: PropertyKey) => Object.prototype.hasOwnProperty.call(Object(obj), key));
}

installPolyfills();
