#!/usr/bin/env python3
"""Vyhľadanie kamier Hikvision / HiLook v sieti a zmena ich IP adresy.

Spustenie:  python3 hik_nastroj.py   (alebo zostavený súbor hik-nastroj / hik-nastroj.exe)
Potrebuje len štandardný Python 3 s Tkinter. Beží na Linuxe (Debian) aj na Windows.

Kamery hľadá dvoma spôsobmi:
  * SADP – multicast protokol Hikvision. Nájde kamery aj s inou adresou,
    než má počítač (napr. výrobnú 192.168.1.64), ak sú v tej istej LAN.
  * Sken rozsahu – skúsi port 80 a rozhranie ISAPI na každej adrese.

IP adresu mení cez ISAPI (rovnaké rozhranie ako doplnok do Chromu). Keď je
kamera v inej sieti, pridá počítaču na chvíľu adresu v sieti kamery
(Linux: pkexec, Windows: UAC – systém si vypýta súhlas správcu) a po čase ju sám odstráni.
"""

import base64
import hashlib
import http.client
import ipaddress
import json
import os
import queue
import re
import shutil
import socket
import struct
import subprocess
import sys
import threading
import time
import uuid
import webbrowser
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass, field
from typing import Optional

APP_TITLE = 'Kamery Hikvision – vyhľadanie a IP adresa'
CFG_PATH = (os.path.join(os.environ.get('APPDATA', os.path.expanduser('~')), 'hik-nastroj.json')
            if sys.platform == 'win32' else os.path.expanduser('~/.config/hik-nastroj.json'))
SADP_GROUP, SADP_PORT = '239.255.255.250', 37020
IP_PATH = '/ISAPI/System/Network/interfaces/1/ipAddress'
MAX_HOSTS = 4096
SKIP_IFACES = ('docker', 'br-', 'veth', 'virbr', 'tun', 'wg', 'tailscale')
WINDOWS = sys.platform == 'win32'
NO_WINDOW = getattr(subprocess, 'CREATE_NO_WINDOW', 0)  # na Windows neotváraj čierne okná konzoly


def run(cmd, timeout=10):
    return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, creationflags=NO_WINDOW,
                          stdin=subprocess.DEVNULL)


def powershell_json(script, timeout=15):
    out = run(['powershell', '-NoProfile', '-NonInteractive', '-Command',
               script + ' | ConvertTo-Json -Compress'], timeout).stdout.strip()
    data = json.loads(out) if out else []
    return data if isinstance(data, list) else [data]


# ===================== sieťové karty počítača =====================

@dataclass
class Iface:
    name: str
    index: int
    net: ipaddress.IPv4Interface  # adresa + maska

    @property
    def ip(self):
        return str(self.net.ip)

    def label(self):
        return f'{self.name} – {self.net}'


def get_interfaces():
    if WINDOWS:
        return _win_interfaces()
    try:
        out = run(['ip', '-j', '-4', 'addr', 'show'], 5).stdout
        data = json.loads(out or '[]')
    except (OSError, ValueError, subprocess.SubprocessError):
        return []
    res = []
    for i in data:
        name = i.get('ifname', '')
        if name == 'lo' or name.startswith(SKIP_IFACES) or 'UP' not in i.get('flags', []):
            continue
        for a in i.get('addr_info', []):
            if a.get('family') == 'inet':
                res.append(Iface(name, i.get('ifindex', 0), ipaddress.IPv4Interface(f"{a['local']}/{a['prefixlen']}")))
    return res


def _win_interfaces():
    try:
        rows = powershell_json(
            "$up = @(Get-NetAdapter | Where-Object Status -eq 'Up' | ForEach-Object ifIndex); "
            "Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $up -contains $_.InterfaceIndex } | "
            "Select-Object InterfaceAlias,InterfaceIndex,IPAddress,PrefixLength")
    except (OSError, ValueError, subprocess.SubprocessError):
        return []
    res = []
    for r in rows:
        ip = r.get('IPAddress', '')
        if not ip or ip.startswith(('127.', '169.254.')):
            continue
        res.append(Iface(r.get('InterfaceAlias', '?'), int(r.get('InterfaceIndex') or 0),
                         ipaddress.IPv4Interface(f"{ip}/{r.get('PrefixLength', 24)}")))
    return res


def default_gateways():
    """{'eth0': '192.168.101.1', ...}"""
    if WINDOWS:
        try:
            rows = powershell_json("Get-NetRoute -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' | "
                                   "Select-Object InterfaceAlias,NextHop")
            return {r['InterfaceAlias']: r['NextHop'] for r in rows if r.get('NextHop') and r['NextHop'] != '0.0.0.0'}
        except (OSError, ValueError, KeyError, subprocess.SubprocessError):
            return {}
    try:
        out = run(['ip', '-j', '-4', 'route', 'show', 'default'], 5).stdout
        return {r['dev']: r['gateway'] for r in json.loads(out or '[]') if r.get('gateway') and r.get('dev')}
    except (OSError, ValueError, subprocess.SubprocessError):
        return {}


def iface_for_ip(ip, ifaces=None):
    """Sieťová karta, ktorej sieť obsahuje danú adresu (kamera je priamo dostupná)."""
    a = ipaddress.IPv4Address(ip)
    for i in ifaces if ifaces is not None else get_interfaces():
        if a in i.net.network:
            return i
    return None


def default_range(iface):
    net = iface.net.network
    if net.prefixlen < 24:  # veľká sieť – skenuj len /24 okolo počítača
        net = ipaddress.IPv4Network(f'{iface.ip}/24', strict=False)
    hosts = list(net.hosts())
    if not hosts:
        return iface.ip
    return f'{hosts[0]}-{str(hosts[-1]).rsplit(".", 1)[1]}'


