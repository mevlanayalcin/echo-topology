// ECHO TOPOLOGY — simulation core.
// Chambers, seeded resonator placement, wave occlusion, illumination and awakening
// rules, Resonance Integrity (the fail state), par planning and the autopilot.
// Pure logic: no DOM, no three.js, no Web Audio. index.html draws and voices what
// this module reports through its event hook; tools/verify-campaign.mjs runs the
// same module headless.

export const TAU = Math.PI * 2;
export const PR = 0.55;               // player collision radius
export const BOUND = 26;              // walkable radius
export const PERIM_R = 29.5;          // acoustic perimeter wall
export const BINS = 64, STEP = TAU / BINS, OCC_MAX = 80;
export const PULSE_RANGE = 24, PULSE_SPEED = 12, PULSE_CD = 0.38;
export const SWEEP_RANGE = PULSE_RANGE * 2.2, SWEEP_SPEED = 9.5, SWEEP_CD = 1.2, SWEEP_HALF = 35 * Math.PI / 180;
export const SWEEP_COST = 3;
export const REVEAL_TIME = 3.8;       // seconds a resonator stays lit after a wavefront crosses it
export const REVEAL_MIN = 0.12;       // it must be lit by more than this to be awakened
export const AWAKEN_R = 2.2;
export const SHIFT_TIME = 4.2, TRANSIT_TIME = 4.4, TRANSIT_SWAP = 2.0, FINALE_TIME = 7.2;
export const GLIDE_ACCEL = 22.5;      // with the 0.05^t damping this gives a terminal speed of about 7.5 u/s
export const CRUISE = 7.1;            // planning speed, just under that
export const WALL_R = 0.4;

// Resonance Integrity. It is the run's health: silence wears it down, clumsy
// pulsing tears it, every awakened resonator restores some.
export const INTEGRITY = {
  start: 100,
  idleDrain: 100 / 45,   // % per second while standing still: 45 s of stillness ends the run
  moveDrain: 1.5,        // % per second while gliding
  restore: 22,           // % per awakened resonator
  overloadWindow: 0.6,   // a pulse this soon after the previous one is dissonant
  loadPerPulse: 1, loadPerSweep: 1.6,
  loadCool: 0.55,        // acoustic load shed per second
  loadLimit: 2.6,        // a pulse that pushes the load past this is dissonant too
  loadMax: 3.2,
  overloadBase: 9, overloadStep: 3, overloadMax: 18, // % torn off per dissonant pulse, growing with the streak
  lowWarning: 25,
};

// ---------------------------------------------------------------------------
// Chambers. Geometry is declared once as primitives; the core turns them into
// circle colliders, the page turns the same list into meshes.
//   mono : square basalt monolith (column, pier, obelisk)
//   arc  : curved wall segment around (cx, cz); `turn` marks the rotating ring
//   wall : straight wall
//   beam : lintel, visual only
// Angles are atan2(z, x) in degrees, so 90 is toward the camera (south).
// ---------------------------------------------------------------------------
const rad = d => d * Math.PI / 180;
const polar = (r, deg) => ({ x: Math.cos(rad(deg)) * r, z: Math.sin(rad(deg)) * r });
const mono = (x, z, w, h, ry, kind) => ({ t: 'mono', x, z, w, h, ry, kind });
const wall = (x0, z0, x1, z1, h) => ({ t: 'wall', x0, z0, x1, z1, h });
function ring(R, h, gapCenters, gapChord, turn, kind) {
  const gap = 2 * Math.asin(gapChord / 2 / R), gc = gapCenters.map(rad), out = [];
  for (let k = 0; k < gc.length; k++) {
    const a0 = gc[k] + gap / 2, a1 = gc[(k + 1) % gc.length] + (k + 1 === gc.length ? TAU : 0) - gap / 2;
    out.push({ t: 'arc', cx: 0, cz: 0, R, a0, a1, h, turn: !!turn, kind });
  }
  return out;
}
function obeliskRing(n, r0, rStep, phase, w, hBase, hStep) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU + phase, r = r0 + (i % 2) * rStep;
    out.push(mono(Math.cos(a) * r, Math.sin(a) * r, w, hBase + (i % 4) * hStep, -a, 'obelisk'));
  }
  return out;
}

function cloisterPrims() {
  const p = [];
  for (let i = 0; i < 12; i++) {                       // great colonnade with lintels
    const a = (i / 12) * TAU, r = 13.5;
    p.push(mono(Math.cos(a) * r, Math.sin(a) * r, 1.5, 9.5 + (i % 3) * 2.2, -a, 'column'));
    const am = a + TAU / 24, chord = 2 * r * Math.sin(TAU / 24), rm = r * Math.cos(TAU / 24);
    p.push({ t: 'beam', x: Math.cos(am) * rm, y: 9.2, z: Math.sin(am) * rm, len: chord + 1.2, ry: -(am + Math.PI / 2) });
  }
  p.push(...obeliskRing(18, 23.5, 3.5, 0.17, 2.2, 5.5, 3.1));
  for (const d of [45, 135, 225, 315]) { const q = polar(6.7, d); p.push(mono(q.x, q.z, 1.3, 4.2, -rad(d), 'garth')); }
  return p;
}
function navePrims() {
  const p = [], zs = [-17, -11.5, -6, -0.5, 5, 10.5, 16];
  for (const sx of [-1, 1]) {
    zs.forEach((z, k) => {
      p.push(mono(sx * 6.5, z, 1.7, 11 + (k % 2) * 2, 0, 'pier'));
      if (k) p.push({ t: 'beam', x: sx * 6.5, y: 10.6, z: (z + zs[k - 1]) / 2, len: z - zs[k - 1] + 1.2, ry: Math.PI / 2 });
    });
  }
  p.push(wall(-6.5, -8.75, -1.9, -8.75, 5), wall(1.9, -8.75, 6.5, -8.75, 5));   // rood screen
  p.push(wall(-7.6, 2.25, -16.5, 2.25, 4.5), wall(7.6, -3.25, 16.5, -3.25, 4.5)); // chapel walls
  p.push(wall(-4.5, -14, -4.5, -21, 6), wall(4.5, -14, 4.5, -21, 6));           // choir screens
  p.push(...obeliskRing(14, 27.6, 0, 0.22, 2.2, 6.5, 2.6));
  return p;
}
function vaultPrims() {
  return [
    ...ring(17.5, 5, [45, 135, 225, 315], 3.4, false, 'ringOuter'),
    ...ring(11.2, 5, [0, 120, 240], 3.0, false, 'ringOut'),
    ...ring(10.0, 7, [30, 150, 270], 3.0, true, 'ringIn'),   // turns 30 degrees to open the core
    ...obeliskRing(12, 24.5, 0, rad(15), 2.0, 5.5, 2.4),
  ];
}
const zonesPolar = (r, degs, jit) => degs.map(d => ({ ...polar(r, d), jit }));

