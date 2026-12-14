import { simulateFromEntry } from './backtester.js';
import { evaluateMarketRegime, evaluateStock } from './vpdScanner.js';

// Bars handed to evaluateStock per date. ~15 months, the same depth the live scanner sees,
// and enough for SMA(200) + its 20-day slope and the 52-week high.
const EVAL_WINDOW_BARS = 320;
const DELIVERY_WINDOW_ROWS = 40;

/**
 * Walk every stock and date in [startDate, endDate] once and keep each bar where the base
 * conditions (trend + contraction + volume dry-up) hold. Every research variant is built
 * from these setups, so the expensive rule evaluation runs once per config.
 */
export function collectSetups({ universe, candlesBySymbol, deliveryBySymbol, config, startDate, endDate }) {
  const allowedSeries = config.allowedSeries ? new Set(config.allowedSeries) : null;
  const setups = [];

  for (const item of universe) {
    if (allowedSeries && item.series && !allowedSeries.has(item.series.toUpperCase())) continue;
    const candles = candlesBySymbol.get(item.symbol) || [];
    if (candles.length < config.minHistoryDays + 2) continue;
    const delivery = deliveryBySymbol.get(item.symbol) || [];

    let dp = -1; // last delivery row dated <= current bar
    for (let i = config.minHistoryDays; i < candles.length - 1; i++) {
      const date = candles[i].date;
      while (dp + 1 < delivery.length && delivery[dp + 1].date <= date) dp++;
      if (date < startDate || date > endDate) continue;

      const window = candles.slice(Math.max(0, i + 1 - EVAL_WINDOW_BARS), i + 1);
      const deliv = dp >= 0 ? delivery.slice(Math.max(0, dp + 1 - DELIVERY_WINDOW_ROWS), dp + 1) : [];
      const sig = evaluateStock(item.symbol, window, deliv, config);
      if (sig.skipped) continue;
      if (!(sig.rules.trend && sig.rules.contraction && sig.rules.volDry)) continue;

      setups.push({
        symbol: item.symbol,
        idx: i,
        date,
        close: sig.close,
        high: sig.high,
        hh10: sig.hh10,
        ll10: sig.ll10,
        stopLoss: sig.stopLoss,
        score: sig.score,
        pocketPivot: sig.rules.pocketPivot,
        delivery: sig.rules.delivery,
        stopPass: sig.stopPass,
      });
    }
  }
  return setups;
}

/**
 * Base signal definitions:
 *  - pivot: trend + contraction + dry-up + pocket pivot + stop within limit (no delivery rule)
 *  - vpd:   pivot + NSE delivery spike (the full 5/5 scanner signal)
 *  - pre:   trend + contraction + dry-up only; traded with a buy-stop above the base high
 */
export function setupMatchesBase(setup, base) {
  if (base === 'pre') return true;
  const pivot = setup.pocketPivot && setup.stopPass;
  if (base === 'pivot') return pivot;
  if (base === 'vpd') return pivot && setup.delivery;
  throw new Error(`Unknown base "${base}"`);
}

/**
 * IBD-style RS rating per date: percentile (1-99) of 0.4*R63 + 0.2*R126 + 0.2*R189 + 0.2*R252
 * across every stock with 252 bars of history on that date. Returns Map(date -> Map(symbol -> rating)).
 */
export function computeRsRatings(universe, candlesBySymbol) {
  const scoresByDate = new Map();
  for (const item of universe) {
    const candles = candlesBySymbol.get(item.symbol) || [];
    for (let i = 252; i < candles.length; i++) {
      const c = candles[i].close;
      const r = (k) => c / candles[i - k].close - 1;
      const score = 0.4 * r(63) + 0.2 * r(126) + 0.2 * r(189) + 0.2 * r(252);
      if (!Number.isFinite(score)) continue;
      const date = candles[i].date;
      if (!scoresByDate.has(date)) scoresByDate.set(date, []);
      scoresByDate.get(date).push([item.symbol, score]);
    }
  }
  const ratings = new Map();
  for (const [date, list] of scoresByDate) {
    list.sort((a, b) => a[1] - b[1]);
    const n = list.length;
    const m = new Map();
    list.forEach(([sym], rank) => {
      m.set(sym, n > 1 ? Math.max(1, Math.min(99, Math.round((rank / (n - 1)) * 98) + 1)) : 50);
    });
    ratings.set(date, m);
  }
  return ratings;
}

