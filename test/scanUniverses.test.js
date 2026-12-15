import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/config.js';
import { openDatabase, replaceUniverse, replaceUniverseList, upsertIndexDay } from '../src/db/database.js';
import { loadUniverseInputs, runUniverseScan, selectScanUniverses } from '../src/scanRunner.js';
import { renderScanHtml } from '../src/web/renderHtml.js';

const stock = (symbol) => ({ symbol, companyName: symbol, series: 'EQ' });

describe('separate Midcap 150 / Smallcap 100 scans', () => {
  function makeDb() {
    const db = openDatabase(':memory:');
    replaceUniverseList(db, 'midcap150', [stock('MID1'), stock('MID2')]);
    replaceUniverseList(db, 'smallcap100', [stock('SMALL1')]);
    upsertIndexDay(db, { indexName: 'Nifty Midcap 150', date: '2026-12-11', open: null, high: null, low: null, close: 100 });
    upsertIndexDay(db, { indexName: 'Nifty Smallcap 100', date: '2026-12-11', open: null, high: null, low: null, close: 50 });
    return db;
  }

  it('selects both universes by default and one by key', () => {
    assert.deepEqual(selectScanUniverses(DEFAULT_CONFIG).map((su) => su.key), ['midcap150', 'smallcap100']);
    assert.deepEqual(selectScanUniverses(DEFAULT_CONFIG, 'smallcap100').map((su) => su.key), ['smallcap100']);
    assert.throws(() => selectScanUniverses(DEFAULT_CONFIG, 'nifty50'), /Unknown universe/);
  });

  it('loads only that universe\'s stocks and its own regime index', () => {
    const db = makeDb();
    const [mid, small] = selectScanUniverses(DEFAULT_CONFIG);
    const m = loadUniverseInputs(db, DEFAULT_CONFIG, mid);
    const s = loadUniverseInputs(db, DEFAULT_CONFIG, small);
    assert.deepEqual(m.universe.map((u) => u.symbol), ['MID1', 'MID2']);
    assert.deepEqual(s.universe.map((u) => u.symbol), ['SMALL1']);
    assert.equal(m.scanConfig.indexName, 'Nifty Midcap 150');
    assert.equal(s.scanConfig.indexName, 'Nifty Smallcap 100');
    assert.equal(s.indexHistory.at(-1).close, 50);
    db.close();
  });

  it('falls back to the legacy universe table for Midcap 150 only', () => {
    const db = openDatabase(':memory:');
    replaceUniverse(db, [stock('OLD')]);
    const [mid, small] = selectScanUniverses(DEFAULT_CONFIG);
    assert.equal(runUniverseScan(db, DEFAULT_CONFIG, mid).universeCount, 1);
    assert.equal(runUniverseScan(db, DEFAULT_CONFIG, small).universeCount, 0);
    db.close();
  });

  it('labels the HTML page with its universe and links the other one', () => {
    const db = makeDb();
    const small = selectScanUniverses(DEFAULT_CONFIG, 'smallcap100')[0];
    const { scanConfig, scan } = runUniverseScan(db, DEFAULT_CONFIG, small);
    const html = renderScanHtml({ scan, config: scanConfig, dataDate: '2026-12-11', showSignals: false, universeKey: 'smallcap100' });
    assert.ok(html.includes('| Nifty Smallcap 100</h1>'));
    assert.ok(html.includes('href="/?universe=midcap150'));
    assert.ok(html.includes('href="/?universe=smallcap100&amp;offline=1'));
    db.close();
  });
});
