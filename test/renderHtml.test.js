import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/config.js';
import { renderScanHtml } from '../src/web/renderHtml.js';

describe('renderScanHtml', () => {
  it('renders plain HTML tables for signals and watchlist with escaped output', () => {
    const html = renderScanHtml({
      config: DEFAULT_CONFIG,
      dataDate: '2026-12-11',
      showSignals: true,
      scan: {
        evaluatedCount: 126,
        skippedCount: 24,
        regime: {
          available: true,
          isBullish: true,
          close: 22816.8,
          ema20: 22662.02,
          distPct: 0.68,
          status: 'BULLISH (Above Rising 20-EMA)',
        },
        signals: [],
        watchlist: [
          {
            symbol: 'TATACOMM',
            close: 1734.4,
            extFromSma50: 0.009,
            runFrom30dLow: 0.054,
            posInBox10: 0.458,
            contractionPct: 0.051,
            volDryRatio: 0.364,
            delivPer: 50.8,
            delivSpike: 0.28,
            passedCount: 3,
            failedReasons: 'Red/Flat, Deliv 51%',
          },
        ],
      },
    });

    assert.ok(html.includes('<table>'));
    assert.ok(html.includes('TATACOMM'));
    assert.ok(html.includes('1734.40'));
    assert.ok(html.includes('BULLISH (Above Rising 20-EMA)'));
  });
});

