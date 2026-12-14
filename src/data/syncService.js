import {
  getBhavcopyDates,
  getIndexDates,
  getMeta,
  getSymbolStats,
  getUniverse,
  replaceUniverse,
  setMeta,
  upsertBhavcopyDay,
  upsertCandles,
  upsertIndexDay,
} from '../db/database.js';
import { getRecentWeekdays, toIstIsoDate } from '../utils/date.js';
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
export async function syncMarketData(db, config, { forceRefresh = false, log = console.log } = {}) {
  const todayIst = toIstIsoDate();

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

  // 2. NSE Index closes (Nifty Midcap 150) for Market Regime EMA(20)
  const existingIndexDates = new Set(getIndexDates(db, config.indexName));
  const indexCandidates = getRecentWeekdays(config.indexHistoryDays + 25, todayIst);
  const indexToFetch = [];
  let collectedIndex = 0;

  for (const d of indexCandidates) {
    if (collectedIndex >= config.indexHistoryDays && !forceRefresh) break;
    if (existingIndexDates.has(d) && !forceRefresh) {
      collectedIndex++;
      continue;
    }
    indexToFetch.push(d);
    // Count tentatively; holidays won't add rows, so check extra buffer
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
    if (cachedBhavCount >= config.bhavcopyHistoryDays && !forceRefresh) break;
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
        // Store Midcap 150 universe stocks to keep SQLite lean and fast
        const filtered = dayRows.filter((r) => universeSet.has(r.symbol));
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

  // 4. Yahoo Finance 15-month OHLCV history (only for stale or under-populated symbols)
  const stats = getSymbolStats(db);
  const symbolsToSync = universe
    .map((u) => u.symbol)
    .filter((sym) => {
      if (forceRefresh) return true;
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
        });
        if (bars.length > 0) {
          upsertCandles(db, sym, bars);
        }
      } catch {
        yahooFailures++;
      }
    });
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
      if (
        st &&
        st.maxDate < latestBhavDate &&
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

