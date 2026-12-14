import { evaluateMarketRegime, evaluateStock } from './vpdScanner.js';

/**
 * Simulate a single trade entered on next session open after signal day `signalIdx`.
 * Uses conservative intrabar ordering (stop-loss checked before target on the same bar).
 */
export function simulateTrade(candles, signalIdx, signal, config, holdDays = 10) {
  if (signalIdx + 1 >= candles.length) {
    return { status: 'NO_FUTURE_BAR' };
  }

  const entryBar = candles[signalIdx + 1];
  const entryPrice = entryBar.open;
  const gapPct = (entryPrice - signal.close) / signal.close;

  if (gapPct > config.maxGapUpPct) {
    return {
      status: 'SKIP_GAPUP',
      gapPct,
    };
  }

  // Re-anchor SL & targets relative to actual next-day open entry
  const stopLoss = signal.stopLoss;
  if (entryPrice <= stopLoss) {
    return {
      status: 'SKIP_GAPDOWN_SL',
      gapPct,
    };
  }

  const target1 = entryPrice * (1 + config.target1Pct);
  const target2 = entryPrice * (1 + config.target2Pct);
  const endIdx = Math.min(candles.length - 1, signalIdx + holdDays);

  let exitPrice = candles[endIdx].close;
  let exitDate = candles[endIdx].date;
  let outcome = 'TIME_EXIT';
  let hitT1 = false;
  let activeSl = stopLoss;
  let barsHeld = endIdx - signalIdx;

  for (let j = signalIdx + 1; j <= endIdx; j++) {
    const bar = candles[j];

    // Gap-down below active SL at open
    if (bar.open <= activeSl) {
      exitPrice = bar.open;
      exitDate = bar.date;
      outcome = hitT1 ? 'TRAIL_BE' : 'SL_HIT';
      barsHeld = j - signalIdx;
      break;
    }

    // Conservative intrabar check: SL checked before target
    if (bar.low <= activeSl) {
      exitPrice = activeSl;
      exitDate = bar.date;
      outcome = hitT1 ? 'TRAIL_BE' : 'SL_HIT';
      barsHeld = j - signalIdx;
      break;
    }

    if (bar.high >= target2) {
      exitPrice = target2;
      exitDate = bar.date;
      outcome = 'T2(+10%)';
      barsHeld = j - signalIdx;
      break;
    }

    if (bar.high >= target1 && !hitT1) {
      hitT1 = true;
      // Trail stop to breakeven once +5% T1 is reached
      activeSl = entryPrice;
      outcome = 'T1_HOLD';
    }
  }

  // If T1 was hit and neither BE nor T2 triggered before endIdx, credit blended 50% T1 + 50% time-exit
  let returnPct = ((exitPrice - entryPrice) / entryPrice) * 100;
  if (hitT1 && outcome === 'T1_HOLD') {
    const t1Ret = config.target1Pct * 100;
    const remRet = ((candles[endIdx].close - entryPrice) / entryPrice) * 100;
    returnPct = 0.5 * t1Ret + 0.5 * remRet;
    outcome = 'T1(+5%)';
  } else if (hitT1 && outcome === 'TRAIL_BE') {
    // 50% booked at +5% T1, 50% exited at breakeven
    returnPct = 0.5 * (config.target1Pct * 100);
    outcome = 'T1+BE(+2.5%)';
  }

  const riskPerShare = entryPrice - stopLoss;
  const qty = Math.min(
    Math.floor(config.riskPerTrade / riskPerShare),
    Math.floor((config.capital * config.maxAllocationPct) / entryPrice)
  );
  const pnlInr = qty * entryPrice * (returnPct / 100);

  return {
    status: 'TRADED',
    symbol: signal.symbol,
    signalDate: signal.date,
    entryDate: entryBar.date,
    exitDate,
    entryPrice,
    stopLoss,
    exitPrice,
    barsHeld,
    outcome,
    returnPct,
    pnlInr,
  };
}

/**
 * Walk forward across historical dates and evaluate VPD or Price+Vol setups.
 */
