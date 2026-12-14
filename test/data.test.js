import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseYahooChart } from '../src/data/yahooFetcher.js';
import {
  deleteCandlesOnDate,
  getSymbolsWithVolumeMismatch,
  openDatabase,
  upsertBhavcopyDay,
  upsertCandles,
} from '../src/db/database.js';
import { isSessionIncomplete } from '../src/utils/date.js';

// 2026-12-14 08:00 UTC = 13:30 IST (market open); 11:00 UTC = 16:30 IST (after close)
const DURING = new Date('2026-12-14T08:00:00Z');
const AFTER = new Date('2026-12-14T11:00:00Z');
const tsIst = (iso) => Math.floor(new Date(`${iso}T09:15:00+05:30`).getTime() / 1000);

function chart(dates, closes, adj) {
  return {
    chart: {
      result: [
        {
          timestamp: dates.map(tsIst),
          indicators: {
            quote: [{ open: closes, high: closes, low: closes, close: closes, volume: closes.map(() => 1000) }],
            adjclose: [{ adjclose: adj }],
          },
        },
      ],
    },
  };
}

describe('date helpers', () => {
  it('flags only today before the close as incomplete', () => {
    assert.equal(isSessionIncomplete('2026-12-14', '15:45', DURING), true);
    assert.equal(isSessionIncomplete('2026-12-14', '15:45', AFTER), false);
    assert.equal(isSessionIncomplete('2026-12-11', '15:45', DURING), false);
  });
});

describe('parseYahooChart', () => {
  const json = chart(['2026-12-11', '2026-12-14'], [100, 101], [98, 99]);

  it('drops the live bar for today while the market is open', () => {
    const bars = parseYahooChart(json, { now: DURING });
    assert.deepEqual(bars.map((b) => b.date), ['2026-12-11']);
  });

  it('keeps today after the close', () => {
    const bars = parseYahooChart(json, { now: AFTER });
    assert.deepEqual(bars.map((b) => b.date), ['2026-12-11', '2026-12-14']);
  });

  it('uses raw (not dividend-adjusted) prices so levels match NSE', () => {
    const bars = parseYahooChart(json, { now: AFTER });
    assert.equal(bars[0].close, 100);
  });
});

describe('partial-candle repair helpers', () => {
  it('finds candles whose volume disagrees with Bhavcopy and deletes a date', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vpd-'));
    const db = openDatabase(path.join(dir, 't.sqlite'));
    try {
      const bar = { date: '2026-12-11', open: 1, high: 1, low: 1, close: 1 };
      upsertCandles(db, 'PARTIAL', [{ ...bar, volume: 78000 }]);
      upsertCandles(db, 'FULL', [{ ...bar, volume: 250000 }]);
      upsertBhavcopyDay(db, [
        { symbol: 'PARTIAL', ...bar, volume: 257000, delivQty: 1, delivPer: 1 },
        { symbol: 'FULL', ...bar, volume: 250000, delivQty: 1, delivPer: 1 },
      ]);
      assert.deepEqual(getSymbolsWithVolumeMismatch(db, '2026-12-11', 0.02), ['PARTIAL']);
      assert.equal(deleteCandlesOnDate(db, '2026-12-11'), 2);
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
