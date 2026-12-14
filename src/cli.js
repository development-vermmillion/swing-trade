import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_CONFIG } from './config.js';
import { syncMarketData } from './data/syncService.js';
import {
  getCandlesForSymbol,
  getDeliveryForSymbol,
  getIndexHistory,
  getUniverse,
  openDatabase,
} from './db/database.js';
import { runVpdScan } from './engine/vpdScanner.js';
import { renderTable, toCsv } from './utils/table.js';
import { renderScanHtml } from './web/renderHtml.js';

function parseArgs(argv) {
  const args = {
    refresh: false,
    offline: false,
    ignoreRegime: false,
    help: false,
    capital: null,
    risk: null,
  };

  for (const raw of argv) {
    if (raw === '--refresh' || raw === '-r') args.refresh = true;
    else if (raw === '--offline') args.offline = true;
    else if (raw === '--ignore-regime') args.ignoreRegime = true;
    else if (raw === '--help' || raw === '-h') args.help = true;
    else if (raw.startsWith('--capital=')) {
      const n = Number(raw.split('=')[1]);
      if (Number.isFinite(n) && n > 0) args.capital = n;
    } else if (raw.startsWith('--risk=')) {
      const n = Number(raw.split('=')[1]);
      if (Number.isFinite(n) && n > 0) args.risk = n;
    }
  }
  return args;
}

function printHelp() {
  console.log(`
VPD Swing Scanner (VCP + Pocket Pivot + Delivery Spike)

Usage:
  npm run scan                    Sync latest NSE/Yahoo data & print tables
  npm run refresh                 Force full re-sync & print tables
  node src/cli.js [options]

Options:
  --refresh, -r      Force re-download Bhavcopy & 15-month OHLCV history
  --offline          Scan cached SQLite data without fetching online
  --ignore-regime    Show 5/5 BUY signals even if Nifty Midcap 150 < 20-EMA
  --capital=<INR>    Override total capital (default: 20000)
  --risk=<INR>       Override max risk per trade (default: 400)
  --help, -h         Show this help message
`);
}

const fmtPrice = (v) => (v == null ? '-' : v.toFixed(2));
const fmtPct = (v) => (v == null ? '-' : `${(v * 100).toFixed(1)}%`);
const fmtNum = (v) => (v == null ? '-' : Math.round(v).toLocaleString('en-IN'));

const SIGNAL_COLUMNS = [
  { key: 'symbol', label: 'Symbol', align: 'left' },
  { key: 'close', label: 'Close', align: 'right', format: fmtPrice, csvValue: fmtPrice },
  { key: 'extFromSma50', label: 'Ext50%', align: 'right', format: fmtPct, csvValue: fmtPct },
  { key: 'maxEntry', label: 'MaxEntry', align: 'right', format: fmtPrice, csvValue: fmtPrice },
  { key: 'stopLoss', label: 'SL', align: 'right', format: fmtPrice, csvValue: fmtPrice },
  { key: 'slPct', label: 'SL%', align: 'right', format: fmtPct, csvValue: fmtPct },
  { key: 'qty', label: 'Qty', align: 'right', format: fmtNum, csvValue: (v) => v },
  { key: 'capitalUsed', label: 'Amt(INR)', align: 'right', format: fmtNum, csvValue: (v) => Math.round(v) },
  { key: 'target1', label: 'T1(+5%)', align: 'right', format: fmtPrice, csvValue: fmtPrice },
  { key: 'target2', label: 'T2(+10%)', align: 'right', format: fmtPrice, csvValue: fmtPrice },
  { key: 'rrTarget2', label: 'R:R(10%)', align: 'right', format: (v) => `${v.toFixed(1)}x`, csvValue: (v) => v.toFixed(2) },
  { key: 'delivPer', label: 'Deliv%', align: 'right', format: (v) => `${v.toFixed(1)}%`, csvValue: (v) => v.toFixed(1) },
  { key: 'delivSpike', label: 'Spike', align: 'right', format: (v) => `${v.toFixed(2)}x`, csvValue: (v) => v.toFixed(2) },
  { key: 'contractionPct', label: 'Box10%', align: 'right', format: fmtPct, csvValue: fmtPct },
  { key: 'score', label: 'Score', align: 'right', format: (v) => String(v), csvValue: (v) => v },
];

