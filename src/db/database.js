import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isSessionIncomplete } from '../utils/date.js';

/**
 * Open or initialize the SQLite database storing universe, OHLCV, Bhavcopy delivery, and index closes.
 */
export function openDatabase(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;

    CREATE TABLE IF NOT EXISTS universe (
      symbol TEXT PRIMARY KEY,
      company_name TEXT NOT NULL,
      industry TEXT,
      series TEXT NOT NULL,
      isin TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS daily_candles (
      symbol TEXT NOT NULL,
      date TEXT NOT NULL,
      open REAL NOT NULL,
      high REAL NOT NULL,
      low REAL NOT NULL,
      close REAL NOT NULL,
      volume REAL NOT NULL,
      PRIMARY KEY (symbol, date)
    );

    CREATE TABLE IF NOT EXISTS bhavcopy_delivery (
      symbol TEXT NOT NULL,
      date TEXT NOT NULL,
      open REAL,
      high REAL,
      low REAL,
      close REAL,
      volume REAL,
      deliv_qty REAL,
      deliv_per REAL,
      PRIMARY KEY (symbol, date)
    );

    CREATE TABLE IF NOT EXISTS index_daily (
      index_name TEXT NOT NULL,
      date TEXT NOT NULL,
      open REAL,
      high REAL,
      low REAL,
      close REAL NOT NULL,
      PRIMARY KEY (index_name, date)
    );

    CREATE TABLE IF NOT EXISTS sync_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    -- Named constituent lists (midcap150, midsmall250, nifty500) used by the history download and research backtest
    CREATE TABLE IF NOT EXISTS universe_list (
      list_name TEXT NOT NULL,
      symbol TEXT NOT NULL,
      company_name TEXT NOT NULL,
      industry TEXT,
      series TEXT NOT NULL,
      isin TEXT,
      PRIMARY KEY (list_name, symbol)
    );

    -- Archive dates already tried (status 'ok' or 'missing'), so holidays are not re-requested
    CREATE TABLE IF NOT EXISTS fetch_log (
      kind TEXT NOT NULL,
      date TEXT NOT NULL,
      status TEXT NOT NULL,
      PRIMARY KEY (kind, date)
    );

    CREATE INDEX IF NOT EXISTS idx_candles_symbol_date ON daily_candles(symbol, date);
    CREATE INDEX IF NOT EXISTS idx_bhav_symbol_date ON bhavcopy_delivery(symbol, date);
    CREATE INDEX IF NOT EXISTS idx_index_name_date ON index_daily(index_name, date);
  `);

  return db;
}

export function getMeta(db, key) {
  const row = db.prepare('SELECT value FROM sync_meta WHERE key = ?').get(key);
  return row ? row.value : null;
}

export function setMeta(db, key, value) {
  db.prepare(
    'INSERT INTO sync_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, String(value));
}

export function replaceUniverse(db, stocks) {
  const now = new Date().toISOString();
  const clear = db.prepare('DELETE FROM universe');
  const insert = db.prepare(`
    INSERT INTO universe (symbol, company_name, industry, series, isin, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  db.exec('BEGIN');
  try {
    clear.run();
    for (const s of stocks) {
      insert.run(s.symbol, s.companyName, s.industry || '', s.series || 'EQ', s.isin || '', now);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function getUniverse(db) {
  return db
    .prepare('SELECT symbol, company_name AS companyName, industry, series, isin FROM universe ORDER BY symbol')
    .all();
}

export function replaceUniverseList(db, listName, stocks) {
  const clear = db.prepare('DELETE FROM universe_list WHERE list_name = ?');
  const insert = db.prepare(`
    INSERT INTO universe_list (list_name, symbol, company_name, industry, series, isin)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  db.exec('BEGIN');
  try {
    clear.run(listName);
    for (const s of stocks) {
      insert.run(listName, s.symbol, s.companyName, s.industry || '', s.series || 'EQ', s.isin || '');
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function getUniverseList(db, listName) {
  return db
    .prepare(
      'SELECT symbol, company_name AS companyName, industry, series, isin FROM universe_list WHERE list_name = ? ORDER BY symbol'
    )
    .all(listName);
}

export function getFetchLogDates(db, kind) {
  return new Set(db.prepare('SELECT date FROM fetch_log WHERE kind = ?').all(kind).map((r) => r.date));
}

export function logFetch(db, kind, date, status) {
  db.prepare(
    'INSERT INTO fetch_log (kind, date, status) VALUES (?, ?, ?) ON CONFLICT(kind, date) DO UPDATE SET status = excluded.status'
  ).run(kind, date, status);
}

export function upsertCandles(db, symbol, bars) {
  const stmt = db.prepare(`
    INSERT INTO daily_candles (symbol, date, open, high, low, close, volume)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(symbol, date) DO UPDATE SET
      open = excluded.open,
      high = excluded.high,
      low = excluded.low,
      close = excluded.close,
      volume = excluded.volume
  `);
  db.exec('BEGIN');
  try {
    for (const b of bars) {
      stmt.run(symbol, b.date, b.open, b.high, b.low, b.close, b.volume);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function upsertBhavcopyDay(db, rows) {
  const stmt = db.prepare(`
    INSERT INTO bhavcopy_delivery (symbol, date, open, high, low, close, volume, deliv_qty, deliv_per)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(symbol, date) DO UPDATE SET
      open = excluded.open,
      high = excluded.high,
      low = excluded.low,
      close = excluded.close,
      volume = excluded.volume,
      deliv_qty = excluded.deliv_qty,
      deliv_per = excluded.deliv_per
  `);
  db.exec('BEGIN');
  try {
    for (const r of rows) {
      stmt.run(r.symbol, r.date, r.open, r.high, r.low, r.close, r.volume, r.delivQty, r.delivPer);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function upsertIndexDay(db, row) {
  db.prepare(`
    INSERT INTO index_daily (index_name, date, open, high, low, close)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(index_name, date) DO UPDATE SET
      open = excluded.open,
      high = excluded.high,
      low = excluded.low,
      close = excluded.close
  `).run(row.indexName, row.date, row.open, row.high, row.low, row.close);
}

export function getBhavcopyDates(db) {
  return db
    .prepare('SELECT DISTINCT date FROM bhavcopy_delivery ORDER BY date DESC')
    .all()
    .map((r) => r.date);
}

export function getIndexDates(db, indexName) {
  return db
    .prepare('SELECT DISTINCT date FROM index_daily WHERE index_name = ? ORDER BY date DESC')
    .all(indexName)
    .map((r) => r.date);
}

export function getIndexHistory(db, indexName) {
  return db
    .prepare('SELECT date, open, high, low, close FROM index_daily WHERE index_name = ? ORDER BY date ASC')
    .all(indexName);
}

export function getSymbolStats(db) {
  const rows = db
    .prepare('SELECT symbol, MIN(date) AS minDate, MAX(date) AS maxDate, COUNT(*) AS cnt FROM daily_candles GROUP BY symbol')
    .all();
  return new Map(rows.map((r) => [r.symbol, { minDate: r.minDate, maxDate: r.maxDate, count: r.cnt }]));
}

export function getCandlesForSymbol(db, symbol) {
  return db
    .prepare('SELECT date, open, high, low, close, volume FROM daily_candles WHERE symbol = ? ORDER BY date ASC')
    .all(symbol);
}

export function getDeliveryForSymbol(db, symbol) {
  return db
    .prepare('SELECT date, deliv_qty AS delivQty, deliv_per AS delivPer, close, volume FROM bhavcopy_delivery WHERE symbol = ? ORDER BY date ASC')
    .all(symbol);
}


/**
 * Delete every daily candle dated `date` (used to drop unfinished intraday bars).
 */
export function deleteCandlesOnDate(db, date) {
  return db.prepare('DELETE FROM daily_candles WHERE date = ?').run(date).changes;
}

/**
 * Symbols whose stored candle on `date` disagrees with the NSE Bhavcopy volume by more than `tolerancePct`.
 * A mismatch usually means the candle was captured mid-session and never refreshed.
 */
export function getSymbolsWithVolumeMismatch(db, date, tolerancePct) {
  return db
    .prepare(
      `SELECT d.symbol AS symbol
         FROM daily_candles d
         JOIN bhavcopy_delivery b ON b.symbol = d.symbol AND b.date = d.date
        WHERE d.date = ? AND b.volume > 0 AND ABS(d.volume - b.volume) / b.volume > ?`
    )
    .all(date, tolerancePct)
    .map((r) => r.symbol);
}

/**
 * Load everything the scanner and backtester need for the current universe.
 * Pass `universe` to load a different symbol list (e.g. a research universe).
 */
export function loadScanInputs(
  db,
  indexName,
  { marketCloseIst = '15:45', now = new Date(), universe = getUniverse(db) } = {}
) {
  const candlesBySymbol = new Map();
  const deliveryBySymbol = new Map();
  // A trading day is only "settled" once NSE has published its Bhavcopy (evening). Yahoo can show
  // that day's bar earlier (after 15:45), but its close may still change and there is no delivery
  // row yet, so the scan would flip to the new day with NoBhavData. Use data up to the last
  // Bhavcopy date only, so prices, delivery and index all describe the same day.
  const settledDate = db.prepare('SELECT MAX(date) AS d FROM bhavcopy_delivery').get()?.d ?? null;
  const isUsable = (date) =>
    !isSessionIncomplete(date, marketCloseIst, now) && (settledDate === null || date <= settledDate);
  for (const u of universe) {
    const candles = getCandlesForSymbol(db, u.symbol).filter((c) => isUsable(c.date));
    candlesBySymbol.set(u.symbol, candles);
    deliveryBySymbol.set(u.symbol, getDeliveryForSymbol(db, u.symbol));
  }
  const indexHistory = getIndexHistory(db, indexName).filter((r) => isUsable(r.date));
  return { universe, candlesBySymbol, deliveryBySymbol, indexHistory };
}

/**
 * Stocks of one scan universe (e.g. 'midcap150', 'smallcap100'), as stored by the daily sync.
 * Midcap 150 falls back to the legacy `universe` table for caches synced before separate lists existed.
 */
export function getScanUniverse(db, key) {
  const list = getUniverseList(db, key);
  if (list.length === 0 && key === 'midcap150') return getUniverse(db);
  return list;
}
