// 离线路网图 + A* 路径规划（摩托车/汽车双档，含禁摩区、高架、抓拍点避让惩罚）
import { haversine, pointInPolygon } from './util.js';

export const F_ELEV = 8, F_UNPAVED = 16, F_MOTO_NO = 32, F_CAR_NO = 64, F_REV = 128;

// 各道路等级基础速度 km/h：[摩托车, 汽车]
const SPEED = {
  1: [0, 100], 2: [0, 60], 3: [55, 80], 4: [45, 55], 5: [45, 60], 6: [40, 45],
  7: [40, 55], 8: [35, 40], 9: [35, 45], 10: [30, 35], 11: [30, 40], 12: [25, 30],
  13: [15, 20], 14: [15, 15], 15: [20, 20], 16: [20, 25], 17: [12, 12],
};
export const CLS_NAME = { 1: '高速公路', 2: '高速匝道', 3: '国道/快速路', 4: '快速路匝道', 5: '主干道', 6: '主干道匝道', 7: '次干道', 8: '次干道匝道', 9: '支路', 10: '支路匝道', 11: '乡道', 12: '居住区道路', 13: '园区/服务道路', 14: '慢行街道', 15: '土路/山路', 16: '村道', 17: '小径' };

export class Router {
  constructor(meta, buffer) {
    this.meta = meta;
    const s = meta.sections, n = meta.nodeCount, m = meta.edgeCount;
    this.n = n; this.m = m;
    this.nodes = new Int32Array(buffer, s.nodes, n * 2);
    this.adj = new Int32Array(buffer, s.adjOff, n + 1);
    this.edges = new DataView(buffer, s.edges, m * 20);
    this.edgeU8 = new Uint8Array(buffer, s.edges, m * 20);
    this.geom = new Int32Array(buffer, s.geom, meta.geomPts * 2);
    this.costs = new Float32Array(m);
    this.fromArr = new Int32Array(m);
    for (let i = 0; i < n; i++) for (let e = this.adj[i]; e < this.adj[i + 1]; e++) this.fromArr[e] = i;
    this.zoneEdge = null; this.camEdge = null;
    this.buildGrid();
    this.buildMainComp();
    this._q = 0;
    this._gs = new Float32Array(n);
    this._pn = new Int32Array(n);
    this._pe = new Int32Array(n);
    this._mark = new Int32Array(n).fill(-1);
    this._closed = new Int32Array(n).fill(-1);
    this._hn = new Int32Array(1 << 18);
    this._hp = new Float32Array(1 << 18);
  }

  buildGrid() {
    const n = this.n, nodes = this.nodes;
    const key = new Int32Array(n);
    const count = new Map();
    for (let i = 0; i < n; i++) {
      const k = Math.floor(nodes[i * 2] / 100000) * 1000000 + Math.floor(nodes[i * 2 + 1] / 100000);
      key[i] = k;
      count.set(k, (count.get(k) || 0) + 1);
    }
    const start = new Map();
    let off = 0;
    for (const [k, c] of count) { start.set(k, off); off += c; }
    const items = new Int32Array(n);
    const cursor = new Map(start);
    for (let i = 0; i < n; i++) { const k = key[i]; const p = cursor.get(k); items[p] = i; cursor.set(k, p + 1); }
    this.gridKey = key; this.gridStart = start; this.gridCount = count; this.gridItems = items;
  }

