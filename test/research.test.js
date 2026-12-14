import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/config.js';
import { parseIndexCloseCsv, parseUniverseCsv } from '../src/data/nseFetcher.js';
import { runHistoricalBacktest } from '../src/engine/backtester.js';
import {
  computeRsRatings,
  enterTrade,
  runResearch,
  splitDateFor,
  summarizeTrades,
} from '../src/engine/research.js';

const NO_COST = { ...DEFAULT_CONFIG, roundTripCostPct: 0, slippagePct: 0 };
const bar = (date, open, high, low, close) => ({ date, open, high, low, close, volume: 1e6 });
const near = (a, b) => Math.abs(a - b) < 1e-9;

// Same synthetic stock as the portfolio test: uptrend, tight dry-up base, pocket pivot on bar 249
function buildSymbol() {
  const candles = [];
  for (let i = 0; i < 260; i++) {
    const date = new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
    const base = 100 + i * 0.25;
    let c = { date, open: base - 0.5, high: base + 1.5, low: base - 1.5, close: base + 0.5, volume: 1000000 };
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

describe('research entries', () => {
  const setup = { symbol: 'X', idx: 0, date: '2026-12-01', close: 100, high: 101, hh10: 102, ll10: 96, stopLoss: 95, score: 50 };

  it('buy-stop above the signal high fills intrabar at the trigger and skips targets on that bar', () => {
    const candles = [
      bar('2026-12-01', 99, 101, 98, 100),
      bar('2026-12-02', 100, 107, 99.5, 106), // trigger 101.101 hit; high above T1 ignored on fill bar
      bar('2026-12-03', 106, 106.5, 104, 105),
    ];
    const res = enterTrade(candles, setup, 'stopHigh', NO_COST, 2);
    assert.equal(res.status, 'TRADED');
    assert.ok(near(res.entryPrice, 101 * 1.001));
    assert.equal(res.outcome, 'T1+TIME'); // T1 counted on bar 3 (high 106.5 >= 106.16)
  });

  it('buy-stop fill bar that also trades at the stop counts as a stop-out', () => {
    const candles = [bar('2026-12-01', 99, 101, 98, 100), bar('2026-12-02', 100, 102, 94, 95)];
    const res = enterTrade(candles, setup, 'stopHigh', NO_COST, 5);
    assert.equal(res.outcome, 'SL_HIT');
  });

  it('buy-stop is cancelled when price hits the stop before the trigger', () => {
    const candles = [
      bar('2026-12-01', 99, 101, 98, 100),
      bar('2026-12-02', 99, 100, 94, 95),
      bar('2026-12-03', 95, 105, 95, 104),
    ];
    assert.equal(enterTrade(candles, setup, 'stopHigh', NO_COST, 5).status, 'CANCELLED_STOP');
  });

  it('buy-stop that the open gaps far through is skipped', () => {
    const candles = [bar('2026-12-01', 99, 101, 98, 100), bar('2026-12-02', 104, 105, 103, 104)];
    assert.equal(enterTrade(candles, setup, 'stopHigh', NO_COST, 5).status, 'SKIP_GAPUP');
  });

  it('pre-breakout buy-stop triggers above the 10-day base high and expires after one session', () => {
    const candles = [
      bar('2026-12-01', 99, 101, 98, 100),
      bar('2026-12-02', 100, 101.5, 99, 101), // below 102.102
      bar('2026-12-03', 101, 103, 100.5, 102.8),
    ];
    assert.equal(enterTrade(candles, setup, 'stopPivot', NO_COST, 5).status, 'NOT_TRIGGERED');
    const later = { ...setup, idx: 1, close: 101, high: 101.5 };
    const res = enterTrade(candles, later, 'stopPivot', NO_COST, 5);
    assert.equal(res.status, 'TRADED');
    assert.ok(near(res.entryPrice, 102 * 1.001));
  });
});

describe('research helpers', () => {
  it('ranks RS ratings from weakest (1) to strongest (99) per date', () => {
    const mk = (slope) =>
      Array.from({ length: 260 }, (_, i) => ({ date: `d${String(i).padStart(3, '0')}`, close: 100 + i * slope }));
    const candlesBySymbol = new Map([['UP', mk(1)], ['FLAT', mk(0)], ['DOWN', mk(-0.2)]]);
    const ratings = computeRsRatings([{ symbol: 'UP' }, { symbol: 'FLAT' }, { symbol: 'DOWN' }], candlesBySymbol);
    const day = ratings.get('d259');
    assert.equal(day.get('UP'), 99);
    assert.equal(day.get('DOWN'), 1);
    assert.equal(ratings.has('d100'), false); // needs 252 bars
  });

  it('puts the last oosFraction of dates out-of-sample', () => {
    const idx = Array.from({ length: 10 }, (_, i) => ({ date: `2026-01-${String(i + 1).padStart(2, '0')}` }));
    assert.equal(splitDateFor(idx, '2026-01-01', '2026-01-10', 0.4), '2026-01-07');
  });

  it('computes profit factor in R', () => {
    const t = (r) => ({ returnPct: r, rMultiple: r, pnlInr: r * 100, exitDate: '2026-01-01' });
    const s = summarizeTrades([t(2), t(1), t(-1)]);
    assert.equal(s.trades, 3);
    assert.ok(near(s.profitFactor, 3));
    assert.ok(near(s.avgR, 2 / 3));
  });

  it('runs the whole research grid on synthetic data', () => {
    const candles = buildSymbol();
    const symbols = ['AAA', 'BBB'];
    const candlesBySymbol = new Map(symbols.map((s) => [s, candles]));
    const indexHistory = candles.map((c, i) => ({ date: c.date, close: 20000 + i * 10 }));
    const res = runResearch({
      universe: symbols.map((symbol) => ({ symbol, series: 'EQ' })),
      candlesBySymbol,
      deliveryBySymbol: new Map(),
      indexHistory,
      profiles: [{ name: 'Strict', config: { ...DEFAULT_CONFIG, capital: 100000, riskPerTrade: 1000 } }],
      startDate: candles[230].date,
      endDate: candles.at(-1).date,
    });
    const base = res.rows.find((r) => r.base === 'pivot' && r.variant === 'base');
    assert.equal(base.full.trades, 2);
    assert.equal(res.rows.find((r) => r.base === 'vpd' && r.variant === 'base').full.trades, 0); // no delivery data
    assert.equal(res.rows.length, 12);
  });
});

describe('backtester universe filter', () => {
  it('skips REIT / non-EQ series like the live scanner', () => {
    const candles = buildSymbol();
    const res = runHistoricalBacktest({
      universe: [{ symbol: 'EMBASSY', series: 'RR' }, { symbol: 'AAA', series: 'EQ' }],
      candlesBySymbol: new Map([['EMBASSY', candles], ['AAA', candles]]),
      deliveryBySymbol: new Map(),
      indexHistory: candles.map((c, i) => ({ date: c.date, close: 20000 + i * 10 })),
      config: { ...DEFAULT_CONFIG, capital: 100000, riskPerTrade: 1000 },
      lookbackDays: 15,
      requireDelivery: false,
    });
    assert.equal(res.rawSignals, 1);
    assert.ok(res.trades.every((t) => t.symbol === 'AAA'));
  });
});

describe('NSE parsers', () => {
  it('reads several indices from one ind_close_all file', () => {
    const csv = [
      'Index Name,Index Date,Open Index Value,High Index Value,Low Index Value,Closing Index Value',
      'Nifty 50,12-12-2026,24000,24100,23900,24050',
      'NIFTY MIDCAP 150,12-12-2026,20000,20100,19900,20050',
      'Nifty Bank,12-12-2026,50000,50100,49900,50050',
    ].join('\n');
    const rows = parseIndexCloseCsv(csv, ['Nifty Midcap 150', 'Nifty 50'], '2026-12-12');
    assert.deepEqual(rows.map((r) => r.indexName).sort(), ['Nifty 50', 'Nifty Midcap 150']);
    assert.equal(rows.find((r) => r.indexName === 'Nifty Midcap 150').close, 20050);
    assert.equal(rows[0].date, '2026-12-12');
  });

  it('parses a constituent list and drops dummy rows', () => {
    const csv = 'Company Name,Industry,Symbol,Series,ISIN Code\nAcme Ltd.,Capital Goods,acme,EQ,INE000A01\nDummy,X,DUMMYXYZ,EQ,-';
    assert.deepEqual(parseUniverseCsv(csv).map((s) => s.symbol), ['ACME']);
  });
});
