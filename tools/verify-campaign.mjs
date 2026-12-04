// Verifies ECHO TOPOLOGY headless, with the same simulation module the page ships.
//   A. world      - seeded layouts are valid, reachable, different every run; par is computed per run
//   B. rules      - illumination gate, opening wave, overload window, integrity drain and restore
//   C. strategies - zero-pulse walk, idle, pulse spam, honest listener, built-in autopilot
//   D. page       - sync, input, visibility, pixel ratio, favicon, no debug hook
// Run: node tools/verify-campaign.mjs [seeds]
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  EchoSim, Autopilot, Navigator, CHAMBERS, TOTAL_RESONATORS, INTEGRITY, BOUND, AWAKEN_R, REVEAL_MIN, REVEAL_TIME, PULSE_CD, CRUISE,
  TRANSIT_TIME, SHIFT_TIME, buildColliders, layoutChamber, planChamber, mulberry32,
} from '../echo-core.js';

const N = Math.max(8, +(process.argv[2] || 40));
const DT = 1 / 60;
const t0 = performance.now();
const section = t => console.log(`\n=== ${t} ===`);
const seedOf = k => (Math.imul(k + 1, 2654435761) ^ 0x5bd1e995) >>> 0;
const stats = a => { const s = a.slice().sort((x, y) => x - y); return { min: s[0], med: s[Math.floor(s.length / 2)], max: s[s.length - 1] }; };
const fmt = (st, d = 1) => `${st.med.toFixed(d)} (${st.min.toFixed(d)}-${st.max.toFixed(d)})`;

// ---------------------------------------------------------------------------
// A. World
// ---------------------------------------------------------------------------
section('A. WORLD');
assert.deepEqual(CHAMBERS.map(c => `${c.numeral} ${c.name} ${c.count}`), ['I Cloister 4', 'II Nave 5', 'III Vault 6']);
assert.equal(TOTAL_RESONATORS, 15);
{
  const W = Math.max(N * 4, 160);
  const signatures = new Set(), zoneSets = CHAMBERS.map(() => new Set()), zoneUse = CHAMBERS.map(() => new Set());
  const pars = CHAMBERS.map(() => []), planMs = CHAMBERS.map(() => 0);
  let minSep = Infinity, minClear = Infinity, minSpawn = Infinity;
  const worlds = CHAMBERS.map(ch => {
    const closed = buildColliders(ch, 0), open = ch.shiftAngle ? buildColliders(ch, ch.shiftAngle) : closed;
    const navC = new Navigator(closed), navO = new Navigator(open);
    return { closed, open, navC, navO, runC: navC.from(ch.spawn.x, ch.spawn.z), runO: navO.from(ch.spawn.x, ch.spawn.z) };
  });
  for (let k = 0; k < W; k++) {
    const seed = seedOf(k); let sig = '';
    CHAMBERS.forEach((ch, ci) => {
      const lay = layoutChamber(ci, seed), w = worlds[ci];
      assert.deepEqual(layoutChamber(ci, seed), lay, 'layout is not deterministic for a seed');
      assert.equal(lay.length, ch.count);
      lay.forEach((r, i) => {
        assert.ok(Math.hypot(r.x, r.z) <= BOUND - 1.5, 'resonator outside the walkable floor');
        for (const c of w.closed.concat(w.open)) minClear = Math.min(minClear, Math.hypot(c.x - r.x, c.z - r.z) - c.r);
        minSpawn = Math.min(minSpawn, Math.hypot(r.x - ch.spawn.x, r.z - ch.spawn.z));
        for (let j = i + 1; j < lay.length; j++) minSep = Math.min(minSep, Math.hypot(r.x - lay[j].x, r.z - lay[j].z));
        if (r.sealed) {
          assert.equal(w.navC.reachable(w.runC, r.x, r.z), false, 'a sealed resonator is reachable before the topology shift');
          assert.equal(w.navO.reachable(w.runO, r.x, r.z), true, 'a sealed resonator is unreachable after the shift');
        } else assert.equal(w.navC.reachable(w.runC, r.x, r.z), true, 'resonator unreachable');
        zoneUse[ci].add(r.phase + ':' + r.zone);
      });
      zoneSets[ci].add(lay.map(r => r.phase + ':' + r.zone).sort().join(','));
      sig += lay.map(r => `${r.x.toFixed(2)},${r.z.toFixed(2)}`).join(';') + '|';
      if (k < N) {
        const tp = performance.now(), plan = planChamber(ci, lay);
        planMs[ci] = Math.max(planMs[ci], performance.now() - tp);
        assert.ok(plan.min >= ch.phases.length && plan.min <= ch.count, `par minimum ${plan.min} out of range`);
        assert.ok(plan.s > plan.min && plan.a > plan.s);
        pars[ci].push(plan.min);
      }
    });
    signatures.add(sig);
  }
  assert.ok(minClear >= 1.39, `a resonator sits ${minClear.toFixed(2)} from a wall`);
  assert.ok(minSep >= 5, `two resonators are only ${minSep.toFixed(2)} apart`);
  assert.ok(minSpawn >= 7, `a resonator is ${minSpawn.toFixed(2)} from the spawn point`);
  assert.equal(signatures.size, W, 'two seeds produced the same coordinates');
  CHAMBERS.forEach((ch, ci) => {
    const bank = ch.phases.reduce((a, p) => a + p.zones.length, 0);
    assert.equal(zoneUse[ci].size, bank, `${ch.name}: only ${zoneUse[ci].size} of ${bank} bank zones are ever used`);
    assert.ok(new Set(pars[ci]).size >= 2, `${ch.name}: par never changes with the layout`);
  });
  console.table(CHAMBERS.map((ch, ci) => ({
    chamber: `${ch.numeral} ${ch.name}`, resonators: ch.count, bankZones: ch.phases.map(p => p.zones.length).join(' + '),
    distinctZoneDraws: zoneSets[ci].size, minPulsesPlanned: `${Math.min(...pars[ci])}-${Math.max(...pars[ci])}`, slowestPlanMs: +planMs[ci].toFixed(0),
  })));
  console.log(`${W} seeds: ${signatures.size} distinct coordinate sets, all 15 resonators valid and reachable, sealed core closed until the shift`);
  console.log(`closest resonator pair ${minSep.toFixed(1)}, closest to a wall ${minClear.toFixed(1)}, closest to spawn ${minSpawn.toFixed(1)}`);
}