  // 找出最大连通分量（无向），避免把起点吸附到断头小岛上导致"算不出路线"
  buildMainComp() {
    const n = this.n, comp = new Uint8Array(n);
    const q = new Int32Array(n);
    let bestSize = -1, bestStart = -1;
    for (let i = 0; i < n; i++) {
      if (comp[i]) continue;
      if (this.adj[i + 1] - this.adj[i] === 0) { comp[i] = 1; continue; }
      let head = 0, tail = 0, size = 0;
      q[tail++] = i; comp[i] = 1;
      while (head < tail) {
        const cur = q[head++]; size++;
        for (let e = this.adj[cur]; e < this.adj[cur + 1]; e++) {
          const nb = this.eTo(e);
          if (!comp[nb]) { comp[nb] = 1; q[tail++] = nb; }
        }
      }
      if (size > bestSize) { bestSize = size; bestStart = i; }
    }
    // 第二遍只标记最大分量
    const main = new Uint8Array(n);
    if (bestStart >= 0) {
      let head = 0, tail = 0;
      q[tail++] = bestStart; main[bestStart] = 1;
      while (head < tail) {
        const cur = q[head++];
        for (let e = this.adj[cur]; e < this.adj[cur + 1]; e++) {
          const nb = this.eTo(e);
          if (!main[nb]) { main[nb] = 1; q[tail++] = nb; }
        }
      }
    }
    this.mainComp = main;
    this.mainSize = bestSize;
  }

  nearestNode(lat, lon) {
    const ix0 = Math.floor(lat * 100), iy0 = Math.floor(lon * 100);
    let best = -1, bestD = Infinity, anyBest = -1, anyD = Infinity;
    for (let r = 0; r <= 3; r++) {
      for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) {
        if (r > 0 && Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
        const k = (ix0 + dx) * 1000000 + (iy0 + dy);
        const st = this.gridStart.get(k), cnt = this.gridCount.get(k);
        if (st === undefined) continue;
        for (let p = st; p < st + cnt; p++) {
          const i = this.gridItems[p];
          const d = haversine(lat, lon, this.nodes[i * 2] / 1e7, this.nodes[i * 2 + 1] / 1e7);
          if (d < anyD) { anyD = d; anyBest = i; }
          if (this.mainComp && this.mainComp[i] && d < bestD) { bestD = d; best = i; }
        }
      }
      if (best >= 0 && bestD < 80) break;
    }
    if (best < 0) return { node: anyBest, dist: anyD };
    return { node: best, dist: bestD };
  }

  nodeLat(i) { return this.nodes[i * 2] / 1e7; }
  nodeLon(i) { return this.nodes[i * 2 + 1] / 1e7; }
  eTo(i) { return this.edges.getInt32(i * 20, true); }
  eDist(i) { return this.edges.getFloat32(i * 20 + 4, true); }
  eGeomOff(i) { return this.edges.getInt32(i * 20 + 8, true); }
  eCls(i) { return this.edgeU8[i * 20 + 12]; }
  eFlags(i) { return this.edgeU8[i * 20 + 13]; }
  eName(i) { return this.edges.getUint16(i * 20 + 14, true); }
  eGeomCnt(i) { return this.edges.getUint16(i * 20 + 16, true); }

