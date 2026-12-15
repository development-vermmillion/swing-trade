import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_CONFIG } from './config.js';
import { syncMarketData } from './data/syncService.js';
import { openDatabase } from './db/database.js';
import { runUniverseScan, selectScanUniverses } from './scanRunner.js';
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
    universe: 'all',
  };

  for (const raw of argv) {
    if (raw === '--refresh' || raw === '-r') args.refresh = true;
    else if (raw === '--offline') args.offline = true;
    else if (raw === '--ignore-regime') args.ignoreRegime = true;
    else if (raw === '--help' || raw === '-h') args.help = true;
    else if (raw.startsWith('--capital=')) {
      const n = Number(raw.split('=')[1]);
      if (Number.isFinite(n) && n > 0) args.capital = n;
    } else if (raw.startsWith('--universe=')) {
      args.universe = raw.split('=')[1].trim().toLowerCase();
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
  npm run scan                    Sync latest NSE/Yahoo data & print separate Midcap 150 / Smallcap 100 tables
  npm run refresh                 Force full re-sync & print tables
  node src/cli.js [options]

Options:
  --refresh, -r      Force re-download Bhavcopy & 15-month OHLCV history
  --offline          Scan cached SQLite data without fetching online
  --ignore-regime    Show 5/5 BUY signals even if the regime is bearish or unknown
  --universe=<key>   Scan only one list: midcap150 | smallcap100 (default: both, reported separately)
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

  const universes = selectScanUniverses(config, args.universe);
  const db = openDatabase(config.dbPath);

  try {
    let syncSummary = null;
    if (!args.offline) {
      console.log(`Syncing NSE Bhavcopy & ${config.scanUniverses.map((su) => su.label).join(' + ')} data...`);
      syncSummary = await syncMarketData(db, config, { forceRefresh: args.refresh });
    }

    const allText = [];
    let scanned = 0;
    for (const su of universes) {
      const { scanConfig, universeCount, scan } = runUniverseScan(db, config, su);
      if (universeCount === 0) {
        const msg = `\n[${su.label}] No stocks found in database. Run without --offline to sync.`;
        console.error(msg);
        allText.push(msg);
        continue;
      }
      scanned++;
      const { text, showSignals, dataDate } = renderUniverseReport({ su, scanConfig, scan, syncSummary, args });
      console.log(text);
      allText.push(text);
      writeUniverseReports({ su, scanConfig, scan, text, showSignals, dataDate, args });
    }

    fs.mkdirSync(config.reportsDir, { recursive: true });
    fs.writeFileSync(path.join(config.reportsDir, 'latest_scan.txt'), allText.join('\n'), 'utf8');
    if (scanned === 0) process.exitCode = 1;
  } finally {
    db.close();
  }
}

function renderUniverseReport({ su, scanConfig: config, scan, syncSummary, args }) {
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
  lines.push(`  VPD SWING SCANNER  |  1-Week (5-10% Target)  |  ${su.label}`);
  lines.push('==============================================================================================================');
  lines.push(`  Data As-Of Date : ${dataDate}   |   Evaluated: ${scan.evaluatedCount} stocks (Skipped: ${scan.skippedCount})`);
  lines.push(`  Market Regime   : ${regimeLine}`);
  lines.push(`  Capital & Risk  : Capital INR ${config.capital.toLocaleString('en-IN')} | Risk/Trade INR ${config.riskPerTrade.toLocaleString('en-IN')} | Max Gap-Up +${(config.maxGapUpPct * 100).toFixed(1)}%`);
  lines.push('--------------------------------------------------------------------------------------------------------------');
  lines.push('');

  const showSignals = scan.regime.isBullish || args.ignoreRegime;
  lines.push(`1. CONFIRMED VPD BUY SIGNALS (5/5 Strict Rules Passed) [${scan.signals.length}]`);
  if (!showSignals) {
    lines.push(
      `  [BLOCKED BY MARKET REGIME] ${scan.regime.status} (${scan.signals.length} setup(s) suppressed). Re-run with --ignore-regime to inspect.`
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
  lines.push(renderTable(WATCHLIST_COLUMNS, scan.watchlist, 'No near-miss VCP bases found today.'));
  lines.push('');
  lines.push('  Entry Rule: Buy at the NEXT session open (delivery data is published after the close); skip if open > MaxEntry.');
  lines.push(`  Exit Rule : Book 50% at T1 (+5%) & move SL to entry; exit rest at T2 (+10%), SL, or after ${config.holdDays} sessions.`);
  lines.push('');

  return { text: lines.join('\n'), showSignals, dataDate };
}

// Per-universe reports: reports/latest_scan_<key>.txt/.html, latest_signals_<key>.csv, latest_watchlist_<key>.csv
function writeUniverseReports({ su, scanConfig: config, scan, text, showSignals, dataDate, args }) {
  const dir = config.reportsDir;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `latest_scan_${su.key}.txt`), text, 'utf8');
  fs.writeFileSync(
    path.join(dir, `latest_scan_${su.key}.html`),
    renderScanHtml({
      scan,
      config,
      dataDate,
      showSignals,
      ignoreRegime: args.ignoreRegime,
      offline: args.offline,
      universeKey: su.key,
    }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, `latest_signals_${su.key}.csv`),
    toCsv(SIGNAL_COLUMNS, showSignals ? scan.signals : []),
    'utf8'
  );
  fs.writeFileSync(path.join(dir, `latest_watchlist_${su.key}.csv`), toCsv(WATCHLIST_COLUMNS, scan.watchlist), 'utf8');
}

main().catch((err) => {
  console.error('Scan failed:', err);
  process.exitCode = 1;
});

