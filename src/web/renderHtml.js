function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const fmtPrice = (v) => (v == null ? '-' : Number(v).toFixed(2));
const fmtPct = (v) => (v == null ? '-' : `${(Number(v) * 100).toFixed(1)}%`);
const fmtNum = (v) => (v == null ? '-' : Math.round(Number(v)).toLocaleString('en-IN'));

function renderHtmlTable(headers, rows, emptyText) {
  if (!rows || rows.length === 0) {
    return `<p class="empty">${esc(emptyText)}</p>`;
  }
  const ths = headers
    .map((h) => `<th class="${h.align === 'right' ? 'num' : ''}">${esc(h.label)}</th>`)
    .join('');
  const trs = rows
    .map((row) => {
      const tds = headers
        .map((h) => `<td class="${h.align === 'right' ? 'num' : ''}">${esc(h.render(row))}</td>`)
        .join('');
      return `<tr>${tds}</tr>`;
    })
    .join('\n');

  return `<table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`;
}

const BASE_STYLES = `
  body { font-family: Consolas, "Courier New", monospace; font-size: 13px; color: #111; background: #fff; margin: 18px; }
  h1 { font-size: 16px; margin: 0 0 8px 0; }
  h2 { font-size: 14px; margin: 18px 0 6px 0; }
  .meta { border: 1px solid #ccc; padding: 8px 10px; margin-bottom: 12px; background: #fafafa; line-height: 1.5; }
  .actions { margin-bottom: 14px; display: flex; flex-wrap: wrap; gap: 8px; }
  .btn { display: inline-block; padding: 4px 10px; border: 1px solid #888; background: #f3f3f3; color: #111; text-decoration: none; }
  .btn:hover { background: #e6e6e6; }
  .btn-active { background: #111; color: #fff; border-color: #111; }
  table { border-collapse: collapse; width: 100%; max-width: 1180px; margin-bottom: 10px; }
  th, td { border: 1px solid #999; padding: 5px 8px; text-align: left; white-space: nowrap; }
  th { background: #eee; }
  td.num, th.num { text-align: right; }
  .empty { color: #555; margin: 4px 0 10px 0; }
  .warn { color: #900; font-weight: bold; }
  .note { color: #444; font-size: 12px; margin-top: 10px; }
`;

// Tabs to switch between the separately scanned universes (Midcap 150 / Smallcap 100)
function renderUniverseTabs(config, activeKey, extraQuery = '') {
  const list = config.scanUniverses ?? [];
  if (list.length < 2) return '';
  const links = list
    .map(
      (su) =>
        `<a class="btn${su.key === activeKey ? ' btn-active' : ''}" href="/?universe=${esc(su.key)}${extraQuery}">${esc(su.label)}</a>`
    )
    .join('\n    ');
  return `<div class="actions"><strong>Universe:</strong>\n    ${links}\n  </div>`;
}

