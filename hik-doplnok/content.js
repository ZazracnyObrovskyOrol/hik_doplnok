// Nastavenie kamier Hikvision / HiLook cez ISAPI – bez pluginu.
// Beží na stránke kamery a používa prihlásenie z pôvodného rozhrania.
(() => {
  'use strict';
  if (window.__hikTool) return;
  window.__hikTool = true;

  // Pri testovaní sa dá zapnúť režim, v ktorom sa nič neukladá do kamery.
  const DRY_RUN = !!window.__HIK_DRY_RUN;
  const NS = 'http://www.hikvision.com/ver20/XMLSchema';
  const W = 704, H = 576; // normalizované súradnice Hikvision, os Y ide zdola

  // ---------- ISAPI ----------
  function sessionTag() {
    try {
      const port = location.port || (location.protocol === 'https:' ? '443' : '80');
      return localStorage.getItem('jumpTagInfo/' + location.hostname + ':' + port);
    } catch { return null; }
  }
  function headers(extra) {
    const h = Object.assign({ 'X-Requested-With': 'XMLHttpRequest' }, extra || {});
    const tag = sessionTag();
    if (tag) h.SessionTag = tag;
    return h;
  }
  // Vo Firefoxe ide fetch obsahového skriptu s oprávneniami doplnku. content.fetch pošle požiadavku
  // ako samotná stránka kamery (rovnaký pôvod, rovnaké cookies). Chrome to robí sám.
  const IS_FF = typeof content === 'object' && content !== null && typeof content.fetch === 'function' && typeof cloneInto === 'function';
  async function pfetch(url, opts) {
    opts = opts || {};
    if (!IS_FF) return fetch(url, opts);
    let body = opts.body;
    if (body instanceof Blob) body = await body.arrayBuffer();
    const o = { method: opts.method || 'GET', credentials: opts.credentials || 'include', headers: opts.headers || {} };
    if (body !== undefined) o.body = body;
    return content.fetch(url, cloneInto(o, content));
  }
  // Adresa pre <img> a stiahnutie súboru. Firefox stránke nedovolí načítať blob: adresu doplnku, preto data:.
  function blobUrl(blob) {
    if (!IS_FF) return Promise.resolve(URL.createObjectURL(blob));
    return new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => rej(fr.error); fr.readAsDataURL(blob); });
  }
  const revokeUrl = (u) => { if (u && u.startsWith('blob:')) URL.revokeObjectURL(u); };
  class ApiError extends Error {
    constructor(status, detail) { super(detail || ('HTTP ' + status)); this.status = status; }
  }
  function statusDetail(text) {
    const m = (re) => (text.match(re) || [])[1];
    return [m(/<statusString>([^<]*)/), m(/<subStatusCode>([^<]*)/), m(/<description>([^<]*)/)].filter(Boolean).join(' – ');
  }
  async function apiGet(path) {
    const r = await pfetch(path, { credentials: 'include', headers: headers({ Accept: 'application/xml, */*' }) });
    const t = await r.text();
    if (!r.ok) throw new ApiError(r.status, statusDetail(t) || ('HTTP ' + r.status));
    return new DOMParser().parseFromString(t, 'application/xml');
  }
  async function apiPut(path, doc) {
    const body = new XMLSerializer().serializeToString(doc);
    if (DRY_RUN) {
      console.info('[hik-doplnok] SKÚŠKA – neuložené:', path, body);
      return 'SKÚŠKA (neuložené)';
    }
    const r = await pfetch(path, {
      method: 'PUT', credentials: 'include',
      headers: headers({ 'Content-Type': 'application/xml; charset=UTF-8' }), body,
    });
    const t = await r.text();
    if (!r.ok || /<statusCode>(?![17]<)/.test(t)) throw new ApiError(r.status, statusDetail(t) || ('HTTP ' + r.status));
    return statusDetail(t) || 'OK';
  }
  async function tryGet(path) { try { return await apiGet(path); } catch { return null; } }

  // ---------- XML pomôcky ----------
  const kids = (el, tag) => el ? [...el.children].filter(c => c.localName === tag) : [];
  const kid = (el, tag) => kids(el, tag)[0] || null;
  const find = (el, tag) => el ? (el.getElementsByTagName(tag)[0] || null) : null;
  const txt = (el, tag, d = '') => { const e = tag ? kid(el, tag) : el; return e ? e.textContent.trim() : d; };
  function setTxt(parent, tag, value) {
    let e = kid(parent, tag);
    if (!e) { e = parent.ownerDocument.createElementNS(parent.namespaceURI || NS, tag); parent.appendChild(e); }
    e.textContent = String(value);
    return e;
  }
  function mk(parent, tag, value) {
    const e = parent.ownerDocument.createElementNS(parent.namespaceURI || NS, tag);
    if (value !== undefined) e.textContent = String(value);
    parent.appendChild(e);
    return e;
  }
  const opts = (el) => el && el.getAttribute('opt') ? el.getAttribute('opt').split(',') : null;

  // ---------- UI pomôcky ----------
  function h(tag, attrs, ...children) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'class') e.className = v;
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) if (c != null && c !== false) e.append(c instanceof Node ? c : String(c));
    return e;
  }
  const SVGNS = 'http://www.w3.org/2000/svg';
  function s(tag, attrs) {
    const e = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v);
    return e;
  }
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  const LABELS = {
    ImageFlip: 'Zrkadlenie', WDR: 'WDR (široký dynamický rozsah)', BLC: 'Kompenzácia protisvetla (BLC)', HLC: 'Potlačenie silného svetla (HLC)',
    IrcutFilter: 'Deň / noc', WhiteBalance: 'Vyváženie bielej', Exposure: 'Expozícia', Sharpness: 'Ostrosť', Shutter: 'Uzávierka',
    powerLineFrequency: 'Frekvencia siete', Color: 'Farby', NoiseReduce: 'Potlačenie šumu', SupplementLight: 'Prisvietenie',
    CaptureMode: 'Režim snímania', corridor: 'Chodbový režim', OverexposeSuppress: 'Potlačenie preexponovania',
    GeneralMode: 'Bežný režim', AdvancedMode: 'Pokročilý režim', EventIntelligenceModeCfg: 'Inteligentné prisvietenie',
    enabled: 'Zapnuté', mode: 'Režim', ImageFlipStyle: 'Spôsob', WDRLevel: 'Úroveň', BLCMode: 'Oblasť', HLCLevel: 'Úroveň',
    IrcutFilterType: 'Prepínanie', nightToDayFilterLevel: 'Citlivosť prepnutia', nightToDayFilterTime: 'Oneskorenie (s)',
    WhiteBalanceStyle: 'Režim', WhiteBalanceRed: 'Červená', WhiteBalanceBlue: 'Modrá', ExposureType: 'Typ',
    SharpnessLevel: 'Ostrosť', ShutterLevel: 'Rýchlosť uzávierky', powerLineFrequencyMode: 'Frekvencia',
    brightnessLevel: 'Jas', contrastLevel: 'Kontrast', saturationLevel: 'Sýtosť', generalLevel: 'Úroveň',
    FrameNoiseReduceLevel: 'Priestorové (2D)', InterFrameNoiseReduceLevel: 'Časové (3D)',
    supplementLightMode: 'Režim prisvietenia', mixedLightBrightnessRegulatMode: 'Regulácia jasu', brightnessRegulatMode: 'Regulácia jasu',
    whiteLightBrightness: 'Jas bieleho svetla', irLightBrightness: 'Jas IR', Type: 'Typ', DistanceLevel: 'Úroveň',
  };
  const OPT_LABELS = {
    true: 'áno', false: 'nie', close: 'vypnuté', open: 'zapnuté', auto: 'automaticky', day: 'deň', night: 'noc', schedule: 'podľa času',
    manual: 'ručne', general: 'bežné', advanced: 'pokročilé', LEFTRIGHT: 'vľavo ↔ vpravo', UPDOWN: 'hore ↕ dole', CENTER: 'stred',
    CLOSE: 'vypnuté', UP: 'hore', DOWN: 'dole', LEFT: 'vľavo', RIGHT: 'vpravo', irLight: 'IR', colorVuWhiteLight: 'biele svetlo',
    eventIntelligence: 'inteligentné (pri udalosti)', locked: 'zamknuté', auto1: 'automaticky', auto2: 'automaticky 2',
    daylightLamp: 'denné svetlo', incandescentlight: 'žiarovka', warmlight: 'teplé svetlo', naturallight: 'prirodzené svetlo',
    customize: 'vlastná', alignRight: 'zarovnať vpravo', alignLeft: 'zarovnať vľavo', adaptive: 'automatická',
    allLeft: 'všetko vľavo', allRight: 'všetko vpravo',
    human: 'človek', vehicle: 'vozidlo', '12hour': '12-hodinový', '24hour': '24-hodinový', AUTO: 'automaticky', MANUAL: 'ručne',
  };
  const lbl = (k) => LABELS[k] || k;
  const optLbl = (v) => OPT_LABELS[v] || v;

  function select(options, value, onChange) {
    return h('select', { onchange: (e) => onChange(e.target.value) },
      options.map(o => h('option', { value: o, selected: o === value }, optLbl(o))));
  }
  function slider(min, max, step, value, onChange) {
    const out = h('output', {}, value);
    const inp = h('input', { type: 'range', min, max, step: step || 1, value,
      oninput: (e) => { out.textContent = e.target.value; onChange(Number(e.target.value)); } });
    return h('div', { class: 'slider' }, inp, out);
  }
  function check(value, onChange, label) {
    return h('label', { class: 'check' },
      h('input', { type: 'checkbox', checked: value, onchange: (e) => onChange(e.target.checked) }), label);
  }
  const row = (label, control) => h('div', { class: 'row' }, h('span', { class: 'lab' }, label), control);


  // ---------- ikony (vlastné SVG, jednotná hrúbka čiary) ----------
  const ICONS = {
    motion: 'M12 12m-1.5 0a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0 -3 0M8.2 8.2a5.4 5.4 0 0 0 0 7.6M15.8 8.2a5.4 5.4 0 0 1 0 7.6M5.3 5.3a9.5 9.5 0 0 0 0 13.4M18.7 5.3a9.5 9.5 0 0 1 0 13.4',
    masks: 'M3 5h18v14H3zM7 9h6v6H7z',
    roi: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5M9 9h6v6H9z',
    osd: 'M5 6h14M12 6v12M9 18h6',
    image: 'M12 12m-3.5 0a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0 -7 0M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4',
    events: 'M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0',
    notify: 'M3 6h18v12H3zM3 7l9 6.5L21 7',
    streams: 'M3 6.5h12.5v11H3zM15.5 10.5L21 7.5v9l-5.5-3',
    network: 'M9 3h6v5H9zM12 8v4.5M5 12.5h14M5 12.5v3.5M19 12.5v3.5M2.5 16h5v5h-5zM16.5 16h5v5h-5z',
    time: 'M12 12m-8.5 0a8.5 8.5 0 1 0 17 0a8.5 8.5 0 1 0 -17 0M12 7.5V12l3 2',
    users: 'M9 8.5m-3.2 0a3.2 3.2 0 1 0 6.4 0a3.2 3.2 0 1 0 -6.4 0M3 20a6 6 0 0 1 12 0M15.5 5.5a3.2 3.2 0 0 1 0 6.2M17.5 14.5a6 6 0 0 1 3.5 5.5',
    storage: 'M8 3h8.5L20 6.5V21H8zM11 6.5v3M14 6.5v3M17 7.5v2M4 8v11',
    system: 'M4 6h9M17 6h3M15 4v4M4 12h3M11 12h9M9 10v4M4 18h11M19 18h1M17 16v4',
    tool: 'M4 6h9M17 6h3M15 4v4M4 12h3M11 12h9M9 10v4M4 18h11M19 18h1M17 16v4',
    live: 'M2.5 12h4l2.5-6.5 4.5 13 2.5-6.5h5.5',
    log: 'M6 3h9l4 4v14H6zM15 3v4h4M9 11h7M9 14.5h7M9 18h4',
    audio: 'M9.5 3.5h5v9a2.5 2.5 0 0 1-5 0zM5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3M8.5 21h7',
    status: 'M4 20h16M6.5 20v-6M11 20V8M15.5 20v-9M20 20V5',
    security: 'M12 3l7 3v5.5c0 4.3-3 8-7 9.5c-4-1.5-7-5.2-7-9.5V6zM9.2 12l2 2 3.8-4',
    close: 'M6 6l12 12M18 6L6 18',
    back: 'M14 5l-7 7 7 7',
  };
  function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('class', 'ic'); svg.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', ICONS[name] || '');
    svg.append(p); return svg;
  }

  // ---------- stav ----------
  const state = {
    open: false, info: null, tab: 'motion', live: true,
    snapUrl: null, snapPath: null, snapTimer: null,
  };
  let root, shadow, els = {};
  let current = null; // aktívna záložka { render(panel), overlay(svg), save(), dirty }

  // ---------- kostra UI ----------
  function build() {
    root = h('div', { id: 'hik-doplnok-root' });
    shadow = root.attachShadow({ mode: 'open' });
    shadow.append(h('style', {}, CSS));
    els.fab = h('button', { class: 'fab', title: 'Alt+K', onclick: toggle }, icon('tool'), h('span', {}, 'Nástroj kamery'));
    els.panel = h('div', { class: 'app', hidden: true });
    shadow.append(els.fab, els.panel);
    document.documentElement.append(root);
  }

  function layout() {
    els.panel.replaceChildren();
    const groups = [
      ['Obraz a detekcia', [['motion', 'Pohyb'], ['masks', 'Masky'], ['roi', 'ROI'], ['osd', 'Text a čas'], ['image', 'Obraz']]],
      ['Udalosti', [['live', 'Živé udalosti'], ['events', 'Udalosti'], ['notify', 'E-mail a FTP'], ['log', 'Denník']]],
      ['Záznam', [['streams', 'Streamy'], ['audio', 'Zvuk'], ['storage', 'Nahrávanie']]],
      ['Zariadenie', [['status', 'Stav'], ['network', 'Sieť'], ['security', 'Bezpečnosť'], ['time', 'Čas'], ['users', 'Používatelia'], ['system', 'Údržba']]],
    ];
    els.title = h('div', { class: 'title' }, 'Načítavam kameru…');
    els.status = h('div', { class: 'status' });
    const top = h('header', {},
      els.title,
      h('div', { class: 'spacer' }),
      check(state.live, (v) => { state.live = v; v ? startSnap() : stopSnap(); }, 'Živý obraz'),
      h('button', { class: 'ghost withic', onclick: toggle }, icon('back'), h('span', {}, 'Pôvodné rozhranie')));
    els.nav = h('nav', { 'aria-label': 'Nastavenia kamery' }, groups.map(([g, tabs]) => h('div', { class: 'navgroup', role: 'group', 'aria-label': g }, h('p', {}, g),
      tabs.map(([id, name]) => h('button', { 'data-tab': id, class: id === state.tab ? 'on' : '', 'aria-current': id === state.tab ? 'page' : null, onclick: () => switchTab(id) }, icon(id), h('span', {}, name))))));
    els.img = h('img', { alt: '' });
    els.img.addEventListener('load', () => fitStage());
    els.svg = s('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none' });
    els.stage = h('div', { class: 'stage' }, els.img, els.svg);
    els.stageWrap = h('div', { class: 'stagewrap' }, els.stage);
    els.custom = h('div', { class: 'maincustom', hidden: true });
    els.hint = h('div', { class: 'hint' });
    els.side = h('aside', {});
    els.saveBtn = h('button', { class: 'primary', onclick: save }, 'Uložiť do kamery');
    els.resetBtn = h('button', { class: 'ghost', onclick: () => switchTab(state.tab, true) }, 'Zahodiť zmeny');
    const foot = h('footer', {}, els.status, h('div', { class: 'spacer' }), els.resetBtn, els.saveBtn);
    els.body = h('div', { class: 'body' }, els.nav, h('main', {}, els.stageWrap, els.custom, els.hint), els.side);
    els.panel.append(top, els.body, foot);
    new ResizeObserver(fitStage).observe(els.stageWrap);
  }

  function fitStage() {
    const wrap = els.stageWrap.getBoundingClientRect();
    const ar = (els.img.naturalWidth && els.img.naturalHeight) ? els.img.naturalWidth / els.img.naturalHeight : 16 / 9;
    let w = wrap.width, hh = w / ar;
    if (hh > wrap.height) { hh = wrap.height; w = hh * ar; }
    els.stage.style.width = w + 'px';
    els.stage.style.height = hh + 'px';
  }

  function setStatus(msg, kind) {
    els.status.textContent = msg || '';
    els.status.className = 'status ' + (kind || '');
  }
  function markDirty() {
    if (current) current.dirty = true;
    const on = els.nav.querySelector('button.on'); if (on) on.classList.add('dirty');
    els.saveBtn.disabled = false;
    setStatus('Neuložené zmeny', 'warn');
  }

  async function toggle() {
    state.open = !state.open;
    try { localStorage.setItem('hikDoplnok.open', state.open ? '1' : '0'); } catch {}
    els.panel.hidden = !state.open;
    els.fab.replaceChildren(icon(state.open ? 'close' : 'tool'), h('span', {}, state.open ? 'Zavrieť nástroj' : 'Nástroj kamery'));
    els.fab.classList.toggle('inapp', state.open);
    if (state.open) {
      if (!els.title) layout();
      if (!state.info) await loadInfo();
      if (state.info) { if (!current) switchTab(state.tab); else if (current.start) current.start(); startSnap(); }
    } else { stopSnap(); if (current && current.stop) current.stop(); }
  }

  async function loadInfo() {
    try {
      const d = await apiGet('/ISAPI/System/deviceInfo');
      state.info = { name: txt(d.documentElement, 'deviceName'), model: txt(d.documentElement, 'model'), fw: txt(d.documentElement, 'firmwareVersion') + ' ' + txt(d.documentElement, 'firmwareReleasedDate') };
      els.title.replaceChildren(h('b', {}, state.info.name), h('span', {}, state.info.model), h('span', {}, location.hostname), h('span', {}, 'firmvér ' + state.info.fw));
      setStatus(DRY_RUN ? 'Režim skúšky: nič sa neuloží do kamery' : '', DRY_RUN ? 'warn' : '');
    } catch (e) {
      els.title.textContent = 'Kamera neodpovedá';
      setStatus(e.status === 401 ? 'Najprv sa prihlás v pôvodnom rozhraní kamery, potom nástroj otvor znova.' : 'Chyba: ' + e.message, 'err');
      state.info = null;
    }
  }

  // ---------- živý obraz zo záberov ----------
  async function snapOnce() {
    const paths = state.snapPath ? [state.snapPath] : ['/ISAPI/Streaming/channels/102/picture', '/ISAPI/Streaming/channels/101/picture'];
    for (const p of paths) {
      try {
        const r = await pfetch(p, { credentials: 'include', headers: headers() });
        if (!r.ok || !(r.headers.get('content-type') || '').includes('image')) continue;
        const url = await blobUrl(await r.blob());
        const old = state.snapUrl; state.snapUrl = url; state.snapPath = p;
        els.img.src = url;
        if (old) setTimeout(() => revokeUrl(old), 2000);
        return true;
      } catch {}
    }
    return false;
  }
  function startSnap() {
    stopSnap();
    const loop = async () => {
      if (!state.open) return;
      if (!els.stageWrap.hidden) await snapOnce();
      if (state.live && state.open) state.snapTimer = setTimeout(loop, 1000);
    };
    loop();
  }
  function stopSnap() { clearTimeout(state.snapTimer); state.snapTimer = null; }

  // ---------- záložky ----------
  async function switchTab(id, force) {
    if (current && current.dirty && !force && id !== state.tab && !confirm('Máš neuložené zmeny. Zahodiť ich?')) return;
    if (current && current.dirty && force && id === state.tab && !confirm('Zahodiť neuložené zmeny?')) return;
    state.tab = id;
    els.nav.querySelectorAll('.dirty').forEach(b => b.classList.remove('dirty'));
    els.nav.querySelectorAll('button').forEach(b => { const on = b.dataset.tab === id; b.classList.toggle('on', on); on ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'); });
    els.side.replaceChildren(h('p', { class: 'muted' }, 'Načítavam…'));
    els.svg.replaceChildren(); els.hint.textContent = '';
    els.saveBtn.disabled = true;
    setStatus(DRY_RUN ? 'Režim skúšky: nič sa neuloží do kamery' : '', DRY_RUN ? 'warn' : '');
    if (current && current.stop) current.stop();
    const T = { live: LiveTab, status: StatusTab, log: LogTab, security: SecurityTab, audio: AudioTab, motion: MotionTab, events: EventsTab, notify: NotifyTab, masks: MaskTab, roi: RoiTab, osd: OsdTab, image: ImageTab, streams: StreamsTab, network: NetworkTab, time: TimeTab, users: UsersTab, storage: StorageTab, system: SystemTab }[id];
    const tab = new T();
    current = tab;
    const custom = typeof tab.main === 'function';
    els.stageWrap.hidden = custom; els.custom.hidden = !custom; els.custom.replaceChildren();
    // záložky bez obrazu dostanú celú šírku, poznámky idú nad obsah
    els.side.hidden = custom; els.body.classList.toggle('wide', custom);
    if (custom) els.custom.append(h('p', { class: 'muted' }, 'Načítavam…'));
    try {
      await tab.load();
      if (current !== tab) return;
      els.side.replaceChildren(); els.custom.replaceChildren(); tab.overlay(els.svg);
      if (custom) {
        const notes = h('div', { class: 'notes' }); tab.render(notes);
        els.custom.append(notes); tab.main(els.custom);
      } else tab.render(els.side);
      els.hint.textContent = tab.hint || '';
      els.saveBtn.hidden = !!tab.readOnly; els.resetBtn.hidden = !!tab.readOnly;
      if (tab.start && state.open) tab.start();
    } catch (e) {
      (custom ? els.custom : els.side).replaceChildren(h('p', { class: 'err' }, 'Nepodarilo sa načítať: ' + e.message));
    }
  }

  async function save() {
    if (!current || !current.dirty) return;
    els.saveBtn.disabled = true;
    setStatus('Ukladám…');
    try {
      const msgs = await current.save();
      current.dirty = false;
      els.nav.querySelectorAll('.dirty').forEach(b => b.classList.remove('dirty'));
      setStatus('Uložené: ' + (msgs || []).join(', '), 'ok');
      setTimeout(snapOnce, 800);
    } catch (e) {
      els.saveBtn.disabled = false;
      setStatus('Uloženie zlyhalo: ' + e.message, 'err');
    }
  }

  // prevod pozície myši na súradnice 704×576 (Y zhora, ako v SVG)
  function ptr(ev) {
    const r = els.svg.getBoundingClientRect();
    return { x: clamp((ev.clientX - r.left) / r.width * W, 0, W), y: clamp((ev.clientY - r.top) / r.height * H, 0, H) };
  }
  function drag(onMove, onUp) {
    const mv = (e) => onMove(e), up = (e) => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); onUp && onUp(e); };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
  }

  // ===== spoločný základ pre ďalšie stránky nastavení =====
  // Každý XML dokument z kamery má vlastný príznak zmeny a ukladá sa zvlášť.
  class PageTab {
    docs = {};
    overlay(svg) { svg.onpointerdown = null; }
    async get(key, path, label) {
      const d = await tryGet(path);
      if (!d || !d.documentElement || d.documentElement.localName === 'ResponseStatus' || d.getElementsByTagName('parsererror').length) return null;
      this.docs[key] = { path, doc: d, label, dirty: false };
      return d;
    }
    root(key) { return this.docs[key] ? this.docs[key].doc.documentElement : null; }
    ch(key) { return () => { this.docs[key].dirty = true; markDirty(); }; }
    async saveDocs(out) {
      const dirty = Object.values(this.docs).filter(d => d.dirty);
      for (const d of dirty) if (d.check) d.check(); // kontroly a potvrdenia pred prvým zápisom
      for (const d of dirty) {
        out.push(d.label + ' ' + await apiPut(d.path, d.prepare ? d.prepare(d.doc) : d.doc));
        d.dirty = false;
      }
      return out;
    }
    async save() { return this.saveDocs([]); }
  }

  // ===== Pohyb + zakrytie =====
  class MotionTab {
    hint = 'Ťahaj myšou po obraze: pridáš alebo odoberieš políčka, v ktorých sa sleduje pohyb.';
    async load() {
      this.path = '/ISAPI/System/Video/inputs/channels/1/motionDetection';
      this.doc = await apiGet(this.path);
      this.caps = await tryGet(this.path + '/capabilities');
      this.tPath = '/ISAPI/System/Video/inputs/channels/1/tamperDetection';
      this.tdoc = await tryGet(this.tPath);
      const r = this.doc.documentElement;
      this.rows = Number(txt(find(r, 'Grid'), 'rowGranularity', 18));
      this.cols = Number(txt(find(r, 'Grid'), 'columnGranularity', 22));
      const map = txt(find(r, 'gridMap'));
      const per = Math.ceil(this.cols / 8) * 2;
      this.grid = [];
      for (let y = 0; y < this.rows; y++) {
        const v = parseInt(map.substr(y * per, per) || '0', 16);
        this.grid.push([...Array(this.cols)].map((_, x) => !!(v & (1 << (per * 4 - 1 - x)))));
      }
      this.per = per;
      this.dirtyMd = false; this.dirtyT = false;
    }
    encode() {
      return this.grid.map(row => {
        let v = 0;
        row.forEach((on, x) => { if (on) v += 2 ** (this.per * 4 - 1 - x); });
        return v.toString(16).padStart(this.per, '0');
      }).join('');
    }
    render(p) {
      const r = this.doc.documentElement;
      const lay = find(r, 'MotionDetectionLayout');
      const sensCap = find(this.caps && this.caps.documentElement, 'sensitivityLevel');
      const sens = Number(txt(lay, 'sensitivityLevel', 0));
      const step = Number(sensCap && sensCap.getAttribute('step')) || 1;
      const mdChange = () => { this.dirtyMd = true; markDirty(); };
      p.append(h('h3', {}, 'Detekcia pohybu'),
        row('Zapnutá', check(txt(r, 'enabled') === 'true', (v) => { setTxt(r, 'enabled', v); mdChange(); })),
        row('Citlivosť', slider(0, 100, step, sens, (v) => { setTxt(lay, 'sensitivityLevel', v); mdChange(); })));
      if (sens === 0) p.append(h('p', { class: 'warn' }, 'Citlivosť 0 znamená, že kamera pohyb takmer nezachytí.'));
      const ttCap = opts(find(this.caps && this.caps.documentElement, 'targetType'));
      if (ttCap) {
        const cur = txt(lay, 'targetType').split(',').filter(Boolean);
        p.append(row('Reagovať na', h('div', {}, ttCap.map(t => check(cur.includes(t), (v) => {
          const set = new Set(txt(lay, 'targetType').split(',').filter(Boolean));
          v ? set.add(t) : set.delete(t);
          setTxt(lay, 'targetType', [...set].join(',')); mdChange();
        }, optLbl(t))))));
      }
      p.append(h('div', { class: 'btns' },
        h('button', { class: 'ghost', onclick: () => { this.grid.forEach(r => r.fill(true)); this.draw(); mdChange(); } }, 'Celý obraz'),
        h('button', { class: 'ghost', onclick: () => { this.grid.forEach(r => r.fill(false)); this.draw(); mdChange(); } }, 'Vymazať zónu')));
      if (this.tdoc) {
        const t = this.tdoc.documentElement;
        const reg = find(t, 'TamperDetectionRegion');
        const tsens = Number(txt(reg, 'sensitivityLevel', txt(t, 'tampersensitivityLevel', 50)));
        const tChange = () => { this.dirtyT = true; markDirty(); };
        p.append(h('h3', {}, 'Zakrytie kamery'),
          row('Zapnuté', check(txt(t, 'enabled') === 'true', (v) => { setTxt(t, 'enabled', v); if (reg) setTxt(reg, 'enabled', v); tChange(); })),
          row('Citlivosť', slider(0, 100, 1, tsens, (v) => { if (reg) setTxt(reg, 'sensitivityLevel', v); if (kid(t, 'tampersensitivityLevel')) setTxt(t, 'tampersensitivityLevel', v); tChange(); })),
          h('p', { class: 'muted' }, 'Upozorní, keď niekto kameru zakryje alebo zastrie. Sleduje celý obraz.'));
      }
    }
    overlay(svg) {
      this.svg = svg;
      this.g = s('g', { class: 'grid' });
      svg.append(this.g);
      this.draw();
      svg.onpointerdown = (e) => {
        e.preventDefault();
        const cell = (ev) => { const p = ptr(ev); return [clamp(Math.floor(p.x / W * this.cols), 0, this.cols - 1), clamp(Math.floor(p.y / H * this.rows), 0, this.rows - 1)]; };
        const [x0, y0] = cell(e);
        const val = !this.grid[y0][x0];
        const paint = (ev) => { const [x, y] = cell(ev); if (this.grid[y][x] !== val) { this.grid[y][x] = val; this.draw(); this.dirtyMd = true; markDirty(); } };
        paint(e); drag(paint);
      };
    }
    draw() {
      const cw = W / this.cols, ch = H / this.rows;
      this.g.replaceChildren();
      for (let y = 0; y < this.rows; y++) for (let x = 0; x < this.cols; x++) {
        this.g.append(s('rect', { x: x * cw, y: y * ch, width: cw, height: ch, class: this.grid[y][x] ? 'cell on' : 'cell' }));
      }
    }
    async save() {
      const out = [];
      if (this.dirtyMd) {
        setTxt(find(this.doc.documentElement, 'layout'), 'gridMap', this.encode());
        out.push('pohyb ' + await apiPut(this.path, this.doc)); this.dirtyMd = false;
      }
      if (this.dirtyT) { out.push('zakrytie ' + await apiPut(this.tPath, this.tdoc)); this.dirtyT = false; }
      return out;
    }
  }

  // ===== Masky súkromia =====
  class MaskTab {
    hint = 'Ťahaním po obraze nakreslíš novú masku. Existujúcu masku posunieš ťahaním, zmenšíš za pravý dolný roh.';
    async load() {
      this.path = '/ISAPI/System/Video/inputs/channels/1/privacyMask';
      this.doc = await apiGet(this.path);
      const list = find(this.doc.documentElement, 'PrivacyMaskRegionList');
      this.max = Number(list && list.getAttribute('size')) || 4;
      this.masks = kids(list, 'PrivacyMaskRegion').map(rg => {
        const pts = find(rg, 'RegionCoordinatesList') ? kids(find(rg, 'RegionCoordinatesList'), 'RegionCoordinates').map(c => ({ x: +txt(c, 'positionX'), y: H - +txt(c, 'positionY') })) : [];
        if (!pts.length) return null;
        const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
        return { enabled: txt(rg, 'enabled') !== 'false', x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
      }).filter(Boolean);
    }
    render(p) {
      this.panel = p;
      const r = this.doc.documentElement;
      p.replaceChildren(h('h3', {}, 'Maskovanie súkromia'),
        row('Zapnuté', check(txt(r, 'enabled') === 'true', (v) => { setTxt(r, 'enabled', v); markDirty(); })),
        h('p', { class: 'muted' }, `Masky: ${this.masks.length} z ${this.max}. Zamaskované miesto kamera nenahrá ani neukáže.`),
        h('ol', { class: 'list' }, this.masks.map((m, i) => h('li', {},
          `Maska ${i + 1}`, h('button', { class: 'ghost small', onclick: () => { this.masks.splice(i, 1); this.refresh(); markDirty(); } }, 'Zmazať')))));
    }
    refresh() { this.render(this.panel); this.draw(); }
    overlay(svg) {
      this.g = s('g'); svg.append(this.g); this.draw();
      svg.onpointerdown = (e) => {
        e.preventDefault();
        const p0 = ptr(e);
        const hit = [...this.masks].reverse().find(m => p0.x >= m.x && p0.x <= m.x + m.w && p0.y >= m.y && p0.y <= m.y + m.h);
        if (hit) {
          const corner = p0.x > hit.x + hit.w - 20 && p0.y > hit.y + hit.h - 20;
          const o = { ...hit };
          drag((ev) => {
            const p = ptr(ev), dx = p.x - p0.x, dy = p.y - p0.y;
            if (corner) { hit.w = clamp(o.w + dx, 8, W - o.x); hit.h = clamp(o.h + dy, 8, H - o.y); }
            else { hit.x = clamp(o.x + dx, 0, W - o.w); hit.y = clamp(o.y + dy, 0, H - o.h); }
            this.draw(); markDirty();
          });
          return;
        }
        if (this.masks.length >= this.max) { setStatus(`Kamera dovolí najviac ${this.max} masky.`, 'warn'); return; }
        const m = { enabled: true, x: p0.x, y: p0.y, w: 0, h: 0 };
        this.masks.push(m);
        drag((ev) => {
          const p = ptr(ev);
          m.x = Math.min(p0.x, p.x); m.y = Math.min(p0.y, p.y); m.w = Math.abs(p.x - p0.x); m.h = Math.abs(p.y - p0.y);
          this.draw();
        }, () => { if (m.w < 8 || m.h < 8) this.masks.splice(this.masks.indexOf(m), 1); else markDirty(); this.refresh(); });
      };
    }
    draw() {
      this.g.replaceChildren();
      this.masks.forEach((m, i) => {
        this.g.append(s('rect', { x: m.x, y: m.y, width: m.w, height: m.h, class: 'mask' }));
        this.g.append(s('rect', { x: m.x + m.w - 14, y: m.y + m.h - 14, width: 14, height: 14, class: 'handle' }));
        const t = s('text', { x: m.x + 6, y: m.y + 22, class: 'tag' }); t.textContent = String(i + 1); this.g.append(t);
      });
    }
    async save() {
      const r = this.doc.documentElement;
      const list = find(r, 'PrivacyMaskRegionList');
      kids(list, 'PrivacyMaskRegion').forEach(e => e.remove());
      this.masks.forEach((m, i) => {
        const rg = mk(list, 'PrivacyMaskRegion');
        mk(rg, 'id', i + 1); mk(rg, 'enabled', m.enabled);
        const cl = mk(rg, 'RegionCoordinatesList');
        const x1 = Math.round(m.x), x2 = Math.round(m.x + m.w), yTop = Math.round(H - m.y), yBot = Math.round(H - m.y - m.h);
        for (const [x, y] of [[x1, yBot], [x2, yBot], [x2, yTop], [x1, yTop]]) {
          const c = mk(cl, 'RegionCoordinates'); mk(c, 'positionX', x); mk(c, 'positionY', y);
        }
      });
      return ['masky ' + await apiPut(this.path, this.doc)];
    }
  }

  // ===== Text a čas v obraze =====
  class OsdTab {
    hint = 'Dátum, názov kamery a vlastné texty posúvaš ťahaním priamo v obraze. Po uložení sa zmena ukáže v živom obraze.';
    async load() {
      this.path = '/ISAPI/System/Video/inputs/channels/1/overlays';
      this.doc = await apiGet(this.path);
      this.caps = await tryGet(this.path + '/capabilities');
      const cn = find(this.doc.documentElement, 'channelNameOverlay');
      this.nameInOverlay = !!kid(cn, 'name');
      if (!this.nameInOverlay) {
        this.chPath = '/ISAPI/System/Video/inputs/channels/1';
        this.chDoc = await tryGet(this.chPath);
      }
      this.dirtyO = false; this.dirtyCh = false;
    }
    capOpts(tag) { return opts(find(this.caps && this.caps.documentElement, tag)); }
    items() {
      const r = this.doc.documentElement;
      const out = [];
      const dt = find(r, 'DateTimeOverlay'); if (dt) out.push({ el: dt, label: 'Dátum a čas', w: 300 });
      const cn = find(r, 'channelNameOverlay'); if (cn) out.push({ el: cn, label: this.nameText() || 'Názov kamery', w: 160 });
      kids(find(r, 'TextOverlayList'), 'TextOverlay').forEach(t => out.push({ el: t, label: txt(t, 'displayText') || 'Text', w: 160 }));
      return out.filter(i => txt(i.el, 'enabled') !== 'false');
    }
    nameText() {
      return this.nameInOverlay ? txt(find(this.doc.documentElement, 'channelNameOverlay'), 'name') : txt(this.chDoc && this.chDoc.documentElement, 'name');
    }
    render(p) {
      this.panel = p;
      const r = this.doc.documentElement;
      const ch = () => { this.dirtyO = true; markDirty(); this.draw(); };
      const dt = find(r, 'DateTimeOverlay'), cn = find(r, 'channelNameOverlay');
      p.replaceChildren();
      if (dt) {
        p.append(h('h3', {}, 'Dátum a čas'),
          row('Zobraziť', check(txt(dt, 'enabled') === 'true', (v) => { setTxt(dt, 'enabled', v); ch(); })),
          row('Formát dátumu', select(this.capOpts('dateStyle') || [txt(dt, 'dateStyle')], txt(dt, 'dateStyle'), (v) => { setTxt(dt, 'dateStyle', v); ch(); })),
          row('Formát času', select(this.capOpts('timeStyle') || [txt(dt, 'timeStyle')], txt(dt, 'timeStyle'), (v) => { setTxt(dt, 'timeStyle', v); ch(); })),
          row('Deň v týždni', check(txt(dt, 'displayWeek') === 'true', (v) => { setTxt(dt, 'displayWeek', v); ch(); })));
      }
      if (cn) {
        p.append(h('h3', {}, 'Názov kamery'),
          row('Zobraziť', check(txt(cn, 'enabled') === 'true', (v) => { setTxt(cn, 'enabled', v); ch(); })),
          row('Text', h('input', { type: 'text', maxlength: 32, value: this.nameText(), oninput: (e) => {
            if (this.nameInOverlay) { setTxt(cn, 'name', e.target.value); this.dirtyO = true; }
            else if (this.chDoc) { setTxt(this.chDoc.documentElement, 'name', e.target.value); this.dirtyCh = true; }
            markDirty(); this.draw();
          } })));
      }
      const list = find(r, 'TextOverlayList');
      if (list) {
        const max = Number(list.getAttribute('size')) || 4;
        const texts = kids(list, 'TextOverlay');
        p.append(h('h3', {}, `Vlastné texty (${texts.length}/${max})`));
        texts.forEach((t, i) => p.append(h('div', { class: 'textitem' },
          check(txt(t, 'enabled') === 'true', (v) => { setTxt(t, 'enabled', v); ch(); }),
          h('input', { type: 'text', maxlength: 44, value: txt(t, 'displayText'), oninput: (e) => { setTxt(t, 'displayText', e.target.value); ch(); } }),
          h('button', { class: 'ghost small', onclick: () => { t.remove(); ch(); this.render(p); } }, 'Zmazať'))));
        if (texts.length < max) p.append(h('button', { class: 'ghost', onclick: () => {
          const used = new Set(kids(list, 'TextOverlay').map(t => txt(t, 'id')));
          let id = 1; while (used.has(String(id))) id++;
          const t = mk(list, 'TextOverlay');
          mk(t, 'id', id); mk(t, 'enabled', true); mk(t, 'positionX', 16); mk(t, 'positionY', 300); mk(t, 'displayText', 'Text');
          ch(); this.render(p);
        } }, '+ Pridať text'));
      }
      const fs = kid(r, 'fontSize'), fcm = kid(r, 'frontColorMode'), al = kid(r, 'alignment');
      if (fs || fcm || al) p.append(h('h3', {}, 'Písmo'));
      if (fs) p.append(row('Veľkosť', select(this.capOpts('fontSize') || [txt(fs)], txt(fs), (v) => { fs.textContent = v; ch(); })));
      if (fcm) {
        p.append(row('Farba', select(this.capOpts('frontColorMode') || [txt(fcm)], txt(fcm), (v) => { fcm.textContent = v; ch(); this.render(p); })));
        if (txt(fcm) === 'customize') p.append(row('Vlastná farba', h('input', { type: 'color', value: '#' + (txt(r, 'frontColor') || 'ffffff'),
          oninput: (e) => { setTxt(r, 'frontColor', e.target.value.slice(1)); ch(); } })));
      }
      if (al) p.append(row('Zarovnanie', select(this.capOpts('alignment') || [txt(al)], txt(al), (v) => { al.textContent = v; ch(); })));
    }
    overlay(svg) {
      this.g = s('g'); svg.append(this.g); this.draw();
      svg.onpointerdown = (e) => {
        const p0 = ptr(e);
        const it = this.boxes.find(b => p0.x >= b.x && p0.x <= b.x + b.w && p0.y >= b.y && p0.y <= b.y + b.h);
        if (!it) return;
        e.preventDefault();
        const ox = +txt(it.el, 'positionX'), oy = +txt(it.el, 'positionY');
        drag((ev) => {
          const p = ptr(ev);
          setTxt(it.el, 'positionX', Math.round(clamp(ox + (p.x - p0.x), 0, W - 16) / 8) * 8);
          setTxt(it.el, 'positionY', Math.round(clamp(oy - (p.y - p0.y), 16, H) / 8) * 8);
          this.dirtyO = true; markDirty(); this.draw();
        });
      };
    }
    draw() {
      this.g.replaceChildren(); this.boxes = [];
      for (const it of this.items()) {
        // positionY sa meria zdola a určuje horný okraj textu
        const b = { el: it.el, x: +txt(it.el, 'positionX'), y: H - +txt(it.el, 'positionY'), w: it.w, h: 32 };
        this.boxes.push(b);
        this.g.append(s('rect', { x: b.x, y: b.y, width: b.w, height: b.h, class: 'osd' }));
        const t = s('text', { x: b.x + 6, y: b.y + 22, class: 'osdtxt' }); t.textContent = it.label; this.g.append(t);
      }
    }
    async save() {
      const out = [];
      if (this.dirtyO) { out.push('text v obraze ' + await apiPut(this.path, this.doc)); this.dirtyO = false; }
      if (this.dirtyCh && this.chDoc) { out.push('názov ' + await apiPut(this.chPath, this.chDoc)); this.dirtyCh = false; }
      return out;
    }
  }

  // ===== Obraz (generický formulár podľa možností kamery) =====
  // Podvoľby obrazu, ktoré majú zmysel len pri určitom nastavení nadradenej voľby.
  // sec = celá časť (napr. BLC), par = prvok, v ktorom podvoľba leží.
  const IMG_SHOW = {
    ImageFlipStyle: (sec) => isOn(sec, 'enabled'),
    WDRLevel: (sec) => txt(sec, 'mode') === 'open',
    BLCMode: (sec) => isOn(sec, 'enabled'),
    HLCLevel: (sec) => isOn(sec, 'enabled'),
    nightToDayFilterLevel: (sec) => txt(sec, 'IrcutFilterType') === 'auto',
    nightToDayFilterTime: (sec) => txt(sec, 'IrcutFilterType') === 'auto',
    Schedule: (sec) => txt(sec, 'IrcutFilterType') === 'schedule',
    WhiteBalanceRed: (sec) => txt(sec, 'WhiteBalanceStyle') === 'manual',
    WhiteBalanceBlue: (sec) => txt(sec, 'WhiteBalanceStyle') === 'manual',
    Type: (sec, par) => isOn(par, 'enabled'),
    DistanceLevel: (sec, par) => isOn(par, 'enabled') && txt(par, 'Type') !== 'AUTO',
    GeneralMode: (sec) => txt(sec, 'mode') === 'general',
    AdvancedMode: (sec) => txt(sec, 'mode') === 'advanced',
    mixedLightBrightnessRegulatMode: (sec) => ['irLight', 'colorVuWhiteLight'].includes(txt(sec, 'supplementLightMode')),
    whiteLightBrightness: (sec, par) => par === sec
      ? txt(sec, 'supplementLightMode') === 'colorVuWhiteLight' && txt(sec, 'mixedLightBrightnessRegulatMode') === 'manual'
      : txt(par, 'brightnessRegulatMode') === 'manual',
    irLightBrightness: (sec, par) => par === sec
      ? txt(sec, 'supplementLightMode') === 'irLight' && txt(sec, 'mixedLightBrightnessRegulatMode') === 'manual'
      : txt(par, 'brightnessRegulatMode') === 'manual',
    EventIntelligenceModeCfg: (sec) => txt(sec, 'supplementLightMode') === 'eventIntelligence',
  };
  const IMG_ORDER = ['Color', 'Sharpness', 'WhiteBalance', 'WDR', 'BLC', 'HLC', 'Exposure', 'Shutter', 'IrcutFilter', 'SupplementLight', 'NoiseReduce', 'ImageFlip', 'corridor', 'powerLineFrequency', 'CaptureMode'];
  const IMG_NOTE = {
    WDR: 'Pomáha, keď je v obraze zároveň tma aj silné svetlo, napr. okno alebo vchod proti slnku.',
    BLC: 'Zosvetlí predmety pred jasným pozadím. Vyber, kde je dôležitá časť obrazu.',
    HLC: 'Potlačí oslnenie, napr. od svetlometov áut.',
    IrcutFilter: 'Kedy kamera prepne na čiernobiely nočný režim s IR prisvietením.',
    ImageFlip: 'Otočenie obrazu, keď je kamera namontovaná na strope alebo hore nohami. Po zmene skontroluj zónu pohybu a masky.',
    corridor: 'Otočí obraz o 90° na výšku. Zmení pomer strán streamu, Frigate bude treba upraviť.',
    CaptureMode: 'Mení rozlíšenie a snímky za sekundu hlavného streamu. Frigate bude treba upraviť.',
  };
  const IMG_CONFIRM = { corridor: 'chodbový režim', CaptureMode: 'režim snímania' };
  function capDefault(c) {
    const o = opts(c), t = c.textContent.trim();
    if (o) { const ok = o.filter(x => x !== 'CLOSE'); return o.includes(t) && t !== 'CLOSE' ? t : (ok[0] || o[0]); }
    if (t !== '') return t;
    return c.getAttribute('min') != null ? c.getAttribute('min') : '';
  }
  function fromCap(doc, ns, capEl) {
    const e = doc.createElementNS(ns, capEl.localName);
    if (capEl.children.length) for (const c of capEl.children) e.appendChild(fromCap(doc, ns, c));
    else e.textContent = capDefault(capEl);
    return e;
  }
  // doplní chýbajúci prvok podľa capabilities a vloží ho na správne miesto
  function ensureKid(cur, capParent, capEl) {
    let e = kid(cur, capEl.localName);
    if (e) return e;
    e = fromCap(cur.ownerDocument, cur.namespaceURI || NS, capEl);
    const names = [...capParent.children].map(x => x.localName), idx = names.indexOf(capEl.localName);
    const next = [...cur.children].find(x => names.indexOf(x.localName) > idx);
    cur.insertBefore(e, next || null);
    return e;
  }

  class ImageTab {
    hint = 'Zmeny obrazu sa prejavia v živom obraze až po uložení.';
    async load() {
      this.path = '/ISAPI/Image/channels/1';
      this.doc = await apiGet(this.path);
      this.caps = await apiGet(this.path + '/capabilities');
      this.isp = await tryGet(this.path + '/ISPMode');
      this.dehaze = await tryGet(this.path + '/dehaze');
      this.dirtyIsp = this.dirtyDehaze = false;
    }
    render(p) {
      const capRoot = this.caps.documentElement, cur = this.doc.documentElement;
      const rank = (n) => { const i = IMG_ORDER.indexOf(n); return i < 0 ? 99 : i; };
      const capSecs = [...capRoot.children].filter(c => c.children.length && kid(cur, c.localName)).sort((a, b) => rank(a.localName) - rank(b.localName));
      this.secs = [];
      for (const capSec of capSecs) {
        const sec = { name: capSec.localName, el: kid(cur, capSec.localName), dirty: false };
        const box = h('div', { class: 'group' });
        let n = 0;
        const draw = () => {
          box.replaceChildren(h('h3', {}, lbl(sec.name)));
          if (IMG_NOTE[sec.name]) box.append(h('p', { class: 'muted' }, IMG_NOTE[sec.name]));
          n = this.walk(sec, capSec, sec.el, box, draw);
        };
        draw();
        if (n) { p.append(box); this.secs.push(sec); }
      }
      this.extras(p);
    }
    // vykreslí ovládacie prvky; vráti počet prvkov
    walk(sec, capEl, curEl, box, redraw) {
      let count = 0;
      for (const c of capEl.children) {
        const name = c.localName;
        if (/^(isSupport|isAutoMode)/.test(name)) continue;
        const rule = IMG_SHOW[name];
        if (rule && !rule(sec.el, curEl)) continue;
        if (name === 'Schedule') {
          const sc = ensureKid(curEl, capEl, c), tr = kid(sc, 'TimeRange');
          if (!tr) continue;
          const t = (tag) => h('input', { type: 'time', class: 'num', value: txt(tr, tag).slice(0, 5),
            onchange: (e) => { if (e.target.value) { setTxt(tr, tag, e.target.value + ':00'); sec.dirty = true; markDirty(); } } });
          box.append(row('Denný režim od', t('beginTime')), row('Denný režim do', t('endTime')));
          count += 2;
          continue;
        }
        // podvoľbu, ktorá sa práve zobrazila, kamera vyžaduje; ak v nastaveniach chýba, doplníme ju
        const cc = kid(curEl, name) || (rule ? ensureKid(curEl, capEl, c) : null);
        if (!cc) continue;
        if (c.children.length) {
          const sub = h('div', { class: 'subgroup' }, h('h4', {}, lbl(name)));
          const k = this.walk(sec, c, cc, sub, redraw);
          if (k) { box.append(sub); count += k; }
        } else {
          const ctl = this.control(sec, c, cc, redraw);
          if (ctl) { box.append(row(lbl(name), ctl)); count++; }
        }
      }
      return count;
    }
    control(sec, c, cc, redraw) {
      const v = cc.textContent.trim();
      const set = (x, again) => { cc.textContent = x; sec.dirty = true; markDirty(); if (again) redraw(); };
      let o = opts(c);
      if (o && c.localName === 'BLCMode') o = o.filter(x => x !== 'CLOSE');
      const isBool = (o && o.length === 2 && o.includes('true') && o.includes('false')) || (!o && c.getAttribute('min') == null && /^(true|false)$/.test(c.textContent.trim()));
      if (isBool) return check(v === 'true', (x) => set(x, true), '');
      if (o && o.length > 1) { if (v && !o.includes(v)) o = [v, ...o]; return select(o, v, (x) => set(x, true)); }
      const min = c.getAttribute('min'), max = c.getAttribute('max');
      if (min != null && max != null && Number(max) > Number(min)) return slider(min, max, 1, Number(v) || 0, (x) => set(x, false));
      return null;
    }
    // odstránenie hmly a prepínanie profilov deň/noc (len niektoré kamery)
    extras(p) {
      if (this.dehaze) {
        const d = this.dehaze.documentElement, ch = () => { this.dirtyDehaze = true; markDirty(); };
        const box = h('div', { class: 'group' }, h('h3', {}, 'Odstránenie hmly'));
        const lvl = h('div', {});
        const drawLvl = () => {
          lvl.replaceChildren();
          if (kid(d, 'DehazeLevel') && txt(d, 'DehazeMode') === 'open')
            lvl.append(row('Sila', slider(0, 100, 1, Number(txt(d, 'DehazeLevel')) || 0, (v) => { setTxt(d, 'DehazeLevel', v); ch(); })));
        };
        box.append(row('Režim', fSel(d, 'DehazeMode', [['close', 'vypnuté'], ['open', 'zapnuté'], ['auto', 'automaticky']], ch, drawLvl)), lvl);
        drawLvl();
        p.append(box);
      }
      if (this.isp) {
        const r = this.isp.documentElement, ch = () => { this.dirtyIsp = true; markDirty(); };
        const box = h('div', { class: 'group' }, h('h3', {}, 'Profil obrazu deň a noc'),
          h('p', { class: 'muted' }, 'Kamera môže mať iné nastavenie obrazu cez deň a v noci. Tu určíš, kedy sa profily prepínajú.'));
        const sch = h('div', {});
        const drawSch = () => {
          sch.replaceChildren();
          const sc = kid(r, 'Schedule'), tr = sc && kid(sc, 'TimeRange');
          if (txt(r, 'mode') !== 'schedule' || !tr) return;
          const t = (tag) => h('input', { type: 'time', value: txt(tr, tag).slice(0, 5), class: 'num', onchange: (e) => { setTxt(tr, tag, e.target.value + ':00'); ch(); } });
          sch.append(row('Denný profil od', t('beginTime')), row('do', t('endTime')));
        };
        box.append(row('Prepínanie', fSel(r, 'mode', [['auto', 'automaticky podľa svetla'], ['schedule', 'podľa času']], ch, drawSch)), sch);
        drawSch();
        p.append(box);
      }
    }
    overlay(svg) { svg.onpointerdown = null; }
    async save() {
      const out = [];
      const dirty = this.secs.filter(s => s.dirty);
      const risky = dirty.filter(s => IMG_CONFIRM[s.name]).map(s => IMG_CONFIRM[s.name]);
      if (risky.length && !confirm(`Zmena (${risky.join(', ')}) mení stream, ktorý používa Frigate. Uložiť?`)) throw new Error('zrušené');
      // každá časť obrazu sa ukladá na vlastnú adresu, ako v pôvodnom rozhraní
      for (const sec of dirty) {
        const doc = docOf(sec.el);
        doc.documentElement.setAttribute('version', '2.0');
        try { out.push(lbl(sec.name) + ' ' + await apiPut(this.path + '/' + sec.name, doc)); }
        catch (e) { throw new ApiError(e.status, lbl(sec.name) + ': ' + e.message); }
        sec.dirty = false;
      }
      if (this.dirtyDehaze) { out.push('hmla ' + await apiPut(this.path + '/dehaze', this.dehaze)); this.dirtyDehaze = false; }
      if (this.dirtyIsp) { out.push('profil deň/noc ' + await apiPut(this.path + '/ISPMode', this.isp)); this.dirtyIsp = false; }
      return out;
    }
  }

  // ===== Streamy =====
  function selectL(options, value, onChange) {
    return h('select', { onchange: (e) => onChange(e.target.value) },
      options.map(([v, l]) => h('option', { value: v, selected: v === value }, l)));
  }
  function numInput(value, min, max, onChange) {
    return h('input', { type: 'number', value, min, max, step: 1, class: 'num',
      onchange: (e) => { let v = Number(e.target.value); if (min != null) v = Math.max(Number(min), v); if (max != null) v = Math.min(Number(max), v); e.target.value = v; onChange(v); } });
  }
  class StreamsTab {
    hint = '';
    async load() {
      const list = await apiGet('/ISAPI/Streaming/channels');
      this.items = [];
      for (const ch of kids(list.documentElement, 'StreamingChannel')) {
        const id = txt(ch, 'id');
        this.items.push({
          id, dirty: false,
          doc: await apiGet('/ISAPI/Streaming/channels/' + id),
          caps: await tryGet('/ISAPI/Streaming/channels/' + id + '/capabilities'),
        });
      }
    }
    render(p) {
      p.append(h('h2', {}, 'Streamy'),
        h('p', { class: 'warn' }, 'Tieto streamy používa Frigate. Po zmene kódovania, rozlíšenia alebo snímok za sekundu skontroluj, či Frigate obraz stále prijíma. Pri uložení kamera stream na pár sekúnd preruší.'),
        h('p', { class: 'muted' }, 'Frigate spracúva H.264 bez problémov. H.265 a MJPEG môžu robiť problémy pri prehrávaní aj detekcii.'));
    }
    overlay(svg) { svg.onpointerdown = null; }
    main(m) { this.items.forEach(it => m.append(this.card(it))); }
    card(it) {
      const root = it.doc.documentElement;
      const v = kid(root, 'Video'), cv = kid(it.caps && it.caps.documentElement, 'Video');
      const cap = (tag) => kid(cv, tag);
      const ch = () => { it.dirty = true; markDirty(); };
      const name = it.id.endsWith('01') ? 'Hlavný stream' : it.id.endsWith('02') ? 'Vedľajší stream' : it.id.endsWith('03') ? 'Tretí stream' : 'Stream';
      const fields = h('div', { class: 'bandbody cols' });
      const box = band(name, [`Kanál ${it.id}. Adresa pre Frigate:`, h('code', {}, `rtsp://${location.hostname}:554/Streaming/Channels/${it.id}`)], fields);
      const sel = (label, tag, after) => {
        const o = opts(cap(tag)); const cur = kid(v, tag);
        if (!cur || !o || o.length < 2) return;
        fields.append(row(label, select(o, txt(cur), (val) => { cur.textContent = val; ch(); after && draw(); })));
      };
      const num = (label, tag) => {
        const c = cap(tag), cur = kid(v, tag);
        if (!cur) return;
        fields.append(row(label, numInput(txt(cur), c && c.getAttribute('min'), c && c.getAttribute('max'), (val) => { cur.textContent = val; ch(); })));
      };
      const draw = () => {
        fields.replaceChildren();
        sel('Kódovanie', 'videoCodecType', true);
        const ws = opts(cap('videoResolutionWidth')), hs = opts(cap('videoResolutionHeight'));
        const cw = kid(v, 'videoResolutionWidth'), chh = kid(v, 'videoResolutionHeight');
        if (ws && hs && ws.length === hs.length && cw && chh) {
          const pairs = ws.map((w, i) => [w + 'x' + hs[i], `${w} × ${hs[i]}`]);
          fields.append(row('Rozlíšenie', selectL(pairs, txt(cw) + 'x' + txt(chh), (val) => {
            const [w, hh] = val.split('x'); cw.textContent = w; chh.textContent = hh; ch();
          })));
        }
        const fr = kid(v, 'maxFrameRate'), fro = opts(cap('maxFrameRate'));
        if (fr && fro) {
          const list = fro.map(Number).sort((a, b) => b - a).map(x => [String(x), (x / 100).toLocaleString('sk') + ' snímok/s']);
          fields.append(row('Snímky za sekundu', selectL(list, txt(fr), (val) => { fr.textContent = val; ch(); })));
        }
        sel('Riadenie toku', 'videoQualityControlType', true);
        const type = txt(v, 'videoQualityControlType');
        if (type === 'CBR') num('Dátový tok (kb/s)', 'constantBitRate');
        else {
          num('Max. dátový tok (kb/s)', 'vbrUpperCap');
          const fq = kid(v, 'fixedQuality'), fqo = opts(cap('fixedQuality'));
          if (fq && fqo) {
            const names = ['najnižšia', 'nižšia', 'nízka', 'stredná', 'vyššia', 'najvyššia'];
            fields.append(row('Kvalita obrazu', selectL(fqo.map((q, i) => [q, fqo.length === 6 ? names[i] : q]), txt(fq), (val) => { fq.textContent = val; ch(); })));
          }
        }
        const codec = txt(v, 'videoCodecType');
        if (codec === 'H.264') sel('Profil H.264', 'H264Profile');
        if (codec !== 'MJPEG') num('Interval kľúčových snímok', 'GovLength');
        const sm = kid(v, 'SmartCodec');
        if (sm && kid(sm, 'enabled') && codec !== 'MJPEG')
          fields.append(row(codec === 'H.265' ? 'H.265+' : 'H.264+', check(txt(sm, 'enabled') === 'true', (val) => { setTxt(sm, 'enabled', val); ch(); }, 'úspora miesta')));
        const au = kid(root, 'Audio'), cau = kid(it.caps && it.caps.documentElement, 'Audio');
        if (au && kid(au, 'enabled') && opts(kid(cau, 'enabled'))) {
          fields.append(row('Zvuk', check(txt(au, 'enabled') === 'true', (val) => { setTxt(au, 'enabled', val); ch(); }, 'zapnutý')));
          const ac = kid(au, 'audioCompressionType'), aco = opts(kid(cau, 'audioCompressionType'));
          if (ac && aco && aco.length > 1) fields.append(row('Kódovanie zvuku', select(aco, txt(ac), (val) => { ac.textContent = val; ch(); })));
        }
      };
      draw();
      return box;
    }
    async save() {
      const dirty = this.items.filter(i => i.dirty);
      if (!dirty.length) return [];
      if (!confirm('Zmena streamu môže na chvíľu prerušiť obraz vo Frigate. Uložiť?')) throw new Error('zrušené');
      const out = [];
      for (const it of dirty) { out.push(`stream ${it.id} ` + await apiPut('/ISAPI/Streaming/channels/' + it.id, it.doc)); it.dirty = false; }
      return out;
    }
  }

  // ===== Udalosti: akcie pri alarme a plán =====
  const EVENTS = [
    { name: 'Detekcia pohybu', trigger: '/ISAPI/Event/triggers/VMD-1', sched: '/ISAPI/Event/schedules/motionDetections/VMD_video1', cap: 'MotionDetectionTriggerCap' },
    { name: 'Zakrytie kamery', trigger: '/ISAPI/Event/triggers/tamper-1', sched: '/ISAPI/Event/schedules/tamperDetections/Tamper_video1', cap: 'TamperDetectionTriggerCap' },
    { name: 'Neoprávnené prihlásenie', desc: 'Niekto viackrát zadal zlé heslo do kamery.', trigger: '/ISAPI/Event/triggers/illaccess', sched: null, cap: 'IllaccesTriggerCap' },
  ];
  const METHODS = [
    { m: 'center', cap: 'isSupportCenter', id: 'center', l: 'Upozorniť centrum', d: 'NVR, Hik-Connect, iVMS a iné systémy, ktoré odoberajú udalosti z kamery' },
    { m: 'email', cap: 'isSupportEmail', id: 'email', l: 'Poslať e-mail' },
    { m: 'FTP', cap: 'isSupportFTP', id: 'FTP', l: 'Nahrať zábery na FTP' },
    { m: 'record', cap: 'isSupportRecord', id: 'record-1', l: 'Spustiť nahrávanie', d: 'na pamäťovú kartu alebo NAS v kamere', extra: { videoInputID: 1 } },
    { m: 'beep', cap: 'isSupportBeep', id: 'beep', l: 'Zvukový signál' },
    { m: 'supplementLight', cap: null, id: 'supplementLight', l: 'Bliknúť prisvietením' },
  ];
  const DAYS = ['Po', 'Ut', 'St', 'Št', 'Pi', 'So', 'Ne'];
  const SLOTS = 48; // polhodiny
  const toMin = (t) => { const [a, b] = t.split(':').map(Number); return a * 60 + (b || 0); };
  const toHM = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');

  // vloží alebo nastaví prvok hneď za prvok `after` (kamery niekedy vyžadujú poradie prvkov)
  function setAfter(parent, tag, after, value) {
    let e = kid(parent, tag);
    if (!e) {
      e = parent.ownerDocument.createElementNS(parent.namespaceURI || NS, tag);
      const a = kid(parent, after);
      if (a && a.nextSibling) parent.insertBefore(e, a.nextSibling); else parent.appendChild(e);
    }
    e.textContent = String(value);
    return e;
  }
  const isIP = (v) => /^(\d{1,3}\.){3}\d{1,3}$/.test(v) || /^[0-9a-f:]+:[0-9a-f:]*$/i.test(v);
  // adresa servera: podľa toho, či je to IP alebo názov, nastaví ipAddress alebo hostName
  function addrGet(el) {
    return txt(el, 'addressingFormatType') === 'hostname' ? txt(el, 'hostName') : (txt(el, 'ipAddress') === '0.0.0.0' ? '' : txt(el, 'ipAddress'));
  }
  function addrSet(el, v) {
    v = v.trim();
    if (!v) { setTxt(el, 'addressingFormatType', 'ipaddress'); setAfter(el, 'ipAddress', kid(el, 'hostName') ? 'hostName' : 'addressingFormatType', '0.0.0.0'); return; }
    if (isIP(v)) { setTxt(el, 'addressingFormatType', 'ipaddress'); setAfter(el, 'ipAddress', kid(el, 'hostName') ? 'hostName' : 'addressingFormatType', v); }
    else { setTxt(el, 'addressingFormatType', 'hostname'); setAfter(el, 'hostName', 'addressingFormatType', v); }
  }
  const textIn = (value, onInput, attrs) => h('input', Object.assign({ type: 'text', value, oninput: (e) => onInput(e.target.value) }, attrs || {}));
  const passIn = (onInput) => h('input', { type: 'password', placeholder: 'nezmenené', autocomplete: 'new-password', oninput: (e) => onInput(e.target.value) });

  class EventsTab {
    hint = '';
    async load() {
      this.tcap = await tryGet('/ISAPI/Event/triggersCap');
      this.mail = await tryGet('/ISAPI/System/Network/mailing');
      this.ftp = await tryGet('/ISAPI/System/Network/ftp');
      this.ftpCap = await tryGet('/ISAPI/System/Network/ftp/capabilities');
      this.http = await tryGet('/ISAPI/Event/notification/httpHosts');
      this.httpCap = await tryGet('/ISAPI/Event/notification/httpHosts/capabilities');
      this.dirtyMail = this.dirtyFtp = this.dirtyHttp = false;
      this.items = [];
      for (const ev of EVENTS) {
        const trig = await tryGet(ev.trigger);
        if (!trig) continue;
        const sched = ev.sched ? await tryGet(ev.sched) : null;
        const it = { ev, trig, sched, dirtyT: false, dirtyS: false, saved: {} };
        const list = find(trig.documentElement, 'EventTriggerNotificationList');
        for (const n of kids(list, 'EventTriggerNotification')) it.saved[txt(n, 'notificationMethod')] = n.cloneNode(true);
        if (sched) it.grid = this.parseSched(sched);
        this.items.push(it);
      }
    }
    mailOk() {
      const m = this.mail && find(this.mail.documentElement, 'mailing');
      return !!(m && addrGet(find(m, 'smtp')) && [...m.getElementsByTagName('receiver')].some(r => txt(r, 'emailAddress')));
    }
    ftpOk() { const f = this.ftp && find(this.ftp.documentElement, 'FTPNotification'); return !!(f && addrGet(f)); }
    parseSched(doc) {
      const g = DAYS.map(() => Array(SLOTS).fill(false));
      for (const tb of doc.documentElement.getElementsByTagName('TimeBlock')) {
        const d = Number(txt(tb, 'dayOfWeek')) - 1;
        const tr = kid(tb, 'TimeRange');
        if (!(d >= 0 && d < 7) || !tr) continue;
        const b = Math.floor(toMin(txt(tr, 'beginTime')) / 30), e = Math.ceil(toMin(txt(tr, 'endTime')) / 30);
        for (let s = b; s < Math.min(e, SLOTS); s++) g[d][s] = true;
      }
      return g;
    }
    render(p) {
      p.append(h('h2', {}, 'Udalosti'),
        h('p', { class: 'muted' }, 'Pri každej udalosti vyber, čo má kamera urobiť, a v pláne ťahaním myšou vyznač, kedy je udalosť aktívna. Kam kamera posiela e-maily a zábery, nastavíš v záložke E-mail a FTP. Frigate vyhodnocuje pohyb sám zo streamu, tieto akcie nepotrebuje.'));
    }
    overlay(svg) { svg.onpointerdown = null; }
    main(m) {
      if (!this.items.length) m.append(h('p', { class: 'err' }, 'Kamera neposkytla nastavenia udalostí.'));
      this.items.forEach(it => m.append(this.card(it)));
    }
    card(it) {
      const capEl = find(this.tcap && this.tcap.documentElement, it.ev.cap);
      const list = find(it.trig.documentElement, 'EventTriggerNotificationList');
      const has = (m) => kids(list, 'EventTriggerNotification').some(n => txt(n, 'notificationMethod') === m);
      const actions = h('div', { class: 'evactions' }, h('h4', {}, 'Čo urobiť pri udalosti'));
      for (const md of METHODS) {
        const supported = (capEl && md.cap && txt(capEl, md.cap) === 'true') || !!it.saved[md.m];
        if (!supported) continue;
        const lineEl = h('div', { class: 'action' });
        const draw = () => {
          lineEl.replaceChildren(check(has(md.m), (on) => {
            kids(list, 'EventTriggerNotification').filter(n => txt(n, 'notificationMethod') === md.m).forEach(n => n.remove());
            if (on) {
              if (it.saved[md.m]) list.appendChild(it.saved[md.m].cloneNode(true));
              else {
                const n = mk(list, 'EventTriggerNotification');
                mk(n, 'id', md.id); mk(n, 'notificationMethod', md.m);
                for (const [k, val] of Object.entries(md.extra || {})) mk(n, k, val);
                mk(n, 'notificationRecurrence', 'beginning');
              }
            }
            it.dirtyT = true; markDirty(); draw();
          }, md.l));
          if (md.d) lineEl.append(h('div', { class: 'muted indent' }, md.d));
          if (md.m === 'email' && has('email') && !this.mailOk()) lineEl.append(h('div', { class: 'warn indent' }, 'E-mail ešte nie je nastavený. Nastavíš ho v záložke E-mail a FTP.'));
          if (md.m === 'FTP' && has('FTP') && !this.ftpOk()) lineEl.append(h('div', { class: 'warn indent' }, 'FTP server ešte nie je nastavený. Nastavíš ho v záložke E-mail a FTP.'));
          const dur = has(md.m) && find(kids(list, 'EventTriggerNotification').find(n => txt(n, 'notificationMethod') === md.m), 'durationTime');
          if (dur) lineEl.append(h('div', { class: 'row indent' }, h('span', { class: 'lab' }, 'Trvanie (s)'),
            numInput(txt(dur), dur.getAttribute('min') || 0, dur.getAttribute('max') || 90, (val) => { dur.textContent = val; it.dirtyT = true; markDirty(); })));
        };
        draw();
        actions.append(lineEl);
      }
      const body = h('div', { class: 'bandbody evbody' }, actions);
      if (it.grid) body.append(this.schedule(it));
      const box = band(it.ev.name, it.ev.desc || (it.grid ? '' : 'Táto udalosť nemá plán, platí stále.'), body);
      return box;
    }
    schedule(it) {
      const CW = 14, RH = 26, LX = 30, TY = 18;
      const wrap = h('div', { class: 'evsched' }, h('h4', {}, 'Plán – kedy je udalosť aktívna'));
      const svg = s('svg', { viewBox: `0 0 ${LX + SLOTS * CW} ${TY + 7 * RH}`, class: 'sched' });
      const g = s('g');
      const drawGrid = () => {
        g.replaceChildren();
        for (let hr = 0; hr <= 24; hr += 2) {
          const t = s('text', { x: LX + hr * 2 * CW, y: 12, class: 'schedh', 'text-anchor': hr === 24 ? 'end' : hr === 0 ? 'start' : 'middle' });
          t.textContent = hr + ':00'; g.append(t);
        }
        DAYS.forEach((dn, d) => {
          const t = s('text', { x: 0, y: TY + d * RH + RH / 2 + 5, class: 'schedd' }); t.textContent = dn; g.append(t);
          for (let sl = 0; sl < SLOTS; sl++) g.append(s('rect', { x: LX + sl * CW, y: TY + d * RH, width: CW, height: RH, class: it.grid[d][sl] ? 'sc on' : 'sc' + (Math.floor(sl / 2) % 2 ? '' : ' half') }));
        });
      };
      svg.append(g); drawGrid();
      const cellAt = (ev) => {
        const r = svg.getBoundingClientRect(), vb = svg.viewBox.baseVal;
        const x = (ev.clientX - r.left) / r.width * vb.width, y = (ev.clientY - r.top) / r.height * vb.height;
        return [clamp(Math.floor((y - TY) / RH), 0, 6), clamp(Math.floor((x - LX) / CW), 0, SLOTS - 1)];
      };
      svg.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const [d0, s0] = cellAt(e); const val = !it.grid[d0][s0];
        const paint = (ev) => { const [d, sl] = cellAt(ev); if (it.grid[d][sl] !== val) { it.grid[d][sl] = val; it.dirtyS = true; markDirty(); drawGrid(); } };
        paint(e); drag(paint);
      });
      const set = (fn) => { it.grid.forEach(fn); it.dirtyS = true; markDirty(); drawGrid(); };
      wrap.append(svg, h('div', { class: 'btns' },
        h('button', { class: 'ghost small', onclick: () => set(r => r.fill(true)) }, 'Stále (24/7)'),
        h('button', { class: 'ghost small', onclick: () => set(r => r.fill(false)) }, 'Nikdy'),
        h('button', { class: 'ghost small', onclick: () => set(r => r.fill(false).fill(true, 0, 12).fill(true, 44)) }, 'V noci (22:00–6:00)'),
        h('button', { class: 'ghost small', onclick: () => set((r, d) => r.fill(d < 5)) }, 'Pracovné dni'),
        h('button', { class: 'ghost small', onclick: () => set((r, d) => r.fill(d >= 5)) }, 'Víkend')));
      return wrap;
    }

    mailCard() {
      const root = this.mail.documentElement, m = find(root, 'mailing');
      const ch = () => { this.dirtyMail = true; markDirty(); };
      const box = h('div', { class: 'bandbody narrow' }); const outer = band('E-mail', 'Odosielanie e-mailov pri udalosti cez SMTP server', box);
      if (!m) { box.append(h('p', { class: 'err' }, 'Kamera neposkytla nastavenia e-mailu.')); return outer; }
      const snd = find(m, 'sender'), smtp = find(m, 'smtp');
      box.append(h('h4', {}, 'Odosielateľ'),
        row('Meno', textIn(txt(snd, 'name'), (v) => { setTxt(snd, 'name', v); ch(); })),
        row('E-mail', textIn(txt(snd, 'emailAddress'), (v) => { setTxt(snd, 'emailAddress', v); ch(); }, { type: 'email' })),
        h('h4', {}, 'SMTP server'),
        row('Adresa', textIn(addrGet(smtp), (v) => { addrSet(smtp, v); ch(); }, { placeholder: 'napr. smtp.gmail.com' })),
        row('Port', numInput(txt(smtp, 'portNo') || 25, 1, 65535, (v) => { setTxt(smtp, 'portNo', v); ch(); })));
      const enc = h('div', {});
      if (kid(smtp, 'enableSSL')) enc.append(check(txt(smtp, 'enableSSL') === 'true', (v) => { setTxt(smtp, 'enableSSL', v); ch(); }, 'SSL'));
      if (kid(smtp, 'enableTLS')) enc.append(check(txt(smtp, 'enableTLS') === 'true', (v) => { setTxt(smtp, 'enableTLS', v); ch(); }, 'TLS'));
      if (kid(smtp, 'startTLS')) enc.append(check(txt(smtp, 'startTLS') === 'true', (v) => { setTxt(smtp, 'startTLS', v); ch(); }, 'STARTTLS'));
      if (enc.children.length) box.append(row('Šifrovanie', enc));
      const auth = h('div', {});
      const drawAuth = () => {
        auth.replaceChildren();
        if (txt(smtp, 'enableAuthorization') !== 'true') return;
        auth.append(row('Používateľ', textIn(txt(smtp, 'accountName'), (v) => { setTxt(smtp, 'accountName', v); ch(); }, { autocomplete: 'off' })),
          row('Heslo', passIn((v) => { if (v) setAfter(smtp, 'password', 'accountName', v); else { const p = kid(smtp, 'password'); if (p) p.remove(); } ch(); })));
      };
      box.append(row('Prihlásenie', check(txt(smtp, 'enableAuthorization') === 'true', (v) => { setTxt(smtp, 'enableAuthorization', v); ch(); drawAuth(); }, 'server vyžaduje meno a heslo')), auth);
      drawAuth();
      box.append(h('h4', {}, 'Príjemcovia'));
      kids(find(m, 'receiverList'), 'receiver').forEach((r, i) => box.append(h('div', { class: 'recv' },
        h('span', { class: 'muted' }, String(i + 1)),
        textIn(txt(r, 'name'), (v) => { setTxt(r, 'name', v); ch(); }, { placeholder: 'meno' }),
        textIn(txt(r, 'emailAddress'), (v) => { setTxt(r, 'emailAddress', v); ch(); }, { placeholder: 'e-mail', type: 'email' }))));
      const snap = find(find(m, 'attachment'), 'snapshot');
      if (snap) box.append(h('h4', {}, 'Príloha'),
        row('Záber z kamery', check(txt(snap, 'enabled') === 'true', (v) => { setTxt(snap, 'enabled', v); ch(); }, 'priložiť k e-mailu')),
        row('Interval (s)', numInput(txt(snap, 'interval') || 2, 1, 10, (v) => { setTxt(snap, 'interval', v); ch(); })));
      box.append(h('p', { class: 'muted' }, 'Heslo kamera nikdy neukáže. Ak pole necháš prázdne, ostane pôvodné heslo. Pri Gmaile treba namiesto bežného hesla použiť heslo aplikácie.'));
      return outer;
    }

    ftpCard() {
      const f = find(this.ftp.documentElement, 'FTPNotification');
      const cap = find(this.ftpCap && this.ftpCap.documentElement, 'FTPNotification');
      const ch = () => { this.dirtyFtp = true; markDirty(); };
      const box = h('div', { class: 'bandbody narrow' }); const outer = band('FTP', 'Nahrávanie záberov pri udalosti na FTP server alebo NAS', box);
      if (!f) { box.append(h('p', { class: 'err' }, 'Kamera neposkytla nastavenia FTP.')); return outer; }
      box.append(row('Adresa servera', textIn(addrGet(f), (v) => { addrSet(f, v); ch(); }, { placeholder: 'napr. 192.168.101.10' })),
        row('Port', numInput(txt(f, 'portNo') || 21, 1, 65535, (v) => { setTxt(f, 'portNo', v); ch(); })));
      const cred = h('div', {});
      const drawCred = () => {
        cred.replaceChildren();
        if (txt(f, 'annoyftp') === 'true') return;
        cred.append(row('Používateľ', textIn(txt(f, 'userName'), (v) => { setTxt(f, 'userName', v); ch(); }, { autocomplete: 'off' })),
          row('Heslo', passIn((v) => { if (v) setAfter(f, 'password', 'userName', v); else { const p = kid(f, 'password'); if (p) p.remove(); } ch(); })));
      };
      if (kid(f, 'annoyftp')) box.append(row('Anonymne', check(txt(f, 'annoyftp') === 'true', (v) => { setTxt(f, 'annoyftp', v); ch(); drawCred(); }, 'bez mena a hesla')));
      box.append(cred); drawCred();
      const up = find(f, 'uploadPath');
      if (up) {
        const capUp = find(cap, 'uploadPath');
        const dirs = h('div', {});
        const RULES = { devName: 'názov kamery', devId: 'číslo kamery', devIp: 'IP adresa kamery', chanName: 'názov kanála', chanId: 'číslo kanála', customize: 'vlastný názov' };
        const rule = (label, ruleTag, nameTag) => {
          const o = opts(kid(capUp, ruleTag)) || [txt(up, ruleTag)];
          dirs.append(row(label, selectL(o.map(x => [x, RULES[x] || x]), txt(up, ruleTag), (v) => { setTxt(up, ruleTag, v); ch(); drawDirs(); })));
          if (txt(up, ruleTag) === 'customize') dirs.append(row('', textIn(txt(up, nameTag), (v) => { setTxt(up, nameTag, v); ch(); }, { placeholder: 'názov priečinka' })));
        };
        const drawDirs = () => {
          dirs.replaceChildren();
          const depth = Number(txt(up, 'pathDepth')) || 0;
          dirs.append(row('Priečinky', selectL([['0', 'ukladať do koreňa'], ['1', 'jeden priečinok'], ['2', 'priečinok a podpriečinok']], String(depth), (v) => { setTxt(up, 'pathDepth', v); ch(); drawDirs(); })));
          if (depth >= 1) rule('Hlavný priečinok', 'topDirNameRule', 'topDirName');
          if (depth >= 2) rule('Podpriečinok', 'subDirNameRule', 'subDirName');
        };
        drawDirs();
        box.append(h('h4', {}, 'Kam ukladať'), dirs);
      }
      if (kid(f, 'uploadPicture')) box.append(row('Nahrávať zábery', check(txt(f, 'uploadPicture') === 'true', (v) => { setTxt(f, 'uploadPicture', v); ch(); }, 'pri udalosti nahrať záber')));
      const iv = kid(f, 'picArchivingInterval');
      if (iv) box.append(row('Interval (s)', numInput(txt(iv), iv.getAttribute('min') || 0, iv.getAttribute('max') || 30, (v) => { iv.textContent = v; ch(); })));
      box.append(h('p', { class: 'muted' }, 'Ak pole s heslom necháš prázdne, ostane pôvodné heslo.'));
      return outer;
    }

    httpCard() {
      const hst = find(this.http.documentElement, 'HttpHostNotification');
      const cap = this.httpCap && this.httpCap.documentElement;
      const ch = () => { this.dirtyHttp = true; markDirty(); };
      const box = h('div', { class: 'bandbody narrow' }); const outer = band('Alarm server (HTTP)', 'Kamera pošle udalosť na tvoj server, napr. Home Assistant alebo Node-RED. Používa ho akcia „Upozorniť centrum“.', box);
      if (!hst) { box.append(h('p', { class: 'err' }, 'Kamera neposkytla nastavenia alarm servera.')); return outer; }
      const proto = opts(find(cap, 'protocolType'));
      if (proto && proto.length > 1) box.append(row('Protokol', select(proto, txt(hst, 'protocolType'), (v) => { setTxt(hst, 'protocolType', v); ch(); })));
      box.append(row('Adresa servera', textIn(addrGet(hst), (v) => { addrSet(hst, v); ch(); }, { placeholder: 'napr. 192.168.101.20' })),
        row('Port', numInput(txt(hst, 'portNo') || 80, 1, 65535, (v) => { setTxt(hst, 'portNo', v); ch(); })),
        row('Cesta (URL)', textIn(txt(hst, 'url'), (v) => { setTxt(hst, 'url', v); ch(); }, { placeholder: 'napr. /api/webhook/kamera' })));
      const am = opts(find(cap, 'httpAuthenticationMethod'));
      if (am && am.length > 1) {
        const cred = h('div', {});
        const drawCred = () => {
          cred.replaceChildren();
          if (txt(hst, 'httpAuthenticationMethod') === 'none') return;
          cred.append(row('Používateľ', textIn(txt(hst, 'userName'), (v) => { setTxt(hst, 'userName', v); ch(); }, { autocomplete: 'off' })),
            row('Heslo', passIn((v) => { if (v) setAfter(hst, 'password', 'userName', v); else { const p = kid(hst, 'password'); if (p) p.remove(); } ch(); })));
        };
        box.append(row('Overenie', selectL(am.map(x => [x, x === 'none' ? 'žiadne' : x === 'base64' ? 'meno a heslo (Basic)' : x]), txt(hst, 'httpAuthenticationMethod'), (v) => { setTxt(hst, 'httpAuthenticationMethod', v); ch(); drawCred(); })), cred);
        drawCred();
      }
      return outer;
    }

    buildSched(it) {
      const doc = it.sched, list = find(doc.documentElement, 'TimeBlockList');
      const max = Number(list.getAttribute('size')) || 8;
      kids(list, 'TimeBlock').forEach(e => e.remove());
      it.grid.forEach((row, d) => {
        const runs = [];
        for (let sl = 0; sl < SLOTS; sl++) if (row[sl] && (sl === 0 || !row[sl - 1])) { let e = sl; while (e < SLOTS && row[e]) e++; runs.push([sl, e]); }
        if (runs.length > max) throw new Error(`${it.ev.name}: ${DAYS[d]} má ${runs.length} úsekov, kamera dovolí najviac ${max}.`);
        for (const [b, e] of runs) {
          const tb = mk(list, 'TimeBlock'); mk(tb, 'dayOfWeek', d + 1);
          const tr = mk(tb, 'TimeRange'); mk(tr, 'beginTime', toHM(b * 30)); mk(tr, 'endTime', toHM(e * 30));
        }
      });
    }
    async save() {
      const out = [];
      for (const it of this.items) {
        if (it.dirtyT) { out.push(`${it.ev.name} akcie ` + await apiPut(it.ev.trigger, it.trig)); it.dirtyT = false; }
        if (it.dirtyS && it.sched) { this.buildSched(it); out.push(`${it.ev.name} plán ` + await apiPut(it.ev.sched, it.sched)); it.dirtyS = false; }
      }
      if (this.dirtyMail) { out.push('e-mail ' + await apiPut('/ISAPI/System/Network/mailing', this.mail)); this.dirtyMail = false; }
      if (this.dirtyFtp) { out.push('FTP ' + await apiPut('/ISAPI/System/Network/ftp', this.ftp)); this.dirtyFtp = false; }
      if (this.dirtyHttp) { out.push('alarm server ' + await apiPut('/ISAPI/Event/notification/httpHosts', this.http)); this.dirtyHttp = false; }
      return out;
    }
  }

  // ===== spoločné pre stránky nastavení =====
  // pás nastavení: vľavo názov a vysvetlenie, vpravo polia
  function band(title, desc, body) {
    const d = Array.isArray(desc) ? desc : [desc];
    return h('section', { class: 'band' },
      h('div', { class: 'bandhead' }, h('h3', {}, title), d.filter(Boolean).map(x => typeof x === 'string' ? h('p', {}, x) : x)),
      body);
  }
  const roRow = (label, value) => row(label, h('span', { class: 'ro' }, value || '–'));
  function xmlDoc(root, fields) {
    const doc = document.implementation.createDocument(NS, root, null);
    doc.documentElement.setAttribute('version', '2.0');
    for (const [k, v] of fields) if (v !== undefined && v !== null && v !== '') mk(doc.documentElement, k, v);
    return doc;
  }
  async function apiSend(method, path, doc) {
    const body = doc ? new XMLSerializer().serializeToString(doc) : undefined;
    if (DRY_RUN) { console.info('[hik-doplnok] SKÚŠKA – neodoslané:', method, path, body ? body.replace(/<(password|loginPassword)>[^<]*/g, '<$1>***') : ''); return 'SKÚŠKA (neodoslané)'; }
    const r = await pfetch(path, { method, credentials: 'include', headers: headers(body ? { 'Content-Type': 'application/xml; charset=UTF-8' } : {}), body });
    const t = await r.text();
    if (!r.ok || /<statusCode>(?![17]<)/.test(t)) throw new ApiError(r.status, statusDetail(t) || ('HTTP ' + r.status));
    return statusDetail(t) || 'OK';
  }
  // heslo pre Hikvision: 8–16 znakov, aspoň dva druhy znakov
  function pwProblem(p) {
    if (p.length < 8 || p.length > 16) return 'Heslo musí mať 8 až 16 znakov.';
    const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^a-zA-Z\d]/].filter(r => r.test(p)).length;
    if (kinds < 2) return 'Heslo musí obsahovať aspoň dva druhy znakov: malé a veľké písmená, číslice, symboly.';
    return null;
  }
  function actionResult(el, promise, okMsg) {
    el.className = 'result'; el.textContent = 'Odosielam…';
    return promise.then((r) => { el.className = 'result ok'; el.textContent = okMsg || ('Hotovo: ' + r); return true; })
      .catch((e) => { el.className = 'result err'; el.textContent = 'Nepodarilo sa: ' + e.message; return false; });
  }

  // ===== E-mail, FTP, alarm server =====
  class NotifyTab extends EventsTab {
    async load() {
      this.mail = await tryGet('/ISAPI/System/Network/mailing');
      this.ftp = await tryGet('/ISAPI/System/Network/ftp');
      this.ftpCap = await tryGet('/ISAPI/System/Network/ftp/capabilities');
      this.http = await tryGet('/ISAPI/Event/notification/httpHosts');
      this.httpCap = await tryGet('/ISAPI/Event/notification/httpHosts/capabilities');
      this.dirtyMail = this.dirtyFtp = this.dirtyHttp = false;
      this.items = [];
    }
    render(p) {
      p.append(h('h2', {}, 'E-mail a FTP'),
        h('p', { class: 'muted' }, 'Kam kamera posiela e-maily, zábery a upozornenia. Ktoré udalosti ich spustia, vyberieš v záložke Udalosti.'));
    }
    main(m) {
      if (this.mail) m.append(this.mailCard());
      if (this.ftp) m.append(this.ftpCard());
      if (this.http) m.append(this.httpCard());
      if (!this.mail && !this.ftp && !this.http) m.append(h('p', { class: 'err' }, 'Kamera neposkytla nastavenia e-mailu ani FTP.'));
    }
  }

  // ===== ROI – oblasti s vyššou kvalitou obrazu =====
  class RoiTab {
    hint = 'Ťahaním po obraze nakreslíš oblasť, ktorú kamera kóduje v lepšej kvalite. Oblasť posunieš ťahaním, veľkosť zmeníš za pravý dolný roh.';
    async load() {
      this.streams = [];
      for (const id of ['101', '102']) {
        const doc = await tryGet(`/ISAPI/Smart/ROI/channels/${id}`);
        if (!doc) continue;
        const caps = await tryGet(`/ISAPI/Smart/ROI/channels/${id}/capabilities`);
        const r = doc.documentElement;
        const nw = Number(txt(find(r, 'normalizedScreenSize'), 'normalizedScreenWidth')) || 1000;
        const nh = Number(txt(find(r, 'normalizedScreenSize'), 'normalizedScreenHeight')) || 1000;
        const regions = kids(find(r, 'ROIRegionList'), 'ROIRegion').map(el => {
          const pts = kids(find(el, 'RegionCoordinatesList'), 'RegionCoordinates').map(c => ({ x: +txt(c, 'positionX') / nw * W, y: H - (+txt(c, 'positionY') / nh * H) }));
          const ok = pts.length >= 3 && pts.some(p => p.x || p.y < H);
          const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
          return { el, rect: ok ? { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) } : null };
        });
        this.streams.push({ id, doc, caps, nw, nh, regions, dirty: false });
      }
      if (!this.streams.length) throw new Error('kamera ROI nepodporuje');
      this.cur = this.streams[0];
    }
    render(p) {
      this.panel = p;
      const st = this.cur, r = st.doc.documentElement;
      const qCap = find(st.caps && st.caps.documentElement, 'qualityLevelOfROI');
      const qmin = Number(qCap && qCap.getAttribute('min')) || 1, qmax = Number(qCap && qCap.getAttribute('max')) || 6;
      const ch = () => { st.dirty = true; markDirty(); };
      p.replaceChildren(h('h3', {}, 'ROI – lepšia kvalita vybranej oblasti'),
        h('p', { class: 'muted' }, 'Kamera v tejto oblasti použije viac dát, napríklad na vchod alebo bránu. Zvyšok obrazu bude o niečo horší, celkový dátový tok sa nemení.'));
      if (this.streams.length > 1) p.append(row('Stream', selectL(this.streams.map(x => [x.id, x.id.endsWith('01') ? 'Hlavný stream' : 'Vedľajší stream']), st.id, (v) => {
        this.cur = this.streams.find(x => x.id === v); this.render(p); this.draw();
      })));
      p.append(row('ROI zapnuté', check(txt(r, 'enabled') === 'true', (v) => { setTxt(r, 'enabled', v); ch(); }, '')));
      st.regions.forEach((rg, i) => {
        p.append(h('h4', {}, st.regions.length > 1 ? `Oblasť ${i + 1}` : 'Oblasť'));
        if (!rg.rect) { p.append(h('p', { class: 'muted' }, 'Zatiaľ nie je nakreslená. Ťahaj myšou po obraze.')); return; }
        p.append(row('Zapnutá', check(txt(rg.el, 'enabled') === 'true', (v) => { setTxt(rg.el, 'enabled', v); ch(); }, '')),
          row('Názov', textIn(txt(rg.el, 'name'), (v) => { setTxt(rg.el, 'name', v); ch(); }, { maxlength: 32 })),
          row('Zlepšenie kvality', slider(qmin, qmax, 1, Number(txt(rg.el, 'qualityLevelOfROI')) || qmin, (v) => { setTxt(rg.el, 'qualityLevelOfROI', v); ch(); })),
          h('div', { class: 'btns' }, h('button', { class: 'ghost small', onclick: () => { rg.rect = null; setTxt(rg.el, 'enabled', false); ch(); this.render(p); this.draw(); } }, 'Zmazať oblasť')));
      });
    }
    overlay(svg) {
      this.g = s('g'); svg.append(this.g); this.draw();
      svg.onpointerdown = (e) => {
        e.preventDefault();
        const st = this.cur, p0 = ptr(e);
        const hit = st.regions.find(rg => rg.rect && p0.x >= rg.rect.x && p0.x <= rg.rect.x + rg.rect.w && p0.y >= rg.rect.y && p0.y <= rg.rect.y + rg.rect.h);
        if (hit) {
          const R = hit.rect, o = { ...R }, corner = p0.x > R.x + R.w - 20 && p0.y > R.y + R.h - 20;
          drag((ev) => {
            const p = ptr(ev), dx = p.x - p0.x, dy = p.y - p0.y;
            if (corner) { R.w = clamp(o.w + dx, 16, W - o.x); R.h = clamp(o.h + dy, 16, H - o.y); }
            else { R.x = clamp(o.x + dx, 0, W - o.w); R.y = clamp(o.y + dy, 0, H - o.h); }
            st.dirty = true; markDirty(); this.draw();
          });
          return;
        }
        const free = st.regions.find(rg => !rg.rect);
        if (!free) { setStatus(`Kamera dovolí najviac ${st.regions.length} oblasť. Najprv ju zmaž alebo posuň.`, 'warn'); return; }
        const R = { x: p0.x, y: p0.y, w: 0, h: 0 }; free.rect = R;
        drag((ev) => { const p = ptr(ev); R.x = Math.min(p0.x, p.x); R.y = Math.min(p0.y, p.y); R.w = Math.abs(p.x - p0.x); R.h = Math.abs(p.y - p0.y); this.draw(); },
          () => { if (R.w < 16 || R.h < 16) free.rect = null; else { setTxt(free.el, 'enabled', true); st.dirty = true; markDirty(); } this.render(this.panel); this.draw(); });
      };
    }
    draw() {
      this.g.replaceChildren();
      this.cur.regions.forEach((rg, i) => {
        if (!rg.rect) return;
        const R = rg.rect;
        this.g.append(s('rect', { x: R.x, y: R.y, width: R.w, height: R.h, class: 'roi' }),
          s('rect', { x: R.x + R.w - 14, y: R.y + R.h - 14, width: 14, height: 14, class: 'roihandle' }));
        const t = s('text', { x: R.x + 8, y: R.y + 22, class: 'roitag' }); t.textContent = txt(rg.el, 'name') || 'ROI ' + (i + 1); this.g.append(t);
      });
    }
    async save() {
      const out = [];
      for (const st of this.streams.filter(x => x.dirty)) {
        for (const rg of st.regions) {
          let list = find(rg.el, 'RegionCoordinatesList');
          if (!list) list = mk(rg.el, 'RegionCoordinatesList');
          kids(list, 'RegionCoordinates').forEach(e => e.remove());
          if (!rg.rect) continue;
          const R = rg.rect, nx = (x) => Math.round(x / W * st.nw), ny = (y) => Math.round((H - y) / H * st.nh);
          for (const [x, y] of [[R.x, R.y + R.h], [R.x + R.w, R.y + R.h], [R.x + R.w, R.y], [R.x, R.y]]) {
            const c = mk(list, 'RegionCoordinates'); mk(c, 'positionX', nx(x)); mk(c, 'positionY', ny(y));
          }
        }
        out.push(`ROI ${st.id} ` + await apiPut(`/ISAPI/Smart/ROI/channels/${st.id}`, st.doc));
        st.dirty = false;
      }
      return out;
    }
  }

  // ===== Sieť =====
  class NetworkTab extends PageTab {
    async load() {
      this.ipPath = '/ISAPI/System/Network/interfaces/1/ipAddress';
      this.ip = await apiGet(this.ipPath);
      this.origIp = txt(this.ip.documentElement, 'ipAddress');
      this.origType = txt(this.ip.documentElement, 'addressingType');
      this.link = await tryGet('/ISAPI/System/Network/interfaces/1/link');
      this.ports = await tryGet('/ISAPI/Security/adminAccesses');
      this.ezviz = await tryGet('/ISAPI/System/Network/EZVIZ');
      this.dirtyIp = this.dirtyPorts = this.dirtyEz = false;
      await this.get('integ', '/ISAPI/System/Network/Integrate', 'ONVIF');
      this.integCap = await tryGet('/ISAPI/System/Network/Integrate/capabilities');
      await this.get('ddns', '/ISAPI/System/Network/DDNS', 'DDNS');
      this.ddnsCap = await tryGet('/ISAPI/System/Network/DDNS/capabilities');
      await this.get('upnp', '/ISAPI/System/Network/UPnP', 'UPnP');
      await this.get('snmp', '/ISAPI/System/Network/SNMP', 'SNMP');
      await this.get('qos', '/ISAPI/System/Network/qos', 'QoS');
      await this.get('pppoe', '/ISAPI/System/Network/PPPoE', 'PPPoE');
      await this.get('logsrv', '/ISAPI/System/logServer', 'server denníka');
      this.onvifOrig = this.root('integ') ? txt(find(this.root('integ'), 'ONVIF'), 'enable') : '';
    }
    render(p) {
      p.append(h('h2', {}, 'Sieť'),
        h('p', { class: 'warn' }, 'Zmena adresy alebo portov odpojí túto stránku aj Frigate. Po uložení otvor kameru na novej adrese a uprav adresu vo Frigate.'));
    }
    overlay(svg) { svg.onpointerdown = null; }
    main(m) {
      const r = this.ip.documentElement;
      const chIp = () => { this.dirtyIp = true; markDirty(); };
      const body = h('div', { class: 'bandbody narrow' });
      const sub = (tag) => { let e = kid(r, tag); if (!e) e = mk(r, tag); return e; };
      const draw = () => {
        body.replaceChildren();
        const dhcp = txt(r, 'addressingType') === 'dynamic';
        body.append(row('Spôsob', selectL([['dynamic', 'automaticky (DHCP)'], ['static', 'pevná adresa']], txt(r, 'addressingType'), (v) => { setTxt(r, 'addressingType', v); chIp(); draw(); })));
        const f = (label, el, tag) => row(label, textIn(txt(el, tag), (v) => { setTxt(el, tag, v.trim()); chIp(); }, { disabled: dhcp, inputmode: 'decimal' }));
        body.append(f('IP adresa', r, 'ipAddress'), f('Maska siete', r, 'subnetMask'), f('Brána', sub('DefaultGateway'), 'ipAddress'),
          f('DNS 1', sub('PrimaryDNS'), 'ipAddress'), f('DNS 2', sub('SecondaryDNS'), 'ipAddress'));
        if (dhcp) body.append(h('p', { class: 'muted' }, 'Pri DHCP adresu prideľuje router. Aby sa adresa kamery nemenila (Frigate ju potrebuje), nastav na routeri rezerváciu alebo tu zvoľ pevnú adresu.'));
        if (this.link) {
          const l = this.link.documentElement;
          body.append(roRow('MAC adresa', txt(l, 'MACAddress')), roRow('Rýchlosť linky', `${txt(l, 'speed')} Mb/s, ${txt(l, 'duplex') === 'full' ? 'plný duplex' : 'polovičný duplex'}`));
          if (txt(l, 'speed') === '10') body.append(h('p', { class: 'warn' }, 'Linka beží len na 10 Mb/s. Hlavný stream môže mať viac, skontroluj kábel alebo port na switchi.'));
        }
      };
      draw();
      m.append(band('IP adresa', 'Adresa, na ktorej je kamera v sieti.', body));

      if (this.ports) {
        const pb = h('div', { class: 'bandbody narrow' });
        const NAMES = { HTTP: 'Webové rozhranie (HTTP)', HTTPS: 'Webové rozhranie (HTTPS)', RTSP: 'Video (RTSP) – používa Frigate', DEV_MANAGE: 'Správa zariadenia (SDK, iVMS)', Bonjour: 'Bonjour' };
        for (const a of kids(this.ports.documentElement, 'AdminAccessProtocol')) {
          const proto = txt(a, 'protocol');
          const ctl = h('div', { class: 'inline' });
          if (kid(a, 'enabled') && proto !== 'HTTP' && proto !== 'RTSP') ctl.append(check(txt(a, 'enabled') === 'true', (v) => { setTxt(a, 'enabled', v); this.dirtyPorts = true; markDirty(); }, 'zapnuté'));
          if (kid(a, 'portNo')) ctl.append(numInput(txt(a, 'portNo'), 1, 65535, (v) => { setTxt(a, 'portNo', v); this.dirtyPorts = true; markDirty(); }));
          pb.append(row(NAMES[proto] || proto, ctl));
        }
        m.append(band('Porty', 'Štandardné hodnoty sú 80, 443, 554 a 8000. Meň ich, len ak vieš prečo.', pb));
      }
      if (this.ezviz) {
        const e = this.ezviz.documentElement, eb = h('div', { class: 'bandbody narrow' });
        eb.append(row('Hik-Connect', check(txt(e, 'enabled') === 'true', (v) => { setTxt(e, 'enabled', v); this.dirtyEz = true; markDirty(); }, 'povoliť prístup cez cloud')),
          roRow('Stav', txt(e, 'registerStatus') === 'true' ? 'pripojená ku cloudu' : 'nepripojená'),
          row('Overovací kód', passIn((v) => { this.ezCode = v; this.dirtyEz = true; markDirty(); })));
        m.append(band('Hik-Connect', 'Vzdialený prístup cez aplikáciu Hik-Connect. Ak kameru sleduješ len cez Frigate, nechaj ho vypnutý.', eb));
      }
      this.services(m);
    }
    services(m) {
      const ig = this.root('integ');
      if (ig) {
        const ch = this.ch('integ'), cap = this.integCap && this.integCap.documentElement, b = h('div', { class: 'bandbody narrow' });
        const on = find(ig, 'ONVIF'), cgi = find(ig, 'CGI'), isapi = find(ig, 'ISAPI');
        if (on) {
          b.append(row('ONVIF', fCheck(on, 'enable', 'zapnutý', ch)));
          const ct = opts(find(find(cap, 'ONVIF'), 'certificateType'));
          if (ct && ct.length > 1) b.append(row('Overovanie ONVIF', fSel(on, 'certificateType', ct.map(x => [x, { digest: 'digest', 'digest/WSSE': 'digest a WSSE (odporúčané)' }[x] || x]), ch)));
          if (kid(on, 'timeVerifyEnabled') || find(find(cap, 'ONVIF'), 'timeVerifyEnabled')) {
            if (!kid(on, 'timeVerifyEnabled')) setAfter(on, 'timeVerifyEnabled', 'certificateType', 'false');
            b.append(row('Kontrola času', fCheck(on, 'timeVerifyEnabled', 'odmietnuť prihlásenie, keď sa čas klienta líši', ch)));
          }
        }
        if (cgi) b.append(row('CGI', fCheck(cgi, 'enable', 'zapnuté (staršie rozhranie pre iné systémy)', ch)));
        if (isapi) b.append(roRow('ISAPI', isOn(isapi, 'enable') ? 'zapnuté, tento nástroj ho potrebuje' : 'vypnuté'));
        b.append(h('p', { class: 'muted' }, 'Frigate a Home Assistant cez ONVIF zisťujú streamy a udalosti. Na samotný obraz stačí RTSP. Používateľov pre ONVIF pridáš v záložke Používatelia.'));
        this.docs.integ.check = () => {
          if (on && this.onvifOrig === 'true' && txt(on, 'enable') !== 'true' && !confirm('Vypnúť ONVIF? Ak ho používa Frigate alebo Home Assistant, prestane im fungovať.')) throw new Error('zrušené');
        };
        m.append(band('ONVIF a ďalšie protokoly', 'Štandardné rozhranie, cez ktoré kameru ovládajú iné systémy.', b));
      }
      const dl = this.root('ddns'), dd = dl && find(dl, 'DDNS');
      if (dd) {
        const ch = this.ch('ddns'), b = h('div', { class: 'bandbody narrow' });
        const prov = capOpts(this.ddnsCap && this.ddnsCap.documentElement, 'provider') || [txt(dd, 'provider')];
        const sa = find(dd, 'serverAddress');
        b.append(row('DDNS', fCheck(dd, 'enabled', 'zapnuté', ch)),
          row('Služba', fSel(dd, 'provider', prov.map(x => [x, x]), ch)));
        if (sa) b.append(row('Server služby', textIn(addrGet(sa), (v) => { addrSet(sa, v); ch(); })));
        b.append(row('Doménové meno', fText(dd, 'deviceDomainName', ch, { placeholder: 'napr. mojakamera.dyndns.org' })),
          row('Používateľ', fText(dd, 'userName', ch, { autocomplete: 'off' })),
          row('Heslo', fPass(dd, 'password', 'userName', ch)));
        if (kid(dd, 'portNo')) b.append(row('Port', fNum(dd, 'portNo', 0, 65535, ch)));
        m.append(band('DDNS', 'Stále meno kamery na internete, aj keď sa verejná IP adresa mení. Potrebné len pri prístupe zvonku cez presmerovanie portov.', b));
      }
      const up = this.root('upnp');
      if (up) {
        const ch = this.ch('upnp'), b = h('div', { class: 'bandbody narrow' }), ports = find(up, 'ports');
        const pl = h('div', {});
        const drawPorts = () => {
          pl.replaceChildren();
          if (!ports || !isOn(up, 'enabled')) return;
          const manual = txt(ports, 'natType') === 'manual';
          if (kid(ports, 'natType')) pl.append(row('Porty na routeri', fSel(ports, 'natType', [['auto', 'automaticky'], ['manual', 'ručne']], ch, drawPorts)));
          for (const pt of ports.getElementsByTagName('port')) {
            const ctl = h('div', { class: 'inline' }, fCheck(pt, 'enabled', 'otvoriť', ch));
            if (manual) ctl.append(fNum(pt, 'externalPort', 1, 65535, ch)); else ctl.append(h('span', { class: 'ro' }, txt(pt, 'externalPort')));
            pl.append(row(txt(pt, 'internalPort').toUpperCase(), ctl));
          }
        };
        b.append(row('UPnP', fCheck(up, 'enabled', 'zapnuté', ch, drawPorts)), pl,
          h('p', { class: 'warn' }, 'UPnP môže otvoriť porty kamery do internetu. Ak kameru sleduješ len doma cez Frigate, nechaj ho vypnuté.'));
        drawPorts();
        m.append(band('UPnP', 'Kamera sama požiada router o presmerovanie portov.', b));
      }
      const sn = this.root('snmp');
      if (sn) {
        const ch = this.ch('snmp'), b = h('div', { class: 'bandbody narrow' });
        for (const [tag, name] of [['SNMPv1c', 'SNMP v1'], ['SNMPv2c', 'SNMP v2c']]) {
          const v = find(sn, tag);
          if (!v) continue;
          const det = h('div', {});
          const drawDet = () => {
            det.replaceChildren();
            if (!isOn(v, 'enabled')) return;
            const rcv = find(v, 'ReceiverAddress');
            det.append(row('Komunita na čítanie', fText(v, 'readCommunity', ch, { autocomplete: 'off' })),
              row('Komunita na zápis', fText(v, 'writeCommunity', ch, { autocomplete: 'off' })));
            if (rcv) det.append(row('Príjemca trapov', textIn(addrGet(rcv), (x) => { addrSet(rcv, x); ch(); }, { placeholder: 'IP adresa servera' })),
              row('Port trapov', fNum(rcv, 'portNo', 1, 65535, ch)));
          };
          b.append(h('h4', {}, name), row('Zapnuté', fCheck(v, 'enabled', '', ch, drawDet)), det);
          drawDet();
        }
        if (kid(sn, 'listenPort')) b.append(h('h4', {}, 'Spoločné'), row('Port SNMP', fNum(sn, 'listenPort', 1, 65535, ch)));
        const v3 = find(sn, 'SNMPAdvanced');
        if (v3) b.append(roRow('SNMP v3', isOn(v3, 'enabled') ? 'zapnuté' : 'vypnuté'), h('p', { class: 'muted' }, 'SNMP v3 s používateľmi a šifrovaním nastavíš v pôvodnom rozhraní.'));
        b.append(h('p', { class: 'muted' }, 'SNMP slúži na sledovanie zariadení, napr. v Zabbixe alebo LibreNMS. Ak ho nepoužívaš, nechaj ho vypnuté. Komunity „public“ a „private“ sú všeobecne známe, zmeň ich.'));
        m.append(band('SNMP', 'Monitorovanie kamery zo servera.', b));
      }
      const qs = this.root('qos');
      if (qs) {
        const ch = this.ch('qos'), b = h('div', { class: 'bandbody narrow' });
        const NAMES = { video: 'Video a zvuk', commandcontrol: 'Udalosti a príkazy', devicemanagement: 'Správa zariadenia' };
        for (const d of kids(qs, 'DSCP')) b.append(row(NAMES[txt(d, 'trafficType')] || txt(d, 'trafficType'), fNum(d, 'priorityValue', 0, 63, ch)));
        b.append(h('p', { class: 'muted' }, 'Hodnota DSCP 0 až 63. Väčšina domácich sietí ju ignoruje. Meň ju, len ak máš na switchi nastavenú prioritu prevádzky.'));
        m.append(band('Priorita v sieti (QoS)', 'Označenie paketov, aby ich sieť mohla uprednostniť.', b));
      }
      const pp = this.root('pppoe'), pe = pp && find(pp, 'PPPoE');
      if (pe) {
        const ch = this.ch('pppoe'), b = h('div', { class: 'bandbody narrow' });
        b.append(row('PPPoE', fCheck(pe, 'enabled', 'zapnuté', ch)),
          row('Používateľ', fText(pe, 'userName', ch, { autocomplete: 'off' })),
          row('Heslo', fPass(pe, 'password', 'userName', ch)),
          h('p', { class: 'warn' }, 'Len keď je kamera pripojená priamo k DSL modemu bez routera. Za routerom PPPoE kameru odpojí zo siete.'));
        this.docs.pppoe.check = () => { if (isOn(pe, 'enabled') && !confirm('Zapnúť PPPoE? Kamera za routerom tým stratí spojenie so sieťou.')) throw new Error('zrušené'); };
        m.append(band('PPPoE', 'Pripojenie k internetu cez poskytovateľa bez routera.', b));
      }
      const ls = this.root('logsrv');
      if (ls) {
        const ch = this.ch('logsrv'), b = h('div', { class: 'bandbody narrow' });
        b.append(row('Odosielanie', fCheck(ls, 'enabled', 'posielať denník na server', ch)),
          row('Adresa servera', textIn(addrGet(ls), (v) => { addrSet(ls, v); ch(); }, { placeholder: 'napr. 192.168.101.20' })),
          row('Port', fNum(ls, 'portNo', 1, 65535, ch)));
        if (kid(ls, 'transmissionEncryption')) b.append(row('Šifrovanie', fCheck(ls, 'transmissionEncryption', 'šifrovaný prenos (TLS)', ch)));
        b.append(h('p', { class: 'muted' }, 'Hodí sa, keď kamera nemá pamäťovú kartu a denník si inak nepamätá.'));
        m.append(band('Server denníka', 'Kamera posiela záznamy z denníka na vzdialený server (syslog).', b));
      }
    }
    async save() {
      const out = [];
      const r = this.ip.documentElement;
      if (this.dirtyIp) {
        const newIp = txt(r, 'ipAddress'), type = txt(r, 'addressingType');
        if (type === 'static' && !isIP(newIp)) throw new Error('IP adresa nie je platná.');
        const moved = type !== this.origType || newIp !== this.origIp;
        if (moved && !confirm(type === 'static' ? `Kamera sa presunie na adresu ${newIp}. Táto stránka sa odpojí a vo Frigate treba adresu zmeniť. Uložiť?` : 'Kamera si vypýta adresu od routera a môže dostať inú. Táto stránka sa môže odpojiť. Uložiť?')) throw new Error('zrušené');
      }
      if (this.dirtyPorts && !confirm('Zmena portov môže odpojiť túto stránku aj Frigate. Uložiť?')) throw new Error('zrušené');
      if (this.dirtyEz) {
        const doc = this.ezviz.cloneNode(true), vc = find(doc.documentElement, 'verificationCode');
        if (this.ezCode) vc.textContent = this.ezCode; else if (vc) vc.remove();
        out.push('Hik-Connect ' + await apiPut('/ISAPI/System/Network/EZVIZ', doc)); this.dirtyEz = false;
      }
      if (this.dirtyPorts) { out.push('porty ' + await apiPut('/ISAPI/Security/adminAccesses', this.ports)); this.dirtyPorts = false; }
      await this.saveDocs(out);
      if (this.dirtyIp) { out.push('IP adresa ' + await apiPut(this.ipPath, this.ip)); this.dirtyIp = false; }
      return out;
    }
  }

  // ===== Čas a NTP =====
  // Hikvision zapisuje pásmo ako POSIX: "CST-1:00:00" = UTC+1, prípadne s letným časom za "DST"
  const TZ_CE = 'CST-1:00:00DST01:00:00,M3.5.0/02:00:00,M10.5.0/03:00:00';
  function tzOffsetH(tz) { const m = /^[A-Z]*([+-]?)(\d+)(?::(\d+))?/.exec(tz || ''); if (!m) return null; return (m[1] === '-' ? 1 : -1) * (Number(m[2]) + Number(m[3] || 0) / 60); }
  function tzLabel(tz) {
    if (tz === TZ_CE) return 'Slovensko a stredná Európa (UTC+1, letný čas)';
    const o = tzOffsetH(tz); if (o == null) return tz;
    const s = (o >= 0 ? '+' : '−') + Math.floor(Math.abs(o)) + (Math.abs(o) % 1 ? ':' + String(Math.round(Math.abs(o) % 1 * 60)).padStart(2, '0') : '');
    return `UTC${s}` + (/DST/.test(tz) ? ', letný čas' : ', bez letného času');
  }
  function localIso(d) {
    const p = (n) => String(n).padStart(2, '0'), o = -d.getTimezoneOffset();
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}${o >= 0 ? '+' : '-'}${p(Math.floor(Math.abs(o) / 60))}:${p(Math.abs(o) % 60)}`;
  }
  class TimeTab {
    async load() {
      this.time = await apiGet('/ISAPI/System/time');
      this.cap = await tryGet('/ISAPI/System/time/capabilities');
      this.ntp = await tryGet('/ISAPI/System/time/ntpServers');
      this.loadedAt = Date.now();
      this.syncNow = false; this.dirtyT = this.dirtyN = false;
    }
    render(p) { p.append(h('h2', {}, 'Čas'), h('p', { class: 'muted' }, 'Čas kamery sa vpisuje do obrazu a do záznamov. Frigate si čas udalostí meria sám, ale rozdiel v obraze mätie.')); }
    overlay(svg) { svg.onpointerdown = null; }
    main(m) {
      const r = this.time.documentElement;
      const ch = () => { this.dirtyT = true; markDirty(); };
      const camTxt = txt(r, 'localTime'), cam = new Date(camTxt);
      const diff = Math.round((cam.getTime() - this.loadedAt) / 1000);
      const camOff = tzOffsetH(txt(r, 'timeZone')), pcOff = -new Date().getTimezoneOffset() / 60;
      const status = h('div', { class: 'bandbody narrow' },
        roRow('Kamera', camTxt.replace('T', ' ')),
        roRow('Tento počítač', localIso(new Date(this.loadedAt)).replace('T', ' ')));
      if (Math.abs(diff) > 60) status.append(h('p', { class: 'warn' }, `Hodiny kamery sa líšia o ${Math.abs(diff) >= 3600 ? Math.round(Math.abs(diff) / 360) / 10 + ' h' : Math.abs(diff) + ' s'}.`));
      if (camOff != null && camOff !== pcOff && !/DST/.test(txt(r, 'timeZone'))) status.append(h('p', { class: 'warn' }, `Pásmo kamery je ${tzLabel(txt(r, 'timeZone'))}, počítač má UTC${pcOff >= 0 ? '+' : ''}${pcOff}. Nastav pásmo nižšie.`));
      m.append(band('Aktuálny čas', 'Porovnanie hodín kamery a tohto počítača v čase načítania stránky.', status));

      const zb = h('div', { class: 'bandbody narrow' });
      const cur = txt(r, 'timeZone');
      const list = [[TZ_CE, tzLabel(TZ_CE)]];
      for (let o = -12; o <= 14; o++) { const tz = `CST${o > 0 ? '-' : '+'}${Math.abs(o)}:00:00`; list.push([tz, tzLabel(tz)]); }
      if (!list.some(([v]) => v === cur)) list.unshift([cur, 'Súčasné: ' + tzLabel(cur)]);
      zb.append(row('Pásmo', selectL(list, cur, (v) => { setTxt(r, 'timeZone', v); ch(); })));
      if (cur !== TZ_CE) zb.append(h('p', { class: 'muted' }, 'Pre Slovensko zvoľ prvú možnosť. Kamera si potom sama prepne letný a zimný čas.'));
      m.append(band('Časové pásmo', 'Podľa pásma kamera počíta miestny čas.', zb));

      const sb = h('div', { class: 'bandbody narrow' });
      const modes = opts(find(this.cap && this.cap.documentElement, 'timeMode')) || ['NTP', 'manual'];
      const ntpEl = this.ntp && find(this.ntp.documentElement, 'NTPServer');
      const draw = () => {
        sb.replaceChildren(row('Spôsob', selectL(modes.map(x => [x, x === 'NTP' ? 'automaticky zo servera (NTP)' : x === 'manual' ? 'ručne' : x]), txt(r, 'timeMode'), (v) => { setTxt(r, 'timeMode', v); ch(); draw(); })));
        if (txt(r, 'timeMode') === 'NTP' && ntpEl) {
          const chN = () => { this.dirtyN = true; markDirty(); };
          sb.append(row('NTP server', textIn(addrGet(ntpEl), (v) => { addrSet(ntpEl, v); chN(); }, { placeholder: 'napr. sk.pool.ntp.org' })),
            row('Port', numInput(txt(ntpEl, 'portNo') || 123, 1, 65535, (v) => { setTxt(ntpEl, 'portNo', v); chN(); })),
            row('Synchronizovať každých', h('div', { class: 'inline' }, numInput(txt(ntpEl, 'synchronizeInterval') || 1440, 1, 10080, (v) => { setTxt(ntpEl, 'synchronizeInterval', v); chN(); }), h('span', { class: 'muted' }, 'minút'))),
            h('p', { class: 'muted' }, 'Ak máš doma vlastný NTP server (napr. router alebo Home Assistant), zadaj ho sem. Kamera potom nepotrebuje internet.'));
        } else if (txt(r, 'timeMode') === 'manual') {
          sb.append(row('Hodiny', h('div', { class: 'inline' }, h('button', { class: 'ghost', onclick: () => ch() }, 'Nastaviť podľa tohto počítača'))),
            h('p', { class: 'muted' }, 'V ručnom režime sa pri každom uložení hodiny kamery nastavia podľa tohto počítača, aj keď meníš len pásmo.'));
        }
      };
      draw();
      m.append(band('Nastavenie hodín', 'Odporúčam NTP, hodiny sa potom nerozchádzajú.', sb));
    }
    async save() {
      const out = [];
      if (this.dirtyT) {
        const doc = this.time.cloneNode(true), r = doc.documentElement, lt = kid(r, 'localTime');
        // V ručnom režime kamera bez localTime uloženie odmietne, preto posielame aktuálny čas počítača.
        // Pri NTP ho vynecháme, inak by sa hodiny vrátili na čas z načítania stránky.
        if (txt(r, 'timeMode') === 'manual') setTxt(r, 'localTime', localIso(new Date()));
        else if (lt) lt.remove();
        out.push('čas ' + await apiPut('/ISAPI/System/time', doc)); this.dirtyT = false; this.syncNow = false;
      }
      if (this.dirtyN && this.ntp) { out.push('NTP ' + await apiPut('/ISAPI/System/time/ntpServers', this.ntp)); this.dirtyN = false; }
      return out;
    }
  }

  // ===== Používatelia =====
  const LEVELS = { Administrator: 'správca', Operator: 'operátor', Viewer: 'divák' };
  class UsersTab {
    readOnly = true;
    async load() {
      this.users = await apiGet('/ISAPI/Security/users');
      this.perms = await tryGet('/ISAPI/Security/UserPermission');
      this.onvif = await tryGet('/ISAPI/Security/ONVIF/users');
      this.onvifCap = await tryGet('/ISAPI/Security/ONVIF/users/capabilities');
    }
    render(p) {
      p.append(h('h2', {}, 'Používatelia'),
        h('p', { class: 'muted' }, 'Zmeny tu sa vykonajú hneď po kliknutí na tlačidlo. Ak Frigate používa niektorého z týchto používateľov, po zmene hesla ho uprav aj v konfigurácii Frigate.'));
    }
    overlay(svg) { svg.onpointerdown = null; }
    main(m) {
      const list = kids(this.users.documentElement, 'User');
      const maxId = Math.max(0, ...list.map(u => Number(txt(u, 'id')) || 0));
      for (const u of list) m.append(this.userBand(u));
      m.append(this.addBand(maxId + 1));
      if (this.onvif) m.append(this.onvifBand());
    }
    // práva používateľa, ktorý nie je správca
    permBox(id) {
      const up = this.perms && kids(this.perms.documentElement, 'UserPermission').find(x => txt(x, 'userID') === id);
      const rp = up && kid(up, 'remotePermission');
      if (!rp) return null;
      const NAMES = { preview: 'živý obraz', playBack: 'prehrávanie záznamov', record: 'ručné nahrávanie', ptzControl: 'ovládanie otáčania (PTZ)',
        upgrade: 'aktualizácia firmvéru', parameterConfig: 'zmena nastavení', restartOrShutdown: 'reštart', logOrStateCheck: 'denník a stav',
        voiceTalk: 'obojsmerný zvuk', transParentChannel: 'sériový port', contorlLocalOut: 'ovládanie výstupov', alarmOutOrUpload: 'poplachové výstupy a hlásenia' };
      const res = h('div', { class: 'result' });
      const box = h('div', { class: 'perms' });
      for (const el of [...rp.children].filter(e => !e.children.length && /^(true|false)$/.test(e.textContent.trim()))) {
        box.append(check(el.textContent.trim() === 'true', (v) => {
          el.textContent = v;
          // rovnaké právo aj pre kanál 1
          for (const vc of rp.getElementsByTagName('videoChannelPermission')) if (kid(vc, el.localName)) setTxt(vc, el.localName, v);
        }, NAMES[el.localName] || el.localName));
      }
      return [h('h4', {}, 'Práva'), box, h('div', { class: 'btns' }, h('button', { class: 'ghost', onclick: () => {
        actionResult(res, apiSend('PUT', '/ISAPI/Security/UserPermission/' + txt(up, 'id'), docOf(up)), 'Práva sú uložené.');
      } }, 'Uložiť práva')), res];
    }
    onvifBand() {
      const body = h('div', { class: 'bandbody narrow' }), res = h('div', { class: 'result' });
      const list = kids(this.onvif.documentElement, 'User');
      const TYPES = { mediaUser: 'len obraz (pre Frigate)', operator: 'operátor', administrator: 'správca' };
      const capT = capOpts(this.onvifCap && this.onvifCap.documentElement, 'userType') || Object.keys(TYPES);
      const pl = find(this.onvifCap && this.onvifCap.documentElement, 'passwordLen');
      const pmax = Number(pl && pl.getAttribute('max')) || 16;
      if (!list.length) body.append(h('p', { class: 'muted' }, 'Zatiaľ žiadny používateľ ONVIF.'));
      for (const u of list) {
        const id = txt(u, 'id'), name = txt(u, 'userName');
        body.append(h('div', { class: 'recv onvifu' }, h('b', {}, name), h('span', { class: 'muted' }, TYPES[txt(u, 'userType')] || txt(u, 'userType')),
          h('button', { class: 'ghost small', onclick: () => {
            if (!confirm(`Zmazať používateľa ONVIF ${name}? Ak ho používa Frigate, prestane mu ONVIF fungovať.`)) return;
            actionResult(res, apiSend('DELETE', '/ISAPI/Security/ONVIF/users/' + id), 'Používateľ ONVIF je zmazaný.').then(ok => { if (ok && !DRY_RUN) switchTab('users', true); });
          } }, 'Zmazať')));
      }
      const name = h('input', { type: 'text', maxlength: 32, autocomplete: 'off' });
      const pw = h('input', { type: 'password', autocomplete: 'new-password', maxlength: pmax }), pw2 = h('input', { type: 'password', autocomplete: 'new-password', maxlength: pmax });
      let type = capT.includes('mediaUser') ? 'mediaUser' : capT[0];
      const nextId = Math.max(0, ...list.map(u => Number(txt(u, 'id')) || 0)) + 1;
      body.append(h('h4', {}, 'Nový používateľ ONVIF'), row('Meno', name), row('Typ', selectL(capT.map(t => [t, TYPES[t] || t]), type, (v) => { type = v; })),
        row('Heslo', pw), row('Zopakuj heslo', pw2),
        h('div', { class: 'btns' }, h('button', { class: 'primary', onclick: () => {
          const err = !name.value.trim() ? 'Zadaj meno.' : !pw.value ? 'Zadaj heslo.' : pw.value !== pw2.value ? 'Heslá sa nezhodujú.' : null;
          if (err) { res.className = 'result err'; res.textContent = err; return; }
          const doc = xmlDoc('User', [['id', nextId], ['userName', name.value.trim()], ['password', pw.value], ['userType', type]]);
          actionResult(res, apiSend('POST', '/ISAPI/Security/ONVIF/users', doc), 'Používateľ ONVIF je pridaný.').then(ok => { if (ok && !DRY_RUN) switchTab('users', true); });
        } }, 'Pridať používateľa ONVIF')), res,
        h('p', { class: 'muted' }, 'ONVIF má vlastných používateľov, oddelených od prihlásenia do kamery. ONVIF zapneš v záložke Sieť.'));
      return band('Používatelia ONVIF', 'Prihlásenie pre Frigate, Home Assistant a iné systémy cez ONVIF.', body);
    }
    pwFields(withLogin) {
      const f = { pw: h('input', { type: 'password', autocomplete: 'new-password' }), pw2: h('input', { type: 'password', autocomplete: 'new-password' }),
        login: h('input', { type: 'password', autocomplete: 'current-password', placeholder: 'tvoje súčasné heslo' }) };
      f.rows = [row('Nové heslo', f.pw), row('Zopakuj heslo', f.pw2)];
      if (withLogin) f.rows.push(row('Overenie', f.login));
      f.check = () => { if (f.pw.value !== f.pw2.value) return 'Heslá sa nezhodujú.'; return pwProblem(f.pw.value); };
      return f;
    }
    userBand(u) {
      const id = txt(u, 'id'), name = txt(u, 'userName'), level = txt(u, 'userLevel');
      const body = h('div', { class: 'bandbody narrow' });
      const res = h('div', { class: 'result' });
      const f = this.pwFields(true);
      body.append(roRow('Úroveň', LEVELS[level] || level), h('h4', {}, 'Zmena hesla'), ...f.rows,
        h('p', { class: 'muted' }, 'Overenie: heslo, ktorým si sa prihlásil do kamery. Novšie kamery ho vyžadujú.'),
        h('div', { class: 'btns' },
          h('button', { class: 'primary', onclick: () => {
            const prob = f.check(); if (prob) { res.className = 'result err'; res.textContent = prob; return; }
            const doc = xmlDoc('User', [['id', id], ['userName', name], ['password', f.pw.value], ['userLevel', level], ['loginPassword', f.login.value]]);
            actionResult(res, apiSend('PUT', '/ISAPI/Security/users/' + id, doc), 'Heslo je zmenené.').then(ok => { if (ok) { f.pw.value = f.pw2.value = f.login.value = ''; } });
          } }, 'Zmeniť heslo'),
          id !== '1' && h('button', { class: 'danger', onclick: () => {
            if (!confirm(`Zmazať používateľa ${name}? Toto sa nedá vrátiť.`)) return;
            actionResult(res, apiSend('DELETE', '/ISAPI/Security/users/' + id), 'Používateľ je zmazaný.').then(ok => { if (ok && !DRY_RUN) switchTab('users', true); });
          } }, 'Zmazať používateľa')),
        res);
      const perm = id !== '1' ? this.permBox(id) : null;
      if (perm) body.append(...perm);
      return band(name, id === '1' ? 'Hlavný správca kamery. Nedá sa zmazať.' : '', body);
    }
    addBand(nextId) {
      const body = h('div', { class: 'bandbody narrow' }), res = h('div', { class: 'result' });
      const name = h('input', { type: 'text', maxlength: 32, autocomplete: 'off' });
      let level = 'Viewer';
      const f = this.pwFields(true);
      body.append(row('Meno', name), row('Úroveň', selectL([['Viewer', 'divák – len sleduje obraz'], ['Operator', 'operátor – sleduje a ovláda']], level, (v) => { level = v; })), ...f.rows,
        h('div', { class: 'btns' }, h('button', { class: 'primary', onclick: () => {
          if (!name.value.trim()) { res.className = 'result err'; res.textContent = 'Zadaj meno.'; return; }
          const prob = f.check(); if (prob) { res.className = 'result err'; res.textContent = prob; return; }
          const doc = xmlDoc('User', [['id', nextId], ['userName', name.value.trim()], ['password', f.pw.value], ['userLevel', level], ['loginPassword', f.login.value]]);
          actionResult(res, apiSend('POST', '/ISAPI/Security/users', doc), 'Používateľ je pridaný.').then(ok => { if (ok && !DRY_RUN) switchTab('users', true); });
        } }, 'Pridať používateľa')), res);
      return band('Nový používateľ', 'Pre Frigate je dobré mať samostatného používateľa s úrovňou divák. Ak heslo unikne, nikto s ním kameru neprenastaví.', body);
    }
    async save() { return []; }
  }

  // ===== Úložisko =====
  class StorageTab {
    async load() {
      this.storage = await tryGet('/ISAPI/ContentMgmt/Storage');
      this.hdd = await tryGet('/ISAPI/ContentMgmt/Storage/hdd');
      this.track = await tryGet('/ISAPI/ContentMgmt/record/tracks/101');
      this.snap = await tryGet('/ISAPI/Snapshot/channels/1');
      this.snapCap = await tryGet('/ISAPI/Snapshot/channels/1/capabilities');
      this.dirtyTrack = this.dirtySnap = false;
      this.block = this.track && find(this.track.documentElement, 'ScheduleBlock');
      if (this.block) this.plan = this.parsePlan();
    }
    parsePlan() {
      const g = DAYS.map(() => Array(SLOTS).fill(''));
      for (const a of kids(this.block, 'ScheduleAction')) {
        const st = kid(a, 'ScheduleActionStartTime'), en = kid(a, 'ScheduleActionEndTime');
        const d = DAY_EN.indexOf(txt(st, 'DayOfWeek'));
        if (d < 0) continue;
        const acts = kid(a, 'Actions');
        const mode = txt(acts, 'Record') === 'true' ? (txt(acts, 'ActionRecordingMode') || 'CMR') : '';
        const b = Math.floor(toMin(txt(st, 'TimeOfDay')) / 30);
        const e = txt(en, 'DayOfWeek') === txt(st, 'DayOfWeek') ? Math.ceil(toMin(txt(en, 'TimeOfDay')) / 30) : SLOTS;
        for (let sl = b; sl < Math.min(e, SLOTS); sl++) g[d][sl] = mode;
      }
      return g;
    }
    buildPlan() {
      const max = Number(this.block.getAttribute('ScheduleActionSize')) || 8;
      kids(this.block, 'ScheduleAction').forEach(e => e.remove());
      this.plan.forEach((r, d) => {
        const runs = [];
        for (let sl = 0; sl < SLOTS; sl++) if (r[sl] && (sl === 0 || r[sl - 1] !== r[sl])) { let e = sl; while (e < SLOTS && r[e] === r[sl]) e++; runs.push([sl, e, r[sl]]); }
        if (runs.length > max) throw new Error(`Plán nahrávania: ${DAYS[d]} má ${runs.length} úsekov, kamera dovolí najviac ${max}.`);
        runs.forEach(([b, e, mode], i) => {
          const a = mk(this.block, 'ScheduleAction'); mk(a, 'id', i + 1);
          const st = mk(a, 'ScheduleActionStartTime'); mk(st, 'DayOfWeek', DAY_EN[d]); mk(st, 'TimeOfDay', toHM(b * 30) + ':00');
          const en = mk(a, 'ScheduleActionEndTime'); mk(en, 'DayOfWeek', DAY_EN[d]); mk(en, 'TimeOfDay', e === SLOTS ? '24:00' : toHM(e * 30) + ':00');
          mk(a, 'ScheduleDSTEnable', 'false'); mk(a, 'Description', 'nothing');
          const ac = mk(a, 'Actions'); mk(ac, 'Record', 'true'); mk(ac, 'ActionRecordingMode', mode);
        });
      });
    }
    render(p) { p.append(h('h2', {}, 'Nahrávanie'), h('p', { class: 'muted' }, 'Nahrávanie a zábery priamo v kamere. Frigate nahráva sám, toto je len záloha pre prípad výpadku servera.')); }
    overlay(svg) { svg.onpointerdown = null; }
    main(m) {
      const cb = h('div', { class: 'bandbody narrow' });
      const disks = this.hdd ? [...this.hdd.documentElement.getElementsByTagName('hdd')] : [];
      if (!this.hdd) cb.append(h('p', {}, 'Táto kamera pamäťovú kartu nepodporuje.'));
      else if (!disks.length) cb.append(h('p', {}, 'V kamere nie je vložená pamäťová karta.'));
      for (const d of disks) {
        const id = txt(d, 'id'), cap = Number(txt(d, 'capacity')), free = Number(txt(d, 'freeSpace'));
        const res = h('div', { class: 'result' });
        cb.append(h('h4', {}, `Karta ${id}`),
          roRow('Stav', { ok: 'v poriadku', unformatted: 'nenaformátovaná', error: 'chyba', idle: 'nečinná' }[txt(d, 'status')] || txt(d, 'status')),
          roRow('Kapacita', cap ? `${(cap / 1024).toFixed(1)} GB, voľné ${(free / 1024).toFixed(1)} GB` : '–'),
          h('div', { class: 'btns' }, h('button', { class: 'danger', onclick: () => {
            if (!confirm('Naformátovať kartu? Zmažú sa všetky záznamy na nej.')) return;
            actionResult(res, apiSend('PUT', `/ISAPI/ContentMgmt/Storage/hdd/${id}/format`), 'Formátovanie začalo.');
          } }, 'Naformátovať kartu')), res);
      }
      m.append(band('Pamäťová karta', 'Karta microSD v kamere.', cb));

      const nas = this.storage && find(this.storage.documentElement, 'nasList');
      const nb = h('div', { class: 'bandbody narrow' });
      if (nas) nb.append(h('p', {}, `Kamera vie nahrávať na sieťový disk (${(opts(find(nas, 'supportMountType')) || []).join(', ')}).`),
        h('p', { class: 'muted' }, 'Sieťový disk nastavíš v pôvodnom rozhraní: Úložisko → Správa úložiska → Sieťový disk. Táto stránka funguje aj bez pluginu.'));
      else nb.append(h('p', {}, 'Táto kamera nahrávanie na sieťový disk nepodporuje.'));
      m.append(band('Sieťový disk (NAS)', 'Nahrávanie na NAS cez NFS alebo SMB.', nb));

      if (this.track) {
        const t = this.track.documentElement, tb = h('div', { class: 'bandbody narrow' });
        const ch = () => { this.dirtyTrack = true; markDirty(); };
        if (kid(t, 'Enable')) tb.append(row('Nahrávanie', check(txt(t, 'Enable') === 'true', (v) => { setTxt(t, 'Enable', v); ch(); }, 'zapnuté')));
        if (kid(t, 'LoopEnable')) tb.append(row('Keď sa miesto minie', check(txt(t, 'LoopEnable') === 'true', (v) => { setTxt(t, 'LoopEnable', v); ch(); }, 'prepisovať najstaršie záznamy')));
        m.append(band('Nahrávanie v kamere', 'Či kamera nahráva a čo robí, keď sa karta zaplní.', tb));
        if (this.block) {
          const modes = [['CMR', 'nepretržite', 'a'], ['MOTION', 'pri pohybe', 'b'], ['AllEvent', 'pri akejkoľvek udalosti', 'c']];
          for (const r of this.plan) for (const v of r) if (v && !modes.some(x => x[0] === v)) modes.push([v, v, 'x']);
          const pb = h('div', { class: 'bandbody' }, modeSchedule(this.plan, modes, ch));
          pb.append(h('p', { class: 'muted' }, 'Pri pohybe kamera nahráva, len keď je zapnutá detekcia pohybu a pri udalosti zaškrtnutá akcia „Spustiť nahrávanie“ (záložka Udalosti).'));
          m.append(band('Plán nahrávania', 'Kedy a pri čom kamera nahráva.', pb));
        }
      }
      if (this.snap) m.append(this.snapBand());
    }
    snapBand() {
      const r = this.snap.documentElement, cap = this.snapCap && this.snapCap.documentElement;
      const ch = () => { this.dirtySnap = true; markDirty(); };
      const b = h('div', { class: 'bandbody narrow' });
      const QL = { 40: 'nízka', 60: 'stredná', 80: 'vysoká', 90: 'najvyššia' };
      const part = (tag, title, desc, withCount) => {
        const el = kid(r, tag), cc = el && find(el, 'compress'), capEl = cap && kid(cap, tag), capC = capEl && find(capEl, 'compress');
        if (!el || !cc) return;
        const det = h('div', {});
        const drawDet = () => {
          det.replaceChildren();
          if (!isOn(el, 'enabled')) return;
          const iv = capC && find(capC, 'captureInterval');
          const minS = Math.max(1, Math.ceil((Number(iv && iv.getAttribute('min')) || 1000) / 1000)), maxS = Math.floor((Number(iv && iv.getAttribute('max')) || 604800000) / 1000);
          det.append(row('Interval (s)', numInput(Math.max(minS, Math.round(Number(txt(cc, 'captureInterval')) / 1000)), minS, maxS, (v) => { setTxt(cc, 'captureInterval', v * 1000); ch(); })));
          if (withCount) { const cn = capC && find(capC, 'captureNumber'); det.append(row('Počet záberov', numInput(Number(txt(cc, 'captureNumber')) || 4, (cn && cn.getAttribute('min')) || 1, (cn && cn.getAttribute('max')) || 120, (v) => { setTxt(cc, 'captureNumber', v); ch(); }))); }
          const q = opts(capC && find(capC, 'quality'));
          if (q && q.length > 1) det.append(row('Kvalita', fSel(cc, 'quality', q.map(x => [x, QL[x] || x]), ch)));
          det.append(roRow('Rozlíšenie', `${txt(cc, 'pictureWidth')} × ${txt(cc, 'pictureHeight')}`));
        };
        b.append(h('h4', {}, title), h('p', { class: 'muted' }, desc), row('Zapnuté', fCheck(el, 'enabled', '', ch, drawDet)), det);
        drawDet();
      };
      part('timingCapture', 'Zábery v pravidelnom intervale', 'Napríklad každú hodinu jeden záber, hodí sa na časozber.', false);
      part('eventCapture', 'Zábery pri udalosti', 'Séria záberov, keď kamera zachytí udalosť.', true);
      b.append(h('p', { class: 'muted' }, 'Zábery sa ukladajú na pamäťovú kartu alebo NAS. Na FTP sa nahrajú, keď je v záložke E-mail a FTP zapnuté nahrávanie záberov.'));
      return band('Zábery', 'Fotografie z kamery namiesto videa.', b);
    }
    async save() {
      const out = [];
      if (this.dirtyTrack) { if (this.block) this.buildPlan(); out.push('nahrávanie ' + await apiPut('/ISAPI/ContentMgmt/record/tracks/101', this.track)); this.dirtyTrack = false; }
      if (this.dirtySnap) { out.push('zábery ' + await apiPut('/ISAPI/Snapshot/channels/1', this.snap)); this.dirtySnap = false; }
      return out;
    }
  }

  // ===== Údržba =====
  class SystemTab {
    async load() { this.info = await apiGet('/ISAPI/System/deviceInfo'); this.dirty = false; }
    render(p) { p.append(h('h2', {}, 'Údržba')); }
    overlay(svg) { svg.onpointerdown = null; }
    main(m) {
      const r = this.info.documentElement;
      const ib = h('div', { class: 'bandbody narrow' },
        row('Názov kamery', textIn(txt(r, 'deviceName'), (v) => { setTxt(r, 'deviceName', v); this.dirtyInfo = true; markDirty(); }, { maxlength: 32 })),
        roRow('Model', txt(r, 'model')), roRow('Sériové číslo', txt(r, 'serialNumber')),
        roRow('Firmvér', `${txt(r, 'firmwareVersion')} (${txt(r, 'firmwareReleasedDate')})`), roRow('MAC adresa', txt(r, 'macAddress')));
      m.append(band('Zariadenie', 'Názov sa zobrazuje v zozname zariadení, napr. v Hik-Connect alebo iVMS.', ib));

      const bres = h('div', { class: 'result' });
      m.append(band('Záloha nastavení', 'Súbor so všetkými nastaveniami kamery. Hodí sa pred väčšími zmenami alebo aktualizáciou firmvéru.',
        h('div', { class: 'bandbody narrow' }, h('div', { class: 'btns' }, h('button', { class: 'ghost', onclick: async () => {
          bres.className = 'result'; bres.textContent = 'Sťahujem…';
          try {
            const rr = await pfetch('/ISAPI/System/configurationData', { credentials: 'include', headers: headers() });
            if (!rr.ok) throw new Error(statusDetail(await rr.text()) || 'HTTP ' + rr.status);
            const a = h('a', { href: await blobUrl(await rr.blob()), download: `kamera-${location.hostname}-${new Date().toISOString().slice(0, 10)}.bin` });
            shadow.append(a); a.click(); a.remove(); setTimeout(() => revokeUrl(a.href), 5000);
            bres.className = 'result ok'; bres.textContent = 'Záloha je stiahnutá.';
          } catch (e) { bres.className = 'result err'; bres.textContent = 'Kamera zálohu nevydala (' + e.message + '). Použi pôvodné rozhranie: Údržba → Import/export nastavení.'; }
        } }, 'Stiahnuť zálohu')), h('p', { class: 'muted' }, 'Obnova zo zálohy sa robí v pôvodnom rozhraní.'), bres)));

      const rres = h('div', { class: 'result' });
      m.append(band('Reštart', 'Kamera sa vypne a znova zapne. Trvá to asi 1 až 2 minúty a Frigate medzitým nemá obraz.',
        h('div', { class: 'bandbody narrow' }, h('div', { class: 'btns' }, h('button', { class: 'danger', onclick: () => {
          if (!confirm('Reštartovať kameru teraz?')) return;
          actionResult(rres, apiSend('PUT', '/ISAPI/System/reboot'), 'Kamera sa reštartuje. Stránku obnov o 2 minúty.');
        } }, 'Reštartovať kameru')), rres)));
      m.append(this.restoreBand(), this.firmwareBand(r), this.resetBand());
    }
    restoreBand() {
      let file = null;
      const res = h('div', { class: 'result' });
      const btn = h('button', { class: 'danger', disabled: true, onclick: async () => {
        if (!file) return;
        if (prompt(`Obnoviť nastavenia zo súboru ${file.name}? Prepíšu sa všetky nastavenia kamery a kamera sa reštartuje. Môže sa zmeniť aj IP adresa.\n\nNa potvrdenie napíš OBNOVIŤ`) !== 'OBNOVIŤ') return;
        actionResult(res, apiUpload('/ISAPI/System/configurationData', file), 'Nastavenia sú nahrané. Kamera sa reštartuje, stránku obnov o 2 minúty.');
      } }, 'Obnoviť zo zálohy');
      return band('Obnova zo zálohy', 'Vráti všetky nastavenia zo súboru, ktorý si stiahol tlačidlom Stiahnuť zálohu. Súbor musí byť z rovnakého modelu kamery.',
        h('div', { class: 'bandbody narrow' }, fileIn('.bin,.dat', (f) => { file = f; btn.disabled = !f; res.className = 'result'; res.textContent = f ? `${f.name}, ${fmtSize(f.size)}` : ''; }), h('div', { class: 'btns' }, btn), res));
    }
    firmwareBand(info) {
      let file = null;
      const res = h('div', { class: 'result' }), prog = h('div', {});
      const btn = h('button', { class: 'danger', disabled: true, onclick: async () => {
        if (!file) return;
        if (!confirm(`Aktualizovať firmvér zo súboru ${file.name} (${fmtSize(file.size)})?\n\nFirmvér musí byť presne pre model ${txt(info, 'model')}. Nesprávny súbor môže kameru znefunkčniť. Počas aktualizácie kameru neodpájaj od napájania a nezatváraj túto stránku.`)) return;
        if (prompt('Na potvrdenie napíš AKTUALIZOVAŤ') !== 'AKTUALIZOVAŤ') return;
        btn.disabled = true;
        const poll = setInterval(async () => {
          const u = await tryGet('/ISAPI/System/upgradeStatus');
          if (u && txt(u.documentElement, 'upgrading') === 'true') prog.replaceChildren(row('Priebeh', meter(Number(txt(u.documentElement, 'percent')) || 0, 101)));
        }, 2000);
        res.className = 'result'; res.textContent = 'Nahrávam firmvér do kamery…';
        try {
          const r = await apiUpload('/ISAPI/System/updateFirmware', file);
          res.className = 'result ok';
          res.textContent = r === 'reboot' ? 'Firmvér je nahraný. Kamera sa teraz musí reštartovať, použi tlačidlo Reštartovať kameru vyššie.' : 'Firmvér je nahraný. Kamera sa reštartuje, stránku obnov o 3 minúty.';
        } catch (e) { res.className = 'result err'; res.textContent = 'Aktualizácia zlyhala: ' + e.message; btn.disabled = false; }
        clearInterval(poll); prog.replaceChildren();
      } }, 'Aktualizovať firmvér');
      return band('Aktualizácia firmvéru', ['Súbor firmvéru (napr. digicap.dav) stiahni zo stránky výrobcu pre presne tento model.', 'Pred aktualizáciou si stiahni zálohu nastavení.'],
        h('div', { class: 'bandbody narrow' }, roRow('Model', txt(info, 'model')), roRow('Súčasný firmvér', `${txt(info, 'firmwareVersion')} (${txt(info, 'firmwareReleasedDate')})`),
          fileIn('.dav,.bin', (f) => { file = f; btn.disabled = !f; res.className = 'result'; res.textContent = f ? `${f.name}, ${fmtSize(f.size)}` : ''; }),
          h('div', { class: 'btns' }, btn), prog, res));
    }
    resetBand() {
      const res = h('div', { class: 'result' });
      const go = (mode, text) => {
        if (prompt(text + '\n\nNa potvrdenie napíš RESET') !== 'RESET') return;
        actionResult(res, apiSend('PUT', '/ISAPI/System/factoryReset?mode=' + mode), 'Kamera sa vracia do výrobných nastavení a reštartuje sa.');
      };
      return band('Výrobné nastavenia', 'Vráti nastavenia kamery do stavu z výroby. Pred tým si stiahni zálohu.',
        h('div', { class: 'bandbody narrow' },
          h('div', { class: 'btns' }, h('button', { class: 'danger', onclick: () => go('basic', 'Obnoviť výrobné nastavenia okrem siete a používateľov? Zóny, streamy, obraz a udalosti sa vrátia na pôvodné hodnoty. Frigate bude potrebovať kontrolu streamov.') }, 'Obnoviť okrem siete a používateľov')),
          h('p', { class: 'muted' }, 'Kamera ostane na rovnakej adrese a s rovnakým heslom.'),
          h('div', { class: 'btns' }, h('button', { class: 'danger', onclick: () => go('full', 'Úplne obnoviť výrobné nastavenia? Zmaže sa aj IP adresa a heslo. Kamera prejde na adresu 192.168.1.64 a bude ju treba znova aktivovať, napr. programom SADP.') }, 'Úplne obnoviť')),
          h('p', { class: 'muted' }, 'Zmaže aj sieť a heslá. Kamera bude na adrese 192.168.1.64 a treba ju znova aktivovať.'), res));
    }
    async save() { if (!this.dirtyInfo) return []; this.dirtyInfo = false; return ['názov ' + await apiPut('/ISAPI/System/deviceInfo', this.info)]; }
  }

  const isOn = (el, tag) => txt(el, tag).toLowerCase() === 'true';
  const fCheck = (el, tag, label, ch, after) => check(isOn(el, tag), (v) => { setTxt(el, tag, v); ch(); if (after) after(v); }, label);
  const fText = (el, tag, ch, attrs) => textIn(txt(el, tag), (v) => { setTxt(el, tag, v.trim()); ch(); }, attrs);
  const fNum = (el, tag, min, max, ch) => numInput(txt(el, tag), min, max, (v) => { setTxt(el, tag, v); ch(); });
  function fSel(el, tag, pairs, ch, after) {
    const cur = txt(el, tag);
    if (cur && !pairs.some(p => p[0] === cur)) pairs = [[cur, optLbl(cur)], ...pairs];
    return selectL(pairs, cur, (v) => { setTxt(el, tag, v); ch(); if (after) after(v); });
  }
  // heslo sa pošle len vtedy, keď ho používateľ napíše
  const fPass = (el, tag, after, ch) => passIn((v) => { if (v) setAfter(el, tag, after, v); else { const p = kid(el, tag); if (p) p.remove(); } ch(); });
  const capOpts = (capRoot, tag) => opts(find(capRoot, tag));

  function fmtDur(sec) {
    sec = Math.max(0, Math.floor(sec));
    const d = Math.floor(sec / 86400), hh = Math.floor(sec % 86400 / 3600), mm = Math.floor(sec % 3600 / 60);
    if (d) return `${d} ${d === 1 ? 'deň' : d < 5 ? 'dni' : 'dní'} ${hh} h`;
    if (hh) return `${hh} h ${mm} min`;
    if (mm) return `${mm} min`;
    return `${sec % 60} s`;
  }
  const fmtTime = (d) => d.toLocaleString('sk-SK', { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const fmtClock = (d) => d.toLocaleTimeString('sk-SK', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  function meter(pct, warnAt) {
    const i = h('i'); i.style.width = clamp(pct, 0, 100) + '%';
    return h('div', { class: 'meterrow' }, h('div', { class: 'meter' + (pct >= (warnAt || 90) ? ' hi' : '') }, i), h('span', {}, Math.round(pct) + ' %'));
  }
  function ipNum(ip) {
    const p = String(ip || '').trim().split('.');
    if (p.length !== 4 || p.some(x => !/^\d{1,3}$/.test(x) || Number(x) > 255)) return null;
    return p.reduce((a, x) => a * 256 + Number(x), 0);
  }
  function fileIn(accept, onPick) {
    return h('input', { type: 'file', accept, class: 'filein', onchange: (e) => onPick(e.target.files[0] || null) });
  }
  const fmtSize = (b) => b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.ceil(b / 1024) + ' kB';

  // binárny súbor do kamery (firmvér, záloha). Kód 7 znamená „hotovo, treba reštart“.
  async function apiUpload(path, file) {
    if (DRY_RUN) { console.info('[hik-doplnok] SKÚŠKA – neodoslané:', path, file && file.name, file && file.size); return 'SKÚŠKA (neodoslané)'; }
    const r = await pfetch(path, { method: 'PUT', credentials: 'include', headers: headers({ 'Content-Type': 'application/octet-stream' }), body: file });
    const t = await r.text();
    if (!r.ok || /<statusCode>(?![17]<)/.test(t)) throw new ApiError(r.status, statusDetail(t) || ('HTTP ' + r.status));
    return /<statusCode>7</.test(t) ? 'reboot' : 'OK';
  }
  // vyhľadávanie (nemení nastavenia, preto beží aj v režime skúšky)
  async function apiSearch(path, body) {
    const r = await pfetch(path, { method: 'POST', credentials: 'include', headers: headers({ 'Content-Type': 'application/xml; charset=UTF-8' }), body });
    const t = await r.text();
    if (!r.ok) throw new ApiError(r.status, statusDetail(t) || ('HTTP ' + r.status));
    return new DOMParser().parseFromString(t, 'application/xml');
  }
  function docOf(el) {
    const doc = document.implementation.createDocument(el.namespaceURI || NS, '', null);
    doc.appendChild(doc.importNode(el, true));
    return doc;
  }

  // ===== Živé udalosti =====
  const EV_NAMES = {
    VMD: 'Pohyb', tamperdetection: 'Zakrytie kamery', shelteralarm: 'Zakrytie kamery', videoloss: 'Strata videa',
    illaccess: 'Neoprávnené prihlásenie', illegalaccess: 'Neoprávnený prístup', IO: 'Poplachový vstup', PIR: 'Senzor PIR',
    linedetection: 'Prekročenie čiary', fielddetection: 'Vniknutie do oblasti', scenechangedetection: 'Zmena scény',
    facedetection: 'Tvár', diskfull: 'Plná karta', diskerror: 'Chyba karty', nicbroken: 'Odpojená sieť',
    ipconflict: 'Konflikt IP adries', badvideo: 'Zlý obraz',
  };
  const evName = (t) => EV_NAMES[t] || t;
  class LiveTab extends MotionTab {
    readOnly = true;
    hint = 'Vyznačená je zóna detekcie pohybu. Keď kamera hlási pohyb, zóna sa zafarbí na červeno.';
    async load() {
      await super.load();
      this.trig = await tryGet('/ISAPI/Event/triggers/VMD-1');
      this.log = []; this.active = {}; this.beat = 0; this.err = '';
    }
    render(p) {
      const r = this.doc.documentElement;
      this.connEl = h('p', { class: 'conn' });
      this.lightsEl = h('div', { class: 'lights' });
      this.logEl = h('ol', { class: 'evlog' });
      p.append(h('h3', {}, 'Živé udalosti'),
        h('p', { class: 'muted' }, 'Čo kamera práve hlási. Pri ladení zóny sa postav pred kameru a sleduj, kedy zareaguje.'), this.connEl);
      if (txt(r, 'enabled') !== 'true') p.append(h('p', { class: 'warn' }, 'Detekcia pohybu je vypnutá. Zapneš ju v záložke Pohyb.'));
      const list = this.trig && find(this.trig.documentElement, 'EventTriggerNotificationList');
      if (this.trig && !kids(list, 'EventTriggerNotification').some(n => txt(n, 'notificationMethod') === 'center'))
        p.append(h('p', { class: 'warn' }, 'Pri pohybe nie je zapnutá akcia „Upozorniť centrum“. Bez nej kamera pohyb sem neposiela. Zapneš ju v záložke Udalosti.'));
      p.append(this.lightsEl,
        h('div', { class: 'loghead' }, h('h4', {}, 'Posledné udalosti'), h('button', { class: 'ghost small', onclick: () => { this.log = []; this.active = {}; this.drawAll(); } }, 'Vymazať zoznam')),
        this.logEl);
      this.drawAll();
    }
    overlay(svg) { this.g = s('g', { class: 'grid' }); svg.append(this.g); svg.onpointerdown = null; this.draw(); }
    draw() {
      const cw = W / this.cols, chh = H / this.rows;
      this.g.replaceChildren();
      for (let y = 0; y < this.rows; y++) for (let x = 0; x < this.cols; x++)
        if (this.grid[y][x]) this.g.append(s('rect', { x: x * cw, y: y * chh, width: cw, height: chh, class: 'cell zone' }));
    }
    start() {
      if (this.ac) return;
      const ac = this.ac = { aborted: false, rd: null };
      (async () => {
        while (!ac.aborted) {
          try {
            const r = await pfetch('/ISAPI/Event/notification/alertStream', { credentials: 'include', headers: headers() });
            if (!r.ok) throw new Error(r.status === 401 ? 'prihlásenie vypršalo' : 'HTTP ' + r.status);
            const rd = ac.rd = r.body.getReader(), dec = new TextDecoder();
            if (ac.aborted) { rd.cancel().catch(() => {}); return; }
            this.err = ''; this.beat = Date.now(); this.drawConn();
            let buf = '';
            for (;;) {
              const { value, done } = await rd.read();
              if (done) break;
              buf += dec.decode(value, { stream: true });
              const re = /<EventNotificationAlert[\s\S]*?<\/EventNotificationAlert>/g;
              let m, last = 0;
              while ((m = re.exec(buf))) { this.onAlert(m[0]); last = re.lastIndex; }
              buf = buf.slice(last);
              if (buf.length > 100000) buf = buf.slice(-10000);
            }
            this.err = 'kamera spojenie ukončila';
          } catch (e) {
            if (ac.aborted) return;
            this.err = e.message;
          }
          if (ac.aborted) return;
          this.drawConn();
          await new Promise(res => setTimeout(res, 3000));
        }
      })();
      this.tick = setInterval(() => this.drawAll(), 1000);
    }
    stop() {
      if (this.ac) { this.ac.aborted = true; if (this.ac.rd) this.ac.rd.cancel().catch(() => {}); }
      this.ac = null; clearInterval(this.tick);
    }
    onAlert(xml) {
      const d = new DOMParser().parseFromString(xml, 'application/xml').documentElement;
      const type = txt(d, 'eventType'), st = txt(d, 'eventState'), now = Date.now();
      this.beat = now;
      // „videoloss inactive“ posiela kamera každých 10 s ako znak, že spojenie žije
      if (!type || (type === 'videoloss' && st === 'inactive')) { this.drawConn(); return; }
      let e = this.active[type];
      if (st === 'inactive') { if (e) e.end = now; this.drawAll(); return; }
      if (!e || e.end || now - e.last > 4000) {
        e = { type, start: now, last: now, count: 0, end: 0 };
        this.active[type] = e;
        this.log.unshift(e);
        if (this.log.length > 200) this.log.pop();
      }
      e.last = now; e.count++;
      this.drawAll();
    }
    isActive(e) { return e && !e.end && Date.now() - e.last < 2500; }
    drawConn() {
      if (!this.connEl) return;
      const ago = this.beat ? Math.round((Date.now() - this.beat) / 1000) : null;
      if (this.err) { this.connEl.className = 'conn err'; this.connEl.textContent = `Spojenie s kamerou prerušené (${this.err}). Skúšam znova…`; }
      else if (!this.beat) { this.connEl.className = 'conn'; this.connEl.textContent = 'Pripájam sa ku kamere…'; }
      else { this.connEl.className = 'conn ok'; this.connEl.textContent = ago < 25 ? 'Spojenie s kamerou funguje.' : `Kamera neposlala nič ${ago} s.`; }
    }
    drawAll() {
      if (!this.lightsEl) return;
      this.drawConn();
      const types = ['VMD', 'tamperdetection', ...Object.keys(this.active).filter(t => t !== 'VMD' && t !== 'tamperdetection')];
      this.lightsEl.replaceChildren(...types.map(t => h('span', { class: 'light' + (this.isActive(this.active[t]) ? ' on' : '') }, evName(t))));
      if (this.g) this.g.classList.toggle('hot', this.isActive(this.active.VMD));
      if (!this.log.length) { this.logEl.replaceChildren(h('li', { class: 'empty' }, 'Zatiaľ nič. Udalosti sa objavia tu, keď ich kamera zaznamená.')); return; }
      this.logEl.replaceChildren(...this.log.slice(0, 60).map(e => {
        const live = this.isActive(e);
        const dur = Math.max(1, Math.round(((e.end || e.last) - e.start) / 1000));
        return h('li', { class: live ? 'now' : '' }, h('time', {}, fmtClock(new Date(e.start))), h('b', {}, evName(e.type)),
          h('span', { class: 'muted' }, live ? 'práve teraz' : `${dur} s`));
      }));
    }
    async save() { return []; }
  }

  // ===== Stav kamery =====
  class StatusTab {
    readOnly = true;
    async load() { await this.fetch(); }
    async fetch() {
      this.st = await apiGet('/ISAPI/System/status');
      this.users = await tryGet('/ISAPI/Security/onlineUser');
      this.up = await tryGet('/ISAPI/System/upgradeStatus');
      if (this.link === undefined) this.link = await tryGet('/ISAPI/System/Network/interfaces/1/link');
      this.at = Date.now();
    }
    render(p) { p.append(h('h2', {}, 'Stav kamery'), h('p', { class: 'muted' }, 'Údaje sa obnovujú každých 5 sekúnd.')); }
    overlay(svg) { svg.onpointerdown = null; }
    main(m) { this.box = h('div'); m.append(this.box); this.draw(); }
    draw() {
      const r = this.st.documentElement;
      const up = Number(txt(r, 'deviceUpTime')) || 0;
      const b1 = h('div', { class: 'bandbody narrow' },
        roRow('Beží bez reštartu', `${fmtDur(up)} (od ${fmtTime(new Date(this.at - up * 1000))})`),
        roRow('Čas v kamere', txt(r, 'currentDeviceTime').replace('T', ' ')));
      const reboots = txt(r, 'totalRebootCount');
      if (reboots && reboots !== '0') b1.append(roRow('Počet reštartov', reboots));
      for (const c of r.getElementsByTagName('CPU')) b1.append(row('Procesor', meter(Number(txt(c, 'cpuUtilization')) || 0)));
      for (const mm of r.getElementsByTagName('Memory')) b1.append(row('Pamäť', meter(Number(txt(mm, 'memoryUsage')) || 0, 97)));
      b1.append(h('p', { class: 'muted' }, 'Vysoké využitie pamäte je pri kamerách bežné. Problém je, keď je procesor dlhodobo nad 90 %. Vtedy kamera vynecháva snímky.'));
      if (this.link) {
        const l = this.link.documentElement;
        b1.append(roRow('Sieť', `${txt(l, 'speed')} Mb/s, ${txt(l, 'duplex') === 'full' ? 'plný duplex' : 'polovičný duplex'}`));
        if (txt(l, 'speed') === '10') b1.append(h('p', { class: 'warn' }, 'Linka beží len na 10 Mb/s. Skontroluj kábel alebo port na switchi.'));
      }
      const parts = [band('Prevádzka', 'Ako dlho kamera beží a ako je vyťažená.', b1)];

      const ub = h('div', { class: 'bandbody' });
      const list = this.users ? kids(this.users.documentElement, 'OnlineUser') : [];
      if (!this.users) ub.append(h('p', {}, 'Kamera zoznam prihlásených nevydala.'));
      else if (!list.length) ub.append(h('p', {}, 'Nikto nie je prihlásený.'));
      else ub.append(h('table', { class: 'tbl' }, h('thead', {}, h('tr', {}, h('th', {}, 'Používateľ'), h('th', {}, 'Adresa'), h('th', {}, 'Prihlásený od'))),
        h('tbody', {}, list.map(u => h('tr', {}, h('td', {}, txt(u, 'name')), h('td', {}, txt(find(u, 'clientAddress'), 'ipAddress') || '–'), h('td', {}, txt(u, 'loginTime')))))));
      ub.append(h('p', { class: 'muted' }, 'Zoznam ukazuje prihlásenia cez web a aplikácie. Frigate, ktorý berie len obraz cez RTSP, tu zvyčajne nie je.'));
      parts.push(band('Prihlásení používatelia', 'Kto je práve pripojený ku kamere.', ub));

      if (this.up && txt(this.up.documentElement, 'upgrading') === 'true')
        parts.push(band('Aktualizácia firmvéru', 'Kamera práve aktualizuje firmvér. Neodpájaj ju od napájania.', h('div', { class: 'bandbody narrow' }, row('Priebeh', meter(Number(txt(this.up.documentElement, 'percent')) || 0, 101)))));
      this.box.replaceChildren(...parts);
    }
    start() { this.timer = setInterval(async () => { try { await this.fetch(); if (current === this) this.draw(); } catch {} }, 5000); }
    stop() { clearInterval(this.timer); }
    async save() { return []; }
  }

  // ===== Denník =====
  const LOG_TYPES = [['', 'všetko'], ['Alarm', 'poplachy'], ['Exception', 'chyby a výpadky'], ['Operation', 'operácie'], ['Information', 'informácie']];
  const LOG_MAJOR = { Alarm: 'poplach', Exception: 'chyba', Operation: 'operácia', Information: 'informácia', Event: 'udalosť' };
  const LOG_MINOR = {
    remoteLogin: 'prihlásenie', remoteLogout: 'odhlásenie', localLogin: 'prihlásenie', localLogout: 'odhlásenie',
    remoteGetParm: 'čítanie nastavení', remoteCfgParm: 'zmena nastavení', remoteReboot: 'reštart na diaľku', localReboot: 'reštart',
    powerOn: 'zapnutie', powerOff: 'vypnutie', remoteUpgrade: 'aktualizácia firmvéru', remoteFormatHdd: 'formátovanie karty',
    remoteImportConfigfile: 'obnova nastavení', remoteExportConfigfile: 'záloha nastavení', remoteRecovery: 'obnovenie výrobných nastavení',
    motdetStart: 'začiatok pohybu', motdetStop: 'koniec pohybu', hideAlarmStart: 'začiatok zakrytia', hideAlarmStop: 'koniec zakrytia',
    netAlarmStart: 'sieťový poplach', netAlarmStop: 'koniec sieťového poplachu', illegalAccess: 'neoprávnený prístup',
    netBroken: 'výpadok siete', ipConflict: 'konflikt IP adries', hdFull: 'plná karta', hdError: 'chyba karty',
    videoLost: 'strata videa', remoteStartRec: 'začiatok nahrávania', remoteStopRec: 'koniec nahrávania', startDVR: 'štart systému',
    remotePlayback: 'prehrávanie', remoteAlarmArm: 'zapnutie stráženia', remoteAlarmDisarm: 'vypnutie stráženia',
  };
  // náhodné ID hľadania; crypto.randomUUID na http stránke kamery nie je dostupné
  const searchId = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => { const r = Math.random() * 16 | 0; return (ch === 'x' ? r : (r & 3 | 8)).toString(16).toUpperCase(); });
  class LogTab {
    readOnly = true;
    async load() {
      const d = new Date();
      this.to = d.toISOString().slice(0, 10);
      d.setDate(d.getDate() - 7);
      this.from = d.toISOString().slice(0, 10);
      this.type = ''; this.items = []; this.total = 0; this.more = false;
    }
    render(p) { p.append(h('h2', {}, 'Denník'), h('p', { class: 'muted' }, 'Záznamy kamery: prihlásenia, zmeny nastavení, reštarty, poplachy a chyby.')); }
    overlay(svg) { svg.onpointerdown = null; }
    main(m) {
      const fb = h('div', { class: 'bandbody' });
      const from = h('input', { type: 'date', value: this.from, onchange: (e) => { this.from = e.target.value; } });
      const to = h('input', { type: 'date', value: this.to, onchange: (e) => { this.to = e.target.value; } });
      fb.append(h('div', { class: 'logform' },
        h('label', {}, h('span', { class: 'lab' }, 'Od'), from), h('label', {}, h('span', { class: 'lab' }, 'Do'), to),
        h('label', {}, h('span', { class: 'lab' }, 'Typ'), selectL(LOG_TYPES, this.type, (v) => { this.type = v; })),
        h('button', { class: 'primary', onclick: () => this.search(true) }, 'Hľadať')));
      m.append(band('Hľadanie', 'Vyber obdobie a typ záznamov.', fb));
      this.resBody = h('div', { class: 'bandbody' });
      m.append(band('Výsledky', '', this.resBody));
      this.search(true);
    }
    async search(fresh) {
      if (fresh) { this.items = []; this.pos = 0; }
      this.resBody.replaceChildren(h('p', { class: 'muted' }, 'Hľadám…'));
      const esc = (v) => String(v).replace(/[<>&]/g, '');
      const body = `<?xml version="1.0" encoding="UTF-8"?><CMSearchDescription version="2.0" xmlns="${NS}"><searchID>${searchId()}</searchID>` +
        `<metaId>log.std-cgi.com${this.type ? '/' + esc(this.type) : ''}</metaId><timeSpanList><timeSpan><startTime>${esc(this.from)}T00:00:00Z</startTime><endTime>${esc(this.to)}T23:59:59Z</endTime></timeSpan></timeSpanList>` +
        `<maxResults>50</maxResults><searchResultPostion>${this.pos}</searchResultPostion></CMSearchDescription>`;
      try {
        const d = await apiSearch('/ISAPI/ContentMgmt/logSearch', body);
        const r = d.documentElement;
        const found = [...r.getElementsByTagName('searchMatchItem')];
        this.items.push(...found);
        this.pos += found.length;
        this.more = txt(r, 'responseStatusStrg') === 'MORE';
        this.draw();
      } catch (e) {
        this.resBody.replaceChildren(h('p', { class: 'err' }, 'Hľadanie zlyhalo: ' + e.message));
      }
    }
    draw() {
      if (!this.items.length) {
        this.resBody.replaceChildren(h('p', {}, 'Za toto obdobie nie sú žiadne záznamy.'),
          h('p', { class: 'muted' }, 'Kamera ukladá denník na pamäťovú kartu. Bez karty si väčšinou nepamätá nič, alebo len pár posledných záznamov.'));
        return;
      }
      const rows = this.items.map(it => {
        const ld = find(it, 'logDescriptor') || it;
        const meta = txt(ld, 'metaId').split('/');
        const major = meta[1] || '', minor = meta[2] || txt(ld, 'paraType');
        const extra = ['paraType', 'channelNo', 'diskNumber', 'infoContent'].map(t => txt(ld, t)).filter(v => v && v !== minor && v !== '0').join(', ');
        return h('tr', {}, h('td', {}, (txt(ld, 'StartDateTime') || txt(ld, 'startTime')).replace('T', ' ').replace(/Z$|[+-]\d\d:\d\d$/, '')),
          h('td', {}, LOG_MAJOR[major] || major), h('td', {}, LOG_MINOR[minor] || minor), h('td', {}, txt(ld, 'userName') || '–'),
          h('td', {}, txt(ld, 'ipAddress') || '–'), h('td', { class: 'muted' }, extra));
      });
      this.resBody.replaceChildren(h('table', { class: 'tbl' },
        h('thead', {}, h('tr', {}, ['Čas', 'Typ', 'Udalosť', 'Používateľ', 'Adresa', 'Podrobnosti'].map(t => h('th', {}, t)))), h('tbody', {}, rows)),
        h('p', { class: 'muted' }, `Zobrazených záznamov: ${this.items.length}`),
        this.more ? h('div', { class: 'btns' }, h('button', { class: 'ghost', onclick: () => this.search(false) }, 'Načítať ďalšie')) : null);
    }
    async save() { return []; }
  }

  // ===== Bezpečnosť =====
  class SecurityTab extends PageTab {
    async load() {
      await this.get('lock', '/ISAPI/Security/illegalLoginLock', 'zamknutie');
      await this.get('web', '/ISAPI/Security/webCertificate', 'overovanie');
      await this.get('ipf', '/ISAPI/System/Network/ipFilter', 'filter IP');
      this.ipfCap = await tryGet('/ISAPI/System/Network/ipFilter/capabilities');
      this.online = await tryGet('/ISAPI/Security/onlineUser');
      if (this.docs.web) this.webOrig = new XMLSerializer().serializeToString(this.docs.web.doc);
    }
    render(p) { p.append(h('h2', {}, 'Bezpečnosť'), h('p', { class: 'muted' }, 'Ochrana pred hádaním hesla a obmedzenie, odkiaľ sa dá ku kamere pripojiť.')); }
    main(m) {
      const lock = this.root('lock');
      if (lock) {
        const ch = this.ch('lock'), b = h('div', { class: 'bandbody narrow' });
        b.append(row('Zamykanie', fCheck(lock, 'enabled', 'zamknúť prihlásenie po opakovanom zlom hesle', ch)));
        if (kid(lock, 'maxIllegalLoginTimes')) b.append(row('Počet pokusov', fNum(lock, 'maxIllegalLoginTimes', 3, 20, ch)));
        if (kid(lock, 'maxIllegalLoginLockTime')) b.append(row('Zamknúť na (min)', fNum(lock, 'maxIllegalLoginLockTime', 1, 120, ch)));
        b.append(h('p', { class: 'muted' }, 'Po zamknutí sa z danej adresy nedá prihlásiť, kým čas neuplynie. Frigate to neovplyvní, kým má správne heslo.'));
        m.append(band('Zlé heslo', 'Kamera dočasne zablokuje adresu, z ktorej niekto skúša heslá.', b));
      }
      const web = this.root('web');
      if (web) {
        const ch = this.ch('web'), b = h('div', { class: 'bandbody narrow' });
        b.append(row('Spôsob', fSel(web, 'CertificateType', [['digest', 'digest (odporúčané)'], ['digest/basic', 'digest aj basic']], ch)));
        const alg = find(web, 'algorithmType');
        if (alg) b.append(row('Algoritmus', fSel(alg.parentNode, 'algorithmType', [['MD5', 'MD5'], ['SHA256', 'SHA-256']], ch)));
        b.append(h('p', { class: 'muted' }, 'Basic posiela heslo po sieti len zakódované, nie zašifrované. Nechaj ho vypnuté, ak ho nevyžaduje iný systém.'));
        if (alg) b.append(h('p', { class: 'warn' }, 'Zmena algoritmu môže odpojiť staršie programy. Frigate pri RTSP používa MD5. Po zmene skontroluj, či Frigate stále dostáva obraz.'));
        this.docs.web.check = () => {
          if (alg && new XMLSerializer().serializeToString(this.docs.web.doc) !== this.webOrig && txt(alg.parentNode, 'algorithmType') !== 'MD5' &&
            !confirm('Zmeniť algoritmus overovania? Programy, ktoré vedia len MD5, sa nemusia vedieť prihlásiť.')) throw new Error('zrušené');
        };
        m.append(band('Overovanie prihlásenia', 'Ako sa prehliadač a programy prihlasujú ku kamere cez HTTP.', b));
      }
      if (this.root('ipf')) m.append(this.ipfBand());
    }
    ipfBand() {
      const f = this.root('ipf'), ch = this.ch('ipf');
      const capList = find(this.ipfCap && this.ipfCap.documentElement, 'IPFilterAddressList');
      let list = kid(f, 'IPFilterAddressList');
      if (!list) list = mk(f, 'IPFilterAddressList');
      const max = Number((capList || list).getAttribute('size')) || 48;
      const perEntryType = !!find(capList, 'permissionType');
      const b = h('div', { class: 'bandbody narrow' });
      const entries = h('div', {});
      const draw = () => {
        entries.replaceChildren();
        const items = kids(list, 'IPFilterAddress');
        if (!items.length) entries.append(h('p', { class: 'muted' }, 'Zoznam je prázdny.'));
        for (const it of items) {
          const del = h('button', { class: 'ghost small', onclick: () => { it.remove(); ch(); draw(); } }, 'Odobrať');
          if (txt(it, 'addressFilterType') === 'mask') {
            const am = kid(it, 'AddressMask');
            entries.append(h('div', { class: 'ipf' }, h('span', { class: 'lab' }, 'Sieť'), fText(am, 'ipAddress', ch, { inputmode: 'decimal' }), fText(am, 'bitMask', ch, { placeholder: 'maska', inputmode: 'decimal' }), del));
          } else {
            const ar = kid(it, 'AddressRange');
            entries.append(h('div', { class: 'ipf' }, h('span', { class: 'lab' }, 'Od – do'), fText(ar, 'startIPAddress', ch, { inputmode: 'decimal' }), fText(ar, 'endIPAddress', ch, { inputmode: 'decimal', placeholder: 'rovnaká pre jednu adresu' }), del));
          }
        }
        addBtn.disabled = items.length >= max;
      };
      const addBtn = h('button', { class: 'ghost', onclick: () => {
        const it = mk(list, 'IPFilterAddress');
        mk(it, 'id', kids(list, 'IPFilterAddress').length);
        if (perEntryType) mk(it, 'permissionType', txt(f, 'permissionType'));
        mk(it, 'addressFilterType', 'range');
        const ar = mk(it, 'AddressRange'); mk(ar, 'startIPAddress', ''); mk(ar, 'endIPAddress', '');
        ch(); draw();
      } }, 'Pridať adresu alebo rozsah');
      b.append(row('Filter', fCheck(f, 'enabled', 'zapnutý', ch)),
        row('Režim', fSel(f, 'permissionType', [['allow', 'pustiť len adresy zo zoznamu'], ['deny', 'zablokovať adresy zo zoznamu']], ch)),
        h('h4', {}, 'Adresy'), entries, h('div', { class: 'btns' }, addBtn));
      draw();
      const online = this.online ? kids(this.online.documentElement, 'OnlineUser').map(u => txt(find(u, 'clientAddress'), 'ipAddress')).filter(Boolean) : [];
      if (online.length) b.append(h('p', { class: 'muted' }, 'Práve pripojené adresy: ' + [...new Set(online)].join(', ') + '. Pridaj aj adresu servera s Frigate.'));
      const covers = (ip) => {
        const n = ipNum(ip);
        return kids(list, 'IPFilterAddress').some(it => {
          if (txt(it, 'addressFilterType') === 'mask') {
            const am = kid(it, 'AddressMask'), net = ipNum(txt(am, 'ipAddress'));
            const bm = txt(am, 'bitMask'), mask = /^\d+$/.test(bm) ? (bm === '0' ? 0 : (0xFFFFFFFF << (32 - Number(bm))) >>> 0) : ipNum(bm);
            return n != null && net != null && mask != null && ((n & mask) >>> 0) === ((net & mask) >>> 0);
          }
          const ar = kid(it, 'AddressRange'), a = ipNum(txt(ar, 'startIPAddress')), z = ipNum(txt(ar, 'endIPAddress')) ?? a;
          return n != null && a != null && n >= a && n <= z;
        });
      };
      this.docs.ipf.prepare = (doc) => {
        kids(list, 'IPFilterAddress').forEach((it, i) => { setTxt(it, 'id', i + 1); const ar = kid(it, 'AddressRange'); if (ar && !txt(ar, 'endIPAddress')) setTxt(ar, 'endIPAddress', txt(ar, 'startIPAddress')); });
        return doc;
      };
      this.docs.ipf.check = () => {
        for (const it of kids(list, 'IPFilterAddress')) {
          const ar = kid(it, 'AddressRange');
          if (ar && (ipNum(txt(ar, 'startIPAddress')) == null || (txt(ar, 'endIPAddress') && ipNum(txt(ar, 'endIPAddress')) == null))) throw new Error('Niektorá adresa vo filtri nie je platná IPv4 adresa.');
        }
        if (isOn(f, 'enabled') && txt(f, 'permissionType') === 'allow') {
          const out = [...new Set(online)].filter(ip => !covers(ip));
          if (out.length && !confirm(`Adresy ${out.join(', ')} nie sú v zozname. Po uložení sa z nich ku kamere nepripojíš, ani z tohto počítača. Uložiť aj tak?`)) throw new Error('zrušené');
          if (!confirm('Nezabudni na server s Frigate. Ak jeho adresa nie je v zozname, Frigate stratí obraz. Uložiť filter?')) throw new Error('zrušené');
        }
      };
      return band('Filter IP adries', 'Obmedzí, z ktorých adries sa dá ku kamere pripojiť. Platí pre web, aplikácie aj RTSP.', b);
    }
  }

  // ===== Zvuk =====
  class AudioTab extends PageTab {
    async load() {
      await this.get('mic', '/ISAPI/System/Audio/channels/1', 'mikrofón');
      await this.get('twa', '/ISAPI/System/TwoWayAudio/channels/1', 'obojsmerný zvuk');
      this.twaCap = await tryGet('/ISAPI/System/TwoWayAudio/channels/1/capabilities');
    }
    render(p) {
      p.append(h('h2', {}, 'Zvuk'),
        h('p', { class: 'muted' }, 'Či má zvuk ísť aj vo videu pre Frigate, nastavíš v záložke Streamy pri každom streame.'));
    }
    main(m) {
      const mic = this.root('mic');
      if (mic) m.append(band('Mikrofón', 'Hlavný vypínač zvukového vstupu kamery.', h('div', { class: 'bandbody narrow' },
        row('Zvukový vstup', fCheck(mic, 'enabled', 'zapnutý', this.ch('mic'))))));
      const t = this.root('twa');
      if (t) {
        const ch = this.ch('twa'), cap = this.twaCap && this.twaCap.documentElement, b = h('div', { class: 'bandbody narrow' });
        b.append(row('Obojsmerný zvuk', fCheck(t, 'enabled', 'zapnutý', ch)));
        const codecs = capOpts(cap, 'audioCompressionType');
        if (codecs && codecs.length > 1) b.append(row('Kódovanie', fSel(t, 'audioCompressionType', codecs.map(c => [c, c]), ch)),
          h('p', { class: 'muted indent0' }, 'Na niektorých kamerách sa tým mení aj kódovanie zvuku v streame. Frigate a prehliadače najlepšie zvládnu AAC.'));
        else if (kid(t, 'audioCompressionType')) b.append(roRow('Kódovanie', txt(t, 'audioCompressionType')));
        const inp = capOpts(cap, 'audioInputType');
        if (inp && inp.length > 1) b.append(row('Vstup', fSel(t, 'audioInputType', inp.map(x => [x, { MicIn: 'mikrofón', LineIn: 'linkový vstup' }[x] || x]), ch)));
        const vol = find(cap, 'speakerVolume');
        if (kid(t, 'speakerVolume')) b.append(row('Hlasitosť reproduktora', slider(vol ? vol.getAttribute('min') : 0, vol ? vol.getAttribute('max') : 100, 1, Number(txt(t, 'speakerVolume')) || 0, (v) => { setTxt(t, 'speakerVolume', v); ch(); })));
        if (kid(t, 'noisereduce')) b.append(row('Potlačenie šumu', fCheck(t, 'noisereduce', 'zapnuté', ch)));
        m.append(band('Obojsmerný zvuk', 'Hovorenie do kamery z aplikácie. Potrebuje reproduktor pripojený ku kamere.', b));
      }
      if (!mic && !t) m.append(h('p', {}, 'Táto kamera nastavenia zvuku nemá.'));
    }
  }

  // ===== plán s viacerými režimami (plán nahrávania) =====
  const DAY_EN = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  function modeSchedule(grid, modes, onChange) {
    const CW = 14, RH = 26, LX = 30, TY = 18;
    let cur = modes[0][0];
    const cls = (v) => v ? 'sc m-' + ((modes.find(m => m[0] === v) || [0, 0, 'x'])[2]) : 'sc';
    const svg = s('svg', { viewBox: `0 0 ${LX + SLOTS * CW} ${TY + 7 * RH}`, class: 'sched' });
    const g = s('g'); svg.append(g);
    const drawGrid = () => {
      g.replaceChildren();
      for (let hr = 0; hr <= 24; hr += 2) {
        const t = s('text', { x: LX + hr * 2 * CW, y: 12, class: 'schedh', 'text-anchor': hr === 24 ? 'end' : hr === 0 ? 'start' : 'middle' });
        t.textContent = hr + ':00'; g.append(t);
      }
      DAYS.forEach((dn, d) => {
        const t = s('text', { x: 0, y: TY + d * RH + RH / 2 + 5, class: 'schedd' }); t.textContent = dn; g.append(t);
        for (let sl = 0; sl < SLOTS; sl++) g.append(s('rect', { x: LX + sl * CW, y: TY + d * RH, width: CW, height: RH, class: grid[d][sl] ? cls(grid[d][sl]) : 'sc' + (Math.floor(sl / 2) % 2 ? '' : ' half') }));
      });
    };
    drawGrid();
    const cellAt = (ev) => {
      const r = svg.getBoundingClientRect(), vb = svg.viewBox.baseVal;
      const x = (ev.clientX - r.left) / r.width * vb.width, y = (ev.clientY - r.top) / r.height * vb.height;
      return [clamp(Math.floor((y - TY) / RH), 0, 6), clamp(Math.floor((x - LX) / CW), 0, SLOTS - 1)];
    };
    svg.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const [d0, s0] = cellAt(e); const val = grid[d0][s0] === cur ? '' : cur;
      const paint = (ev) => { const [d, sl] = cellAt(ev); if (grid[d][sl] !== val) { grid[d][sl] = val; onChange(); drawGrid(); } };
      paint(e); drag(paint);
    });
    const pal = h('div', { class: 'palette', role: 'radiogroup', 'aria-label': 'Čím kresliť' });
    const name = 'pal' + Math.random().toString(36).slice(2);
    modes.forEach(([v, l, c]) => pal.append(h('label', { class: 'check' },
      h('input', { type: 'radio', name, checked: v === cur, onchange: () => { cur = v; } }), h('span', { class: 'swatch m-' + c }), l)));
    const set = (fn) => { grid.forEach(fn); onChange(); drawGrid(); };
    return h('div', { class: 'evsched' }, h('p', { class: 'muted' }, 'Vyber režim a ťahaním myšou ho vyznač v pláne. Ťahanie cez rovnaký režim ho zmaže.'), pal, svg,
      h('div', { class: 'btns' },
        h('button', { class: 'ghost small', onclick: () => set(r => r.fill(cur)) }, 'Celý týždeň vybraným režimom'),
        h('button', { class: 'ghost small', onclick: () => set(r => r.fill('')) }, 'Vymazať plán')));
  }

  // ---------- štýly ----------
  const CSS = `
  :host { all: initial;
    --ink: #1c2630; --ink-2: #4a5763; --ink-3: #78848e; --concrete: #eceeec; --surface: #fbfbfa; --line: #d6dad7;
    --accent: #0b6e69; --accent-soft: #e1efed; --amber: #a35f00; --danger: #b42318; --ok: #23783a; }
  * { box-sizing: border-box; font-family: system-ui, -apple-system, "Segoe UI", Cantarell, Roboto, sans-serif; }
  [hidden] { display: none !important; }
  button, select, input { font: inherit; color: inherit; }
  :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

  .fab { position: fixed; right: 16px; bottom: 16px; z-index: 2147483647; display: inline-flex; align-items: center; gap: 8px; padding: 10px 18px 10px 14px; border: 0; border-radius: 999px;
    background: var(--ink); color: #fff; font-size: 14.5px; font-weight: 600; cursor: pointer; box-shadow: 0 6px 18px rgba(28,38,48,.28); }
  .fab:hover { background: var(--accent); }
  .fab.inapp { bottom: auto; top: 11px; right: 16px; background: transparent; color: var(--ink-2); box-shadow: none; border: 1px solid var(--line); }
  .fab.inapp:hover { background: var(--concrete); color: var(--ink); }

  .app { position: fixed; inset: 0; z-index: 2147483646; display: flex; flex-direction: column; background: var(--concrete); color: var(--ink); font-size: 15px; line-height: 1.5;
    scrollbar-color: #b9c0bc transparent; }
  ::selection { background: #bfe0dc; color: var(--ink); }
  .ic { width: 18px; height: 18px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }
  button.withic { display: inline-flex; align-items: center; gap: 7px; }
  header, footer { display: flex; align-items: center; gap: 14px; padding: 10px 18px; background: var(--surface); min-height: 54px; }
  header { border-bottom: 1px solid var(--line); padding-right: 220px; min-height: 58px; }
  footer { border-top: 1px solid var(--line); }
  .title { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  header .check, header button, footer button, .btns button { white-space: nowrap; }
  @media (max-width: 1200px) { .title span:last-child { display: none; } }
  @media (max-width: 1000px) { .title span { display: none; } }
  .title b { font-size: 17px; margin-right: 14px; } .title span { color: var(--ink-3); font-size: 14px; margin-right: 14px; font-variant-numeric: tabular-nums; }
  .spacer { flex: 1; }

  .body { flex: 1; display: grid; grid-template-columns: 216px 1fr 360px; min-height: 0; }
  .body.wide { grid-template-columns: 216px 1fr; }
  nav { display: flex; flex-direction: column; gap: 6px; padding: 16px 12px; background: var(--surface); border-right: 1px solid var(--line); overflow: auto; }
  .navgroup { display: flex; flex-direction: column; gap: 2px; padding-bottom: 12px; }
  .navgroup + .navgroup { border-top: 1px solid var(--line); padding-top: 14px; }
  .navgroup p { margin: 0 0 6px 12px; font-size: 13px; font-weight: 650; color: var(--ink); }
  nav button { display: flex; align-items: center; gap: 11px; text-align: left; padding: 8px 12px; border: 0; border-radius: 7px; background: transparent; cursor: pointer; color: var(--ink-2); font-size: 15px; position: relative; }
  nav button .ic { color: var(--ink-3); }
  nav button:hover { background: var(--concrete); color: var(--ink); }
  nav button.on { background: var(--accent-soft); color: var(--accent); font-weight: 600; }
  nav button.on .ic { color: var(--accent); }
  nav button.dirty::after { content: ''; position: absolute; right: 12px; top: 50%; width: 8px; height: 8px; margin-top: -4px; border-radius: 50%; background: var(--amber); }

  main { display: flex; flex-direction: column; min-width: 0; min-height: 0; padding: 18px; gap: 8px; }
  .stagewrap { flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; }
  .stage { position: relative; background: #0d1318; border-radius: 4px; overflow: hidden; user-select: none; box-shadow: 0 0 0 1px #0d1318, 0 12px 30px rgba(28,38,48,.25); }
  .stage img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: fill; }
  .stage svg { position: absolute; inset: 0; width: 100%; height: 100%; cursor: crosshair; touch-action: none; }
  .hint { color: var(--ink-3); font-size: 14px; min-height: 18px; }
  aside { overflow: auto; padding: 8px 22px 22px; background: var(--surface); border-left: 1px solid var(--line); }

  h2 { font-size: 24px; font-weight: 650; margin: 0 0 8px; letter-spacing: -.015em; line-height: 1.25; text-wrap: balance; }
  h3 { font-size: 16.5px; font-weight: 650; margin: 22px 0 10px; color: var(--ink); line-height: 1.3; text-wrap: balance; }
  h4 { font-size: 14px; font-weight: 650; margin: 18px 0 6px; color: var(--ink-2); }
  aside h3:first-child { margin-top: 12px; }
  p { margin: 6px 0; text-wrap: pretty; }
  .group { border-bottom: 1px solid var(--concrete); padding-bottom: 6px; }
  .row { display: grid; grid-template-columns: 170px 1fr; align-items: center; gap: 12px; margin: 9px 0; }
  .lab { color: var(--ink-2); }
  .ro { font-variant-numeric: tabular-nums; }
  .inline { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  select, input[type=text], input[type=password], input[type=email], input.num { width: 100%; padding: 8px 10px; border: 1px solid #c9cfcb; border-radius: 6px; font-size: 15px; background: #fff; color: var(--ink); }
  input::placeholder { color: #7d8891; }
  input.num { width: 124px; font-variant-numeric: tabular-nums; }
  input:disabled { background: var(--concrete); color: var(--ink-3); }
  .slider { display: flex; align-items: center; gap: 8px; } .slider input { flex: 1; accent-color: var(--accent); } .slider output { width: 36px; text-align: right; font-variant-numeric: tabular-nums; }
  .check { display: inline-flex; align-items: center; gap: 6px; margin-right: 12px; cursor: pointer; } .check input { accent-color: var(--accent); }
  button.primary { padding: 9px 18px; border: 0; border-radius: 6px; background: var(--accent); color: #fff; font-weight: 600; cursor: pointer; }
  button.primary:disabled { background: #9cc5c2; cursor: default; }
  button.ghost { padding: 8px 14px; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); cursor: pointer; }
  button.ghost:hover { background: #fff; border-color: var(--ink-3); }
  button.danger { padding: 8px 14px; border: 1px solid var(--danger); border-radius: 6px; background: transparent; color: var(--danger); font-weight: 600; cursor: pointer; }
  button.danger:hover { background: var(--danger); color: #fff; }
  button.small { padding: 5px 11px; font-size: 13.5px; }
  .btns { display: flex; gap: 8px; margin: 10px 0; flex-wrap: wrap; }
  .list { padding-left: 18px; } .list li { display: flex; justify-content: space-between; align-items: center; margin: 4px 0; }
  .textitem { display: grid; grid-template-columns: auto 1fr auto; gap: 6px; align-items: center; margin: 6px 0; }
  .muted { color: #6b7780; font-size: 13.5px; } .warn { color: var(--amber); } .err { color: var(--danger); }
  .status { font-size: 14px; color: var(--ink-2); } .status.ok { color: var(--ok); } .status.warn { color: var(--amber); } .status.err { color: var(--danger); }
  .result { font-size: 14px; min-height: 20px; } .result.ok { color: var(--ok); } .result.err { color: var(--danger); }
  code { font-family: ui-monospace, "DejaVu Sans Mono", monospace; font-size: 13px; background: var(--concrete); padding: 2px 6px; border-radius: 4px; user-select: all; word-break: break-all; }

  /* stránky nastavení: široké pásy, názov vľavo, polia vpravo */
  .maincustom { flex: 1; min-height: 0; overflow: auto; padding: 4px 6px 24px 2px; }
  .notes { max-width: 72ch; margin-bottom: 16px; }
  .notes p { margin: 4px 0; }
  .band { display: grid; grid-template-columns: minmax(210px, 280px) 1fr; gap: 32px; padding: 22px 24px; background: var(--surface); border: 1px solid var(--line); border-radius: 8px; margin-bottom: 12px; }
  .bandhead h3 { margin: 0 0 8px; font-size: 17px; }
  .bandhead p { margin: 0 0 6px; color: #6b7780; font-size: 14px; }
  .bandbody > h4:first-child { margin-top: 0; }
  .bandbody.narrow { max-width: 600px; }
  .bandbody.cols { display: grid; grid-template-columns: repeat(auto-fill, minmax(340px, 1fr)); column-gap: 28px; align-content: start; }
  .bandbody.cols .row { margin: 5px 0; }
  .evbody { display: grid; grid-template-columns: minmax(240px, 320px) 1fr; gap: 28px; align-items: start; }
  .evactions h4, .evsched h4 { margin-top: 0; }
  .action { margin: 7px 0; } .indent { margin-left: 24px; }
  .recv { display: grid; grid-template-columns: 16px 1fr 1.4fr; gap: 6px; align-items: center; margin: 4px 0; }
  svg.sched { width: 100%; height: auto; display: block; margin: 4px 0; cursor: pointer; touch-action: none; user-select: none; }
  .sc { fill: #e4e7e5; stroke: var(--surface); stroke-width: 1; } .sc.half { fill: #dde1de; } .sc.on { fill: var(--accent); }
  .schedh { font: 12px system-ui; fill: var(--ink-3); } .schedd { font: 600 14px system-ui; fill: var(--ink-2); }

  /* kreslenie do obrazu */
  .cell { fill: transparent; stroke: rgba(255,255,255,.16); stroke-width: .6; }
  .cell.on { fill: rgba(240,90,60,.34); stroke: rgba(255,120,90,.7); }
  .mask { fill: rgba(13,19,24,.82); stroke: #f2b84b; stroke-width: 2; cursor: move; }
  .handle, .roihandle { fill: #f2b84b; cursor: nwse-resize; }
  .tag { fill: #f2b84b; font: bold 18px system-ui; pointer-events: none; }
  .roi { fill: rgba(80,220,200,.16); stroke: #50dcc8; stroke-width: 2.5; cursor: move; }
  .roihandle { fill: #50dcc8; }
  .roitag { fill: #fff; font: 600 16px system-ui; pointer-events: none; paint-order: stroke; stroke: rgba(0,0,0,.6); stroke-width: 3px; }
  .osd { fill: rgba(80,220,200,.14); stroke: #50dcc8; stroke-width: 2; stroke-dasharray: 6 4; cursor: move; }
  .osdtxt { fill: #fff; font: 600 16px system-ui; pointer-events: none; paint-order: stroke; stroke: rgba(0,0,0,.6); stroke-width: 3px; }

  /* živé udalosti, stav, denník */
  .cell.zone { fill: rgba(80,220,200,.10); stroke: rgba(80,220,200,.38); stroke-width: .6; }
  g.hot .cell.zone { fill: rgba(240,90,60,.40); stroke: rgba(255,120,90,.85); }
  .conn { font-size: 14px; margin: 8px 0; } .conn.ok { color: var(--ok); } .conn.err { color: var(--danger); }
  .lights { display: flex; flex-wrap: wrap; gap: 8px; margin: 12px 0 6px; }
  .light { display: inline-flex; align-items: center; gap: 8px; padding: 6px 13px; border: 1px solid var(--line); border-radius: 999px; background: #fff; font-size: 14px; color: var(--ink-2); }
  .light::before { content: ''; width: 10px; height: 10px; border-radius: 50%; background: #c4cac6; }
  .light.on { border-color: #e5502f; color: #9a2a12; background: #fdeee9; font-weight: 600; }
  .light.on::before { background: #e5502f; box-shadow: 0 0 0 4px rgba(229,80,47,.18); }
  .loghead { display: flex; align-items: center; justify-content: space-between; margin-top: 14px; } .loghead h4 { margin: 0; }
  .evlog { list-style: none; padding: 0; margin: 6px 0 0; }
  .evlog li { display: grid; grid-template-columns: 70px 1fr auto; gap: 10px; padding: 7px 0; border-bottom: 1px solid var(--concrete); font-size: 14px; align-items: baseline; }
  .evlog li.empty { display: block; color: var(--ink-3); border: 0; }
  .evlog time { color: var(--ink-3); font-variant-numeric: tabular-nums; }
  .evlog li.now b { color: #9a2a12; }
  .meterrow { display: flex; align-items: center; gap: 12px; }
  .meter { flex: 1; max-width: 320px; height: 8px; background: #e2e6e3; border-radius: 4px; overflow: hidden; }
  .meter i { display: block; height: 100%; background: var(--accent); border-radius: 4px; }
  .meter.hi i { background: var(--amber); }
  .meterrow span { min-width: 44px; font-variant-numeric: tabular-nums; }
  .tbl { width: 100%; border-collapse: collapse; font-size: 14px; }
  .tbl th { text-align: left; font-weight: 600; color: var(--ink-2); border-bottom: 1px solid var(--line); padding: 7px 10px 7px 0; white-space: nowrap; }
  .tbl td { border-bottom: 1px solid var(--concrete); padding: 7px 10px 7px 0; font-variant-numeric: tabular-nums; vertical-align: top; }
  .logform { display: flex; flex-wrap: wrap; align-items: end; gap: 14px; }
  .logform label { display: flex; flex-direction: column; gap: 4px; min-width: 150px; }
  input[type=date], input[type=time] { padding: 7px 10px; border: 1px solid #c9cfcb; border-radius: 6px; font-size: 15px; background: #fff; color: var(--ink); }
  input.filein { display: block; margin: 10px 0 4px; font-size: 14px; }
  .ipf { display: grid; grid-template-columns: 80px 1fr 1fr auto; gap: 6px; align-items: center; margin: 5px 0; }
  .onvifu { grid-template-columns: 1fr 1.4fr auto; }
  .perms { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 4px 12px; }
  .palette { display: flex; flex-wrap: wrap; gap: 6px 4px; margin: 6px 0 8px; }
  .swatch { display: inline-block; width: 14px; height: 14px; border-radius: 3px; background: #e4e7e5; }
  .swatch.m-a, .sc.m-a { fill: var(--accent); background: var(--accent); }
  .swatch.m-b, .sc.m-b { fill: #c27a10; background: #c27a10; }
  .swatch.m-c, .sc.m-c { fill: #4a6fa5; background: #4a6fa5; }
  .swatch.m-x, .sc.m-x { fill: #7a5c8f; background: #7a5c8f; }

  @media (max-width: 1100px) { .evbody, .band { grid-template-columns: 1fr; gap: 12px; } }
  @media (max-width: 900px) { .body, .body.wide { grid-template-columns: 1fr; grid-template-rows: auto 1fr auto; } nav { flex-direction: row; overflow-x: auto; } .navgroup { flex-direction: row; padding-bottom: 0; } .navgroup + .navgroup { border-top: 0; border-left: 1px solid var(--line); padding: 0 0 0 8px; } .navgroup p { display: none; } nav button { white-space: nowrap; } aside { border-left: 0; } }
  @media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
  `;

  // ---------- štart ----------
  build();
  document.addEventListener('keydown', (e) => { if (e.altKey && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); toggle(); } });
  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((m) => { if (m && m.type === 'hik-toggle') toggle(); });
  }
  let wasOpen = false;
  try { wasOpen = localStorage.getItem('hikDoplnok.open') === '1'; } catch {}
  if (wasOpen) toggle();
})();
