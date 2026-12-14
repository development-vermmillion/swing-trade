import fs from 'node:fs';
import path from 'node:path';
import { BALANCED_CONFIG, DEFAULT_CONFIG } from './config.js';
import {
  getBhavcopyDates,
  getIndexHistory,
  getMeta,
  getUniverse,
  getUniverseList,
  loadScanInputs,
  openDatabase,
} from './db/database.js';
import { runResearch } from './engine/research.js';
import { addDaysIso } from './utils/date.js';
import { renderTable, toCsv } from './utils/table.js';

function parseArgs(argv) {
  const args = { universe: null, from: null, to: null, years: null, oos: DEFAULT_CONFIG.researchOosFraction, hold: null };
  for (const raw of argv) {
    const [k, v] = raw.split('=');
    if (k === '--universe') args.universe = v.trim().toLowerCase();
    else if (k === '--from' && /^\d{4}-\d{2}-\d{2}$/.test(v)) args.from = v;
    else if (k === '--to' && /^\d{4}-\d{2}-\d{2}$/.test(v)) args.to = v;
    else if (k === '--years' && Number(v) > 0) args.years = Number(v);
    else if (k === '--oos' && Number(v) > 0 && Number(v) < 1) args.oos = Number(v);
    else if (k === '--hold' && Number(v) >= 3 && Number(v) <= 30) args.hold = Number(v);
  }
  return args;
}

const f1 = (v) => v.toFixed(1);
const f2 = (v) => (v === Infinity ? 'INF' : v.toFixed(2));
const sgn = (v, d = 2) => `${v >= 0 ? '+' : ''}${v.toFixed(d)}`;
const inr = (v) => `${v >= 0 ? '+' : ''}${Math.round(v).toLocaleString('en-IN')}`;

function periodColumns(prefix, label) {
  return [
    { key: `${prefix}Trades`, label: `${label} N`, align: 'right' },
    { key: `${prefix}Win`, label: `${label} Win%`, align: 'right', format: f1 },
    { key: `${prefix}Pf`, label: `${label} PF`, align: 'right', format: f2 },
    { key: `${prefix}AvgR`, label: `${label} AvgR`, align: 'right', format: (v) => sgn(v) },
  ];
}

const COLUMNS = [
  { key: 'name', label: 'Variant', align: 'left' },
  ...periodColumns('is', 'IS'),
  ...periodColumns('oos', 'OOS'),
  ...periodColumns('full', 'All'),
  { key: 'capTrades', label: 'Cap2 N', align: 'right' },
  { key: 'capPnl', label: 'Cap2 NetPnL', align: 'right', format: inr },
  { key: 'capDd', label: 'Cap2 MaxDD', align: 'right', format: (v) => Math.round(v).toLocaleString('en-IN') },
];

function flatten(row) {
  const out = { name: row.name };
  for (const [prefix, s] of [['is', row.inSample], ['oos', row.outOfSample], ['full', row.full]]) {
    out[`${prefix}Trades`] = s.trades;
    out[`${prefix}Win`] = s.winRatePct;
    out[`${prefix}Pf`] = s.profitFactor;
    out[`${prefix}AvgR`] = s.avgR;
  }
  out.capTrades = row.capped.trades;
  out.capPnl = row.capped.totalPnlInr;
  out.capDd = row.capped.maxDrawdownInr;
  return out;
}

function toMarkdown(columns, rows) {
  const head = `| ${columns.map((c) => c.label).join(' | ')} |`;
  const sep = `| ${columns.map((c) => (c.align === 'right' ? '---:' : ':---')).join(' | ')} |`;
  const body = rows.map(
    (r) => `| ${columns.map((c) => (c.format ? c.format(r[c.key], r) : String(r[c.key] ?? '-'))).join(' | ')} |`
  );
  return [head, sep, ...body].join('\n');
}

const TRADE_COLUMNS = [
  { key: 'variant', label: 'Variant' },
  { key: 'period', label: 'Period' },
  { key: 'symbol', label: 'Symbol' },
  { key: 'signalDate', label: 'SignalDate' },
  { key: 'entryDate', label: 'EntryDate' },
  { key: 'entryPrice', label: 'Entry', csvValue: (v) => v.toFixed(2) },
  { key: 'stopLoss', label: 'SL', csvValue: (v) => v.toFixed(2) },
  { key: 'exitDate', label: 'ExitDate' },
  { key: 'exitPrice', label: 'Exit', csvValue: (v) => v.toFixed(2) },
  { key: 'outcome', label: 'Outcome' },
  { key: 'returnPct', label: 'ReturnPct', csvValue: (v) => v.toFixed(2) },
  { key: 'rMultiple', label: 'R', csvValue: (v) => v.toFixed(2) },
];