/**
 * Create a cached regime lookup by date. Dates without index data return null (unknown).
 */
export function makeRegimeLookup(indexHistory, config) {
  const pos = new Map(indexHistory.map((r, k) => [r.date, k]));
  const cache = new Map();
  return (date) => {
    if (!pos.has(date)) return null;
    if (!cache.has(date)) {
      const k = pos.get(date);
      cache.set(date, evaluateMarketRegime(indexHistory.slice(Math.max(0, k - 150), k + 1), config));
    }
    return cache.get(date);
  };
}

/**
 * Stock return minus benchmark return over `lookback` sessions ending on the setup bar.
 * Returns null when either series is too short.
 */
export function relativeReturn(candles, idx, benchmark, lookback) {
  if (idx < lookback) return null;
  const k = benchmark.pos.get(candles[idx].date);
  const k0 = benchmark.pos.get(candles[idx - lookback].date);
  if (k == null || k0 == null) return null;
  const stockRet = candles[idx].close / candles[idx - lookback].close - 1;
  const idxRet = benchmark.rows[k].close / benchmark.rows[k0].close - 1;
  return stockRet - idxRet;
}

/**
 * Turn a setup into a filled trade.
 *  - open:      buy at the next session's open (skip if it gaps up more than maxGapUpPct)
 *  - stopHigh:  buy-stop just above the signal-day high, live for buyStopValidDays sessions
 *  - stopPivot: buy-stop just above the 10-day base high (incl. today), live for the next session
 * A buy-stop that the open gaps through fills at the open, unless that open is more than
 * maxGapUpPct above the trigger. An order is cancelled if price trades at the stop first.
 */
export function enterTrade(candles, setup, entry, config, holdDays) {
  const slip = config.slippagePct ?? 0;
  const i = setup.idx;
  if (i + 1 >= candles.length) return { status: 'NO_FUTURE_BAR' };

  if (entry === 'open') {
    const bar = candles[i + 1];
    if ((bar.open - setup.close) / setup.close > config.maxGapUpPct) return { status: 'SKIP_GAPUP' };
    if (bar.open <= setup.stopLoss) return { status: 'SKIP_GAPDOWN_SL' };
    return simulateFromEntry(
      candles,
      { signalIdx: i, entryIdx: i + 1, entryPrice: bar.open * (1 + slip), stopLoss: setup.stopLoss },
      config,
      holdDays
    );
  }

  const buffer = 1 + (config.buyStopBufferPct ?? 0.001);
  let trigger;
  let validDays;
  if (entry === 'stopHigh') {
    trigger = setup.high * buffer;
    validDays = config.buyStopValidDays ?? 3;
  } else if (entry === 'stopPivot') {
    // Only arm while price is still inside the base (not already through the pivot)
    const pivot = Math.max(setup.hh10, setup.high);
    if (setup.close >= pivot) return { status: 'NOT_ARMED' };
    trigger = pivot * buffer;
    validDays = 1;
  } else {
    throw new Error(`Unknown entry "${entry}"`);
  }

  for (let j = i + 1; j <= Math.min(candles.length - 1, i + validDays); j++) {
    const bar = candles[j];
    let fill = null;
    let intrabarFill = false;
    if (bar.open >= trigger) {
      if (bar.open > trigger * (1 + config.maxGapUpPct)) return { status: 'SKIP_GAPUP' };
      fill = bar.open * (1 + slip);
    } else if (bar.high >= trigger) {
      fill = trigger * (1 + slip);
      intrabarFill = true;
    } else if (bar.low <= setup.stopLoss) {
      return { status: 'CANCELLED_STOP' };
    }
    if (fill === null) continue;

    if (config.maxSlPct > 0 && (fill - setup.stopLoss) / fill > config.maxSlPct) {
      return { status: 'SKIP_WIDE_SL' };
    }
    return simulateFromEntry(
      candles,
      { signalIdx: j - 1, entryIdx: j, entryPrice: fill, stopLoss: setup.stopLoss, intrabarFill },
      config,
      holdDays
    );
  }
  return { status: 'NOT_TRIGGERED' };
}