  buildCosts(profile, zonePolys, cameras) {
    const m = this.m, costs = this.costs;
    // 禁摩区掩码（首次计算后缓存）
    let zoned = null;
    if (profile.moto && profile.avoidZone && zonePolys && zonePolys.length) {
      if (!this.zoneEdge) {
        const z = new Uint8Array(m);
        for (let i = 0; i < m; i++) {
          const off = this.eGeomOff(i), cnt = this.eGeomCnt(i);
          if (!cnt) continue;
          const mid = off + (cnt >> 1);
          const la = this.geom[mid * 2] / 1e7, lo = this.geom[mid * 2 + 1] / 1e7;
          for (const poly of zonePolys) {
            if (la < poly.minLat || la > poly.maxLat || lo < poly.minLon || lo > poly.maxLon) continue;
            if (pointInPolygon(la, lo, poly.pts)) { z[i] = 1; break; }
          }
        }
        this.zoneEdge = z;
      }
      zoned = this.zoneEdge;
    }
    // 抓拍点邻近边
    let camEdge = null;
    if (profile.moto && profile.avoidCam && cameras && cameras.length) {
      if (!this.camEdge) {
        const ce = new Uint8Array(m);
        for (const c of cameras) {
          const r = this.nearestNode(c.lat, c.lon);
          if (r.node < 0 || r.dist > 400) continue;
          const q = [r.node], seen = new Set(q);
          for (let hop = 0; hop < 2; hop++) {
            const next = [];
            for (const nd of q) {
              for (let e = this.adj[nd]; e < this.adj[nd + 1]; e++) {
                ce[e] = 1;
                const nb = this.eTo(e);
                if (!seen.has(nb)) { seen.add(nb); next.push(nb); }
              }
            }
            q.length = 0; for (const x of next) q.push(x);
          }
        }
        this.camEdge = ce;
      }
      camEdge = this.camEdge;
    }

    for (let i = 0; i < m; i++) {
      const cls = this.eCls(i), fl = this.eFlags(i);
      const sp = SPEED[cls] || [20, 20];
      const v = profile.moto ? sp[0] : sp[1];
      if (!v) { costs[i] = Infinity; continue; }
      if (profile.moto) {
        if (fl & F_MOTO_NO) { costs[i] = Infinity; continue; }
        if (cls <= 2 && !profile.allowMotorway) { costs[i] = Infinity; continue; }
      } else {
        if (fl & F_CAR_NO) { costs[i] = Infinity; continue; }
        if (cls >= 15) { costs[i] = Infinity; continue; }
      }
      let mult = 1;
      if (profile.moto) {
        if (fl & F_ELEV) {
          if (profile.avoidElev) { costs[i] = Infinity; continue; }
          mult *= 5;
        }
        if (fl & F_UNPAVED) mult *= 1.4;
        if (zoned && zoned[i]) mult *= 8;
        if (camEdge && camEdge[i]) mult *= 4;
      } else if (fl & F_UNPAVED) mult *= 1.8;
      if (cls === 2 || cls === 4 || cls === 6 || cls === 8 || cls === 10) mult *= 1.15;
      costs[i] = this.eDist(i) / (v / 3.6) * mult + 0.3;
    }
    this.profile = profile;
    return costs;
  }

  astar(s, t, maxSpeed) {
    const gs = this._gs, pn = this._pn, pe = this._pe, mark = this._mark, closed = this._closed;
    const qid = ++this._q;
    let hn = this._hn, hp = this._hp, hs = 0;
    const tLat = this.nodeLat(t), tLon = this.nodeLon(t);
    const hFun = (i) => haversine(this.nodeLat(i), this.nodeLon(i), tLat, tLon) / maxSpeed;

    const push = (node, pri) => {
      if (hs >= hn.length) {
        const a = new Int32Array(hn.length * 2); a.set(hn); hn = a;
        const b = new Float32Array(hp.length * 2); b.set(hp); hp = b;
        this._hn = hn; this._hp = hp;
      }
      let i = hs++;
      while (i > 0) { const p = (i - 1) >> 1; if (hp[p] <= pri) break; hn[i] = hn[p]; hp[i] = hp[p]; i = p; }
      hn[i] = node; hp[i] = pri;
    };
    const pop = () => {
      const top = hn[0];
      const ln = hn[--hs], lp = hp[hs];
      if (hs > 0) {
        let i = 0;
        for (;;) {
          let c = i * 2 + 1; if (c >= hs) break;
          if (c + 1 < hs && hp[c + 1] < hp[c]) c++;
          if (hp[c] >= lp) break;
          hn[i] = hn[c]; hp[i] = hp[c]; i = c;
        }
        hn[i] = ln; hp[i] = lp;
      }
      return top;
    };

    gs[s] = 0; pn[s] = -1; pe[s] = -1; mark[s] = qid;
    push(s, hFun(s));
    let iter = 0;
    while (hs > 0) {
      const cur = pop();
      if (closed[cur] === qid) continue;
      closed[cur] = qid;
      if (cur === t) {
        const path = [];
        let c = t;
        while (c !== -1) { path.push(c); c = pn[c]; }
        path.reverse();
        return path;
      }
      if (++iter > 1200000) break;
      const cg = gs[cur];
      for (let e = this.adj[cur]; e < this.adj[cur + 1]; e++) {
        const w = this.costs[e];
        if (!(w < Infinity)) continue;
        const nb = this.eTo(e);
        if (closed[nb] === qid) continue;
        const ng = cg + w;
        if (mark[nb] === qid && ng >= gs[nb]) continue;
        mark[nb] = qid; gs[nb] = ng; pn[nb] = cur; pe[nb] = e;
        push(nb, ng + hFun(nb));
      }
    }
    return null;
  }