function renderPageShell({ title, body }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${esc(title)}</title>
  <style>${BASE_STYLES}</style>
</head>
<body>
${body}
</body>
</html>`;
}

/**
 * Render scan results as a clean, minimal, plain-tabular HTML document (no heavy GUI).
 */
export function renderScanHtml({
  scan,
  config,
  dataDate,
  showSignals,
  ignoreRegime = false,
  offline = false,
  syncedAt = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
  syncNote = '',
  universeKey = 'midcap150',
}) {
  const label = config.universeLabel ?? config.indexName;
  const u = `universe=${encodeURIComponent(universeKey)}`;
  const signalHeaders = [
    { label: 'Symbol', render: (r) => r.symbol },
    { label: 'Close', align: 'right', render: (r) => fmtPrice(r.close) },
    { label: 'Ext50%', align: 'right', render: (r) => fmtPct(r.extFromSma50) },
    { label: 'MaxEntry', align: 'right', render: (r) => fmtPrice(r.maxEntry) },
    { label: 'SL', align: 'right', render: (r) => fmtPrice(r.stopLoss) },
    { label: 'SL%', align: 'right', render: (r) => fmtPct(r.slPct) },
    { label: 'Qty', align: 'right', render: (r) => fmtNum(r.qty) },
    { label: 'Amt (INR)', align: 'right', render: (r) => fmtNum(r.capitalUsed) },
    { label: 'T1 (+5%)', align: 'right', render: (r) => fmtPrice(r.target1) },
    { label: 'T2 (+10%)', align: 'right', render: (r) => fmtPrice(r.target2) },
    { label: 'R:R (10%)', align: 'right', render: (r) => `${r.rrTarget2.toFixed(1)}x` },
    { label: 'Deliv%', align: 'right', render: (r) => `${r.delivPer.toFixed(1)}%` },
    { label: 'Spike', align: 'right', render: (r) => `${r.delivSpike.toFixed(2)}x` },
    { label: 'Box10%', align: 'right', render: (r) => fmtPct(r.contractionPct) },
    { label: 'Score', align: 'right', render: (r) => r.score },
  ];

  const watchlistHeaders = [
    { label: 'Symbol', render: (r) => r.symbol },
    { label: 'Close', align: 'right', render: (r) => fmtPrice(r.close) },
    { label: 'Ext50%', align: 'right', render: (r) => fmtPct(r.extFromSma50) },
    { label: 'Run30%', align: 'right', render: (r) => fmtPct(r.runFrom30dLow) },
    { label: 'BoxPos', align: 'right', render: (r) => fmtPct(r.posInBox10) },
    { label: 'Box10%', align: 'right', render: (r) => fmtPct(r.contractionPct) },
    { label: 'Dry5/50', align: 'right', render: (r) => fmtPct(r.volDryRatio) },
    { label: 'Deliv%', align: 'right', render: (r) => (r.delivPer == null ? '-' : `${r.delivPer.toFixed(1)}%`) },
    { label: 'Spike', align: 'right', render: (r) => (r.delivSpike == null ? '-' : `${r.delivSpike.toFixed(2)}x`) },
    { label: 'Pass', align: 'right', render: (r) => `${r.passedCount}/5` },
    { label: 'Missing / Watch', render: (r) => r.failedReasons },
  ];

  const regimeText = scan.regime.available
    ? `${config.indexName}: ${scan.regime.close.toFixed(2)} vs EMA(20) ${scan.regime.ema20.toFixed(2)} (${scan.regime.distPct >= 0 ? '+' : ''}${scan.regime.distPct.toFixed(2)}%) — ${scan.regime.status}`
    : `${config.indexName}: ${scan.regime.status}`;

  const signalSection =
    !scan.regime.isBullish && !ignoreRegime
      ? `<p class="warn">BLOCKED BY MARKET REGIME (${esc(scan.regime.status)}): ${esc(scan.signals.length)} setup(s) suppressed (<a href="/?${u}&amp;ignore_regime=1">Show anyway</a>).</p>`
      : renderHtmlTable(
          signalHeaders,
          showSignals ? scan.signals : [],
          'No stocks passed all 5 strict VPD filters today. Check Ready Watchlist below.'
        );

  const body = `
  <h1>VPD SWING SCANNER | 1-Week (5-10% Target) | ${esc(label)}</h1>
  ${renderUniverseTabs(config, universeKey, `&amp;offline=1${ignoreRegime ? '&amp;ignore_regime=1' : ''}`)}
  <div class="meta">
    <div><strong>Data As-Of Date:</strong> ${esc(dataDate)} | <strong>Evaluated:</strong> ${scan.evaluatedCount} stocks (Skipped: ${scan.skippedCount}) | <strong>Updated:</strong> ${esc(syncedAt)} IST ${offline ? '(Cached/Offline)' : ''}</div>
    <div><strong>Market Regime:</strong> ${esc(regimeText)}</div>
    <div><strong>Capital &amp; Risk:</strong> Capital INR ${fmtNum(config.capital)} | Risk/Trade INR ${fmtNum(config.riskPerTrade)} | Max Gap-Up +${(config.maxGapUpPct * 100).toFixed(1)}%</div>
    ${syncNote ? `<div><strong>Sync Note:</strong> ${esc(syncNote)}</div>` : ''}
  </div>

  <div class="actions">
    <a class="btn btn-active" href="/?${u}">Reload &amp; Sync</a>
    <a class="btn" href="/?${u}&amp;offline=1">Cached View</a>
    <a class="btn" href="/?${u}&amp;refresh=1">Full Refresh</a>
    <a class="btn" href="/?${u}&amp;view=history">Recent Passed Setups</a>
    <a class="btn" href="/?${u}&amp;ignore_regime=${ignoreRegime ? '0' : '1'}">${ignoreRegime ? 'Apply Regime Gate' : 'Ignore Regime Gate'}</a>
  </div>

  <h2>1. CONFIRMED VPD BUY SIGNALS (5/5 Strict Rules Passed) [${showSignals ? scan.signals.length : 0}]</h2>
  ${signalSection}

  <h2>2. READY VCP WATCHLIST (4/5 Passed or Tight Base + Volume Dry-Up) [${scan.watchlist.length}]</h2>
  ${renderHtmlTable(watchlistHeaders, scan.watchlist, 'No fresh coiled VCP bases found today.')}

  <p class="note">Entry Rule: Buy at the NEXT session open (delivery data is published after the close); skip if open &gt; MaxEntry. Book 50% at T1 (+5%) &amp; move SL to entry; exit the rest at T2 (+10%), SL, or after ${esc(config.holdDays)} sessions.</p>
`;

  return renderPageShell({
    title: `VPD Swing Scanner - ${label} (${dataDate})`,
    body,
  });
}

/**
 * Render recent historical setups that passed the VPD / VCP+Pivot rules in plain HTML tables.
 */
export function renderHistoryHtml({
  strictResult,
  deliverySetups,
  config,
  dataDate,
  holdDays = 10,
  lookbackDays = 95,
  universeKey = 'midcap150',
}) {
  const label = config.universeLabel ?? config.indexName;
  const u = `universe=${encodeURIComponent(universeKey)}`;
  const strictTradeHeaders = [
    { label: 'SigDate', render: (r) => r.signalDate },
    { label: 'Symbol', render: (r) => r.symbol },
    { label: 'EntryOpen', align: 'right', render: (r) => fmtPrice(r.entryPrice) },
    { label: 'SL', align: 'right', render: (r) => fmtPrice(r.stopLoss) },
    { label: 'ExitDate', render: (r) => r.exitDate },
    { label: 'ExitPx', align: 'right', render: (r) => fmtPrice(r.exitPrice) },
    { label: 'Days', align: 'right', render: (r) => r.barsHeld },
    { label: 'Outcome', render: (r) => r.outcome },
    { label: 'Ret%', align: 'right', render: (r) => `${r.returnPct >= 0 ? '+' : ''}${r.returnPct.toFixed(2)}%` },
    { label: 'PnL (INR)', align: 'right', render: (r) => `${r.pnlInr >= 0 ? '+' : ''}${fmtNum(r.pnlInr)}` },
  ];

  const deliveryHeaders = [
    { label: 'SigDate', render: (r) => r.signalDate },
    { label: 'Symbol', render: (r) => r.symbol },
    { label: 'Close', align: 'right', render: (r) => fmtPrice(r.close) },
    { label: 'Ext50%', align: 'right', render: (r) => fmtPct(r.extFromSma50) },
    { label: 'Box10%', align: 'right', render: (r) => fmtPct(r.contractionPct) },
    { label: 'Deliv%', align: 'right', render: (r) => `${r.delivPer.toFixed(1)}%` },
    { label: 'Spike', align: 'right', render: (r) => `${r.delivSpike.toFixed(2)}x` },
    { label: 'Pass', align: 'right', render: (r) => `${r.passedCount}/5` },
    { label: '10d MaxMove', align: 'right', render: (r) => `+${r.maxGain10dPct.toFixed(1)}%` },
    { label: 'Status / Note', render: (r) => r.failedReasons },
  ];

  const pfText = strictResult.profitFactor === Infinity ? 'INF' : strictResult.profitFactor.toFixed(2);
  const pnlText = `${strictResult.totalPnlInr >= 0 ? '+' : ''}${fmtNum(strictResult.totalPnlInr)}`;
  const sortedStrict = [...strictResult.trades].reverse();

  const body = `
  <h1>RECENT PASSED SETUPS | Strict VPD History | ${esc(label)}</h1>
  ${renderUniverseTabs(config, universeKey, '&amp;view=history')}
  <div class="meta">
    <div><strong>Data As-Of Date:</strong> ${esc(dataDate)} | <strong>Strict VCP+Pivot (${lookbackDays}d, ${holdDays}d Hold):</strong> ${strictResult.tradeCount} trades | <strong>WinRate:</strong> ${strictResult.winRatePct.toFixed(1)}% | <strong>PF:</strong> ${pfText} | <strong>Net PnL:</strong> INR ${pnlText}</div>
    <div><strong>Capital &amp; Risk:</strong> Capital INR ${fmtNum(config.capital)} | Risk/Trade INR ${fmtNum(config.riskPerTrade)} | 50% at T1 +5% (then BE stop) | 50% at T2 +10% | Net of costs &amp; slippage | Max ${fmtNum(config.maxConcurrentPositions)} open positions</div>
    <div class="warn">Backtest uses today's index members (survivorship bias) and a short window: treat results as indicative only.</div>
  </div>

  <div class="actions">
    <a class="btn" href="/?${u}">Reload &amp; Sync</a>
    <a class="btn" href="/?${u}&amp;offline=1">Cached View</a>
    <a class="btn btn-active" href="/?${u}&amp;view=history">Recent Passed Setups</a>
  </div>

  <h2>1. STRICT VCP+PIVOT PASSED TRADES (Last ${lookbackDays} Trading Days, No Delivery Filter) [${sortedStrict.length}]</h2>
  ${renderHtmlTable(strictTradeHeaders, sortedStrict, 'No strict VCP+Pivot setups found in cached history.')}

  <h2>2. RECENT BHAVCOPY DELIVERY + POCKET PIVOT TRIGGERS (4/5 or 5/5 in Last ~45 Days) [${deliverySetups.length}]</h2>
  ${renderHtmlTable(deliveryHeaders, deliverySetups, 'No 4/5 or 5/5 delivery triggers in cached Bhavcopy window.')}

  <p class="note">Tip: Use SigDate and Symbol above to verify exact candle structure on TradingView.</p>
`;

  return renderPageShell({
    title: `Recent Passed Setups - ${label} (${dataDate})`,
    body,
  });
}

