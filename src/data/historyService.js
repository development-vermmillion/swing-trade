import {
  getBhavcopyDates,
  getFetchLogDates,
  getIndexDates,
  getSymbolStats,
  getUniverse,
  getUniverseList,
  logFetch,
  replaceUniverseList,
  setMeta,
  upsertBhavcopyDay,
  upsertCandles,
  upsertIndexDay,
} from '../db/database.js';
import { addDaysIso, getRecentWeekdays, toIstIsoDate } from '../utils/date.js';
import { mapPool } from '../utils/http.js';
import { fetchBhavcopyForDate, fetchIndexClosesForDate, fetchUniverseList } from './nseFetcher.js';
import { fetchYahooHistory } from './yahooFetcher.js';

// Calendar days of extra price history before the test window: SMA(200) + its 20-day slope
// and the 52-week high need ~252 sessions of warm-up.
const WARMUP_CALENDAR_DAYS = 400;
// Days of delivery history needed before the first signal (20-day average + margin)
const DELIVERY_WARMUP_CALENDAR_DAYS = 45;

/**
 * Download a multi-year research dataset into SQLite, resuming where an earlier run stopped:
 *  - the constituent list `listName` (default Midcap 150 + Smallcap 100),
 *  - Yahoo daily OHLCV from (years + warm-up) ago for every listed stock,
 *  - every NSE SEC_BHAVDATA_FULL file in the window (delivery %),
 *  - every NSE ind_close_all file in the window (regime and relative-strength benchmarks).
 *
 * Archive dates that return 404 (holidays) are remembered and not requested again.
 */
export async function downloadHistory(
  db,
  config,
  { years = 3, listName = 'midsmall250', log = console.log, now = new Date(), skipPrices = false } = {}
) {
  const todayIst = toIstIsoDate(now);
  const windowStart = addDaysIso(todayIst, -Math.round(years * 365));
  const priceStart = addDaysIso(windowStart, -WARMUP_CALENDAR_DAYS);
  const archiveStart = addDaysIso(windowStart, -DELIVERY_WARMUP_CALENDAR_DAYS);
  const concurrency = config.archiveConcurrency ?? 3;

  // 1. Constituent list
  let list = getUniverseList(db, listName);
  try {
    const fresh = await fetchUniverseList(listName, config.requestTimeoutMs);
    replaceUniverseList(db, listName, fresh);
    list = getUniverseList(db, listName);
    log(`[History] Universe ${listName}: ${list.length} stocks.`);
  } catch (err) {
    if (list.length === 0) throw new Error(`Could not download the ${listName} list: ${err.message}`);
    log(`[History] Universe fetch failed (${err.message}); using cached ${list.length} stocks.`);
  }
  setMeta(db, 'history_universe', listName);
  setMeta(db, 'history_years', years);

  const keepSymbols = new Set([...list.map((s) => s.symbol), ...getUniverse(db).map((s) => s.symbol)]);
  const archiveDates = getRecentWeekdays(10000, todayIst).filter((d) => d >= archiveStart).reverse();
  // A file that is missing today may simply not be published yet: only remember older misses
  const settledBefore = addDaysIso(todayIst, -4);

  // 2. NSE index closes
  const indexNames = [...new Set([config.indexName, ...(config.researchIndexNames ?? [])])];
  const indexDone = new Set([...getFetchLogDates(db, 'index'), ...getIndexDates(db, config.indexName)]);
  const indexTodo = archiveDates.filter((d) => !indexDone.has(d));
  let indexFailed = 0;
  if (indexTodo.length > 0) {
    log(`[History] Index closes: ${indexTodo.length} date(s) to download...`);
    let done = 0;
    await mapPool(indexTodo, concurrency, async (d) => {
      try {
        const rows = await fetchIndexClosesForDate(d, indexNames, config.requestTimeoutMs);
        if (rows && rows.length > 0) {
          for (const r of rows) upsertIndexDay(db, r);
          logFetch(db, 'index', d, 'ok');
        } else if (d < settledBefore) {
          logFetch(db, 'index', d, 'missing');
        }
      } catch {
        indexFailed++;
      }
      if (++done % 100 === 0) log(`[History]   index ${done}/${indexTodo.length}`);
    });
  }

  // 3. NSE Bhavcopy (delivery) archive
  const bhavDone = new Set([...getFetchLogDates(db, 'bhav'), ...getBhavcopyDates(db)]);
  const bhavTodo = archiveDates.filter((d) => !bhavDone.has(d));
  let bhavFailed = 0;
  if (bhavTodo.length > 0) {
    log(`[History] Bhavcopy delivery: ${bhavTodo.length} date(s) to download...`);
    let done = 0;
    await mapPool(bhavTodo, concurrency, async (d) => {
      try {
        const rows = await fetchBhavcopyForDate(d, config.requestTimeoutMs);
        if (rows && rows.length > 0) {
          upsertBhavcopyDay(db, rows.filter((r) => keepSymbols.has(r.symbol)));
          logFetch(db, 'bhav', d, 'ok');
        } else if (d < settledBefore) {
          logFetch(db, 'bhav', d, 'missing');
        }
      } catch {
        bhavFailed++;
      }
      if (++done % 100 === 0) log(`[History]   bhavcopy ${done}/${bhavTodo.length}`);
    });
  }

  // 4. Yahoo prices from priceStart (skip stocks that already cover the window up to the latest day)
  let yahooFailed = 0;
  let yahooSynced = 0;
  if (!skipPrices) {
    const latestBhav = getBhavcopyDates(db)[0] || todayIst;
    const stats = getSymbolStats(db);
    const todo = list
      .map((s) => s.symbol)
      .filter((sym) => {
        const st = stats.get(sym);
        // minDate within 10 days of priceStart counts as covered (holidays / listing date)
        return !st || st.minDate > addDaysIso(priceStart, 10) || st.maxDate < latestBhav;
      });
    if (todo.length > 0) {
      log(`[History] Yahoo prices since ${priceStart}: ${todo.length} stock(s)...`);
      let done = 0;
      await mapPool(todo, config.fetchConcurrency, async (sym) => {
        try {
          const bars = await fetchYahooHistory(sym, {
            startDate: priceStart,
            timeoutMs: config.requestTimeoutMs,
            marketCloseIst: config.marketCloseIst,
          });
          if (bars.length > 0) {
            upsertCandles(db, sym, bars);
            yahooSynced++;
          }
        } catch {
          yahooFailed++;
        }
        if (++done % 50 === 0) log(`[History]   prices ${done}/${todo.length}`);
      });
    }
  }

  const summary = {
    listName,
    stocks: list.length,
    windowStart,
    bhavDays: getBhavcopyDates(db).length,
    indexDays: getIndexDates(db, config.indexName).length,
    bhavFailed,
    indexFailed,
    yahooSynced,
    yahooFailed,
  };
  setMeta(db, 'history_synced_date', todayIst);
  return summary;
}
