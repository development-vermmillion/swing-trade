import { DEFAULT_CONFIG } from './config.js';
import { loadScanInputs, openDatabase } from './db/database.js';
import { runHistoricalBacktest } from './engine/backtester.js';
import { renderTable } from './utils/table.js';

function parseArgs(argv) {
  let holdDays = DEFAULT_CONFIG.holdDays; // Trading sessions before the time exit
  let lookbackDays = 95;
  for (const arg of argv) {
    if (arg.startsWith('--hold=')) {
      const n = Number(arg.split('=')[1]);
      if (Number.isFinite(n) && n >= 3 && n <= 30) holdDays = n;
    } else if (arg.startsWith('--days=')) {
      const n = Number(arg.split('=')[1]);
      if (Number.isFinite(n) && n >= 20 && n <= 200) lookbackDays = n;
    }
  }
  return { holdDays, lookbackDays };
}

const BALANCED_CONFIG = {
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

const SUMMARY_COLUMNS = [
  { key: 'name', label: 'Profile', align: 'left' },
  { key: 'window', label: 'Window', align: 'right' },
  { key: 'rawSignals', label: 'Signals', align: 'right', format: (v) => String(v) },
  { key: 'blockedRegime', label: 'RegimeBlk', align: 'right', format: (v) => String(v) },
  { key: 'regimeUnknown', label: 'NoIdxData', align: 'right', format: (v) => String(v) },
  { key: 'skippedGap', label: 'GapSkip', align: 'right', format: (v) => String(v) },
  { key: 'skippedPortfolio', label: 'PosCap', align: 'right', format: (v) => String(v) },
  { key: 'tradeCount', label: 'Trades', align: 'right', format: (v) => String(v) },
  { key: 'winRatePct', label: 'WinRate', align: 'right', format: (v) => `${v.toFixed(1)}%` },
  { key: 'avgReturnPct', label: 'AvgRet', align: 'right', format: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}%` },
  { key: 'avgR', label: 'AvgR', align: 'right', format: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}R` },
  {
    key: 'profitFactor',
    label: 'PF',
    align: 'right',
    format: (v) => (v === Infinity ? 'INF' : v.toFixed(2)),
  },
  { key: 't2Count', label: 'T1+T2', align: 'right', format: (v) => String(v) },
  { key: 't1Count', label: 'T1 only', align: 'right', format: (v) => String(v) },
  { key: 'slCount', label: 'SL', align: 'right', format: (v) => String(v) },
  {
    key: 'totalPnlInr',
    label: 'NetPnL(INR)',
    align: 'right',
    format: (v) => `${v >= 0 ? '+' : ''}${Math.round(v).toLocaleString('en-IN')}`,
  },
  {
    key: 'maxDrawdownInr',
    label: 'MaxDD(INR)',
    align: 'right',
    format: (v) => Math.round(v).toLocaleString('en-IN'),
  },
];

