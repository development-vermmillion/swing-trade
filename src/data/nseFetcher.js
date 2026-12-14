import { parseCsv } from '../utils/csv.js';
import { fetchText } from '../utils/http.js';
import { isoToDdmmyyyy, parseNseDate } from '../utils/date.js';

// Index constituent lists. NSE mirrors them on its archive host, used as a fallback.
export const UNIVERSE_LISTS = {
  midcap150: {
    label: 'Nifty Midcap 150',
    urls: [
      'https://www.niftyindices.com/IndexConstituent/ind_niftymidcap150list.csv',
      'https://nsearchives.nseindia.com/content/indices/ind_niftymidcap150list.csv',
    ],
  },
  smallcap100: {
    label: 'Nifty Smallcap 100',
    urls: [
      'https://www.niftyindices.com/IndexConstituent/ind_niftysmallcap100list.csv',
      'https://nsearchives.nseindia.com/content/indices/ind_niftysmallcap100list.csv',
    ],
  },
  // ~250 stocks: Nifty Midcap 150 + Nifty Smallcap 100
  midsmall250: { label: 'Nifty Midcap 150 + Smallcap 100', parts: ['midcap150', 'smallcap100'] },
  nifty500: {
    label: 'Nifty 500',
    urls: [
      'https://www.niftyindices.com/IndexConstituent/ind_nifty500list.csv',
      'https://nsearchives.nseindia.com/content/indices/ind_nifty500list.csv',
    ],
  },
};

function toNum(val) {
  if (val === undefined || val === null) return null;
  const s = String(val).trim();
  if (!s || s === '-' || s === 'NA') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/**
 * Parse an index constituent CSV (Company Name, Industry, Symbol, Series, ISIN Code).
 */
export function parseUniverseCsv(text) {
  const rows = parseCsv(text);

  return rows
    .filter((r) => r.Symbol && !/^Dummy/i.test(r.Symbol))
    .map((r) => ({
      companyName: r['Company Name'] || r.Symbol,
      industry: r.Industry || '',
      symbol: r.Symbol.trim().toUpperCase(),
      series: (r.Series || 'EQ').trim().toUpperCase(),
      isin: (r['ISIN Code'] || '').trim(),
    }));
}

/**
 * Fetch an index constituent list by key (see UNIVERSE_LISTS), trying each mirror in turn.
 */
export async function fetchUniverseList(listName, timeoutMs = 15000) {
  const list = UNIVERSE_LISTS[listName];
  if (!list) throw new Error(`Unknown universe "${listName}" (use ${Object.keys(UNIVERSE_LISTS).join(', ')})`);
  if (list.parts) {
    const bySymbol = new Map();
    for (const part of list.parts) {
      for (const s of await fetchUniverseList(part, timeoutMs)) if (!bySymbol.has(s.symbol)) bySymbol.set(s.symbol, s);
    }
    return [...bySymbol.values()];
  }
  let lastError;
  for (const url of list.urls) {
    try {
      const { text } = await fetchText(url, { timeoutMs });
      const stocks = parseUniverseCsv(text);
      if (stocks.length > 0) return stocks;
      lastError = new Error(`Empty constituent list from ${url}`);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

/**
 * Fetch official Nifty Midcap 150 constituent list.
 */
export async function fetchNiftyMidcap150Universe(timeoutMs = 15000) {
  return fetchUniverseList('midcap150', timeoutMs);
}

/**
 * Fetch NSE SEC_BHAVDATA_FULL CSV for a given ISO date (YYYY-MM-DD).
 * Returns parsed EQ rows or null if market was closed / file not yet published (404).
 */
export async function fetchBhavcopyForDate(isoDate, timeoutMs = 15000) {
  const ddmmyyyy = isoToDdmmyyyy(isoDate);
  const url = `https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_${ddmmyyyy}.csv`;
  const { status, text } = await fetchText(url, { timeoutMs, allow404: true });
  if (status === 404 || !text) return null;

  const rows = parseCsv(text);
  const parsed = [];

  const ALLOWED_SERIES = new Set(['EQ', 'RR', 'BE', 'BZ']);

  for (const r of rows) {
    const series = (r.SERIES || '').trim().toUpperCase();
    if (!ALLOWED_SERIES.has(series)) continue;

    const symbol = (r.SYMBOL || '').trim().toUpperCase();
    const rowDate = parseNseDate(r.DATE1) || isoDate;
    const open = toNum(r.OPEN_PRICE);
    const high = toNum(r.HIGH_PRICE);
    const low = toNum(r.LOW_PRICE);
    const close = toNum(r.CLOSE_PRICE);
    const volume = toNum(r.TTL_TRD_QNTY);
    const delivQty = toNum(r.DELIV_QTY);
    const delivPer = toNum(r.DELIV_PER);

    if (!symbol || close === null || volume === null) continue;

    parsed.push({
      symbol,
      date: rowDate,
      open,
      high,
      low,
      close,
      volume,
      delivQty,
      delivPer,
    });
  }

  return parsed;
}

/**
 * Parse one NSE ind_close_all CSV and return the rows of the wanted indices (names matched case-insensitively).
 */
export function parseIndexCloseCsv(text, indexNames, isoDate) {
  const wanted = new Map(indexNames.map((n) => [n.trim().toLowerCase(), n]));
  const out = [];
  for (const r of parseCsv(text)) {
    const name = wanted.get((r['Index Name'] || '').trim().toLowerCase());
    if (!name) continue;
    const close = toNum(r['Closing Index Value']);
    if (close === null) continue;
    out.push({
      indexName: name,
      date: parseNseDate(r['Index Date']) || isoDate,
      open: toNum(r['Open Index Value']),
      high: toNum(r['High Index Value']),
      low: toNum(r['Low Index Value']),
      close,
    });
  }
  return out;
}

/**
 * Fetch NSE daily index closes for several indices from the one daily file.
 * Returns null when there is no file for the date (holiday / not yet published).
 */
export async function fetchIndexClosesForDate(isoDate, indexNames, timeoutMs = 15000) {
  const ddmmyyyy = isoToDdmmyyyy(isoDate);
  const url = `https://nsearchives.nseindia.com/content/indices/ind_close_all_${ddmmyyyy}.csv`;
  const { status, text } = await fetchText(url, { timeoutMs, allow404: true });
  if (status === 404 || !text) return null;
  return parseIndexCloseCsv(text, indexNames, isoDate);
}

/**
 * Fetch NSE daily index closes for a given ISO date and extract target index.
 */
export async function fetchIndexCloseForDate(isoDate, targetIndexName = 'Nifty Midcap 150', timeoutMs = 15000) {
  const ddmmyyyy = isoToDdmmyyyy(isoDate);
  const url = `https://nsearchives.nseindia.com/content/indices/ind_close_all_${ddmmyyyy}.csv`;
  const { status, text } = await fetchText(url, { timeoutMs, allow404: true });
  if (status === 404 || !text) return null;

  const rows = parseCsv(text);
  const target = targetIndexName.trim().toLowerCase();
  const match = rows.find((r) => (r['Index Name'] || '').trim().toLowerCase() === target);
  if (!match) return null;

  const close = toNum(match['Closing Index Value']);
  if (close === null) return null;

  return {
    indexName: targetIndexName,
    date: parseNseDate(match['Index Date']) || isoDate,
    open: toNum(match['Open Index Value']),
    high: toNum(match['High Index Value']),
    low: toNum(match['Low Index Value']),
    close,
  };
}
