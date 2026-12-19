# Nastavenie kamier Hikvision – doplnok do Chromu

Doplnok nastavuje kamery Hikvision a HiLook v prehliadači na Linuxe bez pluginu pre Windows. S kamerou komunikuje cez rozhranie ISAPI a používa prihlásenie z pôvodného webového rozhrania kamery. Heslá nikam neukladá.

## Inštalácia

1. Otvor v Chrome alebo Chromiu adresu `chrome://extensions`.
2. Vpravo hore zapni **Režim pre vývojárov**.
3. Klikni na **Načítať rozbalené** a vyber priečinok `hik-doplnok`.

Po aktualizácii súborov klikni pri doplnku na ↻ a obnov stránku kamery.

## Použitie

1. Prihlás sa do kamery ako zvyčajne, napr. `http://192.168.101.134`.
2. Vpravo dole klikni na **⚙ Nástroj kamery**. Nástroj otvoríš aj skratkou **Alt+K** alebo klikom na ikonu doplnku.
3. Späť na pôvodnú stránku kamery sa dostaneš tlačidlom **Pôvodné rozhranie** alebo **✕ Zavrieť nástroj**.

Nástroj si pamätá, či bol otvorený, a pri ďalšej návšteve kamery sa otvorí sám.

## Čo nástroj vie

### Obraz a detekcia

Tieto záložky majú živý obraz, do ktorého sa kreslí myšou.

| Záložka | Čo nastavíš |
|---|---|
| Pohyb | Zónu detekcie pohybu (mriežka 22 × 18), citlivosť, reakciu na človeka a vozidlo (ak to kamera vie), detekciu zakrytia kamery. |
| Masky | Začiernené oblasti (maskovanie súkromia). |
| ROI | Oblasť, ktorú kamera kóduje v lepšej kvalite, napr. vchod. Nastavuje sa zvlášť pre každý stream, ktorý ROI podporuje. |
| Text a čas | Polohu dátumu, názvu a vlastných textov v obraze, formát dátumu a času, písmo. |
| Obraz | Jas, kontrast, WDR, BLC, HLC, deň/noc, vyváženie bielej, šum, prisvietenie, zrkadlenie. Podvoľby, napr. smer zrkadlenia alebo oblasť BLC, sa zobrazia po zapnutí voľby. Každá časť sa ukladá zvlášť. Ak to kamera vie, aj odstránenie hmly a prepínanie profilov obrazu pre deň a noc. |

### Udalosti

| Záložka | Čo urobíš |
|---|---|
| Živé udalosti | Sleduješ, čo kamera práve hlási (pohyb, zakrytie a iné). Zóna pohybu sa v obraze zafarbí, keď kamera zachytí pohyb. Hodí sa na ladenie zóny a citlivosti. |
| Udalosti | Nastavíš, čo urobiť pri pohybe, zakrytí a neoprávnenom prihlásení (upozornenie, e-mail, FTP, nahrávanie, prisvietenie). Pri pohybe a zakrytí aj týždenný plán. |
| E-mail a FTP | Nastavíš SMTP server, odosielateľa a príjemcov, FTP server a priečinky, alarm server HTTP (napr. Home Assistant). |
| Denník | Vyhľadáš v záznamoch kamery: prihlásenia, zmeny nastavení, reštarty, poplachy a chyby. |

### Záznam

| Záložka | Čo nastavíš |
|---|---|
| Streamy | Kódovanie, rozlíšenie, snímky za sekundu, dátový tok, kvalitu, H.264+/H.265+, zvuk. Pred uložením sa nástroj spýta, lebo streamy používa Frigate. |
| Zvuk | Mikrofón a obojsmerný zvuk: kódovanie, hlasitosť reproduktora, potlačenie šumu. |
| Nahrávanie | Stav pamäťovej karty a jej formátovanie, nahrávanie v kamere, týždenný plán nahrávania (nepretržite, pri pohybe, pri udalosti), zábery v pravidelnom intervale a pri udalosti. |

### Zariadenie

| Záložka | Čo nastavíš alebo zistíš |
|---|---|
| Stav | Ako dlho kamera beží, vyťaženie procesora a pamäte, rýchlosť siete, kto je práve prihlásený. Obnovuje sa každých 5 sekúnd. |
| Sieť | DHCP alebo pevnú adresu, masku, bránu, DNS, porty, Hik-Connect, ONVIF, DDNS, UPnP, SNMP, prioritu v sieti (QoS), PPPoE a server denníka. Zobrazí len to, čo kamera podporuje. |
| Bezpečnosť | Zamknutie prihlásenia po opakovanom zlom hesle, spôsob overovania na webe, filter IP adries. |
| Čas | Časové pásmo vrátane letného času pre Slovensko, NTP server, nastavenie podľa počítača. Upozorní, keď sa hodiny kamery rozchádzajú. |
| Používatelia | Zmenu hesla, pridanie a zmazanie používateľa, práva používateľov, ktorí nie sú správcovia, používateľov ONVIF (napr. pre Frigate). |
| Údržba | Názov kamery, informácie o zariadení, stiahnutie zálohy nastavení, obnovu zo zálohy, aktualizáciu firmvéru, reštart, obnovenie výrobných nastavení. |

Nič sa neuloží, kým neklikneš na **Uložiť do kamery**. Výnimkou sú tlačidlá, ktoré akciu vykonajú hneď: zmena hesla, pridanie a zmazanie používateľa, práva, formátovanie, reštart, obnova zo zálohy, firmvér a výrobné nastavenia. Pri nich sa nástroj najprv spýta, či to naozaj chceš. Pri obnove zo zálohy, firmvéri a výrobných nastaveniach treba na potvrdenie napísať slovo.

## Čo zostáva v pôvodnom rozhraní

Tieto veci fungujú v pôvodnom rozhraní aj bez pluginu:

- nastavenie sieťového disku (NAS),
- SNMP v3 s používateľmi a šifrovaním.

## Odskúšané

- Hikvision DS-2CD1043G0-I, firmvér V5.5.3 (staré rozhranie)
- HiLook IPC-T260HA-LU, firmvér V5.8.5 (nové rozhranie)
