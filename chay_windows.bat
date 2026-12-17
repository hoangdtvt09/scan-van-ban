@echo off
chcp 65001 >nul
cd /d "%~dp0"
python chay_may_chu.py 8080
if errorlevel 1 py chay_may_chu.py 8080
pause
