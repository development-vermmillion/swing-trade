import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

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
    .prepare('SELECT symbol, MAX(date) AS maxDate, COUNT(*) AS cnt FROM daily_candles GROUP BY symbol')
    .all();
  return new Map(rows.map((r) => [r.symbol, { maxDate: r.maxDate, count: r.cnt }]));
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

