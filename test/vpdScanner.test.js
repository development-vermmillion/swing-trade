import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/config.js';
import { evaluateMarketRegime, evaluateStock, runVpdScan } from '../src/engine/vpdScanner.js';

function buildValidDataset() {
  const candles = [];
  const deliveryRows = [];

  // 240 days of steady institutional uptrend: price climbs ~100 -> 172
  for (let i = 0; i < 240; i++) {
    const date = new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
    const base = 100 + i * 0.25;
    let open = base - 0.5;
    let close = base + 0.5;
    let high = close + 1.0;
    let low = open - 1.0;
    let volume = 1000000;

    // Last 11 bars before today (indices 229..238): tight ~3% consolidation around 160 & volume dry-up
    if (i >= 229 && i <= 238) {
      const alt = i % 2 === 0;
      open = alt ? 159.5 : 161.0;
      close = alt ? 161.0 : 159.5; // alternating green & red candles
      high = 162.0;
      low = 157.5; // (162 - 157.5) / 157.5 = 2.86% <= 7%
      volume = 400000; // dry-up: 400k < 0.65 * ~900k
    }

    // Today (index 239): Strong green Pocket Pivot breakout candle
    if (i === 239) {
      open = 160.0;
      low = 159.5;
      high = 164.5;
      close = 164.0; // closeStrength = 4.5 / 5.0 = 0.90 >= 0.60, +2.8% day gain
      volume = 1800000; // > max red candle volume (400,000)
    }

    candles.push({ date, open, high, low, close, volume });

    // Delivery rows for last 25 days
    if (i >= 215) {
      const delivQty = i === 239 ? 1150000 : 400000; // 1150k / 400k = 2.875x > 1.5x
      const delivPer = i === 239 ? 63.9 : 45.0; // 63.9% >= 55%
      deliveryRows.push({ date, delivQty, delivPer, close, volume });
    }
  }

  return { candles, deliveryRows };
}

