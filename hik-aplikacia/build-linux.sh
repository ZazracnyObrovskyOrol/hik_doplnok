#!/bin/sh
# Zostaví spustiteľný súbor dist/hik-nastroj pre Linux (Debian).
# Potrebuje: sudo apt install python3-venv python3-tk
set -e
cd "$(dirname "$0")"
VENV="${VENV:-.venv-build}"
[ -x "$VENV/bin/pyinstaller" ] || { python3 -m venv "$VENV" && "$VENV/bin/pip" install -q pyinstaller; }
"$VENV/bin/pyinstaller" --noconfirm --clean --onefile --windowed --name hik-nastroj \
  --workpath "${WORKPATH:-build}" --specpath "${WORKPATH:-build}" hik_nastroj.py
echo "Hotovo: $(pwd)/dist/hik-nastroj"
