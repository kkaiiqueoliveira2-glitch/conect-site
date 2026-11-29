@echo off
chcp 65001 >nul
title Editor em Massa
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  O Node.js nao esta instalado.
  echo  Baixe a versao LTS em https://nodejs.org , instale e abra este arquivo de novo.
  echo.
  pause
  exit /b 1
)

if not exist "node_modules\ffmpeg-static\" (
  echo.
  echo  Primeira vez: instalando o FFmpeg. Leva um ou dois minutos...
  echo.
  call npm install --no-audit --no-fund
)

node servidor.js --abrir
echo.
pause
