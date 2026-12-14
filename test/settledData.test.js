import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  loadScanInputs,
  openDatabase,
  replaceUniverse,
  upsertBhavcopyDay,
  upsertCandles,
  upsertIndexDay,
} from '../src/db/database.js';

const bar = (date, close) => ({ date, open: close, high: close, low: close, close, volume: 1000 });

describe('loadScanInputs settled-day cut-off', () => {
  // 2026-12-14 15:47 IST: after the 15:45 cut-off, but NSE has not published that day's Bhavcopy yet
  const now = new Date('2026-12-14T10:17:00Z');

  function makeDb(withTodayBhav) {
    const db = openDatabase(':memory:');
    replaceUniverse(db, [{ symbol: 'AAA', companyName: 'AAA', series: 'EQ' }]);
    upsertCandles(db, 'AAA', [bar('2026-12-10', 100), bar('2026-12-11', 101), bar('2026-12-14', 99)]);
    const rows = [{ symbol: 'AAA', date: '2026-12-11', open: 1, high: 1, low: 1, close: 101, volume: 1000, delivQty: 500, delivPer: 50 }];
    if (withTodayBhav) rows.push({ ...rows[0], date: '2026-12-14', close: 99 });
    upsertBhavcopyDay(db, rows);
    for (const d of ['2026-12-11', '2026-12-14']) {
      upsertIndexDay(db, { indexName: 'IDX', date: d, open: null, high: null, low: null, close: 1 });
    }
    return db;
  }

  it('ignores a candle and index day newer than the last Bhavcopy date', () => {
    const db = makeDb(false);
    const { candlesBySymbol, indexHistory } = loadScanInputs(db, 'IDX', { now });
    assert.equal(candlesBySymbol.get('AAA').at(-1).date, '2026-12-11');
    assert.equal(indexHistory.at(-1).date, '2026-12-11');
    db.close();
  });

  it('uses the new day once its Bhavcopy is published', () => {
    const db = makeDb(true);
    const { candlesBySymbol } = loadScanInputs(db, 'IDX', { now });
    assert.equal(candlesBySymbol.get('AAA').at(-1).date, '2026-12-14');
    db.close();
  });
});