/**
 * Run one variant over pre-collected setups: base filter, regime, optional RS filter, entry
 * method, then accept trades in entry-date order (best score first on the same day) with one
 * open trade per stock and at most `maxPositions` open trades.
 */
export function runVariant({
  setups,
  candlesBySymbol,
  regimeFor,
  rsRatings,
  benchmark,
  config,
  base,
  entry = 'open',
  rs = 'none',
  holdDays = config.holdDays ?? 10,
  maxPositions = Infinity,
}) {
  const counts = { signals: 0, regimeBlocked: 0, rsBlocked: 0, notFilled: 0 };
  const candidates = [];

  for (const s of setups) {
    if (!setupMatchesBase(s, base)) continue;
    counts.signals++;

    const regime = regimeFor(s.date);
    if (!regime || !regime.isBullish) {
      counts.regimeBlocked++;
      continue;
    }

    const candles = candlesBySymbol.get(s.symbol);
    if (rs === 'index') {
      const rel = relativeReturn(candles, s.idx, benchmark, config.rsLookback ?? 63);
      if (rel == null || rel <= 0) {
        counts.rsBlocked++;
        continue;
      }
    } else if (rs === 'rating') {
      const rating = rsRatings.get(s.date)?.get(s.symbol);
      if (rating == null || rating < (config.minRsRating ?? 70)) {
        counts.rsBlocked++;
        continue;
      }
    }

    const sim = enterTrade(candles, s, entry, config, holdDays);
    if (sim.status !== 'TRADED') {
      counts.notFilled++;
      continue;
    }
    candidates.push({ ...sim, symbol: s.symbol, signalDate: s.date, score: s.score });
  }

  candidates.sort(
    (a, b) => a.entryDate.localeCompare(b.entryDate) || b.score - a.score || a.symbol.localeCompare(b.symbol)
  );
  const trades = [];
  let capSkipped = 0;
  for (const c of candidates) {
    const open = trades.filter((t) => t.exitDate >= c.entryDate);
    if (open.some((t) => t.symbol === c.symbol)) continue;
    if (open.length >= maxPositions) {
      capSkipped++;
      continue;
    }
    trades.push(c);
  }
  return { trades, counts: { ...counts, capSkipped } };
}

/**
 * Win rate, profit factor, average R and P&L for a list of trades.
 */
export function summarizeTrades(trades) {
  const n = trades.length;
  const wins = trades.filter((t) => t.returnPct > 0);
  const grossWinR = wins.reduce((s, t) => s + t.rMultiple, 0);
  const grossLossR = Math.abs(trades.filter((t) => t.returnPct <= 0).reduce((s, t) => s + t.rMultiple, 0));

  let equity = 0;
  let peak = 0;
  let maxDrawdownInr = 0;
  for (const t of [...trades].sort((a, b) => a.exitDate.localeCompare(b.exitDate))) {
    equity += t.pnlInr;
    peak = Math.max(peak, equity);
    maxDrawdownInr = Math.max(maxDrawdownInr, peak - equity);
  }

  return {
    trades: n,
    winRatePct: n > 0 ? (wins.length / n) * 100 : 0,
    // Profit factor in R, so it does not depend on position size
    profitFactor: grossLossR > 0 ? grossWinR / grossLossR : grossWinR > 0 ? Infinity : 0,
    avgR: n > 0 ? trades.reduce((s, t) => s + t.rMultiple, 0) / n : 0,
    avgReturnPct: n > 0 ? trades.reduce((s, t) => s + t.returnPct, 0) / n : 0,
    totalPnlInr: equity,
    maxDrawdownInr,
  };
}

/**
 * Date that splits the window so the last `oosFraction` of trading dates is out-of-sample.
 */