const WATCHLIST_COLUMNS = [
  { key: 'symbol', label: 'Symbol', align: 'left' },
  { key: 'close', label: 'Close', align: 'right', format: fmtPrice, csvValue: fmtPrice },
  { key: 'extFromSma50', label: 'Ext50%', align: 'right', format: fmtPct, csvValue: fmtPct },
  { key: 'runFrom30dLow', label: 'Run30%', align: 'right', format: fmtPct, csvValue: fmtPct },
  { key: 'posInBox10', label: 'BoxPos', align: 'right', format: fmtPct, csvValue: fmtPct },
  { key: 'contractionPct', label: 'Box10%', align: 'right', format: fmtPct, csvValue: fmtPct },
  { key: 'volDryRatio', label: 'Dry5/50', align: 'right', format: fmtPct, csvValue: fmtPct },
  { key: 'delivPer', label: 'Deliv%', align: 'right', format: (v) => (v == null ? '-' : `${v.toFixed(1)}%`), csvValue: (v) => (v == null ? '' : v.toFixed(1)) },
  { key: 'delivSpike', label: 'Spike', align: 'right', format: (v) => (v == null ? '-' : `${v.toFixed(2)}x`), csvValue: (v) => (v == null ? '' : v.toFixed(2)) },
  { key: 'passedCount', label: 'Pass', align: 'right', format: (v) => `${v}/5`, csvValue: (v) => `${v}/5` },
  { key: 'failedReasons', label: 'Missing / Watch', align: 'left' },
];

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  const config = {
    ...DEFAULT_CONFIG,
    capital: args.capital ?? DEFAULT_CONFIG.capital,
    riskPerTrade: args.risk ?? (args.capital ? Math.round(args.capital * 0.02) : DEFAULT_CONFIG.riskPerTrade),
  };

  const db = openDatabase(config.dbPath);

  try {
    let syncSummary = null;
    if (!args.offline) {
      console.log('Syncing NSE Bhavcopy & Midcap 150 data...');
      syncSummary = await syncMarketData(db, config, { forceRefresh: args.refresh });
    }

    const universe = getUniverse(db);
    if (universe.length === 0) {
      console.error('No universe stocks found in database. Run without --offline to sync.');
      process.exitCode = 1;
      return;
    }

    const candlesBySymbol = new Map();
    const deliveryBySymbol = new Map();
    for (const u of universe) {
      candlesBySymbol.set(u.symbol, getCandlesForSymbol(db, u.symbol));
      deliveryBySymbol.set(u.symbol, getDeliveryForSymbol(db, u.symbol));
    }
    const indexHistory = getIndexHistory(db, config.indexName);

    const scan = runVpdScan({
      universe,
      candlesBySymbol,
      deliveryBySymbol,
      indexHistory,
      config,
    });

    const dataDate =
      syncSummary?.latestBhavDate ||
      scan.regime.date ||
      scan.signals[0]?.date ||
      scan.watchlist[0]?.date ||
      'N/A';

    const regimeLine = scan.regime.available
      ? `${config.indexName}: ${scan.regime.close.toFixed(2)} vs EMA(20) ${scan.regime.ema20.toFixed(2)} (${scan.regime.distPct >= 0 ? '+' : ''}${scan.regime.distPct.toFixed(2)}%) -> ${scan.regime.status}`
      : `${config.indexName}: ${scan.regime.status}`;

    const lines = [];
    lines.push('');
    lines.push('==============================================================================================================');
    lines.push('  VPD SWING SCANNER  |  1-Week (5-10% Target)  |  Nifty Midcap 150');
    lines.push('==============================================================================================================');
    lines.push(`  Data As-Of Date : ${dataDate}   |   Evaluated: ${scan.evaluatedCount} stocks (Skipped: ${scan.skippedCount})`);
    lines.push(`  Market Regime   : ${regimeLine}`);
    lines.push(`  Capital & Risk  : Capital INR ${config.capital.toLocaleString('en-IN')} | Risk/Trade INR ${config.riskPerTrade.toLocaleString('en-IN')} | Max Gap-Up +${(config.maxGapUpPct * 100).toFixed(1)}%`);
    lines.push('--------------------------------------------------------------------------------------------------------------');
    lines.push('');

    const showSignals = scan.regime.isBullish || args.ignoreRegime;
    lines.push(`1. CONFIRMED VPD BUY SIGNALS (5/5 Strict Rules Passed) [${scan.signals.length}]`);
    if (!scan.regime.isBullish && !args.ignoreRegime) {
      lines.push(
        `  [BLOCKED BY MARKET REGIME] Nifty Midcap 150 is below 20-EMA (${scan.signals.length} setup(s) suppressed). Re-run with --ignore-regime to inspect.`
      );
    } else {
      lines.push(
        renderTable(
          SIGNAL_COLUMNS,
          scan.signals,
          'No stocks passed all 5 strict VPD filters today. Check Watchlist below.'
        )
      );
    }

    lines.push('');
    lines.push(`2. READY VCP WATCHLIST (4/5 Passed or Tight Base + Volume Dry-Up) [${scan.watchlist.length}]`);
    lines.push(
      renderTable(
        WATCHLIST_COLUMNS,
        scan.watchlist,
        'No near-miss VCP bases found today.'
      )
    );
    lines.push('');
    lines.push('  Entry Rule: Buy near Close if next-day open gap-up <= +1.5%. Book 50% at T1 (+5%) & trail SL to Entry.');
    lines.push('');

    const outputText = lines.join('\n');
    console.log(outputText);

    // Save latest tabular report, HTML view & CSVs
    fs.mkdirSync(config.reportsDir, { recursive: true });
    fs.writeFileSync(path.join(config.reportsDir, 'latest_scan.txt'), outputText, 'utf8');
    fs.writeFileSync(
      path.join(config.reportsDir, 'latest_scan.html'),
      renderScanHtml({
        scan,
        config,
        dataDate,
        showSignals,
        ignoreRegime: args.ignoreRegime,
        offline: args.offline,
      }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(config.reportsDir, 'latest_signals.csv'),
      toCsv(SIGNAL_COLUMNS, showSignals ? scan.signals : []),
      'utf8'
    );
    fs.writeFileSync(
      path.join(config.reportsDir, 'latest_watchlist.csv'),
      toCsv(WATCHLIST_COLUMNS, scan.watchlist),
      'utf8'
    );
  } finally {
    db.close();
  }
}

main().catch((err) => {
  console.error('Scan failed:', err);
  process.exitCode = 1;
});

