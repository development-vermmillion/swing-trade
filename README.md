# VPD Swing Scanner (Nifty Midcap 150)

High-accuracy **VCP + Pocket Pivot + Delivery Spike (VPD)** swing trading scanner for **1-week (5–10% target)** setups on **Nifty Midcap 150**, built with Node.js + built-in SQLite (`node:sqlite`).

- **No real-time streaming / no GUI**: Syncs fresh NSE & Yahoo data only when you run/reload, and displays clean **tabular output** in your terminal (plus saves CSV & TXT reports in `reports/`).

## Quick Start

```bash
# Run scan (syncs only missing latest trading days, then prints tables)
npm run scan

# Or double-click / run on Windows:
scan.bat

# Force full re-sync of Bhavcopy + 15-month history
npm run refresh

# Scan already-cached SQLite data offline (instant)
node src/cli.js --offline

# Run historical backtest on cached data
npm run backtest

# View plain HTML tables in browser (reloads & syncs data on browser F5 refresh)
npm run web
# Or double-click web.bat -> opens http://127.0.0.1:3000
```

### Optional Flags
- `--capital=20000` — Total trading capital in INR (default `20000`)
- `--risk=400` — Max INR risk per trade (default `400`, or 2% of capital)
- `--ignore-regime` — Show 5/5 BUY signals even if Nifty Midcap 150 is below 20-EMA
- `--refresh` — Force re-download all Bhavcopy and Yahoo history
- `--offline` — Use cached SQLite data without network calls

## Quantitative VPD Rules

1. **Market Regime Filter:** Nifty Midcap 150 Index `Close > EMA(20)`.
2. **Trend & Fresh-Base Filter (No Extended Chasing):** `Close > SMA(50) > SMA(200)`, `SMA(200)` rising over last 20 days, `Close >= 78%` of 52-week high, **within `+6.5%` of `SMA(50)`**, `<= +12%` from 30-day low, and `<= +20%` from 60-day low.
3. **VCP Price Contraction:** Prior 10-day range `(HH10 - LL10) / LL10 <= 7%` (and close not extended >9% above `LL10`).
4. **Volume Dry-Up:** Prior 5-day avg volume `< 65%` of prior 50-day avg volume.
5. **Pocket Pivot Trigger:** Green strong close (`(Close - Low) / (High - Low) >= 0.60`, `Close > PrevClose`) with volume `> Max(Red candle volume in prior 10 days)`.
6. **Institutional Delivery Spike:** NSE Bhavcopy `DELIV_PER >= 55%` and `DELIV_QTY > 1.5x` 20-day avg delivery qty.

## Risk & Trade Execution
- **Entry:** Near signal day Close (skip next morning if open gaps up `> +1.5%`).
- **Stop-Loss:** `min(LowestLow(10), Close - 1.5 * ATR(14))`.
- **Position Size:** `min(floor(Risk / (Entry - SL)), floor(0.5 * Capital / Entry))`.
- **Targets (1-Week Swing):** `T1 = +5%`, `T2 = +10%`.

## Output Files
Each scan writes:
- `reports/latest_scan.txt` — Terminal tabular report
- `reports/latest_signals.csv` — Confirmed 5/5 BUY signals
- `reports/latest_watchlist.csv` — Near-miss VCP bases ready to trigger

## Tests

```bash
npm test
```

