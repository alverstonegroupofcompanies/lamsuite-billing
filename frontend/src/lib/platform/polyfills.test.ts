import { afterEach, describe, expect, it } from "vitest";
import { installPolyfills } from "./polyfills";

type Saved = { target: object; name: string; descriptor?: PropertyDescriptor };

const typedProto = Object.getPrototypeOf(Int8Array.prototype) as object;
const saved: Saved[] = [];

function remove(target: object, name: string) {
  saved.push({ target, name, descriptor: Object.getOwnPropertyDescriptor(target, name) });
  delete (target as Record<string, unknown>)[name];
}

afterEach(() => {
  while (saved.length) {
    const { target, name, descriptor } = saved.pop()!;
    if (descriptor) Object.defineProperty(target, name, descriptor);
  }
});

describe("polyfills", () => {
  it("adds at() to arrays, strings and typed arrays when the engine lacks it", () => {
    remove(Array.prototype, "at");
    remove(String.prototype, "at");
    remove(typedProto, "at");
    installPolyfills();
    expect([1, 2, 3].at(-1)).toBe(3);
    expect([1, 2, 3].at(0)).toBe(1);
    expect([1, 2, 3].at(5)).toBeUndefined();
    expect("abc".at(-2)).toBe("b");
    expect(new Uint8Array([7, 8, 9]).at(-3)).toBe(7);
  });

  it("adds Object.hasOwn and findLast", () => {
    remove(Object, "hasOwn");
    remove(Array.prototype, "findLast");
    remove(Array.prototype, "findLastIndex");
    installPolyfills();
    expect(Object.hasOwn({ a: 1 }, "a")).toBe(true);
    expect(Object.hasOwn({ a: 1 }, "toString")).toBe(false);
    expect([1, 2, 3, 4].findLast((n) => n % 2 === 1)).toBe(3);
    expect([1, 2, 3, 4].findLastIndex((n) => n > 9)).toBe(-1);
  });

  it("leaves native methods untouched", () => {
    const native = Array.prototype.at;
    installPolyfills();
    expect(Array.prototype.at).toBe(native);
  });
});