export function runHistoricalBacktest({
  universe,
  candlesBySymbol,
  deliveryBySymbol,
  indexHistory,
  config,
  lookbackDays = 40,
  holdDays = 10,
  requireDelivery = true,
  respectRegime = true,
}) {
  const indexDates = new Map();
  for (let idx = 0; idx < indexHistory.length; idx++) {
    indexDates.set(indexHistory[idx].date, idx);
  }

  const trades = [];
  let rawSignals = 0;
  let blockedRegime = 0;
  let skippedGap = 0;

  for (const item of universe) {
    const candles = candlesBySymbol.get(item.symbol) || [];
    const delivery = deliveryBySymbol.get(item.symbol) || [];
    if (candles.length < config.minHistoryDays + 10) continue;

    const startIdx = Math.max(config.minHistoryDays, candles.length - lookbackDays);
    const endIdx = candles.length - 2; // Need at least 1 future bar

    let lastTradeExitDate = '';

    for (let i = startIdx; i <= endIdx; i++) {
      const sliceCandles = candles.slice(0, i + 1);
      const curDate = sliceCandles[sliceCandles.length - 1].date;

      // Avoid overlapping duplicate entries on the same stock while already in a trade
      if (curDate <= lastTradeExitDate) continue;

      const sliceDelivery = delivery.filter((d) => d.date <= curDate);
      if (requireDelivery && sliceDelivery.length < config.minDeliveryHistoryDays + 1) continue;

      const evalConfig = requireDelivery
        ? config
        : { ...config, minDeliveryPct: 0, minDeliverySpike: 0, minDeliveryHistoryDays: 0 };

      let signal;
      if (requireDelivery) {
        signal = evaluateStock(item.symbol, sliceCandles, sliceDelivery, evalConfig);
      } else {
        signal = evaluateStock(item.symbol, sliceCandles, sliceDelivery, evalConfig);
        if (!signal.skipped) {
          // Recompute allPassed without delivery rule when running extended OHLCV backtest
          signal.allPassed =
            signal.rules.trend &&
            signal.rules.contraction &&
            signal.rules.volDry &&
            signal.rules.pocketPivot;
        }
      }

      if (signal.skipped || !signal.allPassed) continue;
      rawSignals++;

      // Apply Market Regime check if index history covers curDate
      if (respectRegime && indexDates.has(curDate)) {
        const idxEnd = indexDates.get(curDate);
        const regime = evaluateMarketRegime(indexHistory.slice(0, idxEnd + 1), config);
        if (regime.available && !regime.isBullish) {
          blockedRegime++;
          continue;
        }
      }

      const sim = simulateTrade(candles, i, signal, config, holdDays);
      if (sim.status === 'SKIP_GAPUP' || sim.status === 'SKIP_GAPDOWN_SL') {
        skippedGap++;
        continue;
      }
      if (sim.status === 'TRADED') {
        lastTradeExitDate = sim.exitDate;
        trades.push(sim);
      }
    }
  }

  trades.sort((a, b) => a.signalDate.localeCompare(b.signalDate) || a.symbol.localeCompare(b.symbol));

  const wins = trades.filter((t) => t.returnPct > 0);
  const losses = trades.filter((t) => t.returnPct <= 0);
  const grossWin = wins.reduce((s, t) => s + t.pnlInr, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.pnlInr, 0));
  const totalPnl = trades.reduce((s, t) => s + t.pnlInr, 0);
  const avgRet = trades.length > 0 ? trades.reduce((s, t) => s + t.returnPct, 0) / trades.length : 0;

  return {
    rawSignals,
    blockedRegime,
    skippedGap,
    tradeCount: trades.length,
    winCount: wins.length,
    lossCount: losses.length,
    winRatePct: trades.length > 0 ? (wins.length / trades.length) * 100 : 0,
    avgReturnPct: avgRet,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0,
    totalPnlInr: totalPnl,
    t1Count: trades.filter((t) => t.outcome.startsWith('T1')).length,
    t2Count: trades.filter((t) => t.outcome === 'T2(+10%)').length,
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

