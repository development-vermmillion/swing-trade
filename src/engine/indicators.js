/**
 * Simple Moving Average aligned with input array (null where insufficient history).
 */
export function sma(values, period) {
  const out = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;

  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) {
      sum -= values[i - period];
    }
    if (i >= period - 1) {
      out[i] = sum / period;
    }
  }
  return out;
}

/**
 * Exponential Moving Average seeded with first-period SMA, aligned with input array.
 */
export function ema(values, period) {
  const out = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;

  let seedSum = 0;
  for (let i = 0; i < period; i++) {
    seedSum += values[i];
  }
  let prev = seedSum / period;
  out[period - 1] = prev;

  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

/**
 * Wilder's Average True Range (ATR) aligned with candles array.
 */
export function atr(candles, period = 14) {
  const out = new Array(candles.length).fill(null);
  if (period <= 0 || candles.length < period + 1) return out;

  const tr = new Array(candles.length).fill(0);
  tr[0] = candles[0].high - candles[0].low;
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const prevClose = candles[i - 1].close;
    tr[i] = Math.max(
      c.high - c.low,
      Math.abs(c.high - prevClose),
      Math.abs(c.low - prevClose)
    );
  }

  let seed = 0;
  for (let i = 1; i <= period; i++) {
    seed += tr[i];
  }
  let prevAtr = seed / period;
  out[period] = prevAtr;

  for (let i = period + 1; i < candles.length; i++) {
    prevAtr = (prevAtr * (period - 1) + tr[i]) / period;
    out[i] = prevAtr;
  }
  return out;
}

export function highestHigh(candles, endIdxInclusive, lookback) {
  const start = Math.max(0, endIdxInclusive - lookback + 1);
  let max = -Infinity;
  for (let i = start; i <= endIdxInclusive; i++) {
    if (candles[i].high > max) max = candles[i].high;
  }
  return max;
}

export function lowestLow(candles, endIdxInclusive, lookback) {
  const start = Math.max(0, endIdxInclusive - lookback + 1);
  let min = Infinity;
  for (let i = start; i <= endIdxInclusive; i++) {
    if (candles[i].low < min) min = candles[i].low;
  }
  return min;
}

