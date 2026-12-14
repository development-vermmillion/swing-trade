import { atr, ema, highestHigh, lowestLow, sma } from './indicators.js';

/**
 * Evaluate Nifty Midcap 150 Index against its 20-EMA for broad market regime.
 */
export function evaluateMarketRegime(indexHistory, config) {
  if (!indexHistory || indexHistory.length < config.indexEmaPeriod + 5) {
    // Fail closed: without enough index data we cannot confirm a bullish regime.
    return {
      available: false,
      isBullish: false,
      status: 'UNKNOWN (Insufficient index data - Skip New Longs)',
      date: indexHistory?.at(-1)?.date || null,
      close: indexHistory?.at(-1)?.close || null,
      ema20: null,
      distPct: null,
    };
  }

  const closes = indexHistory.map((r) => r.close);
  const emaSeries = ema(closes, config.indexEmaPeriod);
  const lastIdx = indexHistory.length - 1;
  const latest = indexHistory[lastIdx];
  const ema20 = emaSeries[lastIdx];
  const ema20Prev5 = emaSeries[lastIdx - 5];

  const isAbove = latest.close > ema20;
  const emaRising = ema20Prev5 != null ? ema20 >= ema20Prev5 : true;
  const distPct = ((latest.close - ema20) / ema20) * 100;
  const isBullish = config.requireRisingIndexEma ? isAbove && emaRising : isAbove;

  let status = 'BEARISH (Below 20-EMA - Skip New Longs)';
  if (isAbove && emaRising) {
    status = 'BULLISH (Above Rising 20-EMA)';
  } else if (isAbove) {
    status = 'CAUTIOUS (Above Flat/Falling 20-EMA - Blocked)';
  }

  return {
    available: true,
    isBullish,
    emaRising,
    status,
    date: latest.date,
    close: latest.close,
    ema20,
    distPct,
  };
}

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

/**
 * Evaluate a single stock against all 5 VPD institutional swing conditions.
 */
