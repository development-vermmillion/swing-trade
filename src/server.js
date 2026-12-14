import http from 'node:http';
import { DEFAULT_CONFIG } from './config.js';
import { syncMarketData } from './data/syncService.js';
import {
  getCandlesForSymbol,
  getDeliveryForSymbol,
  getIndexHistory,
  getUniverse,
  openDatabase,
} from './db/database.js';
import { findRecentDeliverySetups, runHistoricalBacktest } from './engine/backtester.js';
import { runVpdScan } from './engine/vpdScanner.js';
import { renderHistoryHtml, renderScanHtml } from './web/renderHtml.js';

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';

let activeSyncPromise = null;

async function runSyncOnce(db, config, forceRefresh) {
  if (activeSyncPromise) {
    return activeSyncPromise;
  }
  activeSyncPromise = syncMarketData(db, config, { forceRefresh }).finally(() => {
    activeSyncPromise = null;
  });
  return activeSyncPromise;
}

const server = http.createServer(async (req, res) => {
  if (req.url === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
  if (url.pathname !== '/') {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  const view = url.searchParams.get('view') || 'scan';
  const offline = url.searchParams.get('offline') === '1' || view === 'history';
  const refresh = url.searchParams.get('refresh') === '1';
  const ignoreRegime = url.searchParams.get('ignore_regime') === '1';
  const capParam = Number(url.searchParams.get('capital'));
  const capital = Number.isFinite(capParam) && capParam > 0 ? capParam : DEFAULT_CONFIG.capital;
  const riskParam = Number(url.searchParams.get('risk'));
  const riskPerTrade =
    Number.isFinite(riskParam) && riskParam > 0
      ? riskParam
      : url.searchParams.has('capital')
        ? Math.round(capital * 0.02)
        : DEFAULT_CONFIG.riskPerTrade;

  const config = { ...DEFAULT_CONFIG, capital, riskPerTrade };
  const db = openDatabase(config.dbPath);

  try {
    let syncSummary = null;
    let syncNote = '';

    if (!offline) {
      try {
        syncSummary = await runSyncOnce(db, config, refresh);
      } catch (err) {
        syncNote = `Online sync failed (${err.message}); showing cached data.`;
      }
    }

    const universe = getUniverse(db);
    const candlesBySymbol = new Map();
    const deliveryBySymbol = new Map();
    for (const u of universe) {
      candlesBySymbol.set(u.symbol, getCandlesForSymbol(db, u.symbol));
      deliveryBySymbol.set(u.symbol, getDeliveryForSymbol(db, u.symbol));
    }
    const indexHistory = getIndexHistory(db, config.indexName);

    if (view === 'history') {
      const lookbackDays = 95;
      const holdDays = 15;
      const strictResult = runHistoricalBacktest({
        universe,
        candlesBySymbol,
        deliveryBySymbol,
        indexHistory,
        config,
        lookbackDays,
        holdDays,
        requireDelivery: false,
        respectRegime: true,
      });
      const deliverySetups = findRecentDeliverySetups({
        universe,
        candlesBySymbol,
        deliveryBySymbol,
        config,
        lookbackDays: 45,
      });
      const dataDate = indexHistory.at(-1)?.date || 'N/A';
      const html = renderHistoryHtml({
        strictResult,
        deliverySetups,
        config,
        dataDate,
        holdDays,
        lookbackDays,
      });
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(html);
      return;
    }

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

    const showSignals = scan.regime.isBullish || ignoreRegime;
    const html = renderScanHtml({
      scan,
      config,
      dataDate,
      showSignals,
      ignoreRegime,
      offline,
      syncNote,
    });

    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(html);
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(`Scanner error: ${err.message}`);
  } finally {
    db.close();
  }
});

server.listen(PORT, HOST, () => {
  console.log(`VPD Tabular Web View ready at http://${HOST}:${PORT}`);
  console.log('Reload/refresh the browser tab anytime to sync latest NSE data & update tables.');
});

