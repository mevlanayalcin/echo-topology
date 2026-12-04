// Optional end-to-end check in a real headless Chrome (the Node verifier does not need it).
// Plays the page with real key presses and clicks and reads the result off the DOM.
//
// Needs Node 20+, Chrome and playwright-core:
//   PLAYWRIGHT=/path/to/node_modules CHROME=/usr/bin/google-chrome node tools/browser-check.mjs [screenshot-dir]
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const shotDir = process.argv[2] || null;
const require = createRequire(join(process.env.PLAYWRIGHT || root, 'x.js'));
const { chromium } = require('playwright-core');

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript' };
const server = http.createServer(async (req, res) => {
  try {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
    const body = await readFile(join(root, path === '/' || path === '\\' ? 'index.html' : path));
    res.writeHead(200, { 'content-type': MIME[extname(path)] || 'text/html' }); res.end(body);
  } catch { res.writeHead(404); res.end('not found'); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch({
  executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
});

const text = (page, id) => page.evaluate(i => document.getElementById(i).textContent, id);
const visible = (page, id) => page.evaluate(i => !document.getElementById(i).classList.contains('hidden'), id);
const shot = async (page, name) => { if (shotDir) await page.screenshot({ path: join(shotDir, `echo-${name}.png`) }); };
async function open(opts = {}, query = '') {
  const ctx = await browser.newContext({ viewport: { width: 960, height: 540 }, deviceScaleFactor: 1, ...opts });
  const page = await ctx.newPage();
  const errors = [], failed = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('response', r => { if (r.status() >= 400) failed.push(`${r.status()} ${r.url()}`); });
  // test-only instrumentation: count Web Audio suspend/resume calls
  await page.addInitScript(() => {
    window.__ac = { suspend: 0, resume: 0 };
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) { const s = AC.prototype.suspend, r = AC.prototype.resume; AC.prototype.suspend = function () { window.__ac.suspend++; return s.call(this); }; AC.prototype.resume = function () { window.__ac.resume++; return r.call(this); }; }
  });
  await page.goto(url + query, { waitUntil: 'load' });
  return { ctx, page, errors, failed };
}

// ---- 1. page hygiene, input detection ----
{
  const { ctx, page, errors, failed } = await open();
  await page.waitForTimeout(800);
  assert.equal(await page.evaluate(() => typeof window.__echo), 'undefined', 'debug hook is exposed');
  assert.ok(await page.evaluate(() => !!document.querySelector('link[rel="icon"][href^="data:image/svg+xml"]')), 'favicon missing');
  assert.equal(await page.evaluate(() => document.body.classList.contains('touch')), false, 'desktop must not be treated as touch');
  await shot(page, 'menu');
  // narrow desktop window: still keyboard prompts
  await page.setViewportSize({ width: 600, height: 800 });
  await page.click('#btn-play'); await page.waitForTimeout(600);
  assert.equal(await page.evaluate(() => document.body.classList.contains('touch')), false);
  assert.notEqual(await page.evaluate(() => getComputedStyle(document.querySelector('.hint')).display), 'none', 'keyboard prompts hidden in a narrow desktop window');
  assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('touch-ui')).display), 'none');
  assert.deepEqual(errors, []); assert.deepEqual(failed, []);
  await ctx.close();
  // a touch-first device gets the touch controls
  const t = await open({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });
  await t.page.tap('#btn-play'); await t.page.waitForTimeout(600);
  assert.equal(await t.page.evaluate(() => document.body.classList.contains('touch')), true);
  assert.equal(await t.page.evaluate(() => getComputedStyle(document.getElementById('touch-ui')).display), 'block');
  await shot(t.page, 'touch');
  assert.deepEqual(t.errors, []);
  await t.ctx.close();
  console.log('page: no console errors, no failed requests, no debug hook, inline favicon | desktop and 600px window keep keyboard prompts, coarse-pointer device gets touch controls');
}

