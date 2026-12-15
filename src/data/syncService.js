import {
  deleteCandlesOnDate,
  getBhavcopyDates,
  getIndexDates,
  getMeta,
  getSymbolStats,
  getSymbolsWithVolumeMismatch,
  getScanUniverse,
  replaceUniverse,
  replaceUniverseList,
  setMeta,
  upsertBhavcopyDay,
  upsertCandles,
  upsertIndexDay,
} from '../db/database.js';
import { getRecentWeekdays, isSessionIncomplete, toIstIsoDate } from '../utils/date.js';
import { mapPool } from '../utils/http.js';
import {
  fetchBhavcopyForDate,
  fetchIndexClosesForDate,
  fetchUniverseList,
} from './nseFetcher.js';
import { fetchYahooHistory } from './yahooFetcher.js';

/**
 * Synchronize the scan universes (Midcap 150, Smallcap 100), NSE Bhavcopy delivery data, their index closes,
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

  // 1. Universe sync: every scan list (Midcap 150, Smallcap 100) is stored separately in universe_list.
  // The legacy `universe` table keeps Midcap 150 for the backtest and older code paths.
  const scanUniverses = config.scanUniverses ?? [
    { key: 'midcap150', label: 'Nifty Midcap 150', indexName: config.indexName },
  ];
  const lastUniverseSync = getMeta(db, 'universe_synced_date');
  const universeStale = forceRefresh || !lastUniverseSync || lastUniverseSync < todayIst;
  const listsBySymbol = new Map();
  for (const su of scanUniverses) {
    let list = getScanUniverse(db, su.key);
    const listSynced = getMeta(db, `universe_synced_date:${su.key}`);
    if (universeStale || list.length === 0 || !listSynced || listSynced < todayIst) {
      try {
        const fresh = await fetchUniverseList(su.key, config.requestTimeoutMs);
        if (fresh.length > 0) {
          replaceUniverseList(db, su.key, fresh);
          if (su.key === 'midcap150') replaceUniverse(db, fresh);
          setMeta(db, `universe_synced_date:${su.key}`, todayIst);
          list = getScanUniverse(db, su.key);
          log(`[Sync] Universe: ${list.length} ${su.label} stocks loaded.`);
        }
      } catch (err) {
        if (list.length === 0) {
          log(`[Sync] ${su.label} list fetch failed (${err.message}); this scan will be empty until it succeeds.`);
        } else {
          log(`[Sync] ${su.label} list fetch skipped (${err.message}); using cached ${list.length} stocks.`);
        }
      }
    }
    for (const u of list) if (!listsBySymbol.has(u.symbol)) listsBySymbol.set(u.symbol, u);
  }
  if (listsBySymbol.size === 0) throw new Error('No scan universe could be loaded (constituent list download failed).');
  setMeta(db, 'universe_synced_date', todayIst);
  const universe = [...listsBySymbol.values()];
  const universeSet = new Set(universe.map((u) => u.symbol));
  // Keep storing delivery rows for research lists too (e.g. the list from `npm run history`)
  const bhavSymbols = new Set(universeSet);
  for (const r of db.prepare('SELECT DISTINCT symbol FROM universe_list').all()) bhavSymbols.add(r.symbol);

  // 2. NSE Index closes for each scan universe's Market Regime EMA(20), read from one daily file
  const indexNames = [...new Set(scanUniverses.map((su) => su.indexName ?? config.indexName))];
  const indexDateSets = indexNames.map((n) => new Set(getIndexDates(db, n)));
  const hasAllIndices = (d) => indexDateSets.every((set) => set.has(d));
  const indexCandidates = getRecentWeekdays(config.indexHistoryDays + 25, todayIst);
  const indexToFetch = [];
  let collectedIndex = 0;

  for (const d of indexCandidates) {
    // Stop once cached + queued dates cover the target (queued holidays simply return nothing)
    if (!forceRefresh && collectedIndex + indexToFetch.length >= config.indexHistoryDays) break;
    if (hasAllIndices(d) && !forceRefresh) {
      collectedIndex++;
      continue;
    }
    indexToFetch.push(d);
  }

  if (indexToFetch.length > 0) {
    let addedIndex = 0;
    const fetched = await mapPool(indexToFetch, config.fetchConcurrency, async (d) => {
      try {
        return await fetchIndexClosesForDate(d, indexNames, config.requestTimeoutMs);
      } catch {
        return null;
      }
    });
    for (const rows of fetched) {
      if (rows && rows.length > 0) {
        for (const row of rows) upsertIndexDay(db, row);
        addedIndex++;
      }
    }
    if (addedIndex > 0) {
      log(`[Sync] Index (${indexNames.join(', ')}): synced ${addedIndex} day(s).`);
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

