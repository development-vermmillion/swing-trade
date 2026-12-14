import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { atr, ema, highestHigh, lowestLow, sma } from '../src/engine/indicators.js';

describe('indicators', () => {
  it('computes SMA accurately with null warmup', () => {
    const res = sma([10, 20, 30, 40, 50], 3);
    assert.deepEqual(res, [null, null, 20, 30, 40]);
  });

  it('computes EMA seeded with first-period SMA', () => {
    const res = ema([10, 20, 30, 40, 50], 3);
    assert.equal(res[0], null);
    assert.equal(res[1], null);
    assert.equal(res[2], 20);
    // k = 2 / (3 + 1) = 0.5 -> 40*0.5 + 20*0.5 = 30 -> 50*0.5 + 30*0.5 = 40
    assert.equal(res[3], 30);
    assert.equal(res[4], 40);
  });

  it('computes Wilder ATR(3) accurately', () => {
    const candles = [
      { open: 100, high: 102, low: 98, close: 100 },
      { open: 100, high: 105, low: 99, close: 104 }, // TR = 6
      { open: 104, high: 108, low: 103, close: 107 }, // TR = 5
      { open: 107, high: 110, low: 106, close: 108 }, // TR = 4
      { open: 108, high: 111, low: 105, close: 110 }, // TR = 6
    ];
    const res = atr(candles, 3);
    assert.equal(res[3], 5); // (6 + 5 + 4) / 3 = 5
    assert.ok(Math.abs(res[4] - (5 * 2 + 6) / 3) < 1e-9);
  });

  it('computes highestHigh and lowestLow over lookback window', () => {
    const candles = [
      { high: 10, low: 5 },
      { high: 15, low: 8 },
      { high: 12, low: 6 },
      { high: 20, low: 9 },
    ];
    assert.equal(highestHigh(candles, 2, 2), 15);
    assert.equal(lowestLow(candles, 2, 2), 6);
  });
});

