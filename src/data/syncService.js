import {
  deleteCandlesOnDate,
  getBhavcopyDates,
  getIndexDates,
  getMeta,
  getSymbolStats,
  getSymbolsWithVolumeMismatch,
  getUniverse,
  replaceUniverse,
  setMeta,
  upsertBhavcopyDay,
  upsertCandles,
  upsertIndexDay,
} from '../db/database.js';
import { getRecentWeekdays, isSessionIncomplete, toIstIsoDate } from '../utils/date.js';
import { mapPool } from '../utils/http.js';
import {
  fetchBhavcopyForDate,
  fetchIndexCloseForDate,
  fetchNiftyMidcap150Universe,
} from './nseFetcher.js';
import { fetchYahooHistory } from './yahooFetcher.js';

/**
 * Synchronize universe, NSE Bhavcopy delivery data, Nifty Midcap 150 index closes,
 * and Yahoo 15-month OHLCV history into SQLite on demand.
 */
// Bump when the stored candle price basis changes, to force one full Yahoo re-download.
// v2: split-adjusted only (no dividend adjustment), matching NSE Bhavcopy prices.
const PRICE_BASIS = 'split_adjusted_v2';

export async function syncMarketData(
  db,
  config,
  { forceRefresh = false, log = console.log, now = new Date() } = {}
) {
  const todayIst = toIstIsoDate(now);

  // 0. Drop any unfinished intraday candle for today that an earlier run may have stored.
  if (isSessionIncomplete(todayIst, config.marketCloseIst, now)) {
    const dropped = deleteCandlesOnDate(db, todayIst);
    if (dropped > 0) log(`[Sync] Dropped ${dropped} unfinished intraday candle(s) for ${todayIst}.`);
  }

  // 1. Universe sync (Nifty Midcap 150)
  let universe = getUniverse(db);
  const lastUniverseSync = getMeta(db, 'universe_synced_date');
  if (forceRefresh || universe.length === 0 || !lastUniverseSync || lastUniverseSync < todayIst) {
    try {
      const freshUniverse = await fetchNiftyMidcap150Universe(config.requestTimeoutMs);
      if (freshUniverse.length > 0) {
        replaceUniverse(db, freshUniverse);
        setMeta(db, 'universe_synced_date', todayIst);
        universe = getUniverse(db);
        log(`[Sync] Universe: ${universe.length} Nifty Midcap 150 stocks loaded.`);
      }
    } catch (err) {
      if (universe.length === 0) throw err;
      log(`[Sync] Universe fetch skipped (${err.message}); using cached ${universe.length} stocks.`);
    }
  }
  const universeSet = new Set(universe.map((u) => u.symbol));
  // Keep storing delivery rows for research lists too (e.g. the list from `npm run history`)
  const bhavSymbols = new Set(universeSet);
  for (const r of db.prepare('SELECT DISTINCT symbol FROM universe_list').all()) bhavSymbols.add(r.symbol);

  // 2. NSE Index closes (Nifty Midcap 150) for Market Regime EMA(20)
  const existingIndexDates = new Set(getIndexDates(db, config.indexName));
  const indexCandidates = getRecentWeekdays(config.indexHistoryDays + 25, todayIst);
  const indexToFetch = [];
  let collectedIndex = 0;

  for (const d of indexCandidates) {
    // Stop once cached + queued dates cover the target (queued holidays simply return nothing)
    if (!forceRefresh && collectedIndex + indexToFetch.length >= config.indexHistoryDays) break;
    if (existingIndexDates.has(d) && !forceRefresh) {
      collectedIndex++;
      continue;
    }
    indexToFetch.push(d);
  }

  // Only fetch missing recent dates up to needed count
  if (indexToFetch.length > 0) {
    let addedIndex = 0;
    const fetched = await mapPool(indexToFetch, config.fetchConcurrency, async (d) => {
      try {
        return await fetchIndexCloseForDate(d, config.indexName, config.requestTimeoutMs);
      } catch {
        return null;
      }
    });
    for (const row of fetched) {
      if (row) {
        upsertIndexDay(db, row);
        addedIndex++;
      }
    }
    if (addedIndex > 0) {
      log(`[Sync] Index (${config.indexName}): synced ${addedIndex} day(s).`);
    }
  }

  // 3. NSE Bhavcopy delivery data (SEC_BHAVDATA_FULL)
  const existingBhavDates = new Set(getBhavcopyDates(db));
  const bhavCandidates = getRecentWeekdays(config.bhavcopyHistoryDays + 20, todayIst);
  const bhavToFetch = [];
  let cachedBhavCount = 0;

  for (const d of bhavCandidates) {
    if (!forceRefresh && cachedBhavCount + bhavToFetch.length >= config.bhavcopyHistoryDays) break;
    if (existingBhavDates.has(d) && !forceRefresh) {
      cachedBhavCount++;
      continue;
    }
    bhavToFetch.push(d);
  }

  if (bhavToFetch.length > 0) {
    let addedBhavDays = 0;
    const fetchedDays = await mapPool(bhavToFetch, config.fetchConcurrency, async (d) => {
      try {
        return await fetchBhavcopyForDate(d, config.requestTimeoutMs);
      } catch {
        return null;
      }
    });
    for (const dayRows of fetchedDays) {
      if (dayRows && dayRows.length > 0) {
        // Store only universe / research-list stocks to keep SQLite lean and fast
        const filtered = dayRows.filter((r) => bhavSymbols.has(r.symbol));
        upsertBhavcopyDay(db, filtered);
        addedBhavDays++;
      }
    }
    if (addedBhavDays > 0) {
      log(`[Sync] NSE Bhavcopy Delivery: synced ${addedBhavDays} trading day(s).`);
    }
  }

  const allBhavDates = getBhavcopyDates(db);
  const latestBhavDate = allBhavDates[0] || todayIst;

  // 4. Yahoo Finance 15-month OHLCV history (only for stale, under-populated or mismatched symbols)
  const stats = getSymbolStats(db);
  const basisChanged = getMeta(db, 'price_basis') !== PRICE_BASIS;
  const mismatched = new Set(
    getSymbolsWithVolumeMismatch(db, latestBhavDate, config.volumeMismatchPct)
  );
  if (mismatched.size > 0) {
    log(`[Sync] ${mismatched.size} stock(s) have a ${latestBhavDate} candle that disagrees with Bhavcopy; re-fetching.`);
  }
  const symbolsToSync = universe
    .map((u) => u.symbol)
    .filter((sym) => {
      if (forceRefresh || basisChanged || mismatched.has(sym)) return true;
      const st = stats.get(sym);
      return !st || st.count < config.minHistoryDays || st.maxDate < latestBhavDate;
    });

  let yahooFailures = 0;
  if (symbolsToSync.length > 0) {
    log(`[Sync] Updating OHLCV history for ${symbolsToSync.length} stock(s)...`);
    await mapPool(symbolsToSync, config.fetchConcurrency, async (sym) => {
      try {
        const bars = await fetchYahooHistory(sym, {
          range: '15mo',
          timeoutMs: config.requestTimeoutMs,
          marketCloseIst: config.marketCloseIst,
        });
        if (bars.length > 0) {
          upsertCandles(db, sym, bars);
        }
      } catch {
        yahooFailures++;
      }
    });
    if (basisChanged && yahooFailures === 0) setMeta(db, 'price_basis', PRICE_BASIS);
  }

  // 5. Fallback bridge: if NSE Bhavcopy already published latestBhavDate but Yahoo lags by a few hours,
  // merge latest Bhavcopy EQ OHLCV bar into daily_candles for any symbol missing latestBhavDate.
  if (latestBhavDate) {
    const bhavLatestRows = db
      .prepare('SELECT symbol, date, open, high, low, close, volume FROM bhavcopy_delivery WHERE date = ?')
      .all(latestBhavDate);
    const updatedStats = getSymbolStats(db);
    for (const r of bhavLatestRows) {
      const st = updatedStats.get(r.symbol);
      const stale = st && (st.maxDate < latestBhavDate || mismatched.has(r.symbol));
      if (
        stale &&
        r.open > 0 &&
        r.high > 0 &&
        r.low > 0 &&
        r.close > 0 &&
        r.volume > 0
      ) {
        upsertCandles(db, r.symbol, [
          {
            date: r.date,
            open: r.open,
            high: r.high,
            low: r.low,
            close: r.close,
            volume: r.volume,
          },
        ]);
      }
    }
  }

  return {
    universeCount: universe.length,
    latestBhavDate,
    bhavDaysCached: allBhavDates.length,
    yahooSynced: symbolsToSync.length - yahooFailures,
    yahooFailures,
  };
}

