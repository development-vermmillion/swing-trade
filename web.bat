@echo off
cd /d "%~dp0"
echo Starting VPD Tabular Web View on http://127.0.0.1:3000 ...
start "" "http://127.0.0.1:3000"
node src/server.js
pause

