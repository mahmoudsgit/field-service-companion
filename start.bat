@echo off
set PROJECT=C:\Users\Field Engineer\.local\bin\field-service-companion

:: Backend
start "FSC — Backend" cmd /k "cd /d "%PROJECT%" && npm start"

:: Frontend
start "FSC — Frontend" cmd /k "cd /d "%PROJECT%\client" && npm run dev"

:: Claude Code (reads CLAUDE.md automatically on startup)
start "FSC — Claude Code" cmd /k "cd /d "%PROJECT%" && claude"
