import { getScanUniverse, loadScanInputs } from './db/database.js';
import { runVpdScan } from './engine/vpdScanner.js';

/**
 * Scan universes to run: all configured lists, or just the one named by `key`.
 */
export function selectScanUniverses(config, key = null) {
  const all = config.scanUniverses ?? [{ key: 'midcap150', label: config.universeLabel, indexName: config.indexName }];
  if (!key || key === 'all') return all;
  const match = all.filter((su) => su.key === key);
  if (match.length === 0) {
    throw new Error(`Unknown universe "${key}" (use ${['all', ...all.map((su) => su.key)].join(', ')})`);
  }
  return match;
}

/**
 * Config for one scan universe: its own regime index and display label.
 */
export function configForUniverse(config, su) {
  return { ...config, indexName: su.indexName ?? config.indexName, universeLabel: su.label };
}

/**
 * Load cached data for one scan universe and run the VPD scan on it alone.
 */
export function loadUniverseInputs(db, config, su) {
  const scanConfig = configForUniverse(config, su);
  const inputs = loadScanInputs(db, scanConfig.indexName, {
    marketCloseIst: config.marketCloseIst,
    universe: getScanUniverse(db, su.key),
  });
  return { scanConfig, ...inputs };
}

export function runUniverseScan(db, config, su) {
  const { scanConfig, universe, candlesBySymbol, deliveryBySymbol, indexHistory } = loadUniverseInputs(db, config, su);
  const scan = runVpdScan({ universe, candlesBySymbol, deliveryBySymbol, indexHistory, config: scanConfig });
  return { su, scanConfig, universeCount: universe.length, scan };
}
