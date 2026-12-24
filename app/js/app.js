// 琼摩导航 —— 海南全域路网 · 摩托车优先导航
import {
  haversine, bearing, closestOnPath, cumulative, pointInPolygon,
  fmtDist, fmtDur, spokenDist, wgs2gcj, gcj2wgs,
} from './util.js';
import { Router, CLS_NAME, F_ELEV, F_UNPAVED, F_MOTO_NO } from './graph.js';

/* ==================== 配置 ==================== */
const TILES = {
  amap: {
    url: 'https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}',
    subs: ['1', '2', '3', '4'], max: 18, gcj: true, attr: '底图 © 高德地图'
  },
  amapSat: {
    url: 'https://webst0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}',
    subs: ['1', '2', '3', '4'], max: 18, gcj: true, attr: '影像 © 高德地图'
  },
  osm: {
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    subs: ['a'], max: 19, gcj: false, attr: '底图 © OpenStreetMap 贡献者'
  },
  esri: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    subs: ['a'], max: 19, gcj: false, attr: '影像 © Esri, Maxar, Earthstar Geographics'
  },
};
const VALHALLA = 'https://valhalla1.openstreetmap.de/route';
const OSRM = 'https://router.project-osrm.org/route/v1/driving/';
const NOMINATIM = 'https://nominatim.openstreetmap.org/search';
const PHOTON = 'https://photon.komoot.io/api/';

const DEF_SETTINGS = {
  mode: 'moto', avoidZone: true, avoidElev: true, avoidCam: true, voice: true,
  allowMotorway: false, offlineFirst: true, tile: 'amap',
};
const S = Object.assign({}, DEF_SETTINGS, JSON.parse(localStorage.getItem('qm_settings') || '{}'));
const saveSettings = () => localStorage.setItem('qm_settings', JSON.stringify(S));

/* ==================== 原生桥 ==================== */
const NA = (typeof window !== 'undefined' && window.NativeNav) ? window.NativeNav : null;
let speakQueue = 0;
function speak(text) {
  if (!S.voice || !text) return;
  try {
    if (NA && NA.speak) { NA.speak(text); return; }
    if ('speechSynthesis' in window) {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'zh-CN'; u.rate = 1.02; u.pitch = 1.0;
      const vs = speechSynthesis.getVoices().filter(v => /zh|Chinese/i.test(v.lang));
      if (vs.length) u.voice = vs[0];
      if (speakQueue > 2) speechSynthesis.cancel();
      speakQueue++; u.onend = () => speakQueue--;
      speechSynthesis.speak(u);
    }
  } catch (e) { }
}
function vibrate(ms = 120) {
  try { if (NA && NA.vibrate) NA.vibrate(ms); else if (navigator.vibrate) navigator.vibrate(ms); } catch (e) { }
}
let cbSeq = 0; const cbs = {};
window.__httpResult = (id, code, body) => { const f = cbs[id]; if (f) { delete cbs[id]; f(code, body); } };
function httpPost(url, obj) {
  const body = JSON.stringify(obj);
  if (NA && NA.httpPost) {
    return new Promise((res, rej) => {
      const id = ++cbSeq; cbs[id] = (code, text) => code >= 200 && code < 300 ? res(text) : rej(new Error('HTTP ' + code + ' ' + String(text).slice(0, 120)));
      NA.httpPost(id, url, body);
    });
  }
  return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })
    .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); });
}
function httpGet(url) {
  if (NA && NA.httpGet) {
    return new Promise((res, rej) => {
      const id = ++cbSeq; cbs[id] = (code, text) => code >= 200 && code < 300 ? res(text) : rej(new Error('HTTP ' + code));
      NA.httpGet(id, url);
    });
  }
  return fetch(url, { headers: { 'Accept': 'application/json' } }).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); });
}

/* ==================== 状态 ==================== */
const st = {
  from: null,            // {lat, lon, name}
  to: null,
  pos: null,             // 原始 WGS84 定位
  router: null,
  graphMeta: null,
  zone: null, cameras: [], presets: [], hazards: [],
  route: null,
  zoneHit: false,
  nav: { active: false, stepIdx: 0, offCnt: 0, lastReroute: 0, alerts: {}, camAnn: {}, zoneState: null, zoneCnt: 0 },
  map: null,
};

/* ==================== 地图 ==================== */
const gcjOn = () => !!(TILES[S.tile] && TILES[S.tile].gcj);
const V = (lat, lon) => (gcjOn() ? wgs2gcj(lat, lon) : [lat, lon]);          // WGS84 -> 视图坐标
const UV = (lat, lon) => (gcjOn() ? gcj2wgs(lat, lon) : [lat, lon]);         // 视图坐标 -> WGS84
const vPath = (coords) => coords.map(c => V(c[0], c[1]));
const vPoly = (pts) => pts.map(c => V(c[0], c[1]));

