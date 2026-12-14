import { fetchText } from '../utils/http.js';
import { toIstIsoDate } from '../utils/date.js';

/**
 * Fetch split/dividend-adjusted daily OHLCV history from Yahoo Finance for an NSE symbol.
 */
export async function fetchYahooHistory(symbol, { range = '15mo', timeoutMs = 15000 } = {}) {
  const ticker = `${symbol}.NS`;
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?range=${range}&interval=1d&includeAdjustedClose=true`;
  const { text } = await fetchText(url, { timeoutMs });
  const json = JSON.parse(text);

  const result = json?.chart?.result?.[0];
  if (!result || !Array.isArray(result.timestamp)) {
    throw new Error(`No Yahoo chart data for ${ticker}`);
  }

  const quote = result.indicators?.quote?.[0];
  const adjClose = result.indicators?.adjclose?.[0]?.adjclose;
  if (!quote) throw new Error(`Missing quote array for ${ticker}`);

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

    // Apply split/dividend adjustment ratio if adjclose is present so historical SMAs stay aligned
    const adj = Number.isFinite(adjClose?.[i]) && adjClose[i] > 0 ? adjClose[i] : close;
    const factor = adj / close;

    const date = toIstIsoDate(ts);
    byDate.set(date, {
      date,
      open: Number((open * factor).toFixed(4)),
      high: Number((high * factor).toFixed(4)),
      low: Number((low * factor).toFixed(4)),
      close: Number(adj.toFixed(4)),
      volume: Math.round(volume),
    });
  }

  return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
}