export function evaluateStock(symbol, candles, deliveryRows, config) {
  if (!candles || candles.length < config.minHistoryDays) {
    return { symbol, skipped: true, reason: 'insufficient_history' };
  }

  const t = candles.length - 1;
  const today = candles[t];
  const prev = candles[t - 1];

  // Liquidity check (20-day avg traded turnover >= minAvgTurnoverInr)
  if (config.minAvgTurnoverInr > 0 && t >= 20) {
    let turnoverSum = 0;
    for (let k = t - 20; k < t; k++) {
      turnoverSum += candles[k].close * candles[k].volume;
    }
    const avgTurnover20 = turnoverSum / 20;
    if (avgTurnover20 < config.minAvgTurnoverInr) {
      return { symbol, skipped: true, reason: 'low_turnover' };
    }
  }

  const closes = candles.map((c) => c.close);
  const volumes = candles.map((c) => c.volume);

  const sma50 = sma(closes, config.smaFast);
  const sma200 = sma(closes, config.smaSlow);
  const smaVol5 = sma(volumes, config.volDryFast);
  const smaVol20 = sma(volumes, 20);
  const smaVol50 = sma(volumes, config.volDrySlow);
  const atr14 = atr(candles, config.atrPeriod);

  const curSma50 = sma50[t];
  const curSma200 = sma200[t];
  const prevSma200 = sma200[t - config.sma200SlopeLookback];
  const curAtr14 = atr14[t];

  if (
    curSma50 == null ||
    curSma200 == null ||
    prevSma200 == null ||
    curAtr14 == null ||
    smaVol5[t - 1] == null ||
    smaVol50[t - 1] == null
  ) {
    return { symbol, skipped: true, reason: 'indicator_warmup' };
  }

  // 1. Trend & Fresh-Base Filter (Stage 2 Institutional Uptrend WITHOUT extended run)
  const high52W = highestHigh(candles, t, Math.min(candles.length, config.high52WLookback));
  const pctOf52W = today.close / high52W;
  const extFromSma50 = curSma50 > 0 ? (today.close - curSma50) / curSma50 : 1;
  const low30 = lowestLow(candles, t - 1, Math.min(t, 30));
  const low60 = lowestLow(candles, t - 1, Math.min(t, 60));
  const runFrom30dLow = low30 > 0 ? (today.close - low30) / low30 : 1;
  const runFrom60dLow = low60 > 0 ? (today.close - low60) / low60 : 1;
  const dayGainPct = prev.close > 0 ? (today.close - prev.close) / prev.close : 0;

  const isNotExtended =
    extFromSma50 <= config.maxExtFromSma50Pct &&
    runFrom30dLow <= config.maxRunFrom30dLowPct &&
    runFrom60dLow <= config.maxRunFrom60dLowPct &&
    dayGainPct <= config.maxSignalDayGainPct;

  const trendPass =
    today.close > curSma50 &&
    curSma50 > curSma200 &&
    curSma200 > prevSma200 &&
    pctOf52W >= config.minPctFrom52WHigh &&
    isNotExtended;

  // 2. Price Contraction (Tight 10-day base prior to today's pivot)
  const hh10 = highestHigh(candles, t - 1, config.contractionLookback);
  const ll10 = lowestLow(candles, t - 1, config.contractionLookback);
  const contractionPct = ll10 > 0 ? (hh10 - ll10) / ll10 : 1;
  const posInBox10 = hh10 > ll10 ? (today.close - ll10) / (hh10 - ll10) : 0;
  const notOverextended = today.close <= ll10 * (1 + config.maxExtensionFromLowPct);
  const contractionPass = contractionPct <= config.maxContractionPct && notOverextended;

  // 3. Volume Dry-Up (Prior 5D avg vol < 0.65 * Prior 50D avg vol)
  const volDryRatio = smaVol50[t - 1] > 0 ? smaVol5[t - 1] / smaVol50[t - 1] : 1;
  const volDryPass = volDryRatio < config.maxVolDryRatio;

  // 4. Pocket Pivot Trigger (Today green + strong close + volume > max prior 10D down-day vol)
  const isGreen = today.close > today.open && today.close > prev.close;
  const dayRange = today.high - today.low;
  const closeStrength = dayRange > 0 ? (today.close - today.low) / dayRange : 1;
  const strongClose = closeStrength >= config.minCloseStrength;

  // Down day = close below the previous session's close (standard pocket pivot definition)
  const downVolumes = [];
  for (let k = Math.max(1, t - config.pocketPivotLookback); k < t; k++) {
    if (candles[k].close < candles[k - 1].close) downVolumes.push(candles[k].volume);
  }
  const pivotVolNeeded = downVolumes.length > 0 ? Math.max(...downVolumes) : (smaVol20[t - 1] || 0);
  const pocketPivotPass = isGreen && strongClose && today.volume > pivotVolNeeded;

  // 5. Institutional Delivery Spike (NSE Bhavcopy matching today.date)
  // Bhavcopy quantities are not split-adjusted, but candle volumes are. Rescale each delivery
  // quantity by (candle volume / Bhavcopy volume) so a split does not look like a delivery spike.
  const candleVolByDate = new Map(candles.map((c) => [c.date, c.volume]));
  const adjDelivQty = (d) => {
    if (d.delivQty == null) return null;
    const candleVol = candleVolByDate.get(d.date);
    if (candleVol > 0 && d.volume > 0) return d.delivQty * (candleVol / d.volume);
    return d.delivQty;
  };

  const todayDeliv = deliveryRows.find((d) => d.date === today.date);
  const priorDeliv = deliveryRows
    .filter((d) => d.date < today.date && d.delivQty != null && d.delivQty > 0)
    .slice(-config.deliveryAvgLookback);

  const avgDeliv20 =
    priorDeliv.length > 0
      ? priorDeliv.reduce((sum, d) => sum + adjDelivQty(d), 0) / priorDeliv.length
      : null;

  const delivPer = todayDeliv?.delivPer ?? null;
  const delivQty = todayDeliv ? adjDelivQty(todayDeliv) : null;
  const delivSpike =
    delivQty != null && avgDeliv20 != null && avgDeliv20 > 0 ? delivQty / avgDeliv20 : null;

  const deliveryPass =
    delivPer != null &&
    delivSpike != null &&
    priorDeliv.length >= config.minDeliveryHistoryDays &&
    delivPer >= config.minDeliveryPct &&
    delivSpike > config.minDeliverySpike;

  const rules = {
    trend: trendPass,
    contraction: contractionPass,
    volDry: volDryPass,
    pocketPivot: pocketPivotPass,
    delivery: deliveryPass,
  };
  const passedCount = Object.values(rules).filter(Boolean).length;

  // Stop-loss & Position Sizing (fixed INR risk per trade, capped allocation)
  const entry = today.close;
  const maxEntry = entry * (1 + config.maxGapUpPct);
  const rawSl = Math.min(ll10, entry - config.atrSlMultiplier * curAtr14);
  const stopLoss = Math.max(0.01, rawSl);
  const riskPerShare = entry - stopLoss;
  const slPct = riskPerShare / entry;
  const stopPass = !(config.maxSlPct > 0) || slPct <= config.maxSlPct;
  const allPassed = passedCount === 5 && stopPass;

  const riskQty = riskPerShare > 0 ? Math.floor(config.riskPerTrade / riskPerShare) : 0;
  const capQty = Math.floor((config.capital * config.maxAllocationPct) / entry);
  const qty = Math.max(0, Math.min(riskQty, capQty));
  const capitalUsed = qty * entry;

  if (config.minQtyForTrade > 0 && qty < config.minQtyForTrade) {
    return { symbol, skipped: true, reason: 'unaffordable_for_capital' };
  }

  const target1 = entry * (1 + config.target1Pct);
  const target2 = entry * (1 + config.target2Pct);
  const rrTarget2 = riskPerShare > 0 ? (target2 - entry) / riskPerShare : 0;

  // Quality score (0-100) for ranking signals cleanly
  const contractionScore = clamp((1 - contractionPct / config.maxContractionPct) * 25, 0, 25);
  const dryUpScore = clamp((1 - volDryRatio / config.maxVolDryRatio) * 25, 0, 25);
  const delivScore =
    delivPer != null && delivSpike != null
      ? clamp(((delivPer - 40) / 40) * 15, 0, 15) + clamp(((delivSpike - 1) / 2) * 15, 0, 15)
      : 0;
  const strengthScore = clamp((pctOf52W - 0.8) / 0.2 * 10, 0, 10) + clamp(closeStrength * 10, 0, 10);
  const score = Math.round(contractionScore + dryUpScore + delivScore + strengthScore);

  // Build readable reason for failed rules (for near-miss watchlist)
  const failedReasons = [];
  if (!trendPass) {
    if (!isNotExtended) failedReasons.push(`Extended(50:${(extFromSma50 * 100).toFixed(1)}%)`);
    else failedReasons.push('Trend');
  }
  if (!contractionPass) {
    failedReasons.push(
      contractionPct > config.maxContractionPct
        ? `Range ${(contractionPct * 100).toFixed(1)}%`
        : 'Extended'
    );
  }
  if (!volDryPass) failedReasons.push(`DryUp ${(volDryRatio * 100).toFixed(0)}%`);
  if (!pocketPivotPass) {
    if (!isGreen) failedReasons.push('Red/Flat');
    else if (!strongClose) failedReasons.push(`WeakClose ${(closeStrength * 100).toFixed(0)}%`);
    else failedReasons.push('NeedPivotVol');
  }
  if (!stopPass) failedReasons.push(`WideSL ${(slPct * 100).toFixed(1)}%`);
  if (!deliveryPass) {
    if (delivPer == null) failedReasons.push('NoBhavData');
    else if (delivPer < config.minDeliveryPct) failedReasons.push(`Deliv ${delivPer.toFixed(0)}%`);
    else if (delivSpike == null || delivSpike <= config.minDeliverySpike) {
      failedReasons.push(`Spike ${delivSpike != null ? delivSpike.toFixed(2) : '?'}x`);
    } else failedReasons.push('LowDelivHist');
  }

  return {
    symbol,
    skipped: false,
    date: today.date,
    close: entry,
    open: today.open,
    high: today.high,
    low: today.low,
    volume: today.volume,
    sma50: curSma50,
    sma200: curSma200,
    atr14: curAtr14,
    high52W,
    pctOf52W,
    extFromSma50,
    runFrom30dLow,
    runFrom60dLow,
    posInBox10,
    isNotExtended,
    hh10,
    ll10,
    contractionPct,
    volDryRatio,
    pivotVolNeeded,
    closeStrength,
    delivPer,
    delivQty,
    avgDeliv20,
    delivSpike,
    maxEntry,
    stopLoss,
    slPct,
    qty,
    capitalUsed,
    target1,
    target2,
    rrTarget2,
    rules,
    stopPass,
    passedCount,
    allPassed,
    score,
    failedReasons: failedReasons.join(', '),
  };
}

