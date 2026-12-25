import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { initBarReplay, runReplayScenario, type ReplayBar } from '../rust/wasm/barReplay';

/**
 * The vendored Rust `bar_replay` engine exposed via WASM. Expected values
 * are the same fixture cross-checked natively in
 * `rust/crates/bar_replay/src/wasm.rs` (engine starts at bar index 20).
 */

const bars: ReplayBar[] = Array.from({ length: 26 }, (_, i) => {
  const close = 1.0 + i * 0.01;
  return { time: i * 3600, open: close, high: close, low: close, close };
});

beforeAll(async () => {
  // jsdom rewrites import.meta.url to an http URL, so resolve from cwd
  // (vitest is run from the project root).
  const bytes = readFileSync(
    resolve(process.cwd(), 'rust/crates/bar_replay/pkg/bar_replay_bg.wasm'),
  );
  await initBarReplay(new Uint8Array(bytes));
});

describe('bar_replay WASM scenario runner', () => {
  it('buy at bar 20, advance 3, close -> +300 on 0.1 lot', () => {
    const result = runReplayScenario({
      symbol: 'EURUSD',
      initialBalance: 10000,
      bars,
      commands: 'b,n,n,n,c',
      lots: 0.1,
    });
    expect(result.final_balance).toBe(10300);
    expect(result.trades).toHaveLength(1);
    expect(result.trades[0].pnl).toBe(300);
    expect(result.open_position).toBeNull();
    expect(result.warnings).toEqual([]);
  });

  it('open position is reported when never closed', () => {
    const result = runReplayScenario({
      symbol: 'EURUSD',
      initialBalance: 10000,
      bars,
      commands: 'b,n',
      lots: 0.1,
    });
    expect(result.trades).toHaveLength(0);
    expect(result.open_position).not.toBeNull();
    expect(result.final_balance).toBe(10000);
  });

  it('rejects malformed bars', () => {
    expect(() =>
      runReplayScenario({
        symbol: 'EURUSD',
        initialBalance: 10000,
        bars: [{ time: 0 } as any],
        commands: 'b',
        lots: 0.1,
      }),
    ).toThrow();
  });
});
