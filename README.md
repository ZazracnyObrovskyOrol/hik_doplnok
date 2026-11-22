# Nástroje pre kamery Hikvision a HiLook na Linuxe

Webové rozhranie kamier Hikvision potrebuje na živý obraz a kreslenie zón plugin, ktorý existuje len pre Windows. Tento repozitár obsahuje náhradu pre Chrome aj Firefox a pomocnú aplikáciu na nájdenie kamier v sieti.

| Priečinok | Čo to je |
|---|---|
| [`hik-doplnok`](hik-doplnok/) | Doplnok do Chromu. Nastaví kameru cez ISAPI priamo v prehliadači: zóny pohybu, masky, ROI, text v obraze, obraz, udalosti, e-mail a FTP, streamy, sieť, čas, používateľov, nahrávanie a údržbu. |
| [`hik-firefox`](hik-firefox/) | Ten istý doplnok pre Firefox. |
| [`hik-aplikacia`](hik-aplikacia/) | Aplikácia v Pythone. Nájde kamery v sieti, aj s inou adresou ako počítač (napr. výrobnú 192.168.1.64), a zmení im IP adresu. |

Návod na inštaláciu a použitie je v súbore README v každom priečinku.

Odskúšané s kamerami Hikvision DS-2CD1043G0-I (firmvér V5.5.3) a HiLook IPC-T260HA-LU (firmvér V5.8.5).