function initMap() {
  const map = L.map('map', { zoomControl: false, attributionControl: true, preferCanvas: true }).setView([19.75, 110.15], 9);
  st.map = map;
  applyTile();
  L.control.zoom({ position: 'bottomright' }).addTo(map);
  map.on('contextmenu', (e) => {                       // 长按选点
    const [lat, lon] = UV(e.latlng.lat, e.latlng.lng);
    setDest(lat, lon, '地图选点 ' + lat.toFixed(5) + ',' + lon.toFixed(5));
  });
  map.on('click', () => hideSearchResults());
  return map;
}
let tileLayer = null;
function applyTile() {
  const t = TILES[S.tile] || TILES.amap;
  if (tileLayer) st.map.removeLayer(tileLayer);
  const opts = { maxZoom: t.max, attribution: t.attr, detectRetina: false, crossOrigin: true };
  tileLayer = L.tileLayer(t.url, Object.assign({ subdomains: t.subs }, opts)).addTo(st.map);
  // 底图切换后所有覆盖物需按新坐标系重绘
  redrawAll();
}

/* --------- 覆盖物 --------- */
let lyZone = null, lyCam = null, lyRoute = null, lyAlt = null, lyHaz = null, mkFrom = null, mkTo = null, mkMe = null;
function redrawAll() {
  drawZone(); drawCameras(); drawHazards(); drawRoute(); drawMarkers(); drawMe();
}

function drawZone() {
  if (lyZone) { st.map.removeLayer(lyZone); lyZone = null; }
  if (!st.zone || !document.getElementById('layZone').checked) return;
  lyZone = L.layerGroup().addTo(st.map);
  for (const p of st.zone.polygons) {
    L.polygon(vPoly(p.pts), {
      color: '#ff6b6b', weight: 2, opacity: .85, fillColor: '#ff4d4f', fillOpacity: .20, dashArray: '6 4', interactive: false,
    }).addTo(lyZone);
  }
}

function drawCameras() {
  if (lyCam) { st.map.removeLayer(lyCam); lyCam = null; }
  if (!document.getElementById('layCam').checked) return;
  lyCam = L.layerGroup().addTo(st.map);
  for (const c of st.cameras) {
    const [la, lo] = V(c.lat, c.lon);
    L.marker([la, lo], {
      icon: L.divIcon({ className: 'pin', html: `<div class="camIcon">${c.type === 'gate' ? '禁' : '拍'}</div>`, iconSize: [22, 22], iconAnchor: [11, 11] }),
    }).bindPopup(`<b>${c.name || '禁摩抓拍点'}</b><br>${c.note || (c.type === 'gate' ? '禁摩边界岗点' : '电子警察')}<br><small>${c.lat.toFixed(5)}, ${c.lon.toFixed(5)}</small>`).addTo(lyCam);
  }
}

function drawHazards() {
  if (lyHaz) { st.map.removeLayer(lyHaz); lyHaz = null; }
  if (!document.getElementById('layHazard').checked || !st.hazards.length) return;
  lyHaz = L.layerGroup().addTo(st.map);
  for (const h of st.hazards) {
    const [la, lo] = V(h.lat, h.lon);
    L.circleMarker([la, lo], { radius: 6, color: '#ff9f43', fillColor: '#ff9f43', fillOpacity: .5, weight: 2 })
      .bindPopup(`<b>${h.name || '路况上报'}</b><br>${h.note || ''}`).addTo(lyHaz);
  }
}

function drawMarkers() {
  [['from', mkFrom], ['to', mkTo]].forEach(([k, m]) => { if (m) { st.map.removeLayer(m); } });
  mkFrom = mkTo = null;
  if (st.from) {
    const [la, lo] = V(st.from.lat, st.from.lon);
    mkFrom = L.marker([la, lo], { icon: L.divIcon({ className: 'pin', html: '<div class="b" style="background:#2ee6a8"></div>', iconSize: [16, 16], iconAnchor: [8, 8] }) }).addTo(st.map);
  }
  if (st.to) {
    const [la, lo] = V(st.to.lat, st.to.lon);
    mkTo = L.marker([la, lo], { icon: L.divIcon({ className: 'pin', html: '<div class="b"></div>', iconSize: [16, 16], iconAnchor: [8, 8] }) }).addTo(st.map);
  }
}

