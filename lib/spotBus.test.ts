import { describe, expect, it, vi } from 'vitest';
import { __configureSpotBackendForTests, acquireSpot } from './spotBus';

const makeBackend = () => {
  const handlers = new Set<(pt: number, p: any, demo: boolean) => void>();
  return {
    backend: {
      subscribe: vi.fn(async () => ({})),
      unsubscribe: vi.fn(async () => ({})),
      addListener: vi.fn((fn: (pt: number, p: any, demo: boolean) => void) => {
        handlers.add(fn);
        return () => {
          handlers.delete(fn);
        };
      }),
      spotEvent: 2131,
    },
    emit: (symbolId: number, bid: unknown, ask: unknown, demo = true) => {
      handlers.forEach((fn) => fn(2131, { symbolId, bid, ask }, demo));
    },
  };
};

describe('spotBus', () => {
  it('subscribes once for overlapping holders and unsubscribes on last release', async () => {
    const { backend, emit } = makeBackend();
    __configureSpotBackendForTests(backend);
    const a = vi.fn();
    const b = vi.fn();
    const ha = await acquireSpot(1, true, 7, a);
    const hb = await acquireSpot(1, true, 7, b);
    expect(backend.subscribe).toHaveBeenCalledTimes(1);
    expect(backend.subscribe).toHaveBeenCalledWith(1, [7], true);

    // The Quotes-unmount scenario: first holder releases, ticks keep flowing.
    emit(7, 100, 102);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    ha.release();
    expect(backend.unsubscribe).not.toHaveBeenCalled();
    emit(7, 101, 103);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(2);
    hb.release();
    expect(backend.unsubscribe).toHaveBeenCalledTimes(1);
    expect(backend.unsubscribe).toHaveBeenCalledWith(1, [7], true);
    __configureSpotBackendForTests(null);
  });

  it('filters by symbol and env, and release is idempotent', async () => {
    const { backend, emit } = makeBackend();
    __configureSpotBackendForTests(backend);
    const a = vi.fn();
    const h = await acquireSpot(1, true, 7, a);
    emit(8, 1, 2); // other symbol
    emit(7, 1, 2, false); // other env
    expect(a).not.toHaveBeenCalled();
    emit(7, 100, 102, true);
    expect(a).toHaveBeenCalledTimes(1);
    h.release();
    h.release(); // idempotent — no double unsubscribe
    expect(backend.unsubscribe).toHaveBeenCalledTimes(1);
    __configureSpotBackendForTests(null);
  });

  it('falls back to the other env on CANT_ROUTE and delivers there', async () => {
    const { backend, emit } = makeBackend();
    __configureSpotBackendForTests(backend);
    backend.subscribe.mockRejectedValueOnce(new Error('CANT_ROUTE_REQUEST'));
    const a = vi.fn();
    const h = await acquireSpot(1, true, 7, a);
    expect(backend.subscribe).toHaveBeenCalledTimes(2);
    expect(backend.subscribe).toHaveBeenNthCalledWith(1, 1, [7], true);
    expect(backend.subscribe).toHaveBeenNthCalledWith(2, 1, [7], false);
    // Ticks on the fallback env reach the listener; requested env does not.
    emit(7, 100, 102, false);
    expect(a).toHaveBeenCalledTimes(1);
    emit(7, 101, 103, true);
    expect(a).toHaveBeenCalledTimes(1);
    h.release();
    expect(backend.unsubscribe).toHaveBeenCalledTimes(1);
    expect(backend.unsubscribe).toHaveBeenCalledWith(1, [7], false);
    __configureSpotBackendForTests(null);
  });

  it('keeps separate broker subs per account/env/symbol', async () => {
    const { backend } = makeBackend();
    __configureSpotBackendForTests(backend);
    const h1 = await acquireSpot(1, true, 7, () => {});
    const h2 = await acquireSpot(2, true, 7, () => {});
    const h3 = await acquireSpot(1, false, 7, () => {});
    expect(backend.subscribe).toHaveBeenCalledTimes(3);
    h1.release();
    h2.release();
    h3.release();
    expect(backend.unsubscribe).toHaveBeenCalledTimes(3);
    __configureSpotBackendForTests(null);
  });
});