/**
 * Run VPD scan across all universe stocks.
 */
export function runVpdScan({ universe, candlesBySymbol, deliveryBySymbol, indexHistory, config }) {
  const regime = evaluateMarketRegime(indexHistory, config);

  const results = [];
  let skippedCount = 0;

  const allowedSeries = config.allowedSeries ? new Set(config.allowedSeries) : null;

  for (const item of universe) {
    if (allowedSeries && item.series && !allowedSeries.has(item.series.toUpperCase())) {
      skippedCount++;
      continue;
    }
    const candles = candlesBySymbol.get(item.symbol) || [];
    const deliveryRows = deliveryBySymbol.get(item.symbol) || [];
    const res = evaluateStock(item.symbol, candles, deliveryRows, config);
    if (res.skipped) {
      skippedCount++;
      continue;
    }
    res.companyName = item.companyName;
    res.industry = item.industry;
    results.push(res);
  }

  const signals = results
    .filter((r) => r.allPassed)
    .sort((a, b) => b.score - a.score);

  // Ready Watchlist: ONLY fresh, un-extended bases still inside consolidation
  // (waiting for Pocket Pivot / Delivery Spike — excludes stocks that already broke out)
  const watchlist = results
    .filter(
      (r) =>
        !r.allPassed &&
        r.isNotExtended &&
        r.close <= r.hh10 * 1.01 &&
        ((r.rules.trend && r.rules.contraction && r.rules.volDry) || r.passedCount === 4)
    )
    .sort((a, b) => b.passedCount - a.passedCount || a.extFromSma50 - b.extFromSma50 || b.score - a.score)
    .slice(0, 15);

  return {
    regime,
    evaluatedCount: results.length,
    skippedCount,
    signals,
    watchlist,
  };
}

