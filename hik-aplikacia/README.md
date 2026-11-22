# Kamery Hikvision – vyhľadanie a IP adresa

Aplikácia nájde kamery Hikvision a HiLook v sieti a nastaví im IP adresu. Funguje aj pre kamery, ktoré majú inú adresu ako počítač, napr. výrobnú `192.168.1.64`. Ďalšie nastavenia kamery robíš v prehliadači s doplnkom `hik-doplnok`.

Aplikácia beží na Linuxe (Debian) aj na Windows. Zostavená verzia je jeden spustiteľný súbor a nepotrebuje Python.

## Spustenie

| Systém | Súbor |
|---|---|
| Linux (Debian) | `dist/hik-nastroj` – spusti dvojklikom alebo z terminálu |
| Windows | `dist\hik-nastroj.exe` – treba ho najprv zostaviť (pozri nižšie) |

Linux, spúšťanie z ponuky aplikácií:

```bash
cp ~/Desktop/kamery/hik-aplikacia/hik-nastroj.desktop ~/.local/share/applications/
```

Bez zostavenia, priamo z Pythonu (na Debiane treba balík `python3-tk`):

```bash
python3 ~/Desktop/kamery/hik-aplikacia/hik_nastroj.py
```

## Zostavenie

PyInstaller zostaví súbor len pre systém, na ktorom beží. Súbor `.exe` preto zostavíš na Windows.

| Systém | Postup |
|---|---|
| Linux | Spusti `./build-linux.sh`. Potrebuje `sudo apt install python3-venv python3-tk`. |
| Windows | Nainštaluj Python z python.org (zaškrtni **Add python.exe to PATH**). Skopíruj priečinok na Windows a spusti `build-windows.bat`. |
| GitHub | Nahraj priečinok do repozitára a v záložke **Actions** spusti **build**. Výsledok pre oba systémy stiahneš v sekcii **Artifacts**. |

Linuxový súbor zostavený na Debiane 13 nemusí bežať na starších distribúciách. Na zostavenie pre ne použi GitHub (Ubuntu 22.04).

Windows môže pri prvom spustení zobraziť SmartScreen („Neznámy vydavateľ“), lebo súbor nie je podpísaný. Klikni na **Ďalšie informácie** a **Spustiť aj tak**. Firewall sa spýta na prístup do siete. Povoľ ho, inak SADP nenájde kamery.

## Vyhľadanie kamier

1. Vyber **Sieťovú kartu**. Rozsah IP sa vyplní podľa siete počítača.
2. Zadaj **meno a heslo** kamier. Bez hesla aplikácia kamery nájde, ale nezistí ich názov a nezmení IP.
3. Klikni na **Hľadať kamery**.

Aplikácia hľadá dvoma spôsobmi:

| Spôsob | Čo nájde |
|---|---|
| SADP (zaškrtávacie pole) | Všetky kamery Hikvision v tej istej LAN, aj s adresou z inej siete. Ukáže aj neaktivované kamery. |
| Sken rozsahu | Zariadenia s rozhraním ISAPI na porte 80 v zadanom rozsahu. Funguje aj cez router. |

Kamery v inej sieti ako počítač sú v tabuľke oranžové. Červené sú kamery bez aktivácie a kamery, ktoré majú rovnakú IP adresu ako iné zariadenie.

## Zmena IP adresy

1. Označ kameru a klikni na **Zmeniť IP adresu…** (alebo dvojklik na riadok).
2. Skontroluj navrhnutú adresu. Ak je kamera v inej sieti, aplikácia navrhne adresu v sieti počítača.
3. Klikni na **Nastaviť** a potvrď.

Pred zmenou aplikácia overí, či adresu už niekto nepoužíva. Po zmene po 8 sekundách hľadá kamery znova. Ak kamera potrebuje reštart, aplikácia sa spýta.

Ak je kamera v inej sieti, aplikácia pridá počítaču na 5 minút dočasnú adresu v sieti kamery, napr. `192.168.1.253`. Na Linuxe si systém vypýta heslo správcu, na Windows súhlas správcu (UAC). Adresa sa po 5 minútach odstráni sama, aj keď aplikáciu zavrieš. Na Windows to funguje od verzie Windows 10 2004.

Viac nových kamier má rovnakú výrobnú adresu. Zapájaj ich po jednej: zapoj kameru, zmeň jej IP, zapoj ďalšiu.

## Ďalšie tlačidlá

| Tlačidlo | Čo urobí |
|---|---|
| Otvoriť v prehliadači | Otvorí webové rozhranie kamery. Pri kamere v inej sieti pridá počítaču dočasnú adresu na 15 minút. |
| Kopírovať adresu RTSP | Skopíruje adresu hlavného streamu pre Frigate. Namiesto `HESLO` doplň heslo, pre vedľajší stream zmeň `101` na `102`. |

## Neaktivovaná kamera

Nová kamera alebo kamera po obnovení výrobných nastavení nemá heslo. Takú kameru otvor tlačidlom **Otvoriť v prehliadači** a nastav jej heslo. Potom klikni na **Hľadať kamery** a zmeň jej IP.

## Keď sa kamera nenájde

- Skontroluj kábel a napájanie (PoE).
- Firewall počítača musí prepustiť UDP port 37020 (SADP).
- Ak beží iný nástroj SADP, zavri ho.
- SADP neprejde cez router. Kameru za routerom nájde len sken rozsahu.

## Uložené údaje

Aplikácia si pamätá sieťovú kartu, rozsah a meno. Na Linuxe v súbore `~/.config/hik-nastroj.json`, na Windows v `%APPDATA%\hik-nastroj.json`. Heslo neukladá.
