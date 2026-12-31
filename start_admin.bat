@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ポケカ店頭判定｜PCカード管理ツールを起動します...
python scripts/admin_server.py
pause