export function splitDateFor(indexHistory, startDate, endDate, oosFraction) {
  const dates = indexHistory.map((r) => r.date).filter((d) => d >= startDate && d <= endDate);
  if (dates.length === 0) return endDate;
  return dates[Math.min(dates.length - 1, Math.floor(dates.length * (1 - oosFraction)))];
}

export const RESEARCH_VARIANTS = [
  { id: 'base', label: 'Baseline: next-day open', entry: 'open', rs: 'none' },
  { id: 'stop', label: 'Buy-stop above signal high', entry: 'stopHigh', rs: 'none' },
  { id: 'rsIdx', label: 'RS > index (3M)', entry: 'open', rs: 'index' },
  { id: 'rs70', label: 'RS rating >= 70', entry: 'open', rs: 'rating' },
  { id: 'stopRs70', label: 'Buy-stop + RS rating >= 70', entry: 'stopHigh', rs: 'rating' },
];

export const PRE_BREAKOUT_VARIANTS = [
  { id: 'pre', label: 'Pre-breakout buy-stop at pivot', entry: 'stopPivot', rs: 'none' },
  { id: 'preRs70', label: 'Pre-breakout + RS rating >= 70', entry: 'stopPivot', rs: 'rating' },
];

/**
 * Run the full research grid: for each profile (rule config) and base, every variant, with
 * stats for in-sample, out-of-sample and the whole window, uncapped (signal quality) and with
 * the live 2-position cap (what the account would have done).
 */
export function runResearch({
  universe,
  candlesBySymbol,
  deliveryBySymbol,
  indexHistory,
  benchmarkHistory = indexHistory,
  profiles,
  startDate,
  endDate,
  oosFraction = 0.4,
  holdDays,
  log = () => {},
}) {
  const splitDate = splitDateFor(indexHistory, startDate, endDate, oosFraction);
  const rsRatings = computeRsRatings(universe, candlesBySymbol);
  const benchmark = { rows: benchmarkHistory, pos: new Map(benchmarkHistory.map((r, k) => [r.date, k])) };
  const rows = [];
  const allTrades = [];

  for (const profile of profiles) {
    const config = profile.config;
    log(`[Research] Evaluating ${profile.name} rules on every stock and date...`);
    const setups = collectSetups({ universe, candlesBySymbol, deliveryBySymbol, config, startDate, endDate });
    const regimeFor = makeRegimeLookup(indexHistory, config);
    const hold = holdDays ?? config.holdDays ?? 10;

    const grid = [
      ...['pivot', 'vpd'].flatMap((base) => RESEARCH_VARIANTS.map((v) => ({ base, ...v }))),
      ...PRE_BREAKOUT_VARIANTS.map((v) => ({ base: 'pre', ...v })),
    ];
    for (const v of grid) {
      const common = { setups, candlesBySymbol, regimeFor, rsRatings, benchmark, config, base: v.base, entry: v.entry, rs: v.rs, holdDays: hold };
      const uncapped = runVariant(common);
      const capped = runVariant({ ...common, maxPositions: config.maxConcurrentPositions || Infinity });
      const name = `${profile.name} | ${BASE_LABELS[v.base]} | ${v.label}`;
      const is = uncapped.trades.filter((t) => t.signalDate < splitDate);
      const oos = uncapped.trades.filter((t) => t.signalDate >= splitDate);
      rows.push({
        profile: profile.name,
        base: v.base,
        variant: v.id,
        name,
        counts: uncapped.counts,
        inSample: summarizeTrades(is),
        outOfSample: summarizeTrades(oos),
        full: summarizeTrades(uncapped.trades),
        capped: summarizeTrades(capped.trades),
      });
      for (const t of uncapped.trades) {
        allTrades.push({ variant: name, period: t.signalDate < splitDate ? 'IS' : 'OOS', ...t });
      }
    }
  }
  return { splitDate, rows, trades: allTrades };
}

export const BASE_LABELS = {
  pivot: 'VCP+Pivot',
  vpd: 'VPD (+Delivery)',
  pre: 'VCP base',
};
