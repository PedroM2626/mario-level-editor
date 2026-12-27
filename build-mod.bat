@echo off
rem Builds the mod code that Play and Mario's physics need in the Galaxy games, into .local.
rem   build-mod.bat [folder of the Nebula source] [batch file that sets up the x64 C compiler]
setlocal
set HERE=%~dp0
set NEBULA=%~1
if "%NEBULA%"=="" set NEBULA=%HERE%.local\nebula-release-src
set SETUP=%~2
if "%SETUP%"=="" set SETUP=%HERE%.local\msvc\setup_x64.bat
if not exist "%NEBULA%\native\include\luma.h" echo %NEBULA% is not the Nebula source.& exit /b 1
if not exist "%HERE%.local" mkdir "%HERE%.local"
where cl >nul 2>nul || call "%SETUP%"
cd /d "%HERE%.local"
cl /nologo /O2 /GS- /W3 /c /I"%NEBULA%\native\include" "%HERE%native\editor_mod.c" /Foeditor_mod.obj && link /nologo /DLL /NOENTRY /NODEFAULTLIB editor_mod.obj /OUT:editor_mod.dll || exit /b 1
rem The converter Play puts before the game's own: see overlay.js.
cl /nologo /O2 /GS- /W3 /c "%HERE%native\importer.c" /Foimporter.obj && link /nologo /SUBSYSTEM:CONSOLE /ENTRY:entry /NODEFAULTLIB importer.obj kernel32.lib /OUT:importer.exe
if exist "%HERE%native\live_mem.c" cl /nologo /O2 /W3 /Fe:live_mem.exe "%HERE%native\live_mem.c"
