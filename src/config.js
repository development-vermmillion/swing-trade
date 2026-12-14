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
  maxSlPct: 0.08,            // Flag/cap warning if SL > 8% wide

  // Market Regime Filter (Nifty Midcap 150 Index)
  indexName: 'Nifty Midcap 150',
  indexEmaPeriod: 20,
  requireRisingIndexEma: true, // Require both Close > EMA(20) and rising 5-day EMA slope

  // Data Sync Settings
  bhavcopyHistoryDays: 30,   // Trading days of NSE Bhavcopy to backfill
  indexHistoryDays: 45,      // Trading days of NSE index close to backfill (for EMA20 stability)
  fetchConcurrency: 6,
  requestTimeoutMs: 15000,

  // Paths
  dbPath: path.join(ROOT_DIR, 'data', 'vpd.sqlite'),
  reportsDir: path.join(ROOT_DIR, 'reports'),
};

