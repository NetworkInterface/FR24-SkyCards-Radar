// Skycards Radar - content script (isolated world).
// Owns the settings, the aircraft model data and the on-page widget. It passes
// settings + data to page.js and shows the list of matches page.js reports back.
(() => {
  'use strict';

  // Tier colours are the Skycards app's own rarity colours.
  const TIERS = [
    { key: 'common',     label: 'Common',     range: 'under 2',  color: '#60a9d6' },
    { key: 'uncommon',   label: 'Uncommon',   range: '2 to 4',   color: '#4dbf8a' },
    { key: 'scarce',     label: 'Scarce',     range: '4 to 6',   color: '#ffe783' },
    { key: 'rare',       label: 'Rare',       range: '6 to 8',   color: '#fda559' },
    { key: 'ultra',      label: 'Ultra',      range: '8 and up', color: '#ff4b7b' },
    { key: 'fantasy',    label: 'Fantasy',    range: 'special',  color: '#b23000' },
    { key: 'historical', label: 'Historical', range: 'special',  color: '#a37454' },
  ];
  const UNKNOWN_COLOR = '#ffffff';
  const TIER = Object.fromEntries(TIERS.map(t => [t.key, t]));
  const CODES_PER_COPY = 99;
  const FR24_WIDGET_TITLES = ['Most tracked flights', 'Airport disruptions', 'Bookmarks', 'Statistics'];

  const DEFAULTS = {
    enabled: true,
    tiers: { common: false, uncommon: false, scarce: false, rare: true, ultra: true, fantasy: true, historical: true },
    unknown: true,
    unknownIgnored: false,
    minRarity: 0,
    militaryOnly: false,
    hideCaught: false,
    caught: '',
    labels: true,
    alertSound: false,
    filtersOpen: false,
    open: true,
    pos: null,
  };

  // Built as a Flightradar24 map widget: sizes and greys are measured from
  // FR24's own left-side widgets. Accent and rarity colours are Skycards'.
  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .wrap {
      --head: #4d4d4d; --body: #303030; --card: #414141; --edge: #6d6d6d; --grip: #5d5d5d;
      --text: #f0f0f5; --soft: #c9c9ce; --chip: #d1d0d0; --ink: #262626; --accent: #ffcd75;
      position: fixed; left: 320px; top: 8px; width: 296px; z-index: 2147483000;
      font-size: 14px; line-height: 20px; color: var(--text);
    }
    .wrap.docked { position: static; width: auto; }
    button { font: inherit; color: inherit; background: none; border: 0; padding: 0; margin: 0; cursor: pointer; text-align: left; }
    button:focus-visible, input:focus-visible, textarea:focus-visible, .card:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
    svg { display: block; fill: none; stroke: currentColor; stroke-linecap: round; stroke-linejoin: round; }

    .widget { border-radius: 8px; overflow: hidden; box-shadow: 0 1px 4px rgba(0,0,0,.3); }
    header { display: flex; align-items: center; height: 40px; padding: 0 4px 0 12px; background: var(--head); cursor: move; user-select: none; }
    .title { font-weight: 600; font-size: 14px; }
    .badge { margin-left: 8px; padding: 0 4px; border-radius: 2px; background: var(--accent); color: var(--ink); font-size: 12px; line-height: 15px; font-weight: 600; font-variant-numeric: tabular-nums; }
    .badge.off { background: var(--edge); color: var(--text); }
    .space { flex: 1; }
    .icon { width: 32px; height: 32px; display: grid; place-items: center; border-radius: 4px; color: var(--soft); }
    .icon svg { width: 18px; height: 18px; stroke-width: 1.25; }
    .icon:hover { color: #fff; }
    .icon[aria-pressed="true"] { color: var(--accent); }
    .chev svg { width: 20px; height: 20px; transition: transform .12s; }
    .closed .chev svg { transform: rotate(180deg); }
    .closed .body { display: none; }

    .body { background: var(--body); padding: 8px; max-height: var(--max, 420px); overflow-y: auto; scrollbar-width: thin; scrollbar-color: var(--accent) transparent; }
    .view { display: flex; flex-direction: column; gap: 8px; }
    .view[hidden], .note[hidden] { display: none; }
    .note { margin-bottom: 8px; padding: 8px; border-radius: 4px; background: var(--card); border-left: 3px solid var(--accent); font-size: 12px; line-height: 16px; }

    .card { display: block; width: 100%; background: var(--card); border-radius: 4px; }
    .flight { padding: 8px 8px 7px; cursor: pointer; }
    .flight:hover { background: #4a4a4a; }
    .l1, .l2 { display: flex; align-items: center; gap: 5px; min-width: 0; height: 20px; }
    .l2 { margin-top: 2px; }
    .code { font-size: 14px; font-weight: 600; }
    .chip { flex: none; padding: 0 4px; border-radius: 3px; font-size: 12px; line-height: 15px; font-weight: 600; white-space: nowrap; }
    .chip.solid { background: var(--chip); color: var(--ink); }
    .chip.tier { background: var(--c); color: var(--on); }
    .chip.line { border: 1px solid var(--edge); line-height: 13px; color: var(--soft); }
    .num { margin-left: auto; font-size: 14px; font-weight: 600; color: var(--accent); font-variant-numeric: tabular-nums; }
    .model { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .got { flex: none; width: 20px; height: 17px; display: grid; place-items: center; border: 1px solid var(--edge); border-radius: 3px; color: var(--soft); }
    .got svg { width: 12px; height: 12px; stroke-width: 2; }
    .got:hover { color: var(--ink); background: var(--accent); border-color: var(--accent); }
    .empty { padding: 10px 8px; color: var(--soft); font-size: 12px; line-height: 16px; }

    .opt { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 32px; padding: 0 8px; }
    .opt + .opt, .opt + .field, .field + .opt { border-top: 1px solid var(--body); }
    .opt .name { flex: 1; }
    .opt .range { color: var(--soft); font-size: 12px; font-variant-numeric: tabular-nums; }
    .opt.sub .name { padding-left: 16px; color: var(--soft); }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--c); flex: none; }
    .switch { position: relative; width: 28px; height: 16px; border-radius: 8px; background: var(--edge); flex: none; transition: background .12s; }
    .switch::after { content: ''; position: absolute; top: 2px; left: 2px; width: 12px; height: 12px; border-radius: 50%; background: var(--text); transition: transform .12s; }
    [aria-checked="true"] .switch { background: var(--accent); }
    [aria-checked="true"] .switch::after { transform: translateX(12px); background: var(--ink); }
    input[type=number], textarea { font: inherit; color: var(--text); background: var(--body); border: 1px solid var(--edge); border-radius: 3px; }
    input[type=number] { width: 60px; height: 22px; padding: 0 4px; text-align: right; }
    .field { padding: 8px; }
    textarea { display: block; width: 100%; height: 56px; padding: 4px 6px; font-size: 12px; line-height: 16px; resize: vertical; }
    .help { margin-top: 4px; color: var(--soft); font-size: 11px; line-height: 15px; }
    .link { display: block; width: 100%; padding: 4px 0; text-align: center; color: #5db4ea; }
    .link:hover { text-decoration: underline; }
    .link:disabled { color: var(--edge); text-decoration: none; cursor: default; }
    .data { text-align: center; color: var(--soft); font-size: 11px; line-height: 15px; }
    .off .view-list { opacity: .5; }
  `;

  const ICONS = {
    sliders: ['M3 5.5h7', 'M14 5.5h1', 'M3 12.5h1', 'M8 12.5h7', 'M12 3.5v4', 'M6 10.5v4'],
    chevron: ['M4.5 12.5L10 7l5.5 5.5'],
    check: ['M3.5 8.5l3 3 6-7'],
  };

  let settings = null;
  let models = null;
  let status = { store: false, map: false, total: 0, typed: 0, count: 0 };
  let matches = [];
  const startedAt = Date.now();
  let root, host, wrap, ui = {};

  const alive = () => !!(chrome.runtime && chrome.runtime.id);
  const parseCodes = text => String(text || '').toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);

  // ---------------------------------------------------------------- data flow

  function toPage(type, payload) {
    window.postMessage(Object.assign({ __scr: 'toPage', type }, payload), location.origin);
  }

  function pushConfig(withModels) {
    if (!settings || !models) return;
    toPage('config', withModels ? { settings, models } : { settings });
  }

  let saveTimer = null;
  let lastSaved = '';
  function save() {
    primed = false;            // a filter change is not a "new aircraft" event
    pushConfig(false);
    renderCopy();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (!alive()) return;
      lastSaved = JSON.stringify(settings);
      chrome.storage.local.set({ settings });
    }, 300);
  }

  function adopt(stored) {
    const s = stored || {};
    settings = Object.assign({}, DEFAULTS, s, { tiers: Object.assign({}, DEFAULTS.tiers, s.tiers || {}) });
    if (settings.layout !== 2) { settings.layout = 2; settings.pos = null; }   // older versions saved positions for a different layout
  }

  window.addEventListener('message', e => {
    if (e.source !== window || e.origin !== location.origin || !e.data || e.data.__scr !== 'toBridge') return;
    const d = e.data;
    if (d.type === 'ready') {
      pushConfig(true);
    } else if (d.type === 'diag') {
      clearInterval(diagTimer);
      diagTimer = null;
      diagText = typeof d.text === 'string' ? d.text : '';
      diagBusy = false;
      renderDiag();
    } else if (d.type === 'state') {
      if (d.status && typeof d.status === 'object') {
        status = {
          store: !!d.status.store,
          map: !!d.status.map,
          total: Number(d.status.total) || 0,
          typed: Number(d.status.typed) || 0,
          count: Number(d.status.count) || 0,
        };
      }
      matches = Array.isArray(d.matches) ? d.matches.filter(m => m && typeof m === 'object' && m.id && m.type) : [];
      checkNew();
      renderState();
    }
  });

  chrome.runtime.onMessage.addListener(msg => {
    if (msg && msg.type === 'togglePanel' && settings) {
      settings.open = !settings.open;
      save();
      renderOpen();
    }
  });

  // Keep several Flightradar24 tabs in step with each other.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.settings || !settings) return;
    const incoming = JSON.stringify(changes.settings.newValue || {});
    if (incoming === lastSaved || incoming === JSON.stringify(settings)) return;
    clearTimeout(saveTimer);
    adopt(changes.settings.newValue);
    primed = false;
    pushConfig(false);
    syncControls();
    renderOpen();
    renderCopy();
    lastSig = '';
    renderState();
  });

  chrome.storage.local.get('settings', res => {
    adopt(chrome.runtime.lastError ? null : (res && res.settings));
    pushConfig(true);
    whenBody(buildPanel);
  });

  chrome.runtime.sendMessage({ type: 'getModels' }, resp => {
    if (chrome.runtime.lastError || !resp || !resp.ok) {
      console.warn('[Skycards Radar] could not load aircraft data', chrome.runtime.lastError || (resp && resp.error));
      return;
    }
    models = resp.models;
    pushConfig(true);
    renderData();
    renderCopy();
  });

  function whenBody(fn) {
    if (document.body) return fn();
    const obs = new MutationObserver(() => { if (document.body) { obs.disconnect(); fn(); } });
    obs.observe(document.documentElement, { childList: true });
  }

  // ---------------------------------------------------------------- new-match alerts

  const seen = new Set();
  let primed = false;
  let lastBadge = -1;

  function checkNew() {
    if (!status.store || !settings) return;
    const fresh = [];
    for (const m of matches) {
      if (!seen.has(m.id)) { seen.add(m.id); fresh.push(m.id); }
    }
    if (seen.size > 5000) { seen.clear(); matches.forEach(m => seen.add(m.id)); }
    if (!primed) { primed = true; }           // first batch after load or a filter change: no alert
    else if (fresh.length && settings.enabled) {
      toPage('pulse', { ids: fresh.slice(0, 20) });
      if (settings.alertSound) beep();
    }
    const n = settings.enabled ? (status.count || 0) : 0;
    if (n !== lastBadge && alive()) {
      lastBadge = n;
      try { chrome.runtime.sendMessage({ type: 'badge', count: n }, () => void chrome.runtime.lastError); } catch (_) {}
    }
  }

  let audio = null;
  function beep() {
    try {
      audio = audio || new AudioContext();
      const play = () => {
        const t = audio.currentTime;
        [880, 1320].forEach((freq, i) => {
          const osc = audio.createOscillator(), gain = audio.createGain();
          osc.frequency.value = freq;
          gain.gain.setValueAtTime(0.0001, t + i * 0.13);
          gain.gain.exponentialRampToValueAtTime(0.12, t + i * 0.13 + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.13 + 0.12);
          osc.connect(gain).connect(audio.destination);
          osc.start(t + i * 0.13);
          osc.stop(t + i * 0.13 + 0.13);
        });
      };
      if (audio.state === 'suspended') audio.resume().then(play).catch(() => {});
      else play();
    } catch (_) { /* browser blocks sound until the page has been clicked */ }
  }

  // ---------------------------------------------------------------- diagnostics

  let diagText = '', diagBusy = false, diagTimer = null;

  function renderDiag(msg) {
    if (!ui.diag) return;
    ui.diag.disabled = diagBusy;
    ui.diag.textContent = msg || (diagBusy ? 'Recording' : diagText ? 'Copy diagnostics' : 'Record diagnostics (15 seconds)');
  }

  // First press records, second press copies (the browser only lets a page copy
  // right after a click, and the recording takes longer than that allows).
  function diagClick() {
    if (diagBusy) return;
    if (diagText) {
      const text = diagText;
      navigator.clipboard.writeText(text).then(() => {
        diagText = '';
        renderDiag('Copied. Paste it to whoever is fixing the extension');
        setTimeout(() => renderDiag(), 4000);
      }, () => renderDiag('Couldn’t copy. Click the page and try again'));
      return;
    }
    diagBusy = true;
    let left = 15;
    renderDiag('Recording, ' + left + ' s. Keep the map still');
    clearInterval(diagTimer);
    diagTimer = setInterval(() => {
      left--;
      if (!diagBusy || left <= -3) { clearInterval(diagTimer); if (diagBusy) { diagBusy = false; renderDiag('No result. Reload the page and try again'); } return; }
      if (left > 0) renderDiag('Recording, ' + left + ' s. Keep the map still');
    }, 1000);
    toPage('diag', {});
  }

  // ---------------------------------------------------------------- type codes for FR24's own filters

  // Airpedia types that pass the current rarity / military / "already have" settings, rarest first.
  function filterCodes() {
    if (!models || !settings) return [];
    const have = settings.hideCaught ? new Set(parseCodes(settings.caught)) : new Set();
    const min = (Number(settings.minRarity) || 0) * 100;
    return Object.entries(models.rows || {})
      .filter(([code, m]) => settings.tiers[m[3] || 'common'] !== false && m[2] >= min && (!settings.militaryOnly || m[4]) && !have.has(code))
      .sort((a, b) => b[1][2] - a[1][2])
      .map(([code]) => code);
  }

  let copyPart = 0, copyTimer = null;
  function renderCopy() {
    if (!ui.copy) return;
    const n = filterCodes().length;
    const parts = Math.max(1, Math.ceil(n / CODES_PER_COPY));
    if (copyPart >= parts) copyPart = 0;
    ui.copy.disabled = !n;
    ui.copy.textContent = !n ? 'No type codes to copy'
      : parts === 1 ? 'Copy ' + n + ' type codes'
      : 'Copy type codes, part ' + (copyPart + 1) + ' of ' + parts;
  }

  function copyCodes() {
    const codes = filterCodes();
    if (!codes.length) return;
    const parts = Math.max(1, Math.ceil(codes.length / CODES_PER_COPY));
    const chunk = codes.slice(copyPart * CODES_PER_COPY, (copyPart + 1) * CODES_PER_COPY);
    if (!chunk.length) return;
    clearTimeout(copyTimer);
    navigator.clipboard.writeText(chunk.join(',')).then(() => {
      ui.copy.textContent = 'Copied ' + chunk.length + ' codes';
      copyPart = (copyPart + 1) % parts;
      copyTimer = setTimeout(renderCopy, 1400);
    }, () => { ui.copy.textContent = 'Couldn’t copy. Click the page and try again'; copyTimer = setTimeout(renderCopy, 2000); });
  }

  // ---------------------------------------------------------------- building blocks

  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const k in props || {}) {
      if (k === 'class') el.className = props[k];
      else if (k === 'text') el.textContent = props[k];
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), props[k]);
      else el.setAttribute(k, props[k]);
    }
    for (const kid of kids) if (kid != null) el.append(kid);
    return el;
  }

  function icon(name, box) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + box + ' ' + box);
    svg.setAttribute('aria-hidden', 'true');
    for (const d of ICONS[name]) {
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('d', d);
      svg.append(p);
    }
    return svg;
  }

  function iconButton(name, box, label, onclick, cls) {
    const b = h('button', { class: 'icon' + (cls ? ' ' + cls : ''), title: label, 'aria-label': label, onclick });
    b.append(icon(name, box));
    return b;
  }

  // Dark or light text, whichever reads on the given background.
  function inkOn(hex) {
    if (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex)) return '#ffffff';
    const n = parseInt(hex.slice(1), 16);
    const lum = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
    return lum > 0.5 ? '#262626' : '#ffffff';
  }

  // A row with a label on the left and a switch on the right.
  function toggleRow(get, set, label, extra) {
    const row = h('button', { class: 'opt' + (extra && extra.sub ? ' sub' : ''), role: 'switch', 'aria-checked': String(!!get()) });
    if (extra && extra.color) row.append(h('span', { class: 'dot', style: '--c:' + extra.color }));
    row.append(h('span', { class: 'name', text: label }));
    if (extra && extra.range) row.append(h('span', { class: 'range', text: extra.range }));
    row.append(h('span', { class: 'switch' }));
    row.addEventListener('click', () => {
      set(!get());
      row.setAttribute('aria-checked', String(!!get()));
      save();
      renderOpen();
      renderState();
    });
    row.sync = () => row.setAttribute('aria-checked', String(!!get()));
    return row;
  }

  const settingRow = (key, label, extra) => (ui['row_' + key] = toggleRow(() => settings[key], v => { settings[key] = v; }, label, extra));

  // ---------------------------------------------------------------- widget

  function buildPanel() {
    if (root) return;
    host = h('div', { id: 'skycards-radar' });
    root = host.attachShadow({ mode: 'open' });
    root.append(h('style', { text: CSS }));

    // Header: title, count badge, filters, collapse chevron (as on FR24's widgets)
    ui.count = h('span', { class: 'badge', text: '0', title: 'Matching aircraft on the map' });
    ui.filtersBtn = iconButton('sliders', 18, 'Filters', () => {
      settings.filtersOpen = !settings.filtersOpen;
      settings.open = true;
      save(); renderOpen();
    });
    ui.chev = iconButton('chevron', 20, 'Collapse', () => { settings.open = !settings.open; save(); renderOpen(); }, 'chev');
    const header = h('header', null,
      h('span', { class: 'title', text: 'Skycards' }), ui.count, h('span', { class: 'space' }), ui.filtersBtn, ui.chev);
    makeDraggable(header);
    header.addEventListener('dblclick', e => {      // double-click the header to put it back in FR24's widget stack
      if (e.target.closest('button')) return;
      settings.pos = null; save(); dock();
    });

    ui.note = h('div', { class: 'note', hidden: '' });

    // Filters view
    const min = ui.min = h('input', { type: 'number', min: '0', max: '25', step: '0.5', 'aria-label': 'Minimum rarity' });
    min.value = settings.minRarity;
    min.addEventListener('input', () => {
      const v = parseFloat(min.value);
      settings.minRarity = isFinite(v) ? Math.max(0, v) : 0;
      save();
    });

    ui.caught = h('textarea', { placeholder: 'B738 A320 C172', spellcheck: 'false', 'aria-label': 'Types I already have' });
    ui.caught.value = settings.caught || '';
    ui.caught.addEventListener('input', () => { settings.caught = ui.caught.value; save(); });
    ui.caughtBox = h('div', { class: 'field' }, ui.caught,
      h('div', { class: 'help', text: 'Type codes separated by spaces or commas. You can also close Filters and press the tick button on an aircraft card to add its type.' }));

    ui.copy = h('button', { class: 'link', onclick: copyCodes,
      title: 'Copies the Airpedia type codes that pass these filters, rarest first, ' + CODES_PER_COPY + ' at a time, for a Flightradar24 filter or alert.' });
    ui.update = h('button', { class: 'link', text: 'Update aircraft data', title: 'Download the latest aircraft list from the Skycards community data project on GitHub', onclick: updateData });
    ui.dataInfo = h('div', { class: 'data' });
    ui.diag = h('button', { class: 'link', onclick: diagClick,
      title: 'Records for 15 seconds how Flightradar24 moves aircraft on this page, to help fix rings that drift. Nothing is sent anywhere; you copy the result yourself.' });

    ui.tierRows = TIERS.map(t => toggleRow(() => settings.tiers[t.key] !== false, v => { settings.tiers[t.key] = v; }, t.label, { color: t.color, range: t.range }));
    ui.filters = h('div', { class: 'view' },
      h('div', { class: 'card' }, settingRow('enabled', 'Highlight on map')),
      h('div', { class: 'card' },
        ...ui.tierRows,
        settingRow('unknown', 'Not in Airpedia', { color: UNKNOWN_COLOR }),
        settingRow('unknownIgnored', 'Include Skycards’ ignored codes', { sub: true })),
      h('div', { class: 'card' },
        h('label', { class: 'opt' }, h('span', { class: 'name', text: 'Minimum rarity' }), min),
        settingRow('militaryOnly', 'Military only'),
        settingRow('hideCaught', 'Hide types I have'),
        ui.caughtBox),
      h('div', { class: 'card' },
        settingRow('labels', 'Labels on map'),
        settingRow('alertSound', 'Sound on new match')),
      h('div', null, ui.copy, ui.update, ui.dataInfo, ui.diag));

    // List view
    ui.list = h('div', { class: 'view view-list' });

    ui.body = h('div', { class: 'body' }, ui.note, ui.filters, ui.list);
    ui.panel = h('div', { class: 'widget' }, header, ui.body);
    wrap = h('div', { class: 'wrap' }, ui.panel);
    // Use Flightradar24's own typeface so the widget sits with the rest of the page.
    wrap.style.fontFamily = getComputedStyle(document.body).fontFamily || 'system-ui, sans-serif';
    root.append(wrap);
    document.body.append(host);

    renderOpen();
    renderData();
    renderCopy();
    renderDiag();
    renderState();
    dock();
    setTimeout(renderState, 12000); // surface the "can't find FR24 data" notice if needed
  }

  function syncControls() {
    if (!wrap) return;
    if (ui.tierRows) ui.tierRows.forEach(r => r.sync());
    ['enabled', 'unknown', 'unknownIgnored', 'militaryOnly', 'hideCaught', 'labels', 'alertSound'].forEach(k => {
      if (ui['row_' + k]) ui['row_' + k].sync();
    });
    if (ui.min && root.activeElement !== ui.min) ui.min.value = settings.minRarity;
    if (ui.caught && root.activeElement !== ui.caught) ui.caught.value = settings.caught || '';
  }

  function renderOpen() {
    if (!wrap) return;
    wrap.classList.toggle('closed', !settings.open);
    wrap.classList.toggle('off', !settings.enabled);
    ui.chev.title = settings.open ? 'Collapse' : 'Expand';
    ui.chev.setAttribute('aria-label', ui.chev.title);
    ui.chev.setAttribute('aria-expanded', String(!!settings.open));
    ui.count.classList.toggle('off', !settings.enabled);
    ui.filters.hidden = !settings.filtersOpen;
    ui.list.hidden = !!settings.filtersOpen;
    ui.filtersBtn.setAttribute('aria-pressed', String(!!settings.filtersOpen));
    ui.caughtBox.style.display = settings.hideCaught ? '' : 'none';
    ui.row_unknownIgnored.style.display = settings.unknown ? '' : 'none';
    ui.row_hideCaught.sync();
    dock();
  }

  function renderData() {
    if (!ui.dataInfo) return;
    if (!models) { ui.dataInfo.textContent = 'Loading aircraft data'; return; }
    const n = Object.keys(models.rows || {}).length;
    const d = models.updatedAt ? new Date(models.updatedAt).toLocaleDateString() : 'unknown date';
    ui.dataInfo.textContent = n + ' types, Skycards data of ' + d;
  }

  function updateData() {
    if (!alive() || !ui.update || !ui.dataInfo) return;
    ui.update.disabled = true;
    ui.update.textContent = 'Updating';
    chrome.runtime.sendMessage({ type: 'updateModels' }, resp => {
      if (!ui.update || !ui.dataInfo) return;
      ui.update.disabled = false;
      ui.update.textContent = 'Update aircraft data';
      if (chrome.runtime.lastError || !resp || !resp.ok) {
        ui.dataInfo.textContent = 'Update failed: ' + ((resp && resp.error) || 'no response');
        return;
      }
      models = resp.models;
      pushConfig(true);
      renderData();
      renderCopy();
    });
  }

  function notice() {
    if (!settings.enabled) return 'Highlighting is off. Turn it on in Filters.';
    if (!status.store && Date.now() - startedAt > 10000) {
      return 'Can’t find Flightradar24’s aircraft data on this page. Open the live map. If that doesn’t help, Flightradar24 may have changed its site and this extension needs an update.';
    }
    if (status.total >= 15 && status.typed / status.total < 0.2) {
      return 'Flightradar24 isn’t sending aircraft types. In its map settings, turn on Aircraft labels and tick Type, then reload.';
    }
    return '';
  }

  const cycle = new Map(); // type -> which aircraft of that type the next click goes to
  let lastSig = '';

  function renderState() {
    if (!wrap) return;
    const text = notice();
    const sig = text + '|' + settings.enabled + '|' + status.count + '|' + matches.map(m => m.id + ':' + m.type + ':' + (m.callsign || m.reg || '')).join(',');
    if (sig === lastSig) return;   // nothing changed: leave the list alone so clicks and scrolling aren't disturbed
    lastSig = sig;

    ui.note.textContent = text;
    ui.note.hidden = !text;
    ui.count.textContent = String(status.count || 0);

    // One card per aircraft type; page.js already sorted rarest first.
    const groups = new Map();
    for (const m of matches) {
      if (!groups.has(m.type)) groups.set(m.type, []);
      groups.get(m.type).push(m);
    }

    const frag = document.createDocumentFragment();
    for (const [type, list] of groups) {
      const m = list[0];
      const unknown = m.tier === 'unknown';
      const color = unknown ? UNKNOWN_COLOR : (TIER[m.tier] || TIER.ultra).color;
      const tierName = unknown ? 'New' : (TIER[m.tier] ? TIER[m.tier].label : m.tier);

      // Line 1: type code, tier, military, rarity (FR24: "1. CVK7056 [CVK7056] [AN12]  1,076")
      const l1 = h('div', { class: 'l1' },
        h('span', { class: 'code', text: type }),
        h('span', { class: 'chip tier', style: '--c:' + color + ';--on:' + inkOn(color), text: tierName }));
      if (m.mil) l1.append(h('span', { class: 'chip line', text: 'MIL' }));
      if (list.length > 1) l1.append(h('span', { class: 'chip solid', text: '×' + list.length }));
      if (!unknown) l1.append(h('span', { class: 'num', text: Number(m.rarity).toFixed(2) }));

      // Line 2: model name, callsigns (FR24: "Frankfurt [HHN] – Reykjavik [KEF]")
      const model = unknown ? (m.ignored ? 'Not in Airpedia, ignored' : 'Not in Airpedia') : [m.maker, m.name].filter(Boolean).join(' ');
      const l2 = h('div', { class: 'l2' }, h('span', { class: 'model', text: model, title: model }));
      const shown = list.slice(0, list.length > 2 ? 1 : 2);
      for (const x of shown) l2.append(h('span', { class: 'chip line', text: x.callsign || x.reg || 'N/A' }));
      if (list.length > shown.length) l2.append(h('span', { class: 'chip line', text: '+' + (list.length - shown.length) }));
      const got = h('button', { class: 'got', title: 'I have ' + type + '. Hide this type', 'aria-label': 'I have ' + type + '. Hide this type' });
      got.append(icon('check', 16));
      got.addEventListener('click', e => { e.stopPropagation(); addCaught(type); });
      l2.append(got);

      const card = h('div', { class: 'card flight', role: 'button', tabindex: '0',
        title: list.length > 1 ? 'Show the next ' + type + ' on the map' : 'Show on map' }, l1, l2);
      card.addEventListener('click', () => {
        const i = (cycle.get(type) || 0) % list.length;
        cycle.set(type, i + 1);
        toPage('focus', { id: list[i].id });
      });
      card.addEventListener('keydown', e => {
        if ((e.key === 'Enter' || e.key === ' ') && e.target === card) {
          e.preventDefault();
          card.click();
        }
      });
      frag.append(card);
    }
    if (!matches.length) {
      frag.append(h('div', { class: 'empty', text: settings.enabled ? 'No matching aircraft in view. Zoom out, or turn on more rarity levels in Filters.' : '' }));
    } else if (status.count > matches.length) {
      frag.append(h('div', { class: 'empty', text: (status.count - matches.length) + ' more aircraft aren’t listed. Zoom in or narrow the filters.' }));
    }
    ui.list.replaceChildren(frag);
    dock();
  }

  function addCaught(type) {
    const have = parseCodes(settings.caught);
    if (!have.includes(type)) have.push(type);
    settings.caught = have.join(' ');
    settings.hideCaught = true;
    if (ui.caught) ui.caught.value = settings.caught;
    save();
    renderOpen();
  }

  // ---------------------------------------------------------------- placement

  // Flightradar24's left-side widgets, found by their titles.
  let titleEls = [], titlesScanned = 0;
  function fr24Titles() {
    // The page scan is the costly part: throttle both populated (5 s) and empty (2 s) scans.
    const now = Date.now();
    const disconnected = titleEls.length && titleEls.some(el => !el.isConnected);
    const stale = titleEls.length ? (now - titlesScanned > 5000 || (disconnected && now - titlesScanned > 500)) : (now - titlesScanned > 2000);
    if (stale) {
      titlesScanned = now;
      titleEls = [];
      for (const el of document.querySelectorAll('span, div, h2, h3, h4, p, button')) {
        if (el.childElementCount) continue;
        const txt = el.textContent;
        if (!txt || txt.length > 32 || !FR24_WIDGET_TITLES.includes(txt.trim())) continue;
        const r = el.getBoundingClientRect();
        if (r.width && r.left < 400) titleEls.push(el);
      }
    }
    return titleEls;
  }

  // The element that holds FR24's widgets, and the widgets in it, in page order.
  // Needs at least two FR24 widgets on screen to tell which element that is.
  function fr24Column() {
    const titles = fr24Titles();
    if (titles.length < 2) return null;
    let container = titles[0].parentElement;
    while (container && !titles.every(t => container.contains(t))) container = container.parentElement;
    if (!container || container === document.body || container === document.documentElement) return null;
    const widgets = [];
    for (const t of titles) {
      let w = t;
      while (w.parentElement !== container) w = w.parentElement;
      if (!widgets.includes(w)) widgets.push(w);
    }
    if (widgets.length < 2 || widgets.some(w => w.offsetWidth < 240 || w.offsetWidth > 420)) return null;
    widgets.sort((a, b) => a === b ? 0 : (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) ? -1 : 1);
    return { container, widgets };
  }

  // Outline of FR24's widget stack, for lining up beside it when we can't sit inside it.
  function fr24Stack() {
    let left = null, top = null, right = null, bottom = null;
    for (const el of fr24Titles()) {
      let box = el;
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const w = p.offsetWidth;
        if (w > 420) break;
        if (w >= 240) box = p;
      }
      const r = box.getBoundingClientRect();
      if (r.width < 240 || r.left > 200) continue;
      left = left == null ? r.left : Math.min(left, r.left);
      top = top == null ? r.top : Math.min(top, r.top);
      right = right == null ? r.right : Math.max(right, r.right);
      bottom = bottom == null ? r.bottom : Math.max(bottom, r.bottom);
    }
    return left == null ? null : { left, top, right, bottom, width: right - left };
  }

  // The FR24 panel (flight details, search results, ...) covering a point of the
  // map, if any. Read-only: it only asks the browser what is drawn there.
  function panelAt(px, py) {
    const mapEl = document.querySelector('.gm-style');
    if (!mapEl) return null;
    for (const el of document.elementsFromPoint(px, py)) {
      if (el === host || el === document.body || el === document.documentElement) continue;
      if (mapEl.contains(el) || el.contains(mapEl)) return null;          // reached the map: nothing in the way
      let panel = el;
      while (panel.parentElement && panel.parentElement !== document.body && !panel.parentElement.contains(mapEl) &&
             panel.parentElement.getBoundingClientRect().width < window.innerWidth * 0.6) panel = panel.parentElement;
      if (panel.getBoundingClientRect().width >= window.innerWidth * 0.6) continue;   // a full-width layer, not a panel
      return panel;
    }
    return null;
  }

  // A place at the top left of the map that isn't covered by an FR24 panel:
  // start where FR24's widgets normally sit and step right past whatever is there.
  function clearSpot() {
    const width = 296;
    let x = 16, y = 8;
    try {
      for (let i = 0; i < 6; i++) {
        const panel = panelAt(x + 12, y + 20) || panelAt(x + width - 12, y + 20);
        if (!panel) break;
        const r = panel.getBoundingClientRect();
        x = r.right + 8;
        y = Math.max(8, r.top);
      }
    } catch (_) {}
    if (x + width > window.innerWidth - 8) { x = 16; y = 8; }
    return { x, y };
  }

  function float(x, y, width) {
    if (host.parentNode !== document.body) document.body.append(host);
    host.style.cssText = '';
    wrap.classList.remove('docked');
    wrap.style.width = width ? width + 'px' : '';
    wrap.style.left = x + 'px';
    wrap.style.top = y + 'px';
    wrap.style.setProperty('--max', Math.max(120, window.innerHeight - y - 40 - 16) + 'px');
  }

  // Where the widget goes:
  //  1. wherever the user dragged it, else
  //  2. inside FR24's widget stack, as its last widget, else
  //  3. floating, lined up under or beside that stack, else
  //  4. (FR24's widgets are hidden, e.g. a flight is selected) top left of the map,
  //     to the right of whatever FR24 panel is open there.
  function dock() {
    if (!wrap) return;
    if (settings.pos) {
      float(Math.min(Math.max(0, settings.pos.x), window.innerWidth - 60),
            Math.min(Math.max(0, settings.pos.y), window.innerHeight - 40));
      return;
    }
    let col = null;
    try { col = fr24Column(); } catch (_) {}
    if (col) {
      const last = col.widgets[col.widgets.length - 1];
      if (host.parentNode !== col.container || host.previousElementSibling !== last) last.after(host);
      wrap.classList.add('docked');
      wrap.style.left = wrap.style.top = wrap.style.width = '';
      wrap.style.setProperty('--max', '300px');
      if (host.style.display !== 'block') host.style.display = 'block';
      if (host.style.pointerEvents !== 'auto') host.style.pointerEvents = 'auto';
      // Same spacing as FR24 leaves between its own widgets, without resetting margin each tick.
      const a = col.widgets[0].getBoundingClientRect(), b = col.widgets[1].getBoundingClientRect();
      const want = Math.max(0, Math.min(24, b.top - a.bottom));
      const curMargin = parseFloat(host.style.marginTop) || 0;
      const naturalGap = host.getBoundingClientRect().top - last.getBoundingClientRect().bottom - curMargin;
      const need = Math.max(0, want - naturalGap);
      if (Math.abs(need - curMargin) > 0.5) host.style.marginTop = need + 'px';
      return;
    }
    const s = fr24Stack();
    if (!s) { const spot = clearSpot(); float(spot.x, spot.y); return; }
    const room = window.innerHeight - (s.bottom + 8) - 16;
    if (room >= (settings.open ? 240 : 40)) float(s.left, s.bottom + 8, s.width);
    else float(s.right + 8, s.top, s.width);
  }

  window.addEventListener('resize', dock);
  setInterval(() => { if (wrap && settings && !settings.pos && document.visibilityState === 'visible') dock(); }, 1000);

  function makeDraggable(handle) {
    handle.addEventListener('pointerdown', e => {
      if (e.button !== 0 || e.target.closest('button')) return;
      const r = wrap.getBoundingClientRect();
      const dx = e.clientX - r.left, dy = e.clientY - r.top;
      let moved = false;
      // Listen on the window: dragging lifts the widget out of FR24's stack, and
      // an element that is moved in the page loses its pointer capture.
      const move = ev => {
        if (!moved && Math.abs(ev.clientX - e.clientX) + Math.abs(ev.clientY - e.clientY) < 4) return;
        moved = true;
        ev.preventDefault();
        settings.pos = {
          x: Math.min(Math.max(0, ev.clientX - dx), Math.max(0, window.innerWidth - 60)),
          y: Math.min(Math.max(0, ev.clientY - dy), Math.max(0, window.innerHeight - 40)),
        };
        dock();
      };
      const up = () => {
        window.removeEventListener('pointermove', move, true);
        window.removeEventListener('pointerup', up, true);
        window.removeEventListener('pointercancel', up, true);
        window.removeEventListener('blur', up, true);
        if (moved) save();
      };
      window.addEventListener('pointermove', move, true);
      window.addEventListener('pointerup', up, true);
      window.addEventListener('pointercancel', up, true);
      window.addEventListener('blur', up, true);
    });
  }
})();