function drawMe() {
  if (!st.pos) return;
  const [la, lo] = V(st.pos.lat, st.pos.lon);
  if (!mkMe) {
    mkMe = L.marker([la, lo], { icon: L.divIcon({ className: 'pin', html: '<div class="myloc"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }), zIndexOffset: 900 }).addTo(st.map);
  } else mkMe.setLatLng([la, lo]);
}

function drawRoute() {
  if (lyRoute) { st.map.removeLayer(lyRoute); lyRoute = null; }
  if (lyAlt) { st.map.removeLayer(lyAlt); lyAlt = null; }
  if (!st.route) return;
  const pts = vPath(st.route.coords);
  lyAlt = L.polyline(pts, { color: '#0b2a33', weight: 11, opacity: .55, interactive: false }).addTo(st.map);
  lyRoute = L.polyline(pts, { color: '#2ee6a8', weight: 6.5, opacity: .98, interactive: false }).addTo(st.map);
}

/* ==================== 数据加载 ==================== */
async function loadJson(path, fallback) {
  try {
    const t = await xhrText(path);
    return JSON.parse(t);
  } catch (e) { return fallback; }
}
function xhrText(path) {
  return new Promise((res, rej) => {
    const x = new XMLHttpRequest();
    x.open('GET', path, true);
    x.onload = () => (x.status === 200 || x.status === 0) ? res(x.responseText) : rej(new Error('xhr ' + x.status));
    x.onerror = () => rej(new Error('xhr error'));
    x.send();
  });
}
function xhrBuf(path, onProgress) {
  return new Promise((res, rej) => {
    const x = new XMLHttpRequest();
    x.open('GET', path, true);
    x.responseType = 'arraybuffer';
    x.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
    x.onload = () => x.response ? res(x.response) : rej(new Error('empty'));
    x.onerror = () => rej(new Error('xhr error'));
    x.send();
  });
}

async function loadGraph() {
  try {
    loading(true, '加载离线路网…');
    const meta = await loadJson('data/graph.meta.json', null);
    if (!meta) throw new Error('no meta');
    const buf = await xhrBuf('data/graph.bin', p => loading(true, '加载离线路网… ' + Math.round(p * 100) + '%'));
    st.router = new Router(meta, buf);
    st.graphMeta = meta;
    document.getElementById('graphInfo').textContent =
      `节点 ${meta.nodeCount.toLocaleString()} · 路段 ${meta.edgeCount.toLocaleString()} · ${(buf.byteLength / 1048576).toFixed(1)}MB`;
  } catch (e) {
    st.router = null;
    document.getElementById('graphInfo').textContent = '未加载（使用在线算路）';
  } finally { loading(false); }
}

/* ==================== 地点 ==================== */
function setDest(lat, lon, name) {
  st.to = { lat, lon, name: name || (lat.toFixed(5) + ',' + lon.toFixed(5)) };
  document.getElementById('toText').textContent = st.to.name;
  drawMarkers();
  st.map.setView(V(lat, lon), Math.max(st.map.getZoom(), 13));
  hideSearchResults();
  calcRoute();
}
function setOrigin(lat, lon, name) {
  st.from = { lat, lon, name };
  document.getElementById('fromText').textContent = name;
  drawMarkers();
}

async function searchPlace(q) {
  const kw = q.trim();
  const box = document.getElementById('searchResults');
  if (!kw) { hideSearchResults(); return; }
  const local = st.presets.filter(p => p.name.includes(kw) || (p.alias || []).some(a => a.includes(kw))).slice(0, 8);
  renderResults(local, kw, true);
  const c = map.getCenter();
  // 1) Photon（国内可访问，OSM 中文名较全，按当前视野就近排序）
  try {
    const url = `${PHOTON}?q=${encodeURIComponent(kw)}&limit=12&lat=${c.lat}&lon=${c.lng}&zoom=11`;
    const txt = await httpGet(url);
    const arr = (JSON.parse(txt).features || [])
      .map(f => {
        const p = f.properties || {}, co = f.geometry && f.geometry.coordinates;
        return co ? { name: [p.name, p.city || p.county || p.state].filter(Boolean).join(' · '), lat: co[1], lon: co[0], kind: p.osm_value || p.type } : null;
      })
      .filter(x => x && x.lat > 18.0 && x.lat < 20.4 && x.lon > 108.3 && x.lon < 111.4);
    if (arr.length) { renderResults(local.concat(arr), kw, false); return; }
  } catch (e) { /* 继续下一个源 */ }
  // 2) Nominatim 兜底
  try {
    const url = `${NOMINATIM}?format=jsonv2&limit=8&accept-language=zh&q=${encodeURIComponent(kw + ' 海南')}`;
    const txt = await httpGet(url);
    const arr = JSON.parse(txt).map(i => ({ name: (i.display_name || '').split(',').slice(0, 3).join(' '), lat: +i.lat, lon: +i.lon }));
    if (arr.length) renderResults(local.concat(arr), kw, false);
  } catch (e) { /* 离线时仅本地预设 */ }
}

function renderResults(items, kw, interim) {
  const box = document.getElementById('searchResults');
  const seen = new Set(); const out = [];
  for (const it of items) {
    const k = it.name + it.lat.toFixed(3);
    if (seen.has(k)) continue; seen.add(k); out.push(it);
  }
  if (!out.length) {
    box.innerHTML = `<div class="ritem"><div><div class="t">未找到「${kw}」</div><div class="s">可直接长按地图选点，或换个关键词</div></div></div>`;
  } else {
    box.innerHTML = out.slice(0, 12).map((it, i) =>
      `<div class="ritem" data-i="${i}"><div><div class="t">${it.name}</div><div class="s">${it.lat.toFixed(4)}, ${it.lon.toFixed(4)}</div></div>${it.kind ? `<div class="d">${it.kind}</div>` : ''}</div>`).join('');
    box.querySelectorAll('.ritem').forEach(el => {
      el.onclick = () => { const it = out[+el.dataset.i]; setDest(it.lat, it.lon, it.name); };
    });
  }
  box.classList.remove('hidden');
  window.__lastResults = out;
}
function hideSearchResults() { document.getElementById('searchResults').classList.add('hidden'); }

/* ==================== 引擎：离线 ==================== */
function profile() {
  return {
    moto: S.mode === 'moto', avoidZone: S.avoidZone, avoidElev: S.avoidElev,
    avoidCam: S.avoidCam, allowMotorway: S.allowMotorway,
  };
}
function offlineRoute(from, to) {
  if (!st.router) throw new Error('离线路网未加载');
  const names = window.__roadNames || [];
  return st.router.route(from.lat, from.lon, to.lat, to.lon, profile(), st.zone ? st.zone.polygons : null, st.cameras, names);
}

/* ==================== 引擎：在线（Valhalla / OSRM） ==================== */
async function valhallaRoute(from, to) {
  const moto = S.mode === 'moto';
  const opts = moto
    ? {
      use_highways: S.allowMotorway ? 0.5 : 0, use_tolls: 0.2, use_trails: 1.0,
      top_speed: 80, height: 1.2, width: 0.8,
    }
    : { use_highways: 1, use_tolls: 0.5 };
  const body = {
    locations: [{ lat: from.lat, lon: from.lon }, { lat: to.lat, lon: to.lon }],
    costing: moto ? 'motor_scooter' : 'auto',
    costing_options: moto ? { motor_scooter: opts } : { auto: opts },
    directions_options: { units: 'kilometers', language: 'zh-CN', banners: true },
  };
  const txt = await httpPost(VALHALLA, body);
  const j = JSON.parse(txt);
  if (!j.trip) throw new Error(j.error || '在线算路失败');
  const leg = j.trip.legs[0];
  const coords = decodePolyline(leg.shape, 6);
  const steps = [];
  let acc = 0;
  for (const m of (leg.maneuvers || [])) {
    steps.push({
      name: (m.instruction || '').replace(/<[^>]+>/g, ''),
      dist: (m.length || 0) * 1000,
      at: m.begin_shape_index || 0,
      type: m.type, verbal: m.verbal_post_transition_instruction || m.instruction,
    });
    acc += (m.length || 0) * 1000;
  }
  return {
    coords, dist: j.trip.summary.length * 1000, time: j.trip.summary.time,
    steps, engine: 'valhalla', stats: { classes: [], elev: 0, unpaved: 0 },
  };
}

async function osrmRoute(from, to) {
  const txt = await httpGet(`${OSRM}${from.lon},${from.lat};${to.lon},${to.lat}?overview=full&geometries=geojson&steps=true&alternatives=false`);
  const j = JSON.parse(txt);
  if (!j.routes || !j.routes.length) throw new Error('在线算路失败');
  const r = j.routes[0];
  const coords = r.geometry.coordinates.map(c => [c[1], c[0]]);
  const steps = [];
  for (const l of r.legs) for (const s of l.steps) {
    steps.push({ name: s.name || '', dist: s.distance, at: 0, type: null });
  }
  return { coords, dist: r.distance, time: r.duration, steps, engine: 'osrm', stats: { classes: [], elev: 0, unpaved: 0 } };
}

function decodePolyline(str, prec) {
  const factor = Math.pow(10, prec);
  let idx = 0, lat = 0, lng = 0; const out = [];
  while (idx < str.length) {
    let b, shift = 0, result = 0;
    do { b = str.charCodeAt(idx++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
    lat += (result & 1) ? ~(result >> 1) : (result >> 1);
    shift = 0; result = 0;
    do { b = str.charCodeAt(idx++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
    lng += (result & 1) ? ~(result >> 1) : (result >> 1);
    out.push([lat / factor, lng / factor]);
  }
  return out;
}

/* ==================== 算路主流程 ==================== */
let calcToken = 0;
async function calcRoute() {
  if (!st.to) return;
  if (!st.from) {
    if (st.pos) setOrigin(st.pos.lat, st.pos.lon, '我的位置');
    else { toast('正在获取定位…'); return; }
  }
  const token = ++calcToken;
  loading(true, '规划路线…');
  await new Promise(r => setTimeout(r, 30));
  let route = null, err = null;
  const tried = [];
  try {
    if (S.offlineFirst && st.router) {
      try { route = offlineRoute(st.from, st.to); } catch (e) { err = e.message; }
    }
    if (!route) {
      try { route = await valhallaRoute(st.from, st.to); } catch (e) { err = e.message; tried.push('Valhalla'); }
    }
    if (!route) {
      try { route = await osrmRoute(st.from, st.to); } catch (e) { err = e.message; }
    }
  } catch (e) { err = e.message; }
  loading(false);
  if (token !== calcToken) return;
  if (!route) {
    toast('算路失败：' + (err || '未知原因'));
    return;
  }
  route.cum = cumulative(route.coords);
  if (route.elevFallback) toast('该终点在高架/快速路上，已放开高架限制绕行');
  st.route = route;
  st.zoneHit = false;
  // 是否穿越禁摩区
  if (st.zone && S.mode === 'moto') {
    const step = Math.max(1, Math.floor(route.coords.length / 400));
    for (let i = 0; i < route.coords.length; i += step) {
      const c = route.coords[i];
      if (st.zone.polygons.some(p => c[0] > p.minLat && c[0] < p.maxLat && c[1] > p.minLon && c[1] < p.maxLon && pointInPolygon(c[0], c[1], p.pts))) { st.zoneHit = true; break; }
    }
  }
  precomputeRouteCameras();
  drawRoute();
  st.map.fitBounds(L.latLngBounds(vPath(route.coords)).pad(0.12));
  renderSummary();
}

function precomputeRouteCameras() {
  const r = st.route; if (!r) return;
  const out = [];
  for (const c of st.cameras) {
    const near = closestOnPath(c.lat, c.lon, r.coords, r.cum);
    if (near.dist < 70) out.push(Object.assign({}, c, { along: near.along, off: near.dist }));
  }
  r.cameras = out.sort((a, b) => a.along - b.along);
  r.camCount = out.length;
}

function renderSummary() {
  const r = st.route;
  document.getElementById('routeSummary').classList.remove('hidden');
  document.getElementById('sumDist').textContent = fmtDist(r.dist);
  document.getElementById('sumTime').textContent = fmtDur(r.time);
  const notes = [];
  const eng = { offline: '离线路网', valhalla: 'OSM/Valhalla 在线', osrm: 'OSRM 在线' }[r.engine] || r.engine;
  notes.push(`引擎：${eng}`);
  if (S.mode === 'moto') {
    if (st.zoneHit) notes.push('<span class="danger">⚠ 路线穿越海口禁摩区，请谨慎或改用汽车模式</span>');
    else if (S.avoidZone && st.zone) notes.push('已绕开海口禁摩区');
    if (r.camCount) notes.push(`<span class="warn">沿途 ${r.camCount} 个禁摩抓拍点（进入 1km / 500m / 200m 语音提醒）</span>`);
    if (r.stats && r.stats.elev) notes.push(`已规避高架 ${r.stats.elev} 段`);
    if (r.stats && r.stats.unpaved) notes.push(`含土路/山路 ${r.stats.unpaved} 段`);
  }
  document.getElementById('sumNotes').innerHTML = notes.join('　·　');
}

/* ==================== 导航 ==================== */
function startNav() {
  if (!st.route) return;
  const nav = st.nav;
  nav.active = true;
  nav.stepIdx = 0; nav.offCnt = 0; nav.alerts = {}; nav.camAnn = {}; nav.zoneState = null; nav.zoneCnt = 0;
  document.getElementById('hud').classList.remove('hidden');
  document.getElementById('routeCard').classList.add('hidden');
  document.getElementById('topbar').classList.add('hidden');
  document.getElementById('sideBtns').classList.add('hidden');
  if (NA && NA.startLocation) NA.startLocation();
  else startBrowserGeo();
  if (NA && NA.keepAwake) NA.keepAwake(true);
  speak(S.mode === 'moto' ? '开始摩托车导航，已为你避开高速与高架' : '开始汽车导航');
  tickNav();
  navTimer = setInterval(tickNav, 800);
}
let navTimer = null;
function stopNav() {
  st.nav.active = false;
  if (navTimer) clearInterval(navTimer), navTimer = null;
  document.getElementById('hud').classList.add('hidden');
  document.getElementById('routeCard').classList.remove('hidden');
  document.getElementById('topbar').classList.remove('hidden');
  document.getElementById('sideBtns').classList.remove('hidden');
  if (NA && NA.stopLocation) NA.stopLocation();
  if (NA && NA.keepAwake) NA.keepAwake(false);
  try { speechSynthesis.cancel(); } catch (e) { }
}

/* 定位回调（原生/浏览器共用，输入 WGS84） */
window.__onLocation = function (o) {
  const fix = typeof o === 'string' ? JSON.parse(o) : o;
  if (!fix || !isFinite(fix.lat)) return;
  st.pos = fix;
  drawMe();
  if (!st.from || st.from.name === '我的位置') {
    st.from = { lat: fix.lat, lon: fix.lon, name: '我的位置' };
    document.getElementById('fromText').textContent = '我的位置';
  }
  if (!st.nav.active) {
    if (!st.__centered) { st.map.setView(V(fix.lat, fix.lon), 15); st.__centered = true; }
    return;
  }
  updateNav(fix);
};
window.__onProvider = function (msg) { toast(typeof msg === 'string' ? msg : '定位不可用'); };

// 原生安全区（Android 由桥接下发，iOS 用 env()）
window.__insets = function (top, bottom) {
  const d = document.documentElement.style;
  d.setProperty('--sat', (top || 0) + 'px');
  d.setProperty('--sab', (bottom || 0) + 'px');
};
// 系统返回键
window.__handleBack = function () {
  const openSheet = [...document.querySelectorAll('.sheet')].find(s => !s.classList.contains('hidden'));
  if (openSheet) { openSheet.classList.add('hidden'); return true; }
  if (st.nav.active) { stopNav(); return true; }
  if (st.route) { st.route = null; drawRoute(); document.getElementById('routeSummary').classList.add('hidden'); return true; }
  return true;
};

let geoWatchId = null;
function startBrowserGeo() {
  if (!navigator.geolocation || geoWatchId) return;
  geoWatchId = navigator.geolocation.watchPosition(p => {
    window.__onLocation({
      lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy,
      speed: p.coords.speed || 0, heading: p.coords.heading || 0, ts: Date.now(),
    });
  }, e => window.__onProvider('定位失败：' + e.message), { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 });
}

function updateNav(fix) {
  const r = st.route; if (!r) return;
  const near = closestOnPath(fix.lat, fix.lon, r.coords, r.cum);
  const along = near.along, remain = Math.max(0, r.dist - along);

  // 速度
  const spd = Math.max(0, (fix.speed || 0) * 3.6);
  document.getElementById('statSpeed').textContent = Math.round(spd);
  document.getElementById('statRemain').textContent = fmtDist(remain);
  const avgSpeed = Math.min(30, Math.max(7, r.dist / Math.max(1, r.time)));
  const eta = new Date(Date.now() + Math.max(60, remain / avgSpeed) * 1000);
  document.getElementById('statEta').textContent = eta.getHours().toString().padStart(2, '0') + ':' + eta.getMinutes().toString().padStart(2, '0');

  // 偏航
  if (near.dist > 55) {
    st.nav.offCnt++;
    if (st.nav.offCnt >= 4 && Date.now() - st.nav.lastReroute > 12000) {
      st.nav.lastReroute = Date.now(); st.nav.offCnt = 0;
      speak('已偏离路线，正在重新规划');
      setOrigin(fix.lat, fix.lon, '我的位置');
      calcRoute().then(() => { st.nav.stepIdx = 0; });
    }
  } else st.nav.offCnt = 0;

  // 下一步动作
  const cumAt = (i) => cumOfStep(r, i);
  let idx = st.nav.stepIdx;
  while (idx < r.steps.length && cumAt(idx) < along + 4) idx++;
  st.nav.stepIdx = idx;
  const nextCum = idx < r.steps.length ? cumAt(idx) : r.dist;
  const dTo = Math.max(0, nextCum - along);
  const step = r.steps[idx] || { name: '终点' };
  const turn = turnInfo(r, idx);
  document.getElementById('turnIcon').textContent = turn.icon;
  document.getElementById('turnDist').textContent = idx < r.steps.length ? spokenDist(dTo).replace('前方', '') : fmtDist(remain);
  document.getElementById('turnRoad').textContent = (idx < r.steps.length ? turn.text + (step.name ? ' · ' + step.name : '') : '即将到达终点');

  if (idx < r.steps.length && dTo <= 300 && !st.nav.alerts['s' + idx]) {
    st.nav.alerts['s' + idx] = 1;
    speak(`${spokenDist(dTo)}${turn.voice}${step.name ? '进入' + step.name : ''}`);
  }
  if (remain < 120 && !st.nav.alerts.arrive) { st.nav.alerts.arrive = 1; speak('前方到达目的地附近，导航结束'); }

  // 禁摩区进出
  checkZone(fix);

  // 抓拍点提醒
  checkCameras(fix, along);
}

function cumOfStep(r, i) {
  if (!r._stepCum) {
    r._stepCum = r.steps.map(s => {
      if (typeof s.at === 'number' && s.at > 0 && s.at < r.coords.length) return r.cum[s.at] || 0;
      return 0;
    });
    // 兜底：按累计里程顺序修正
    for (let k = 1; k < r._stepCum.length; k++) if (r._stepCum[k] < r._stepCum[k - 1]) r._stepCum[k] = r._stepCum[k - 1];
  }
  return r._stepCum[i] || 0;
}

function turnInfo(r, idx) {
  if (idx >= r.steps.length) return { icon: '🏁', text: '到达终点', voice: '到达目的地' };
  const s = r.steps[idx];
  const lat = s.at || 1;
  const i = Math.min(Math.max(2, lat), r.coords.length - 2);
  const a = r.coords[Math.max(0, i - 2)], b = r.coords[i], c = r.coords[Math.min(r.coords.length - 1, i + 2)];
  const b1 = bearing(a[0], a[1], b[0], b[1]), b2 = bearing(b[0], b[1], c[0], c[1]);
  let d = ((b2 - b1 + 540) % 360) - 180;
  if (Math.abs(d) < 18) return { icon: '⬆', text: '直行', voice: '直行' };
  if (d > 18 && d < 60) return { icon: '⤴', text: '稍向右', voice: '稍向右转' };
  if (d >= 60 && d < 135) return { icon: '↱', text: '右转', voice: '右转' };
  if (d >= 135) return { icon: '↱', text: '急右转', voice: '急右转' };
  if (d < -18 && d > -60) return { icon: '⤵', text: '稍向左', voice: '稍向左转' };
  if (d <= -60 && d > -135) return { icon: '↰', text: '左转', voice: '左转' };
  return { icon: '↰', text: '急左转', voice: '急左转' };
}

function banner(html, cls, ms) {
  const el = document.getElementById('alertBanner');
  el.className = cls || '';
  el.innerHTML = html;
  el.classList.remove('hidden');
  clearTimeout(banner._t);
  banner._t = setTimeout(() => el.classList.add('hidden'), ms || 6000);
}

function checkZone(fix) {
  if (!st.zone) return;
  let inZ = false;
  for (const p of st.zone.polygons) {
    if (fix.lat < p.minLat || fix.lat > p.maxLat || fix.lon < p.minLon || fix.lon > p.maxLon) continue;
    if (pointInPolygon(fix.lat, fix.lon, p.pts)) { inZ = true; break; }
  }
  if (st.nav.zoneState === null) { st.nav.zoneState = inZ; return; }
  if (inZ !== st.nav.zoneState) {
    st.nav.zoneCnt++;
    if (st.nav.zoneCnt >= 2) {           // 连续两次确认，避免 GPS 抖动误报
      st.nav.zoneState = inZ; st.nav.zoneCnt = 0;
      if (inZ) {
        speak('注意，已驶入海口市禁摩区域，请立即驶离或选择其他道路');
        banner('⚠ 已驶入海口禁摩区域', '', 9000); vibrate(400);
      } else {
        speak('已驶出禁摩区域');
        banner('✅ 已驶出禁摩区域', 'ok', 5000); vibrate(150);
      }
    }
  } else st.nav.zoneCnt = 0;
}

function checkCameras(fix, along) {
  const r = st.route;
  const onRoute = r.cameras || [];
  for (const c of onRoute) {
    const d = c.along - along;
    for (const thr of [1000, 500, 200]) {
      const key = c.lat.toFixed(5) + '_' + thr;
      if (d <= thr && d > thr - 120 && !st.nav.camAnn[key]) {
        st.nav.camAnn[key] = 1;
        const txt = thr >= 1000 ? '1公里' : thr + '米';
        speak(`注意，前方${txt}有禁摩抓拍点，${c.name || '请注意避让'}`);
        banner(`📷 前方 ${txt} 禁摩抓拍点<br><small>${c.name || ''}</small>`, 'warn', 6000);
        vibrate(200);
      }
    }
  }
  // 非路线上的近距离抓拍点（沿行进方向 260m 内）
  for (const c of st.cameras) {
    const dist = haversine(fix.lat, fix.lon, c.lat, c.lon);
    if (dist > 300 || dist < 40) continue;
    const key = 'r' + c.lat.toFixed(5);
    if (st.nav.camAnn[key]) continue;
    st.nav.camAnn[key] = 1;
    speak(`注意，附近有禁摩抓拍点，距离${Math.round(dist / 10) * 10}米`);
    banner(`📷 附近 ${Math.round(dist / 10) * 10}米 有禁摩抓拍点`, 'warn', 5000);
  }
}

/* ==================== UI ==================== */
function toast(msg, ms) {
  const el = document.getElementById('toast');
  el.textContent = msg; el.classList.remove('hidden');
  clearTimeout(toast._t); toast._t = setTimeout(() => el.classList.add('hidden'), ms || 2600);
}
function loading(on, text) {
  const el = document.getElementById('loading');
  if (on) { document.getElementById('loadingText').textContent = text || '加载中…'; el.classList.remove('hidden'); }
  else el.classList.add('hidden');
}

function bindUI() {
  document.getElementById('btnLocate').onclick = () => {
    if (st.pos) { st.map.setView(V(st.pos.lat, st.pos.lon), 16); toast('已定位'); }
    else { toast('正在定位…'); if (NA && NA.startLocation) NA.startLocation(); else startBrowserGeo(); }
  };
  document.getElementById('btnBack').onclick = () => {
    if (st.nav.active) stopNav();
    else if (st.route) { st.route = null; drawRoute(); document.getElementById('routeSummary').classList.add('hidden'); }
    else history.length > 1 ? history.back() : toast('琼摩导航 · 海南全域路网');
  };
  const si = document.getElementById('searchInput');
  let t = null;
  si.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => searchPlace(si.value), 380); });
  si.addEventListener('focus', () => { if (si.value) searchPlace(si.value); });

  document.getElementById('btnSwap').onclick = () => {
    const a = st.from, b = st.to;
    if (!b) return toast('先选目的地');
    st.from = b; st.to = a;
    document.getElementById('fromText').textContent = st.from.name;
    document.getElementById('toText').textContent = st.to ? st.to.name : '未选择目的地';
    drawMarkers(); calcRoute();
  };

  document.querySelectorAll('#modeSeg button').forEach(b => {
    b.classList.toggle('active', b.dataset.mode === S.mode);
    b.onclick = () => {
      S.mode = b.dataset.mode; saveSettings();
      document.querySelectorAll('#modeSeg button').forEach(x => x.classList.toggle('active', x.dataset.mode === S.mode));
      if (st.route) calcRoute();
    };
  });

  document.getElementById('btnStartNav').onclick = startNav;
  document.getElementById('btnStopNav').onclick = () => { stopNav(); };
  document.getElementById('btnPreview').onclick = showDetail;

  const sheets = { settingsPanel: 'btnSettings', layersPanel: 'btnLayers', savedPanel: 'btnSaved' };
  Object.entries(sheets).forEach(([id, btn]) => {
    document.getElementById(btn).onclick = () => {
      document.querySelectorAll('.sheet').forEach(s => s.classList.add('hidden'));
      document.getElementById(id).classList.remove('hidden');
      if (id === 'savedPanel') renderSaved();
    };
  });
  document.querySelectorAll('.sheet .close').forEach(c => c.onclick = () => c.closest('.sheet').classList.add('hidden'));
  document.getElementById('detailPanel').querySelector('.close').onclick = () => document.getElementById('detailPanel').classList.add('hidden');

  // 设置绑定
  const bind = (id, key, cb) => {
    const el = document.getElementById(id);
    el.checked = !!S[key];
    el.onchange = () => { S[key] = el.checked; saveSettings(); if (st.route && cb) cb(); };
  };
  bind('setAvoidZone', 'avoidZone', calcRoute);
  bind('setAvoidElev', 'avoidElev', calcRoute);
  bind('setAvoidCam', 'avoidCam', calcRoute);
  bind('setVoice', 'voice');
  bind('setMotorway', 'allowMotorway', calcRoute);
  bind('setOffline', 'offlineFirst');

  document.querySelectorAll('#tileSeg button').forEach(b => {
    b.classList.toggle('active', b.dataset.tile === S.tile);
    b.onclick = () => {
      S.tile = b.dataset.tile; saveSettings();
      document.querySelectorAll('#tileSeg button').forEach(x => x.classList.toggle('active', x.dataset.tile === S.tile));
      applyTile();
      const gcj = TILES[S.tile].gcj;
      document.getElementById('tileNote').textContent = gcj
        ? '高德底图使用 GCJ-02 坐标，App 内部已自动纠偏'
        : '该底图为 WGS-84 坐标，与 GPS 原始坐标一致（无偏移）';
      if (st.route) drawRoute();
    };
  });
  document.getElementById('tileNote').textContent = TILES[S.tile].gcj
    ? '高德底图使用 GCJ-02 坐标，App 内部已自动纠偏'
    : '该底图为 WGS-84 坐标，与 GPS 原始坐标一致（无偏移）';

  ['layZone', 'layCam', 'layRoads', 'layHazard'].forEach(id => {
    document.getElementById(id).onchange = () => { drawZone(); drawCameras(); drawHazards(); };
  });

  document.getElementById('btnAddCam').onclick = addCameraHere;
  document.getElementById('btnExport').onclick = exportData;
}

function showDetail() {
  const r = st.route; if (!r) return;
  const rows = [];
  rows.push(`<div class="item col"><b>路线概览</b><small>${fmtDist(r.dist)} · ${fmtDur(r.time)} · ${r.steps.length} 个路段</small></div>`);
  if (r.cameras && r.cameras.length) {
    rows.push(`<div class="item col"><b>沿途禁摩抓拍点 ${r.cameras.length} 处</b><small>` +
      r.cameras.map(c => `${(c.along / 1000).toFixed(1)}km ${c.name || ''}`).join('<br>') + '</small></div>');
  }
  let cum = 0;
  const steps = r.steps.slice(0, 80).map((s, i) => {
    const ti = turnInfo(r, i);
    return `<div class="ritem"><div class="t">${ti.icon}</div><div><div class="t">${ti.text}${s.name ? ' · ' + s.name : ''}</div><div class="s">${fmtDist(s.dist)}</div></div></div>`;
  });
  document.getElementById('detailBody').innerHTML = rows.join('') + '<div class="item col"><b>分路段指引</b></div>' + steps.join('');
  document.getElementById('detailPanel').classList.remove('hidden');
}

function renderSaved() {
  const list = st.presets.slice(0, 200);
  document.getElementById('savedList').innerHTML = list.map((p, i) =>
    `<div class="ritem" data-i="${i}"><div><div class="t">${p.name}</div><div class="s">${p.kind || ''}</div></div></div>`).join('');
  document.getElementById('savedList').querySelectorAll('.ritem').forEach(el => {
    el.onclick = () => { const p = list[+el.dataset.i]; setDest(p.lat, p.lon, p.name); document.getElementById('savedPanel').classList.add('hidden'); };
  });
}

function addCameraHere() {
  if (!st.pos) return toast('需要先定位');
  const c = { lat: +st.pos.lat.toFixed(6), lon: +st.pos.lon.toFixed(6), name: '用户标记 ' + new Date().toLocaleDateString(), type: 'enforce' };
  const all = JSON.parse(localStorage.getItem('qm_cams') || '[]');
  all.push(c); localStorage.setItem('qm_cams', JSON.stringify(all));
  st.cameras.push(c);
  drawCameras();
  document.getElementById('camInfo').textContent = st.cameras.length + ' 处（含自定义 ' + all.length + '）';
  toast('已记录该抓拍点');
}

function exportData() {
  const data = { settings: S, cameras: st.cameras, savedAt: new Date().toISOString() };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = 'qiongmo-data.json'; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast('已导出数据文件');
}

/* ==================== 启动 ==================== */
function normalizeZone(z) {
  if (!z) return null;
  z.polygons = (z.polygons || []).map(p => {
    const pts = p.pts || p;
    let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
    for (const [la, lo] of pts) { if (la < minLat) minLat = la; if (la > maxLat) maxLat = la; if (lo < minLon) minLon = lo; if (lo > maxLon) maxLon = lo; }
    return { pts, minLat, maxLat, minLon, maxLon, note: p.note };
  });
  return z;
}

async function boot() {
  initMap();
  bindUI();
  // 数据
  st.zone = normalizeZone(await loadJson('data/zone.json', null));
  const cams = await loadJson('data/cameras.json', { items: [] });
  const mine = JSON.parse(localStorage.getItem('qm_cams') || '[]');
  st.cameras = (cams.items || []).concat(mine);
  st.presets = (await loadJson('data/presets.json', { items: [] })).items || [];
  st.hazards = (await loadJson('data/hazards.json', { items: [] })).items || [];
  window.__roadNames = await loadJson('data/roadnames.json', []);
  document.getElementById('zoneInfo').textContent = st.zone ? (st.zone.polygons.length + ' 个区域 · ' + (st.zone.name || '')) : '未配置';
  document.getElementById('camInfo').textContent = st.cameras.length + ' 处（含自定义 ' + mine.length + '）';
  drawZone(); drawCameras(); drawHazards();

  await loadGraph();

  // 定位
  if (NA && NA.startLocation) NA.startLocation(); else startBrowserGeo();
  // 安全区（Android 原生壳下发状态栏高度）
  if (NA && NA.getInsets) {
    try {
      const v = String(NA.getInsets()).split(',');
      window.__insets(parseFloat(v[0]) || 0, parseFloat(v[1]) || 0);
    } catch (e) { }
  }

  // 默认视角：海口
  if (!st.pos) st.map.setView([20.02, 110.32], 12);

  const hint = localStorage.getItem('qm_hint');
  if (!hint) {
    localStorage.setItem('qm_hint', '1');
    toast('长按地图选择目的地；搜索框可查全岛地点', 4200);
  }
}
boot();

