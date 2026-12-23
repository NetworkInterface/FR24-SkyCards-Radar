// Skycards Radar - page-world script.
// Runs inside Flightradar24's own page so it can read the aircraft the page has
// already loaded and the Google Maps instance, then draws rings on top of the map.
// It only reads; it never changes FR24 data, filters or account settings.
(() => {
  'use strict';
  if (window.__skycardsRadar) return;
  window.__skycardsRadar = true;

  const TAG = '[Skycards Radar]';
  const MAX_RINGS = 300;
  const MAX_LIST = 300;

  // The Skycards app's own rarity colours.
  const COLORS = {
    common: '#60a9d6',
    uncommon: '#4dbf8a',
    scarce: '#ffe783',
    rare: '#fda559',
    ultra: '#ff4b7b',
    fantasy: '#b23000',
    historical: '#a37454',
    unknown: '#ffffff',
  };

  let settings = null;
  let models = null;          // { TYPE: [name, maker, rareness, category, mil] }
  let blacklist = new Set();
  let caught = new Set();

  let store = null;           // FR24's Pinia aircraft store
  let map = null;             // google.maps.Map
  let overlayProj = null;
  let layer = null;

  let matches = [];
  let stats = { total: 0, typed: 0 };
  const rings = new Map();    // flight id -> element

  // ---------------------------------------------------------------- messaging

  function send(type, payload) {
    window.postMessage(Object.assign({ __scr: 'toBridge', type }, payload), location.origin);
  }

  window.addEventListener('message', e => {
    if (e.source !== window || e.origin !== location.origin || !e.data || e.data.__scr !== 'toPage') return;
    const d = e.data;
    if (d.type === 'config') {
      if (d.models) {
        models = d.models.rows || {};
        blacklist = new Set(d.models.blacklist || []);
      }
      if (d.settings) {
        settings = d.settings;
        caught = new Set(String(settings.caught || '').toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean));
      }
      compute();
    } else if (d.type === 'focus') {
      focusFlight(d.id);
    } else if (d.type === 'diag') {
      runDiagnostics();
    } else if (d.type === 'pulse') {
      (d.ids || []).forEach(id => pulse(String(id)));
    }
  });

  // ---------------------------------------------------------------- matching

  function classify(typeRaw) {
    const t = String(typeRaw || '').trim().toUpperCase();
    if (!t || !models) return null;
    const m = models[t];
    if (m) return { type: t, name: m[0], maker: m[1], rarity: m[2] / 100, tier: m[3] || 'common', mil: !!m[4] };
    // Not in the Airpedia. "ignored" marks codes on Skycards' own ignore list
    // (ground vehicles, non-ICAO codes), which are only shown if the user opts in.
    return { type: t, name: 'Not in Airpedia', maker: '', rarity: null, tier: 'unknown', mil: false, ignored: blacklist.has(t) };
  }

  function passes(c) {
    if (settings.hideCaught && caught.has(c.type)) return false;
    if (c.tier === 'unknown') return !!settings.unknown && (!c.ignored || !!settings.unknownIgnored);
    if (settings.tiers && settings.tiers[c.tier] === false) return false;
    if (c.rarity < (Number(settings.minRarity) || 0)) return false;
    if (settings.militaryOnly && !c.mil) return false;
    return true;
  }

  function coordsOf(a) {
    if (!a) return null;
    const lat = Number(a.latitude != null ? a.latitude : a.lat);
    const lng = Number(a.longitude != null ? a.longitude : (a.lng != null ? a.lng : a.lon));
    return isFinite(lat) && isFinite(lng) ? { lat, lng } : null;
  }

  function wrapLng(lng) {
    let x = ((lng + 180) % 360 + 360) % 360 - 180;
    return x === -180 && lng > 0 ? 180 : x;
  }

  function aircraftMap() {
    const s = store && store.$state;
    return (s && s.aircraftMap) || {};
  }

  function compute() {
    lastCompute = performance.now();
    const out = [];
    let total = 0, typed = 0;
    if (settings && models && settings.enabled) {
      const am = aircraftMap();
      for (const id in am) {
        const a = am[id];
        if (!a) continue;
        total++;
        const type = a.type || a.aircraftType || a.aircraft_type;
        if (type) typed++;
        const c = classify(type);
        if (!c || !passes(c)) continue;
        const pos = coordsOf(a);
        if (!pos) continue;
        c.id = String(id);
        c.lat = pos.lat;
        c.lng = pos.lng;
        c.callsign = a.callsign || a.flight || '';
        c.reg = a.registration || '';
        c.from = a.from || '';
        c.to = a.to || '';
        c.alt = a.altitude;
        out.push(c);
      }
      // Unknown types first, then rarest first.
      out.sort((x, y) => (y.rarity == null ? 99 : y.rarity) - (x.rarity == null ? 99 : x.rarity));
    }
    matches = out;
    stats = { total, typed };
    draw();
    report();
  }

  let lastCompute = 0;
  let computeTimer = null;
  function scheduleCompute() {
    if (computeTimer) return;
    const wait = Math.max(0, 700 - (performance.now() - lastCompute));
    computeTimer = setTimeout(() => { computeTimer = null; compute(); }, wait);
  }

  function report() {
    send('state', {
      status: { store: !!store, map: !!map, total: stats.total, typed: stats.typed, count: matches.length },
      matches: matches.slice(0, MAX_LIST).map(m => ({
        id: m.id, type: m.type, name: m.name, maker: m.maker, rarity: m.rarity, tier: m.tier,
        mil: m.mil, ignored: !!m.ignored, callsign: m.callsign, reg: m.reg, from: m.from, to: m.to,
      })),
    });
  }

  // ---------------------------------------------------------------- drawing

  // Position inside the map's own overlay pane. Google Maps moves and scales that
  // pane itself while the map is dragged or zoomed, so rings stay locked to the
  // map during the movement instead of being repositioned after it.
  function toPixel(lat, lng) {
    if (!overlayProj) return null;
    try { return overlayProj.fromLatLngToDivPixel(new google.maps.LatLng(lat, lng)) || null; } catch (_) { return null; }
  }

  function inView(lat, lng) {
    try {
      const b = map && map.getBounds && map.getBounds();
      return !b || typeof b.contains !== 'function' || b.contains(new google.maps.LatLng(lat, lng));
    } catch (_) { return true; }
  }

  function makeRing() {
    const el = document.createElement('div');
    el.style.cssText = 'position:absolute;left:0;top:0;width:32px;height:32px;margin:-16px 0 0 -16px;' +
      'border-radius:50%;border:2px solid #fff;box-sizing:border-box;will-change:transform;' +
      'box-shadow:0 0 0 1px rgba(0,0,30,.6), inset 0 0 0 1px rgba(0,0,30,.6);';
    const label = document.createElement('span');
    label.style.cssText = 'position:absolute;left:34px;top:50%;transform:translateY(-50%);white-space:nowrap;' +
      'font-size:11px;line-height:14px;font-weight:600;font-variant-numeric:tabular-nums;color:#f0f0f0;' +
      'background:rgba(48,48,48,.92);padding:1px 5px 1px 4px;border-radius:2px;border-left:2px solid #fff;';
    el.appendChild(label);
    layer.appendChild(el);
    return el;
  }

  // ---- following the aircraft
  //
  // Measured on the live site: Flightradar24 does not draw an aircraft at its
  // newest position. Each aircraft carries a short history of timestamped
  // positions, and FR24 plays the icon along that history a fixed time behind
  // the clock (about 9.3 s when measured), in straight lines between points.
  // The rings do the same, so they sit on the icon rather than ahead of it.

  const DEFAULT_DELAY = 9340;         // ms, measured; refined while running by calibrate()
  let delay = DEFAULT_DELAY;
  const tracks = new Map();           // flight id -> [{ ts, lat, lng }] oldest first, our own copy of the history
  let lastMoved = 0;                  // when the map last moved

  // Position timestamps are compared with this computer's clock. If the clock is
  // off, the measured delay absorbs the difference.
  const feedClock = () => Date.now();

  function historyOf(id, a) {
    let h = tracks.get(id);
    if (!h) { h = []; tracks.set(id, h); }
    const add = (ts, lat, lng) => {
      ts = Number(ts); lat = Number(lat); lng = Number(lng);
      if (!(ts > 0) || !isFinite(lat) || !isFinite(lng)) return;
      if (ts < 1e12) ts *= 1000;                                   // seconds -> ms
      let i = h.length;
      while (i > 0 && h[i - 1].ts > ts) i--;
      if (i > 0 && h[i - 1].ts === ts) return;
      h.splice(i, 0, { ts, lat, lng });
    };
    const newest = h.length ? h[h.length - 1].ts : 0;
    const tsNum = Number(a.timestampMs || a.timestamp);
    if (!(tsNum > 0)) return null;
    const tsMs = tsNum < 1e12 ? tsNum * 1000 : tsNum;
    if (tsMs !== newest) {
      const buf = a.positionsBuffer;
      if (Array.isArray(buf)) for (const b of buf) if (b) add(b.timestamp, b.latitude, b.longitude);
      const pos = coordsOf(a);
      if (pos) add(tsMs, pos.lat, pos.lng);
      while (h.length > 40) h.shift();
    }
    return h;
  }

  // Where the aircraft was at time t on its history. Past the newest point it
  // carries on along its heading at its speed, as FR24's "estimated" mode does.
  function positionAt(h, t, a) {
    const n = h.length;
    if (!n) return null;
    if (t <= h[0].ts) return h[0];
    const last = h[n - 1];
    if (t >= last.ts) {
      const dt = Math.min(t - last.ts, 60000) / 1000;
      const v = Number(a && a.speed) * 0.514444, trk = Number(a && a.track) * Math.PI / 180;      // knots -> m/s
      if (!(v > 0) || !isFinite(trk) || (a && a.onGround && v < 1)) return last;
      const cosLat = Math.max(0.01, Math.cos(last.lat * Math.PI / 180));
      const lat = Math.max(-85, Math.min(85, last.lat + v * dt * Math.cos(trk) / 111320));
      const lng = wrapLng(last.lng + v * dt * Math.sin(trk) / (111320 * cosLat));
      return { lat, lng };
    }
    let i = n - 1;
    while (i > 0 && h[i - 1].ts > t) i--;
    const p = h[i - 1], q = h[i];
    const span = q.ts - p.ts;
    const k = span > 0 ? (t - p.ts) / span : 0;
    let dLng = q.lng - p.lng;
    if (dLng > 180) dLng -= 360;
    else if (dLng < -180) dLng += 360;
    return { lat: p.lat + (q.lat - p.lat) * k, lng: wrapLng(p.lng + dLng * k) };
  }

  function shownPosition(id, targetTime) {
    const a = aircraftMap()[id];
    if (!a) return null;
    const h = historyOf(id, a);
    if (h && h.length) return positionAt(h, targetTime != null ? targetTime : feedClock() - delay, a);
    // No timestamps on this record: fall back to its plain position.
    return coordsOf(a);
  }

  // ---- checking the delay against the picture
  //
  // Every couple of seconds, while the map is still, look at FR24's own aircraft
  // layer near one ring, find the (yellow) icon, and work out how far behind the
  // clock it really is. The median of recent readings becomes the delay. If the
  // icon can't be found (different icon colour, crowded sky) nothing changes.

  const readings = [];
  let probe = null, probeCtx = null, turn = 0, calibrating = false;
  const calib = { tries: 0, hits: 0 };

  function calibrate() {
    if (calibrating || !map || !overlayProj || !rings.size || !settings || !settings.enabled) return;
    if (document.visibilityState !== 'visible' || performance.now() - lastMoved < 1000) return;
    const overlay = document.querySelector('canvas#fr24-webgl-overlay');
    if (!overlay) return;
    calibrating = true;
    // Queue behind FR24's own frame callback, so its layer holds this frame's picture when we look.
    setTimeout(() => requestAnimationFrame(() => {
      calibrating = false;
      // Go round the rings, stopping at the first one whose icon can be read
      // (or after looking at the picture three times without luck).
      const ids = [...rings.keys()];
      if (!ids.length) return;
      let looks = 0;
      for (let i = 0; i < ids.length && looks < 3; i++) {
        const idx = turn % ids.length;
        turn = (idx + 1) % ids.length;
        let result = null;
        try { result = readDelay(overlay, ids[idx]); } catch (_) {}
        if (result === true) break;
        if (result === false) looks++;
      }
    }), 0);
  }

  function readDelay(overlay, id) {
    const a = aircraftMap()[id];
    const h = a && historyOf(id, a);
    if (!h || h.length < 2) return null;          // null: nothing to go on, didn't look
    const clock = feedClock();
    const guess = positionAt(h, clock - delay, a);
    const mapRect = map.getDiv().getBoundingClientRect(), r = overlay.getBoundingClientRect();
    if (!r.width || !r.height || !overlay.width || !overlay.height) return null;
    const pix = pos => { const p = overlayProj.fromLatLngToContainerPixel(new google.maps.LatLng(pos.lat, pos.lng)); return p ? { x: p.x + mapRect.left, y: p.y + mapRect.top } : null; };
    const HALF = 100, N = HALF;                 // +-100 CSS px
    const g = guess && pix(guess);
    // Keep the full +-HALF sample window inside the overlay so drawImage coordinates don't clip.
    if (!g || g.x < r.left + HALF || g.y < r.top + HALF || g.x > r.right - HALF || g.y > r.bottom - HALF) return null;
    calib.tries++;

    // Picture of the layer around where we think the icon is, at half resolution.
    if (!probe) { probe = document.createElement('canvas'); probe.width = probe.height = N; probeCtx = probe.getContext('2d', { willReadFrequently: true }); }
    const kx = overlay.width / r.width, ky = overlay.height / r.height;
    probeCtx.clearRect(0, 0, N, N);
    probeCtx.drawImage(overlay, (g.x - r.left - HALF) * kx, (g.y - r.top - HALF) * ky, 2 * HALF * kx, 2 * HALF * ky, 0, 0, N, N);
    const d = probeCtx.getImageData(0, 0, N, N).data;
    let n = 0, sx = 0, sy = 0, x0 = N, x1 = -1, y0 = N, y1 = -1;
    for (let i = 0, q = 0; i < d.length; i += 4, q++) {
      if (d[i + 3] < 100 || d[i] < 180 || d[i + 1] < 130 || d[i + 2] > 110) continue;       // FR24's yellow
      const x = q % N, y = (q / N) | 0;
      n++; sx += x; sy += y;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    if (n < 6 || 2 * (x1 - x0) > 60 || 2 * (y1 - y0) > 60) return false;                          // nothing there, or more than one icon
    const ix = g.x - HALF + 2 * sx / n, iy = g.y - HALF + 2 * sy / n;

    // Which moment of the history puts the aircraft exactly there?
    const pts = h.map(p => { const q = pix(p); return q && { ts: p.ts, x: q.x, y: q.y }; }).filter(Boolean);
    const ahead = positionAt(h, h[h.length - 1].ts + 10000, a), aq = ahead && pix(ahead);
    if (aq) pts.push({ ts: h[h.length - 1].ts + 10000, x: aq.x, y: aq.y });
    let best = null;
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i - 1], q = pts[i], dx = q.x - p.x, dy = q.y - p.y, len2 = dx * dx + dy * dy;
      const secs = (q.ts - p.ts) / 1000;
      if (len2 < 1 || !(secs > 0) || Math.sqrt(len2) / secs < 6) continue;                                  // too slow on screen to tell time by
      const f = Math.min(1, Math.max(0, ((ix - p.x) * dx + (iy - p.y) * dy) / len2));
      const dist = Math.hypot(ix - (p.x + dx * f), iy - (p.y + dy * f));
      if (!best || dist < best.dist) best = { dist, ts: p.ts + (q.ts - p.ts) * f };
    }
    if (!best || best.dist > 6) return false;
    const reading = clock - best.ts;
    if (reading < 1000 || reading > 30000) return false;
    calib.hits++;
    readings.push(reading);
    if (readings.length > 15) readings.shift();
    if (readings.length >= 3) delay = [...readings].sort((x, y) => x - y)[readings.length >> 1];
    return true;
  }

  setInterval(calibrate, 2000);

  // Create, restyle and remove rings to match the current matches.
  function draw() {
    if (!layer) return;
    const seen = new Set();
    let n = 0;
    if (settings && settings.enabled) {
      for (const m of matches) {
        if (n >= MAX_RINGS) break;
        if (!inView(m.lat, m.lng)) continue;
        n++;
        seen.add(m.id);
        let el = rings.get(m.id);
        if (!el) { el = makeRing(); el.style.display = 'none'; el._vis = false; rings.set(m.id, el); }
        const color = COLORS[m.tier] || COLORS.ultra;
        const labelText = settings.labels ? (m.type + '  ' + (m.rarity == null ? 'NEW' : m.rarity.toFixed(2))) : '';
        const styleSig = color + '|' + labelText;
        if (el._styleSig !== styleSig) {
          el._styleSig = styleSig;
          el.style.borderColor = color;
          const label = el.firstChild;
          if (labelText) {
            label.style.display = '';
            label.style.borderLeftColor = color;
            label.textContent = labelText;
          } else {
            label.style.display = 'none';
          }
        }
      }
    }
    for (const [id, el] of rings) {
      if (!seen.has(id)) { el.remove(); rings.delete(id); }
    }
    for (const id of tracks.keys()) {
      if (!seen.has(id)) tracks.delete(id);
    }
    place();
    if (rings.size && !raf && document.visibilityState === 'visible') raf = requestAnimationFrame(frame);
  }

  // Put every ring where its aircraft is shown right now.
  function place() {
    const targetTime = feedClock() - delay;
    for (const [id, el] of rings) {
      const pos = shownPosition(id, targetTime);
      const p = pos && toPixel(pos.lat, pos.lng);
      if (!p) {
        if (el._vis !== false) { el.style.display = 'none'; el._vis = false; }
        continue;
      }
      if (el._vis !== true) { el.style.display = ''; el._vis = true; }
      const tx = 'translate(' + p.x.toFixed(1) + 'px,' + p.y.toFixed(1) + 'px)';
      if (el._tx !== tx) { el.style.transform = tx; el._tx = tx; }
    }
  }

  let raf = 0;
  function frame() {
    raf = 0;
    if (!layer || !rings.size || document.visibilityState !== 'visible') return;
    place();
    raf = requestAnimationFrame(frame);
  }
  function scheduleDraw() {
    if (!raf && document.visibilityState === 'visible') raf = requestAnimationFrame(frame);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (rings.size) scheduleDraw();
    if (store) scheduleCompute();
  });

  function focusFlight(id) {
    const key = String(id);
    const m = matches.find(x => x.id === key);
    if (!m || !map) return;
    const pos = shownPosition(m.id) || { lat: m.lat, lng: m.lng };
    map.panTo({ lat: pos.lat, lng: pos.lng });
    setTimeout(() => {
      if (!rings.has(m.id)) draw();
      pulse(m.id);
    }, 450);
  }

  function pulse(id) {
    const el = rings.get(id);
    if (!el || !el.animate) return;
    el.animate(
      [{ outline: '2px solid rgba(255,255,255,.9)', outlineOffset: '0px' },
       { outline: '2px solid rgba(255,255,255,0)', outlineOffset: '18px' }],
      { duration: 600, iterations: 2 });
  }

  // ---------------------------------------------------------------- diagnostics
  //
  // Started by hand from the widget ("Record diagnostics"). For 15 seconds it
  // records how FR24's aircraft positions change and, where the aircraft are
  // drawn on an ordinary 2D canvas, where FR24 actually draws them. Nothing is
  // sent anywhere: the result goes to the widget, which offers to copy it.

  let diagRunning = false;

  function runDiagnostics() {
    if (diagRunning) return;
    diagRunning = true;
    const DURATION = 15000;
    const r1 = v => Math.round(v * 10) / 10;
    const out = { version: 5, t0wall: Date.now(), delay: Math.round(delay), readings: readings.map(Math.round), calib: Object.assign({}, calib), ua: navigator.userAgent, dpr: window.devicePixelRatio, store: !!store, map: !!map, errors: [] };
    const restore = [];
    const note = e => { if (out.errors.length < 10) out.errors.push(String(e && e.message || e)); };

    try {
      const pinia = getPinia();
      out.stores = pinia && pinia._s ? [...pinia._s.keys()] : null;
      if (store) out.aircraftStoreKeys = Object.keys(store.$state || {});
      if (map) {
        const c = map.getCenter && map.getCenter();
        out.mapInfo = {
          zoom: map.getZoom && map.getZoom(),
          center: c && c.lat ? [c.lat(), c.lng()] : null,
          rendering: map.getRenderingType ? String(map.getRenderingType()) : null,
          tilt: map.getTilt ? map.getTilt() : null,
          heading: map.getHeading ? map.getHeading() : null,
          size: [map.getDiv().offsetWidth, map.getDiv().offsetHeight],
          layerIn: layer && layer.parentElement ? describe(layer.parentElement) : null,
        };
      }
    } catch (e) { note(e); }

    function describe(el) {
      const parts = [];
      for (let n = el, i = 0; n && n !== document.body && i < 5; n = n.parentElement, i++) {
        parts.push(n.tagName.toLowerCase() + (n.id ? '#' + n.id : '') + (typeof n.className === 'string' && n.className ? '.' + n.className.trim().split(/\s+/).slice(0, 3).join('.') : ''));
      }
      return parts.join(' < ');
    }

    // Shape of a value: names and types, numbers and short strings as they are.
    function shape(v, depth) {
      if (v === null || v === undefined) return null;
      const t = typeof v;
      if (t === 'function') return 'fn';
      if (t === 'string') return v.length > 40 ? 'str(' + v.length + ')' : v;
      if (t !== 'object') return v;
      const name = v.constructor && v.constructor.name;
      if (depth <= 0) return Array.isArray(v) ? 'array(' + v.length + ')' : (name || 'object');
      if (Array.isArray(v)) return { array: v.length, first: v.length ? shape(v[0], depth - 1) : null };
      if (v instanceof Map) { const k = v.keys().next().value; return { map: v.size, firstKey: String(k), first: v.size ? shape(v.get(k), depth - 1) : null }; }
      if (v instanceof Element) return 'element ' + v.tagName;
      const o = {};
      if (name && name !== 'Object') {
        o.__class = name;
        try { o.__proto = Object.getOwnPropertyNames(Object.getPrototypeOf(v)).slice(0, 40); } catch (_) {}
      }
      const keys = Object.keys(v);
      for (const k of keys.slice(0, 40)) { try { o[k] = shape(v[k], depth - 1); } catch (_) { o[k] = 'err'; } }
      if (keys.length > 40) o.__more = keys.length;
      return o;
    }
    // Entry for one flight in a collection keyed by flight id (object, Map or array of {id}).
    function entryFor(coll, id) {
      try {
        if (!coll) return undefined;
        if (coll instanceof Map) return coll.get(id);
        if (Array.isArray(coll)) return coll.find(x => x && (x.id === id || x.flightId === id));
        return coll[id];
      } catch (_) { return undefined; }
    }
    // Numbers inside a value, flattened, to see which ones change from frame to frame.
    function numbers(v, depth, prefix, acc) {
      if (!v || typeof v !== 'object' || depth < 0 || Object.keys(acc).length >= 24) return acc;
      for (const k of Object.keys(v).slice(0, 30)) {
        let x; try { x = v[k]; } catch (_) { continue; }
        if (typeof x === 'number') acc[prefix + k] = +x.toFixed(6);
        else if (x && typeof x === 'object' && !(x instanceof Element)) numbers(x, depth - 1, prefix + k + '.', acc);
      }
      return acc;
    }
    try {
      const st = store && store.$state;
      if (st) {
        const mk = st.aircraftMarkers;
        out.markers = mk == null ? null : { shape: shape(mk, 1), count: mk instanceof Map ? mk.size : (Array.isArray(mk) ? mk.length : Object.keys(mk).length) };
        out.dataTimestamp = st.dataTimestamp;
      }
      const pinia = getPinia();
      const pick = name => { const x = pinia && pinia._s && pinia._s.get(name); return x && x.$state; };
      const hints = {};
      (function find(v, path, depth) {
        if (!v || typeof v !== 'object' || depth < 0) return;
        for (const k of Object.keys(v).slice(0, 80)) {
          let x; try { x = v[k]; } catch (_) { continue; }
          if (/anim|interp|smooth|delay|estimat|refresh|interval|buffer/i.test(k) && (typeof x !== 'object' || x === null)) hints[path + k] = x;
          else if (x && typeof x === 'object' && !Array.isArray(x)) find(x, path + k + '.', depth - 1);
        }
      })({ settings: pick('settings'), feed: pick('feed'), map: pick('map') }, '', 4);
      out.hints = hints;
      out.feedKeys = pick('feed') ? shape(pick('feed'), 1) : null;
      out.mapStoreKeys = pick('map') ? Object.keys(pick('map')) : null;
    } catch (e) { note(e); }

    // Where FR24's own WebGL layer shows the aircraft: find its (yellow) icon in the picture.
    const overlay = document.querySelector('canvas#fr24-webgl-overlay');
    const probe = document.createElement('canvas');
    const HALF = 380;                      // look this many CSS pixels either side of the newest data position
    probe.width = probe.height = HALF;     // sampled at half CSS resolution
    const pctx = probe.getContext('2d', { willReadFrequently: true });
    function findIcon(px, py) {
      if (!overlay || !pctx) return null;
      const r = overlay.getBoundingClientRect();
      if (!r.width || !r.height || !overlay.width || !overlay.height) return null;
      const kx = overlay.width / r.width, ky = overlay.height / r.height;
      pctx.clearRect(0, 0, HALF, HALF);
      pctx.drawImage(overlay, (px - r.left - HALF) * kx, (py - r.top - HALF) * ky, 2 * HALF * kx, 2 * HALF * ky, 0, 0, HALF, HALF);
      const d = pctx.getImageData(0, 0, HALF, HALF).data;
      let n = 0, sx = 0, sy = 0, any = 0, x0 = 1e9, x1 = -1, y0 = 1e9, y1 = -1;
      for (let i = 0, q = 0; i < d.length; i += 4, q++) {
        if (d[i + 3] < 100) continue;
        any++;
        if (d[i] > 180 && d[i + 1] > 130 && d[i + 2] < 110) {
          const x = q % HALF, y = (q / HALF) | 0;
          n++; sx += x; sy += y;
          if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        }
      }
      if (!n) return [any];
      return [r1(px - HALF + 2 * sx / n), r1(py - HALF + 2 * sy / n), n, 2 * (x1 - x0), 2 * (y1 - y0)];
    }

    // Canvases big enough to be a map layer, and what kind each one is.
    const draws = [];          // this frame's 2D draw positions, in page pixels
    let drawCalls = 0;
    try {
      out.canvases = [];
      for (const cv of document.querySelectorAll('canvas')) {
        const rect = cv.getBoundingClientRect();
        if (rect.width < 300 || rect.height < 200) continue;
        let kind = 'unknown';
        try {
          if (cv.getContext('webgl2')) kind = 'webgl2';
          else if (cv.getContext('webgl')) kind = 'webgl';
          else if (cv.getContext('2d')) kind = '2d';
        } catch (e) { kind = 'error'; }
        const info = { path: describe(cv), kind, css: [r1(rect.left), r1(rect.top), r1(rect.width), r1(rect.height)], px: [cv.width, cv.height],
          z: getComputedStyle(cv).zIndex, inMap: !!(map && map.getDiv().contains(cv)), draws: 0 };
        out.canvases.push(info);
        if (kind !== '2d') continue;
        const ctx = cv.getContext('2d');
        const orig = ctx.drawImage;
        const hadOwn = Object.prototype.hasOwnProperty.call(ctx, 'drawImage');
        ctx.drawImage = function (img, a, b, c, d, e, f, g, h) {
          try {
            let dx, dy, dw, dh;
            if (arguments.length >= 9) { dx = e; dy = f; dw = g; dh = h; }
            else if (arguments.length >= 5) { dx = a; dy = b; dw = c; dh = d; }
            else { dx = a; dy = b; dw = img.width || 0; dh = img.height || 0; }
            if (dw < 200 && dh < 200) {           // sprites, not full-canvas blits
              const m = this.getTransform();
              const cx = dx + dw / 2, cy = dy + dh / 2;
              const x = (m.a * cx + m.c * cy + m.e) * rect.width / cv.width + rect.left;
              const y = (m.b * cx + m.d * cy + m.f) * rect.height / cv.height + rect.top;
              draws.push(x, y);
              info.draws++;
              drawCalls++;
            }
          } catch (_) {}
          return orig.apply(this, arguments);
        };
        restore.push(() => { if (hadOwn) ctx.drawImage = orig; else delete ctx.drawImage; });
      }
    } catch (e) { note(e); }

    // Follow the aircraft in view.
    const followed = new Map();   // id -> { first, changes: [[t, lat, lng]], shots: [[t, storeX, storeY, drawX, drawY]] }
    let mapRect = map ? map.getDiv().getBoundingClientRect() : null;
    const t0 = performance.now();
    let frames = 0, lastShot = -1000, picked = false;
    // Choose which aircraft to look for in the picture: all of them if there are
    // at most three in view, otherwise the two that have moved furthest after 6 s.
    function pick(t) {
      if (picked) return;
      if (t > 400 && followed.size && followed.size <= 3) { picked = true; followed.forEach(f => { f.icon = true; }); }
      else if (t > 6000) {
        picked = true;
        [...followed.values()].map(f => ({ f, d: Math.abs(f.lat - f.first[0]) + Math.abs(f.lng - f.first[1]) }))
          .sort((x, y) => y.d - x.d).slice(0, 2).forEach(x => { x.f.icon = true; });
      }
    }

    function pagePixel(lat, lng) {
      try {
        const p = overlayProj && overlayProj.fromLatLngToContainerPixel(new google.maps.LatLng(lat, lng));
        return p && mapRect ? [p.x + mapRect.left, p.y + mapRect.top] : null;
      } catch (_) { return null; }
    }

    function tick() {
      const t = performance.now() - t0;
      frames++;
      if (map) mapRect = map.getDiv().getBoundingClientRect();
      try {
        const am = aircraftMap();
        pick(t);
        const shot = t - lastShot >= 100;
        if (shot) lastShot = t;
        let n = 0;
        for (const id in am) {
          const a = am[id];
          if (!a) continue;
          const pos = coordsOf(a);
          if (!pos) continue;
          const { lat, lng } = pos;
          let f = followed.get(id);
          if (!f) {
            if (followed.size >= 60 || !inView(lat, lng)) continue;
            f = { first: [lat, lng], lat: NaN, lng: NaN, changes: [], shots: [] };
            followed.set(id, f);
          }
          if (lat !== f.lat || lng !== f.lng) {
            f.lat = lat; f.lng = lng;
            if (f.changes.length < 60) {
              const buf = [];
              try { for (const b of (a.positionsBuffer || []).slice(0, 8)) { const q = pagePixel(b.latitude, b.longitude); buf.push([b.timestamp, q ? r1(q[0]) : null, q ? r1(q[1]) : null]); } } catch (_) {}
              const q = pagePixel(lat, lng);
              f.changes.push({ t: Math.round(t), lat: +lat.toFixed(5), lng: +lng.toFixed(5), ts: a.timestampMs || a.timestamp, speed: a.speed, track: a.track,
                px: q ? [r1(q[0]), r1(q[1])] : null, buf });
            }
          }
          if (shot && f.shots.length < 130) {
            const p = pagePixel(lat, lng);
            if (p) {
              let best = -1, bd = 200 * 200;
              for (let i = 0; i < draws.length; i += 2) {
                const dd = (draws[i] - p[0]) * (draws[i] - p[0]) + (draws[i + 1] - p[1]) * (draws[i + 1] - p[1]);
                if (dd < bd) { bd = dd; best = i; }
              }
              const shotRow = best < 0 ? [Math.round(t), r1(p[0]), r1(p[1])] : [Math.round(t), r1(p[0]), r1(p[1]), r1(draws[best]), r1(draws[best + 1])];
              if (f.icon) {            // picture search is costly: only for a few aircraft
                try { shotRow.push({ icon: findIcon(p[0], p[1]) }); } catch (e) { note(e); }
                try {
                  const mk = store && store.$state && entryFor(store.$state.aircraftMarkers, id);
                  if (mk && typeof mk === 'object') { const nums = numbers(mk, 2, '', {}); if (Object.keys(nums).length) shotRow.push({ marker: nums }); }
                } catch (_) {}
              }
              f.shots.push(shotRow);
            }
          }
          if (++n > 3000) break;
        }
      } catch (e) { note(e); }
      draws.length = 0;
      if (t < DURATION) { setTimeout(() => requestAnimationFrame(tick), 0); return; }
      finish();
    }

    function finish() {
      try {
        restore.forEach(fn => { try { fn(); } catch (_) {} });
        out.frames = frames;
        out.seconds = DURATION / 1000;
        out.drawCalls = drawCalls;
        out.followed = followed.size;
        const am = aircraftMap();
        const moved = [...followed.entries()].map(([id, f]) => ({ id, f, d: Math.abs(f.lat - f.first[0]) + Math.abs(f.lng - f.first[1]) }))
          .sort((x, y) => y.d - x.d);
        out.changeCounts = moved.slice(0, 20).map(x => x.f.changes.length);
        out.aircraft = moved.slice(0, 3).map(x => {
          let record = null;
          try { record = JSON.parse(JSON.stringify(am[x.id], (k, v) => typeof v === 'string' && v.length > 80 ? v.slice(0, 80) : v)); } catch (_) {}
          let marker = null;
          try { const mk = store && store.$state && entryFor(store.$state.aircraftMarkers, x.id); marker = mk === undefined ? 'none' : shape(mk, 3); } catch (_) {}
          return { id: x.id, record, marker, changes: x.f.changes, shots: x.f.shots };
        });
        out.now = Date.now();
      } catch (e) { note(e); } finally {
        diagRunning = false;
      }
      send('diag', { text: JSON.stringify(out) });
    }

    requestAnimationFrame(tick);
  }

  // ---------------------------------------------------------------- FR24 hooks

  function getPinia() {
    const app = document.querySelector('#app');
    const vue = app && app.__vue_app__;
    return (vue && vue.config && vue.config.globalProperties && vue.config.globalProperties.$pinia) || null;
  }

  function findStore() {
    const pinia = getPinia();
    if (!pinia || !pinia._s) return null;
    const named = pinia._s.get('aircraft');
    if (named && named.$state && named.$state.aircraftMap) return named;
    for (const s of pinia._s.values()) {
      if (s && s.$state && s.$state.aircraftMap) return s;
    }
    return null;
  }

  const storeTimer = setInterval(() => {
    let s = null;
    try { s = findStore(); } catch (_) {}
    if (!s) return;
    clearInterval(storeTimer);
    store = s;
    console.log(TAG, 'aircraft data found');
    try { s.$subscribe(() => scheduleCompute()); } catch (_) {}
    compute();
  }, 300);

  // Safety net in case the store is updated in a way $subscribe doesn't report.
  setInterval(() => { if (store && document.visibilityState === 'visible') scheduleCompute(); }, 3000);

  let layerAdded = false;
  let overlayView = null;

  function attachMap(m) {
    if (map || !m || typeof m.getDiv !== 'function') return;
    if (!m.getDiv()) return;
    map = m;
    layerAdded = false;
    layer = document.createElement('div');
    layer.dataset.skycardsRadar = 'rings';
    layer.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;pointer-events:none;';
    layer.style.fontFamily = (document.body && getComputedStyle(document.body).fontFamily) || 'sans-serif';
    const mine = layer;
    const ov = overlayView = new google.maps.OverlayView();
    ov.onAdd = function () {
      if (layer !== mine) return;
      const panes = this.getPanes();
      const target = panes && (panes.floatPane || panes.overlayMouseTarget || panes.overlayLayer);
      if (!target) return;
      target.appendChild(mine);
      layerAdded = true;
    };
    ov.onRemove = function () { if (layer === mine) overlayProj = null; mine.remove(); };
    ov.draw = function () {
      if (layer !== mine) return;
      overlayProj = this.getProjection();
      if (!rings.size && matches.length) draw();
      else { place(); scheduleDraw(); }
    };
    ov.setMap(m);
    m.addListener('idle', scheduleCompute);
    m.addListener('bounds_changed', () => { lastMoved = performance.now(); });
    console.log(TAG, 'map found');
    report();
  }

  let MapClass = null;

  // Catch an existing map the next time the page uses it. Safe to call again.
  function armCatch() {
    if (!MapClass) return;
    ['getBounds', 'getZoom', 'getCenter'].forEach(name => {
      const cur = MapClass.prototype[name];
      if (typeof cur !== 'function' || cur.__scr) return;
      const wrapped = function () {
        if (!map) { try { attachMap(this); } catch (e) { console.warn(TAG, e); } }
        if (map && MapClass.prototype[name] === wrapped) MapClass.prototype[name] = cur;
        return cur.apply(this, arguments);
      };
      wrapped.__scr = true;
      MapClass.prototype[name] = wrapped;
    });
  }

  // FR24 is a single-page app: if it rebuilds the map, our layer is thrown away
  // with it. Notice that and attach to the new map.
  setInterval(() => {
    if (!map || !layer || !layerAdded || layer.isConnected) return;
    console.log(TAG, 'map was rebuilt, re-attaching');
    try { if (overlayView) overlayView.setMap(null); } catch (_) {}
    overlayView = null;
    layerAdded = false;
    map = null; layer = null; overlayProj = null;
    rings.clear();
    tracks.clear();
    armCatch();
  }, 2000);

  function hookMaps() {
    const gm = google.maps;
    // 1) Catch the map as it is created.
    const Orig = MapClass = gm.Map;
    function Patched(el, opts) {
      const m = new Orig(el, opts);
      try { attachMap(m); } catch (e) { console.warn(TAG, e); }
      return m;
    }
    Patched.prototype = Orig.prototype;
    Object.keys(Orig).forEach(k => { try { Patched[k] = Orig[k]; } catch (_) {} });
    try { gm.Map = Patched; } catch (_) {}

    // 2) If it already exists, catch it the next time the page uses it.
    armCatch();
  }

  const mapTimer = setInterval(() => {
    if (!(window.google && google.maps && google.maps.Map && google.maps.OverlayView)) return;
    clearInterval(mapTimer);
    try { hookMaps(); } catch (e) { console.warn(TAG, 'map hook failed', e); }
  }, 50);

  // Tell the bridge we're ready for settings + data.
  send('ready', {});
  setTimeout(() => { if (!settings) send('ready', {}); }, 1500);
})();
