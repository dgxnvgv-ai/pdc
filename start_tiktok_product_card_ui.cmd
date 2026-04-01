@echo off
setlocal
powershell -ExecutionPolicy Bypass -File "%~dp0scripts\open_tiktok_product_card_ui.ps1"
if errorlevel 1 pause