export const CHAMBERS = [
  {
    key: 'cloister', numeral: 'I', name: 'Cloister', count: 4, spawn: { x: 2.5, z: 18 }, dais: true, minSep: 10.5,
    notes: [220.0, 261.63, 329.63, 392.0],
    prims: cloisterPrims(),
    phases: [{ pick: 4, zones: [...zonesPolar(19, [20, 155, 200, 245, 290, 335], 1.5), ...zonesPolar(9.8, [0, 90, 180, 270], 1.2), { x: 0, z: 0, jit: 0.5 }] }],
  },
  {
    key: 'nave', numeral: 'II', name: 'Nave', count: 5, spawn: { x: 0, z: 22 }, dais: false, minSep: 10.5,
    notes: [196.0, 246.94, 293.66, 369.99, 440.0],
    prims: navePrims(),
    phases: [{ pick: 5, zones: [
      { x: -11.5, z: 13, jit: 1.4 }, { x: -12, z: 7.5, jit: 1.3 }, { x: -13, z: -2.5, jit: 1.4 }, { x: -12, z: -11, jit: 1.5 },
      { x: 11.5, z: 13, jit: 1.4 }, { x: 12, z: 5, jit: 1.5 }, { x: 13, z: -8.5, jit: 1.4 }, { x: 12, z: -16, jit: 1.3 },
      { x: 0, z: 8, jit: 1.5 }, { x: 0, z: 0.5, jit: 1.5 }, { x: 0, z: -4.5, jit: 1.2 }, { x: 0, z: -17.5, jit: 1.3 },
      { x: -19.5, z: 5.5, jit: 1.3 }, { x: 19.5, z: 0, jit: 1.3 },
    ] }],
  },
  {
    key: 'vault', numeral: 'III', name: 'Vault', count: 6, spawn: { x: 0, z: 23 }, dais: true, minSep: 6,
    notes: [174.61, 220.0, 261.63, 329.63, 392.0, 523.25],
    prims: vaultPrims(), shiftAngle: Math.PI / 6,
    phases: [
      { pick: 3, minSep: 10, zones: [...zonesPolar(14.35, [80, 170, 200, 280, 340], 0.9), ...zonesPolar(21.2, [20, 60, 120, 160, 205, 250, 295, 340], 1.0)] },
      { pick: 3, sealed: true, zones: [{ x: 0, z: 0, jit: 0.6 }, ...zonesPolar(6.3, [18, 90, 162, 234, 306], 0.8)] },
    ],
  },
];
export const TOTAL_RESONATORS = CHAMBERS.reduce((a, c) => a + c.count, 0);

const DAIS = [5.2, 4.1, 3.0];
export const DAIS_STEPS = DAIS;
export function daisHeight(ch, x, z) {
  if (!ch.dais) return 0;
  const r = Math.hypot(x, z);
  return r < DAIS[2] ? 1.05 : r < DAIS[1] ? 0.7 : r < DAIS[0] ? 0.35 : 0;
}

// Circle colliders for a chamber. `rot` is the rotating ring's angle.
export function buildColliders(ch, rot = 0) {
  const out = [];
  for (const p of ch.prims) {
    if (p.t === 'mono') out.push({ x: p.x, z: p.z, r: p.w * 0.62, vis: p.w * Math.SQRT1_2, major: false, kind: p.kind });
    else if (p.t === 'arc') {
      const n = Math.ceil(p.R * (p.a1 - p.a0) / 0.5) + 1;
      for (let s = 0; s < n; s++) {
        const a = p.a0 + (p.a1 - p.a0) * s / (n - 1);
        const c = { x: 0, z: 0, r: WALL_R, vis: WALL_R, major: true, kind: p.kind, cx: p.cx, cz: p.cz, R: p.R, a0: a, turn: p.turn };
        placeArc(c, p.turn ? rot : 0); out.push(c);
      }
    } else if (p.t === 'wall') {
      const len = Math.hypot(p.x1 - p.x0, p.z1 - p.z0), n = Math.ceil(len / 0.5) + 1;
      for (let s = 0; s < n; s++) out.push({ x: p.x0 + (p.x1 - p.x0) * s / (n - 1), z: p.z0 + (p.z1 - p.z0) * s / (n - 1), r: WALL_R, vis: WALL_R, major: true, kind: 'wall' });
    }
  }
  return out;
}
function placeArc(c, rot) { c.x = c.cx + c.R * Math.cos(c.a0 - rot); c.z = c.cz + c.R * Math.sin(c.a0 - rot); }

// ---------------------------------------------------------------------------
// Seeded randomness
// ---------------------------------------------------------------------------
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const mixSeed = (seed, k) => (Math.imul((seed >>> 0) ^ 0x9E3779B9, 0x85EBCA6B + k * 0x27D4EB2F) ^ (k * 0x165667B1)) >>> 0;

// ---------------------------------------------------------------------------
// Occlusion: 64 bearings from an origin to the first collider (or the perimeter)
// ---------------------------------------------------------------------------
const COS = new Float32Array(BINS), SIN = new Float32Array(BINS);
for (let k = 0; k < BINS; k++) { COS[k] = Math.cos(k * STEP); SIN[k] = Math.sin(k * STEP); }
export function computeOcc(ox, oz, out, hit, list) {
  const c2 = ox * ox + oz * oz - PERIM_R * PERIM_R;
  for (let k = 0; k < BINS; k++) {
    const b = ox * COS[k] + oz * SIN[k];
    out[k] = -b + Math.sqrt(Math.max(0, b * b - c2));
    if (hit) hit[k] = -1;
  }
  for (let ci = 0; ci < list.length; ci++) {
    const c = list[ci];
    const dx = c.x - ox, dz = c.z - oz, d = Math.hypot(dx, dz);
    if (d <= c.r + 0.01) continue;
    const half = Math.asin(Math.min(1, c.r / d)), th = Math.atan2(dz, dx);
    const k0 = Math.ceil((th - half) / STEP), k1 = Math.floor((th + half) / STEP);
    if (k0 > k1) {
      const idx = ((Math.round(th / STEP) % BINS) + BINS) % BINS, t = d - c.r;
      if (t < out[idx]) { out[idx] = t; if (hit) hit[idx] = ci; }
      continue;
    }
    for (let k = k0; k <= k1; k++) {
      const idx = ((k % BINS) + BINS) % BINS;
      const b = dx * COS[idx] + dz * SIN[idx];
      const perp2 = d * d - b * b;
      const t = b - Math.sqrt(Math.max(0, c.r * c.r - perp2));
      if (t > 0 && t < out[idx]) { out[idx] = t; if (hit) hit[idx] = ci; }
    }
  }
}
export function occAt(occ, th) {
  const f = ((th / STEP) % BINS + BINS) % BINS, k0 = Math.floor(f) % BINS, k1 = (k0 + 1) % BINS, fr = f - Math.floor(f);
  return occ[k0] * (1 - fr) + occ[k1] * fr;
}
// Would a wavefront from (ox, oz) with occlusion `occ` cross the point (x, z) unshadowed?
function waveReaches(occ, ox, oz, x, z, range) {
  const dx = x - ox, dz = z - oz, d = Math.hypot(dx, dz);
  return d <= range && d <= occAt(occ, Math.atan2(dz, dx)) + 0.9;
}