describe('vpdScanner', () => {
  it('passes all 5 VPD conditions on textbook setup and sizes risk correctly', () => {
    const { candles, deliveryRows } = buildValidDataset();
    const res = evaluateStock('TESTMID', candles, deliveryRows, DEFAULT_CONFIG);

    assert.equal(res.skipped, false);
    assert.deepEqual(res.rules, {
      trend: true,
      contraction: true,
      volDry: true,
      pocketPivot: true,
      delivery: true,
    });
    assert.equal(res.allPassed, true);
    assert.ok(res.qty > 0);
    assert.ok(res.capitalUsed <= DEFAULT_CONFIG.capital * DEFAULT_CONFIG.maxAllocationPct);
    assert.ok(res.stopLoss <= 157.5);
    assert.ok(Math.abs(res.target1 - res.close * 1.05) < 1e-6);
    assert.ok(Math.abs(res.target2 - res.close * 1.10) < 1e-6);
  });

  it('rejects Pocket Pivot when candle has weak upper-wick close', () => {
    const { candles, deliveryRows } = buildValidDataset();
    const last = candles.at(-1);
    last.open = 200;
    last.low = 199;
    last.high = 212;
    last.close = 201; // closeStrength = 2 / 13 = 15.4% < 60%

    const res = evaluateStock('WICKY', candles, deliveryRows, DEFAULT_CONFIG);
    assert.equal(res.rules.pocketPivot, false);
    assert.equal(res.allPassed, false);
  });

  it('rejects when delivery percentage is below 55%', () => {
    const { candles, deliveryRows } = buildValidDataset();
    deliveryRows.at(-1).delivPer = 48.5;

    const res = evaluateStock('LOWDELIV', candles, deliveryRows, DEFAULT_CONFIG);
    assert.equal(res.rules.delivery, false);
    assert.equal(res.allPassed, false);
  });

  it('rejects already-extended stocks that ran far above SMA50 from both signals and watchlist', () => {
    const { candles, deliveryRows } = buildValidDataset();
    // Push the whole recent 15-day box + breakout much higher (+12% above SMA50)
    for (let i = 225; i < 240; i++) {
      candles[i].open *= 1.09;
      candles[i].high *= 1.09;
      candles[i].low *= 1.09;
      candles[i].close *= 1.09;
    }

    const res = evaluateStock('EXTENDED', candles, deliveryRows, DEFAULT_CONFIG);
    assert.equal(res.isNotExtended, false);
    assert.equal(res.rules.trend, false);
    assert.equal(res.allPassed, false);

    const scan = runVpdScan({
      universe: [{ symbol: 'EXTENDED', companyName: 'Extended Ltd', industry: 'IT' }],
      candlesBySymbol: new Map([['EXTENDED', candles]]),
      deliveryBySymbol: new Map([['EXTENDED', deliveryRows]]),
      indexHistory: [],
      config: DEFAULT_CONFIG,
    });
    assert.equal(scan.signals.length, 0);
    assert.equal(scan.watchlist.length, 0);
  });

  it('skips non-EQ REIT series and stocks unaffordable for 20K capital', () => {
    const { candles, deliveryRows } = buildValidDataset();
    // Scale price 100x (~16,400/share) so ₹10K max allocation buys 0 shares
    const priceyCandles = candles.map((c) => ({
      ...c,
      open: c.open * 100,
      high: c.high * 100,
      low: c.low * 100,
      close: c.close * 100,
    }));
    const priceyRes = evaluateStock('PRICEY', priceyCandles, deliveryRows, DEFAULT_CONFIG);
    assert.equal(priceyRes.skipped, true);
    assert.equal(priceyRes.reason, 'unaffordable_for_capital');

    const scan = runVpdScan({
      universe: [{ symbol: 'REITTEST', companyName: 'REIT Test', industry: 'Realty', series: 'RR' }],
      candlesBySymbol: new Map([['REITTEST', candles]]),
      deliveryBySymbol: new Map([['REITTEST', deliveryRows]]),
      indexHistory: [],
      config: DEFAULT_CONFIG,
    });
    assert.equal(scan.evaluatedCount, 0);
    assert.equal(scan.skippedCount, 1);
  });

  it('detects bearish market regime when index is below 20-EMA', () => {
    const indexHistory = [];
    for (let i = 0; i < 30; i++) {
      const date = new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
      const close = i < 25 ? 22000 + i * 20 : 21500 - (i - 25) * 100;
      indexHistory.push({ date, close });
    }
    const regime = evaluateMarketRegime(indexHistory, DEFAULT_CONFIG);
    assert.equal(regime.available, true);
    assert.equal(regime.isBullish, false);
  });

  it('fails closed when index data is missing or too short', () => {
    const regime = evaluateMarketRegime([], DEFAULT_CONFIG);
    assert.equal(regime.available, false);
    assert.equal(regime.isBullish, false);
  });

  it('measures pocket pivot volume against down days (close < previous close)', () => {
    const { candles, deliveryRows } = buildValidDataset();
    // A green candle (close > open) that still closed below the prior close is a down day
    const k = 235;
    candles[k].open = 157.6;
    candles[k].close = 158.0; // below candles[234].close (161.0)
    candles[k].volume = 2000000; // larger than today's 1.8M pivot volume
    const res = evaluateStock('DOWNDAY', candles, deliveryRows, DEFAULT_CONFIG);
    assert.equal(res.pivotVolNeeded, 2000000);
    assert.equal(res.rules.pocketPivot, false);
  });

  it('blocks a signal whose stop is wider than maxSlPct', () => {
    const { candles, deliveryRows } = buildValidDataset();
    const res = evaluateStock('WIDE', candles, deliveryRows, { ...DEFAULT_CONFIG, maxSlPct: 0.01 });
    assert.equal(res.passedCount, 5);
    assert.equal(res.stopPass, false);
    assert.equal(res.allPassed, false);
    assert.match(res.failedReasons, /WideSL/);
  });

  it('rescales delivery quantities across a split so it is not a fake spike', () => {
    const { candles, deliveryRows } = buildValidDataset();
    // Before a 1:2 split, Bhavcopy reported half the shares that the split-adjusted candles show
    for (const d of deliveryRows.slice(0, -1)) {
      d.delivQty /= 2;
      d.volume /= 2;
    }
    const res = evaluateStock('SPLIT', candles, deliveryRows, DEFAULT_CONFIG);
    const base = evaluateStock('BASE', buildValidDataset().candles, buildValidDataset().deliveryRows, DEFAULT_CONFIG);
    assert.ok(Math.abs(res.delivSpike - base.delivSpike) < 1e-9);
  });
});

