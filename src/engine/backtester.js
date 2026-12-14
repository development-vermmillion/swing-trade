import { evaluateMarketRegime, evaluateStock } from './vpdScanner.js';

/**
 * Simulate a single trade entered on next session open after signal day `signalIdx`.
 *
 * Exit plan: book 50% at T1 and move the stop on the rest to breakeven, exit the rest at T2,
 * at the stop, or at the close of the last holding session. Returns are net of slippage and
 * round-trip costs. Ordering inside a bar is conservative: the stop is checked before targets,
 * and on the bar that first reaches T1, a dip back to entry counts as a breakeven exit.
 */
export function simulateTrade(candles, signalIdx, signal, config, holdDays = config.holdDays ?? 10) {
  if (signalIdx + 1 >= candles.length) {
    return { status: 'NO_FUTURE_BAR' };
  }

  const slip = config.slippagePct ?? 0;
  const entryBar = candles[signalIdx + 1];
  const gapPct = (entryBar.open - signal.close) / signal.close;

  if (gapPct > config.maxGapUpPct) {
    return { status: 'SKIP_GAPUP', gapPct };
  }

  // Stop stays at the signal-day level; entry, targets and size use the actual next-day open
  if (entryBar.open <= signal.stopLoss) {
    return { status: 'SKIP_GAPDOWN_SL', gapPct };
  }
  const res = simulateFromEntry(
    candles,
    { signalIdx, entryIdx: signalIdx + 1, entryPrice: entryBar.open * (1 + slip), stopLoss: signal.stopLoss },
    config,
    holdDays
  );
  if (res.status !== 'TRADED') return { ...res, gapPct };
  return { ...res, symbol: signal.symbol, signalDate: signal.date };
}

/**
 * Manage a position from its fill on bar `entryIdx` at `entryPrice` (slippage included).
 *
 * `intrabarFill` marks a buy-stop that filled during the bar rather than at its open: on that bar
 * the low may have come after the fill, so a low at or below the stop counts as a stop-out, while
 * targets are only checked from the next bar (we cannot tell if the high came after the fill).
 * The time exit is the close of bar `signalIdx + holdDays` (or `entryIdx + holdDays - 1` if later).
 */
export function simulateFromEntry(
  candles,
  { signalIdx, entryIdx, entryPrice, stopLoss, intrabarFill = false },
  config,
  holdDays = config.holdDays ?? 10
) {
  const slip = config.slippagePct ?? 0;
  const costPct = (config.roundTripCostPct ?? 0) * 100;
  const entryBar = candles[entryIdx];

  const riskPerShare = entryPrice - stopLoss;
  if (!(riskPerShare > 0)) return { status: 'SKIP_GAPDOWN_SL' };
  const qty = Math.min(
    Math.floor(config.riskPerTrade / riskPerShare),
    Math.floor((config.capital * config.maxAllocationPct) / entryPrice)
  );
  if (!(qty > 0) || (config.minQtyForTrade > 0 && qty < config.minQtyForTrade)) {
    return { status: 'SKIP_NO_QTY' };
  }

  const target1 = entryPrice * (1 + config.target1Pct);
  const target2 = entryPrice * (1 + config.target2Pct);
  const endIdx = Math.min(candles.length - 1, Math.max(signalIdx + holdDays, entryIdx + holdDays - 1));
  const pct = (px) => ((px - entryPrice) / entryPrice) * 100;

  let hitT1 = false;
  let exitPrice = null; // exit price of the (remaining) position
  let exitIdx = endIdx;
  let outcome = null;

  for (let j = entryIdx; j <= endIdx; j++) {
    const bar = candles[j];
    const activeSl = hitT1 ? entryPrice : stopLoss;

    // Gap below the active stop at the open (skip on the entry bar: entry is at or after this open)
    if (j > entryIdx && bar.open <= activeSl) {
      exitPrice = bar.open * (1 - slip);
      exitIdx = j;
      outcome = hitT1 ? 'T1+BE' : 'SL_HIT';
      break;
    }

    // Stop before targets on the same bar
    if (bar.low <= activeSl) {
      exitPrice = activeSl * (1 - slip);
      exitIdx = j;
      outcome = hitT1 ? 'T1+BE' : 'SL_HIT';
      break;
    }

    if (j === entryIdx && intrabarFill) continue;

    if (!hitT1 && bar.high >= target1) {
      hitT1 = true;
      if (bar.high >= target2) {
        exitPrice = target2;
        exitIdx = j;
        outcome = 'T1+T2';
        break;
      }
      // Bar reached T1 but also traded back to entry: assume the dip came after T1
      if (bar.low <= entryPrice) {
        exitPrice = entryPrice * (1 - slip);
        exitIdx = j;
        outcome = 'T1+BE';
        break;
      }
      continue;
    }

    if (hitT1 && bar.high >= target2) {
      exitPrice = target2;
      exitIdx = j;
      outcome = 'T1+T2';
      break;
    }
  }

  if (outcome === null) {
    exitPrice = candles[endIdx].close * (1 - slip);
    exitIdx = endIdx;
    outcome = hitT1 ? 'T1+TIME' : 'TIME_EXIT';
  }

  // Blend legs: half at T1 when it was reached, the rest at exitPrice
  const grossPct = hitT1 ? 0.5 * pct(target1) + 0.5 * pct(exitPrice) : pct(exitPrice);
  const returnPct = grossPct - costPct;
  const pnlInr = qty * entryPrice * (returnPct / 100);

  return {
    status: 'TRADED',
    entryDate: entryBar.date,
    exitDate: candles[exitIdx].date,
    entryPrice,
    stopLoss,
    exitPrice,
    qty,
    barsHeld: exitIdx - signalIdx,
    outcome,
    returnPct,
    rMultiple: (returnPct / 100) * entryPrice / riskPerShare,
    pnlInr,
  };
}