// ---------------------------------------------------------------------------
// Navigation grid (autopilot, reachability, par planning)
// ---------------------------------------------------------------------------
const NAV_CELL = 0.4, NAV_MIN = -26.4, NAV_N = 133, NAV_N2 = NAV_N * NAV_N;
const navCoord = i => NAV_MIN + i * NAV_CELL;
function navIdx(x, z) {
  const i = Math.max(0, Math.min(NAV_N - 1, Math.round((x - NAV_MIN) / NAV_CELL)));
  const j = Math.max(0, Math.min(NAV_N - 1, Math.round((z - NAV_MIN) / NAV_CELL)));
  return j * NAV_N + i;
}
function navBuild(margin, list, out = new Uint8Array(NAV_N2)) {
  out.fill(0);
  for (let j = 0; j < NAV_N; j++) for (let i = 0; i < NAV_N; i++)
    if (Math.hypot(navCoord(i), navCoord(j)) > BOUND - margin - 0.05) out[j * NAV_N + i] = 1;
  for (const c of list) {
    const rr = c.r + PR + margin;
    const i0 = Math.max(0, Math.floor((c.x - rr - NAV_MIN) / NAV_CELL)), i1 = Math.min(NAV_N - 1, Math.ceil((c.x + rr - NAV_MIN) / NAV_CELL));
    const j0 = Math.max(0, Math.floor((c.z - rr - NAV_MIN) / NAV_CELL)), j1 = Math.min(NAV_N - 1, Math.ceil((c.z + rr - NAV_MIN) / NAV_CELL));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++)
      if (Math.hypot(navCoord(i) - c.x, navCoord(j) - c.z) < rr) out[j * NAV_N + i] = 1;
  }
  return out;
}
// Dijkstra over the 8-connected grid with a typed-array binary heap (no per-node allocation).
const NB_DI = [1, -1, 0, 0, 1, 1, -1, -1], NB_DJ = [0, 0, 1, -1, 1, -1, 1, -1], NB_W = [1, 1, 1, 1, Math.SQRT2, Math.SQRT2, Math.SQRT2, Math.SQRT2];
const heapKey = new Int32Array(NAV_N2 * 8 + 8), heapPri = new Float64Array(NAV_N2 * 8 + 8);
function navDijkstra(s, blocked) {
  const dist = new Float64Array(NAV_N2).fill(Infinity), prev = new Int32Array(NAV_N2).fill(-1);
  let size = 0;
  const push = (k, p) => {
    let i = size++;
    while (i > 0) { const pa = (i - 1) >> 1; if (heapPri[pa] <= p) break; heapKey[i] = heapKey[pa]; heapPri[i] = heapPri[pa]; i = pa; }
    heapKey[i] = k; heapPri[i] = p;
  };
  dist[s] = 0; push(s, 0);
  while (size) {
    const u = heapKey[0], du = heapPri[0];
    // pop: move the last entry to the root and sift it down
    const lk = heapKey[--size], lp = heapPri[size];
    let i = 0;
    for (;;) {
      let c = 2 * i + 1; if (c >= size) break;
      if (c + 1 < size && heapPri[c + 1] < heapPri[c]) c++;
      if (heapPri[c] >= lp) break;
      heapKey[i] = heapKey[c]; heapPri[i] = heapPri[c]; i = c;
    }
    heapKey[i] = lk; heapPri[i] = lp;
    if (du > dist[u]) continue;
    const ui = u % NAV_N, uj = (u / NAV_N) | 0;
    for (let n = 0; n < 8; n++) {
      const ni = ui + NB_DI[n], nj = uj + NB_DJ[n];
      if (ni < 0 || nj < 0 || ni >= NAV_N || nj >= NAV_N) continue;
      const v = nj * NAV_N + ni; if (blocked[v]) continue;
      if (n > 3 && (blocked[uj * NAV_N + ni] || blocked[nj * NAV_N + ui])) continue; // no cutting corners
      const nd = du + NB_W[n];
      if (nd < dist[v]) { dist[v] = nd; prev[v] = u; push(v, nd); }
    }
  }
  return { dist, prev };
}
function nearestFree(idx, blocked) {
  if (!blocked[idx]) return idx;
  const ci = idx % NAV_N, cj = (idx / NAV_N) | 0;
  for (let r = 1; r < 8; r++) for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
    const i = ci + di, j = cj + dj; if (i < 0 || j < 0 || i >= NAV_N || j >= NAV_N) continue;
    if (!blocked[j * NAV_N + i]) return j * NAV_N + i;
  }
  return idx;
}
function losClear(blocked, ax, az, bx, bz) {
  const d = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.ceil(d / 0.15));
  for (let s = 0; s <= n; s++) if (blocked[navIdx(ax + (bx - ax) * s / n, az + (bz - az) * s / n)]) return false;
  return true;
}
// Shortest walkable polyline from (sx, sz) to a goal cell, given a Dijkstra run from the start.
function navPath(blocked, prev, sx, sz, goal) {
  const raw = []; for (let v = goal; v !== -1; v = prev[v]) raw.push([navCoord(v % NAV_N), navCoord((v / NAV_N) | 0)]);
  raw.reverse();
  const sm = [[sx, sz]]; let i = 0;
  while (i < raw.length - 1) {
    let j = raw.length - 1;
    while (j > i + 1 && !losClear(blocked, sm[sm.length - 1][0], sm[sm.length - 1][1], raw[j][0], raw[j][1])) j--;
    sm.push(raw[j]); i = j;
  }
  return sm;
}
const pathLength = p => { let l = 0; for (let i = 1; i < p.length; i++) l += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]); return l; };
export class Navigator {
  constructor(colliders) { this.blocked = navBuild(0.2, colliders); }
  from(x, z) { const s = nearestFree(navIdx(x, z), this.blocked); return { s, ...navDijkstra(s, this.blocked) }; }
  // distance and path from a from() result to a point
  route(run, sx, sz, x, z) {
    const g = nearestFree(navIdx(x, z), this.blocked), d = run.dist[g];
    if (!isFinite(d)) return null;
    const path = navPath(this.blocked, run.prev, sx, sz, g);
    return { path, length: pathLength(path) };
  }
  reachable(run, x, z) { return isFinite(run.dist[nearestFree(navIdx(x, z), this.blocked)]); }
}

