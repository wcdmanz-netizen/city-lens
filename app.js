/* City Lens — a light, location-based AR explorer for any city (pack from city.js).
   Camera feed + GPS + compass: places float in the direction they really are. */
(() => {
  'use strict';
  const D = window.BRIS;
  const STORE = `cityLens:${D.slug || 'x'}`;
  const CITY = D.name || 'the city';
  const TZ = D.tz || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const HUNT = D.hunt || { emoji: '🦉', name: 'owl', story: '' };
  function load() { try { return JSON.parse(localStorage.getItem(STORE)) || { who: '', s: {}, demo: false }; } catch { return { who: '', s: {}, demo: false }; } }
  let save = load();
  // ---- pick-a-path: conference extras only for people here for it, and only while it's on ----
  const CONF = D.conference || null;
  const confLive = () => !!CONF && Date.now() < Date.parse(CONF.ends);
  const PATH = save.path === 'conf' && confLive() ? 'conf' : 'visit';
  if (PATH === 'visit') {
    D.places = D.places.filter((p) => !p.conf);
    D.missions = (D.missions || []).filter((m) => !m.conf).map((m) => ({
      ...m, closes: undefined, date: undefined, when: m.whenVisit || m.when, intro: m.introVisit || m.intro,
      steps: m.steps.map((x) => ({ ...x, task: x.taskVisit || x.task, challenge: x.challengeVisit || x.challenge }))
    }));
  }
  const P = D.places;
  const byId = Object.fromEntries(P.map((p) => [p.id, p]));
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const NEAR_M = 150;
  const HFOV = 52, VFOV = 70; // approximate rear-camera field of view, portrait

  // ---------- state ----------
  const st = {
    pos: null, acc: null, heading: null, pitch: 90, range: 1500, view: 'ar',
    camStream: null, wantCam: true, map: null, mapMarkers: {}, meMarker: null,
    costFilter: 'all', manualHeading: 0, nearToasted: new Set(), hasOrientation: false
  };
  function persist() { try { localStorage.setItem(STORE, JSON.stringify(save)); } catch {} if (typeof scheduleSync === 'function') scheduleSync(); }
  const rec = (id) => (save.s[id] ||= {});
  const points = () => Object.values(save.s).reduce((n, r) => n + (r.stamp ? 10 : 0) + (r.quiz ? 5 : 0) + (r.look ? 5 : 0), 0)
    + Object.values(save.tr || {}).reduce((n, v) => n + (+v || 0), 0) + Math.min(10, save.photos || 0) * 5
    + Object.entries(save.m || {}).reduce((n, [id, m]) => n + (m.steps || 0) * 5 + (m.done ? ((D.missions || []).find((x) => x.id === id)?.bonus || 0) : 0), 0);
  const stampCount = () => Object.values(save.s).filter((r) => r.stamp).length;

  // ---------- geo maths ----------
  const R = 6371000, rad = Math.PI / 180, deg = 180 / Math.PI;
  function dist(a, b) {
    const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  function bearing(a, b) {
    const y = Math.sin((b.lng - a.lng) * rad) * Math.cos(b.lat * rad);
    const x = Math.cos(a.lat * rad) * Math.sin(b.lat * rad) - Math.sin(a.lat * rad) * Math.cos(b.lat * rad) * Math.cos((b.lng - a.lng) * rad);
    return (Math.atan2(y, x) * deg + 360) % 360;
  }
  const norm180 = (d) => ((d + 540) % 360) - 180;
  const fmtDist = (m) => (m == null ? '' : m < 950 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(m < 9500 ? 1 : 0)} km`);
  const walkMins = (m) => Math.max(1, Math.round(m / 80));
  const costLabel = (c) => ['Free', 'Low cost', 'Paid'][c];
  const costCls = (c) => ['free', 'cheap', 'paid'][c];
  const here = () => (save.demo ? D.home : st.pos);
  const distTo = (p) => (here() ? dist(here(), p) : null);

  // ---------- welcome ----------
  // ---------- invites + crew (no server: links carry the data) ----------
  save.crew ||= {};
  save.dev ||= Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  const newCrewId = () => Math.random().toString(36).slice(2, 8) + Math.random().toString(36).slice(2, 6);
  const qs = new URLSearchParams(location.search);
  const clean = (n) => String(n || '').replace(/[<>&"]/g, '').trim().slice(0, 24);
  const b64e = (o) => btoa(unescape(encodeURIComponent(JSON.stringify(o)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const b64d = (s) => JSON.parse(decodeURIComponent(escape(atob(s.replace(/-/g, '+').replace(/_/g, '/')))));
  const inviter = clean(qs.get('from'));
  let incoming = null;
  if (qs.get('p')) {
    try {
      const d = b64d(qs.get('p')); const n = clean(d.n);
      if (n) {
        incoming = { n, s: (d.s || []).filter((id) => byId[id]), pts: +d.pts || 0, t: +d.t || Date.now() };
        if (n.toLowerCase() !== String(save.who || '').toLowerCase()) {
          const old = save.crew[n.toLowerCase()];
          if (!old || old.t <= incoming.t) save.crew[n.toLowerCase()] = incoming;
          persist();
        }
      }
    } catch {}
  }
  const crewParam = String(qs.get('crew') || '').replace(/[^a-z0-9]/gi, '').slice(0, 20);
  if (crewParam && crewParam !== save.crew_id) { save.crew_id = crewParam; save.live = {}; }
  // keep the crew in the address so "Add to Home Screen" saves an app that opens on the right crew
  {
    const keep = new URLSearchParams();
    keep.set('city', D.slug);
    if (save.crew_id) keep.set('crew', save.crew_id);
    if (inviterRaw()) keep.set('from', inviterRaw());
    const q = keep.toString();
    if (location.search !== (q ? `?${q}` : '')) history.replaceState(null, '', location.pathname + (q ? `?${q}` : ''));
  }
  function inviterRaw() { return clean(qs.get('from')); }
  if (inviter && !localStorage.getItem(STORE + ':seen')) {
    $('#invite').hidden = false; $('#invite').innerHTML = `👋 <b>${inviter}</b> invited you to explore ${CITY} with the crew.`;
    if (!save.crew[inviter.toLowerCase()]) { save.crew[inviter.toLowerCase()] = { n: inviter, s: [], pts: 0, t: 0 }; }
  }
  $('#who').value = save.who || '';
  $('#start').addEventListener('click', () => begin(true));
  $('#skipAR').addEventListener('click', () => begin(false));
  if (localStorage.getItem(STORE + ':seen') && save.who) {
    $('#start').textContent = `Keep exploring, ${save.who}`;
  }
  if (incoming && localStorage.getItem(STORE + ':seen')) {
    $('#invite').hidden = false; $('#invite').innerHTML = `🏆 <b>${incoming.n}</b>'s score is on your crew board now.`;
    st.openPassport = true;
  }

  async function begin(withAR, quiet) {
    if (!quiet) {
      const n = clean($('#who').value);
      if (!n) { $('#who').focus(); $('#who').placeholder = 'Pop your name in first'; return; }
      save.who = n;
    }
    localStorage.setItem(STORE + ':seen', '1');
    if (window.BRIS_DB && !save.crew_id) { save.crew_id = newCrewId(); history.replaceState(null, '', `${location.pathname}?city=${D.slug}&crew=${save.crew_id}`); }
    persist();
    pointer(false);
    $('#welcome').hidden = true; $('#tabs').hidden = false;
    st.wantCam = withAR && !save.saver;
    await askOrientation();
    startGeo();
    renderList(); renderPassport(); renderMissions();
    show(st.openPassport ? 'passport' : withAR ? 'ar' : 'map');
    st.syncNow && st.syncNow();
    st.begun = true; kick(); checkBattery();
  }

  // ---------- sensors ----------
  async function askOrientation() {
    try {
      if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
        const r = await DeviceOrientationEvent.requestPermission();
        if (r !== 'granted') { toast('Motion access denied — drag the view to look around'); return; }
      }
    } catch { /* not a user gesture or unsupported */ }
    let gotAbs = false;
    const smooth = (h) => {
      if (st.heading == null) { st.heading = h; return; }
      st.heading = (st.heading + norm180(h - st.heading) * 0.18 + 360) % 360;
    };
    window.addEventListener('deviceorientationabsolute', (e) => {
      if (e.alpha == null) return;
      gotAbs = true; st.hasOrientation = true;
      smooth(fromEuler(e.alpha, e.beta, e.gamma));
      st.pitch = st.pitch + ((e.beta ?? 90) - st.pitch) * 0.2;
    }, true);
    window.addEventListener('deviceorientation', (e) => {
      if (e.webkitCompassHeading != null) { // iOS
        st.hasOrientation = true;
        smooth((e.webkitCompassHeading + screenAngle()) % 360);
        st.pitch = st.pitch + ((e.beta ?? 90) - st.pitch) * 0.2;
      } else if (!gotAbs && e.absolute && e.alpha != null) {
        st.hasOrientation = true;
        smooth(fromEuler(e.alpha, e.beta, e.gamma));
        st.pitch = st.pitch + ((e.beta ?? 90) - st.pitch) * 0.2;
      }
    }, true);
  }
  const screenAngle = () => (screen.orientation && screen.orientation.angle) || window.orientation || 0;
  // Compass heading of the direction the back camera points (W3C DeviceOrientation spec method).
  // Heading the phone is "pointing", robust at any tilt. Uses the rotation matrix from the
  // W3C DeviceOrientation spec: the horizontal direction of the camera (back of phone) plus the
  // top edge. Held upright the camera term dominates; held flat (walking, reading the screen)
  // the top edge does, so the heading never collapses to noise.
  function fromEuler(alpha, beta, gamma) {
    const a = alpha * rad, b = beta * rad, g = gamma * rad;
    const cA = Math.cos(a), sA = Math.sin(a), cB = Math.cos(b), sB = Math.sin(b), cG = Math.cos(g), sG = Math.sin(g);
    const m12 = -cB * sA, m22 = cA * cB;                     // top edge (device Y) in east/north
    const m13 = cG * sA * sB + cA * sG, m23 = sA * sG - cA * cG * sB; // screen normal (device Z)
    const east = -m13 + m12, north = -m23 + m22;             // camera direction + top edge
    if (Math.abs(east) + Math.abs(north) < 1e-6) return st.heading ?? 0;
    return ((Math.atan2(east, north) * deg + screenAngle()) % 360 + 360) % 360;
  }

  // GPS is the biggest battery cost after the camera: precise only when the Lens, the guide,
  // a quest or location sharing needs it; otherwise a relaxed, cached fix.
  let geoWatch = null, geoHigh = null;
  function wantHighGPS() {
    if (st.guide) return true;
    if (save.saver) return false;
    return st.view === 'ar' || !!(typeof activeMission === 'function' && activeMission()) || !!(typeof sharing === 'function' && sharing());
  }
  function stopGeo() { if (geoWatch !== null) { navigator.geolocation.clearWatch(geoWatch); geoWatch = null; geoHigh = null; } }
  function startGeo(force) {
    if (!('geolocation' in navigator)) { setStatus('No GPS on this device — try Demo mode in Passport'); return; }
    const high = wantHighGPS();
    if (!force && geoWatch !== null && high === geoHigh) return;
    stopGeo(); geoHigh = high;
    geoWatch = navigator.geolocation.watchPosition((p) => {
      st.pos = { lat: p.coords.latitude, lng: p.coords.longitude }; st.acc = p.coords.accuracy;
      onMove();
    }, (err) => {
      if (err.code === 1) {
        setStatus('📍 Location is off. Tap here to fix');
        $('#status').classList.add('fix');
        if (!st.geoHelpShown) { st.geoHelpShown = true; setTimeout(locationHelp, 600); }
      } else setStatus('Still looking for GPS…');
    }, high ? { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 } : { enableHighAccuracy: false, maximumAge: 60000, timeout: 30000 });
  }
  function locationHelp() {
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const app = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
    const steps = ios ? `<ol>
        <li>Open <b>Settings → Privacy &amp; Security → Location Services</b>. Make sure it's on, then scroll down to <b>Safari Websites</b> and choose <b>While Using the App</b> (with <b>Precise Location</b> on).</li>
        <li>${app ? 'Then <b>Settings → Apps → Safari → Location</b> → <b>Ask</b> or <b>Allow</b>.' : 'Back here in Safari, tap <b>aA</b> in the address bar → <b>Website Settings</b> → <b>Location</b> → <b>Allow</b>.'}</li>
        <li>${app ? 'Swipe this app closed and reopen it.' : 'Reload this page.'}</li></ol>
        <p class="fine">Still stuck? Delete the home-screen icon and add it again from the invite link; that resets the question.</p>`
      : `<ol><li>Tap the <b>lock / settings icon</b> next to the web address (or long-press the app icon → <b>App info</b> → <b>Permissions</b>).</li>
        <li>Set <b>Location</b> to <b>Allow</b>.</li><li>Check your phone's Location is switched on, then tap Try again.</li></ol>`;
    openSheet(`<h2>📍 Turn on location</h2><p>City Lens needs your location to show what's around you, guide you and give stamps. It stays on your phone unless you choose to share it with the crew.</p>${steps}
      <div class="actions"><button class="btn go" id="geoRetry">Try again</button><button class="btn" id="geoDemo">Use Demo mode instead</button></div>`);
    $('#geoRetry').addEventListener('click', () => { closeSheet(); $('#status').classList.remove('fix'); setStatus('Finding you…'); startGeo(true); });
    $('#geoDemo').addEventListener('click', () => { save.demo = true; persist(); closeSheet(); onMove(); toast(`Demo: you're standing in central ${CITY}`); });
  }
  $('#status').addEventListener('click', () => { if ($('#status').classList.contains('fix')) locationHelp(); });

  function onMove() {
    const h = here(); if (!h) return;
    const far = dist(h, D.home) > 60000;
    if (far && !save.demo) setStatus(`You're not in ${CITY}: turn on Demo mode in Passport to try it`);
    else {
      const near = nearest();
      setStatus(near ? `${near.p.short}: ${fmtDist(near.d)}${st.acc && !save.demo ? ` · ±${Math.round(st.acc)} m` : ''}` : 'Ready');
    }
    // arrival nudges
    for (const p of P) {
      const d = dist(h, p);
      if (d < NEAR_M && !rec(p.id).stamp && !st.nearToasted.has(p.id) && !save.demo) {
        st.nearToasted.add(p.id);
        toast(`${p.emoji} You're at ${p.short}! Tap it to collect the stamp`);
        if (navigator.vibrate) navigator.vibrate([60, 40, 60]);
      }
    }
    if (st.view === 'list') renderList();
    updateMapMe();
    if (st.guide) guideMove();
    missionMove();
    huntMove(); locMove();
  }
  function nearest() {
    let best = null;
    for (const p of P) { const d = distTo(p); if (d != null && (!best || d < best.d)) best = { p, d }; }
    return best;
  }

  // ---------- camera ----------
  // A small, slow stream is plenty behind labels and costs a fraction of the battery of full HD.
  const CAM_TRIES = [
    { video: { facingMode: { ideal: 'environment' }, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 15, max: 20 } }, audio: false },
    { video: { facingMode: 'environment' }, audio: false },
    { video: true, audio: false }
  ];
  let camStarting = false;
  async function startCam() {
    if (!st.wantCam || st.camStream || camStarting || st.camPaused || (st.guide && !st.guideCam)) return;
    if (!navigator.mediaDevices?.getUserMedia) { toast('No camera access here — showing the virtual sky'); return; }
    camStarting = true; let err = null;
    for (const c of CAM_TRIES) {
      try { st.camStream = await navigator.mediaDevices.getUserMedia(c); break; }
      catch (e) { err = e; if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) break; }
    }
    camStarting = false;
    if (!st.camStream) { st.wantCam = false; cameraHelp(err); return; }
    if (st.view !== 'ar' || document.hidden) { stopCam(); return; }
    const v = $('#cam'); v.srcObject = st.camStream; await v.play().catch(() => {});
    st.lastTouch = Date.now();
  }
  function stopCam() { if (st.camStream) { st.camStream.getTracks().forEach((t) => t.stop()); st.camStream = null; $('#cam').srcObject = null; } }
  function cameraHelp(e) {
    const name = e && e.name;
    const android = /Android/i.test(navigator.userAgent);
    const msg = name === 'NotAllowedError' || name === 'SecurityError'
      ? (android ? 'Camera is blocked for this app. Tap the 🔒 / ⓘ next to the address (or long-press the app icon → App info → Permissions) and allow Camera, then reopen.' : 'Camera is blocked. Settings → Apps → Safari → Camera → Allow, then reopen.')
      : name === 'NotReadableError' || name === 'AbortError' ? 'The camera is busy in another app. Close other camera apps and try again.'
      : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'Couldn\'t find a rear camera on this device.'
      : 'Couldn\'t start the camera.';
    openSheet(`<h2>📷 Camera not available</h2><p>${msg}</p><p class="fine">The Lens still works without it: labels float over a plain background, steered by the compass.</p>
      <div class="actions"><button class="btn go" id="camRetry">Try again</button><button class="btn" id="camSkip">Carry on without it</button></div>`);
    $('#camRetry').addEventListener('click', () => { closeSheet(); st.wantCam = true; startCam(); });
    $('#camSkip').addEventListener('click', closeSheet);
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { stopCam(); stopGeo(); }
    else if (st.begun) { startGeo(); if (st.view === 'ar') startCam(); kick(); }
  });
  // camera naps after 2 minutes without a touch on the Lens; tap to wake
  st.lastTouch = Date.now();
  window.addEventListener('pointerdown', () => { st.lastTouch = Date.now(); if (st.camPaused) { st.camPaused = false; $('#camNap').hidden = true; if (st.view === 'ar') startCam(); } }, true);
  setInterval(() => {
    if (st.camStream && st.view === 'ar' && Date.now() - st.lastTouch > 120000) {
      stopCam(); st.camPaused = true; $('#camNap').hidden = false;
    }
  }, 15000);

  // ---------- AR render ----------
  const pinsEl = $('#pins');
  const pinEls = {};
  for (const p of P) {
    const b = document.createElement('button');
    b.className = `pin ${costCls(p.cost)}${p.featured ? ' featured' : ''}`;
    b.innerHTML = `<span class="bubble"><span class="em">${p.emoji}</span><span><span class="nm">${p.short}</span><span class="ds"></span></span></span><span class="stem"></span>`;
    b.addEventListener('click', () => openPlace(p.id));
    b.style.display = 'none';
    pinsEl.appendChild(b); pinEls[p.id] = b;
  }
  const radar = $('#radar');
  const cone = document.createElement('div'); cone.className = 'cone'; radar.appendChild(cone);
  const radarDots = {};
  for (const p of P) { const d = document.createElement('div'); d.className = 'dot'; radar.appendChild(d); radarDots[p.id] = d; }

  // drag-to-look when there's no compass (desktop / denied)
  let dragX = null;
  $('#ar').addEventListener('pointerdown', (e) => { if (!st.hasOrientation && !e.target.closest('.pin,.range')) dragX = e.clientX; });
  window.addEventListener('pointermove', (e) => { if (dragX != null) { st.manualHeading = (st.manualHeading - (e.clientX - dragX) * 0.25 + 360) % 360; dragX = e.clientX; } });
  window.addEventListener('pointerup', () => { dragX = null; });

  $$('.range button').forEach((b) => b.addEventListener('click', () => {
    st.range = +b.dataset.r; $$('.range button').forEach((x) => x.classList.toggle('on', x === b));
    toast(st.range >= 12000 ? 'Showing everything' : `Showing places within ${fmtDist(st.range)}`);
  }));

  let rafOn = false, lastDraw = 0, lastFull = 0, lastKey = '';
  function kick() { if (!rafOn && st.begun && st.view === 'ar' && !document.hidden) { rafOn = true; requestAnimationFrame(loop); } }
  function loop(t) {
    if (st.view !== 'ar' || document.hidden) { rafOn = false; return; }
    if (t - lastDraw >= 50) {
      const hd = st.hasOrientation && st.heading != null ? st.heading : st.manualHeading;
      const hh = here();
      const key = `${Math.round(hd * 2)}|${Math.round(st.hasOrientation ? st.pitch : 90)}|${hh ? hh.lat.toFixed(5) + hh.lng.toFixed(5) : ''}|${st.range}|${st.guide ? st.guide.idx + ':' + st.guide.arrived : ''}|${innerWidth}x${innerHeight}`;
      if (key !== lastKey || t - lastFull > 1000) { drawAR(); lastKey = key; lastFull = t; }
      lastDraw = t;
    }
    requestAnimationFrame(loop);
  }
  function drawAR() {
    const W = innerWidth, H = innerHeight - 64;
    const heading = st.hasOrientation && st.heading != null ? st.heading : st.manualHeading;
    const pitch = st.hasOrientation ? st.pitch : 90;
    $('#headingTxt').textContent = `${Math.round(heading)}° ${['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(heading / 45) % 8]}`;
    const pxH = W / HFOV, pxV = H / VFOV;
    const horizonY = H / 2 + (pitch - 90) * pxV;
    $('#horizon').style.top = `${horizonY}px`;
    const h = here();
    let left = 0, right = 0;
    const vis = [];
    for (const p of P) {
      const el = pinEls[p.id], dot = radarDots[p.id];
      if (!h) { el.style.display = 'none'; dot.style.display = 'none'; continue; }
      const d = dist(h, p), br = bearing(h, p), diff = norm180(br - heading);
      // radar (up = the way you're facing)
      const rr = Math.min(1, d / st.range) * 48;
      dot.style.display = d <= st.range ? '' : 'none';
      dot.style.left = `${52 + Math.sin(diff * rad) * rr}px`; dot.style.top = `${52 - Math.cos(diff * rad) * rr}px`;
      dot.classList.toggle('done', !!rec(p.id).stamp);
      if (st.guide && p.id !== st.guide.id) { el.style.display = 'none'; continue; }
      if (d > st.range && !st.guide) { el.style.display = 'none'; continue; }
      if (Math.abs(diff) > HFOV / 2 + 6) { el.style.display = 'none'; diff < 0 ? left++ : right++; continue; }
      vis.push({ p, d, x: Math.min(W - 78, Math.max(78, W / 2 + diff * pxH)) });
    }
    // stack overlapping labels into lanes; nearer places sit lower and larger
    vis.sort((a, b) => a.d - b.d);
    const lanes = [];
    for (const v of vis) {
      let lane = 0;
      while ((lanes[lane] || []).some((x) => Math.abs(x - v.x) < 130)) lane++;
      (lanes[lane] ||= []).push(v.x);
      const scale = Math.max(0.72, Math.min(1.1, 1.15 - Math.log10(Math.max(v.d, 50)) * 0.12));
      const y = horizonY - 70 - lane * 62 + Math.min(40, 60 / Math.log10(Math.max(v.d, 20)));
      const el = v.p && pinEls[v.p.id];
      el.style.display = '';
      el.style.zIndex = String(1000 - Math.round(v.d / 10));
      el.style.transform = `translate(${v.x}px, ${y}px) translate(-50%, -100%) scale(${scale})`;
      el.classList.toggle('done', !!rec(v.p.id).stamp);
      el.classList.toggle('target', !!st.guide && st.guide.id === v.p.id);
      el.classList.toggle('near', v.d < NEAR_M && !rec(v.p.id).stamp);
      el.querySelector('.ds').textContent = `${fmtDist(v.d)} · ${costLabel(v.p.cost)}`;
    }
    drawExtras(heading, W, pxH, horizonY);
    if (st.guide) drawGuide(heading);
    $('#edgeL').textContent = left ? `‹ ${left}` : '';
    $('#edgeR').textContent = right ? `${right} ›` : '';
  }
  function setStatus(t) { $('#status').textContent = t; }

  // ---------- AR guide: follow the walking route with a floating arrow ----------
  // Walking route from the FOSSGIS OSRM foot router (OpenStreetMap data); straight line if unavailable.
  async function fetchRoute(from, to) {
    const u = `https://routing.openstreetmap.de/routed-foot/route/v1/foot/${from.lng},${from.lat};${to.lng},${to.lat}?overview=full&geometries=geojson`;
    try {
      const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 8000);
      const r = await fetch(u, { signal: ctl.signal }); clearTimeout(tm);
      const j = await r.json();
      const c = j?.routes?.[0]?.geometry?.coordinates;
      if (c && c.length > 1) return { path: c.map(([lng, lat]) => ({ lat, lng })), routed: true };
    } catch {}
    return { path: [from, to], routed: false };
  }
  async function startGuide(id) {
    const p = byId[id], h = here();
    if (!h) { toast('Waiting for your location…'); return; }
    st.guide = { id, path: [h, p], idx: 0, routed: false, arrived: false, started: Date.now() };
    st.guideCam = false; stopCam(); $('#gCam').textContent = '📷 Off';
    $('#ar').classList.add('guiding'); document.body.classList.add('guiding'); $('#guide').hidden = false;
    $('#gEmoji').textContent = p.emoji; $('#gName').textContent = p.name; $('#gMeta').textContent = 'Finding a walking route…';
    show('ar');
    const r = await fetchRoute(h, p);
    if (!st.guide || st.guide.id !== id) return;
    // make sure the path ends at the place itself
    const last = r.path[r.path.length - 1];
    if (dist(last, p) > 15) r.path.push({ lat: p.lat, lng: p.lng });
    Object.assign(st.guide, { path: r.path, routed: r.routed, idx: 0 });
    if (!r.routed) toast('No route found — pointing straight there');
    drawRouteOnMap(); guideMove();
  }
  function endGuide() {
    st.guide = null; $('#ar').classList.remove('guiding'); document.body.classList.remove('guiding'); $('#guide').hidden = true;
    if (st.routeLine) { st.routeLine.remove(); st.routeLine = null; }
    st.guideCam = false; startGeo(); if (st.view === 'ar') startCam();
  }
  $('#gEnd').addEventListener('click', endGuide);
  $('#gCam').addEventListener('click', () => {
    if (st.camStream) { stopCam(); st.guideCam = false; toast('Camera off: saves battery while you walk'); }
    else { st.guideCam = true; st.wantCam = true; st.camPaused = false; startCam(); }
    $('#gCam').textContent = st.guideCam ? '📷 On' : '📷 Off';
  });
  // advance along the route: snap to the nearest vertex ahead, then aim ~25 m further on
  function guideMove() {
    const g = st.guide, h = here(); if (!g || !h) return;
    if (st.acc && st.acc > 60 && !save.demo) return; // ignore very rough GPS fixes
    let best = g.idx, bd = Infinity;
    for (let i = g.idx; i < Math.min(g.path.length, g.idx + 40); i++) { const d = dist(h, g.path[i]); if (d < bd) { bd = d; best = i; } }
    g.idx = best;
    // walked off the planned route (different street)? fetch a fresh route from here
    if (bd > 40 && !g.arrived && !g.rerouting && Date.now() - (g.lastRoute || g.started) > 20000) {
      g.rerouting = true; g.lastRoute = Date.now();
      const target = byId[g.id];
      fetchRoute(h, target).then((r) => {
        if (st.guide !== g) return;
        if (dist(r.path[r.path.length - 1], target) > 15) r.path.push({ lat: target.lat, lng: target.lng });
        Object.assign(g, { path: r.path, idx: 0, routed: r.routed, rerouting: false });
        drawRouteOnMap(); toast('🧭 New route from here'); guideMove();
      }).catch(() => { g.rerouting = false; });
    }
    let t = best; while (t < g.path.length - 1 && dist(h, g.path[t]) < 25) t++;
    g.next = g.path[t];
    let remain = dist(h, g.path[best]);
    for (let i = best; i < g.path.length - 1; i++) remain += dist(g.path[i], g.path[i + 1]);
    g.remain = remain;
    const p = byId[g.id], toPlace = dist(h, p);
    // the turn after the next waypoint, for "turn left/right ahead" hints
    let k = t; while (k < g.path.length - 1 && dist(g.path[t], g.path[k]) < 20) k++;
    g.turn = t < g.path.length - 1 && k > t ? norm180(bearing(g.path[t], g.path[k]) - bearing(h, g.path[t])) : 0;
    g.turnIn = dist(h, g.path[t]);
    if (!g.arrived && (toPlace < 35 || (toPlace < NEAR_M && remain < 40))) {
      g.arrived = true; if (navigator.vibrate) navigator.vibrate([80, 60, 80, 60, 200]);
      toast(`${p.emoji} You've arrived at ${p.short}!`);
      setTimeout(() => { endGuide(); if (!missionArrive(p.id)) openPlace(p.id); }, 1600);
    }
    $('#gMeta').textContent = `${fmtDist(remain)} · ~${walkMins(remain)} min walk${g.routed ? '' : ' (straight line)'}`;
  }
  function drawGuide(heading) {
    const g = st.guide, h = here(); if (!g || !h || !g.next) return;
    const diff = norm180(bearing(h, g.next) - heading);
    const arrow = $('#gArrow');
    arrow.style.transform = `rotateX(58deg) rotateZ(${diff}deg)`;
    arrow.classList.toggle('off', Math.abs(diff) > 60);
    arrow.classList.toggle('arrived', g.arrived);
    let hint;
    if (g.arrived) hint = '🎉 You\'re here!';
    else if (Math.abs(diff) > 150) hint = '↩︎ Turn around';
    else if (diff < -35) hint = '⬅︎ Turn left';
    else if (diff > 35) hint = 'Turn right ➡︎';
    else if (g.turnIn < 40 && Math.abs(g.turn) > 40) hint = `${g.turn < 0 ? '⬅︎ Left' : 'Right ➡︎'} in ${fmtDist(Math.max(5, g.turnIn))}`;
    else hint = `⬆︎ Straight on · ${fmtDist(g.remain)}`;
    $('#gHint').textContent = hint;
  }
  function drawRouteOnMap() {
    if (!st.map || !st.guide) return;
    if (st.routeLine) st.routeLine.remove();
    st.routeLine = L.polyline(st.guide.path.map((p) => [p.lat, p.lng]), { color: '#7b5cd6', weight: 6, opacity: .85 }).addTo(st.map);
  }

  // ---------- missions ----------
  const MISSIONS = D.missions || [];
  const missionById = Object.fromEntries(MISSIONS.map((m) => [m.id, m]));
  save.m ||= {};
  const mstate = (id) => (save.m[id] ||= { step: 0, steps: 0, done: false, active: false, walked: 0 });
  const activeMission = () => MISSIONS.find((m) => save.m[m.id]?.active && !save.m[m.id]?.done);
  const missionOpen = (m) => !m.closes || Date.now() < Date.parse(m.closes);
  const closesLabel = (m) => m.closes ? new Date(m.closes).toLocaleString('en-AU', { timeZone: TZ, weekday: 'short', hour: 'numeric', minute: '2-digit' }) : '';
  function renderMissions() {
    $('#missions').innerHTML = MISSIONS.map((m) => {
      const s = save.m[m.id]; const pct = s ? (s.done ? 100 : Math.round((s.step / m.steps.length) * 100)) : 0;
      const expired = !missionOpen(m) && !s?.active;
      const finishers = missionFinishers(m.id).length;
      const sub = s?.done ? 'Complete! Tap to see it again.' : s?.active ? `Step ${s.step + 1} of ${m.steps.length}: ${m.steps[s.step].title}`
        : expired ? `${finishers ? `${finishers} completed it` : 'Nobody finished this one'} · tap for the recap` : `${m.when}${m.closes ? ` · closes ${closesLabel(m)}` : ''}`;
      return `<button class="mission${expired && !s?.done ? ' expired' : ''}" data-mid="${m.id}"><h4>${m.emoji} ${m.title}${s?.done ? ' ✓' : ''}${expired ? '<span class="badge">⏰ Expired</span>' : ''}</h4><p>${sub}</p><div class="prog"><span style="width:${pct}%"></span></div></button>`;
    }).join('');
    $$('#missions .mission').forEach((b) => b.addEventListener('click', () => openMission(b.dataset.mid)));
    updateMissionBar();
  }
  function updateMissionBar() {
    const m = activeMission(), bar = $('#missionBar');
    if (!m) {
      const open = MISSIONS.filter((x) => !save.m[x.id]?.done && !save.m[x.id]?.active && missionOpen(x));
      const fresh = open.find((x) => x.date === today()) || open.find((x) => !x.date);
      bar.hidden = !fresh; bar.dataset.fresh = fresh ? fresh.id : '';
      if (fresh) bar.innerHTML = `${fresh.emoji} New mission: ${fresh.title}<small>Tap to see the quest</small>`;
      return;
    }
    bar.dataset.fresh = '';
    const s = save.m[m.id], step = m.steps[s.step];
    bar.hidden = false;
    bar.innerHTML = `${m.emoji} ${m.title} · ${s.step + 1}/${m.steps.length}<small>${step.title}${step.type === 'walk' ? ` · ${Math.min(step.metres, Math.round(s.walked))}/${step.metres} m` : ''}</small>`;
  }
  $('#missionBar').addEventListener('click', () => { const m = activeMission(); const id = m ? m.id : $('#missionBar').dataset.fresh; if (id) openMission(id); });

  function openMission(id) {
    const m = missionById[id], s = mstate(id);
    const stepsHTML = `<ol class="steps">${m.steps.map((st_, i) => {
      const cls = s.done || i < s.step ? 'done' : (s.active && i === s.step ? 'now' : '');
      const where = st_.type === 'place' ? `${byId[st_.place].emoji} ${byId[st_.place].name}` : st_.type === 'session' ? `🕘 ${fmt12(st_.at)}–${fmt12(st_.until)} · ${st_.room}` : `🚶 walk ${st_.metres} m`;
      return `<li class="${cls}"><span class="n">${cls === 'done' ? '✓' : i + 1}</span><span><b>${st_.title}</b><small>${where}</small></span></li>`;
    }).join('')}</ol>`;
    if (s.done) {
      openSheet(`<h2>${m.emoji} ${m.title}: complete!</h2><p>Finished ${new Date(s.finishedAt).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' })}. +${m.bonus} bonus points, and the ${m.emoji} badge on the crew board.</p>${recapHTML(m)}${stepsHTML}
        ${missionOpen(m) ? '<div class="actions"><button class="btn" id="mRedo">Play again</button></div>' : ''}`);
      wireRecap(m);
      $('#mRedo')?.addEventListener('click', () => { save.m[id] = { step: 0, steps: 0, done: false, active: true, walked: 0 }; persist(); openMission(id); });
      return;
    }
    if (!s.active && !missionOpen(m)) {
      openSheet(`<h2>${m.emoji} ${m.title} <span style="font-size:15px;color:var(--poin)">⏰ Expired</span></h2>
        <p>This quest closed ${closesLabel(m)}. Here's how the crew went.</p>${recapHTML(m)}${stepsHTML}`);
      wireRecap(m);
      return;
    }
    if (!s.active) {
      openSheet(`<h2>${m.emoji} ${m.title}</h2><p class="tag">${m.when}</p><p>${m.intro}</p>${stepsHTML}
        <p class="fine">Each of you plays on your own phone; finish it to earn the ${m.emoji} badge on the crew board.${m.closes ? ` Closes ${closesLabel(m)}.` : ''}</p>
        <div class="actions"><button class="btn go" id="mStart">Start the quest</button></div>`);
      $('#mStart').addEventListener('click', () => { s.active = true; s.step = 0; s.walked = 0; s.startedAt = Date.now(); persist(); renderMissions(); startGeo(); openMission(id); });
      return;
    }
    const step = m.steps[s.step];
    const target = step.type === 'place' ? byId[step.place] : step.type === 'session' ? byId.venue : m.steps.slice(s.step + 1).map((x) => x.place && byId[x.place]).find(Boolean);
    const d = target ? distTo(target) : null;
    openSheet(`<h2>${m.emoji} Step ${s.step + 1} of ${m.steps.length}: ${step.title}</h2>${stepsHTML}
      ${step.type === 'session' ? `<div class="box" style="border-left:4px solid var(--jac)"><b>🕘 ${fmt12(step.at)}–${fmt12(step.until)} · ${step.room}</b><br><small>${step.speaker || ''}</small><p style="margin:6px 0 0;font-weight:700;color:var(--jac)">${sessionStatus(step)}</p></div>` : ''}
      <div class="box"><p style="margin:0">${step.task}</p>
        ${step.type === 'walk' ? `<div class="walkbar"><span style="width:${Math.min(100, (s.walked / step.metres) * 100)}%"></span></div><small>${Math.round(s.walked)} of ${step.metres} m walked</small>` : ''}
        ${target && step.type === 'place' && d != null ? `<p class="fine" style="margin:8px 0 0">${fmtDist(d)} away · unlocks within ${step.radius} m</p>` : ''}</div>
      <div class="box challenge"><h3>🎯 Challenge</h3><p style="margin:0">${step.challenge}</p><div class="actions">${photoBtns(`${m.title}: ${step.title}`, m.id, '📷 Post the proof')}</div></div>
      <div class="actions">
        ${target && !(step.type === 'session' && distTo(target) != null && distTo(target) < 300) ? `<button class="btn go" id="mGuide">🧭 Guide me${step.type !== 'place' ? ` to ${target.short}` : ''}</button>` : ''}
        ${target && step.type !== 'session' ? `<a class="btn" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&destination=${target.lat},${target.lng}&travelmode=walking">Google Maps</a>` : ''}
      </div>
      <div class="actions"><button class="btn stampit" id="mDone">${step.type === 'place' ? 'We\'re here ✓' : step.type === 'session' ? 'We\'re in the room ✓' : 'Done ✓'}</button></div>
      <p class="fine"><button class="linkish" id="mQuit">Stop this quest</button></p>`);
    $('#mGuide')?.addEventListener('click', () => { closeSheet(); startGuide(target.id); });
    $('#mDone').addEventListener('click', () => completeStep(id));
    wirePhotoButtons();
    if (!tipSeen('here')) setTimeout(() => coach([TIPS.here], 'here'), 450);
    $('#mQuit').addEventListener('click', () => { s.active = false; persist(); closeSheet(); renderMissions(); toast('Quest paused. Pick it up from Places'); });
  }
  // ---- conference session helpers (Brisbane time) ----
  const fmt12 = (hm) => { const [h, m] = hm.split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')}${h < 12 ? 'am' : 'pm'}`; };
  const nowMins = () => { const t = new Date().toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }); const [h, m] = t.split(':').map(Number); return h * 60 + m; };
  const toMins = (hm) => { const [h, m] = hm.split(':').map(Number); return h * 60 + m; };
  function sessionStatus(step) {
    const n = nowMins(), a = toMins(step.at), u = toMins(step.until);
    if (n < a) { const d = a - n; return d >= 60 ? `Starts in ${Math.floor(d / 60)} h ${d % 60} min` : `Starts in ${d} min`; }
    if (n < u) return `🔴 On now: ${u - n} min left`;
    return 'Finished. Still tick it off if you caught it.';
  }
  // nudge 10 minutes before the current session
  setInterval(() => {
    const m = activeMission(); if (!m) return;
    const s = save.m[m.id], step = m.steps[s.step];
    if (step.type !== 'session' || (m.date && m.date !== today())) return;
    const d = toMins(step.at) - nowMins();
    if (d <= 10 && d >= 0 && s.nudged !== s.step) {
      s.nudged = s.step; persist();
      popFeed({ e: m.emoji, n: step.room, x: `· "${step.title}" starts in ${d} min`, t: Date.now() });
    }
  }, 30000);

  function completeStep(id) {
    const m = missionById[id], s = mstate(id), step = m.steps[s.step];
    if (step.type === 'place' && !rec(step.place).stamp) { rec(step.place).stamp = new Date().toISOString(); rec(step.place).by = save.who; }
    s.steps = Math.max(s.steps || 0, s.step + 1);
    emit(m.emoji, s.step + 1 >= m.steps.length ? `finished the ${m.title}! 🎉` : `${m.title}: done "${step.title}"`);
    if (navigator.vibrate) navigator.vibrate([60, 40, 120]);
    if (s.step + 1 >= m.steps.length) {
      s.done = true; s.active = false; s.finishedAt = Date.now(); persist();
      celebrate({ emoji: m.emoji, short: `${m.title} done!` }); refreshMapIcons(); renderMissions();
      setTimeout(() => openMission(id), 2600);
      return;
    }
    s.step++; s.walked = 0; s.lastPos = null; s.nearShown = false; persist(); refreshMapIcons(); renderMissions();
    toast(`✓ ${step.title}: next up, ${m.steps[s.step].title}`);
    openMission(id);
  }
  // guide arrival at a mission place completes that step
  function missionArrive(placeId) {
    const m = activeMission(); if (!m) return false;
    const s = save.m[m.id], step = m.steps[s.step];
    if (step.type === 'place' && step.place === placeId) { completeStep(m.id); return true; }
    return false;
  }
  function missionMove() {
    const m = activeMission(), h = here(); if (!m || !h) return;
    const s = save.m[m.id], step = m.steps[s.step];
    if (step.type === 'place') {
      if (dist(h, byId[step.place]) <= step.radius && !st.guide && !s.nearShown) {
        s.nearShown = true; toast(`${byId[step.place].emoji} You've made it! Tap "We're here" to tick it off`);
        openMission(m.id);
      }
    } else if (step.type === 'walk') {
      if (s.lastPos && (st.acc == null || st.acc < 60 || save.demo)) {
        const d = dist(s.lastPos, h);
        if (d > 3 && d < 150) s.walked = (s.walked || 0) + d;
      }
      s.lastPos = { lat: h.lat, lng: h.lng };
      if (s.walked >= step.metres) { toast('🚶 Walk done!'); completeStep(m.id); }
      persist(); updateMissionBar();
    }
  }

  // ---------- coach tips (shown once each) ----------
  const TIPS = {
    lens: { k: 'Tip 1 of 3', target: null, phone: true, h: 'Hold it up and turn slowly',
      p: 'Hold your phone upright, like taking a photo, and turn on the spot. The labels sit over the real places in the direction they are. Tap one to learn about it.' },
    quest: { k: 'Tip 2 of 3', target: '#missionBar', h: 'This bar is your quest',
      p: 'Tap it to see the current step. Inside, <b>🧭 Guide me</b> turns on a big arrow that walks you there. The camera is optional.' },
    here: { k: 'Tip 3 of 3', target: '#mDone', h: 'GPS being slow? Tap this',
      p: '<b>We\'re here ✓</b> ticks a stop off straight away, so nobody stands around waiting for the dot to catch up.' }
  };
  const tipSeen = (k) => !!localStorage.getItem(`${STORE}:tip:${k}`);
  const markTip = (k) => localStorage.setItem(`${STORE}:tip:${k}`, '1');
  function maybeLensTips() {
    if (!$('#welcome').hidden || st.guide || $('.coach')) return;
    const list = [];
    if (!tipSeen('lens')) list.push(['lens', TIPS.lens]);
    if (!tipSeen('quest') && !$('#missionBar').hidden) list.push(['quest', TIPS.quest]);
    if (list.length) setTimeout(() => runCoach(list), 900);
  }
  function coach(tips, key) { runCoach(tips.map((t) => [key, t])); }
  function runCoach(list) {
    if (!list.length || $('.coach')) return;
    let i = 0;
    const wrap = document.createElement('div'); wrap.className = 'coach';
    wrap.innerHTML = '<div class="spot"></div><div class="tip" role="dialog" aria-live="polite"></div>';
    document.body.appendChild(wrap);
    const spot = $('.spot', wrap), tip = $('.tip', wrap);
    const step = () => {
      const [key, t] = list[i]; markTip(key);
      const el = t.target && $(t.target);
      const r = el && !el.hidden && el.offsetParent !== null ? el.getBoundingClientRect() : null;
      if (r && r.width) {
        Object.assign(spot.style, { left: `${r.left - 6}px`, top: `${r.top - 6}px`, width: `${r.width + 12}px`, height: `${r.height + 12}px` });
        spot.classList.remove('none');
      } else { spot.removeAttribute('style'); spot.classList.add('none'); }
      const last = i === list.length - 1;
      tip.innerHTML = `${t.phone ? '<div class="phone" aria-hidden="true">📱</div>' : ''}<div class="k">${t.k}</div><h3>${t.h}</h3><p>${t.p}</p>
        <div class="row">${last ? '<span></span>' : '<button class="skip">Skip tips</button>'}<button class="btn primary">${last ? 'Got it' : 'Next'}</button></div>`;
      // place the bubble away from the highlighted element
      const below = r && r.top < innerHeight / 2;
      tip.style.top = r ? (below ? `${Math.min(r.bottom + 22, innerHeight - 260)}px` : 'auto') : '22%';
      tip.style.bottom = r && !below ? `${innerHeight - r.top + 22}px` : 'auto';
      $('.btn', tip).addEventListener('click', () => { if (last) wrap.remove(); else { i++; step(); } });
      $('.skip', tip)?.addEventListener('click', () => { Object.keys(TIPS).forEach(markTip); wrap.remove(); });
    };
    step();
  }
  $('#tipsAgain').addEventListener('click', () => {
    Object.keys(TIPS).forEach((k) => localStorage.removeItem(`${STORE}:tip:${k}`));
    show('ar'); toast('Tips will show again as you go');
  });

  // ---- quest recap: who finished it + photos from its challenges ----
  function missionFinishers(id) {
    const names = new Set();
    if (save.m?.[id]?.done && save.who) names.add(save.who);
    for (const m of [...Object.values(save.live || {})]) if ((m.q || []).includes(id)) names.add(m.n);
    return [...names];
  }
  function missionPhotos(m) {
    return Object.entries(st.photoMeta || {}).filter(([, v]) => v.mq === m.id || v.x.startsWith(`${m.title}:`)).sort(([, a], [, b]) => a.t - b.t);
  }
  function recapHTML(m) {
    const who = missionFinishers(m.id), pics = missionPhotos(m);
    return `<h3 class="sub" style="margin-top:6px">${m.emoji} Completed by</h3>
      <div class="recap-names">${who.length ? who.map((n) => `<span>${esc(n)}</span>`).join('') : '<p class="fine" style="margin:0">No one in your crew finished it.</p>'}</div>
      <h3 class="sub">📸 From the challenges</h3>
      <div class="photos" id="recapPhotos">${pics.length ? pics.map(([k, v]) => `<button data-ph="${k}" style="${st.photoData[k] ? `background-image:url('${st.photoData[k]}')` : ''}"><span>${esc(v.n)}</span></button>`).join('')
        : `<p class="fine" style="grid-column:1/-1">${crewOn() ? 'No photos yet.' : 'Join a crew to see their photos.'}</p>`}</div>
      ${crewOn() ? `<div class="actions">${photoBtns(`${m.title}: memories`, m.id, '📷 Add a photo')}</div>` : ''}`;
  }
  async function wireRecap(m) {
    wirePhotoButtons();
    const bind = () => $$('#recapPhotos [data-ph]').forEach((b) => b.addEventListener('click', () => {
      const k = b.dataset.ph, v = st.photoMeta[k];
      openSheet(`<h2>📸 ${esc(v.x)}</h2>${st.photoData[k] ? `<img class="photo-big" src="${st.photoData[k]}" alt="${esc(v.x)}">` : '<p>Loading…</p>'}<p class="fine">${esc(v.n)} · ${ago(v.t)}</p>
        <div class="actions"><button class="btn" id="backRecap">← Back to ${esc(m.title)}</button></div>`);
      $('#backRecap').addEventListener('click', () => openMission(m.id));
    }));
    bind();
    if (!crewOn()) return;
    // refresh photo list + load any missing images, then redraw the recap grid in place
    await pollPhotos();
    const grid = $('#recapPhotos'); if (!grid) return;
    const tmp = document.createElement('div'); tmp.innerHTML = recapHTML(m);
    grid.replaceWith(tmp.querySelector('#recapPhotos')); bind();
  }

  // ---------- views ----------
  $$('#tabs button').forEach((b) => b.addEventListener('click', () => show(b.dataset.v)));
  function show(v) {
    st.view = v;
    $$('.view').forEach((x) => { x.hidden = x.id !== v; });
    $$('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.v === v));
    if (v === 'ar') { startCam(); maybeLensTips(); kick(); } else stopCam();
    if (st.begun) startGeo();
    if (v === 'map') { initMap(); drawRouteOnMap(); drawMates(); renderShareBtn(); }
    if (v === 'list') { renderList(); renderMissions(); }
    if (v === 'passport') { renderPassport(); st.syncNow && st.syncNow(); renderFeed(); pollPhotos(); }
  }

  // ---------- map ----------
  function initMap() {
    if (st.map) { setTimeout(() => st.map.invalidateSize(), 50); return; }
    if (!window.L) { $('#leaflet').innerHTML = '<p style="padding:20px">Map needs an internet connection.</p>'; return; }
    st.map = L.map('leaflet', { zoomControl: false }).setView([-27.4725, 153.0235], 15);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap contributors' }).addTo(st.map);
    for (const p of P) {
      const icon = L.divIcon({ className: '', html: `<div class="mk${rec(p.id).stamp ? ' done' : ''}">${p.emoji}</div>`, iconSize: [28, 28], iconAnchor: [14, 14] });
      const m = L.marker([p.lat, p.lng], { icon, title: p.name }).addTo(st.map).on('click', () => openPlace(p.id));
      st.mapMarkers[p.id] = m;
    }
    updateMapMe();
  }
  function refreshMapIcons() {
    if (!st.map) return;
    for (const p of P) st.mapMarkers[p.id].setIcon(L.divIcon({ className: '', html: `<div class="mk${rec(p.id).stamp ? ' done' : ''}">${p.emoji}</div>`, iconSize: [28, 28], iconAnchor: [14, 14] }));
  }
  function updateMapMe() {
    if (!st.map || !here()) return;
    const ll = [here().lat, here().lng];
    if (!st.meMarker) st.meMarker = L.marker(ll, { icon: L.divIcon({ className: '', html: '<div class="me-dot"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }), zIndexOffset: 1000 }).addTo(st.map);
    else st.meMarker.setLatLng(ll);
  }

  // ---------- list ----------
  $('#country').innerHTML = `<h3>${D.country.title}</h3>${D.country.body}`;
  $$('#costChips button').forEach((b) => b.addEventListener('click', () => {
    st.costFilter = b.dataset.c; $$('#costChips button').forEach((x) => x.classList.toggle('on', x === b)); renderList();
  }));
  $('#routes').innerHTML = D.routes.map((r, i) => `<button class="route" data-i="${i}"><h4>${r.name}</h4><p>${r.desc}</p><div class="stops">${r.stops.map((s) => `${byId[s].emoji} ${byId[s].short}`).join(' → ')}</div></button>`).join('');
  $$('.route').forEach((b) => b.addEventListener('click', () => openRoute(D.routes[+b.dataset.i])));

  function renderList() {
    const items = P.filter((p) => st.costFilter === 'all' || String(p.cost) === st.costFilter)
      .map((p) => ({ p, d: distTo(p) }))
      .sort((a, b) => (!!b.p.featured - !!a.p.featured) || ((a.d ?? 0) - (b.d ?? 0)));
    $('#cards').innerHTML = items.map(({ p, d }) => `
      <button class="card${rec(p.id).stamp ? ' done' : ''}" data-id="${p.id}">
        <span class="em">${p.emoji}</span>
        <span><span class="t">${p.name}</span><span class="s">${p.tag}</span></span>
        <span class="meta"><span class="cost c${p.cost}">${costLabel(p.cost)}</span><br>${d != null ? `${fmtDist(d)} · ${walkMins(d)} min` : p.area}</span>
      </button>`).join('');
    $$('#cards .card').forEach((c) => c.addEventListener('click', () => openPlace(c.dataset.id)));
  }

  // ---------- place sheet ----------
  function openPlace(id) {
    const p = byId[id], r = rec(id), d = distTo(p);
    const canStamp = save.demo || (d != null && d < NEAR_M);
    const dir = `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}&travelmode=walking`;
    openSheet(`
      <h2>${p.emoji} ${p.name}</h2>
      <p class="tag">${p.tag}</p>
      <div class="row"><span class="cost c${p.cost}">${costLabel(p.cost)}</span><span>${p.area}</span>${d != null ? `<span>· ${fmtDist(d)} (${walkMins(d)} min walk)</span>` : ''}<span>· allow ~${p.mins} min</span></div>
      <p>${p.blurb}</p>
      <ul class="tips">${p.tips.map((t) => `<li>${t}</li>`).join('')}</ul>
      <div class="box look"><h3>👀 Look for</h3><p style="margin:0">${p.lookFor}</p>
        <div class="actions">${photoBtns(p.short, '', '📷 Take a photo')}</div>
        <div class="actions"><button class="btn" id="lookDone" ${r.look ? 'disabled' : ''}>${r.look ? '✓ Found it (+5)' : 'Found it! (+5)'}</button></div></div>
      <div class="box quiz"><h3>🧠 Quick quiz</h3><p style="margin:0">${p.quiz.q}</p>
        <div class="opts">${p.quiz.a.map((a, i) => `<button data-i="${i}" class="${r.quizAns != null ? (i === p.quiz.c ? 'right' : i === r.quizAns ? 'wrong' : '') : ''}" ${r.quizAns != null ? 'disabled' : ''}>${a}</button>`).join('')}</div></div>
      <div class="actions">
        <button class="btn stampit" id="stampIt" ${r.stamp || !canStamp ? 'disabled' : ''}>${r.stamp ? '✓ Stamped' : canStamp ? 'Collect stamp (+10)' : `Stamp unlocks within ${NEAR_M} m`}</button>
      </div>
      <div class="actions">
        <button class="btn go" id="guideMe">🧭 Guide me</button>
        <a class="btn" href="${dir}" target="_blank" rel="noopener">Google Maps</a>
        <a class="btn" href="${p.link}" target="_blank" rel="noopener">More</a>
      </div>`);
    wirePhotoButtons();
    $('#guideMe').addEventListener('click', () => { closeSheet(); startGuide(id); });
    $('#lookDone').addEventListener('click', () => { rec(id).look = true; persist(); toast('+5 — nice eyes'); openPlace(id); });
    $$('.quiz .opts button').forEach((b) => b.addEventListener('click', () => {
      const i = +b.dataset.i; const ok = i === p.quiz.c;
      rec(id).quizAns = i; rec(id).quiz = ok; persist();
      toast(ok ? '+5 — correct!' : `Not quite — it's "${p.quiz.a[p.quiz.c]}"`);
      openPlace(id);
    }));
    $('#stampIt').addEventListener('click', () => {
      rec(id).stamp = new Date().toISOString(); rec(id).by = save.who; persist();
      emit(p.emoji, `collected the ${p.short} stamp`);
      celebrate(p); refreshMapIcons(); openPlace(id);
    });
  }
  function openRoute(r) {
    openSheet(`<h2>🗺️ ${r.name}</h2><p>${r.desc}</p>
      <div class="cards">${r.stops.map((s, i) => { const p = byId[s]; return `<button class="card${rec(s).stamp ? ' done' : ''}" data-id="${s}"><span class="em">${i + 1}</span><span><span class="t">${p.emoji} ${p.name}</span><span class="s">${costLabel(p.cost)} · ~${p.mins} min</span></span></button>`; }).join('')}</div>
      <div class="actions"><a class="btn go" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&travelmode=walking&destination=${byId[r.stops.at(-1)].lat},${byId[r.stops.at(-1)].lng}&waypoints=${r.stops.slice(0, -1).map((s) => `${byId[s].lat},${byId[s].lng}`).join('|')}">Open walking route</a></div>`);
    $$('#sheet .card').forEach((c) => c.addEventListener('click', () => openPlace(c.dataset.id)));
  }
  function openSheet(html) {
    const s = $('#sheet');
    s.innerHTML = `<div class="grab"></div><button class="close" aria-label="Close">×</button>${html}`;
    s.hidden = false; $('#backdrop').hidden = false; s.scrollTop = 0;
    $('.close', s).addEventListener('click', closeSheet);
  }
  function closeSheet() { $('#sheet').hidden = true; $('#backdrop').hidden = true; if (st.view === 'list') renderList(); if (st.view === 'passport') renderPassport(); }
  $('#backdrop').addEventListener('click', closeSheet);

  function celebrate(p) {
    const c = document.createElement('div'); c.className = 'celebrate';
    c.innerHTML = `<div class="big-stamp"><div><span class="em">${p.emoji}</span>${p.short}<br><small>${new Date().toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })} · ${save.who}</small></div></div>`;
    document.body.appendChild(c); setTimeout(() => c.remove(), 3400);
    if (navigator.vibrate) navigator.vibrate(120);
    if (stampCount() === P.length) setTimeout(() => toast(`🏆 Every stamp in ${CITY}. Legend.`), 1800);
  }

  // ---------- passport ----------
  function renderPassport() {
    $('#ppTitle').textContent = `${save.who}'s passport`;
    $('#ppScore').textContent = `${stampCount()} of ${P.length} stamps · ${points()} points`;
    $('#stamps').innerHTML = P.map((p) => { const r = rec(p.id); return `<button class="stamp${r.stamp ? ' got' : ''}" data-id="${p.id}"><div><span class="em">${p.emoji}</span><br>${p.short}<span class="pts">${r.stamp ? new Date(r.stamp).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' }) : ''}${r.quiz ? ' 🧠' : ''}${r.look ? ' 👀' : ''}</span></div></button>`; }).join('');
    $$('#stamps .stamp').forEach((b) => b.addEventListener('click', () => openPlace(b.dataset.id)));
    $('#demo').checked = !!save.demo;
    renderPathLine();
    const me = { n: save.who, s: P.filter((p) => rec(p.id).stamp).map((p) => p.id), pts: points(), me: true, q: Object.keys(save.m || {}).filter((k) => save.m[k].done) };
    // merge live board + link-shared scores; one row per name, newest wins
    const byName = {};
    for (const m of [...Object.values(save.crew), ...Object.values(save.live || {})]) {
      const k = m.n.toLowerCase(); if (k === String(save.who).toLowerCase()) continue;
      if (!byName[k] || (m.t || 0) >= (byName[k].t || 0)) byName[k] = m;
    }
    const all = [me, ...Object.values(byName)].sort((a, b) => b.pts - a.pts || b.s.length - a.s.length);
    $('#liveState').innerHTML = !window.BRIS_DB ? 'Board updates when people send score links.'
      : st.liveOk === false ? 'Live board unreachable right now; score links still work.'
      : save.crew_id ? `<span class="live-dot"></span>Live crew board${st.lastSync ? ` · updated ${new Date(st.lastSync).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' })}` : ''}`
      : 'Tap <b>Invite someone</b> to start a live crew board.';
    $('#crew').innerHTML = all.map((m, i) => `<div class="mate${m.me ? ' me' : ''}"><span class="rank">${i + 1}</span><span><span class="nm">${m.n}${m.me ? ' (you)' : ''} ${(m.q || []).map((id) => missionById[id]?.emoji || '').join('')}</span><br><span class="em">${m.s.length ? m.s.map((id) => byId[id].emoji).join(' ') : (m.me || m.t) ? 'No stamps yet' : 'Joined — waiting for their score'}</span></span><span class="pts">${m.pts} pts</span></div>`).join('')
      + (all.length === 1 ? '<p class="fine">Just you so far. Invite the others!</p>' : '');
  }
  $('#rename').addEventListener('click', () => {
    const n = clean(prompt('Your name for the crew board:', save.who));
    if (n) { save.who = n; persist(); renderPassport(); }
  });
  $('#demo').addEventListener('change', (e) => { save.demo = e.target.checked; persist(); toast(save.demo ? `Demo: you're standing in central ${CITY}` : 'Using your real location'); onMove(); });
  $('#reset').addEventListener('click', () => { if (confirm('Clear all your stamps on this phone?')) { save.s = {}; persist(); renderPassport(); refreshMapIcons(); } });
  $('#shareProgress').addEventListener('click', async () => {
    const ids = P.filter((p) => rec(p.id).stamp).map((p) => p.id);
    const url = `${appUrl()}?city=${D.slug}&p=${b64e({ n: save.who, s: ids, pts: points(), t: Date.now() })}`;
    const text = `${save.who}: ${ids.length}/${P.length} ${CITY} stamps, ${points()} pts ${ids.map((id) => byId[id].emoji).join('')}\nTap to update the crew board:`;
    try { if (navigator.share) await navigator.share({ title: 'City Lens score', text, url }); else { await navigator.clipboard.writeText(`${text} ${url}`); toast('Copied — paste it in the group chat'); } } catch {}
  });
  $('#shareApp').addEventListener('click', () => {
    let svg = '';
    if (window.BRIS_DB && !save.crew_id) { save.crew_id = newCrewId(); persist(); }
    const inv = `${appUrl()}?city=${D.slug}&from=${encodeURIComponent(save.who)}${save.crew_id ? `&crew=${save.crew_id}` : ''}`;
    try { const q = qrcode(0, 'M'); q.addData(inv); q.make(); svg = q.createSvgTag({ cellSize: 8, margin: 2, scalable: true }); } catch {}
    openSheet(`<div class="share-app"><h2>Invite someone</h2><p>Have them scan this with their phone camera. They'll pick a name and join the crew board.</p>${svg}
      <div class="actions"><button class="btn go" id="sendInvite">Send invite link</button></div></div>`);
    $('#sendInvite').addEventListener('click', async () => {
      try { if (navigator.share) await navigator.share({ title: 'City Lens', text: `${save.who} invited you to explore ${CITY} with City Lens. Point your phone at the city, find free stuff, collect stamps:`, url: inv }); else { await navigator.clipboard.writeText(inv); toast('Invite link copied'); } } catch {}
    });
  });
  function appUrl() { return location.origin + location.pathname.replace(/index\.html$/, ''); }

  // ---------- toast ----------
  let tt;
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(tt); tt = setTimeout(() => t.classList.remove('show'), 2800); }

  // ---------- offline ----------
  // ---------- live crew board (Firebase Realtime Database, REST; each phone writes only its own row) ----------
  var scheduleSync;
  (() => {
    const base = String(window.BRIS_DB || '').replace(/\/+$/, '');
    let t = null, busy = false;
    const url = (p) => `${base}/crews/${save.crew_id}/m${p}.json`;
    async function push() {
      if (!base || !save.crew_id || !save.who || !localStorage.getItem(STORE + ':seen')) return;
      const s = P.filter((p) => rec(p.id).stamp).map((p) => p.id).join(',');
      try {
        const r = await fetch(url(`/${save.dev}`), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ n: save.who, s, pts: points(), t: Date.now(), q: Object.keys(save.m || {}).filter((k) => save.m[k].done).join(',') }) });
        st.liveOk = r.ok;
      } catch { st.liveOk = false; }
    }
    async function pull() {
      if (!base || !save.crew_id || busy) return;
      busy = true;
      try {
        const r = await fetch(url(''), { cache: 'no-store' });
        if (!r.ok) throw 0;
        const data = (await r.json()) || {};
        const live = {};
        for (const [dev, m] of Object.entries(data)) {
          if (dev === save.dev || !m || typeof m !== 'object') continue;
          const n = clean(m.n); if (!n) continue;
          live[dev] = { n, q: String(m.q || '').split(',').filter((id) => missionById[id]), s: String(m.s || '').split(',').filter((id) => byId[id]), pts: Math.max(0, Math.min(1000, +m.pts || 0)), t: +m.t || 0, live: true };
        }
        save.live = live; st.liveOk = true; st.lastSync = Date.now();
        try { localStorage.setItem(STORE, JSON.stringify(save)); } catch {}
        if (st.view === 'passport') renderPassport();
      } catch { st.liveOk = false; }
      busy = false;
    }
    scheduleSync = () => { clearTimeout(t); t = setTimeout(push, 800); };
    st.syncNow = async () => { await push(); await pull(); };
    setInterval(() => { if (!document.hidden && st.view === 'passport') pull(); }, 30000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) pull(); });
  })();

  // ======================= CREW EXTRAS: feed, kuril hunt, crew map, photos =======================
  const DB = String(window.BRIS_DB || '').replace(/\/+$/, '');
  const crewOn = () => !!(DB && save.crew_id && save.who && localStorage.getItem(STORE + ':seen'));
  const cp = (p, q = '') => `${DB}/crews/${save.crew_id}/${p}.json${q}`;
  async function db(method, p, body, q) {
    const r = await fetch(cp(p, q), { method, cache: 'no-store', headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!r.ok) { const e = new Error(String(r.status)); e.status = r.status; throw e; }
    return r.json();
  }
  const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ago = (t) => { const s = (Date.now() - t) / 1000; return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : new Date(t).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' }); };

  // ---- 1. crew feed ----
  st.feed = []; st.feedKeys = new Set(); st.feedPrimed = false;
  async function emit(e, x) {
    if (!crewOn()) return;
    try { await db('POST', 'f', { n: save.who, d: save.dev, e: String(e).slice(0, 8), x: String(x).slice(0, 120), t: Date.now() }); pollFeed(); } catch {}
  }
  async function pollFeed() {
    if (!crewOn()) return;
    try {
      const data = (await db('GET', 'f', undefined, '?orderBy=%22%24key%22&limitToLast=30')) || {};
      const fresh = [];
      for (const [k, v] of Object.entries(data).sort(([a], [b]) => (a < b ? -1 : 1))) {
        if (!v || st.feedKeys.has(k)) continue;
        st.feedKeys.add(k);
        const it = { k, n: clean(v.n), d: String(v.d || ''), e: String(v.e || '•').slice(0, 8), x: String(v.x || '').slice(0, 120), t: +v.t || 0 };
        st.feed.push(it);
        if (st.feedPrimed && it.d !== save.dev && Date.now() - it.t < 15 * 60000) fresh.push(it);
      }
      st.feed.sort((a, b) => b.t - a.t); st.feed = st.feed.slice(0, 40);
      st.feedPrimed = true;
      fresh.forEach(popFeed);
      if (st.view === 'passport') renderFeed();
    } catch {}
  }
  function popFeed(it) {
    const box = $('#popfeed');
    const el = document.createElement('div'); el.className = 'pop';
    el.innerHTML = `<span class="e">${esc(it.e)}</span><div><b>${esc(it.n)}</b> ${esc(it.x)}<small>${ago(it.t)}</small></div>`;
    box.appendChild(el);
    if (navigator.vibrate) navigator.vibrate([40, 30, 40]);
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 320); }, 4200);
  }
  function renderFeed() {
    const el = $('#feed'); if (!el) return;
    if (!crewOn()) { el.innerHTML = '<p class="fine">Join or start a crew (Invite someone) to see the feed.</p>'; return; }
    el.innerHTML = st.feed.length ? st.feed.slice(0, 12).map((it) => `<div class="it"><span class="e">${esc(it.e)}</span><span><b>${esc(it.n)}</b> ${esc(it.x)}</span><small>${ago(it.t)}</small></div>`).join('') : '<p class="fine">Nothing yet. Go collect a stamp!</p>';
  }

  // ---- 2. daily kuril hunt ----
  // hide among the free places nearest the centre (falls back to any places)
  const HUNT_SPOTS = (() => { const near = (arr) => arr.slice().sort((a, b) => dist(a, D.home) - dist(b, D.home)).slice(0, 10).map((p) => p.id); const free = P.filter((p) => p.cost === 0); return near(free.length >= 4 ? free : P); })();
  const today = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ });
  const hash = (str) => { let h = 2166136261; for (const c of str) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
  function kurilSpot() { const p = byId[HUNT_SPOTS[hash(`${save.crew_id || 'solo'}|${today()}`) % HUNT_SPOTS.length]]; return { lat: p.lat, lng: p.lng, near: p }; }
  save.tr ||= {};
  st.hunt = { claimedBy: null };
  const huntBand = (d) => d < 150 ? ['hot', '🔥 Hot! Look through the Lens'] : d < 300 ? ['warm', '♨️ Warm'] : d < 600 ? ['', '🙂 Cool'] : d < 1000 ? ['', '❄️ Cold'] : ['', '🥶 Freezing'];
  function huntMove() {
    const h = here(), chip = $('#huntChip'); if (!h || !$('#welcome').hidden) return;
    chip.hidden = false;
    if (save.tr[today()]) { chip.className = 'hunt-chip done'; chip.textContent = `${HUNT.emoji} ${HUNT.name} found today ✓`; return; }
    const d = dist(h, kurilSpot()); const [cls, txt] = huntBand(d);
    chip.className = `hunt-chip ${cls}`; chip.textContent = `${HUNT.emoji} Hunt: ${txt}`;
  }
  $('#huntChip').addEventListener('click', openHunt);
  async function openHunt() {
    const h = here(), k = kurilSpot(), d = h ? dist(h, k) : null, done = save.tr[today()];
    if (crewOn()) { try { st.hunt.claimedBy = await db('GET', `tr/${today()}`); } catch {} }
    const cb = st.hunt.claimedBy;
    const pos = d == null ? 50 : Math.max(2, Math.min(98, 100 - (Math.min(d, 1200) / 1200) * 100));
    openSheet(`<h2>${HUNT.emoji} Today's ${HUNT.name} hunt</h2>
      <p>A ${HUNT.name} is hiding at one of the places in this app near the centre. ${HUNT.story} It moves every day. Follow the meter; once you're within 150 m it shows up in the <b>Lens</b>. Get within about 50 m and tap it.</p>
      <div class="meter"><i style="left:${pos}%"></i></div><p class="fine" style="margin:0">❄️ cold ←→ hot 🔥 ${d != null ? `· ${huntBand(d)[1]}` : ''}</p>
      <div class="box">${done ? `✅ You found today's ${HUNT.name} (+${save.tr[today()]} pts).` : cb ? `🏆 <b>${esc(clean(cb.n))}</b> found it first, ${ago(cb.t)}. You can still find it for +20.` : `🏁 Nobody has found today's ${HUNT.name} yet. First finder gets <b>+50</b>, everyone after gets +20.`}</div>
      <div class="actions"><button class="btn go" id="huntLens">◎ Hunt in the Lens</button></div>`);
    $('#huntLens').addEventListener('click', () => { closeSheet(); show('ar'); });
  }
  async function claimKuril() {
    const day = today(); if (save.tr[day]) return;
    const h = here(); if (!h) return;
    const d = dist(h, kurilSpot());
    if (d > Math.max(55, Math.min(90, (st.acc || 0) + 25)) && !save.demo) { toast(`Closer! About ${fmtDist(d)} to go`); return; }
    let pts = 20, first = false;
    if (crewOn()) {
      try { await db('PUT', `tr/${day}`, { n: save.who, d: save.dev, t: Date.now() }); pts = 50; first = true; }
      catch (e) { try { st.hunt.claimedBy = await db('GET', `tr/${day}`); } catch {} }
    } else { pts = 50; first = true; }
    save.tr[day] = pts; persist();
    celebrate({ emoji: HUNT.emoji, short: first ? 'Found it first!' : 'Found it!' });
    emit(HUNT.emoji, first ? `found today's ${HUNT.name} first! (+50)` : `found today's ${HUNT.name} too (+20)`);
    huntMove();
  }

  // ---- 4. crew map (opt-in, auto-off after 2 h) ----
  st.mates = {}; st.mateMarkers = {}; let lastLocPush = 0;
  const sharing = () => save.shareUntil && Date.now() < save.shareUntil;
  function renderShareBtn() {
    const b = $('#shareLoc'); if (!b) return;
    b.hidden = !crewOn();
    b.classList.toggle('on', !!sharing());
    b.textContent = sharing() ? `📡 Sharing · ${Math.max(1, Math.round((save.shareUntil - Date.now()) / 60000))} min left` : '📡 Share my location';
  }
  $('#shareLoc').addEventListener('click', async () => {
    if (sharing()) { save.shareUntil = 0; persist(); try { await db('DELETE', `loc/${save.dev}`); } catch {} toast('Stopped sharing your location'); }
    else { save.shareUntil = Date.now() + 2 * 3600000; persist(); lastLocPush = 0; locMove(); toast('Sharing with the crew for 2 hours'); emit('📡', 'is sharing their location on the crew map'); }
    renderShareBtn(); startGeo();
  });
  async function locMove() {
    if (!crewOn()) return;
    if (save.shareUntil && !sharing()) { save.shareUntil = 0; persist(); try { await db('DELETE', `loc/${save.dev}`); } catch {} renderShareBtn(); return; }
    const h = st.pos; if (!sharing() || !h || save.demo || Date.now() - lastLocPush < 45000) return;
    lastLocPush = Date.now();
    try { await db('PUT', `loc/${save.dev}`, { n: save.who, lat: +h.lat.toFixed(5), lng: +h.lng.toFixed(5), t: Date.now() }); } catch {}
  }
  async function pollMates() {
    if (!crewOn()) return;
    try {
      const data = (await db('GET', 'loc')) || {}; const m = {};
      for (const [dev, v] of Object.entries(data)) {
        if (dev === save.dev || !v || Date.now() - (+v.t || 0) > 15 * 60000) continue;
        if (typeof v.lat !== 'number' || typeof v.lng !== 'number') continue;
        m[dev] = { n: clean(v.n), lat: v.lat, lng: v.lng, t: +v.t };
      }
      st.mates = m; drawMates(); renderShareBtn();
    } catch {}
  }
  function drawMates() {
    if (!st.map) return;
    for (const [dev, mk] of Object.entries(st.mateMarkers)) if (!st.mates[dev]) { mk.remove(); delete st.mateMarkers[dev]; }
    for (const [dev, v] of Object.entries(st.mates)) {
      const icon = L.divIcon({ className: '', html: `<div class="mate-dot"><b>${esc(v.n.slice(0, 1).toUpperCase())}</b><span>${esc(v.n)} · ${ago(v.t)}</span></div>`, iconSize: [30, 30], iconAnchor: [15, 15] });
      if (st.mateMarkers[dev]) st.mateMarkers[dev].setLatLng([v.lat, v.lng]).setIcon(icon);
      else st.mateMarkers[dev] = L.marker([v.lat, v.lng], { icon, zIndexOffset: 900 }).addTo(st.map);
    }
  }

  // ---- AR extras: kuril + crewmates in the Lens ----
  const extraEls = {};
  function extraPin(key, cls, onClick) {
    if (extraEls[key]) return extraEls[key];
    const b = document.createElement('button'); b.className = `pin ${cls}`;
    b.innerHTML = '<span class="bubble"><span class="em"></span><span><span class="nm"></span><span class="ds"></span></span></span><span class="stem"></span>';
    if (onClick) b.addEventListener('click', onClick);
    pinsEl.appendChild(b); extraEls[key] = b; return b;
  }
  function placeExtra(el, d, br, heading, W, pxH, horizonY, lift) {
    const diff = norm180(br - heading);
    if (Math.abs(diff) > HFOV / 2 + 6) { el.style.display = 'none'; return; }
    const x = Math.min(W - 78, Math.max(78, W / 2 + diff * pxH));
    el.style.display = ''; el.style.zIndex = '1500';
    el.style.transform = `translate(${x}px, ${horizonY - lift}px) translate(-50%, -100%)`;
  }
  function drawExtras(heading, W, pxH, horizonY) {
    const h = here(); if (!h) return;
    // kuril: only within 150 m, only if not found yet
    const k = kurilSpot(), kd = dist(h, k), kel = extraPin('kuril', 'kuril', claimKuril);
    if (!save.tr[today()] && kd < 150 && !st.guide) {
      kel.querySelector('.em').textContent = HUNT.emoji; kel.querySelector('.nm').textContent = kd < 55 ? 'Tap to catch!' : `A ${HUNT.name}!`;
      kel.querySelector('.ds').textContent = fmtDist(kd);
      placeExtra(kel, kd, bearing(h, k), heading, W, pxH, horizonY, 20 + Math.min(60, kd / 3));
    } else kel.style.display = 'none';
    // crewmates sharing their location
    for (const [dev, v] of Object.entries(st.mates)) {
      const el = extraPin(`mate-${dev}`, 'person'); const d = dist(h, v);
      el.querySelector('.em').textContent = '🧑'; el.querySelector('.nm').textContent = v.n; el.querySelector('.ds').textContent = `${fmtDist(d)} · ${ago(v.t)}`;
      if (d > 5000 || st.guide) { el.style.display = 'none'; continue; }
      placeExtra(el, d, bearing(h, v), heading, W, pxH, horizonY, 150);
    }
    for (const key of Object.keys(extraEls)) if (key.startsWith('mate-') && !st.mates[key.slice(5)]) { extraEls[key].remove(); delete extraEls[key]; }
  }

  // ---- 5. photos ----
  st.photoMeta = {}; st.photoData = {};
  let photoCtx = '', photoMq = '';
  // Two inputs: newer Android shows a gallery-only picker unless the camera is asked for explicitly.
  function photoBtns(ctx, mq, label) {
    const a = `data-photo="${esc(ctx)}" data-mq="${esc(mq)}"`;
    return `<button class="btn photo" ${a} data-src="cam">${label}</button><button class="btn" ${a} data-src="gal">🖼️ From gallery</button>`;
  }
  function wirePhotoButtons() {
    $$('#sheet [data-photo]').forEach((b) => b.addEventListener('click', () => {
      if (!crewOn()) { toast('Start or join a crew first (Passport → Invite someone)'); return; }
      photoCtx = b.dataset.photo; photoMq = b.dataset.mq || '';
      const input = b.dataset.src === 'gal' ? $('#photoIn') : $('#photoCam');
      input.value = ''; input.click();
    }));
  }
  async function compress(file) {
    const bmp = await createImageBitmap(file).catch(() => null);
    const img = bmp || await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); });
    let max = 1000, q = 0.7, out = '';
    for (let tries = 0; tries < 6; tries++) {
      const sc = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.round(img.width * sc); c.height = Math.round(img.height * sc);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      out = c.toDataURL('image/jpeg', q);
      if (out.length <= 130000) return out;
      max = Math.round(max * 0.8); q = Math.max(0.45, q - 0.08);
    }
    return out.length <= 130000 ? out : null;
  }
  $('#photoCam').addEventListener('change', (e) => onPhotoPicked(e));
  $('#photoIn').addEventListener('change', (e) => onPhotoPicked(e));
  async function onPhotoPicked(e) {
    const f = e.target.files && e.target.files[0]; if (!f) return;
    toast('Uploading photo…');
    try {
      const data = await compress(f); if (!data) throw 0;
      const ctx = photoCtx.slice(0, 120);
      const { name } = await db('POST', 'ph', { n: save.who, d: save.dev, x: ctx, t: Date.now(), ...(photoMq ? { mq: photoMq } : {}) });
      await db('PUT', `pd/${name}`, data);
      st.photoData[name] = data;
      save.photos = (save.photos || 0) + 1; persist();
      toast(save.photos <= 10 ? '📸 Posted to the crew wall (+5)' : '📸 Posted to the crew wall');
      emit('📸', `posted a photo: ${ctx}`);
      if (photoMq && $('#recapPhotos')) setTimeout(() => openMission(photoMq), 300);
      pollPhotos();
    } catch { toast('Photo upload failed. Try again with signal'); }
  }
  async function pollPhotos() {
    if (!crewOn()) { renderPhotos(); return; }
    try {
      const meta = (await db('GET', 'ph')) || {};
      st.photoMeta = Object.fromEntries(Object.entries(meta).filter(([, v]) => v && typeof v === 'object').map(([k, v]) => [k, { n: clean(v.n), x: String(v.x || '').slice(0, 120), t: +v.t || 0, mq: String(v.mq || '').slice(0, 30) }]));
      renderPhotos();
      for (const k of Object.keys(st.photoMeta)) if (!st.photoData[k]) {
        try { const d = await db('GET', `pd/${k}`); if (typeof d === 'string' && d.startsWith('data:image/jpeg;base64,')) { st.photoData[k] = d; renderPhotos(); } } catch {}
      }
    } catch {}
  }
  function renderPhotos() {
    const el = $('#photos'); if (!el) return;
    const list = Object.entries(st.photoMeta).sort(([, a], [, b]) => b.t - a.t);
    if (!crewOn()) { el.innerHTML = '<p class="fine" style="grid-column:1/-1">Join or start a crew to share photos.</p>'; return; }
    el.innerHTML = list.length ? list.map(([k, v]) => `<button data-ph="${k}" style="${st.photoData[k] ? `background-image:url('${st.photoData[k]}')` : ''}"><span>${esc(v.n)}</span></button>`).join('')
      : '<p class="fine" style="grid-column:1/-1">No photos yet. Tap 📸 on any place or quest challenge.</p>';
    $$('#photos [data-ph]').forEach((b) => b.addEventListener('click', () => {
      const k = b.dataset.ph, v = st.photoMeta[k];
      openSheet(`<h2>📸 ${esc(v.x)}</h2>${st.photoData[k] ? `<img class="photo-big" src="${st.photoData[k]}" alt="${esc(v.x)}">` : '<p>Loading…</p>'}<p class="fine">${esc(v.n)} · ${ago(v.t)}</p>`);
    }));
  }

  // one poller for everything crew-shared
  function pollAll() { if (document.hidden || !crewOn()) return; pollFeed(); if (st.view === 'map' || st.view === 'ar' || Object.keys(st.mates).length) pollMates(); if (st.view === 'passport') pollPhotos(); }
  setInterval(pollAll, 30000);
  document.addEventListener('visibilitychange', pollAll);
  setTimeout(pollAll, 1500);

  // ---------- pick a path ----------
  function applyJoin(ok) {
    const need = confLive() && !save.path;
    $('#pathBox').hidden = !(ok && need);
    $('#joinBox').hidden = !ok || need;
  }
  $$('.path-btn').forEach((b) => b.addEventListener('click', () => {
    save.path = b.dataset.path; persist();
    location.reload(); // rebuild the place and quest lists for this path
  }));
  function renderPathLine() {
    const el = $('#pathLine'); if (!el) return;
    if (!confLive()) { el.innerHTML = ''; return; }
    el.innerHTML = PATH === 'conf' ? `Mode: 🎓 ${esc(CONF.name)} · <button class="linkish" id="pathSwitch">switch to just exploring</button>`
      : `Mode: 🌏 Exploring ${CITY} · <button class="linkish" id="pathSwitch">I'm at ${esc(CONF.name)}</button>`;
    $('#pathSwitch').addEventListener('click', () => { save.path = PATH === 'conf' ? 'visit' : 'conf'; persist(); location.reload(); });
  }

  $('#changeCity').addEventListener('click', () => window.CityLens && window.CityLens.changeCity());

  // ---------- battery saver ----------
  $('#saver').checked = !!save.saver;
  $('#saver').addEventListener('change', (e) => {
    save.saver = e.target.checked; persist();
    if (save.saver) { stopCam(); st.wantCam = false; toast('🔋 Battery saver on: tap 📷 in the guide if you want the camera'); }
    else { st.wantCam = true; if (st.view === 'ar') startCam(); toast('Battery saver off'); }
    startGeo();
  });
  async function checkBattery() {
    try {
      if (save.saver || save.saverAsked || !navigator.getBattery) return;
      const b = await navigator.getBattery();
      if (b.level <= 0.2 && !b.charging) {
        save.saver = true; save.saverAsked = true; persist(); $('#saver').checked = true; stopCam(); st.wantCam = false; startGeo();
        toast('🔋 Battery under 20%: Battery saver switched on (Passport → Settings)');
      }
    } catch {}
  }

  // ---------- add to home screen ----------
  const ua = navigator.userAgent;
  const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/i.test(ua);
  const inAppBrowser = /FBAN|FBAV|Instagram|Line\/|MicroMessenger|LinkedInApp|Snapchat|; wv\)/i.test(ua);
  const iosOtherBrowser = isIOS && /CriOS|FxiOS|EdgiOS/i.test(ua);
  // iPhone: without a manifest, Add to Home Screen saves the exact page address (so the crew link survives)
  if (isIOS) document.querySelector('link[rel=manifest]')?.remove();
  const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  let deferredPrompt = null;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredPrompt = e; renderInstall(); });
  window.addEventListener('appinstalled', () => { deferredPrompt = null; localStorage.setItem(STORE + ':installed', '1'); renderInstall(); });

  function installHTML() {
    if (localStorage.getItem(STORE + ':installed') && !isIOS) return `<h3>✅ Installed</h3><p>City Lens is on your home screen. Open it from there next time — or carry on here, it's the same app.</p>`;
    if (inAppBrowser) return `<h3>📲 Open in your browser first</h3><p>This link opened inside another app, which can't save apps. Tap <b>···</b> or the menu and choose <b>Open in ${isIOS ? 'Safari' : 'Chrome'}</b>, then you can add it to your home screen.</p>`;
    if (isIOS) return `<h3>📲 Add it to your home screen</h3><p>Two taps and it lives on your phone like a normal app — no browser tab to keep open.</p>
      <ol><li>Tap <span class="ios-share">⬆︎</span> <b>Share</b> ${iosOtherBrowser ? 'in the address bar (top right)' : 'at the bottom of Safari (on newer iPhones it\'s under <b>···</b>)'}</li>
      <li>Scroll down and tap <b>Add to Home Screen</b>, then <b>Add</b></li>
      <li>Open <b>Bris Lens</b> from your home screen and join there</li></ol>
      <p><small>Join from the home-screen app: on iPhone it keeps its own stamps, separate from Safari.</small></p>`;
    if (deferredPrompt) return `<h3>📲 Install the app</h3><p>One tap puts City Lens on your home screen, no browser tab to keep open.</p><button class="btn primary big" data-install>Install City Lens</button>`;
    if (isAndroid) return `<h3>📲 Add it to your home screen</h3><p>In your browser menu <b>⋮</b>, tap <b>Add to Home screen</b> or <b>Install app</b>.</p>`;
    return '';
  }
  function wireInstall(root) {
    const b = root.querySelector('[data-install]');
    if (b) b.addEventListener('click', async () => {
      if (!deferredPrompt) return;
      deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice.catch(() => ({}));
      deferredPrompt = null;
      if (outcome === 'accepted') { localStorage.setItem(STORE + ':installed', '1'); toast('Installed: look for Bris Lens on your home screen'); }
      renderInstall();
    });
  }
  function renderInstall() {
    const box = $('#install');
    const show = !standalone() && !localStorage.getItem(STORE + ':skipInstall') && (isIOS || isAndroid || deferredPrompt);
    $('#addHome').hidden = standalone() || !(isIOS || isAndroid || deferredPrompt);
    if (!show) { box.hidden = true; applyJoin(true); $('#welcome').classList.remove('installing'); pointer(false); return; }
    box.innerHTML = installHTML() + `<button class="btn ghost" id="instSkip">${isIOS && !inAppBrowser ? 'Skip — just use it in the browser' : 'Not now'}</button>`;
    box.hidden = false;
    // on iPhone, installing first matters (separate storage), so hold the join form until they skip
    applyJoin(!(isIOS && !inAppBrowser && !localStorage.getItem(STORE + ':seen')));
    $('#welcome').classList.add('installing');
    pointer(isIOS && !inAppBrowser && !$('#welcome').hidden);
    wireInstall(box);
    $('#instSkip').addEventListener('click', () => { localStorage.setItem(STORE + ':skipInstall', '1'); renderInstall(); });
  }
  function pointer(on) {
    let el = $('#pointDown');
    if (!on) { if (el) el.remove(); return; }
    if (!el) { el = document.createElement('div'); el.id = 'pointDown'; el.className = 'point-down' + (iosOtherBrowser ? ' point-up' : ''); el.textContent = iosOtherBrowser ? '⬆︎' : '⬇︎'; el.setAttribute('aria-hidden', 'true'); document.body.appendChild(el); }
  }
  $('#addHome').addEventListener('click', () => {
    const html = installHTML() || '<h3>Add to home screen</h3><p>Use your browser menu and choose Add to Home screen.</p>';
    openSheet(`<div class="install">${html}</div>`); wireInstall($('#sheet'));
  });
  renderInstall();

  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js', { scope: './' }).catch(() => {});

  // test hook
  window.__lens = { st, save, P, fromEuler, bearing, dist };
})();
