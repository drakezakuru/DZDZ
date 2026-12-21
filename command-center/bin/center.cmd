@echo off
rem command-center: двойной щелчок показывает состояние всех проектов.
rem Нужен PowerShell 5.1+ и node в PATH.
pwsh -NoProfile -File "%~dp0center.ps1" %*
pause
