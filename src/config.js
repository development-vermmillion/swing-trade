import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');

export const DEFAULT_CONFIG = {
  // Capital & Position Sizing (1-week, 5-10% swing profile for ₹20K starter capital)
  capital: 20000,
  riskPerTrade: 400,         // Max ₹400 risk per trade (2% of ₹20K; matches ~₹10K position @ 4% SL)
  maxAllocationPct: 0.50,    // Cap single position at 50% of capital (₹10,000 -> max 2 concurrent trades)
  minQtyForTrade: 2,         // Need >= 2 shares so 50% can be booked at T1 (+5%) & 50% trailed
  maxGapUpPct: 0.015,        // Skip next-day entry if gap-up > 1.5%
  target1Pct: 0.05,          // Conservative 1-week target: +5%
  target2Pct: 0.10,          // Stretch 1-week target: +10%
  holdDays: 10,              // Max holding period in trading sessions (time exit)
  maxConcurrentPositions: 2, // Portfolio cap used by the backtester (2 x 50% allocation)

  // Trading costs (applied in backtests, as % of traded value)
  roundTripCostPct: 0.0025,  // Brokerage + STT + exchange + stamp + GST, both legs (~0.25%)
  slippagePct: 0.001,        // Adverse fill on entry and on stop/time exits (each)

  // Universe & Liquidity Filters
  allowedSeries: ['EQ'],     // Exclude REITs (RR) / T2T (BE) from swing momentum universe
  minAvgTurnoverInr: 1e8,    // Min ₹10 Crore 20-day avg daily traded value (ensures tight spreads)

  // VPD Quantitative Rules
  minHistoryDays: 210,       // Need >= 200 bars for SMA(200) + slope lookback
  smaFast: 50,
  smaSlow: 200,
  sma200SlopeLookback: 20,   // SMA(200) must be rising over last 20 sessions
  high52WLookback: 252,
  minPctFrom52WHigh: 0.78,   // Close >= 78% of 52W High (allows fresh early Stage-2 bases)

  // Anti-Extension Guards (rejects stocks where breakout already happened)
  maxExtFromSma50Pct: 0.065, // Close must be <= +6.5% above SMA(50)
  maxRunFrom30dLowPct: 0.12, // Must not already be >12% above 30-day low
  maxRunFrom60dLowPct: 0.20, // Must not already be >20% above 60-day low
  maxSignalDayGainPct: 0.05, // Skip if signal candle itself already jumped >5%

  // VCP Contraction & Volume Dry-Up (evaluated on prior consolidation window t-N..t-1)
  contractionLookback: 10,   // Prior 10 trading days before today's pivot
  maxContractionPct: 0.07,   // (HH10 - LL10) / LL10 <= 7%
  maxExtensionFromLowPct: 0.09, // Don't chase if close is >9% above 10-day low
  volDryFast: 5,
  volDrySlow: 50,
  maxVolDryRatio: 0.65,      // Prior 5D avg vol < 65% of prior 50D avg vol

  // Pocket Pivot Trigger (today's bar t)
  pocketPivotLookback: 10,   // Max red-candle volume over prior 10 sessions
  minCloseStrength: 0.60,    // Close in top 40% of today's range: (C-L)/(H-L) >= 0.60

  // Institutional Delivery Spike
  minDeliveryPct: 55,        // DELIV_PER >= 55%
  deliveryAvgLookback: 20,   // Avg delivery qty over prior 20 trading days
  minDeliveryHistoryDays: 10,// Minimum prior delivery rows required
  minDeliverySpike: 1.5,     // DELIV_QTY > 1.5 * Avg_Delivery_Qty(20)

  // Stop-Loss & Risk
  atrPeriod: 14,
  atrSlMultiplier: 1.5,      // SL = min(LL10, Close - 1.5 * ATR14)
  maxSlPct: 0.08,            // Reject setups whose stop is more than 8% below entry

  // Scan universes: each list is scanned and reported separately, gated by its own index regime
  scanUniverses: [
    { key: 'midcap150', label: 'Nifty Midcap 150', indexName: 'Nifty Midcap 150' },
    { key: 'smallcap100', label: 'Nifty Smallcap 100', indexName: 'Nifty Smallcap 100' },
  ],

  // Market Regime Filter (default index; each scan universe overrides it with its own index)
  indexName: 'Nifty Midcap 150',
  universeLabel: 'Nifty Midcap 150',
  indexEmaPeriod: 20,
  requireRisingIndexEma: true, // Require both Close > EMA(20) and rising 5-day EMA slope
  // When index data is missing or too short, block new longs (fail closed) unless --ignore-regime.

  // Data Sync Settings
  bhavcopyHistoryDays: 120,  // Trading days of NSE Bhavcopy to backfill (delivery rule + backtests)
  indexHistoryDays: 150,     // Trading days of NSE index close to backfill (regime coverage in backtests)
  marketCloseIst: '15:45',   // Yahoo bars dated today are ignored before this IST time (session not final)
  volumeMismatchPct: 0.02,   // Re-fetch Yahoo history if the last bar's volume differs from Bhavcopy by >2%
  fetchConcurrency: 6,
  archiveConcurrency: 3,     // Parallel NSE archive downloads in `npm run history` (NSE throttles bursts)
  researchIndexNames: ['Nifty 500', 'Nifty Smallcap 100'], // Extra index closes stored by `npm run history`

  // Research backtest (`npm run research`)
  researchUniverse: 'midsmall250', // Default list for `npm run history`: Midcap 150 + Smallcap 100 (~250)
  researchYears: 3,
  researchOosFraction: 0.4,  // Last 40% of the signal window is held out as out-of-sample
  buyStopBufferPct: 0.001,   // Buy-stop trigger = pivot high * (1 + 0.1%)
  buyStopValidDays: 3,       // Buy-stop after a confirmed signal stays live for 3 sessions
  rsLookback: 63,            // ~3 months: stock return must beat the benchmark index over this window
  minRsRating: 70,           // RS rating (0-99 percentile of 3/6/9/12-month weighted return) filter
  requestTimeoutMs: 15000,

  // Paths
  dbPath: path.join(ROOT_DIR, 'data', 'vpd.sqlite'),
  reportsDir: path.join(ROOT_DIR, 'reports'),
};


// Looser rule set reported next to the strict one in backtests (more signals, lower quality bar)
export const BALANCED_CONFIG = {
  ...DEFAULT_CONFIG,
  maxContractionPct: 0.085,
  maxVolDryRatio: 0.75,
  maxExtFromSma50Pct: 0.08,
  maxRunFrom30dLowPct: 0.14,
  maxRunFrom60dLowPct: 0.24,
  minCloseStrength: 0.55,
  minDeliveryPct: 50,
  minDeliverySpike: 1.3,
};
