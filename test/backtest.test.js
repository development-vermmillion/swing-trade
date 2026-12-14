import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/config.js';
import { simulateTrade } from '../src/engine/backtester.js';

// Frictionless config so expected returns are exact; costs are tested separately
const NO_COST = { ...DEFAULT_CONFIG, roundTripCostPct: 0, slippagePct: 0 };
const signal = (symbol) => ({ symbol, date: '2026-12-01', close: 100, stopLoss: 95 });
const close = (a, b) => Math.abs(a - b) < 1e-9;

describe('backtester', () => {
  it('skips trade when next-day open gaps up > 1.5%', () => {
    const candles = [
      { date: '2026-12-01', open: 99, high: 101, low: 98, close: 100 },
      { date: '2026-12-02', open: 102.5, high: 104, low: 101, close: 103 }, // +2.5% gap-up
    ];
    const res = simulateTrade(candles, 0, signal('GAP'), NO_COST, 5);
    assert.equal(res.status, 'SKIP_GAPUP');
  });

  it('credits a blended +7.5% when T1 and then T2 are hit (half booked at T1)', () => {
    const candles = [
      { date: '2026-12-01', open: 99, high: 100.5, low: 98, close: 100 },
      { date: '2026-12-02', open: 100, high: 106, low: 100.5, close: 105.5 }, // T1
      { date: '2026-12-03', open: 105.5, high: 111, low: 105, close: 110.5 }, // T2
    ];
    const res = simulateTrade(candles, 0, signal('WIN'), NO_COST, 5);
    assert.equal(res.status, 'TRADED');
    assert.equal(res.outcome, 'T1+T2');
    assert.ok(close(res.returnPct, 7.5), `got ${res.returnPct}`);
    assert.ok(res.pnlInr > 0);
  });

  it('credits a blended +7.5% when T1 and T2 are hit on the same bar', () => {
    const candles = [
      { date: '2026-12-01', open: 99, high: 100.5, low: 98, close: 100 },
      { date: '2026-12-02', open: 100, high: 111, low: 100, close: 110.5 },
    ];
    const res = simulateTrade(candles, 0, signal('JUMP'), NO_COST, 5);
    assert.equal(res.outcome, 'T1+T2');
    assert.ok(close(res.returnPct, 7.5));
  });

  it('books T1 (+5%) and exits remaining half at breakeven on pullback', () => {
    const candles = [
      { date: '2026-12-01', open: 99, high: 100.5, low: 98, close: 100 },
      { date: '2026-12-02', open: 100, high: 106, low: 100.5, close: 105 }, // T1, SL -> 100
      { date: '2026-12-03', open: 104, high: 104.5, low: 99, close: 99.5 }, // back to entry
    ];
    const res = simulateTrade(candles, 0, signal('TRAIL'), NO_COST, 5);
    assert.equal(res.status, 'TRADED');
    assert.equal(res.outcome, 'T1+BE');
    assert.ok(close(res.returnPct, 2.5));
  });

  it('treats a T1 bar that also trades back to entry as T1 + breakeven', () => {
    const candles = [
      { date: '2026-12-01', open: 99, high: 100.5, low: 98, close: 100 },
      { date: '2026-12-02', open: 100, high: 106, low: 99.8, close: 101 },
    ];
    const res = simulateTrade(candles, 0, signal('WHIP'), NO_COST, 5);
    assert.equal(res.outcome, 'T1+BE');
    assert.ok(close(res.returnPct, 2.5));
  });

  it('exits at the stop and reports about -1R', () => {
    const candles = [
      { date: '2026-12-01', open: 99, high: 100.5, low: 98, close: 100 },
      { date: '2026-12-02', open: 100, high: 101, low: 94, close: 95 },
    ];
    const res = simulateTrade(candles, 0, signal('LOSS'), NO_COST, 5);
    assert.equal(res.outcome, 'SL_HIT');
    assert.ok(close(res.returnPct, -5));
    assert.ok(close(res.rMultiple, -1));
  });

  it('deducts round-trip costs and slippage', () => {
    const candles = [
      { date: '2026-12-01', open: 99, high: 100.5, low: 98, close: 100 },
      { date: '2026-12-02', open: 100, high: 101, low: 99, close: 100 },
      { date: '2026-12-03', open: 100, high: 101, low: 99, close: 100 },
    ];
    const free = simulateTrade(candles, 0, signal('FLAT'), NO_COST, 2);
    const costly = simulateTrade(candles, 0, signal('FLAT'), DEFAULT_CONFIG, 2);
    assert.equal(free.outcome, 'TIME_EXIT');
    assert.ok(close(free.returnPct, 0));
    assert.ok(costly.returnPct < -0.4, `got ${costly.returnPct}`);
  });
});