// ---------------------------------------------------------------------------
// Seeded layout. Each phase of a chamber owns a bank of zones; a run draws a
// subset and jitters each site, so no two runs share coordinates.
// ---------------------------------------------------------------------------
export function layoutChamber(ci, seed) {
  const ch = CHAMBERS[ci], rng = mulberry32(mixSeed(seed, ci + 1));
  const closed = buildColliders(ch, 0), open = ch.shiftAngle ? buildColliders(ch, ch.shiftAngle) : closed;
  const clearOf = (list, x, z) => { let m = Infinity; for (const c of list) m = Math.min(m, Math.hypot(c.x - x, c.z - z) - c.r); return m; };
  const navClosed = new Navigator(closed), navOpen = ch.shiftAngle ? new Navigator(open) : navClosed;
  const runClosed = navClosed.from(ch.spawn.x, ch.spawn.z), runOpen = ch.shiftAngle ? navOpen.from(ch.spawn.x, ch.spawn.z) : runClosed;
  const out = [];
  ch.phases.forEach((ph, pi) => {
    const sep = ph.minSep || ch.minSep, nav = ph.sealed ? navOpen : navClosed, run = ph.sealed ? runOpen : runClosed;
    const valid = (x, z, placed) =>
      Math.hypot(x, z) <= BOUND - 1.6 && clearOf(closed, x, z) >= 1.4 && clearOf(open, x, z) >= 1.4 &&
      Math.hypot(x - ch.spawn.x, z - ch.spawn.z) >= 7 && nav.reachable(run, x, z) &&
      placed.every(q => Math.hypot(q.x - x, q.z - z) >= Math.max(5, sep - 1.5)) && out.every(q => Math.hypot(q.x - x, q.z - z) >= 6);
    let placed = null;
    for (let attempt = 0; attempt < 40 && !placed; attempt++) {
      // seeded shuffle of the bank, then take zones that keep their distance from each other
      const order = ph.zones.map((_, i) => i);
      for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
      const got = [];
      for (const zi of order) {
        if (got.length === ph.pick) break;
        const zn = ph.zones[zi];
        if (!got.every(q => Math.hypot(q.zx - zn.x, q.zz - zn.z) >= sep)) continue;
        let site = null;
        for (let t = 0; t < 10 && !site; t++) {
          const x = zn.x + (rng() * 2 - 1) * zn.jit, z = zn.z + (rng() * 2 - 1) * zn.jit;
          if (valid(x, z, got)) site = { x, z };
        }
        if (!site && valid(zn.x, zn.z, got)) site = { x: zn.x, z: zn.z };
        if (site) got.push({ ...site, zx: zn.x, zz: zn.z, zone: zi });
      }
      if (got.length === ph.pick) placed = got;
    }
    if (!placed) throw new Error(`layout failed: chamber ${ch.name} phase ${pi}`);
    for (const s of placed) out.push({ x: s.x, z: s.z, phase: pi, zone: s.zone, sealed: !!ph.sealed });
  });
  return out;
}

// ---------------------------------------------------------------------------
// Par: the fewest pulses that can clear a set of resonators.
// Graph model: nodes are the start point and the resonators, edges are shortest
// walkable routes at cruise speed. For every visiting order, each sampled point
// along the route is a candidate pulse; it covers a resonator if its wavefront
// reaches it unshadowed and the resonator is still lit when the walker arrives.
// The minimum number of candidates covering every resonator is an exact set
// cover (at most 6 resonators), minimised over all orders.
// ---------------------------------------------------------------------------
function permutations(n) {
  const out = [], a = Array.from({ length: n }, (_, i) => i);
  const rec = k => { if (k === n) { out.push(a.slice()); return; } for (let i = k; i < n; i++) { [a[k], a[i]] = [a[i], a[k]]; rec(k + 1); [a[k], a[i]] = [a[i], a[k]]; } };
  rec(0); return out;
}
export function planPhase(start, targets, colliders) {
  const n = targets.length;
  if (!n) return { min: 0, order: [], time: 0, pulses: [] };
  const nav = new Navigator(colliders);
  const nodes = [start, ...targets];
  const occ = new Float32Array(BINS);
  // legs[u][v]: walking length and pulse candidates from node u to target v (v is 1-based in nodes)
  const legs = nodes.map(() => []);
  for (let u = 0; u < nodes.length; u++) {
    const run = nav.from(nodes[u].x, nodes[u].z);
    for (let v = 1; v < nodes.length; v++) {
      if (u === v) continue;
      const rt = nav.route(run, nodes[u].x, nodes[u].z, nodes[v].x, nodes[v].z);
      if (!rt) return null;
      const len = Math.max(0, rt.length - (AWAKEN_R - 0.3)), samples = [];
      // sample the route every unit, starting where the walker stands
      let acc = 0, next = 0;
      const take = (x, z, s) => {
        computeOcc(x, z, occ, null, colliders);
        const cover = [];
        for (let w = 0; w < n; w++) if (waveReaches(occ, x, z, targets[w].x, targets[w].z, PULSE_RANGE)) cover.push([w, Math.hypot(targets[w].x - x, targets[w].z - z)]);
        samples.push({ s, remain: rt.length - s, cover });
      };
      for (let i = 1; i < rt.path.length; i++) {
        const [ax, az] = rt.path[i - 1], [bx, bz] = rt.path[i], seg = Math.hypot(bx - ax, bz - az);
        while (next <= acc + seg && next <= len) { const f = seg ? (next - acc) / seg : 0; take(ax + (bx - ax) * f, az + (bz - az) * f, next); next += 1; }
        acc += seg;
      }
      if (!samples.length) take(nodes[u].x, nodes[u].z, 0);
      legs[u][v] = { len, samples };
    }
  }
  const lit = REVEAL_TIME - REVEAL_MIN, full = (1 << n) - 1;
  let best = null;
  const dp = new Uint8Array(full + 1), via = new Int32Array(full + 1), back = new Int32Array(full + 1);
  for (const order of permutations(n)) {
    // arrival time at each target for this order
    const arrive = new Array(n); let t = 0, u = 0;
    const legStart = [];
    for (const w of order) { legStart.push(t); t += legs[u][w + 1].len / CRUISE; arrive[w] = t; u = w + 1; }
    dp.fill(255); dp[0] = 0;
    const cands = [];
    u = 0;
    order.forEach((w, k) => {
      for (const smp of legs[u][w + 1].samples) {
        const at = legStart[k] + smp.s / CRUISE; let mask = 0;
        for (const [x, d] of smp.cover) {
          const hitAt = at + d / PULSE_SPEED;
          if (arrive[x] >= at && hitAt <= arrive[x] && hitAt + lit >= arrive[x] + 0.2) mask |= 1 << x;
        }
        if (!mask) continue;
        const id = cands.push({ leg: k, remain: smp.remain, mask }) - 1;
        for (let m = 0; m <= full; m++) if (dp[m] !== 255 && dp[m] + 1 < dp[m | mask]) { dp[m | mask] = dp[m] + 1; via[m | mask] = id; back[m | mask] = m; }
      }
      u = w + 1;
    });
    if (dp[full] === 255) continue;
    if (!best || dp[full] < best.min || (dp[full] === best.min && t < best.time)) {
      const pulses = []; for (let m = full; m; m = back[m]) pulses.push(cands[via[m]]);
      best = { min: dp[full], order: order.slice(), time: t, pulses: pulses.reverse() };
    }
  }
  return best;
}
// Par for a whole chamber: S is the planned minimum plus one spare pulse per phase,
// A allows roughly one pulse per resonator on top of that.
export function planChamber(ci, layout) {
  const ch = CHAMBERS[ci];
  let from = ch.spawn, min = 0, time = 0;
  const orders = [], pulses = [];
  ch.phases.forEach((ph, pi) => {
    const targets = layout.filter(r => r.phase === pi);
    const plan = planPhase(from, targets, buildColliders(ch, ph.sealed ? ch.shiftAngle : 0));
    if (!plan) throw new Error(`no plan: chamber ${ch.name} phase ${pi}`);
    min += plan.min; time += plan.time; orders.push(plan.order.map(k => layout.indexOf(targets[k])));
    pulses.push(plan.pulses.map(q => ({ leg: q.leg, remain: q.remain, covers: targets.map((r, k) => (q.mask >> k & 1 ? layout.indexOf(r) : -1)).filter(k => k >= 0) })));
    from = targets[plan.order[plan.order.length - 1]];
  });
  return { min, s: min + PAR_SLACK_S * ch.phases.length, a: min + PAR_SLACK_S * ch.phases.length + ch.count, time, orders, pulses };
}
export const PAR_SLACK_S = 1;
export const rankOf = (pulses, parS, parA) => (pulses <= parS ? 'S' : pulses <= parA ? 'A' : 'B');

