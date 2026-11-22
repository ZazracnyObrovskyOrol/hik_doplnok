#!/bin/sh
# Skopíruje spoločný kód nástroja z doplnku pre Chrome a zabalí doplnok pre Firefox.
set -e
cd "$(dirname "$0")"
cp ../hik-doplnok/content.js content.js
rm -f hik-firefox.zip
zip -q -9 hik-firefox.zip manifest.json background.js content.js
echo "Hotovo: $(pwd)/hik-firefox.zip"
