import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/config.js';
import { runHistoricalBacktest } from '../src/engine/backtester.js';

// 260 bars: steady uptrend, a tight dry-up base, then a pocket pivot on bar 249.
function buildSymbol(volumeShift = 0) {
  const candles = [];
  for (let i = 0; i < 260; i++) {
    const date = new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
    const base = 100 + i * 0.25;
    let c = { date, open: base - 0.5, high: base + 1.5, low: base - 1.5, close: base + 0.5, volume: 1000000 + volumeShift };
    if (i >= 239 && i <= 248) {
      const alt = i % 2 === 0;
      c = { date, open: alt ? 159.5 : 161, close: alt ? 161 : 159.5, high: 162, low: 157.5, volume: 400000 };
    }
    if (i === 249) c = { date, open: 160, low: 159.5, high: 164.5, close: 164, volume: 1800000 };
    if (i > 249) {
      const p = 164 + (i - 249) * 0.2;
      c = { date, open: p, high: p + 0.5, low: p - 0.5, close: p, volume: 900000 };
    }
    candles.push(c);
  }
  return candles;
}

function indexHistoryFor(candles) {
  return candles.map((c, i) => ({ date: c.date, close: 20000 + i * 10 }));
}

describe('runHistoricalBacktest', () => {
  const symbols = ['AAA', 'BBB', 'CCC'];
  const candlesBySymbol = new Map(symbols.map((s) => [s, buildSymbol()]));
  const deliveryBySymbol = new Map(symbols.map((s) => [s, []]));
  const universe = symbols.map((symbol) => ({ symbol }));
  const config = { ...DEFAULT_CONFIG, capital: 100000, riskPerTrade: 1000 };

  it('enforces the max concurrent positions cap', () => {
    const res = runHistoricalBacktest({
      universe,
      candlesBySymbol,
      deliveryBySymbol,
      indexHistory: indexHistoryFor(candlesBySymbol.get('AAA')),
      config,
      lookbackDays: 15,
      requireDelivery: false,
    });
    assert.equal(res.rawSignals, 3);
    assert.equal(res.tradeCount, config.maxConcurrentPositions);
    assert.equal(res.skippedPortfolio, 1);
  });

  it('skips signals on dates without index data instead of assuming bullish', () => {
    const res = runHistoricalBacktest({
      universe,
      candlesBySymbol,
      deliveryBySymbol,
      indexHistory: [],
      config,
      lookbackDays: 15,
      requireDelivery: false,
    });
    assert.equal(res.tradeCount, 0);
    assert.equal(res.regimeUnknown, 3);
  });
});
