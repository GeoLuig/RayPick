@echo off
setlocal
cd /d "%~dp0"
if "%~1"=="" (
 echo Drop an exported recording ZIP onto this command file.
 pause
 exit /b 1
)
"runtime\python\python.exe" -B replay_recordings.py "%~1"
set result=%errorlevel%
pause
exit /b %result%