const TRADE_COLUMNS = [
  { key: 'signalDate', label: 'SigDate', align: 'left' },
  { key: 'symbol', label: 'Symbol', align: 'left' },
  { key: 'entryPrice', label: 'EntryOpen', align: 'right', format: (v) => v.toFixed(2) },
  { key: 'stopLoss', label: 'SL', align: 'right', format: (v) => v.toFixed(2) },
  { key: 'exitDate', label: 'ExitDate', align: 'left' },
  { key: 'exitPrice', label: 'ExitPx', align: 'right', format: (v) => v.toFixed(2) },
  { key: 'barsHeld', label: 'Days', align: 'right', format: (v) => String(v) },
  { key: 'outcome', label: 'Outcome', align: 'left' },
  { key: 'returnPct', label: 'Ret%', align: 'right', format: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}%` },
  {
    key: 'pnlInr',
    label: 'PnL(INR)',
    align: 'right',
    format: (v) => `${v >= 0 ? '+' : ''}${Math.round(v).toLocaleString('en-IN')}`,
  },
];

function main() {
  const { holdDays, lookbackDays } = parseArgs(process.argv.slice(2));
  const db = openDatabase(DEFAULT_CONFIG.dbPath);

  try {
    const { universe, candlesBySymbol, deliveryBySymbol, indexHistory } = loadScanInputs(
      db,
      DEFAULT_CONFIG.indexName
    );
    if (universe.length === 0) {
      console.error('No cached universe found. Run `npm run scan` first.');
      process.exitCode = 1;
      return;
    }
    const bhavDays = new Set();
    for (const rows of deliveryBySymbol.values()) for (const r of rows) bhavDays.add(r.date);
    const deliveryLookback = Math.max(20, bhavDays.size);

    const vpdStrict = runHistoricalBacktest({
      universe,
      candlesBySymbol,
      deliveryBySymbol,
      indexHistory,
      config: DEFAULT_CONFIG,
      lookbackDays: deliveryLookback,
      holdDays,
      requireDelivery: true,
      respectRegime: true,
    });

    const vpdBalanced = runHistoricalBacktest({
      universe,
      candlesBySymbol,
      deliveryBySymbol,
      indexHistory,
      config: BALANCED_CONFIG,
      lookbackDays: deliveryLookback,
      holdDays,
      requireDelivery: true,
      respectRegime: true,
    });

    const pvStrict = runHistoricalBacktest({
      universe,
      candlesBySymbol,
      deliveryBySymbol,
      indexHistory,
      config: DEFAULT_CONFIG,
      lookbackDays,
      holdDays,
      requireDelivery: false,
      respectRegime: true,
    });

    const pvBalanced = runHistoricalBacktest({
      universe,
      candlesBySymbol,
      deliveryBySymbol,
      indexHistory,
      config: BALANCED_CONFIG,
      lookbackDays,
      holdDays,
      requireDelivery: false,
      respectRegime: true,
    });

    const summaryRows = [
      { name: 'Strict VPD (5/5 + Delivery)', window: `${deliveryLookback}d`, ...vpdStrict },
      { name: 'Balanced VPD (5/5 + Delivery)', window: `${deliveryLookback}d`, ...vpdBalanced },
      { name: 'Strict VCP+Pivot (No Deliv)', window: `${lookbackDays}d`, ...pvStrict },
      { name: 'Balanced VCP+Pivot (No Deliv)', window: `${lookbackDays}d`, ...pvBalanced },
    ];

    console.log('');
    console.log('==============================================================================================================');
    console.log(`  VPD BACKTEST REPORT  |  Hold Window: ${holdDays} Trading Days  |  50% at T1 +5% (then BE stop) | 50% at T2 +10%`);
    console.log('==============================================================================================================');
    console.log(`  Index data: ${indexHistory.length} days | Bhavcopy delivery: ${bhavDays.size} days | Dates without index data are skipped (NoIdxData).`);
    console.log(`  Net of ${(DEFAULT_CONFIG.roundTripCostPct * 100).toFixed(2)}% round-trip costs + ${(DEFAULT_CONFIG.slippagePct * 100).toFixed(2)}% slippage per market fill | Max ${DEFAULT_CONFIG.maxConcurrentPositions} open positions.`);
    console.log('  WARNING: universe = TODAY\'s Nifty Midcap 150 members (survivorship bias). Few trades = no statistical evidence.');
    console.log('');
    console.log('1. STRATEGY SUMMARY');
    console.log(renderTable(SUMMARY_COLUMNS, summaryRows));
    console.log('');
    console.log(`2. FULL VPD TRADES (Strict + Delivery) [${vpdStrict.trades.length}]`);
    console.log(renderTable(TRADE_COLUMNS, vpdStrict.trades, 'No strict VPD delivery trades in cached Bhavcopy window.'));
    console.log('');
    console.log(`3. STRICT VCP+PIVOT TRADES (${lookbackDays}d Window, No Delivery Filter) [${pvStrict.trades.length}]`);
    console.log(renderTable(TRADE_COLUMNS, pvStrict.trades, 'No strict VCP+Pivot trades in window.'));
    console.log('');
  } finally {
    db.close();
  }
}

main();

