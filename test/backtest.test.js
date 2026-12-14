import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/config.js';
import { simulateTrade } from '../src/engine/backtester.js';

describe('backtester', () => {
  it('skips trade when next-day open gaps up > 1.5%', () => {
    const candles = [
      { date: '2026-12-01', open: 99, high: 101, low: 98, close: 100 },
      { date: '2026-12-02', open: 102.5, high: 104, low: 101, close: 103 }, // +2.5% gap-up
    ];
    const res = simulateTrade(candles, 0, { symbol: 'GAP', date: '2026-12-01', close: 100, stopLoss: 95 }, DEFAULT_CONFIG, 5);
    assert.equal(res.status, 'SKIP_GAPUP');
  });

  it('hits T2 (+10%) target cleanly when price rallies without hitting SL', () => {
    const candles = [
      { date: '2026-12-01', open: 99, high: 100.5, low: 98, close: 100 },
      { date: '2026-12-02', open: 100, high: 103, low: 99.5, close: 102 },
      { date: '2026-12-03', open: 102, high: 111, low: 101.5, close: 110.5 }, // hits +10%
    ];
    const res = simulateTrade(candles, 0, { symbol: 'WIN', date: '2026-12-01', close: 100, stopLoss: 95 }, DEFAULT_CONFIG, 5);
    assert.equal(res.status, 'TRADED');
    assert.equal(res.outcome, 'T2(+10%)');
    assert.ok(Math.abs(res.returnPct - 10) < 1e-9);
    assert.ok(res.pnlInr > 0);
  });

  it('books T1 (+5%) and exits remaining half at breakeven on pullback', () => {
    const candles = [
      { date: '2026-12-01', open: 99, high: 100.5, low: 98, close: 100 },
      { date: '2026-12-02', open: 100, high: 106, low: 99.5, close: 105 }, // hits T1 (+5%), trails SL to 100
      { date: '2026-12-03', open: 104, high: 104.5, low: 99, close: 99.5 }, // pulls back to breakeven
    ];
    const res = simulateTrade(candles, 0, { symbol: 'TRAIL', date: '2026-12-01', close: 100, stopLoss: 95 }, DEFAULT_CONFIG, 5);
    assert.equal(res.status, 'TRADED');
    assert.equal(res.outcome, 'T1+BE(+2.5%)');
    assert.equal(res.returnPct, 2.5);
  });
});