/**
 * Walk forward across historical dates and evaluate VPD or Price+Vol setups.
 *
 * Trades are accepted in entry-date order under two constraints: one open trade per stock, and
 * at most `config.maxConcurrentPositions` open trades overall. Dates without index data are
 * skipped when `respectRegime` is on (the regime cannot be confirmed).
 *
 * Caveat: the universe is today's index membership, so results carry survivorship bias.
 */
export function runHistoricalBacktest({
  universe,
  candlesBySymbol,
  deliveryBySymbol,
  indexHistory,
  config,
  lookbackDays = 40,
  holdDays = config.holdDays ?? 10,
  requireDelivery = true,
  respectRegime = true,
}) {
  const indexDates = new Map();
  for (let idx = 0; idx < indexHistory.length; idx++) {
    indexDates.set(indexHistory[idx].date, idx);
  }
  const regimeCache = new Map();
  const regimeFor = (date) => {
    if (!regimeCache.has(date)) {
      const idxEnd = indexDates.get(date);
      regimeCache.set(date, evaluateMarketRegime(indexHistory.slice(0, idxEnd + 1), config));
    }
    return regimeCache.get(date);
  };

  const candidates = [];
  let rawSignals = 0;
  let blockedRegime = 0;
  let regimeUnknown = 0;
  let skippedGap = 0;
  let skippedNoQty = 0;

  const evalConfig = requireDelivery
    ? config
    : { ...config, minDeliveryPct: 0, minDeliverySpike: 0, minDeliveryHistoryDays: 0 };

  const allowedSeries = config.allowedSeries ? new Set(config.allowedSeries) : null;
  for (const item of universe) {
    // Same series filter as the live scanner (drops REITs/InvITs such as EMBASSY, series RR)
    if (allowedSeries && item.series && !allowedSeries.has(item.series.toUpperCase())) continue;
    const candles = candlesBySymbol.get(item.symbol) || [];
    const delivery = deliveryBySymbol.get(item.symbol) || [];
    if (candles.length < config.minHistoryDays + 10) continue;

    const startIdx = Math.max(config.minHistoryDays, candles.length - lookbackDays);
    const endIdx = candles.length - 2; // Need at least 1 future bar

    for (let i = startIdx; i <= endIdx; i++) {
      const sliceCandles = candles.slice(0, i + 1);
      const curDate = sliceCandles[sliceCandles.length - 1].date;

      const sliceDelivery = delivery.filter((d) => d.date <= curDate);
      if (requireDelivery && sliceDelivery.length < config.minDeliveryHistoryDays + 1) continue;

      const signal = evaluateStock(item.symbol, sliceCandles, sliceDelivery, evalConfig);
      if (signal.skipped) continue;
      if (!requireDelivery) {
        // Extended OHLCV backtest: ignore the delivery rule
        signal.allPassed =
          signal.rules.trend &&
          signal.rules.contraction &&
          signal.rules.volDry &&
          signal.rules.pocketPivot &&
          signal.stopPass;
      }
      if (!signal.allPassed) continue;
      rawSignals++;

      if (respectRegime) {
        if (!indexDates.has(curDate)) {
          regimeUnknown++;
          continue;
        }
        const regime = regimeFor(curDate);
        if (!regime.isBullish) {
          if (regime.available) blockedRegime++;
          else regimeUnknown++;
          continue;
        }
      }

      const sim = simulateTrade(candles, i, signal, config, holdDays);
      if (sim.status === 'SKIP_GAPUP' || sim.status === 'SKIP_GAPDOWN_SL') {
        skippedGap++;
        continue;
      }
      if (sim.status === 'SKIP_NO_QTY') {
        skippedNoQty++;
        continue;
      }
      if (sim.status === 'TRADED') candidates.push(sim);
    }
  }

  // Accept trades chronologically under per-stock and portfolio limits
  candidates.sort((a, b) => a.entryDate.localeCompare(b.entryDate) || a.symbol.localeCompare(b.symbol));
  const maxOpen = config.maxConcurrentPositions > 0 ? config.maxConcurrentPositions : Infinity;
  const trades = [];
  let skippedPortfolio = 0;
  for (const c of candidates) {
    // A position exiting on the entry day is still open at that day's open
    const open = trades.filter((t) => t.exitDate >= c.entryDate);
    if (open.some((t) => t.symbol === c.symbol)) continue; // already in this stock
    if (open.length >= maxOpen) {
      skippedPortfolio++;
      continue;
    }
    trades.push(c);
  }

  trades.sort((a, b) => a.signalDate.localeCompare(b.signalDate) || a.symbol.localeCompare(b.symbol));

  const wins = trades.filter((t) => t.returnPct > 0);
  const losses = trades.filter((t) => t.returnPct <= 0);
  const grossWin = wins.reduce((s, t) => s + t.pnlInr, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.pnlInr, 0));
  const totalPnl = trades.reduce((s, t) => s + t.pnlInr, 0);
  const avgRet = trades.length > 0 ? trades.reduce((s, t) => s + t.returnPct, 0) / trades.length : 0;
  const avgR = trades.length > 0 ? trades.reduce((s, t) => s + t.rMultiple, 0) / trades.length : 0;

  // Max drawdown of cumulative P&L, booked on exit date
  let equity = 0;
  let peak = 0;
  let maxDrawdownInr = 0;
  for (const t of [...trades].sort((a, b) => a.exitDate.localeCompare(b.exitDate))) {
    equity += t.pnlInr;
    peak = Math.max(peak, equity);
    maxDrawdownInr = Math.max(maxDrawdownInr, peak - equity);
  }

  return {
    rawSignals,
    blockedRegime,
    regimeUnknown,
    skippedGap,
    skippedNoQty,
    skippedPortfolio,
    tradeCount: trades.length,
    winCount: wins.length,
    lossCount: losses.length,
    winRatePct: trades.length > 0 ? (wins.length / trades.length) * 100 : 0,
    avgReturnPct: avgRet,
    avgR,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0,
    totalPnlInr: totalPnl,
    maxDrawdownInr,
    t1Count: trades.filter((t) => t.outcome.startsWith('T1') && t.outcome !== 'T1+T2').length,
    t2Count: trades.filter((t) => t.outcome === 'T1+T2').length,
    slCount: trades.filter((t) => t.outcome === 'SL_HIT').length,
    trades,
  };
}