// ---------------------------------------------------------------------------
// B. Rules
// ---------------------------------------------------------------------------
section('B. RULES');
function newSim(seed, demo = false) {
  const log = [];
  const sim = new EchoSim({ hook: (type, d) => log.push({ type, d, at: sim.elapsed }) });
  sim.reset(seed, demo); sim.start();
  return { sim, log };
}
const teleport = (sim, b, dist = 0.5) => { sim.x = b.x + dist; sim.z = b.z; sim.vx = sim.vz = 0; };
{
  // B1. The opening wave is free and lights nothing
  const { sim } = newSim(4242);
  for (let i = 0; i < 240; i++) sim.step(DT);
  assert.ok(sim.resonators.every(b => b.reveal === 0), 'the free opening wave lit a resonator');
  assert.equal(sim.pulses, 0);

  // B2. Standing on a dark resonator does not awaken it; the hint shows once
  const { sim: s2, log } = newSim(4242);
  const [a, b] = s2.resonators;
  teleport(s2, a); for (let i = 0; i < 60; i++) s2.step(DT);
  assert.equal(a.awakened, false, 'a dark resonator was awakened by walking onto it');
  teleport(s2, b); for (let i = 0; i < 60; i++) s2.step(DT);
  teleport(s2, a); for (let i = 0; i < 60; i++) s2.step(DT);
  const hints = log.filter(e => e.type === 'whisper' && /ping to illuminate/i.test(e.d.text));
  assert.equal(hints.length, 1, `"Ping to illuminate" shown ${hints.length} times`);
  assert.equal(s2.awakenedTotal, 0); assert.equal(s2.blindBumps, 2);
  // exactly at the threshold it is still dark; just above it awakens
  assert.equal(REVEAL_MIN, 0.12);
  a.reveal = REVEAL_MIN + DT; s2.step(DT);            // decays to 0.12 before the check
  assert.equal(a.awakened, false, 'reveal <= 0.12 must not awaken');
  a.reveal = REVEAL_MIN + DT + 0.02; s2.step(DT);
  assert.equal(a.awakened, true, 'reveal > 0.12 should awaken');

  // B3. A real pulse lights it, awakening restores integrity and chimes with the voices already awake
  const { sim: s3, log: log3 } = newSim(4242);
  const [c, d] = s3.resonators;
  teleport(s3, c, 1.2); for (let i = 0; i < 300; i++) s3.step(DT);
  const drained = s3.integrity;
  assert.ok(drained < 100 - 9 && c.awakened === false);
  assert.equal(s3.firePulse(), true); for (let i = 0; i < 30; i++) s3.step(DT);
  assert.equal(c.awakened, true, 'a lit resonator within reach was not awakened');
  assert.ok(Math.abs(s3.integrity - Math.min(100, drained + INTEGRITY.restore)) < 1.5, `integrity ${drained.toFixed(1)} -> ${s3.integrity.toFixed(1)}`);
  assert.equal(INTEGRITY.restore, 22);
  teleport(s3, d, 1.2); for (let i = 0; i < 90; i++) s3.step(DT);
  s3.firePulse(); for (let i = 0; i < 30; i++) s3.step(DT);
  const chimes = log3.filter(e => e.type === 'awaken');
  assert.equal(chimes.length, 2); assert.deepEqual(chimes[1].d.chord, [c.freq], 'second awakening should chime with the first voice');
  console.log(`dark resonator: walking onto it awakens nothing, hint shown once; reveal must exceed ${REVEAL_MIN}; awakening restores +${INTEGRITY.restore}% and chimes with earlier voices`);

  // B4. Overload: a pulse inside 0.6 s is dissonant, costs integrity, lights nothing
  const { sim: s4, log: log4 } = newSim(77);
  const e = s4.resonators[0]; teleport(s4, e, 6);
  s4.firePulse(); for (let i = 0; i < Math.round(0.4 / DT); i++) s4.step(DT);
  const i0 = s4.integrity; e.reveal = 0; s4.waves.forEach(w => { w.reveal = false; });
  assert.ok(PULSE_CD < INTEGRITY.overloadWindow);
  assert.equal(s4.firePulse(), true);
  assert.equal(log4.filter(x => x.type === 'overload').length, 1, 'second pulse 0.4 s later should overload');
  assert.ok(Math.abs(i0 - s4.integrity - INTEGRITY.overloadBase) < 0.01);
  assert.match(log4.filter(x => x.type === 'whisper').pop().d.text, /overload dissonance/i);
  for (let i = 0; i < 90; i++) s4.step(DT);
  assert.equal(e.reveal, 0, 'a dissonant pulse lit a resonator');
  // spaced pulses are clean
  const { sim: s5, log: log5 } = newSim(77);
  for (let k = 0; k < 6; k++) { assert.ok(s5.canPulseCleanly()); s5.firePulse(); for (let i = 0; i < Math.round(2.0 / DT); i++) s5.step(DT); }
  assert.equal(log5.filter(x => x.type === 'overload').length, 0, 'pulsing every 2 s must never overload');
  // a steady 1.0 s cadence builds load and overloads without ever entering the 0.6 s window
  const { sim: s6, log: log6 } = newSim(77);
  let firstOverload = 0;
  for (let k = 1; k <= 8 && !firstOverload; k++) { s6.firePulse(); if (log6.some(x => x.type === 'overload')) firstOverload = k; for (let i = 0; i < 60; i++) s6.step(DT); }
  assert.ok(firstOverload >= 3 && firstOverload <= 6, `1.0 s cadence overloaded on pulse ${firstOverload}`);
  console.log(`overload: pulse 0.4 s after another tears ${INTEGRITY.overloadBase}% and lights nothing; 2 s cadence never overloads; 1.0 s cadence overloads on pulse ${firstOverload}`);

  // B5. Silence drift: 45 s standing still, slower while gliding, frozen during cutscenes
  assert.ok(Math.abs(100 / INTEGRITY.idleDrain - 45) < 0.01);
  const { sim: s7 } = newSim(9);
  s7.mode = 'transit'; s7.transitT = 0; const keep = s7.integrity;
  for (let i = 0; i < 60; i++) s7.step(DT);
  assert.equal(s7.integrity, keep, 'integrity drained during a chamber transition');
}

