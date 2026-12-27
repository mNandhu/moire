import "@testing-library/jest-dom/vitest";

// An in-memory `localStorage`, whatever Node runs this: some versions leave it
// undefined here, others give jsdom's, whose methods a test can't replace
// (a spy on `setItem` is stored as an item of that name).
const store = new Map<string, string>();
const storage = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
  key: (i: number) => Array.from(store.keys())[i] ?? null,
  get length() {
    return store.size;
  },
};
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });

// jsdom implements neither observer. Both are pure layout-measurement APIs that
// never fire in a zero-size jsdom layout anyway, so inert stand-ins are the
// honest stand-in: components that observe get to mount, and nothing pretends
// to report a size. Defined here rather than stubbed per-test because the
// gallery, the skeleton and the thumbnail loader all need them.
class InertObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}

for (const name of ["ResizeObserver", "IntersectionObserver"] as const) {
  if (typeof (globalThis as Record<string, unknown>)[name] === "undefined") {
    Object.defineProperty(globalThis, name, {
      configurable: true,
      writable: true,
      value: InertObserver,
    });
  }
}

// jsdom has no scroll implementation, so these are missing entirely rather than
// being no-ops. The gallery calls both when keyboard focus moves a tile into
// view; without stand-ins, any test that arrows through the grid dies on a
// TypeError inside an effect rather than on its own assertion.
for (const name of ["scrollIntoView", "scrollTo", "scrollBy"] as const) {
  if (typeof (Element.prototype as unknown as Record<string, unknown>)[name] !== "function") {
    Object.defineProperty(Element.prototype, name, {
      configurable: true,
      writable: true,
      value: () => {},
    });
  }
}