def parse_range(text):
    """'192.168.1.1-254', '192.168.1.10-192.168.1.50', '192.168.1.0/24' alebo jedna adresa."""
    s = text.strip().replace(' ', '')
    if not s:
        raise ValueError('Zadaj rozsah adries.')
    if '/' in s:
        net = ipaddress.IPv4Network(s, strict=False)
        hosts = list(net.hosts()) if net.num_addresses <= MAX_HOSTS + 2 else None
        if hosts is None:
            raise ValueError(f'Rozsah je príliš veľký (najviac {MAX_HOSTS} adries).')
        return hosts or [net.network_address]
    if '-' in s:
        a, b = s.split('-', 1)
        a = ipaddress.IPv4Address(a)
        b = ipaddress.IPv4Address(b if '.' in b else str(a).rsplit('.', 1)[0] + '.' + b)
        if int(b) < int(a):
            raise ValueError('Koniec rozsahu je menší ako začiatok.')
        if int(b) - int(a) + 1 > MAX_HOSTS:
            raise ValueError(f'Rozsah je príliš veľký (najviac {MAX_HOSTS} adries).')
        return [ipaddress.IPv4Address(n) for n in range(int(a), int(b) + 1)]
    return [ipaddress.IPv4Address(s)]


def port_open(ip, port, timeout=0.6):
    try:
        with socket.create_connection((str(ip), int(port)), timeout=timeout):
            return True
    except OSError:
        return False


def address_in_use(ip):
    """Odpovedá niekto na ping na tejto adrese?"""
    if not shutil.which('ping'):
        return False
    try:
        if WINDOWS:  # Windows vracia 0 aj pri „Destination host unreachable“, rozhoduje TTL v odpovedi
            return 'TTL=' in run(['ping', '-n', '1', '-w', '1000', str(ip)], 4).stdout.upper()
        return run(['ping', '-c', '1', '-W', '1', str(ip)], 3).returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


# ===================== ISAPI klient (HTTP digest) =====================

class AuthError(Exception):
    pass


def _parse_challenge(value):
    return {k.lower(): (q if q or v == '' else v) for k, q, v in
            re.findall(r'(\w+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^,\s]*))', value)}


def build_auth(www_auth_values, method, uri, user, pw):
    digest = next((v for v in www_auth_values if v.strip().lower().startswith('digest')), None)
    if digest is None:
        if any(v.strip().lower().startswith('basic') for v in www_auth_values):
            return 'Basic ' + base64.b64encode(f'{user}:{pw}'.encode()).decode()
        raise AuthError('Kamera používa neznámy spôsob prihlásenia.')
    p = _parse_challenge(digest[len('digest'):])
    algo = p.get('algorithm', 'MD5')
    hfun = {'MD5': hashlib.md5, 'MD5-SESS': hashlib.md5, 'SHA-256': hashlib.sha256,
            'SHA-256-SESS': hashlib.sha256}.get(algo.upper())
    if hfun is None:
        raise AuthError(f'Nepodporovaný algoritmus prihlásenia: {algo}')
    H = lambda s: hfun(s.encode()).hexdigest()
    realm, nonce = p.get('realm', ''), p.get('nonce', '')
    cnonce, nc = uuid.uuid4().hex[:16], '00000001'
    ha1 = H(f'{user}:{realm}:{pw}')
    if algo.upper().endswith('-SESS'):
        ha1 = H(f'{ha1}:{nonce}:{cnonce}')
    ha2 = H(f'{method}:{uri}')
    qops = [q.strip() for q in p.get('qop', '').split(',') if q.strip()]
    parts = [f'username="{user}"', f'realm="{realm}"', f'nonce="{nonce}"', f'uri="{uri}"', f'algorithm={algo}']
    if 'auth' in qops:
        resp = H(f'{ha1}:{nonce}:{nc}:{cnonce}:auth:{ha2}')
        parts += ['qop=auth', f'nc={nc}', f'cnonce="{cnonce}"']
    else:
        resp = H(f'{ha1}:{nonce}:{ha2}')
    parts.append(f'response="{resp}"')
    if 'opaque' in p:
        parts.append(f'opaque="{p["opaque"]}"')
    return 'Digest ' + ', '.join(parts)


class Isapi:
    def __init__(self, host, port=80, user='', pw='', timeout=5):
        self.host, self.port, self.user, self.pw, self.timeout = str(host), int(port or 80), user, pw, timeout

    def _send(self, method, path, body, auth):
        c = http.client.HTTPConnection(self.host, self.port, timeout=self.timeout)
        try:
            hdr = {'Connection': 'close', 'User-Agent': 'hik-nastroj'}
            if body is not None:
                hdr['Content-Type'] = 'application/xml; charset="UTF-8"'
            if auth:
                hdr['Authorization'] = auth
            c.request(method, path, body=body, headers=hdr)
            r = c.getresponse()
            return r.status, r.read(), r.headers
        finally:
            c.close()

    def probe(self, path):
        """Požiadavka bez prihlásenia – vráti (stav, telo, hlavičky)."""
        return self._send('GET', path, None, None)

    def request(self, method, path, body=None):
        st, data, hdr = self._send(method, path, body, None)
        if st != 401:
            return st, data
        if not (self.user and self.pw):
            raise AuthError('Kamera vyžaduje meno a heslo.')
        auth = build_auth(hdr.get_all('WWW-Authenticate') or [], method, path, self.user, self.pw)
        st, data, hdr = self._send(method, path, body, auth)
        if st == 401:
            raise AuthError('Nesprávne meno alebo heslo. Po niekoľkých chybných pokusoch sa kamera na chvíľu zamkne.')
        return st, data


# ===================== XML pomocníci =====================

def ln(tag):
    return tag.rsplit('}', 1)[-1]


def child(el, name):
    for c in el:
        if ln(c.tag) == name:
            return c
    return None


def ctext(el, name):
    c = child(el, name) if el is not None else None
    return (c.text or '').strip() if c is not None and c.text else ''


def ns_of(el):
    return el.tag[1:].split('}', 1)[0] if el.tag.startswith('{') else ''


def ensure_child(el, name, after=None):
    c = child(el, name)
    if c is None:
        ns = ns_of(el)
        c = ET.Element(f'{{{ns}}}{name}' if ns else name)
        idx = len(el)
        if after is not None:
            prev = child(el, after)
            if prev is not None:
                idx = list(el).index(prev) + 1
        el.insert(idx, c)
    return c


def set_text(el, name, value, after=None):
    ensure_child(el, name, after).text = value


