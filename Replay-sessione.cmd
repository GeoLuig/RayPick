@echo off
rem Drop the folder of a recorded session onto this file: LRP is computed again and the statistics are written.
cd /d "%~dp0"
.\runtime\python\python.exe -B .\replay_sessione.py %*
pause