/**
 * Find recent setups (5/5 or 4/5 with Pocket Pivot + Institutional Delivery) across cached Bhavcopy days.
 */
export function findRecentDeliverySetups({
  universe,
  candlesBySymbol,
  deliveryBySymbol,
  config,
  lookbackDays = 45,
}) {
  const allowedSeries = config.allowedSeries ? new Set(config.allowedSeries) : null;
  const setups = [];

  for (const item of universe) {
    if (allowedSeries && item.series && !allowedSeries.has(item.series.toUpperCase())) continue;
    const candles = candlesBySymbol.get(item.symbol) || [];
    const delivery = deliveryBySymbol.get(item.symbol) || [];
    if (candles.length < config.minHistoryDays || delivery.length < config.minDeliveryHistoryDays + 1) {
      continue;
    }

    const startIdx = Math.max(config.minHistoryDays, candles.length - lookbackDays);
    for (let i = startIdx; i < candles.length - 1; i++) {
      const sliceCandles = candles.slice(0, i + 1);
      const curDate = sliceCandles[sliceCandles.length - 1].date;
      const sliceDelivery = delivery.filter((d) => d.date <= curDate);
      const sig = evaluateStock(item.symbol, sliceCandles, sliceDelivery, config);

      if (sig.skipped) continue;
      if (sig.passedCount >= 4 && sig.rules.pocketPivot && sig.rules.delivery) {
        const nextOpen = candles[i + 1].open;
        const fut = candles.slice(i + 1, Math.min(candles.length, i + 11));
        const maxHigh = Math.max(...fut.map((b) => b.high));
        const maxGainPct = nextOpen > 0 ? ((maxHigh - nextOpen) / nextOpen) * 100 : 0;

        setups.push({
          signalDate: curDate,
          symbol: item.symbol,
          close: sig.close,
          extFromSma50: sig.extFromSma50,
          contractionPct: sig.contractionPct,
          delivPer: sig.delivPer,
          delivSpike: sig.delivSpike,
          passedCount: sig.passedCount,
          failedReasons: sig.allPassed ? 'ALL 5 PASSED' : sig.failedReasons,
          maxGain10dPct: maxGainPct,
        });
      }
    }
  }

  return setups.sort((a, b) => b.signalDate.localeCompare(a.signalDate) || a.symbol.localeCompare(b.symbol));
}

