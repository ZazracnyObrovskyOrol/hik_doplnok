# Nastavenie kamier Hikvision – doplnok do Firefoxu

Rovnaký nástroj ako [doplnok do Chromu](../hik-doplnok/), upravený pre Firefox. Vie to isté, popis záložiek a použitie nájdeš v [README doplnku do Chromu](../hik-doplnok/README.md).

## Inštalácia na skúšku

Takto nainštalovaný doplnok vydrží, kým Firefox nezavrieš.

1. Otvor vo Firefoxe adresu `about:debugging#/runtime/this-firefox`.
2. Klikni na **Načítať dočasný doplnok…** (Load Temporary Add-on…).
3. Vyber súbor `manifest.json` z tohto priečinka.
4. Prihlás sa do kamery, napr. `http://192.168.101.134`, a vpravo dole klikni na **Nástroj kamery**, alebo stlač **Alt+K**.

## Trvalá inštalácia

Bežný Firefox nainštaluje natrvalo len doplnok podpísaný Mozillou. Podpis je zadarmo a doplnok sa pritom nezverejní:

1. Spusti `./aktualizuj.sh`. Vznikne súbor `hik-firefox.zip`.
2. Prihlás sa na [addons.mozilla.org/developers](https://addons.mozilla.org/developers/) a zvoľ **Submit a New Add-on**.
3. Vyber **On your own** (nezverejniť v katalógu) a nahraj `hik-firefox.zip`.
4. Po automatickej kontrole si stiahni podpísaný súbor `.xpi` a otvor ho vo Firefoxe.

Firefox Developer Edition a Nightly vedia nainštalovať aj nepodpísaný doplnok. V `about:config` nastav `xpinstall.signatures.required` na `false` a súbor `hik-firefox.zip` otvor cez **Doplnky → ⚙ → Inštalovať doplnok zo súboru**.

## Po zmene kódu

Kód nástroja (`content.js`) je spoločný s doplnkom do Chromu. Mení sa v priečinku `hik-doplnok`. Potom spusti `./aktualizuj.sh`: skopíruje `content.js` sem a znova vytvorí `hik-firefox.zip`. Pri dočasnej inštalácii potom v `about:debugging` klikni na **Znova načítať** (Reload).

## Rozdiely oproti Chromu

- Manifest je vo formáte MV2. Firefox tak dá doplnku prístup ku stránkam kamier hneď pri inštalácii a netreba ho povoľovať ručne.
- Požiadavky na kameru idú cez `content.fetch`, teda rovnako ako zo stránky kamery.
- Živý obraz sa vkladá ako `data:` adresa, lebo Firefox stránke nedovolí načítať `blob:` adresu doplnku.
