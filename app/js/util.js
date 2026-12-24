// 通用地理与工具函数
export const R = 6371008.8;
export const toRad = d => d * Math.PI / 180;
export const toDeg = r => r * 180 / Math.PI;

export function haversine(lat1, lon1, lat2, lon2) {
  const dLat = toRad(lat2 - lat1), dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function bearing(lat1, lon1, lat2, lon2) {
  const y = Math.sin(toRad(lon2 - lon1)) * Math.cos(toRad(lat2));
  const x = Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) - Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(toRad(lon2 - lon1));
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

// 点到线段距离（米），返回 {dist, t, lat, lon}
export function projectToSegment(pLat, pLon, aLat, aLon, bLat, bLon) {
  const scale = Math.cos(toRad(pLat));
  const px = pLon * scale, py = pLat;
  const ax = aLon * scale, ay = aLat, bx = bLon * scale, by = bLat;
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const lat = aLat + (bLat - aLat) * t, lon = aLon + (bLon - aLon) * t;
  return { dist: haversine(pLat, pLon, lat, lon), t, lat, lon };
}

// 折线上最近点：coords=[[lat,lon],...]，返回 {index, dist, along}
export function closestOnPath(lat, lon, coords, cum) {
  let best = { index: 0, dist: Infinity, along: 0, lat: coords[0][0], lon: coords[0][1] };
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1], b = coords[i];
    const r = projectToSegment(lat, lon, a[0], a[1], b[0], b[1]);
    if (r.dist < best.dist) best = { index: i - 1, dist: r.dist, along: (cum[i - 1] || 0) + (cum[i] - cum[i - 1]) * r.t, lat: r.lat, lon: r.lon };
  }
  return best;
}

export function cumulative(coords) {
  const cum = new Float64Array(coords.length);
  for (let i = 1; i < coords.length; i++) cum[i] = cum[i - 1] + haversine(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]);
  return cum;
}

export function pointInPolygon(lat, lon, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const yi = poly[i][0], xi = poly[i][1], yj = poly[j][0], xj = poly[j][1];
    if (((yi > lat) !== (yj > lat)) && (lon < (xj - xi) * (lat - yi) / (yj - yi) + xi)) inside = !inside;
  }
  return inside;
}

export function fmtDist(m) {
  if (!isFinite(m)) return '--';
  if (m < 1000) return Math.round(m / 10) * 10 + '米';
  return (m / 1000).toFixed(m < 10000 ? 1 : 0) + '公里';
}
export function fmtDur(s) {
  if (!isFinite(s)) return '--';
  const m = Math.round(s / 60);
  if (m < 60) return m + '分钟';
  const h = Math.floor(m / 60);
  return h + '小时' + (m % 60 ? (m % 60) + '分' : '');
}

// ---------- GCJ-02 坐标转换（高德/腾讯底图用） ----------
const PI = Math.PI, A = 6378245.0, EE = 0.00669342162296594323;
function outOfChina(lat, lon) { return !(lon > 73.66 && lon < 135.05 && lat > 3.86 && lat < 53.55); }
function tLat(x, y) {
  let r = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  r += (20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2 / 3;
  r += (20 * Math.sin(y * PI) + 40 * Math.sin(y / 3 * PI)) * 2 / 3;
  r += (160 * Math.sin(y / 12 * PI) + 320 * Math.sin(y * PI / 30)) * 2 / 3;
  return r;
}
function tLon(x, y) {
  let r = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  r += (20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2 / 3;
  r += (20 * Math.sin(x * PI) + 40 * Math.sin(x / 3 * PI)) * 2 / 3;
  r += (150 * Math.sin(x / 12 * PI) + 300 * Math.sin(x / 30 * PI)) * 2 / 3;
  return r;
}
export function wgs2gcj(lat, lon) {
  if (outOfChina(lat, lon)) return [lat, lon];
  let dLat = tLat(lon - 105, lat - 35), dLon = tLon(lon - 105, lat - 35);
  const radLat = lat / 180 * PI;
  let magic = Math.sin(radLat); magic = 1 - EE * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180) / ((A * (1 - EE)) / (magic * sqrtMagic) * PI);
  dLon = (dLon * 180) / (A / sqrtMagic * Math.cos(radLat) * PI);
  return [lat + dLat, lon + dLon];
}
export function gcj2wgs(lat, lon) {
  if (outOfChina(lat, lon)) return [lat, lon];
  const [g1, g2] = wgs2gcj(lat, lon);
  return [lat * 2 - g1, lon * 2 - g2];
}

// 文本 → 语音友好的数字
export function spokenDist(m) {
  if (m < 100) return '前方' + Math.max(10, Math.round(m / 10) * 10) + '米';
  if (m < 1000) return '前方' + Math.round(m / 50) * 50 + '米';
  return '前方' + (m / 1000).toFixed(1) + '公里';
}