// ---- 2. pulses, overload, refocus click, hidden tab ----
{
  const { ctx, page, errors } = await open({ viewport: { width: 480, height: 270 } }, '?seed=2A');
  // Software rendering is slow, so wait in game time (read off the HUD clock), not wall time.
  const gameTime = async () => { const [m, s] = (await text(page, 'time-val')).split(':'); return +m * 60 + +s; };
  const waitGame = async sec => { const until = (await gameTime()) + sec; while ((await gameTime()) < until) await page.waitForTimeout(40); };
  await page.click('#btn-play'); await waitGame(0.5);
  assert.equal(await text(page, 'res-val'), '0 / 4');
  assert.match(await text(page, 'act-val'), /^Chamber I · Cloister · 0\/15$/);
  assert.equal(await text(page, 'pulse-val'), '0');
  await page.keyboard.press('Space'); await waitGame(0.2);
  assert.equal(await text(page, 'pulse-val'), '1');
  const before = parseInt(await text(page, 'int-val'), 10);
  // refocus: a click right after the window regains focus must not pulse; a later click does
  await waitGame(1.5);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.mouse.click(240, 110); await page.waitForTimeout(150);
  assert.equal(await text(page, 'pulse-val'), '1', 'the refocus click cost a pulse');
  await page.waitForTimeout(450);
  await page.mouse.click(240, 110); await waitGame(0.2);
  assert.equal(await text(page, 'pulse-val'), '2', 'a normal canvas click should pulse');
  // hammer Space as fast as the cooldown allows: overload dissonance tears integrity
  await waitGame(2.5);
  for (let k = 0; k < 4; k++) { await page.keyboard.press('Space'); await waitGame(0.42); }
  const after = parseInt(await text(page, 'int-val'), 10);
  assert.ok(after <= before - 20, `spamming Space should tear integrity (${before}% -> ${after}%)`);
  assert.match(await text(page, 'whisper'), /Overload dissonance/i);
  await shot(page, 'overload');
  // hidden tab: pause and suspend audio
  const ac0 = await page.evaluate(() => window.__ac.suspend);
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
  await page.waitForTimeout(200);
  assert.equal(await visible(page, 'pause'), true, 'hiding the tab should pause the run');
  assert.ok(await page.evaluate(() => window.__ac.suspend) > ac0, 'Web Audio was not suspended when the tab was hidden');
  const tHidden = await text(page, 'time-val'); await page.waitForTimeout(700);
  assert.equal(await text(page, 'time-val'), tHidden, 'the clock ran while hidden');
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', { value: false, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
  const r0 = await page.evaluate(() => window.__ac.resume);
  await page.click('#btn-resume'); await page.waitForTimeout(300);
  assert.equal(await visible(page, 'pause'), false);
  assert.ok(await page.evaluate(() => window.__ac.resume) > r0, 'Web Audio was not resumed');
  assert.deepEqual(errors, []);
  await ctx.close();
  console.log(`play: Space pulses | refocus click ignored, next click pulses | Space spam ${before}% -> ${after}% with "Overload dissonance" | hidden tab pauses the run and suspends Web Audio`);
}

// ---- 3. idle: the run is lost to silence ----
{
  const { ctx, page, errors } = await open({ viewport: { width: 640, height: 360 } });
  await page.click('#btn-play');
  const t0 = Date.now();
  await page.waitForFunction(() => !document.getElementById('failed').classList.contains('hidden'), null, { timeout: 240000 });
  assert.equal(await page.evaluate(() => document.querySelector('#failed h2').textContent), 'RESONANCE DISSOLVED');
  assert.equal(await text(page, 'fail-kicker'), 'Silence drift');
  assert.equal(await text(page, 'f-res'), '0 / 15');
  assert.equal(await text(page, 'btn-retry'), 'Retry');
  const failedAt = await text(page, 'f-time');
  await shot(page, 'failed');
  await page.click('#btn-retry'); await page.waitForTimeout(500);
  assert.equal(await visible(page, 'failed'), false);
  assert.ok(parseInt(await text(page, 'int-val'), 10) >= 96, 'Retry should start with full integrity');
  assert.equal(await text(page, 'pulse-val'), '0');
  assert.deepEqual(errors, []);
  await ctx.close();
  console.log(`idle: RESONANCE DISSOLVED (Silence drift) at ${failedAt} game time, 0/15 awakened, Retry starts a fresh run (${((Date.now() - t0) / 1000).toFixed(0)} s wall)`);
}

// ---- 4. the built-in autopilot plays the whole campaign in the page ----
{
  const { ctx, page, errors } = await open({ viewport: { width: 800, height: 450 } }, '?demo=1&seed=1F3D');
  const seen = new Set();
  const t0 = Date.now();
  while (!(await visible(page, 'results'))) {
    assert.ok(Date.now() - t0 < 420000, 'demo did not finish');
    assert.equal(await visible(page, 'failed'), false, 'the autopilot failed');
    const act = await text(page, 'act-val'), m = act.match(/Chamber (I+) · (\w+)/);
    if (m && !seen.has(m[2])) { seen.add(m[2]); await page.waitForTimeout(2600); await shot(page, m[2].toLowerCase()); }
    await page.waitForTimeout(400);
  }
  assert.deepEqual([...seen], ['Cloister', 'Nave', 'Vault']);
  assert.equal(await text(page, 'res-kicker'), 'Autonomous exploration complete');
  const rank = await text(page, 'r-rank'), pulses = await text(page, 'r-pulses'), time = await text(page, 'r-time');
  assert.ok(['S', 'A'].includes(rank), `autopilot rank ${rank}`);
  assert.match(await text(page, 'r-detail'), /Cloister \d+\/\d+ · Nave \d+\/\d+ · Vault \d+\/\d+/);
  await shot(page, 'results');
  assert.deepEqual(errors, []);
  await ctx.close();
  console.log(`autopilot in the page: Cloister -> Nave -> Vault cleared, rank ${rank}, pulses/par ${pulses}, ${time} game time (${((Date.now() - t0) / 1000).toFixed(0)} s wall)`);
}

await browser.close();
server.close();
console.log('PASS: browser checks');
