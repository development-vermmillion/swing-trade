@echo off
cd /d "%~dp0"
echo Step 1/2: downloading 3 years of Midcap 150 + Smallcap 100 prices + NSE delivery/index archives (resumable)...
node src/history.js %*
echo.
echo Step 2/2: running the research backtest...
node src/research.js
echo.
echo Report saved in reports\research_report.md (share this file).
pause