// ---------------------------------------------------------------------------
// The simulation
// ---------------------------------------------------------------------------
const hitTmp = new Int16Array(BINS);
const CYAN = [0.24, 0.95, 1.0], GOLD = [1.0, 0.74, 0.30], DISSONANT = [1.0, 0.22, 0.2];
const NUM_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six'];

export class EchoSim {
  // hook(type, data) receives everything the page needs to draw or voice.
  // Call reset(seed, demo) once after construction to build the first chamber.
  constructor({ seed = 1, demo = false, hook = null } = {}) {
    this.hook = hook || (() => {});
    this.time = 0;
    this.waves = [];
    this.pending = [];
    this.mode = 'menu';   // menu | play | shift | transit | finale | failed | done
    this.seed = seed >>> 0; this.demo = !!demo;
  }

  reset(seed, demo) {
    Object.assign(this, {
      seed: seed >>> 0, demo: !!demo, mode: 'menu',
      pulses: 0, awakenedTotal: 0, elapsed: 0, integrity: INTEGRITY.start, minIntegrity: INTEGRITY.start,
      load: 0, lastPulseAt: -100, lastOverloadAt: -100, overloadStreak: 0, overloads: 0,
      pulseCd: 0, sweepCd: 0, stepDist: 0, hintShown: false, blindBumps: 0, lowWarned: false,
      failCause: null, finishedAt: undefined, pars: [], chamberPulses: [], lastHz: 0,
      vx: 0, vz: 0, hx: 0, hz: -1,
    });
    this.waves.length = 0; this.pending.length = 0;
    this.loadChamber(0);
  }

  loadChamber(ci) {
    const ch = CHAMBERS[ci];
    this.chamberIdx = ci; this.chamber = ch;
    this.ringRot = 0; this.shifted = false; this.shiftT = 0; this.finaleT = 0; this.finaleFired = 0;
    this.colliders = buildColliders(ch, 0);
    this.nav = new Navigator(this.colliders);
    const layout = layoutChamber(ci, this.seed);
    const base = CHAMBERS.slice(0, ci).reduce((a, c) => a + c.count, 0);
    this.resonators = layout.map((r, i) => ({
      idx: i, gidx: base + i, x: r.x, z: r.z, baseY: daisHeight(ch, r.x, r.z), phase: r.phase, sealed: r.sealed,
      awakened: false, reveal: 0, echoT: i * 0.6, freq: ch.notes[i],
    }));
    this.awakened = 0;
    this.pars[ci] = planChamber(ci, layout);
    this.chamberPulses[ci] = 0;
    this.x = ch.spawn.x; this.z = ch.spawn.z; this.vx = this.vz = 0; this.hx = 0; this.hz = -1;
    this.waves.length = 0; this.pending.length = 0;
    this.hook('chamber', { index: ci, chamber: ch });
  }

  get parS() { return this.pars.reduce((a, p) => a + p.s, 0); }
  get parA() { return this.pars.reduce((a, p) => a + p.a, 0); }
  get parMin() { return this.pars.reduce((a, p) => a + p.min, 0); }
  get rank() { return rankOf(this.pulses, this.parS, this.parA); }
  get phase() { return this.shifted ? 1 : 0; }

  start() {
    this.mode = 'play';
    this.openChamber();
  }
  // Free opening wave: it shows the architecture but never lights a resonator.
  openChamber() {
    this.emitWave('ambient', { x: this.x, z: this.z, speed: PULSE_SPEED, range: PULSE_RANGE, color: CYAN, gain: 1 });
    const ch = this.chamber;
    this.whisper(this.demo ? `Autonomous mapping · Chamber ${ch.numeral} · ${ch.name}` : `Chamber ${ch.numeral} · ${ch.name} · ${NUM_WORDS[ch.count]} voices sleep · pulse to light them`, false, 3400);
  }
  whisper(text, gold = false, ms = 2600) { this.hook('whisper', { text, gold, ms }); }

  // ---- waves ----
  emitWave(kind, o) {
    const spd = o.speed ?? PULSE_SPEED, range = o.range ?? PULSE_RANGE;
    const w = {
      kind, x: o.x, y: o.y ?? 0.9, z: o.z, t0: this.time, spd, range, life: range / spd + 0.6,
      dirx: o.dirx ?? 0, dirz: o.dirz ?? -1, coneCos: o.coneCos ?? -2, color: o.color ?? CYAN, gain: o.gain ?? 1,
      reveal: !!o.reveal, prevR: 0, occ: new Float32Array(BINS),
    };
    computeOcc(o.x, o.z, w.occ, o.reflect ? hitTmp : null, this.colliders);
    this.waves.push(w);
    this.hook('wave', w);
    if (o.reflect) this.scheduleReflections(w);
    return w;
  }
  // Secondary echoes off the major walls. They reveal too: they are the player's own sound.
  scheduleReflections(m) {
    const cand = [];
    for (let k = 0; k < BINS; k++) {
      const t = m.occ[k], ci = hitTmp[k];
      if (t > m.range * 0.85 || t < 1.2) continue;
      if (ci >= 0 && !this.colliders[ci].major) continue;
      if (m.coneCos > -1.5 && COS[k] * m.dirx + SIN[k] * m.dirz < m.coneCos) continue;
      cand.push({ k, t, ci });
    }
    cand.sort((a, b) => a.t - b.t);
    const picked = [];
    for (const c of cand) {
      if (picked.every(p => Math.min(Math.abs(p.k - c.k), BINS - Math.abs(p.k - c.k)) >= 9)) picked.push(c);
      if (picked.length >= 3) break;
    }
    for (const p of picked) {
      const dx = COS[p.k], dz = SIN[p.k];
      const hx = m.x + dx * p.t, hz = m.z + dz * p.t;
      let nx, nz;
      if (p.ci < 0) { const l = Math.hypot(hx, hz); nx = -hx / l; nz = -hz / l; }
      else { const c = this.colliders[p.ci]; nx = hx - c.x; nz = hz - c.z; const l = Math.hypot(nx, nz) || 1; nx /= l; nz /= l; }
      const dn = dx * nx + dz * nz;
      let rx = dx - 2 * dn * nx, rz = dz - 2 * dn * nz; const rl = Math.hypot(rx, rz) || 1; rx /= rl; rz /= rl;
      const delay = p.t / m.spd;
      this.pending.push({ at: this.time + delay, kind: 'ambient', o: {
        x: hx - dx * 0.35, z: hz - dz * 0.35, y: 0.9, speed: m.spd, range: Math.max(6, (m.range - p.t) * 0.7),
        color: [m.color[0] * 0.75 + 0.2, m.color[1] * 0.85 + 0.1, m.color[2] * 0.9 + 0.05], gain: m.gain * 0.6,
        dirx: rx, dirz: rz, coneCos: 0.42, reveal: true } });
      // the audible echo leaves when the wavefront hits the wall, in step with the visual one
      this.hook('sonar', { x: hx, z: hz, delay, freq: 660 + (p.k % 5) * 40 });
    }
  }

