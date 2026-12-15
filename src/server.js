import http from 'node:http';
import { DEFAULT_CONFIG } from './config.js';
import { syncMarketData } from './data/syncService.js';
import { openDatabase } from './db/database.js';
import { findRecentDeliverySetups, runHistoricalBacktest } from './engine/backtester.js';
import { runVpdScan } from './engine/vpdScanner.js';
import { loadUniverseInputs, selectScanUniverses } from './scanRunner.js';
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

  // Only serve this machine's own browser tab: reject other sites (CSRF) and foreign Host
  // headers (DNS rebinding), since a page load triggers network sync and database writes.
  const fetchSite = req.headers['sec-fetch-site'];
  const hostHeader = String(req.headers.host || '').toLowerCase();
  const allowedHosts = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`, `${HOST}:${PORT}`.toLowerCase()]);
  const loopbackOnly = HOST === '127.0.0.1' || HOST === 'localhost';
  const badHost = loopbackOnly && !allowedHosts.has(hostHeader);
  if ((fetchSite && !['same-origin', 'none'].includes(fetchSite)) || badHost) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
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

  const baseConfig = { ...DEFAULT_CONFIG, capital, riskPerTrade };
  // Each universe (Midcap 150 / Smallcap 100) is a separate page; default is the first one.
  let su;
  try {
    [su] = selectScanUniverses(baseConfig, url.searchParams.get('universe') || baseConfig.scanUniverses[0].key);
  } catch (err) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(err.message);
    return;
  }
  const universeKey = su.key;
  const config = baseConfig;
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

    const { scanConfig, universe, candlesBySymbol, deliveryBySymbol, indexHistory } = loadUniverseInputs(db, config, su);

    if (view === 'history') {
      const lookbackDays = 95;
      const holdDays = config.holdDays;
      const strictResult = runHistoricalBacktest({
        universe,
        candlesBySymbol,
        deliveryBySymbol,
        indexHistory,
        config: scanConfig,
        lookbackDays,
        holdDays,
        requireDelivery: false,
        respectRegime: true,
      });
      const deliverySetups = findRecentDeliverySetups({
        universe,
        candlesBySymbol,
        deliveryBySymbol,
        config: scanConfig,
        lookbackDays: 45,
      });
      const dataDate = indexHistory.at(-1)?.date || 'N/A';
      const html = renderHistoryHtml({
        strictResult,
        deliverySetups,
        config: scanConfig,
        dataDate,
        holdDays,
        lookbackDays,
        universeKey,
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
      config: scanConfig,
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
      config: scanConfig,
      dataDate,
      showSignals,
      ignoreRegime,
      offline,
      syncNote,
      universeKey,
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