// ---------------------------------------------------------------------------
// C. Strategies, each over N seeded runs
// ---------------------------------------------------------------------------
section(`C. STRATEGIES (${N} seeded runs each)`);
function play(seed, policy, maxT = 300) {
  const texts = new Set(), counts = {};
  const sim = new EchoSim({ hook: (type, d) => { counts[type] = (counts[type] || 0) + 1; if (type === 'whisper') texts.add(d.text); } });
  sim.reset(seed, !!policy.demo); sim.start();
  const st = policy.init ? policy.init(sim) : {};
  let t = 0;
  while (sim.mode !== 'done' && sim.mode !== 'failed' && t < maxT) { const [ax, az] = policy.drive(sim, st) || [0, 0]; sim.step(DT, ax, az); t += DT; }
  return { ...sim.summary(), mode: sim.mode, texts, counts };
}
function follow(sim, st, goal) {
  if (goal !== st.goal || sim.time >= (st.repathAt || 0) || !st.path) {
    st.goal = goal; st.repathAt = sim.time + 1;
    const run = sim.nav.from(sim.x, sim.z), rt = sim.nav.route(run, sim.x, sim.z, goal.x, goal.z);
    st.path = rt ? rt.path : null; st.i = 1; st.len = rt ? rt.length : 0; st.lenAt = sim.time;
  }
  if (!st.path) return [0, 0];
  while (st.i < st.path.length - 1 && Math.hypot(st.path[st.i][0] - sim.x, st.path[st.i][1] - sim.z) < 0.7) st.i++;
  const w = st.path[Math.min(st.i, st.path.length - 1)], dx = w[0] - sim.x, dz = w[1] - sim.z, d = Math.hypot(dx, dz);
  return d > 0.3 ? [dx / d, dz / d] : [0, 0];
}
// Cheater: knows every coordinate and walks the shortest route to each resonator in turn.
function walker(sim, st) {
  if (sim.mode !== 'play') { st.path = null; return [0, 0]; }
  const live = sim.resonators.filter(b => !b.awakened && !b.sealed);
  if (!live.length) return [0, 0];
  st.skip ||= new Set();
  let tgt = live.find(b => !st.skip.has(b.gidx));
  if (!tgt) { st.skip.clear(); tgt = live[0]; }
  // after standing on a resonator that stayed dark, try the next one
  if (Math.hypot(tgt.x - sim.x, tgt.z - sim.z) < 0.9) st.skip.add(tgt.gidx);
  return follow(sim, st, tgt);
}
// Honest player. It never reads a resonator's position until one of its own pulses
// has lit it. Before that it has only what a player hears: a rough bearing and
// distance to the nearest hum (+-24 degrees, +-30 %), refreshed every 1.5 s.
function listener(sim, st) {
  if (sim.mode !== 'play') { st.path = null; st.key = null; return [0, 0]; }
  const key = sim.chamberIdx + ':' + sim.phase;
  if (key !== st.key) Object.assign(st, { key, seen: new Set(), path: null, guess: null, guessAt: 0, wait: 0, lastPulse: sim.time - 1.2 });
  for (const b of sim.resonators) if (b.reveal > 0 && !b.awakened) st.seen.add(b.idx);
  const live = sim.resonators.filter(b => !b.awakened && !b.sealed);
  if (!live.length) return [0, 0];
  const nearest = list => list.reduce((a, b) => (Math.hypot(a.x - sim.x, a.z - sim.z) < Math.hypot(b.x - sim.x, b.z - sim.z) ? a : b));
  const known = live.filter(b => st.seen.has(b.idx));
  const clean = sim.canPulseCleanly() && sim.pulseCd <= 0 && sim.time >= st.wait;
  if (known.length) {
    const tgt = nearest(known), steer = follow(sim, st, tgt);
    // walking to a resonator it has seen: pulse again only if it will be dark on arrival
    const direct = Math.hypot(tgt.x - sim.x, tgt.z - sim.z), eta = Math.max(0, Math.max(direct, st.len - (sim.time - st.lenAt) * CRUISE) - AWAKEN_R) / CRUISE;
    if (tgt.reveal - REVEAL_MIN < eta + 0.4 && direct < 15 && clean && sim.firePulse()) { st.wait = sim.time + direct / 12 + 0.25; st.lastPulse = sim.time; }
    return steer;
  }
  if (!st.guess || sim.time >= st.guessAt) {
    const hum = nearest(live), d = Math.hypot(hum.x - sim.x, hum.z - sim.z);
    const ang = Math.atan2(hum.z - sim.z, hum.x - sim.x) + (st.rng() * 2 - 1) * 0.42, dd = d * (0.7 + st.rng() * 0.6);
    st.guess = { x: sim.x + Math.cos(ang) * dd, z: sim.z + Math.sin(ang) * dd, d: dd }; st.guessAt = sim.time + 1.5; st.path = null;
  }
  // exploring by ear: pulse when the hum sounds close, or after a long silence
  const quiet = sim.time - st.lastPulse;
  if (clean && (quiet >= 4.5 || (quiet >= 2.3 && st.guess.d < 16)) && sim.firePulse()) { st.lastPulse = sim.time; st.wait = sim.time + 0.8; }
  return follow(sim, st, st.guess);
}
const spam = every => ({ init: () => ({ next: 0 }), drive: (s, st) => { if (s.time >= st.next && s.firePulse()) st.next = s.time + every; return walker(s, st); } });
const POLICIES = {
  'zero-pulse walk (knows all coordinates)': { init: () => ({}), drive: walker },
  'idle, no input': { drive: () => [0, 0], maxT: 61 },
  'pulse spam every 0.38 s + walk': spam(0.38),
  'pulse spam every 0.65 s + walk': spam(0.65),
  'pulse spam every 1.00 s + walk': spam(1.0),
  'honest listener (hears hum, sees only lit)': { init: s => ({ rng: mulberry32(s.seed ^ 0xABCDEF) }), drive: listener },
  'built-in autopilot (demo)': { demo: true, init: s => ({ ap: new Autopilot(s) }), drive: (s, st) => st.ap.drive() },
};
const results = {};
for (const [name, pol] of Object.entries(POLICIES)) {
  const rs = []; for (let k = 0; k < N; k++) rs.push(play(seedOf(1000 + k), pol, pol.maxT || 300));
  results[name] = rs;
}
const table = Object.entries(results).map(([name, rs]) => {
  const cleared = rs.filter(r => r.mode === 'done'), failed = rs.filter(r => r.mode === 'failed');
  const causes = failed.reduce((a, r) => (a[r.failCause] = (a[r.failCause] || 0) + 1, a), {});
  const ranks = cleared.reduce((a, r) => (a[r.rank] = (a[r.rank] || 0) + 1, a), {});
  return {
    strategy: name, cleared: `${cleared.length}/${N}`, failed: `${failed.length}/${N}`, failCause: Object.entries(causes).map(([k, v]) => `${k} ${v}`).join(', ') || '-',
    awakened: `${stats(rs.map(r => r.awakened)).med} (max ${stats(rs.map(r => r.awakened)).max})`, seconds: fmt(stats(rs.map(r => r.time))),
    pulses: fmt(stats(rs.map(r => r.pulses)), 0), ranks: Object.entries(ranks).map(([k, v]) => `${k} ${v}`).join(', ') || '-',
  };
});
console.table(table);

