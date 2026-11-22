@echo off
rem Zostavi dist\hik-nastroj.exe pre Windows.
rem Potrebuje Python 3 z python.org (pri instalacii zaskrtni "Add python.exe to PATH").
cd /d "%~dp0"
if not exist .venv-build\Scripts\pyinstaller.exe (
  py -3 -m venv .venv-build || python -m venv .venv-build || goto :err
  .venv-build\Scripts\pip install -q pyinstaller || goto :err
)
.venv-build\Scripts\pyinstaller --noconfirm --clean --onefile --windowed --name hik-nastroj --workpath build --specpath build hik_nastroj.py || goto :err
echo.
echo Hotovo: %cd%\dist\hik-nastroj.exe
pause
exit /b 0
:err
echo Zostavenie zlyhalo.
pause
exit /b 1