function main() {
  const args = parseArgs(process.argv.slice(2));
  const db = openDatabase(DEFAULT_CONFIG.dbPath);
  try {
    const listName = args.universe || getMeta(db, 'history_universe') || DEFAULT_CONFIG.researchUniverse;
    let universe = getUniverseList(db, listName);
    if (universe.length === 0) {
      console.log(`No cached "${listName}" list; falling back to the scanner universe. Run \`npm run history\` first for the full study.`);
      universe = getUniverse(db);
    }
    if (universe.length === 0) {
      console.error('No universe cached. Run `npm run history` first.');
      process.exitCode = 1;
      return;
    }

    const config = DEFAULT_CONFIG;
    const { candlesBySymbol, deliveryBySymbol, indexHistory } = loadScanInputs(db, config.indexName, { universe });
    if (indexHistory.length < 30) {
      console.error(`Only ${indexHistory.length} days of ${config.indexName} index data. Run \`npm run history\` first.`);
      process.exitCode = 1;
      return;
    }
    const lastDate = indexHistory.at(-1).date;
    const years = args.years ?? Number(getMeta(db, 'history_years') || config.researchYears);
    const to = args.to || lastDate;
    const from = args.from || addDaysIso(to, -Math.round(years * 365));
    // RS benchmark: the broad index that matches the universe, when it was downloaded
    const benchName = listName === 'nifty500' ? 'Nifty 500' : config.indexName;
    const bench = getIndexHistory(db, benchName);
    const benchmarkHistory = bench.length > 60 ? bench : indexHistory;

    const bhavDates = getBhavcopyDates(db);
    const priced = [...candlesBySymbol.values()].filter((c) => c.length > 0);
    const firstPrice = priced.length ? priced.map((c) => c[0].date).sort()[Math.floor(priced.length / 2)] : '-';

    const started = Date.now();
    const result = runResearch({
      universe,
      candlesBySymbol,
      deliveryBySymbol,
      indexHistory,
      benchmarkHistory,
      profiles: [
        { name: 'Strict', config },
        { name: 'Balanced', config: BALANCED_CONFIG },
      ],
      startDate: from,
      endDate: to,
      oosFraction: args.oos,
      holdDays: args.hold ?? undefined,
      log: console.log,
    });

    const coverage = [
      `Universe: ${listName} (${universe.length} stocks, ${priced.length} with prices; median first price date ${firstPrice})`,
      `Signal window: ${from} to ${to} | In-sample before ${result.splitDate}, out-of-sample from ${result.splitDate} (last ${Math.round(args.oos * 100)}%)`,
      `Index (${config.indexName}) days: ${indexHistory.length} | RS benchmark: ${benchmarkHistory === bench ? benchName : config.indexName} | Bhavcopy days: ${bhavDates.length} (${bhavDates.at(-1) ?? '-'} to ${bhavDates[0] ?? '-'})`,
      `Costs: ${(config.roundTripCostPct * 100).toFixed(2)}% round trip + ${(config.slippagePct * 100).toFixed(2)}% slippage per market fill | Hold ${args.hold ?? config.holdDays} sessions | T1 +${config.target1Pct * 100}% (half), T2 +${config.target2Pct * 100}%`,
      'IS/OOS/All stats are uncapped (every signal, one open trade per stock) to measure setup quality; Cap2 = the live 2-position, Rs 20K account.',
      'PF = profit factor in R. AvgR = average result per trade in units of initial risk. Survivorship bias: universe = TODAY\'s index members.',
    ];

    const flat = result.rows.map(flatten);
    console.log('');
    console.log('=== VPD RESEARCH BACKTEST ===');
    for (const line of coverage) console.log(`  ${line}`);
    console.log('');
    console.log(renderTable(COLUMNS, flat));
    console.log(`  (${Math.round((Date.now() - started) / 1000)}s)`);

    fs.mkdirSync(config.reportsDir, { recursive: true });
    const md = [
      '# VPD research backtest',
      '',
      `Generated ${new Date().toISOString()}`,
      '',
      ...coverage.map((l) => `- ${l}`),
      '',
      toMarkdown(COLUMNS, flat),
      '',
      '## Signal funnel (whole window, uncapped)',
      '',
      toMarkdown(
        [
          { key: 'name', label: 'Variant', align: 'left' },
          { key: 'signals', label: 'Signals', align: 'right' },
          { key: 'regimeBlocked', label: 'Regime blocked', align: 'right' },
          { key: 'rsBlocked', label: 'RS blocked', align: 'right' },
          { key: 'notFilled', label: 'Not filled / skipped', align: 'right' },
          { key: 'trades', label: 'Trades', align: 'right' },
        ],
        result.rows.map((r) => ({ name: r.name, ...r.counts, trades: r.full.trades }))
      ),
      '',
    ].join('\n');
    const mdPath = path.join(config.reportsDir, 'research_report.md');
    const csvPath = path.join(config.reportsDir, 'research_trades.csv');
    fs.writeFileSync(mdPath, md);
    fs.writeFileSync(csvPath, toCsv(TRADE_COLUMNS, result.trades));
    console.log('');
    console.log(`Saved ${mdPath}`);
    console.log(`Saved ${csvPath}`);
  } finally {
    db.close();
  }
}

main();