// (1) zero-pulse walk: awakens nothing and loses
{
  const rs = results['zero-pulse walk (knows all coordinates)'];
  assert.ok(rs.every(r => r.pulses === 0 && r.awakened === 0), 'a zero-pulse walk awakened a resonator');
  assert.ok(rs.every(r => r.mode === 'failed' && r.failCause === 'silence'), 'a zero-pulse walk did not fail');
  assert.ok(rs.every(r => r.blindBumps >= 4 && [...r.texts].some(t => /ping to illuminate/i.test(t))), 'the walker should have stood on dark resonators');
  console.log(`(1) zero-pulse walk: ${rs.length}/${N} FAIL (silence) after ${fmt(stats(rs.map(r => r.time)))} s, resonators awakened ${Math.max(...rs.map(r => r.awakened))}, stood on a dark resonator ${stats(rs.map(r => r.blindBumps)).med} times per run`);
}
// (2) idle: loses at 45 s
{
  const rs = results['idle, no input'];
  assert.ok(rs.every(r => r.mode === 'failed' && r.failCause === 'silence' && Math.abs(r.time - 45) < 0.2), 'idling should fail at 45 s');
  console.log(`(2) 60 s idle: ${rs.length}/${N} FAIL (silence) at ${stats(rs.map(r => r.time)).med.toFixed(1)} s`);
}
// (3) spam: loses to overload
for (const every of ['0.38', '0.65', '1.00']) {
  const rs = results[`pulse spam every ${every} s + walk`];
  assert.ok(rs.every(r => r.mode === 'failed'), `spam every ${every} s cleared a run`);
  assert.ok(rs.every(r => r.failCause === 'overload'), `spam every ${every} s should die of overload`);
  assert.ok(rs.every(r => r.awakened < TOTAL_RESONATORS));
  console.log(`(3) spam every ${every} s: ${rs.length}/${N} FAIL (overload dissonance) after ${fmt(stats(rs.map(r => r.time)))} s, ${stats(rs.map(r => r.overloads)).med} overloads, most resonators awakened ${Math.max(...rs.map(r => r.awakened))}/15`);
}
// (4) purposeful play clears all three chambers with S or A
for (const name of ['honest listener (hears hum, sees only lit)', 'built-in autopilot (demo)']) {
  const rs = results[name];
  assert.ok(rs.every(r => r.mode === 'done' && r.awakened === 15 && r.chamber === 2), `${name}: a run was not cleared`);
  assert.ok(rs.every(r => r.rank === 'S' || r.rank === 'A'), `${name}: a run ranked below A`);
  assert.ok(rs.every(r => r.overloads === 0), `${name}: overloaded`);
  assert.ok(rs.every(r => r.pulses >= r.parMin), 'a run beat the planned minimum, so the plan is not a minimum');
  const ranks = rs.reduce((a, r) => (a[r.rank] = (a[r.rank] || 0) + 1, a), {});
  console.log(`(4) ${name}: ${rs.length}/${N} clear all 3 chambers, ranks ${Object.entries(ranks).map(([k, v]) => `${k} x${v}`).join(', ')}, ${fmt(stats(rs.map(r => r.time)))} s, pulses ${fmt(stats(rs.map(r => r.pulses)), 0)} vs planned minimum ${fmt(stats(rs.map(r => r.parMin)), 0)} / S par ${fmt(stats(rs.map(r => r.parS)), 0)} / A par ${fmt(stats(rs.map(r => r.parA)), 0)}, lowest integrity ${Math.min(...rs.map(r => r.minIntegrity)).toFixed(0)}%`);
}
{
  const auto = results['built-in autopilot (demo)'], sCount = auto.filter(r => r.rank === 'S').length;
  assert.ok(sCount >= N * 0.8, `the autopilot reached S in only ${sCount}/${N} runs`);
  const cut = TRANSIT_TIME * 2 + SHIFT_TIME;
  console.log(`campaign length: ${cut.toFixed(1)} s of transitions and the topology shift are included in every time above`);
}

