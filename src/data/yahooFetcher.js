import { fetchText } from '../utils/http.js';
import { isSessionIncomplete, toIstIsoDate } from '../utils/date.js';

/**
 * Parse a Yahoo v8 chart JSON payload into daily OHLCV bars.
 *
 * Prices are Yahoo's raw quote values, which are split-adjusted but NOT dividend-adjusted.
 * This keeps them on the same scale as NSE Bhavcopy prices, so stop-loss and entry levels
 * match the real chart. A bar dated today (IST) is dropped while the session is still open,
 * because Yahoo serves the live, unfinished candle.
 */
export function parseYahooChart(json, { marketCloseIst = '15:45', now = new Date() } = {}) {
  const result = json?.chart?.result?.[0];
  if (!result || !Array.isArray(result.timestamp)) {
    throw new Error('No Yahoo chart data');
  }

  const quote = result.indicators?.quote?.[0];
  if (!quote) throw new Error('Missing quote array');

  const byDate = new Map();
  const timestamps = result.timestamp;

  for (let i = 0; i < timestamps.length; i++) {
    const ts = timestamps[i];
    const open = quote.open?.[i];
    const high = quote.high?.[i];
    const low = quote.low?.[i];
    const close = quote.close?.[i];
    const volume = quote.volume?.[i];

    if (
      ts == null ||
      !Number.isFinite(open) ||
      !Number.isFinite(high) ||
      !Number.isFinite(low) ||
      !Number.isFinite(close) ||
      !Number.isFinite(volume) ||
      close <= 0
    ) {
      continue;
    }

    const date = toIstIsoDate(ts);
    if (isSessionIncomplete(date, marketCloseIst, now)) continue;

    byDate.set(date, {
      date,
      open: Number(open.toFixed(4)),
      high: Number(high.toFixed(4)),
      low: Number(low.toFixed(4)),
      close: Number(close.toFixed(4)),
      volume: Math.round(volume),
    });
  }

  return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Fetch split-adjusted daily OHLCV history from Yahoo Finance for an NSE symbol.
 */
export async function fetchYahooHistory(
  symbol,
  { range = '15mo', startDate = null, timeoutMs = 15000, marketCloseIst = '15:45' } = {}
) {
  const ticker = `${symbol}.NS`;
  // startDate (YYYY-MM-DD) asks for everything from that day to now; otherwise use `range`
  const span = startDate
    ? `period1=${Math.floor(Date.parse(`${startDate}T00:00:00Z`) / 1000)}&period2=${Math.floor(Date.now() / 1000)}`
    : `range=${range}`;
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?${span}&interval=1d`;
  const { text } = await fetchText(url, { timeoutMs });
  try {
    return parseYahooChart(JSON.parse(text), { marketCloseIst });
  } catch (err) {
    throw new Error(`${err.message} for ${ticker}`);
  }
}