def to_xml(root):
    ns = ns_of(root)
    if ns:
        ET.register_namespace('', ns)
    return ET.tostring(root, encoding='utf-8', xml_declaration=True)


def response_status(data):
    """(statusCode, popis) z ResponseStatus, alebo (None, '')."""
    try:
        r = ET.fromstring(data)
    except ET.ParseError:
        return None, ''
    if ln(r.tag) != 'ResponseStatus':
        return None, ''
    return ctext(r, 'statusCode'), ' / '.join(x for x in (ctext(r, 'statusString'), ctext(r, 'subStatusCode')) if x)


def apply_ip_settings(xml_bytes, dhcp, ip='', mask='', gw='', dns=''):
    root = ET.fromstring(xml_bytes)
    set_text(root, 'addressingType', 'dynamic' if dhcp else 'static')
    if not dhcp:
        set_text(root, 'ipAddress', ip, after='addressingType')
        set_text(root, 'subnetMask', mask, after='ipAddress')
        if gw:
            ensure_child(root, 'DefaultGateway', after='subnetMask')
            set_text(child(root, 'DefaultGateway'), 'ipAddress', gw)
        if dns:
            ensure_child(root, 'PrimaryDNS', after='DefaultGateway')
            set_text(child(root, 'PrimaryDNS'), 'ipAddress', dns)
    return to_xml(root)


# ===================== nájdené zariadenie =====================

def norm_mac(m):
    m = re.sub(r'[^0-9a-fA-F]', '', m or '').lower()
    return ':'.join(m[i:i + 2] for i in range(0, 12, 2)) if len(m) == 12 else ''


@dataclass
class Device:
    ip: str
    mask: str = ''
    gw: str = ''
    mac: str = ''
    model: str = ''
    name: str = ''
    sn: str = ''
    fw: str = ''
    activated: Optional[bool] = None
    dhcp: Optional[bool] = None
    http_port: int = 80
    iface: str = ''          # karta, na ktorej prišla odpoveď SADP
    auth: Optional[bool] = None  # podarilo sa prihlásiť cez ISAPI?
    sources: set = field(default_factory=set)

    def merge(self, o):
        for k in ('ip', 'mask', 'gw', 'mac', 'model', 'name', 'sn', 'fw', 'iface'):
            if getattr(o, k):
                setattr(self, k, getattr(o, k))
        for k in ('activated', 'dhcp', 'auth'):
            if getattr(o, k) is not None:
                setattr(self, k, getattr(o, k))
        if o.http_port and o.http_port != 80:
            self.http_port = o.http_port
        self.sources |= o.sources


# ===================== SADP (multicast vyhľadávanie) =====================

def _parse_sadp(data, ifname):
    try:
        r = ET.fromstring(data)
    except ET.ParseError:
        return None
    if ln(r.tag) != 'ProbeMatch' or not ctext(r, 'IPv4Address'):
        return None
    t = lambda n: ctext(r, n)
    b = lambda n: None if not t(n) else t(n).lower() == 'true'
    try:
        port = int(t('HttpPort') or 80)
    except ValueError:
        port = 80
    return Device(ip=t('IPv4Address'), mask=t('IPv4SubnetMask'), gw=t('IPv4Gateway'), mac=norm_mac(t('MAC')),
                  model=t('DeviceDescription') or t('DeviceType'), sn=t('DeviceSN'),
                  fw=t('SoftwareVersion'),
                  activated=b('Activated'), dhcp=b('DHCP'), http_port=port, iface=ifname, sources={'SADP'})


def _sadp_probe():
    return ('<?xml version="1.0" encoding="utf-8"?><Probe><Uuid>%s</Uuid>'
            '<Types>inquiry</Types></Probe>' % str(uuid.uuid4()).upper()).encode()


def _sadp_windows(ifaces, timeout, log):
    """Windows: jeden socket na kartu, naviazaný na jej adresu – tak vieme, odkiaľ odpoveď prišla."""
    import select
    socks = {}
    try:
        for i in ifaces:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
            try:
                s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                s.bind((i.ip, SADP_PORT))
                s.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP,
                             socket.inet_aton(SADP_GROUP) + socket.inet_aton(i.ip))
                s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton(i.ip))
                s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_LOOP, 0)
                socks[s] = i.name
            except OSError as e:
                log(f'SADP na {i.name}: {e}')
                s.close()

        def send():
            for s in socks:
                try:
                    s.sendto(_sadp_probe(), (SADP_GROUP, SADP_PORT))
                except OSError:
                    pass

        send()
        resent, found = False, []
        end = time.monotonic() + timeout
        while socks and time.monotonic() < end:
            left = end - time.monotonic()
            if not resent and left < timeout / 2:
                send()
                resent = True
            ready, _, _ = select.select(list(socks), [], [], max(0.01, min(left, 0.3)))
            for s in ready:
                try:
                    data = s.recv(65535)
                except OSError:
                    continue
                d = _parse_sadp(data, socks[s])
                if d:
                    found.append(d)
        return found
    finally:
        for s in socks:
            s.close()


def sadp_discover(ifaces, timeout=3.0, log=lambda s: None):
    if not ifaces:
        return []
    if WINDOWS:
        return _sadp_windows(ifaces, timeout, log)
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
    try:
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        if hasattr(socket, 'SO_REUSEPORT'):
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEPORT, 1)
        try:
            s.bind(('', SADP_PORT))
        except OSError:
            log('Port 37020 je obsadený (beží iný SADP nástroj?), vyhľadávanie SADP môže byť neúplné.')
            s.bind(('', 0))
        pktinfo = getattr(socket, 'IP_PKTINFO', 8)
        s.setsockopt(socket.IPPROTO_IP, pktinfo, 1)
        s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_LOOP, 0)
        for i in ifaces:
            try:
                s.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP,
                             socket.inet_aton(SADP_GROUP) + socket.inet_aton(i.ip))
            except OSError:
                pass
        by_index = {i.index: i.name for i in ifaces}

        def send():
            for i in ifaces:
                try:
                    s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton(i.ip))
                    s.sendto(_sadp_probe(), (SADP_GROUP, SADP_PORT))
                except OSError as e:
                    log(f'SADP na {i.name}: {e}')

        send()
        resent = False
        found = []
        end = time.monotonic() + timeout
        while True:
            left = end - time.monotonic()
            if left <= 0:
                break
            if not resent and left < timeout / 2:
                send()
                resent = True
            s.settimeout(min(left, 0.3))
            try:
                data, anc, _flags, _addr = s.recvmsg(65535, socket.CMSG_SPACE(12))
            except socket.timeout:
                continue
            ifname = ''
            for level, typ, cdata in anc:
                if level == socket.IPPROTO_IP and typ == pktinfo and len(cdata) >= 4:
                    ifname = by_index.get(struct.unpack('i', cdata[:4])[0], '')
            d = _parse_sadp(data, ifname)
            if d:
                found.append(d)
        return found
    finally:
        s.close()


