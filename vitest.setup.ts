import { afterEach, beforeEach, vi } from 'vitest';

const unmockedFetch: typeof globalThis.fetch = async (input) => {
  const target =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
  throw new Error(
    `Offline test guard: unmocked globalThis.fetch call to ${target}`,
  );
};

vi.stubGlobal('fetch', unmockedFetch);

beforeEach(() => {
  vi.stubGlobal('fetch', unmockedFetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});
