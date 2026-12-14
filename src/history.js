import { DEFAULT_CONFIG } from './config.js';
import { downloadHistory } from './data/historyService.js';
import { UNIVERSE_LISTS } from './data/nseFetcher.js';
import { openDatabase } from './db/database.js';

function parseArgs(argv) {
  const args = { years: DEFAULT_CONFIG.researchYears, universe: DEFAULT_CONFIG.researchUniverse, skipPrices: false };
  for (const raw of argv) {
    if (raw.startsWith('--years=')) {
      const n = Number(raw.split('=')[1]);
      if (Number.isFinite(n) && n >= 1 && n <= 5) args.years = n;
    } else if (raw.startsWith('--universe=')) {
      args.universe = raw.split('=')[1].trim().toLowerCase();
    } else if (raw === '--skip-prices') {
      args.skipPrices = true;
    }
  }
  if (!UNIVERSE_LISTS[args.universe]) {
    throw new Error(`--universe must be one of: ${Object.keys(UNIVERSE_LISTS).join(', ')}`);
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const db = openDatabase(DEFAULT_CONFIG.dbPath);
  const started = Date.now();
  console.log(`[History] Downloading ${args.years} year(s) of research data for ${args.universe}.`);
  console.log('[History] First run takes a while (NSE archive files are fetched one day at a time). Safe to stop and re-run: it resumes.');
  try {
    const s = await downloadHistory(db, DEFAULT_CONFIG, {
      years: args.years,
      listName: args.universe,
      skipPrices: args.skipPrices,
    });
    console.log('');
    console.log(`[History] Done in ${Math.round((Date.now() - started) / 1000)}s.`);
    console.log(`  Universe ${s.listName}: ${s.stocks} stocks | Window from ${s.windowStart}`);
    console.log(`  Bhavcopy days cached: ${s.bhavDays} | Index days cached: ${s.indexDays}`);
    console.log(`  Yahoo updated: ${s.yahooSynced} | Failed downloads: Yahoo ${s.yahooFailed}, Bhavcopy ${s.bhavFailed}, Index ${s.indexFailed}`);
    if (s.yahooFailed + s.bhavFailed + s.indexFailed > 0) {
      console.log('  Some downloads failed (network / NSE throttling). Run the same command again to fill the gaps.');
    }
    console.log('  Next: npm run research');
  } finally {
    db.close();
  }
}

main().catch((err) => {
  console.error(`[History] Failed: ${err.message}`);
  process.exitCode = 1;
});