# ===================== sken rozsahu =====================

HIK_HINT = re.compile(r'hik|hilook|app-webs|webs|ip camera|ipc|nvr|dvr|ds-', re.I)


def probe_host(ip, user, pw, port=80):
    """Ak na adrese beží ISAPI, vráti Device, inak None."""
    if not port_open(ip, port):
        return None
    cli = Isapi(ip, port, user, pw, timeout=4)
    try:
        st, data, hdr = cli.probe('/ISAPI/System/deviceInfo')
    except (OSError, http.client.HTTPException):
        return None
    challenge = ' '.join(hdr.get_all('WWW-Authenticate') or [])
    hinted = bool(HIK_HINT.search(challenge + ' ' + (hdr.get('Server') or '')))
    d = Device(ip=str(ip), http_port=port, sources={'sken'})
    if st == 200 and b'DeviceInfo' in data:
        return _fill_info(d, data)
    if st != 401:
        return None
    if not (user and pw):  # bez hesla neskúšaj – chybný pokus by kameru mohol zamknúť
        return d if hinted else None
    try:
        st, data = cli.request('GET', '/ISAPI/System/deviceInfo')
    except AuthError:
        d.auth = False
        return d if hinted else None
    except (OSError, http.client.HTTPException):
        return d if hinted else None
    if st == 200 and b'DeviceInfo' in data:
        d.auth = True
        return _fill_info(d, data)
    return d if hinted else None


def _fill_info(d, data):
    try:
        r = ET.fromstring(data)
    except ET.ParseError:
        return d
    d.name = ctext(r, 'deviceName')
    d.model = ctext(r, 'model')
    d.sn = ctext(r, 'serialNumber')
    d.mac = norm_mac(ctext(r, 'macAddress'))
    d.fw = ' '.join(x for x in (ctext(r, 'firmwareVersion'), ctext(r, 'firmwareReleasedDate')) if x)
    d.activated = True
    return d


# ===================== dočasná adresa počítača =====================

def pick_temp_ip(cam_ip, mask, taken):
    net = ipaddress.IPv4Network(f'{cam_ip}/{mask or "255.255.255.0"}', strict=False)
    taken = {str(t) for t in taken} | {str(cam_ip)}
    top = int(net.broadcast_address) - 1
    for n in range(top, max(int(net.network_address), top - 60), -1):
        a = ipaddress.IPv4Address(n)
        if str(a) not in taken:
            return f'{a}/{net.prefixlen}'
    raise ValueError('Nenašla sa voľná dočasná adresa.')


class _Elevated:
    """Náhrada za Popen pri spustení cez UAC (stav procesu nepoznáme)."""
    returncode = None
    stderr = None

    def poll(self):
        return None


def _add_temp_address_windows(cidr, ifname, seconds):
    import ctypes
    ifc = next((i for i in get_interfaces() if i.name == ifname), None)
    if ifc is None:
        raise RuntimeError(f'Sieťová karta {ifname} sa nenašla.')
    ip, prefix = cidr.split('/')
    # DHCP karta prijme ďalšiu pevnú adresu len so zapnutou koexistenciou (Windows 10 2004+)
    script = (f"$i={ifc.index}; $a='{ip}'; "
              f"netsh interface ipv4 set interface $i dhcpstaticipcoexistence=enabled | Out-Null; "
              f"New-NetIPAddress -InterfaceIndex $i -IPAddress $a -PrefixLength {int(prefix)} -ErrorAction Stop | Out-Null; "
              f"Start-Sleep -Seconds {int(seconds)}; "
              f"Remove-NetIPAddress -InterfaceIndex $i -IPAddress $a -Confirm:$false")
    enc = base64.b64encode(script.encode('utf-16-le')).decode()
    rc = ctypes.windll.shell32.ShellExecuteW(
        None, 'runas', 'powershell.exe',
        f'-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -EncodedCommand {enc}', None, 0)
    if rc <= 32:
        raise RuntimeError('Pridanie adresy bolo zrušené.' if rc == 5 else f'Spustenie ako správca zlyhalo (kód {rc}).')
    return _Elevated()


def add_temp_address(cidr, ifname, seconds):
    """Pridá adresu (pkexec / UAC) a po `seconds` ju sám odstráni. Vráti objekt s poll()."""
    if WINDOWS:
        return _add_temp_address_windows(cidr, ifname, seconds)
    if not shutil.which('pkexec'):
        raise RuntimeError('Chýba pkexec. Pridaj adresu ručne:\n  sudo ip addr add %s dev %s' % (cidr, ifname))
    ipbin = shutil.which('ip') or '/usr/sbin/ip'
    script = '"$0" addr add "$1" dev "$2" || exit 1; sleep "$3"; "$0" addr del "$1" dev "$2"'
    return subprocess.Popen(['pkexec', '/bin/sh', '-c', script, ipbin, cidr, ifname, str(int(seconds))],
                            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                            start_new_session=True)


def wait_for_address(proc, ip, limit=120):
    """Čaká, kým sa adresa objaví na karte (používateľ zadáva heslo)."""
    end = time.monotonic() + limit
    while time.monotonic() < end:
        if any(i.ip == ip for i in get_interfaces()):
            return True
        if proc.poll() is not None:
            err = (proc.stderr.read() or b'').decode(errors='replace').strip() if proc.stderr else ''
            if proc.returncode in (126, 127):
                raise RuntimeError('Pridanie adresy bolo zrušené.')
            raise RuntimeError('Adresu sa nepodarilo pridať. ' + err)
        time.sleep(1.5 if WINDOWS else 0.5)
    raise RuntimeError('Adresa sa nepridala (vypršal čas alebo ju systém odmietol).')