  // ---- actions ----
  // A pulse is clean if it is not too soon after the last one and the load has room.
  canPulseCleanly(cost = INTEGRITY.loadPerPulse) {
    return this.time - this.lastPulseAt >= INTEGRITY.overloadWindow && this.load + cost <= INTEGRITY.loadLimit;
  }
  spend(pulses, loadCost) {
    this.pulses += pulses; this.chamberPulses[this.chamberIdx] += pulses;
    const tooSoon = this.time - this.lastPulseAt < INTEGRITY.overloadWindow;
    this.lastPulseAt = this.time;
    this.load = Math.min(INTEGRITY.loadMax, this.load + loadCost);
    const overload = tooSoon || this.load > INTEGRITY.loadLimit;
    if (!overload) { this.overloadStreak = 0; return false; }
    this.overloadStreak++; this.overloads++; this.lastOverloadAt = this.time;
    const tear = Math.min(INTEGRITY.overloadMax, INTEGRITY.overloadBase + INTEGRITY.overloadStep * (this.overloadStreak - 1));
    this.integrity -= tear; this.minIntegrity = Math.min(this.minIntegrity, Math.max(0, this.integrity));
    this.hook('overload', { tear, streak: this.overloadStreak });
    this.whisper('Overload dissonance · let the echo die before you pulse again', false, 2200);
    if (this.integrity <= 0) this.fail('overload');
    return true;
  }
  firePulse() {
    if (this.mode !== 'play' || this.pulseCd > 0) return false;
    this.pulseCd = PULSE_CD;
    const overload = this.spend(1, INTEGRITY.loadPerPulse);
    // a dissonant pulse is noise: it lights nothing and throws no echo
    this.emitWave('player', overload
      ? { x: this.x, z: this.z, y: 0.9, speed: PULSE_SPEED, range: PULSE_RANGE * 0.6, color: DISSONANT, gain: 0.9 }
      : { x: this.x, z: this.z, y: 0.9, speed: PULSE_SPEED, range: PULSE_RANGE, color: CYAN, gain: 1, reveal: true, reflect: true });
    this.hook('pulse', { overload });
    return true;
  }
  fireSweep() {
    if (this.mode !== 'play' || this.sweepCd > 0 || this.pulseCd > 0) return false;
    this.sweepCd = SWEEP_CD; this.pulseCd = PULSE_CD;
    const overload = this.spend(SWEEP_COST, INTEGRITY.loadPerSweep);
    this.emitWave('player', overload
      ? { x: this.x, z: this.z, y: 0.9, speed: SWEEP_SPEED, range: PULSE_RANGE * 0.6, color: DISSONANT, gain: 0.9, dirx: this.hx, dirz: this.hz, coneCos: Math.cos(SWEEP_HALF) }
      : { x: this.x, z: this.z, y: 0.9, speed: SWEEP_SPEED, range: SWEEP_RANGE, color: [1.0, 0.72, 0.28], gain: 1.25,
          dirx: this.hx, dirz: this.hz, coneCos: Math.cos(SWEEP_HALF), reveal: true, reflect: true });
    this.hook('sweep', { overload });
    return true;
  }

  // ---- progression ----
  awaken(b) {
    b.awakened = true; b.reveal = REVEAL_TIME; this.awakened++; this.awakenedTotal++;
    this.integrity = Math.min(INTEGRITY.start, this.integrity + INTEGRITY.restore);
    this.lowWarned = false; this.lastHz = b.freq;
    // the chime carries every voice already awake in this chamber underneath the new one
    this.hook('awaken', { res: b, chord: this.resonators.filter(r => r.awakened && r !== b).map(r => r.freq) });
    this.emitWave('ambient', { x: b.x, z: b.z, y: 2.2, speed: 10, range: 16, color: GOLD, gain: 1.1 });
    const ch = this.chamber, left = ch.count - this.awakened;
    if (left === 0) { if (this.chamberIdx === CHAMBERS.length - 1) this.startFinale(); else this.startTransit(); }
    else if (ch.shiftAngle && !this.shifted && this.resonators.every(r => r.sealed || r.awakened)) this.startShift();
    else this.whisper(`Resonator ${b.gidx + 1} awakened · ${Math.round(b.freq)} Hz · ${left} remain here`, true);
  }
  startShift() {
    this.mode = 'shift'; this.shiftT = 0;
    this.hook('shiftStart', { duration: SHIFT_TIME });
    this.whisper('Topology shift · the inner ring turns', true, 3600);
  }
  setRingRotation(rot) {
    this.ringRot = rot;
    for (const c of this.colliders) if (c.turn) placeArc(c, rot);
    this.hook('ring', { rot });
  }
  finishShift() {
    this.shifted = true; this.mode = 'play';
    this.setRingRotation(this.chamber.shiftAngle);
    this.nav = new Navigator(this.colliders);
    for (const r of this.resonators) r.sealed = false;
    this.emitWave('ambient', { x: 0, z: 0, y: 1.6, speed: 11, range: 30, color: [1.0, 0.8, 0.4], gain: 1.2 });
    this.hook('shiftEnd', {});
    this.whisper('The core is open · three deep voices remain · they stay dark until you pulse', true, 3800);
  }
  startTransit() {
    this.mode = 'transit'; this.transitT = 0; this.vx = this.vz = 0;
    const ch = this.chamber;
    this.hook('transitStart', { from: this.chamberIdx, duration: TRANSIT_TIME, swapAt: TRANSIT_SWAP });
    this.whisper(`Chamber ${ch.numeral} · ${ch.name} resonant · descending`, true, 2600);
  }
  startFinale() {
    this.mode = 'finale'; this.finaleT = 0; this.finaleFired = 0; this.vx = this.vz = 0; this.finishedAt = this.elapsed;
    this.hook('finale', {});
    this.whisper('Cathedral awakened', true, 4000);
  }
  fail(cause) {
    if (this.mode === 'failed') return;
    this.integrity = 0; this.minIntegrity = 0; this.mode = 'failed'; this.failCause = cause; this.vx = this.vz = 0;
    this.hook('fail', { cause, summary: this.summary() });
  }
  summary() {
    return {
      seed: this.seed, demo: this.demo, cleared: this.mode === 'done' || this.mode === 'finale', failCause: this.failCause,
      time: this.finishedAt ?? this.elapsed, pulses: this.pulses, parS: this.parS, parA: this.parA, parMin: this.parMin, rank: this.rank,
      awakened: this.awakenedTotal, total: TOTAL_RESONATORS, chamber: this.chamberIdx, integrity: Math.max(0, this.integrity),
      minIntegrity: this.minIntegrity, overloads: this.overloads, blindBumps: this.blindBumps,
      chambers: this.pars.map((p, i) => ({ name: CHAMBERS[i].name, pulses: this.chamberPulses[i], min: p.min, parS: p.s, parA: p.a })),
    };
  }

