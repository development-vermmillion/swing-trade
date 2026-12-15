# VPD Swing Scanner (Nifty Midcap 150 + Nifty Smallcap 100, scanned separately)

**VCP + Pocket Pivot + Delivery Spike (VPD)** swing trading scanner for short (up to 10 sessions, 5–10% target) setups on **Nifty Midcap 150** and **Nifty Smallcap 100**, built with Node.js 22 + built-in SQLite (`node:sqlite`).

- **No real-time streaming / no GUI**: Syncs fresh NSE & Yahoo data only when you run/reload, and displays clean **tabular output** in your terminal (plus saves CSV & TXT reports in `reports/`).

## Two Separate Scans
Midcap 150 and Smallcap 100 are never merged. Each list is scanned on its own, with its own market regime gate (Midcap 150 uses the Nifty Midcap 150 index, Smallcap 100 uses the Nifty Smallcap 100 index), and gets its own tables and report files:

- Terminal: two blocks, first Nifty Midcap 150, then Nifty Smallcap 100. `--universe=midcap150` or `--universe=smallcap100` runs only one.
- `reports/latest_scan_midcap150.txt|.html`, `latest_signals_midcap150.csv`, `latest_watchlist_midcap150.csv`, and the same with `smallcap100`. `reports/latest_scan.txt` holds both blocks.
- Web view: a Universe switch at the top (`/?universe=midcap150` or `/?universe=smallcap100`).

Position sizes in each list assume the full capital, so if both lists show signals on the same day, pick which ones to take.

## Quick Start

```bash
# Run scan (syncs only missing latest trading days, then prints tables)
npm run scan

# Or double-click / run on Windows:
scan.bat

# Force full re-sync of Bhavcopy, index closes + 15-month history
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
- `--universe=midcap150|smallcap100` — Scan just one list (default: both, shown separately)
- `--capital=20000` — Total trading capital in INR (default `20000`)
- `--risk=400` — Max INR risk per trade (default `400`, or 2% of capital)
- `--ignore-regime` — Show 5/5 BUY signals even if the regime is bearish, or unknown because index data is missing
- `--refresh` — Force re-download all Bhavcopy and Yahoo history
- `--offline` — Use cached SQLite data without network calls

## Quantitative VPD Rules

1. **Market Regime Filter:** The list's own index (Nifty Midcap 150 or Nifty Smallcap 100) `Close > EMA(20)` and EMA(20) rising over 5 sessions. Missing/short index data blocks new longs (fail closed).
2. **Trend & Fresh-Base Filter (No Extended Chasing):** `Close > SMA(50) > SMA(200)`, `SMA(200)` rising over last 20 days, `Close >= 78%` of 52-week high, **within `+6.5%` of `SMA(50)`**, `<= +12%` from 30-day low, and `<= +20%` from 60-day low.
3. **VCP Price Contraction:** Prior 10-day range `(HH10 - LL10) / LL10 <= 7%` (and close not extended >9% above `LL10`).
4. **Volume Dry-Up:** Prior 5-day avg volume `< 65%` of prior 50-day avg volume.
5. **Pocket Pivot Trigger:** Green strong close (`(Close - Low) / (High - Low) >= 0.60`, `Close > PrevClose`) with volume `> Max(down-day volume in prior 10 days)`, where a down day closes below the previous close.
6. **Institutional Delivery Spike:** NSE Bhavcopy `DELIV_PER >= 55%` and `DELIV_QTY > 1.5x` 20-day avg delivery qty (quantities rescaled to split-adjusted volume, so splits do not look like spikes).

## Risk & Trade Execution
- **Entry:** At the **next session open**. Delivery data comes from the Bhavcopy, which NSE publishes in the evening, so a signal cannot be traded at the signal-day close. Skip if the open is above `MaxEntry` (gap-up `> +1.5%`).
- **Stop-Loss:** `min(LowestLow(10), Close - 1.5 * ATR(14))`. Setups whose stop is more than 8% below the close are rejected (`WideSL`).
- **Position Size:** `min(floor(Risk / (Entry - SL)), floor(0.5 * Capital / Entry))`, so at most 2 positions at a time.
- **Exits:** Book 50% at `T1 = +5%` and move the stop to entry; exit the rest at `T2 = +10%`, at the stop, or at the close of session 10.

## Data Notes
- Prices are Yahoo's split-adjusted (not dividend-adjusted) daily bars, on the same scale as NSE Bhavcopy, so printed levels match the live chart.
- The scan only uses days up to the latest published NSE Bhavcopy (it appears in the evening). A newer Yahoo bar, even after 15:45, is held back until that day's Bhavcopy exists, so price, delivery and index always describe the same settled day.
- A bar dated today is ignored until 15:45 IST, because Yahoo serves the unfinished live candle during market hours. If a stored candle's volume disagrees with the Bhavcopy for that day, its history is re-downloaded.
- The SQLite cache (`data/`) and `reports/` are not committed. The first `npm run scan` downloads ~120 days of Bhavcopy, ~150 days of index closes and 15 months of Yahoo history for ~250 stocks, which takes a few minutes.

## Backtest
`npm run backtest` (options `--hold=N`, `--days=N`) reports trades net of 0.25% round-trip costs and 0.10% slippage per market fill, with at most 2 open positions and one per stock. Dates without index data are skipped rather than assumed bullish. Results use **today's** index members (survivorship bias) and a short window, so treat them as indicative only and validate on out-of-sample data before trading.

## Research Backtest (one-time, to test rule changes)
The daily scan stays small: a refresh only downloads the latest missing day. To check whether a rule change really improves accuracy, run a separate one-time study on ~3 years of data:

```bash
npm run history     # once: ~250 stocks (Midcap 150 + Smallcap 100), 3y Yahoo prices,
                    # NSE delivery (Bhavcopy) + index archives. Resumable; re-run to fill gaps.
npm run research    # runs every variant and writes reports/research_report.md
# Windows: double-click research.bat (does both)
```

Options: `npm run history -- --years=2 --universe=midcap150|smallcap100|midsmall250|nifty500`, `npm run research -- --from=YYYY-MM-DD --to=YYYY-MM-DD --oos=0.4 --hold=10`.

Variants tested (each for the Strict and Balanced rule sets, with and without the delivery rule):
- **Baseline:** buy at the next day's open (current scanner).
- **Buy-stop above signal high:** enter only if price trades above the signal-day high within 3 sessions.
- **RS > index (3M)** and **RS rating >= 70:** only stocks stronger than the index / in the top 30% of the universe by 3–12 month performance.
- **Pre-breakout buy-stop:** a stock still inside a tight, dried-up VCP base gets a buy-stop just above the 10-day base high, so an intraday breakout is caught the same day.

The report shows trades, win rate, profit factor (in R) and average R separately for the **in-sample** period (first 60%) and the **out-of-sample** period (last 40%). Pick a change only if it helps in both; a result that only shines in-sample is likely overfit. `reports/research_trades.csv` lists every trade.

## Output Files
Each scan writes:
- `reports/latest_scan.txt` — Terminal tabular report
- `reports/latest_signals.csv` — Confirmed 5/5 BUY signals
- `reports/latest_watchlist.csv` — Near-miss VCP bases ready to trigger

## Tests

```bash
npm test
```