# ===================== nastavenia aplikácie =====================

def load_cfg():
    try:
        with open(CFG_PATH, encoding='utf-8') as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def save_cfg(cfg):
    try:
        os.makedirs(os.path.dirname(CFG_PATH), exist_ok=True)
        with open(CFG_PATH, 'w', encoding='utf-8') as f:
            json.dump(cfg, f, ensure_ascii=False, indent=1)
    except OSError:
        pass


# ===================== okno aplikácie =====================

def run_gui():
    import tkinter as tk
    from tkinter import ttk, messagebox

    COLS = (('ip', 'IP adresa', 120), ('reach', 'Dostupná z PC', 150), ('model', 'Model', 170),
            ('name', 'Názov', 120), ('mac', 'MAC', 130), ('fw', 'Firmvér', 150), ('state', 'Stav', 220))

    class App:
        def __init__(self, root):
            self.root = root
            root.title(APP_TITLE)
            root.geometry('1100x620')
            root.minsize(820, 480)
            self.q = queue.Queue()
            self.devices = {}   # iid -> Device
            self.busy = False
            self.cfg = load_cfg()
            self.ifaces = get_interfaces()
            self.gws = default_gateways()
            self._build()
            root.after(100, self._poll)
            if not self.ifaces:
                self.log('Počítač nemá žiadnu aktívnu sieťovú kartu s adresou IPv4.')

        # ---------- rozloženie ----------
        def _build(self):
            top = ttk.Frame(self.root, padding=(10, 10, 10, 4))
            top.pack(fill='x')
            top.columnconfigure(1, weight=1)

            ttk.Label(top, text='Sieťová karta').grid(row=0, column=0, sticky='w', padx=(0, 8), pady=3)
            self.iface_var = tk.StringVar()
            self.iface_cb = ttk.Combobox(top, textvariable=self.iface_var, state='readonly',
                                         values=[i.label() for i in self.ifaces], width=40)
            self.iface_cb.grid(row=0, column=1, sticky='w', pady=3)
            self.iface_cb.bind('<<ComboboxSelected>>', lambda e: self.range_var.set(default_range(self.cur_iface())))

            ttk.Label(top, text='Rozsah IP').grid(row=1, column=0, sticky='w', padx=(0, 8), pady=3)
            rf = ttk.Frame(top)
            rf.grid(row=1, column=1, sticky='we', pady=3)
            self.range_var = tk.StringVar()
            ttk.Entry(rf, textvariable=self.range_var, width=34).pack(side='left')
            ttk.Label(rf, text='napr. 192.168.1.1-254 alebo 192.168.1.0/24', foreground='gray').pack(side='left', padx=8)

            ttk.Label(top, text='Prihlásenie').grid(row=2, column=0, sticky='w', padx=(0, 8), pady=3)
            af = ttk.Frame(top)
            af.grid(row=2, column=1, sticky='w', pady=3)
            self.user_var = tk.StringVar(value=self.cfg.get('user', 'admin'))
            self.pw_var = tk.StringVar()
            ttk.Label(af, text='meno').pack(side='left')
            ttk.Entry(af, textvariable=self.user_var, width=14).pack(side='left', padx=(4, 12))
            ttk.Label(af, text='heslo').pack(side='left')
            ttk.Entry(af, textvariable=self.pw_var, width=18, show='•').pack(side='left', padx=4)
            ttk.Label(af, text='heslo sa nikam neukladá', foreground='gray').pack(side='left', padx=8)

            bf = ttk.Frame(top)
            bf.grid(row=3, column=0, columnspan=2, sticky='we', pady=(6, 0))
            self.sadp_var = tk.BooleanVar(value=self.cfg.get('sadp', True))
            ttk.Checkbutton(bf, variable=self.sadp_var,
                            text='Hľadať aj kamery s inou adresou (SADP, napr. výrobná 192.168.1.64)').pack(side='left')
            self.scan_btn = ttk.Button(bf, text='Hľadať kamery', command=self.start_scan)
            self.scan_btn.pack(side='right')
            self.progress = ttk.Progressbar(bf, mode='indeterminate', length=140)
            self.progress.pack(side='right', padx=8)

            # tabuľka
            mid = ttk.Frame(self.root, padding=(10, 6))
            mid.pack(fill='both', expand=True)
            self.tree = ttk.Treeview(mid, columns=[c[0] for c in COLS], show='headings', selectmode='browse')
            for key, title, w in COLS:
                self.tree.heading(key, text=title)
                self.tree.column(key, width=w, anchor='w', stretch=key in ('model', 'state'))
            sb = ttk.Scrollbar(mid, orient='vertical', command=self.tree.yview)
            self.tree.configure(yscrollcommand=sb.set)
            self.tree.pack(side='left', fill='both', expand=True)
            sb.pack(side='left', fill='y')
            self.tree.tag_configure('other', foreground='#a35c00')
            self.tree.tag_configure('bad', foreground='#b00020')
            self.tree.bind('<Double-1>', lambda e: self.change_ip())
            self.tree.bind('<<TreeviewSelect>>', lambda e: self._update_buttons())

            act = ttk.Frame(self.root, padding=(10, 0))
            act.pack(fill='x')
            self.ip_btn = ttk.Button(act, text='Zmeniť IP adresu…', command=self.change_ip, state='disabled')
            self.ip_btn.pack(side='left')
            self.web_btn = ttk.Button(act, text='Otvoriť v prehliadači', command=self.open_web, state='disabled')
            self.web_btn.pack(side='left', padx=6)
            self.copy_btn = ttk.Button(act, text='Kopírovať adresu RTSP', command=self.copy_rtsp, state='disabled')
            self.copy_btn.pack(side='left')

            lf = ttk.Frame(self.root, padding=(10, 6, 10, 10))
            lf.pack(fill='x')
            self.logw = tk.Text(lf, height=7, wrap='word', state='disabled', relief='flat',
                                background=self.root.cget('background'))
            self.logw.pack(fill='x')

            # predvolená karta: posledná použitá, inak tá s predvolenou bránou
            names = [i.name for i in self.ifaces]
            idx = 0
            if self.cfg.get('iface') in names:
                idx = names.index(self.cfg['iface'])
            else:
                for n, i in enumerate(self.ifaces):
                    if i.name in self.gws:
                        idx = n
                        break
            if self.ifaces:
                self.iface_cb.current(idx)
                saved = self.cfg.get('range', '')
                self.range_var.set(saved if saved and self.cfg.get('iface') == self.ifaces[idx].name
                                   else default_range(self.ifaces[idx]))

        def cur_iface(self):
            i = self.iface_cb.current()
            return self.ifaces[i] if 0 <= i < len(self.ifaces) else None

        def selected(self):
            sel = self.tree.selection()
            return self.devices.get(sel[0]) if sel else None

        def _update_buttons(self):
            st = 'normal' if self.selected() and not self.busy else 'disabled'
            for b in (self.ip_btn, self.web_btn, self.copy_btn):
                b.configure(state=st)

        def log(self, text):
            self.logw.configure(state='normal')
            self.logw.insert('end', time.strftime('%H:%M:%S  ') + text + '\n')
            self.logw.see('end')
            self.logw.configure(state='disabled')

        def set_busy(self, busy):
            self.busy = busy
            self.scan_btn.configure(state='disabled' if busy else 'normal')
            if busy:
                self.progress.start(12)
            else:
                self.progress.stop()
            self._update_buttons()

        # ---------- fronta z vlákien ----------
        def _poll(self):
            try:
                while True:
                    kind, val = self.q.get_nowait()
                    if kind == 'log':
                        self.log(val)
                    elif kind == 'device':
                        self.add_device(val)
                    elif kind == 'done':
                        self.set_busy(False)
                    elif kind == 'call':
                        val()
            except queue.Empty:
                pass
            self.root.after(100, self._poll)

        def qlog(self, text):
            self.q.put(('log', text))

        # ---------- zoznam zariadení ----------
        def add_device(self, d):
            for iid, old in self.devices.items():
                if (d.mac and old.mac == d.mac) or (not d.mac or not old.mac) and old.ip == d.ip:
                    old.merge(d)
                    self._refresh_row(iid)
                    return
            iid = f'd{len(self.devices)}'
            self.devices[iid] = d
            self.tree.insert('', 'end', iid=iid)
            self._refresh_row(iid)
            self._refresh_dupes()

        def _refresh_dupes(self):
            for iid in self.devices:
                self._refresh_row(iid)

        def _refresh_row(self, iid):
            d = self.devices[iid]
            ifc = iface_for_ip(d.ip, self.ifaces)
            reach = f'áno ({ifc.name})' if ifc else 'nie – iná sieť'
            dupes = sum(1 for o in self.devices.values() if o.ip == d.ip)
            state = []
            tag = '' if ifc else 'other'
            if d.activated is False:
                state.append('neaktivovaná – nastav heslo')
                tag = 'bad'
            if dupes > 1:
                state.append(f'rovnakú IP má {dupes}× zariadení!')
                tag = 'bad'
            if d.auth is True:
                state.append('prihlásenie OK')
            elif d.auth is False:
                state.append('nesprávne heslo')
            if not state:
                state.append('nájdená (' + ', '.join(sorted(d.sources)) + ')')
            try:
                mask = f' /{ipaddress.IPv4Network("0.0.0.0/" + d.mask).prefixlen}' if d.mask else ''
            except ValueError:
                mask = ''
            self.tree.item(iid, values=(d.ip + mask, reach, d.model, d.name, d.mac, d.fw, '; '.join(state)),
                           tags=(tag,) if tag else ())

        # ---------- hľadanie ----------
        def start_scan(self):
            if self.busy:
                return
            try:
                hosts = parse_range(self.range_var.get())
            except ValueError as e:
                messagebox.showerror(APP_TITLE, f'Rozsah adries nie je platný.\n{e}')
                return
            self.ifaces = get_interfaces()
            self.gws = default_gateways()
            ifc = self.cur_iface()
            self.cfg.update(user=self.user_var.get().strip(), range=self.range_var.get().strip(),
                            iface=ifc.name if ifc else '', sadp=self.sadp_var.get())
            save_cfg(self.cfg)
            self.devices.clear()
            self.tree.delete(*self.tree.get_children())
            self.set_busy(True)
            self.log(f'Hľadám kamery: {len(hosts)} adries' + (' + SADP na všetkých kartách' if self.sadp_var.get() else '') + '…')
            threading.Thread(target=self._scan_worker, daemon=True,
                             args=(hosts, self.sadp_var.get(), self.user_var.get().strip(), self.pw_var.get())).start()

        def _scan_worker(self, hosts, use_sadp, user, pw):
            n = 0
            try:
                if use_sadp:
                    found = sadp_discover(self.ifaces, log=self.qlog)
                    for d in found:
                        self.q.put(('device', d))
                    self.qlog(f'SADP: {len({d.mac or d.ip for d in found})} zariadení.')
                with ThreadPoolExecutor(max_workers=96) as ex:
                    futs = [ex.submit(probe_host, ip, user, pw) for ip in hosts]
                    for f in as_completed(futs):
                        try:
                            d = f.result()
                        except Exception:
                            d = None
                        if d:
                            n += 1
                            self.q.put(('device', d))
                self.qlog(f'Sken rozsahu: {n} zariadení s rozhraním ISAPI.')
            except Exception as e:
                self.qlog(f'Chyba pri hľadaní: {e}')
            finally:
                self.q.put(('call', self._scan_finished))

        def _scan_finished(self):
            self.set_busy(False)
            if not self.devices:
                self.log('Nenašla sa žiadna kamera. Skontroluj kábel, rozsah a firewall (UDP 37020)'
                         + (' – pri prvom spustení na Windows povoľ aplikácii prístup do siete.' if WINDOWS else '.'))
            elif any(d.activated is False for d in self.devices.values()):
                self.log('Neaktivovanú kameru otvor v prehliadači a nastav jej heslo (aktivácia), potom jej zmeň IP.')

        # ---------- dostupnosť kamery z PC ----------
        def reach_plan(self, d):
            """None = kamera je dostupná; inak (dočasná adresa, karta)."""
            if iface_for_ip(d.ip, self.ifaces) or port_open(d.ip, d.http_port, 0.5):
                return None
            ifname = d.iface or (self.cur_iface().name if self.cur_iface() else '')
            if not ifname:
                raise ValueError('Neviem, na ktorej sieťovej karte je kamera.')
            taken = [o.ip for o in self.devices.values()]
            return pick_temp_ip(d.ip, d.mask, taken), ifname

        def ensure_reach(self, d, plan, seconds):
            """Vo vlákne: pridá dočasnú adresu a počká, kým je kamera dostupná."""
            if plan:
                cidr, ifname = plan
                self.qlog(f'Pridávam počítaču dočasnú adresu {cidr} na karte {ifname} na {seconds // 60} min. Systém si vypýta súhlas správcu…')
                proc = add_temp_address(cidr, ifname, seconds)
                wait_for_address(proc, cidr.split('/')[0])
                self.qlog('Dočasná adresa je pridaná.')
            end = time.monotonic() + 15
            while time.monotonic() < end:
                if port_open(d.ip, d.http_port, 1):
                    return
                time.sleep(0.5)
            raise RuntimeError(f'Kamera {d.ip} neodpovedá na porte {d.http_port}.')

        def _plan_text(self, plan):
            if not plan:
                return ''
            return (f'\n\nKamera je v inej sieti ako počítač. Na chvíľu pridám počítaču adresu {plan[0]} '
                    f'na karte {plan[1]} (systém si vypýta ' + ('súhlas správcu' if WINDOWS else 'heslo správcu') + '). Adresa sa sama odstráni.')

        # ---------- prehliadač, RTSP ----------
        def open_web(self):
            d = self.selected()
            if not d:
                return
            url = f'http://{d.ip}' + (f':{d.http_port}' if d.http_port != 80 else '') + '/'
            try:
                plan = self.reach_plan(d)
            except ValueError as e:
                messagebox.showerror(APP_TITLE, str(e))
                return
            if not plan:
                webbrowser.open(url)
                return
            if not messagebox.askyesno(APP_TITLE, f'Otvoriť {url}?' + self._plan_text(plan).replace('na chvíľu', 'na 15 minút')):
                return
            self.set_busy(True)

            def work():
                try:
                    self.ensure_reach(d, plan, 900)
                    self.q.put(('call', lambda: webbrowser.open(url)))
                except Exception as e:
                    self.qlog(f'Chyba: {e}')
                finally:
                    self.q.put(('done', None))
            threading.Thread(target=work, daemon=True).start()

        def copy_rtsp(self):
            d = self.selected()
            if not d:
                return
            user = self.user_var.get().strip() or 'admin'
            text = f'rtsp://{user}:HESLO@{d.ip}:554/Streaming/Channels/101'
            self.root.clipboard_clear()
            self.root.clipboard_append(text)
            self.log(f'Skopírované: {text}  (102 = vedľajší stream)')

        # ---------- zmena IP ----------
        def change_ip(self):
            d = self.selected()
            if not d or self.busy:
                return
            if d.activated is False:
                messagebox.showwarning(APP_TITLE, 'Kamera nie je aktivovaná. Najprv ju otvor v prehliadači a nastav jej heslo.')
                return
            if not self.pw_var.get():
                messagebox.showwarning(APP_TITLE, 'Zadaj meno a heslo kamery.')
                return
            IpDialog(self, d)

        def run_change(self, d, dhcp, ip, mask, gw, dns, plan):
            self.set_busy(True)
            user, pw = self.user_var.get().strip(), self.pw_var.get()

            def work():
                try:
                    self.ensure_reach(d, plan, 300)
                    cli = Isapi(d.ip, d.http_port, user, pw, timeout=6)
                    st, data = cli.request('GET', IP_PATH)
                    if st != 200:
                        raise RuntimeError(f'Kamera nevrátila nastavenie siete (HTTP {st}).')
                    body = apply_ip_settings(data, dhcp, ip, mask, gw, dns)
                    self.qlog(f'Posielam kamere {d.ip} nové nastavenie: ' + ('DHCP' if dhcp else f'{ip} / {mask}, brána {gw or "-"}'))
                    try:
                        st, data = cli.request('PUT', IP_PATH, body)
                        code, desc = response_status(data)
                    except (OSError, http.client.HTTPException):
                        st, code, desc = None, None, ''
                        self.qlog('Kamera neodpovedala – pravdepodobne už prešla na novú adresu.')
                    if st is not None and (st >= 400 or code not in (None, '1', '7')):
                        raise RuntimeError(f'Kamera zmenu odmietla (HTTP {st}, {desc or code}).')
                    self.qlog('Nastavenie je uložené.')
                    if code == '7':
                        self.q.put(('call', lambda: self._ask_reboot(cli)))
                    self.q.put(('call', lambda: self.root.after(8000, self.start_scan)))
                    self.qlog('Za 8 sekúnd hľadám kamery znova.')
                except AuthError as e:
                    self.qlog(f'Prihlásenie zlyhalo: {e}')
                except Exception as e:
                    self.qlog(f'Chyba: {e}')
                finally:
                    self.q.put(('done', None))
            threading.Thread(target=work, daemon=True).start()

        def _ask_reboot(self, cli):
            if not messagebox.askyesno(APP_TITLE, 'Kamera potrebuje na zmenu adresy reštart. Reštartovať ju teraz?'):
                return

            def work():
                try:
                    cli.request('PUT', '/ISAPI/System/reboot')
                    self.qlog('Kamera sa reštartuje (asi 1 minúta).')
                except Exception as e:
                    self.qlog(f'Reštart zlyhal: {e}')
            threading.Thread(target=work, daemon=True).start()

    class IpDialog:
        def __init__(self, app, d):
            self.app, self.d = app, d
            w = self.w = tk.Toplevel(app.root)
            w.title(f'Zmena IP – {d.model or d.ip}')
            w.transient(app.root)
            w.resizable(False, False)
            f = ttk.Frame(w, padding=14)
            f.pack(fill='both')

            ifc = app.cur_iface()
            in_pc_net = iface_for_ip(d.ip, app.ifaces)
            # návrh: ak je kamera v inej sieti, ponúkni adresu v sieti PC s rovnakým posledným číslom
            if in_pc_net or not ifc:
                sug_ip, sug_mask, sug_gw = d.ip, d.mask or '255.255.255.0', d.gw
            else:
                net = ifc.net.network
                last = int(d.ip.rsplit('.', 1)[1])
                cand = ipaddress.IPv4Address(int(net.network_address) + last) if 0 < last < net.num_addresses - 1 else None
                sug_ip = str(cand) if cand and cand != ifc.net.ip else ''
                sug_mask, sug_gw = str(net.netmask), app.gws.get(ifc.name, '')

            ttk.Label(f, text=f'Teraz: {d.ip}' + (f' / {d.mask}' if d.mask else '') + (f', brána {d.gw}' if d.gw else '')
                      + (f'\nMAC {d.mac}' if d.mac else ''), foreground='gray').grid(row=0, column=0, columnspan=2, sticky='w', pady=(0, 10))

            self.dhcp = tk.BooleanVar(value=False)
            ttk.Radiobutton(f, text='Pevná adresa', variable=self.dhcp, value=False, command=self._toggle).grid(row=1, column=0, sticky='w')
            ttk.Radiobutton(f, text='Automaticky (DHCP)', variable=self.dhcp, value=True, command=self._toggle).grid(row=1, column=1, sticky='w')

            self.vars = {}
            self.entries = []
            for r, (key, label, val) in enumerate((('ip', 'IP adresa', sug_ip), ('mask', 'Maska', sug_mask),
                                                    ('gw', 'Brána', sug_gw), ('dns', 'DNS', sug_gw or '8.8.8.8')), start=2):
                ttk.Label(f, text=label).grid(row=r, column=0, sticky='w', pady=3, padx=(0, 10))
                v = tk.StringVar(value=val)
                e = ttk.Entry(f, textvariable=v, width=22)
                e.grid(row=r, column=1, sticky='w', pady=3)
                self.vars[key] = v
                self.entries.append(e)
            if ifc and not in_pc_net:
                ttk.Label(f, text=f'Počítač je v sieti {ifc.net.network} – adresa navrhnutá do nej.',
                          foreground='gray').grid(row=6, column=0, columnspan=2, sticky='w', pady=(6, 0))
            ttk.Label(f, text='Ak kameru používa Frigate alebo NVR, uprav tam potom adresu.',
                      foreground='gray').grid(row=7, column=0, columnspan=2, sticky='w', pady=(2, 10))

            bf = ttk.Frame(f)
            bf.grid(row=8, column=0, columnspan=2, sticky='e')
            ttk.Button(bf, text='Zrušiť', command=w.destroy).pack(side='right')
            ttk.Button(bf, text='Nastaviť', command=self.ok).pack(side='right', padx=6)
            self.entries[0].focus_set()
            w.bind('<Return>', lambda e: self.ok())
            w.bind('<Escape>', lambda e: w.destroy())
            try:
                w.wait_visibility()
                w.grab_set()
            except tk.TclError:
                pass

        def _toggle(self):
            for e in self.entries:
                e.configure(state='disabled' if self.dhcp.get() else 'normal')

        def ok(self):
            d, app = self.d, self.app
            dhcp = self.dhcp.get()
            ip, mask, gw, dns = (self.vars[k].get().strip() for k in ('ip', 'mask', 'gw', 'dns'))
            if not dhcp:
                try:
                    ipaddress.IPv4Address(ip)
                    net = ipaddress.IPv4Network(f'{ip}/{mask}', strict=False)
                    for x in (gw, dns):
                        if x:
                            ipaddress.IPv4Address(x)
                except ValueError:
                    messagebox.showerror(APP_TITLE, 'Adresa, maska, brána alebo DNS nie je platná.', parent=self.w)
                    return
                if ipaddress.IPv4Address(ip) in (net.network_address, net.broadcast_address):
                    messagebox.showerror(APP_TITLE, 'Táto adresa je adresou siete alebo broadcastu.', parent=self.w)
                    return
                if gw and ipaddress.IPv4Address(gw) not in net:
                    messagebox.showerror(APP_TITLE, f'Brána {gw} nie je v sieti {net}.', parent=self.w)
                    return
                if ip != d.ip and (any(o.ip == ip for o in app.devices.values()) or address_in_use(ip)):
                    messagebox.showerror(APP_TITLE, f'Adresu {ip} už v sieti niekto používa.', parent=self.w)
                    return
                if not iface_for_ip(ip, app.ifaces) and not messagebox.askyesno(
                        APP_TITLE, f'Adresa {ip} nie je v sieti počítača, kamera potom nebude z PC priamo dostupná. Pokračovať?', parent=self.w):
                    return
            try:
                plan = app.reach_plan(d)
            except ValueError as e:
                messagebox.showerror(APP_TITLE, str(e), parent=self.w)
                return
            dup = sum(1 for o in app.devices.values() if o.ip == d.ip) > 1
            msg = f'Kamera {d.ip} ' + ('si bude adresu brať z DHCP.' if dhcp else f'dostane adresu {ip} / {mask}.')
            if dup:
                msg += f'\n\nPOZOR: adresu {d.ip} má viac zariadení. Zmena môže trafiť inú kameru – zapoj kamery po jednej.'
            msg += app._plan_text(plan)
            if not messagebox.askyesno(APP_TITLE, msg + '\n\nPokračovať?', parent=self.w):
                return
            self.w.destroy()
            app.run_change(d, dhcp, ip, mask, gw, dns, plan)

    root = tk.Tk()
    try:
        ttk.Style(root).theme_use('vista' if WINDOWS else 'clam')
    except tk.TclError:
        pass
    App(root)
    root.mainloop()


if __name__ == '__main__':
    try:
        run_gui()
    except ImportError:
        print('Chýba Tkinter. Nainštaluj ho:  sudo apt install python3-tk')
        raise SystemExit(1)
