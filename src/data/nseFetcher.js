import { parseCsv } from '../utils/csv.js';
import { fetchText } from '../utils/http.js';
import { isoToDdmmyyyy, parseNseDate } from '../utils/date.js';

const MIDCAP150_URL = 'https://www.niftyindices.com/IndexConstituent/ind_niftymidcap150list.csv';

function toNum(val) {
  if (val === undefined || val === null) return null;
  const s = String(val).trim();
  if (!s || s === '-' || s === 'NA') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/**
 * Fetch official Nifty Midcap 150 constituent list.
 */
export async function fetchNiftyMidcap150Universe(timeoutMs = 15000) {
  const { text } = await fetchText(MIDCAP150_URL, { timeoutMs });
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
