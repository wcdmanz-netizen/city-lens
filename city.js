/* City Lens loader: pick a city, load its pack (this phone → shared database → generate with Claude),
   then hand it to the Lens app as window.BRIS and start app.js. */
(() => {
  'use strict';
  const API = String(window.CITY_API || '').replace(/\/+$/, '');
  const DB = String(window.BRIS_DB || '').replace(/\/+$/, '');
  const $ = (s) => document.querySelector(s);
  const qs = new URLSearchParams(location.search);
  const slugify = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
  const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // Claude's text may use <b>/<i> only; everything else is escaped.
  const rich = (t) => esc(t).replace(/&lt;(\/?)(b|i)&gt;/g, '<$1$2>');
  const LS = { get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} } };
  const dist = (a, b) => { const r = Math.PI / 180, dLa = (b.lat - a.lat) * r, dLn = (b.lng - a.lng) * r; const x = Math.sin(dLa / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLn / 2) ** 2; return 12742000 * Math.asin(Math.sqrt(x)); };

  // ---------- pack validation + sanitising ----------
  function cleanPlace(p, centre) {
    const lat = +p.lat, lng = +p.lng;
    if (!p.name || !isFinite(lat) || !isFinite(lng)) return null;
    if (centre && dist(centre, { lat, lng }) > 60000) return null;
    const q = p.quiz || {}; const a = Array.isArray(q.a) ? q.a.slice(0, 4).map(rich) : [];
    return {
      id: slugify(p.id || p.name) || `p${Math.random().toString(36).slice(2, 7)}`, name: rich(p.name), short: rich(String(p.short || p.name).slice(0, 18)),
      emoji: esc(String(p.emoji || '📍').slice(0, 4)), lat, lng, cost: [0, 1, 2].includes(+p.cost) ? +p.cost : 0,
      area: rich(p.area || ''), mins: Math.max(5, Math.min(600, +p.mins || 30)), tag: rich(p.tag || ''), blurb: rich(p.blurb || ''),
      tips: (Array.isArray(p.tips) ? p.tips : []).slice(0, 3).map(rich), lookFor: rich(p.lookFor || 'Look around: what catches your eye first?'),
      quiz: a.length >= 2 ? { q: rich(q.q || ''), a, c: Math.max(0, Math.min(a.length - 1, +q.c || 0)) } : { q: `Which city is ${rich(p.name)} in?`, a: ['This one', 'Somewhere else'], c: 0 },
      link: /^https:\/\//.test(p.link || '') ? String(p.link) : `https://www.google.com/maps/search/${encodeURIComponent(`${p.name}`)}`,
      verified: !!p.verified
    };
  }
  function finishPack(meta, places, routes, missions) {
    const ids = new Set(places.map((p) => p.id));
    const centre = { lat: +meta.lat, lng: +meta.lng };
    return {
      v: 1, slug: meta.slug, name: rich(meta.name), countryName: rich(meta.country || ''), tz: meta.tz || Intl.DateTimeFormat().resolvedOptions().timeZone,
      intro: rich(meta.intro || ''),
      home: { name: `Central ${rich(meta.name)} (demo spot)`, ...centre },
      country: { title: rich(meta.country_note?.title || 'About this place'), body: rich(meta.country_note?.body || '') },
      hunt: { emoji: esc(String(meta.hunt?.emoji || '🦉').slice(0, 4)), name: rich(meta.hunt?.name || 'owl'), story: rich(meta.hunt?.story || '') },
      places,
      routes: routes.map((r) => ({ name: rich(r.name), desc: rich(r.desc || ''), stops: (r.stops || []).map(slugify).filter((s) => ids.has(s)) })).filter((r) => r.stops.length >= 2),
      missions: missions.map((m) => ({
        id: 'quest', title: rich(m.title || 'City Quest'), emoji: esc(String(m.emoji || '🧭').slice(0, 4)), bonus: 30, when: rich(m.when || ''), intro: rich(m.intro || ''),
        steps: (m.steps || []).map((s) => s.type === 'walk' ? { type: 'walk', metres: Math.max(200, Math.min(1500, +s.metres || 400)), title: rich(s.title || 'Walk'), task: rich(s.task || ''), challenge: rich(s.challenge || '') }
          : { type: 'place', place: slugify(s.place), radius: 150, title: rich(s.title || ''), task: rich(s.task || ''), challenge: rich(s.challenge || '') })
          .filter((s) => s.type === 'walk' || ids.has(s.place))
      })).filter((m) => m.steps.filter((s) => s.type === 'place').length >= 1),
      generated: Date.now()
    };
  }

  // ---------- storage: this phone, then the shared database ----------
  const packKey = (slug) => `cityLens:pack:${slug}`;
  async function fetchShared(slug) {
    if (!DB) return null;
    try {
      const r = await fetch(`${DB}/cities/${encodeURIComponent(slug)}.json`, { cache: 'no-store' });
      const v = r.ok ? await r.json() : null;
      return v && typeof v.json === 'string' ? JSON.parse(v.json) : null;
    } catch { return null; }
  }
  async function saveShared(pack) {
    if (!DB) return;
    const json = JSON.stringify(pack);
    try {
      await fetch(`${DB}/cities/${pack.slug}.json`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: pack.name, json, t: Date.now() }) });
      await fetch(`${DB}/idx/${pack.slug}.json`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: pack.name, country: pack.countryName, n: pack.places.length, t: Date.now() }) });
    } catch {}
  }
  async function listShared() {
    if (!DB) return [];
    try { const r = await fetch(`${DB}/idx.json`, { cache: 'no-store' }); const v = (await r.json()) || {}; return Object.entries(v).map(([slug, m]) => ({ slug, ...m })).sort((a, b) => b.t - a.t).slice(0, 12); } catch { return []; }
  }

  // ---------- start the Lens with a pack ----------
  function launch(pack) {
    LS.set('cityLens:current', pack.slug);
    LS.set(packKey(pack.slug), pack);
    if (qs.get('city') !== pack.slug) { qs.set('city', pack.slug); history.replaceState(null, '', `${location.pathname}?${qs}`); }
    window.BRIS = pack;
    document.title = `${pack.name.replace(/<[^>]+>/g, '')} · City Lens`;
    $('#picker').remove();
    $('#cityName').innerHTML = pack.name;
    const s = document.createElement('script'); s.src = 'app.js'; document.body.appendChild(s);
  }
  window.CityLens = { changeCity() { LS.set('cityLens:current', ''); location.href = location.pathname; } };

  // ---------- picker UI ----------
  let map = null; const markers = [];
  function ensureMap(centre) {
    $('#pkMapWrap').hidden = false;
    if (!map) {
      map = L.map('pkMap', { zoomControl: false, attributionControl: true }).setView([centre.lat, centre.lng], 13);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
    } else map.setView([centre.lat, centre.lng], 13);
  }
  function dropPin(p) {
    const icon = L.divIcon({ className: '', html: `<div class="pk-pin${p.verified ? ' ok' : ''}">${p.emoji}</div>`, iconSize: [30, 30], iconAnchor: [15, 15] });
    const m = L.marker([p.lat, p.lng], { icon }).addTo(map).bindTooltip(p.short.replace(/<[^>]+>/g, ''));
    markers.push(m);
    if (markers.length > 1) map.fitBounds(L.featureGroup(markers).getBounds().pad(0.15), { maxZoom: 15 });
  }
  const log = (html) => { const li = document.createElement('li'); li.innerHTML = html; $('#pkLog').appendChild(li); li.scrollIntoView({ block: 'nearest' }); return li; };
  const setStage = (t) => { $('#pkStage').textContent = t; };

  // Nominatim check of each place, one a second (their fair-use limit)
  const geoQueue = []; let geoBusy = false;
  function verify(p, cityName, centre, onDone) { geoQueue.push({ p, cityName, centre, onDone }); runGeo(); }
  async function runGeo() {
    if (geoBusy) return; geoBusy = true;
    while (geoQueue.length) {
      const { p, cityName, centre, onDone } = geoQueue.shift();
      try {
        const vb = `${centre.lng - 0.35},${centre.lat + 0.35},${centre.lng + 0.35},${centre.lat - 0.35}`;
        const plain = (s) => String(s).replace(/<[^>]+>/g, '').replace(/&amp;/g, '&');
        const u = `https://nominatim.openstreetmap.org/search?format=json&limit=1&viewbox=${vb}&bounded=1&q=${encodeURIComponent(`${plain(p.name)}, ${plain(cityName)}`)}`;
        const j = await fetch(u).then((r) => r.json());
        if (j && j[0]) {
          const g = { lat: +j[0].lat, lng: +j[0].lon };
          if (dist(g, p) < 3000) { p.lat = +g.lat.toFixed(5); p.lng = +g.lng.toFixed(5); p.verified = true; }
        }
      } catch {}
      onDone(p);
      await new Promise((r) => setTimeout(r, 1100));
    }
    geoBusy = false;
  }

  async function generate(cityInput) {
    if (!API) { setStage('The discovery server isn\'t connected yet (CITY_API in config.js).'); return; }
    $('#pkForm').hidden = true; $('#pkShared').hidden = true; $('#pkRun').hidden = false; $('#pkLog').innerHTML = '';
    setStage(`Asking Claude about ${cityInput}…`);
    const started = Date.now();
    const tick = setInterval(() => { $('#pkTime').textContent = `${Math.round((Date.now() - started) / 1000)} s`; }, 500);
    let meta = null; const places = [], routes = [], missions = [];
    let pendingGeo = 0, streamDone = false;
    const maybeFinish = () => {
      if (!streamDone || pendingGeo > 0) return;
      clearInterval(tick);
      if (!meta || places.length < 4) { setStage('Claude didn\'t return enough places. Try again, or try a bigger city.'); $('#pkRetry').hidden = false; return; }
      const pack = finishPack(meta, places, routes, missions);
      const ok = places.filter((p) => p.verified).length;
      setStage(`${places.length} places ready (${ok} checked against OpenStreetMap) in ${Math.round((Date.now() - started) / 1000)} s.`);
      saveShared(pack);
      const go = $('#pkGo'); go.hidden = false; go.textContent = `Start exploring ${pack.name.replace(/<[^>]+>/g, '')}`;
      go.onclick = () => launch(pack);
    };
    let res;
    try {
      res = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ city: cityInput }) });
    } catch { clearInterval(tick); setStage('Couldn\'t reach the discovery server. Check your connection.'); $('#pkRetry').hidden = false; return; }
    if (!res.ok) { clearInterval(tick); setStage(await res.text().catch(() => `Error ${res.status}`)); $('#pkRetry').hidden = false; return; }

    const reader = res.body.getReader(); const dec = new TextDecoder();
    let sse = '', text = '', lineStart = 0, searchQ = '', searchLi = null;
    const handleLine = (line) => {
      line = line.trim(); if (!line.startsWith('{')) return;
      let o; try { o = JSON.parse(line); } catch { return; }
      if (o.type === 'city' && !meta) {
        meta = { ...o, slug: slugify(`${o.name}-${o.country || ''}`) };
        ensureMap({ lat: +o.lat, lng: +o.lng });
        setStage(`Exploring ${o.name}…`);
        log(`🗺️ <b>${esc(o.name)}</b>${o.country ? `, ${esc(o.country)}` : ''}`);
      } else if (o.type === 'place' && meta) {
        const p = cleanPlace(o, { lat: +meta.lat, lng: +meta.lng }); if (!p) return;
        if (places.some((x) => x.id === p.id)) p.id += `-${places.length}`;
        places.push(p); pendingGeo++;
        const li = log(`${p.emoji} ${p.name} <small>checking map…</small>`);
        verify(p, meta.name, { lat: +meta.lat, lng: +meta.lng }, (pp) => {
          pendingGeo--; dropPin(pp);
          li.querySelector('small').textContent = pp.verified ? '✓ on the map' : '≈ Claude\'s position';
          $('#pkCount').textContent = `${places.length} places`;
          maybeFinish();
        });
      } else if (o.type === 'route') routes.push(o);
      else if (o.type === 'mission') missions.push(o);
    };
    try {
      for (;;) {
        const { value, done } = await reader.read(); if (done) break;
        sse += dec.decode(value, { stream: true });
        let i;
        while ((i = sse.indexOf('\n\n')) >= 0) {
          const block = sse.slice(0, i); sse = sse.slice(i + 2);
          const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
          if (!data) continue;
          let ev; try { ev = JSON.parse(data); } catch { continue; }
          if (ev.type === 'content_block_start' && ev.content_block?.type === 'server_tool_use') { searchQ = ''; searchLi = log('🔎 Searching the web…'); setStage('Checking what\'s on now…'); }
          else if (ev.type === 'content_block_delta' && ev.delta?.type === 'input_json_delta') {
            searchQ += ev.delta.partial_json || '';
            const m = searchQ.match(/"query"\s*:\s*"([^"]*)/); if (m && searchLi) searchLi.innerHTML = `🔎 Searching: <i>${esc(m[1])}</i>`;
          } else if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') {
            text += ev.delta.text;
            let nl;
            while ((nl = text.indexOf('\n', lineStart)) >= 0) { handleLine(text.slice(lineStart, nl)); lineStart = nl + 1; }
          } else if (ev.type === 'error') { log(`⚠️ ${esc(ev.error?.message || 'Claude stopped early')}`); }
        }
      }
      handleLine(text.slice(lineStart));
    } catch { log('⚠️ The connection dropped. Using what arrived.'); }
    streamDone = true; maybeFinish();
  }

  async function useMyLocation() {
    const b = $('#pkHere'); b.textContent = 'Finding you…';
    try {
      const pos = await new Promise((ok, no) => navigator.geolocation.getCurrentPosition(ok, no, { timeout: 15000, maximumAge: 600000 }));
      const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&zoom=10&lat=${pos.coords.latitude}&lon=${pos.coords.longitude}`).then((x) => x.json());
      const a = r.address || {};
      $('#pkCity').value = [a.city || a.town || a.village || a.municipality || a.county, a.country].filter(Boolean).join(', ');
      b.textContent = '📍 Use where I am';
    } catch { b.textContent = 'Couldn\'t find you. Type a city'; }
  }

  async function openCity(name) {
    const slugGuess = slugify(name);
    // exact slug from the shared list, else generate
    const shared = (await listShared()).find((c) => c.slug === slugGuess || c.slug.startsWith(`${slugGuess}-`));
    if (shared) { const pk = LS.get(packKey(shared.slug)) || await fetchShared(shared.slug); if (pk) return launch(pk); }
    generate(name);
  }

  async function boot() {
    const want = qs.get('city') || LS.get('cityLens:current');
    if (want) {
      const local = LS.get(packKey(want));
      if (local) return launch(local);
      $('#pkStage').textContent = 'Loading city…'; $('#pkRun').hidden = false; $('#pkForm').hidden = true;
      const shared = await fetchShared(want);
      if (shared) return launch(shared);
      $('#pkRun').hidden = true; $('#pkForm').hidden = false;
    }
    $('#pkForm').addEventListener('submit', (e) => { e.preventDefault(); const v = $('#pkCity').value.trim(); if (v.length >= 2) openCity(v); });
    $('#pkHere').addEventListener('click', useMyLocation);
    $('#pkRetry').addEventListener('click', () => location.reload());
    const list = await listShared();
    if (list.length) {
      $('#pkShared').hidden = false;
      $('#pkList').innerHTML = list.map((c) => `<button data-slug="${esc(c.slug)}"><b>${c.name ? rich(c.name) : esc(c.slug)}</b><small>${typeof c.country === 'string' ? rich(c.country) : ''} · ${+c.n || 0} places</small></button>`).join('');
      document.querySelectorAll('#pkList button').forEach((b) => b.addEventListener('click', async () => {
        const pk = LS.get(packKey(b.dataset.slug)) || await fetchShared(b.dataset.slug); if (pk) launch(pk);
      }));
    }
  }
  boot();
})();