  // ---- one tick. (ax, az) is the steering input, length up to 1. ----
  step(dt, ax = 0, az = 0) {
    this.time += dt;
    for (let i = this.pending.length - 1; i >= 0; i--) if (this.pending[i].at <= this.time) { const p = this.pending.splice(i, 1)[0]; this.emitWave(p.kind, p.o); }
    for (let i = this.waves.length - 1; i >= 0; i--) if (this.time - this.waves[i].t0 > this.waves[i].life) this.waves.splice(i, 1);
    if (this.mode === 'menu' || this.mode === 'failed' || this.mode === 'done') return;

    this.pulseCd = Math.max(0, this.pulseCd - dt); this.sweepCd = Math.max(0, this.sweepCd - dt);
    this.load = Math.max(0, this.load - INTEGRITY.loadCool * dt);
    if (this.mode === 'play') {
      this.elapsed += dt;
      const still = Math.hypot(this.vx, this.vz) < 0.8;
      this.integrity -= (still ? INTEGRITY.idleDrain : INTEGRITY.moveDrain) * dt;
      this.minIntegrity = Math.min(this.minIntegrity, Math.max(0, this.integrity));
      if (this.integrity <= 0) { this.fail(this.time - this.lastOverloadAt < 2.5 ? 'overload' : 'silence'); return; }
      if (this.integrity < INTEGRITY.lowWarning && !this.lowWarned) { this.lowWarned = true; this.hook('low', {}); this.whisper('Resonance fading · awaken a voice', false, 2600); }
    } else {
      ax = az = 0;
      if (this.mode === 'shift') {
        this.elapsed += dt; this.shiftT += dt;
        const p = Math.min(1, Math.max(0, (this.shiftT - 0.4) / 3.2)), e = p * p * (3 - 2 * p);
        this.setRingRotation(e * this.chamber.shiftAngle);
        if (Math.floor(this.shiftT / 0.7) !== Math.floor((this.shiftT - dt) / 0.7)) this.emitWave('ambient', { x: 0, z: 0, y: 3, speed: 13, range: 20, color: [0.9, 0.75, 0.5], gain: 0.9 });
        if (this.shiftT > SHIFT_TIME) this.finishShift();
      } else if (this.mode === 'transit') {
        this.elapsed += dt;
        const before = this.transitT; this.transitT += dt;
        if (before < TRANSIT_SWAP && this.transitT >= TRANSIT_SWAP) this.loadChamber(this.chamberIdx + 1);
        if (this.transitT >= TRANSIT_TIME) { this.mode = 'play'; this.hook('transitEnd', { index: this.chamberIdx }); this.openChamber(); }
      } else if (this.mode === 'finale') {
        this.finaleT += dt;
        while (this.finaleFired < this.resonators.length && this.finaleT >= 0.5 + this.finaleFired * 0.55) {
          const b = this.resonators[this.finaleFired];
          this.hook('chord', { res: b });
          this.emitWave('ambient', { x: b.x, z: b.z, y: 2.4, speed: 14, range: 46, color: this.finaleFired % 2 ? CYAN : [1.0, 0.78, 0.32], gain: 1.3 });
          this.finaleFired++;
        }
        if (this.finaleT > FINALE_TIME) { this.mode = 'done'; this.hook('done', { summary: this.summary() }); return; }
      }
    }
    // fixed sub-steps keep collision stable at low frame rates
    let rem = dt; while (rem > 1e-6) { const h = Math.min(1 / 60, rem); this.physics(h, ax, az); rem -= h; }

    const sp = Math.hypot(this.vx, this.vz);
    this.stepDist += sp * dt;
    if (this.stepDist > 3.4) { this.stepDist = 0; this.emitWave('ambient', { x: this.x, z: this.z, y: 0.4, speed: 10, range: 6, color: [0.35, 0.75, 1.0], gain: 0.5 }); }

    for (const b of this.resonators) {
      if (!b.awakened) b.reveal = Math.max(0, b.reveal - dt);
      else if (this.mode === 'play') { b.echoT += dt; if (b.echoT > 4.2) { b.echoT = 0; this.emitWave('ambient', { x: b.x, z: b.z, y: 2.2, speed: 9, range: 12, color: [1.0, 0.68, 0.25], gain: 0.75 }); } }
    }
    this.checkReveals();
    if (this.mode === 'play') {
      for (const b of this.resonators) {
        if (b.awakened || b.sealed || Math.hypot(this.x - b.x, this.z - b.z) >= AWAKEN_R) continue;
        // Only an illuminated resonator can be awakened. Walking onto a dark one does nothing.
        if (b.reveal > REVEAL_MIN) { this.awaken(b); if (this.mode !== 'play') break; }
        else if (!b.bumped) {
          b.bumped = true; this.blindBumps++;
          if (!this.hintShown) { this.hintShown = true; this.hook('hint', { res: b }); this.whisper('Ping to illuminate', false, 2400); }
        }
      }
    }
  }