  route(fromLat, fromLon, toLat, toLon, profile, zonePolys, cameras, names) {
    this.buildCosts(profile, zonePolys, cameras);
    const a = this.nearestNode(fromLat, fromLon);
    const b = this.nearestNode(toLat, toLon);
    if (a.node < 0 || b.node < 0) throw new Error('超出离线路网范围');
    if (a.dist > 3000 || b.dist > 3000) throw new Error('起终点距离路网过远');
    const maxSp = profile.moto ? 26 : 34;
    let nodes = this.astar(a.node, b.node, maxSp);
    // 摩托严格模式（高架=禁行）无解时，退回"高架重罚"再算一次，避免整条路断掉
    let elevFallback = false;
    if ((!nodes || nodes.length < 2) && profile.moto && profile.avoidElev) {
      const relaxed = { ...profile, avoidElev: false };
      this.buildCosts(relaxed, zonePolys, cameras);
      nodes = this.astar(a.node, b.node, maxSp);
      elevFallback = !!(nodes && nodes.length >= 2);
    }
    if (!nodes || nodes.length < 2) throw new Error('未找到可用路线（可能被高速/禁行限制切断）');
    const r = this.buildRoute(nodes, fromLat, fromLon, toLat, toLon, names, a.dist, b.dist);
    if (elevFallback) r.elevFallback = true;
    return r;
  }

  buildRoute(nodes, fromLat, fromLon, toLat, toLon, names, snapFrom, snapTo) {
    const coords = [], steps = [];
    let dist = 0, time = 0, elev = 0, unpaved = 0, claseSet = {};
    const pushPt = (la, lo) => {
      const l = coords[coords.length - 1];
      if (!l || Math.abs(l[0] - la) > 1e-9 || Math.abs(l[1] - lo) > 1e-9) coords.push([la, lo]);
    };
    if (snapFrom > 6) pushPt(fromLat, fromLon);
    let curName = -2, segDist = 0, segAt = 0;
    for (let k = 1; k < nodes.length; k++) {
      const from = nodes[k - 1], to = nodes[k];
      let e = -1;
      for (let x = this.adj[from]; x < this.adj[from + 1]; x++) if (this.eTo(x) === to) { e = x; break; }
      if (e < 0) continue;
      dist += this.eDist(e);
      const sp = SPEED[this.eCls(e)] || [20, 20];
      const vv = (this.profile && this.profile.moto ? sp[0] : sp[1]) || 20;
      time += this.eDist(e) / (vv / 3.6);
      const fl = this.eFlags(e);
      if (fl & F_ELEV) elev++;
      if (fl & F_UNPAVED) unpaved++;
      claseSet[this.eCls(e)] = 1;
      const off = this.eGeomOff(e), cnt = this.eGeomCnt(e), rev = (fl & F_REV) !== 0;
      for (let i = 0; i < cnt; i++) {
        const idx = rev ? (cnt - 1 - i) : i;
        pushPt(this.geom[(off + idx) * 2] / 1e7, this.geom[(off + idx) * 2 + 1] / 1e7);
      }
      const nm = this.eName(e);
      if (nm !== curName) {
        if (curName !== -2) steps.push({ name: curName === 65535 ? '' : (names[curName] || ''), dist: segDist, at: segAt, cls: this.eCls(e) });
        curName = nm; segDist = 0; segAt = coords.length - 1;
      }
      segDist += this.eDist(e);
    }
    if (curName !== -2) steps.push({ name: curName === 65535 ? '' : (names[curName] || ''), dist: segDist, at: segAt });
    if (snapTo > 6) pushPt(toLat, toLon);
    return {
      coords, dist, time, steps, engine: 'offline',
      stats: { elev, unpaved, classes: Object.keys(claseSet).map(Number) },
      snapFrom, snapTo,
    };
  }
}