// ---------------------------------------------------------------------------
// D. Page
// ---------------------------------------------------------------------------
section('D. PAGE');
const html = readFileSync(fileURLToPath(new URL('../index.html', import.meta.url)), 'utf8');
const core = readFileSync(fileURLToPath(new URL('../echo-core.js', import.meta.url)), 'utf8');
assert.ok(!/__echo/.test(html), 'debug hook still present');
assert.ok(/const ECHO_SYNC = 1\.0;/.test(html) && /d\.delay \* ECHO_SYNC/.test(html) && !/delay \* 1\.6/.test(html + core), 'echo ping is not locked to the visual echo');
assert.ok(/const IS_TOUCH = window\.matchMedia\('\(pointer: coarse\)'\)\.matches;/.test(html), 'IS_TOUCH must come from (pointer: coarse) only');
assert.ok(!/ontouchstart|innerWidth <= 700/.test(html));
assert.ok(/performance\.now\(\) - focusAt < 350/.test(html) && /document\.hasFocus\(\)/.test(html), 'refocus click guard missing');
assert.ok(/addEventListener\('visibilitychange'/.test(html) && /audio\.suspend\(\)/.test(html), 'visibilitychange pause missing');
assert.ok(/renderer\.setPixelRatio\(Math\.min\(DEVICE_DPR, 1\.5\)\)/.test(html), 'pixel ratio cap missing');
assert.ok(/uAmbientCap/.test(html) && /QUALITY\[tier\]\.ambient/.test(html), 'adaptive wave cap missing');
assert.ok(/<link rel="icon"[^>]+data:image\/svg\+xml/.test(html), 'inline SVG favicon missing');
assert.ok(!/'Inter'/.test(html), "font stack still names 'Inter', which is never loaded");
assert.ok(!/Math\.random/.test(core), 'the simulation must be deterministic for a seed');
assert.ok(/from '\.\/echo-core\.js'/.test(html));
console.log('echo ping delay x1.0, pointer-coarse touch detection, refocus click guard, visibilitychange pause + audio suspend, DPR cap 1.5 with adaptive wave cap, inline favicon, no debug hook');

console.log(`\nPASS: all ECHO TOPOLOGY checks in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