  physics(dt, ax, az) {
    const len = Math.hypot(ax, az);
    if (len > 0.01) {
      const s = Math.min(1, len);
      ax /= len; az /= len;
      // smart steering: if pushing head-on into a collider we touch, add a tangential bias
      for (const c of this.colliders) {
        const dx = this.x - c.x, dz = this.z - c.z, d = Math.hypot(dx, dz);
        if (d < c.r + PR + 0.08 && d > 1e-4) {
          const nx = dx / d, nz = dz / d, dn = ax * nx + az * nz;
          if (dn < -0.55) { let tx = -nz, tz = nx; if (tx * ax + tz * az < 0) { tx = -tx; tz = -tz; } if (Math.abs(tx * ax + tz * az) < 0.05) { tx = -nz; tz = nx; } ax += tx * 0.9; az += tz * 0.9; }
        }
      }
      const l2 = Math.hypot(ax, az); ax /= l2; az /= l2;
      this.vx += ax * GLIDE_ACCEL * s * dt; this.vz += az * GLIDE_ACCEL * s * dt;
      this.hx = ax; this.hz = az;
    }
    const damp = Math.pow(0.05, dt); this.vx *= damp; this.vz *= damp;
    this.x += this.vx * dt; this.z += this.vz * dt;
    const r = Math.hypot(this.x, this.z);
    if (r > BOUND) { const nx = this.x / r, nz = this.z / r; this.x = nx * BOUND; this.z = nz * BOUND; const vn = this.vx * nx + this.vz * nz; if (vn > 0) { this.vx -= vn * nx; this.vz -= vn * nz; } }
    for (let it = 0; it < 2; it++) for (const c of this.colliders) {
      const dx = this.x - c.x, dz = this.z - c.z, d = Math.hypot(dx, dz), rr = c.r + PR;
      if (d < rr && d > 1e-4) {
        const nx = dx / d, nz = dz / d;
        this.x = c.x + nx * rr; this.z = c.z + nz * rr;
        const vn = this.vx * nx + this.vz * nz;
        if (vn < 0) { this.vx -= vn * nx; this.vz -= vn * nz; }   // slide along the surface
      }
    }
  }

  // When will this resonator go dark, counting wavefronts that are still on their way to it?
  litUntil(b) {
    let until = b.reveal > 0 ? this.time + b.reveal : -Infinity;
    for (const m of this.waves) {
      if (!m.reveal) continue;
      const dx = b.x - m.x, dz = b.z - m.z, d = Math.hypot(dx, dz);
      if (d <= m.prevR || d > m.range) continue;
      if (m.coneCos > -1.5 && d > 1.5 && (dx * m.dirx + dz * m.dirz) / d < m.coneCos) continue;
      if (d > occAt(m.occ, Math.atan2(dz, dx)) + 0.9) continue;
      until = Math.max(until, m.t0 + d / m.spd + REVEAL_TIME);
    }
    return until;
  }

  // A resonator lights up when an unshadowed wavefront of the player's own sound crosses it.
  checkReveals() {
    for (const m of this.waves) {
      if (!m.reveal) continue;
      const R = (this.time - m.t0) * m.spd;
      if (R <= 0 || m.prevR > m.range) continue;
      for (const b of this.resonators) {
        if (b.awakened || b.sealed) continue;
        const dx = b.x - m.x, dz = b.z - m.z, d = Math.hypot(dx, dz);
        if (d <= m.prevR || d > R || d > m.range) continue;
        if (m.coneCos > -1.5 && d > 1.5 && (dx * m.dirx + dz * m.dirz) / d < m.coneCos) continue;
        if (d > occAt(m.occ, Math.atan2(dz, dx)) + 0.9) continue; // in an acoustic shadow
        if (b.reveal < 0.5) this.hook('reveal', { res: b });
        b.reveal = REVEAL_TIME;
      }
      m.prevR = R;
    }
  }
}

// ---------------------------------------------------------------------------
// Autopilot for "Autonomous Exploration". It follows the planned visiting order
// and pulses only when its target would be dark on arrival: purposeful
// echolocation, not a metronome.
// ---------------------------------------------------------------------------
export class Autopilot {
  constructor(sim) { this.sim = sim; this.reset(); }
  reset() { this.path = null; this.i = 0; this.repathAt = 0; this.checkAt = 0; this.target = null; this.key = ''; this.fired = new Set(); }
  // Returns the steering input and fires pulses on the sim.
  drive() {
    const s = this.sim;
    if (s.mode !== 'play') { this.path = null; return [0, 0]; }
    const key = `${s.chamberIdx}:${s.phase}`;
    if (key !== this.key) { this.reset(); this.key = key; }
    const par = s.pars[s.chamberIdx], order = par.orders[s.phase] || [];
    const leg = order.findIndex(k => s.resonators[k] && !s.resonators[k].awakened && !s.resonators[k].sealed);
    const tgt = leg >= 0 ? s.resonators[order[leg]] : s.resonators.find(b => !b.awakened && !b.sealed);
    if (!tgt) return [0, 0];
    if (tgt !== this.target || s.time >= this.repathAt || !this.path) {
      this.target = tgt; this.repathAt = s.time + 1.0;
      const run = s.nav.from(s.x, s.z), rt = s.nav.route(run, s.x, s.z, tgt.x, tgt.z);
      this.path = rt ? rt.path : null; this.i = 1;
    }
    const p = this.path; if (!p) return [0, 0];
    while (this.i < p.length - 1 && Math.hypot(p[this.i][0] - s.x, p[this.i][1] - s.z) < 0.7) this.i++;
    const w = p[Math.min(this.i, p.length - 1)], dx = w[0] - s.x, dz = w[1] - s.z, d = Math.hypot(dx, dz);
    if (s.time >= this.checkAt && s.pulseCd <= 0 && s.canPulseCleanly()) {
      this.checkAt = s.time + 0.1;
      let remain = d; for (let k = Math.min(this.i, p.length - 1) + 1; k < p.length; k++) remain += Math.hypot(p[k][0] - p[k - 1][0], p[k][1] - p[k - 1][1]);
      const plan = par.pulses[s.phase] || [];
      let occ = null;
      const reaches = b => {
        if (!occ) { occ = new Float32Array(BINS); computeOcc(s.x, s.z, occ, null, s.colliders); }
        const dd = Math.hypot(b.x - s.x, b.z - s.z);
        return dd <= PULSE_RANGE - 0.5 && dd <= occAt(occ, Math.atan2(b.z - s.z, b.x - s.x)) + 0.5;
      };
      // 1. A planned pulse for this leg, fired where the plan put it along the route, once
      //    the wave can really reach what it was planned to light. Dropped if that never happens.
      let fired = false;
      plan.forEach((q, n) => {
        if (fired || q.leg !== leg || this.fired.has(n) || remain > q.remain + 0.3) return;
        const want = q.covers.map(k => s.resonators[k]).filter(b => !b.awakened);
        if (want.every(reaches)) { if (s.firePulse()) { this.fired.add(n); fired = true; } }
        else if (remain < q.remain - 2.5 || remain < AWAKEN_R + 1.2) this.fired.add(n); // give up on it; the safety net takes over
      });
      // 2. Safety net: nothing planned is pending and the target will be dark on arrival.
      if (!fired && !plan.some((q, n) => q.leg === leg && !this.fired.has(n))) {
        const eta = Math.max(0, remain - AWAKEN_R) / CRUISE;
        const direct = Math.hypot(tgt.x - s.x, tgt.z - s.z);
        if (s.litUntil(tgt) - REVEAL_MIN < s.time + eta + 0.1 && reaches(tgt) && direct / PULSE_SPEED + (REVEAL_TIME - REVEAL_MIN) >= eta + 0.3) s.firePulse();
      }
    }
    return d > 0.05 ? [dx / d, dz / d] : [0, 0];
  }
}
