/* Intake graph — WebGL2 flight.

   Everything is a pure function of one scalar T in [0,1]: the camera, which motes exist, how
   bright they burn, and the score. Nothing is simulated. Positions and the camera path are
   baked offline by scripts/build_graph.py, so scrubbing backwards is exact and a deep link to
   a year reproduces the frame precisely.

   Layers, back to front (see the spec's "Depth layers"):
     1-3  backdrop.js   sky, deep nebulosity, drifting medium. never empty, and the fixed sky
                        is what gives the flight something to measure motion against
     4    field.js      the data: motes and filaments, in static GPU buffers
     -    post.js       one coherent bloom over the whole scene
     -    labels.js     2D overlay, so type stays crisp */

import { createCamera } from './camera.js';
import { createField } from './field.js';
import { createPost } from './post.js';
import { createLabels } from './labels.js';
import { createBoot } from './boot.js';
import { createInstruments } from './instruments.js';
import { v3, program, buffer, attrib } from './glx.js';

const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;
/* S18. Seal the cabin before the first paint — but only for the readers who get a
   boot at all. A deep link, reduced motion, or no-JS crawler must never meet a shade:
   for them the markup default (no class) is already the open sky. */
const S18_DEEP = (() => { const d = parseInt(location.hash.slice(1), 10);
  return d >= 2010 && d <= 2026 ? d : null; })();
if (S18_DEEP == null && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
  document.body.classList.add('sealed');
}
/* bank_pp 3.91deg >= 2.0: the ladder earns its tilt (S18 measurements log). */
const INST_LADDER = true;
const el = id => document.getElementById(id);
const smooth01 = x => { const t = x < 0 ? 0 : x > 1 ? 1 : x; return t * t * (3 - 2 * t); };

const cv = el('c');
const cv2 = el('l');
let gl, G, cam, field, post, labels, backdrop = null, inst = null;

let W = 1, H = 1, DPR = 1, dprCap = 1.75;
let T = 0, ended = false, failed = false, veil = 0;
let started = false, deepYear = null, score = null, boot = null;
let pacing = [], yearNew = {}, totalMotes = 1;
let galYearNew = null, giClimate = -1, giEnergy = -1;
const galGainArr = new Float32Array(10);
let namedMotes = [];
let pointer = null, lookNX = 0, lookNY = 0;

/* ONE SENTENCE, TWO ARRIVALS.

   It used to be a single string with a comma in it, condensing and dissolving once. Split,
   it becomes the shape of the whole piece: the page OPENS by becoming a sentence and ENDS
   by signing it, and the fifteen years happen in between.

   Line A carries no full stop, because it is not finished. Line B is the only full stop on
   screen until the provenance line, and it lands on the Grounding chord. */
const CAP_A = 'A fifteen year record of what I paid attention to';
const CAP_B = 'still being written.';
const CAPTION = CAP_A;
/* capMix runs 0 -> 1 -> hold -> 0. It used to be BORN at 1, so the sentence was simply
   there and only its dissolution was ever animated: the piece's title moment, a sentence
   condensing out of the dust, has never once been on screen. capPhase names which half of
   the arc we are in so the two are not confused again. */
let capMix = 0, capPhase = 'cold', capHold = 0;
const CAP_IN_S = 1.6, CAP_HOLD_S = 2.2, CAP_OUT_S = 1.9;

/* ---------------------------------------------------------------- THE COLD OPEN

   The weakest six seconds of this piece used to be its first six. 2010 to 2015 holds three
   percent of the record, so the flight opened on a nearly empty field drifting, which reads
   as a page that has not finished loading.

   The fix is not to add anything. It is to make the emptiness the SUBJECT: true black with
   the grain already running, then one diamond catches, then the sentence condenses out of
   the dust around it, then the fall begins.

   NO TITLE UNDER IT, and that was a decision made twice. The first version set the earliest
   book's name and year beneath the diamond, and the earliest book in this record is a
   childhood read that is also mis-tagged in the source data: it undercut the register in
   the first two seconds and it was not even accurate. The second version tried better
   titles and every one of them had the same problem in a smaller way, which is the tell.
   A title here is the page explaining its own opening shot, and the reader has not been
   given anything to attach it to yet. The titles arrive later, in their hundreds, once
   somebody has been somewhere. What the open needs is one point of light and the patience
   to hold on it.

   The hero mote is still chosen by the bake, because SOMETHING has to catch first and it
   should be the first thing in the record rather than whatever the array happened to
   order first. */
const COLD = [
  ['black', 0.6],     // grain running, nothing else. Long enough to be a decision.
  ['strike', 1.4],    // the hero's own ignition envelope, alone in frame
  ['hold', 1.1],      // and it is allowed to just burn there
];
let coldT = 0, heroIdx = -1, coldStage = 'black', coldLocal = 0;
/* The hero's own ignition phase. Zero through the black, its full envelope across the
   strike, and pinned at 1 for the rest of the open so the diamond STAYS lit under its own
   title. After the open it is released to the record's clock like everything else. */
/* The open is an exposure decision, not a fade.

   "True black with the grain running" is not achieved by hiding the backdrop, it is
   achieved by stopping down: the medium is still there, it is simply below the floor, and
   the one object bright enough to register is the diamond. Then the aperture opens and the
   world it was in all along arrives with the sentence.

   This does not break the one-exposure-change rule the grade lives under. That rule is
   about the FLIGHT, which has not started: T is still 0 and stays 0 until the open is over.
   The camera is allowed to arrive already having made a decision. */
function coldExposure() {
  if (capPhase !== 'cold') return 1;
  if (coldStage === 'black') return 0.05;
  if (coldStage === 'strike') return 0.05 + 0.42 * smooth01(coldLocal);
  return 0.47 + 0.53 * smooth01(coldLocal);   // opens onto the world as the sentence starts
}
function heroPhase() {
  if (capPhase !== 'cold') return 0;
  if (coldStage === 'black') return 0;
  if (coldStage === 'strike') return coldLocal;
  return 1;
}


/* THE duration constant lives in the bake and is read from it. It existed in two files at
   two values, which is how a 46-second path gets its angular budget quoted at 40 seconds. */
let AUTOPLAY_S = 46;

/* Galaxy names cross in on a baked year, not on a live count crossing 34. Same threshold,
   same moment, but continuous — see the header of labels.js. */
let nameEnterYear = null;
const nameOnArr = new Float32Array(10);
let lastFov = 0, lastPortrait = false;   // what the last drawn frame actually used
let lastGrade = null;                    // and what the grade actually asked for
let lastViewProj = null;                 // the matrix the last drawn frame projected with

init();

async function init() {
  /* Two candidates, in this order, and the order is the point. `./data/` is the shipped
     layout that pack_dist.py builds and Astro drops in; `../data/` is the repo layout the
     prototype folder has during development. Production is tried FIRST so that the thing
     being measured by every instrument is the thing that ships. */
  try {
    let res = await fetch('./data/graph.json');
    if (!res.ok) res = await fetch('../data/graph.json');
    if (!res.ok) throw new Error(`graph.json ${res.status}`);
    G = await res.json();
  } catch (e) { return fail(e, 'The field could not load. Reload the page, or try again shortly.'); }

  gl = cv.getContext('webgl2', {
    alpha: false, antialias: false, depth: false,
    powerPreference: 'high-performance', preserveDrawingBuffer: false,
  });
  if (!gl) return fail(new Error('no webgl2'), 'This page needs WebGL2, which this browser has turned off or does not support.');

  if (!G.meta.campath) synthPath();

  try {
    // the centroid of the ten galaxies, weighted by mass: where the camera leans when its
    // own heading points at nothing
    let fx = 0, fy = 0, fz = 0, fw = 0;
    for (const g of G.galaxies) {
      const p = g.p || [g.x, g.y, 0], w = Math.sqrt(g.n || 1);
      fx += p[0] * w; fy += p[1] * w; fz += p[2] * w; fw += w;
    }
    cam = createCamera(G.meta, [fx / fw, fy / fw, fz / fw]);
    field = createField(gl, G);
    post = createPost(gl);
    labels = createLabels(cv2);
    inst = createInstruments(document.getElementById('inst'));
  } catch (e) { return fail(e, 'The renderer could not start on this device.'); }

  // optional: the backdrop is atmosphere, and the page is still legible without it
  try {
    const mod = await import('./backdrop.js');
    /* The medium is turned up well past its default. The data is genuinely thin before 2017
       (13% of all objects), so early in the flight there is very little real material in
       frame, and at default density the opening read as a bare starfield. The fix is the
       medium rather than the data: invented atmosphere may fill the frame, invented data may
       not. Grains are one point each, so the cost of this is small and measured below. */
    backdrop = mod.createBackdrop(gl, {
      seed: G.meta.seed || 1,
      extent: G.meta.extent,
      dpr: DPR,
      dustCount: 34000,
      gasCount: 620,
      hazeCount: 260,
    });
  } catch (e) { console.warn('backdrop unavailable, running without atmosphere', e); }

  const depth = G.meta.depth || (G.meta.extent || 470) * 1.25;
  namedMotes = G.motes.filter(m => m.n).map(m => ({
    n: m.n, p: m.p || [m.x, m.yy, ((m.z ?? 0.5) - 0.5) * depth], y: m.y,
  }));
  for (const g of G.galaxies) if (!g.p) g.p = [g.x, g.y, ((g.gz ?? 0.5) - 0.5) * depth];

  for (let y = G.meta.y0; y <= G.meta.y1; y++) yearNew[y] = 0;
  for (const m of G.motes) if (yearNew[m.y] != null) yearNew[m.y]++;
  totalMotes = G.motes.length;

  /* S18 §5b. Per-galaxy, per-year arrivals — the real numbers the climate/energy act
     is driven by. Same source as the HUD counters; nothing invented.
     m.g is an ARRAY (a mote can carry more than one thread/domain, e.g. [4, 0]), not a
     scalar. agg()'s pre-existing heat/halo system only counts m.g[0] (a mote's PRIMARY
     galaxy) because that system needs each mote counted exactly once across all ten
     galaxies. This table counts ANY membership instead -- a mote counts toward every
     galaxy it threads through -- because that is the convention the spec's cited
     figures were measured with: primary-only counting gives 276 new / 155 people for
     climate+energy in 2024, but any-membership gives exactly 372 / 233, matching
     spec §5b's council-verified numbers to the mote. Verified against data/graph.json
     directly (S18 measurements log) before writing this loop, not assumed. */
  galYearNew = G.galaxies.map(() => ({}));
  for (const m of G.motes) {
    if (m.y == null) continue;
    for (const gi of (m.g || [])) {
      if (!galYearNew[gi]) continue;
      galYearNew[gi][m.y] = (galYearNew[gi][m.y] || 0) + 1;
    }
  }
  giClimate = G.galaxies.findIndex(g => g.name === 'Climate tech');
  giEnergy = G.galaxies.findIndex(g => g.name === 'Energy');

  AUTOPLAY_S = G.meta.autoplaySeconds || AUTOPLAY_S;

  /* The hero is located ONCE, by matching the bake's emitted title and year against the
     mote array. Located rather than baked as an index because the index is a property of
     the VBO build order, and a renderer that hard-codes another file's array offset is a
     renderer that breaks silently the day somebody sorts the motes. */
  if (G.meta.hero) {
    heroIdx = G.motes.findIndex(m => m.n === G.meta.hero.title && m.y === G.meta.hero.year);
  }

  youAnchor = youAnchorFrom(G);
  labInit();
  buildPacing();
  buildTmap();
  buildSlamWindow();
  buildNameThresholds();
  buildAxis();
  let storedSound = false;
  try { storedSound = localStorage.getItem('ofd.sound') === 'on'; } catch {}
  boot = createBoot({
    kiosk: KIOSK, reduced: REDUCED,
    counts: hudCounts(),        // step 4 defines this
    onLaunch: onBootLaunch,     // step 5 defines this
    initialSound: storedSound,  // S18 task 9: a returning muter is never re-defaulted
  });
  window.__boot = () => boot.probe();
  resize();
  addEventListener('resize', resize);
  wireInput();

  window.__setT = t => {
    begin(); retireAttract(); skipCaption();
    T = Math.max(0, Math.min(1, t));
    goToT(T);
    ended = T >= 0.999;
  };

  /* __still(T, clock) — one frame, pinned.

     Every offline instrument and every shipped image goes through here, and it is the only
     way any of them is allowed to see the page. It draws exactly one frame at a given T with
     the entire presence layer frozen: grain phase pinned to the passed clock, no pointer
     look-around, breathing evaluated from T. That is what makes an og render, a deep link
     and a golden frame the SAME image, and it is what lets Commandment 7 be asserted rather
     than asserted about. Returns after the draw has been issued, so a caller that awaits a
     rAF afterwards is looking at exactly this T and nothing else. */
  window.__still = (t, clock = 0) => {
    begin();
    /* PARK the loop first. Drawing one pinned frame while the animation loop is still
       running just means the loop overwrites it on the very next vsync, and what the
       instrument screenshots is a frame at the wall clock: two calls to __still with
       identical arguments then differ by about 2.7 display units, which is exactly what
       they did until this line existed. A still is not a frame you draw, it is a frame
       nothing is allowed to draw over. */
    /* ORDER MATTERS, and getting it wrong cost every still on the page.

       retireAttract() hands the page back to its own clock, which is right for a finger and
       catastrophic here: called AFTER stillMode is set, it clears the flag that __still just
       set, so __still un-parked itself and every og image, golden and deep link rendered
       whatever the loop drew next. Retire first, THEN park. */
    retireAttract(); skipCaption(); boot?.pin();
    /* PIN THE CHROME, not just the field.
       __still promises that two identical calls produce an identical frame, and since the
       chrome moved inside the sticky stage it is IN that frame. Two things about it were
       not pure functions of T. The instrument panels fade in on transitions delayed 0.5 to
       1 second, so whether one had started depended on how fast the page booted; and
       body.opened is written by the render loop, which __still parks, so it was set or not
       depending on whether a frame landed first. Under load that made 16 of 18 og cards
       differ between two renders of the same T.
       skipCaption() above has just declared the opening over, so opened is the honest
       pinned value, and body.still freezes the transitions at their settled state. */
    markOpened();
    document.body.classList.add('still');
    stillMode = true;
    T = Math.max(0, Math.min(1, t));
    /* Commandment 7: a still carries NO presence layer. Not the veil, not a hover, not a
       pull, not the idle rota. Everything a reader's hand had done to this page is undone
       for the one frame an instrument or a shipped image is looking at.
       Presence may contain at most one second-person object; it is pinned to null in stills
       like everything else here. */
    veil = 0; spine = null; traceGal = -1; nightTitle = null;
    /* The second person leaves the frame AND the readout. It is presence, so it is absent
       from every og card, every golden and every deep link, exactly like the idle rota. */
    youMote = null;
    el('youline')?.classList.remove('on');
    filWant.fill(1); filBright.fill(1);
    ended = T >= 0.999;
    draw(clock, 0, { clock });
    return { T, year: tToYear(T) };
  };
  /* Hand the page back to its own clock. Instruments that need to watch live behaviour
     (frame pacing, the attract writer, input handling) call this. */
  window.__live = () => {
    stillMode = false;
    document.body.classList.remove('still');
    last = performance.now();
  };
  /* Instrument hook: what the Spine Pull is currently showing, so the gesture can be
     asserted on its CONTENT rather than on a screenshot looking about right. */
  /* Instrument hook: which cloud is being traced and what the readouts say. */
  /* Instrument hook: fast-forward the idle clock. The rota's cadences are 7, 20 and 45
     seconds, and an instrument that had to wait 45 real seconds for the demonstration
     would never be run, which is how untested code gets shipped. */
  window.__idle = secs => { restSince = performance.now() / 1000 - secs; };
  window.__cap = () => capPhase;
  /* __filzero(on) -- draw the frame with the filament web extinguished.

     A DEBUG-ONLY WRITER, and the licence needs stating because everything else that touches
     what is on screen is either f(T) or the presence layer. This is neither: it is an
     instrument's hand on the picture, and it exists so tools/probe_web.py can measure the
     web by DIFFERENCE. There is no other way to get the number. The web is a few thousand
     bone pixels blended additively into a field of ten thousand motes, so no threshold on
     an absolute frame can separate "the threads are faint" from "the year is dark"; two
     frames that differ in exactly one term can.

     It has to sit on this line rather than on the filBright array, because __still passes
     filBright as null and field.draw then fills the uniform with ones -- so zeroing the
     array would be silently ignored in exactly the mode every instrument uses.

     Nothing in a shipped interaction path can reach it: it is only ever called by name, it
     is not wired to any event, and it is pinned to false by nothing because it starts
     false and only an explicit call moves it. Probes are expected to call __filzero(0)
     when they are done. */
  window.__filzero = on => { filZero = !!on; };
  /* The re-trace gain, same debug-writer licence as __filzero and for the same reason:
     a term this small can only be measured by difference. */
  window.__retrace = g => { retraceGain = Math.max(0, Math.min(1, +g || 0)); };
  window.__score = () => (score && score.probe ? score.probe() : null);
  window.__night = () => ({ title: nightTitle && nightTitle.a > 0.01 ? nightTitle.n : null,
    demoDone, spine: !!spine });
  /* The second person, for the instruments. Reports whether it exists, how old it is, and
     what the readout says -- so "pinned to null in every still" is a number, not a promise. */
  window.__you = () => ({
    present: !!youMote,
    age: youMote ? +youMote.age.toFixed(2) : null,
    line: (() => { const e = el('youline');
      return e && e.classList.contains('on') ? e.textContent : null; })(),
    anchor: youAnchor ? youAnchor.map(v => Math.round(v)) : null,
  });
  window.__trace = () => ({ galaxy: traceGal >= 0 ? G.galaxies[traceGal].name : null,
    labels: traceLabels.map(l => l.text),
    bright: Array.from(filBright).map(v => +v.toFixed(2)) });
  window.__spine = () => spine && spine.alpha > 0.02
    ? { header: spine.header, items: spine.items.map(i => i.y + '  ' + i.n),
        overflow: spine.overflow, alpha: +spine.alpha.toFixed(2) } : null;
  /* Instrument hook: the Nearfield scalar at the current camera pose, so the score's
     couplings can be measured against the picture rather than described. */
  window.__nf = () => { const n = nearfield(cam.frame(T, cv.width / cv.height, REDUCED).pos);
    return { prox: +n.prox.toFixed(3), dSurf: Math.round(n.dSurf), near: G.galaxies[n.near].name }; };
  window.__setYear = y => window.__setT(yearLanding(y));
  window.__probe = () => ({
    T, year: tToYear(T), motes: field.moteCount, strands: field.lineCount,
    quality, dpr: DPR, frameMs: +frameAvg.toFixed(1), frameJitterMs: +frameVar.toFixed(1),
    camSpeed: +cam.speedAt(T).toFixed(1), backdrop: !!backdrop,
    fov: +(lastFov * 180 / Math.PI).toFixed(2), portrait: lastPortrait,
    museum, veil: +veil.toFixed(3), still: stillMode,
    grade: lastGrade,
    trackPx: TRACK_PX, scrollY: Math.round(scrollY),
  });

  const d = parseInt(location.hash.slice(1), 10);
  if (d >= G.meta.y0 && d <= G.meta.y1) deepYear = d;

  /* Wait for the faces before the sentence is built out of dust.

     buildCaption() rasterises the caption to an offscreen canvas and samples the alpha to
     pick which motes fly where. Run before the webfont resolves, it samples HELVETICA and
     then a thousand points of light spell the sentence in the wrong letterforms — a bug
     that is invisible on a warm cache and disfiguring on a cold one. 1.2s cap, because a
     font server having a bad day must not be able to hold the page hostage. */
  await Promise.race([
    document.fonts.ready,
    new Promise(r => setTimeout(r, 1200)),
  ]);
  buildCaption();

  begin();
  requestAnimationFrame(loop);
}

/* No gate. The page starts itself; the caption is the first beat and autoplay waits for it. */
function begin() {
  if (started) return;
  started = true;
  document.body.classList.add('live');
  if (REDUCED) document.body.classList.add('reduced');
  /* Kiosk hides the exits: a screen in a lobby has nowhere to navigate to, and a link
     nobody can follow is a dead affordance sitting under the signature. */
  if (KIOSK) document.body.classList.add('kiosk');
  if (deepYear != null) {
    boot?.skip();
    /* A deep link arrives already somewhere. It skips the cold open, because the sentence
       condensing out of dust is an OPENING and this reader did not open anything. */
    skipCaption(); museum = 'driven'; T = yearLanding(deepYear); goToT(T);
  } else if (REDUCED) {
    boot?.skip();
    skipCaption(); museum = 'rest'; T = 1; ended = true;
  } else {
    /* S18: the boot IS the opening. The condensing caption (CAP_A) belonged to the
       cold open this replaces; Line B at the reveal is untouched (draw() ~1389). */
    skipCaption();
  }
  loadScore();
}

function fail(e, msg) {
  console.error(e);
  boot?.skip();
  failed = true;
  const err = el('err');
  if (err) { err.style.display = 'block'; err.textContent = msg; }
  document.body.classList.add('failed');
}

/* The score is optional; without it the page is unchanged minus a button. It starts muted
   and only on a click, because audio that begins on its own is a hostile act. */
async function loadScore() {
  try {
    const m = await import('./audio.js');
    score = m.createScore();
    const btn = el('sound');
    btn.addEventListener('click', () => setSound(!(score.isRunning() && !score.isMuted())));
  } catch (e) { console.warn('score unavailable', e); el('sound')?.remove(); }
}

/* S18 task 9. One function every change of audible state goes through, so the boot
   line, the #sound button and localStorage can never read three different answers to
   "is sound on". persist:false is for the launch-click path -- the boot's own sound
   preference was already the thing that decided to call this, so writing it back is a
   no-op at best and a footgun at worst if the two ever disagree. */
function setSound(on, { persist = true } = {}) {
  if (!score) return;
  if (on && !score.isRunning()) score.start();
  score.setMuted(!on);
  if (persist) { try { localStorage.setItem('ofd.sound', on ? 'on' : 'off'); } catch {} }
  syncSoundButton();
}

/* S18. LAUNCH: the canopy opens, the film begins, and the click that did it is the
   one legal WebAudio unlock this page gets. Sound stays opt-in: the context is
   resumed so a later opt-in is instant, but the score starts only if the boot's
   sound line was flipped on (spec §7). */
function onBootLaunch({ gesture, sound }) {
  skipCaption(); markOpened();
  if (gesture && score) {
    if (sound) setSound(true, { persist: false });
    else score.start && primeAudio();
  }
}
/* Resume-only: creates/uwakes the context via the score's own start path but keeps
   it silent. start() ramps from gain 0 and setMuted(true) holds it there. */
function primeAudio() {
  if (!score.isRunning()) { score.start(); score.setMuted(true); }
}
function syncSoundButton() {
  const btn = el('sound'); if (!btn) return;
  const on = score && score.isRunning() && !score.isMuted();
  btn.textContent = on ? 'sound on' : 'sound off';
  btn.setAttribute('aria-pressed', String(on));
}
/* window.__audioState().ctx reports the real gesture-gated unlock state for Task 2's
   `launch` check. audio.js's AudioContext is a private closure var with no exposed
   getter (audio.js stays untouched, per spec §9); score.isRunning() is the honest
   probe -- true only once start() has actually run, which only onBootLaunch's
   gesture branch (or a manual #sound click) ever calls. Kiosk passes gesture:false,
   so onBootLaunch above never calls primeAudio() there either -- 'suspended' stays
   'suspended', reported honestly as 'idle', never claimed as 'running'. */
window.__audioState = () => {
  let ctxState = 'absent';
  try { ctxState = (score && score.isRunning()) ? 'running' : 'idle'; } catch {}
  const claimsOn = el('sound')?.textContent === 'sound on';
  return { ctx: ctxState, claimsOn };
};

/* ---------------------------------------------------------------- fallback path

   Only used if the bake has not emitted meta.campath yet, so the renderer can be exercised
   during development. The shipped path is baked offline and verified there. */
const ROUTE = ['Media & culture', 'Empire & history', 'Geopolitics & security', 'Capital markets',
  'Climate tech', 'Private capital', 'Startups & founders', 'Energy',
  'Talent & organisation', 'AI & deep tech'];
function synthPath() {
  console.warn('graph.json has no meta.campath: synthesising a development path');
  const depth = G.meta.depth || (G.meta.extent || 470) * 1.25;
  const at = name => {
    const g = G.galaxies.find(x => x.name === name) || G.galaxies[0];
    return g.p || [g.x, g.y, ((g.gz ?? 0.5) - 0.5) * depth];
  };
  const pts = ROUTE.map(at);
  const path = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const t = (i / (n - 1)) * 0.88;
    const p = pts[i], nx = pts[Math.min(n - 1, i + 1)];
    const side = i % 2 ? 1 : -1;
    const off = [side * 210, side * 120, 190];
    path.push({
      t, pos: [p[0] + off[0], p[1] + off[1], p[2] + off[2]],
      look: nx, up: [0, 1, 0], fov: 46,
    });
  }
  const c = [0, 0, 0];
  const ext = G.meta.extent || 470;
  path.push({ t: 0.94, pos: [ext * 0.9, ext * 1.5, ext * 2.6], look: c, up: [0, 1, 0], fov: 44 });
  path.push({ t: 1.0, pos: [0, ext * 1.35, ext * 3.5], look: c, up: [0, 1, 0], fov: 42, fovPortrait: 62 });
  G.meta.campath = path;
}

/* ---------------------------------------------------------------- time */

/* The timeline is BAKED. It used to be derived here, and nowhere else, from the mote counts
   -- which meant the bake authored a camera in t while being structurally unable to know
   which YEAR any moment of its dive landed on. The bottom of the fall is pinned to 2020;
   that pin is only meaningful if one table decides where 2020 is. Falls back to the old
   derivation so an r4-era graph.json still runs. */
function buildPacing() {
  if (G.meta.pacing && G.meta.pacing.length === (G.meta.y1 - G.meta.y0 + 2)) {
    pacing = G.meta.pacing.slice();
    return;
  }
  console.warn('graph.json has no meta.pacing; deriving it. Re-bake at schema 5.');
  const ys = [];
  for (let y = G.meta.y0; y <= G.meta.y1; y++) ys.push(y);
  const max = Math.max(...ys.map(y => yearNew[y] || 0));
  const w = ys.map(y => 0.08 + (yearNew[y] || 0) / max);
  const tot = w.reduce((a, b) => a + b, 0);
  let acc = 0;
  pacing = w.map(x => { const s = acc / tot; acc += x; return s; });
  pacing.push(1);
}
function tToYear(t) {
  const n = G.meta.y1 - G.meta.y0;
  for (let i = 0; i < n; i++) {
    if (t >= pacing[i] && t <= pacing[i + 1]) {
      const f = (t - pacing[i]) / (pacing[i + 1] - pacing[i] || 1);
      return G.meta.y0 + i + f;
    }
  }
  return G.meta.y1;
}
function yearToT(y) {
  const i = Math.max(0, Math.min(G.meta.y1 - G.meta.y0, Math.floor(y - G.meta.y0)));
  return pacing[i];
}
/* S18 §5b. Cumulative arrivals for one galaxy through a given year, from the real
   per-year table above -- never re-derived, never typed as a literal. */
function galCum(gi, year) {
  let s = 0;
  for (let y = G.meta.y0; y <= Math.floor(year); y++) s += galYearNew[gi][y] || 0;
  return s;
}
/* S18 §5b. The other half of the same table: how hot is this galaxy RIGHT NOW, as a
   fraction of its own hottest year. galCum answers "how much has arrived", which is a
   ramp; this answers "how much is arriving", which is an event. The act needs the second.
   Peak is per-galaxy and cached once -- it is a property of the baked record, not of T. */
const galPeakCache = new Float32Array(10);
function galPeak(gi) {
  if (!galPeakCache[gi]) {
    let m = 0;
    for (let y = G.meta.y0; y <= G.meta.y1; y++) m = Math.max(m, galYearNew[gi][y] || 0);
    galPeakCache[gi] = Math.max(1, m);
  }
  return galPeakCache[gi];
}
/* Lerped across the year boundary, exactly as growthLerp does and for the same stated
   reason -- a floor here would step the halo on the first of January. */
function galRateAt(gi, year) {
  const yi = Math.floor(year), f = year - yi;
  const a = galYearNew[gi][yi] || 0, b = galYearNew[gi][yi + 1] || 0;
  return Math.min(1, (a + (b - a) * f) / galPeak(gi));
}
/* S18. v(T): years per second at the authored pace. Finite difference over a window
   wide enough to be stable at the tmap's resolution. */
function velYrPerS(t) {
  const e = 0.004;
  const a = tToYear(Math.max(0, t - e)), b = tToYear(Math.min(1, t + e));
  return (b - a) / ((Math.min(1, t + e) - Math.max(0, t - e)) * AUTOPLAY_S);
}
/* S18. The one argued amber (spec §4.2): a 2px tick beside the velocity readout,
   on only through the pacing's hardest acceleration, <= 2s of film time. Owner-
   approved over the guardian's one-amber objection; both arguments live in the spec.
   Precomputed once from the same velocity function the readout displays. */
let slamT0 = -1, slamT1 = -1;
function buildSlamWindow() {
  const N = 1000; let maxA = 0; const acc = new Float32Array(N + 1);
  for (let i = 1; i < N; i++) {
    const a = Math.abs(velYrPerS((i + 1) / N) - velYrPerS((i - 1) / N)) * N / 2;
    acc[i] = a; if (a > maxA) maxA = a;
  }
  let lo = -1, hi = -1;
  for (let i = 1; i < N; i++) if (acc[i] >= 0.85 * maxA) { if (lo < 0) lo = i; hi = i; }
  slamT0 = lo / N; slamT1 = hi / N;
  const capS = 2.0 / AUTOPLAY_S;                       // <= 2s of film
  if (slamT1 - slamT0 > capS) { const m = (slamT0 + slamT1) / 2;
    slamT0 = m - capS / 2; slamT1 = m + capS / 2; }
}

/* per-year aggregates, cached: recomputing at 60Hz cost ~120k array walks a second */
const aggCache = new Map();
function agg(yi) {
  let a = aggCache.get(yi);
  if (a) return a;
  a = { gal: new Array(G.galaxies.length).fill(0), total: 0, book: 0, person: 0, course: 0, place: 0 };
  for (const m of G.motes) {
    if (m.y > yi) continue;
    a.total++;
    if (m.g && m.g.length) a.gal[m.g[0]]++;
    if (m.t === 'book') a.book++;
    else if (m.t === 'person' || m.t === 'dust') a.person++;
    else if (m.t === 'course') a.course++;
    else if (m.t === 'place') a.place++;
  }
  aggCache.set(yi, a);
  return a;
}
/* The year each galaxy's name earns the right to exist: the fractional year its population
   crosses 34, resolved once from the same aggregates the count used to be read from live.
   Computed at load, never per frame, and a pure function of the data. */
/* S18. The boot's sources line reads the same population split agg()/updateHud() already
   commit to (line ~646 above): "people and dust are one population on this readout ...
   an unclassified contact is still a person he met." The measurements log confirms this
   is what makes the count match PRODUCT.md's 9,264 — person (5,468) + dust (3,796). */
function hudCounts() {
  const c = { books: 0, people: 0, courses: 0, places: 0 };
  for (const m of G.motes) {
    if (m.t === 'book') c.books++;
    else if (m.t === 'person' || m.t === 'dust') c.people++;
    else if (m.t === 'course') c.courses++;
    else if (m.t === 'place') c.places++;
  }
  return c;
}
function buildNameThresholds() {
  nameEnterYear = new Float32Array(G.galaxies.length).fill(Infinity);
  for (const g of G.galaxies) {
    for (let y = G.meta.y0; y <= G.meta.y1; y++) {
      const now = agg(y).gal[g.id], prev = y > G.meta.y0 ? agg(y - 1).gal[g.id] : 0;
      if (now >= 34) {
        const span = now - prev;
        nameEnterYear[g.id] = span > 0 ? (y - 1) + (34 - prev) / span : y;
        break;
      }
    }
  }
}
function nameOn(year) {
  for (let i = 0; i < nameOnArr.length; i++) {
    const e = nameEnterYear ? nameEnterYear[i] : Infinity;
    const x = Math.max(0, Math.min(1, (year - e) / 0.6));
    nameOnArr[i] = x * x * (3 - 2 * x);
  }
  return nameOnArr;
}

/* Heat, interpolated ACROSS the year boundary rather than snapped at it. growth() is a
   per-integer-year table, and reading it with a floor means every galaxy's temperature
   changes in one frame on the first of January. Nothing in this record happened on the
   first of January. */
const heatLerp = new Float32Array(10);
function growthLerp(year) {
  const yi = Math.floor(year), f = year - yi;
  const a = growth(yi), b = growth(yi + 1);
  for (let i = 0; i < 10; i++) heatLerp[i] = a[i] + (b[i] - a[i]) * f;
  return heatLerp;
}

const growthCache = new Map();
function growth(yi) {
  let g = growthCache.get(yi);
  if (g) return g;
  const now = agg(yi).gal, prev = agg(yi - 1).gal;
  g = new Float32Array(now.map((n, i) => {
    if (n < 12) return 0;
    return Math.min(1, Math.max(0, ((n - prev[i]) / n) * 2.6));
  }));
  /* No floor at the final year. It used to force every galaxy to 0.30 of heat forever, so
     the rest state - the shot the whole piece is built to arrive at, and the poster - sat
     permanently 16% hot with its hue washed out of it. The rest state is COOL. That is what
     makes the arrivals during the flight mean anything. */
  growthCache.set(yi, g);
  return g;
}

/* ---------------------------------------------------------------- chrome */

function buildAxis() {
  const ticks = el('ticks'), chapters = el('chapters');
  const span = G.meta.y1 - G.meta.y0;
  const pc = y => ((y - G.meta.y0) / span) * 100;
  let h = '';
  for (let y = G.meta.y0; y <= G.meta.y1; y++) {
    const major = y % 4 === 2 || y === G.meta.y1;
    h += `<i class="${major ? 'major' : ''}" style="left:${pc(y)}%"></i>`;
    if (major) h += `<span style="left:${pc(y)}%">${y === G.meta.y1 ? 'now' : y}</span>`;
  }
  ticks.innerHTML = h;

  const FIRST_JOB = 2016;
  const real = G.meta.chapters.filter(c => c.name !== 'School');
  let ch = `<div id="gapmark" style="left:0;width:${pc(FIRST_JOB)}%"></div>` +
    `<div id="gaplabel" style="left:${pc(FIRST_JOB)}%;transform:translateX(-100%)">` +
    /* No number, and no claim the data can be caught out on. The old line said "6 years of
       reading before the first job", which was wrong twice: 2011 to 2016 was BITS Pilani,
       so it was not before anything, and what happened in 2016 was co-founding a company,
       which is not a job. The gap is real and it does not need arithmetic to be legible. */
    `before any of this was work</div>`;
  ch += real.map((c, i) => {
    const a = pc(c.y0), b = pc(c.y1);
    return `<i data-ch="${i}" style="left:${a}%;width:${Math.max(0.6, b - a)}%"></i>` +
      `<b data-ch="${i}" style="left:${a}%;top:${i % 2 ? 19 : 6}px">${c.name}</b>`;
  }).join('');
  chapters.innerHTML = ch;
}

/* The Lit Fuse, updated only when the state actually changes. Chapters overlap in this
   career (ESCP runs into Climate Endowment), so more than one may be current at once and
   the code must not assume a single index. */
let chapterState = '';
function updateFuse(year, clock) {
  const real = (G.meta.chapters || []).filter(c => c.name !== 'School');
  let key = '';
  real.forEach((c, i) => {
    /* The final chapter never becomes past. The piece ends in the same year the job is
       still being done in, and a completed bar under a job somebody currently holds is a
       small lie told in CSS on a page whose whole claim is honesty with records. */
    const isLast = c.y1 >= G.meta.y1;
    const st = (!isLast && year >= c.y1) ? 'past' : year >= c.y0 ? 'now' : 'future';
    let fill = st === 'now' ? (year - c.y0) / Math.max(0.001, c.y1 - c.y0) : (st === 'past' ? 1 : 0);
    /* Zaffra's bar never reaches 1.0, and its last eight percent breathes. The chapter is
       not over. A full bar on a job somebody currently holds is a small lie told in CSS,
       and this page is a claim about honesty with records. */
    if (isLast) {
      const b = REDUCED ? 0.62 : 0.5 + 0.5 * Math.sin(clock * (Math.PI * 2 / 4));
      fill = Math.min(fill, 0.92) + 0.08 * (REDUCED ? 0.62 : b) * (st === 'now' ? 1 : 0);
    }
    key += st[0] + Math.round(fill * 100) + '|';
    const bar = document.querySelector(`#chapters i[data-ch="${i}"]`);
    const lab = document.querySelector(`#chapters b[data-ch="${i}"]`);
    if (bar) {
      bar.className = st === 'future' ? '' : st;
      bar.style.setProperty('--fill', (fill * 100).toFixed(1) + '%');
    }
    if (lab) lab.className = st === 'future' ? '' : st;
  });
  chapterState = key;
}

/* ---------------------------------------------------------------- the readout

   Live counts, updated only when an integer actually changes. Writing four numbers into the
   DOM at 60Hz would be four style recalculations a frame for a value that changes a few
   hundred times across the whole piece. */
const hudLast = { book: -1, person: -1, course: -1, place: -1, gal: -1, fil: -1 };
function setHud(id, key, v) {
  if (hudLast[key] === v) return;
  hudLast[key] = v;
  const e = el(id);
  if (e) e.textContent = v.toLocaleString('en-US');
}
function updateHud(year, yi) {
  const A = agg(yi);
  setHud('cBook', 'book', A.book);
  /* People and dust are one population on this readout, because they are one population in
     the record: an unclassified contact is still a person he met. The renderer splits them
     only so the unclassified ones can be the medium. */
  setHud('cPerson', 'person', A.person);
  setHud('cCourse', 'course', A.course);
  setHud('cPlace', 'place', A.place);
  let gal = 0;
  for (const g of G.galaxies) if ((A.gal[g.id] || 0) >= 34) gal++;
  setHud('cGal', 'gal', gal);
  let fil = 0;
  for (const f of (G.filaments || [])) if (year >= f.born) fil++;
  setHud('cFil', 'fil', fil);
}

/* S18. The comms VU: a hairline that moves when sound is live and lies flat when it
   is not. Reads the score's own analyser tap; frozen under reduced motion (the text
   state carries the message); absent from stills (chrome law). */
function drawVU(still) {
  const cvV = document.getElementById('vu'); if (!cvV) return;
  /* `if (!cvV.width)` could never fire: a <canvas> with no width attribute reports the
     HTML default 300, not 0, so the backing store stayed 300x150 and every line below was
     drawn into the wrong box. Compare against the size we actually want instead. */
  if (cvV.width !== 112) { cvV.width = 112; cvV.height = 24; }
  const c2 = cvV.getContext('2d');
  c2.clearRect(0, 0, cvV.width, cvV.height);
  const live = score && score.isRunning() && !score.isMuted();
  const tap = live && !REDUCED && !still && window.__scoreTap ? window.__scoreTap() : null;
  const amp = tap ? Math.min(1, (tap.rms ?? 0) * 6) : 0;
  c2.strokeStyle = 'rgba(239,231,218,.52)'; c2.lineWidth = 1;
  c2.beginPath();
  const N = 48;
  for (let i = 0; i <= N; i++) {
    const x = i / N * cvV.width;
    const y = cvV.height / 2 + (amp
      ? Math.sin(i * 0.9 + (performance.now() / 1000) * 3) * amp * cvV.height * 0.36
      : 0);
    i ? c2.lineTo(x, y) : c2.moveTo(x, y);
  }
  c2.stroke();
}

let trackRect = null, yearW = 40, lastYr = null;
function updateAxis(year) {
  if (!trackRect) return;
  const yi = Math.min(G.meta.y1, Math.floor(year));
  const yr = T >= 0.999 ? 'now' : String(yi);
  /* Placed in YEAR space, like the ticks it has to line up with. It used to be placed at
     T * width, and the pacing is non-linear on purpose: 2019 sits at T=0.294 but 56% of the
     way along an axis labelled by year, so the readout said 2019 while the head stood over
     2014. A playhead that disagrees with its own scale is worse than no playhead. */
  const headX = ((year - G.meta.y0) / (G.meta.y1 - G.meta.y0)) * trackRect.width;
  el('head').style.transform = `translateX(${headX}px)`;
  if (yr !== lastYr) {
    lastYr = yr;
    const e = el('year');
    e.textContent = yr;
    el('track').setAttribute('aria-valuenow', String(yi));
    el('track').setAttribute('aria-valuetext', yr);
    yearW = e.offsetWidth;
  }
  el('year').style.transform =
    `translateX(${Math.max(0, Math.min(trackRect.width - yearW, headX - yearW / 2))}px)`;
  /* S18. Velocity rides the head at the same horizontal position #year just computed
     for itself -- position and readout are one object (index.html's existing law for
     #year), extended to the new instrument rather than reinvented for it. */
  const vel = el('vel');
  if (vel) {
    el('vv').textContent = velYrPerS(T).toFixed(2) + ' yr/s';
    vel.style.left = headX + 'px';
    el('vtick').classList.toggle('on', T >= slamT0 && T <= slamT1);
  }
}

/* ---------------------------------------------------------------- caption

   The sentence condenses out of the dust, holds long enough to read, and dissolves back into
   it. Targets are computed in NDC so the vertex shader can blend after projection and the
   letters stay crisp wherever the camera is. */
let capLine = 'A';
function buildCaption(text = CAPTION, bandFrac = 0.5, budgetN = 2600) {
  if (!field) return;
  const tc = document.createElement('canvas');
  tc.width = W; tc.height = H;
  const t = tc.getContext('2d');
  const portrait = W / H < 1;
  const maxW = W * (portrait ? 0.86 : 0.60);
  let size = portrait ? 19 : 29, lines = [];
  for (; size >= 11; size--) {
    t.font = `${size}px 'B612', system-ui, sans-serif`;
    lines = wrap(t, text, maxW);
    if (lines.length <= 3) break;
  }
  t.textAlign = 'center'; t.textBaseline = 'middle'; t.fillStyle = '#fff';
  const lh = size * 1.5, y0 = H * bandFrac - (lines.length - 1) * lh / 2;
  lines.forEach((l, i) => t.fillText(l, W / 2, y0 + i * lh));

  /* WORD BOUNDARIES, so the sentence can condense in reading order.

     Letter by letter was tried on paper and killed: it reads as Scrabble, as a machine
     spelling, and this is the one moment in the piece that has to read as a person writing.
     Word by word in reading order is how a sentence actually arrives in a head. Each point
     carries the normalised position of ITS word, and the vertex shader stages the arrival
     off that, so the whole thing is still one uniform and no CPU work per frame. */
  const wordAt = [];
  {
    t.textAlign = 'left';
    let wi = 0, total = 0;
    for (const l of lines) total += l.split(' ').length;
    lines.forEach((l, li) => {
      const words = l.split(' ');
      const full = t.measureText(l).width;
      let x = W / 2 - full / 2;
      for (const w of words) {
        const wpx = t.measureText(w + ' ').width;
        wordAt.push({ x0: x, x1: x + wpx, y: y0 + li * lh, f: total > 1 ? wi / (total - 1) : 0 });
        x += wpx; wi++;
      }
    });
    t.textAlign = 'center';
  }
  const phaseAt = (px, py) => {
    for (const w of wordAt) {
      if (px >= w.x0 - 2 && px <= w.x1 + 2 && Math.abs(py - w.y) < lh * 0.7) return w.f;
    }
    return 0.5;
  };

  const pool = field.dustIdx;
  const budget = Math.min(pool.length, budgetN);
  const d = t.getImageData(0, 0, W, H).data;
  let pts = [];
  /* Nothing below 14px may condense. Below that the sampled raster stops being letterforms
     and becomes a grey smear that happens to be sentence-shaped, which is worse than no
     caption at all: it looks like a rendering fault. */
  const legible = size >= 14;
  for (let step = Math.max(2, Math.round(size / 11)); step < 14; step++) {
    pts = [];
    for (let y = 0; y < H; y += step)
      for (let x = 0; x < W; x += step)
        if (d[(y * W + x) * 4 + 3] > 128) pts.push(x, y);
    if (pts.length / 2 <= budget) break;
  }
  const n = legible ? Math.min(pts.length / 2, pool.length) : 0;
  const stride = n ? pool.length / n : 1;
  const list = [];
  for (let i = 0; i < n; i++) {
    list.push({
      i: pool[(i * stride) | 0],
      x: (pts[i * 2] / W) * 2 - 1,
      y: 1 - (pts[i * 2 + 1] / H) * 2,
      phase: phaseAt(pts[i * 2], pts[i * 2 + 1]),
    });
  }
  field.setCaption(list);
}
function wrap(t, s, maxW) {
  const out = []; let line = '';
  for (const w of s.split(' ')) {
    const next = line ? line + ' ' + w : w;
    if (t.measureText(next).width > maxW && line) { out.push(line); line = w; }
    else line = next;
  }
  if (line) out.push(line);
  return out;
}

/* ---------------------------------------------------------------- input */

function resize() {
  DPR = Math.min(devicePixelRatio || 1, dprCap);
  W = innerWidth; H = innerHeight;
  cv.width = Math.max(1, (W * DPR) | 0); cv.height = Math.max(1, (H * DPR) | 0);
  cv.style.width = W + 'px'; cv.style.height = H + 'px';
  labels.resize(W, H, Math.min(DPR, 2));
  inst && inst.resize(W, H, Math.min(DPR, 2));
  post.resize(cv.width, cv.height);
  backdrop?.resize(cv.width, cv.height);
  trackRect = el('track').getBoundingClientRect();
  yearW = el('year').offsetWidth || 40;
  buildCaption();
}

/* ================================================================ the scroll engine

   ONE WRITER. Every input in this file moves the document's scroll position and does
   nothing else; T is read back from that position once per frame, by one line, in loop().
   The bug where you scrub and then press Space and the piece jumps back to wherever
   autoplay had got to is not fixed here, it is made unrepresentable: there is no second
   variable that could disagree.
   ================================================================================== */

const TRACK_PX = 12000;

/* Tmap: which T a given fraction of the track corresponds to.

   Pixels are the currency of attention on a scroll page, so they are allocated the way a
   cut allocates seconds. A density is authored over T, integrated, and inverted, which
   guarantees the map is monotone and C1 for free -- and monotone matters more than any
   shape, because a non-monotone map means scrolling down can move the year backwards.

   Four places buy extra pixels, and each is a beat rather than a preference: the cold open
   needs room for a sentence to condense, the 2019 shoulder and the 2020 bottom are the two
   moments the camera itself hesitates at, and the last 1.7% of T gets a long tail so the
   rest state is caught gently instead of arriving at a wall. */
const TMAP_N = 2048;
let tmapCum = null;
function buildTmap() {
  const bump = (t, c, w) => { const z = (t - c) / w; return Math.exp(-(z * z)); };
  const p = G.meta.pins || {};
  const dens = t => 1
    + 1.7 * bump(t, 0.000, 0.030)
    + 0.9 * bump(t, p['2019'] ?? 0.294, 0.045)
    + 0.7 * bump(t, p['2020'] ?? 0.365, 0.050)
    + 2.4 * bump(t, 1.000, 0.016);
  const c = new Float64Array(TMAP_N + 1);
  for (let i = 1; i <= TMAP_N; i++) {
    const a = (i - 1) / TMAP_N, b = i / TMAP_N;
    c[i] = c[i - 1] + 0.5 * (dens(a) + dens(b));
  }
  for (let i = 0; i <= TMAP_N; i++) c[i] /= c[TMAP_N];
  tmapCum = c;                                  // cum[i] = scroll fraction at T = i/N
}
/* scroll fraction -> T. Binary search of the cumulative table, then linear inside the cell:
   the table is dense enough that the cell is 1/2048 of T wide. */
function Tmap(x) {
  if (!tmapCum) return x;
  x = x < 0 ? 0 : x > 1 ? 1 : x;
  let lo = 0, hi = TMAP_N;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (tmapCum[m] <= x) lo = m; else hi = m; }
  const span = tmapCum[hi] - tmapCum[lo] || 1;
  return (lo + (x - tmapCum[lo]) / span) / TMAP_N;
}
/* T -> scroll fraction. The inverse, needed by every input that wants to GO somewhere. */
function TmapInv(t) {
  if (!tmapCum) return t;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const f = t * TMAP_N, i = Math.min(TMAP_N - 1, f | 0);
  return tmapCum[i] + (tmapCum[i + 1] - tmapCum[i]) * (f - i);
}

function reelTop() { return (el('reel')?.offsetTop) || 0; }
function scrollForT(t) { return reelTop() + TmapInv(t) * TRACK_PX; }
/* Going TO a year, land just inside it rather than exactly on its first instant.

   Scroll position is an integer number of pixels, so the round trip T -> pixels -> T loses
   about a ten-thousandth of T, and landing exactly on a year boundary means landing a
   ten-thousandth below it: a deep link to #2019 showed 2018. Nudging two percent into the
   year fixes the arithmetic and is the better shot anyway. Nobody linking to 2019 means
   the instant before it. */
function yearLanding(y) {
  const a = yearToT(y), b = yearToT(y + 1);
  return a + (b - a) * 0.02;
}
function readT() {
  if (REDUCED || failed) return 1;
  const y = (scrollY || document.documentElement.scrollTop || 0) - reelTop();
  return Tmap(y / TRACK_PX);
}
/* THE only way anything in this file moves the piece. Instant, never smooth: animating a
   deep link plays a story the reader did not ask for and did not arrive through. */
function goToT(t, behavior = 'instant') {
  scrollTo({ top: scrollForT(t), behavior });
}

/* ---- museum rules -----------------------------------------------------------------

   ATTRACT   pinned and untouched: a writer advances the scroll position along the authored
             40 second profile. The page visibly scrolls ITSELF, which is a wordless tutorial
             in the input model: nobody has to be told the thing responds to scrolling.
   DRIVEN    the first real input retires the writer in the same frame. There is no velocity
             crossfade to get wrong, because there was only ever one integrator and the
             finger simply catches it.
   DORMANT   idle mid-timeline. NEVER resumes. A page that starts moving again while you are
             reading it has taken the wheel back.
   REST      T >= 0.995. The destination, which is the actual product.

   Attract completing untouched holds the reveal forever. Kiosk looping is behind ?kiosk=1
   and off by default, because the loop that is charming on a screen in a lobby is a
   distraction in a browser tab. */
const KIOSK = new URLSearchParams(location.search).has('kiosk');
/* ?lab=1 -- the metrology panel. See the block above loop(). Read here so that every
   query-param this page understands is declared in one place. */
const LAB = new URLSearchParams(location.search).has('lab');
/* ?runners=0 -- the Loom's condense-in-place fallback. Default 1. */
const RUNNERS = new URLSearchParams(location.search).get('runners') === '0' ? 0 : 1;
let museum = 'attract', attractT = 0, idleSince = 0, lastInputAt = 0;

function retireAttract() {
  /* A parked render loop under a live finger is a dead page. __still parks it on purpose,
     and production never calls __still, but nothing should be able to reach that state by
     accident: any real input hands the page back to its own clock. */
  if (stillMode) {
    stillMode = false;
    document.body.classList.remove('still');
    last = performance.now();
  }
  if (museum === 'attract') museum = 'driven';
  lastInputAt = performance.now();
  idleSince = 0;
}

function wireInput() {
  const track = el('track');

  /* Any of these means a person is here. Captured on the window so they retire the attract
     writer on the SAME frame, before the writer's next tick can fight the finger. */
  for (const ev of ['wheel', 'touchstart', 'keydown', 'pointerdown']) {
    addEventListener(ev, () => { retireAttract(); skipCaption(); }, { passive: true, capture: true });
  }

  /* ---- the two ways out, for people who cannot or will not scroll twelve thousand pixels.

     The piece is forty seconds of authored film and that is a proposal, not a toll. Until
     now the only way to reach the destination -- which is the part with the reader's name
     on it, the exits, and everything worth linking to -- was to operate a scroll gesture
     for its full length, or to know that End works while the timeline slider happens to
     hold focus. Neither is a route a screen reader user or somebody on a trackpad-less
     machine would ever find.

     Escape and End are bound on the WINDOW, not the track, so they work from any focus.
     They are deliberately not passive: this handler calls preventDefault, and the capture
     listener above -- which is passive and must stay that way, because it runs on every
     wheel tick -- cannot. The two coexist: capture retires the attract writer on the same
     frame, this one moves the page.

     Both go through goToT, so the document scroll position remains the one writer of
     truth. Nothing here integrates anything. */
  addEventListener('keydown', e => {
    if (e.key !== 'Escape' && e.key !== 'End') return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    goToT(1);
    e.preventDefault();
  });

  /* The skip link is a real button and its click is a real input, so the capture-phase
     pointerdown listener has already retired the attract writer by the time this runs. */
  el('skipend')?.addEventListener('click', () => { retireAttract(); goToT(1); });

  /* THE INDEX WORD. Click only -- no hover handler, deliberately. pointerdown already
     retires ATTRACT through the capture-phase listener above, so this adds nothing there
     and must not: a kiosk loop that dies because somebody's cursor drifted over a word is
     a kiosk loop that does not survive a lobby. Verified rather than assumed below.

     goToT(1) like every other input, so the document scroll position stays the one writer. */
  el('index')?.addEventListener('click', () => { retireAttract(); goToT(1); });

  /* The slider writes scroll position like everything else. It is a horizontal gesture
     inside a vertical page, which is why #track sets touch-action:none while the canvas
     sets pan-y: the two claims do not overlap and neither steals the other's axis. */
  let drag = false;
  const setFromX = e => {
    const r = trackRect || track.getBoundingClientRect();
    const x = (e.touches ? e.touches[0].clientX : e.clientX) - r.left;
    /* and read back in the same space: the slider is labelled in years, so dragging it to
       the 2019 tick must land on 2019, not on 56% of t. */
    const f = Math.max(0, Math.min(1, x / r.width));
    goToT(yearToT(G.meta.y0 + f * (G.meta.y1 - G.meta.y0)));
  };
  track.addEventListener('pointerdown', e => {
    drag = true; retireAttract(); setFromX(e); track.setPointerCapture(e.pointerId);
  });
  track.addEventListener('pointermove', e => { if (drag) setFromX(e); });
  track.addEventListener('pointerup', () => { drag = false; });
  track.addEventListener('pointercancel', () => { drag = false; });

  /* The hold lives on the CANVAS, not the window, so a press on the timeline is a scrub
     and a press on the field is a pull, and neither has to guess which the reader meant. */
  cv.addEventListener('pointerdown', e => {
    if (spine) { spine = null; }
    // a press aimed at an exit is not a press aimed at the field
    if (inSignBox(e.clientX, e.clientY)) { holdAt = null; return; }
    holdAt = [e.clientX, e.clientY];
    clearTimeout(holdTimer);
    holdTimer = setTimeout(() => { if (holdAt) pullSpine(holdAt[0], holdAt[1]); }, SPINE_HOLD_MS);
  });
  const endHold = () => { clearTimeout(holdTimer); holdAt = null; releaseSpine(); };
  cv.addEventListener('pointerup', endHold);
  cv.addEventListener('pointercancel', endHold);
  cv.addEventListener('pointerleave', endHold);

  addEventListener('pointermove', e => {
    pointer = [e.clientX, e.clientY];
    lookNX = (e.clientX / W) * 2 - 1;
    lookNY = (e.clientY / H) * 2 - 1;
    /* Past the slop, the hold becomes a scrub. Cancelling rather than competing is what
       lets one gesture start as either without the reader having to commit up front. */
    if (holdAt && Math.hypot(e.clientX - holdAt[0], e.clientY - holdAt[1]) > SPINE_SLOP) {
      clearTimeout(holdTimer); holdAt = null;
    }
  });
  addEventListener('pointerleave', () => { pointer = null; lookNX = lookNY = 0; });

  /* Arrows step a YEAR, not a fixed slice of t. A timeline whose arrow key moves 1.2% of an
     unevenly paced axis lands nowhere in particular; one that moves a year lands on 2019. */
  track.addEventListener('keydown', e => {
    const yr = tToYear(T);
    let h = true;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      goToT(e.shiftKey ? chapterStep(yr, +1) : yearLanding(Math.floor(yr) + 1));
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      const back = Math.abs(yr - Math.floor(yr)) < 0.08 ? Math.floor(yr) - 1 : Math.floor(yr);
      goToT(e.shiftKey ? chapterStep(yr, -1) : yearLanding(back));
    } else if (e.key === 'Home') goToT(0);
    else if (e.key === 'End') goToT(1);
    else if (e.key === ' ' || e.key === 'Enter') {
      /* The one licensed exception to never-resume: Space on the focused slider is an
         explicit command, not the page deciding on its own that you have looked away. */
      if (museum === 'rest' || T >= 0.995) goToT(0);
      else { museum = 'attract'; attractT = T; attractClock = performance.now(); }
    } else h = false;
    if (h) { e.preventDefault(); retireAttract(); skipCaption(); }
  });

  /* Deep links, and links changed while the page is open. Instant, always. */
  addEventListener('hashchange', () => {
    const d = parseInt(location.hash.slice(1), 10);
    if (d >= G.meta.y0 && d <= G.meta.y1) { retireAttract(); goToT(yearLanding(d)); }
  });

  /* The attract writer must not run down while the tab is in the background, or a reader
     who comes back after a phone call finds the piece already over. */
  addEventListener('visibilitychange', () => {
    if (!document.hidden) attractClock = performance.now() - attractT * AUTOPLAY_S * 1000;
  });
}

function chapterStep(year, dir) {
  const ch = G.meta.chapters || [];
  const bounds = [...new Set(ch.flatMap(c => [c.y0, c.y1]))].sort((a, b) => a - b);
  const next = dir > 0 ? bounds.find(b => b > year + 0.05) : [...bounds].reverse().find(b => b < year - 0.05);
  return yearToT(next ?? (dir > 0 ? G.meta.y1 : G.meta.y0));
}
function skipCaption() {
  if (capPhase !== 'out') { capPhase = 'out'; capMix = 0; capHold = 0; }
}

/* body.opened -- the cold open and the sentence are behind us.
   #index is gated on this as well as body.live, so the diamond burns alone against black
   with nothing else on the glass. body.live alone would not do it: begin() adds that at
   init, before the cold open has run a frame. */
function markOpened() {
  if (capPhase === 'out') document.body.classList.add('opened');
}

/* ---------------------------------------------------------------- loop */

let last = performance.now(), attractClock = 0, frameAvg = 16, slowFrames = 0, quality = 0;
let stillMode = false;   // set by __still; the loop yields to the pinned frame
let frameVar = 0;

/* Quality sheds in tiers, and it reacts fast.

   Uneven frame timing is indistinguishable from a bad camera path: both make the image lurch.
   The path is now measurably a crane move (max 4.9 deg/s), so any remaining unsteadiness is
   frame pacing, and the only cure for that is costing less. Reacting after 90 slow frames
   meant up to four seconds of judder before anything happened; 40 is about a second.

   Tier 1 sheds device pixels, which is the cheapest large saving and the least visible.
   Tier 2 sheds the diffuse gas pass, which renders to its own offscreen buffer and is the
   most expensive part of the backdrop, and the widest bloom tap. Both are atmosphere; the
   data is never what gets cut. */
function degrade() {
  if (quality >= 2) return;
  quality++;
  if (quality === 1) { dprCap = 1.25; resize(); }
  else { dprCap = 1.0; resize(); }
  slowFrames = 0;
  console.info(`intake: reduced quality to level ${quality} (frame ${frameAvg.toFixed(0)}ms, jitter ${frameVar.toFixed(0)}ms)`);
}

/* ---------------------------------------------------------------- ?lab=1, the metrology panel

   HANDOFF-3 lists one gate in gates.json with no measurement behind it: frame.ms at DPR2.
   Every number this project has ever printed about frame timing was measured under
   SwiftShader on a desktop, and the piece is going to be watched on a phone. A number
   measured on the wrong machine is not a measurement, it is a hope with a decimal point.

   frameAvg, which the quality tiers already act on, cannot answer the question either. It
   is an exponential average with alpha 0.05, so it is a smoothed CENTRE and the thing that
   ruins a film is the TAIL: one 40ms frame inside a detonation is visible and moves frameAvg
   by two milliseconds. So this keeps the last 120 raw deltas and reports p50 and p95, which
   are the two numbers a frame budget is actually made of.

   It is also where the Loom's two free parameters get chosen. 1.3 CSS pixels is either a
   filament or a scratch depending on the panel it lands on, and no laptop screenshot can
   settle that. What the sliders write -- window.__lab -- is read everywhere as
   `window.__lab?.width ?? default`, so the shipped page is the page with no panel on it.

   Three things it is careful about, because a probe that changes what it measures is not a
   probe. It is built only under the flag: no element, no listeners, no ring buffer, and the
   sampling line below is inside `if (LAB)`. It repaints at 4Hz rather than per frame,
   because writing six DOM nodes every rAF costs more than some of the frames it is trying
   to weigh. And it is DOM, in the same band as the HUD and the signature, which __still
   does not composite -- so no instrument and no shipped image can photograph it by accident. */
const LAB_N = 120;
let labRing = null, labAt = 0, labFill = 0, labOut = null, labNext = 0;

function labInit() {
  if (!LAB) return;
  /* The defaults ARE the shipped defaults, restated here rather than imported, because the
     panel has to be able to show the reader what "off" looks like. HANDOFF-4 s.2: width
     1.3 CSS px core, density candidates 147/183/221 with 183 the intended default. */
  /* The defaults ARE the shipped defaults, restated rather than imported, because the panel
     has to be able to show the reader what "off" looks like. Density is read back from the
     URL because field.js consumed it at boot: a selector that showed 183 while the field
     had been built at 147 would be a lying instrument. */
  const qd = +new URLSearchParams(location.search).get('density');
  window.__lab = { width: 1.3, density: [147, 183, 221].includes(qd) ? qd : 147 };
  labRing = new Float32Array(LAB_N);

  const css = document.createElement('style');
  css.textContent = `
    #lab{position:fixed;z-index:80;left:.6rem;top:.6rem;min-width:12.5rem;
      font:400 .62rem/1.75 "B612 Mono",monospace;letter-spacing:.04em;
      color:rgba(239,231,218,.92);background:rgba(6,6,6,.92);
      outline:1px solid rgba(239,231,218,.24);padding:.5rem .6rem;
      font-variant-numeric:tabular-nums;-webkit-user-select:none;user-select:none}
    #lab .h{color:rgba(239,231,218,.52);letter-spacing:.18em;text-transform:uppercase}
    #lab hr{border:0;border-top:1px solid rgba(239,231,218,.13);margin:.35rem 0}
    #lab .r{display:flex;justify-content:space-between;gap:.8rem}
    #lab input,#lab select{width:100%;margin:.1rem 0 .25rem;accent-color:#C09660;
      font:inherit;color:inherit;background:#060606;border:1px solid rgba(239,231,218,.24)}
    #lab input[type=range]{border:0}`;
  document.head.appendChild(css);

  const d = document.createElement('div');
  d.id = 'lab';
  d.innerHTML =
    '<div class="h">lab</div>' +
    '<div class="r"><span>frame p50</span><b id="labP50">-</b></div>' +
    '<div class="r"><span>frame p95</span><b id="labP95">-</b></div>' +
    '<div class="r"><span>dpr / q</span><b id="labDpr">-</b></div>' +
    '<div class="r"><span>T / year</span><b id="labT">-</b></div>' +
    '<hr>' +
    '<div class="r"><span>width</span><b id="labW">1.30</b></div>' +
    '<input id="labWidth" type="range" min="1.25" max="2" step="0.05" value="1.3">' +
    '<div class="r"><span>density</span><b id="labD">' + window.__lab.density + '</b></div>' +
    '<select id="labDens">' +
      '<option value="147">147 (reload)</option>' +
      '<option value="183">183 (reload)</option>' +
      '<option value="221">221 (reload)</option>' +
    '</select>';
  document.body.appendChild(d);

  /* The panel is chrome, and chrome on this page never steals the field's gestures. Without
     this a drag that starts on the slider would also be read as a Spine Pull arming on the
     canvas underneath it. */
  d.addEventListener('pointerdown', e => e.stopPropagation());

  const w = el('labWidth'), dn = el('labDens');
  dn.value = String(window.__lab.density);
  w.addEventListener('input', () => {
    window.__lab.width = +w.value;
    el('labW').textContent = (+w.value).toFixed(2);
  });
  /* Density RELOADS, and width does not, because of where each one lives. Width is a
     uniform and costs nothing to change mid-flight. Density decides how many strands get
     sampled into a STATIC VBO at createField time, and the whole architecture rests on
     those buffers being uploaded once -- rebuilding them under a finger is exactly the
     per-frame CPU work this renderer exists without. So the selector puts the number in the
     URL and reloads, which is also the honest thing on a phone: what the owner then judges
     is a real cold boot at that density, not a hot-patched one. */
  dn.addEventListener('change', () => {
    window.__lab.density = +dn.value;
    el('labD').textContent = dn.value;
    const q = new URLSearchParams(location.search);
    q.set('density', dn.value);
    location.search = q.toString();
  });

  labOut = { p50: el('labP50'), p95: el('labP95'), dpr: el('labDpr'), t: el('labT') };
}

function labSample(ms) {
  labRing[labAt] = ms;
  labAt = (labAt + 1) % LAB_N;
  if (labFill < LAB_N) labFill++;
}

function labPaint(now) {
  if (!labOut || now < labNext) return;
  labNext = now + 250;
  if (!labFill) return;
  const s = Array.prototype.slice.call(labRing, 0, labFill).sort((a, b) => a - b);
  const at = q => s[Math.min(s.length - 1, Math.floor(q * (s.length - 1)))];
  labOut.p50.textContent = at(0.50).toFixed(1) + 'ms';
  labOut.p95.textContent = at(0.95).toFixed(1) + 'ms';
  labOut.dpr.textContent = DPR.toFixed(2) + ' / ' + quality;
  labOut.t.textContent = T.toFixed(3) + '  ' + Math.floor(tToYear(T));
}

function loop(now) {
  if (stillMode) { last = now; requestAnimationFrame(loop); return; }
  const raw = now - last, dt = Math.min(0.05, raw / 1000);
  last = now;

  /* boot gets its OWN, more generous cap on the same raw delta, not the camera's dt.
     dt is capped at 0.05s to stop the camera jumping on a slow frame; the checklist is
     not camera motion, and under a slow renderer (pagelab's deliberately-slow SwiftShader
     measures ~58ms/frame here) that 0.05 cap alone would starve boot's clock to roughly
     half real time, blowing the ~4s READY budget for a reason that has nothing to do with
     the boot itself. Still purely dt-accumulation-driven (no wall-clock read inside
     boot.js), still __still-pinnable, still bounded against a long-backgrounded tab. */
  if (boot && boot.active() && !stillMode) boot.update(Math.min(0.5, raw / 1000));

  if (started && raw > 0 && raw < 400) {
    frameAvg += (raw - frameAvg) * 0.05;
    frameVar += (Math.abs(raw - frameAvg) - frameVar) * 0.05;
    if (frameAvg > 23) { if (++slowFrames > 40) degrade(); }
    else slowFrames = Math.max(0, slowFrames - 1);
    if (LAB) labSample(raw);
  }

  /* ---- the attract writer. It moves the SCROLL POSITION, not T.

     This is the whole design in one place. Autoplay used to advance T on a smoothed frame
     delta, which meant the piece had two integrators and the smoothing existed to hide the
     fact that the second one stuttered. Now it writes the same input a finger writes, the
     browser does the scrolling, and T comes back from the same single line as always. The
     stutter it was smoothing over does not exist to be smoothed. */
  if (started && museum === 'attract' && !REDUCED && !failed && capPhase === 'out') {
    if (!attractClock) attractClock = now;
    attractT = Math.min(1, (now - attractClock) / 1000 / AUTOPLAY_S);
    scrollTo({ top: scrollForT(attractT), behavior: 'instant' });
    if (attractT >= 1) {
      /* Untouched to the end holds the reveal forever: the rest state IS the product, and
         it is also the poster. Looping is a kiosk behaviour and lives behind a flag. */
      if (KIOSK) { attractClock = now; attractT = 0; }
      else museum = 'rest';
    }
  }

  /* ---- THE one line that decides what the reader is looking at. */
  const prevT = T;
  T = readT();
  ended = T >= 0.999;

  /* ---- the veil. A presence-layer scalar driven by how fast T is actually moving.

     A committed phone flick can cross a chapter in a third of a second, and 2016 contains a
     detonation. Positions and existence stay pure f(T) -- the veil attenuates TRANSIENT
     AMPLITUDES only: ignition flash gain, bloom gain, the density of arrival events. Nothing
     it touches can change where anything is, which is what keeps a flicked frame and a
     watched frame the same picture at different brightnesses rather than two pictures.
     Instant rise, 300ms decay, and identically zero in stills and deep links. */
  const rate = Math.abs(T - prevT) / Math.max(dt, 1e-4);
  veil = Math.max(rate > veil ? Math.min(1, rate / 0.45) : veil - dt / 0.30, 0);

  if (museum === 'driven' && Math.abs(T - prevT) < 1e-6 && now - lastInputAt > 900) {
    if (!idleSince) idleSince = now;
    if (T >= 0.995) museum = 'rest';
    else if (now - idleSince > 60000) museum = 'dormant';
  } else if (Math.abs(T - prevT) > 1e-6) idleSince = 0;
  /* The cold open runs BEFORE the sentence, and the attract writer waits for both.
     Advanced by dt rather than by T because none of it is a position in the record: it is
     the piece clearing its throat, and it happens once. */
  if (capPhase === 'cold') {
    coldT += dt;
    let acc = 0, stage = 'done', local = 0;
    for (const [name, dur] of COLD) {
      if (coldT < acc + dur) { stage = name; local = (coldT - acc) / dur; break; }
      acc += dur;
    }
    coldStage = stage; coldLocal = local;
    if (stage === 'done') capPhase = 'in';
  } else if (capPhase === 'in') {
    capMix = Math.min(1, capMix + dt / CAP_IN_S);
    if (capMix >= 1) { capPhase = 'hold'; capHold = CAP_HOLD_S; }
  } else if (capPhase === 'hold') {
    capHold -= dt;
    if (capHold <= 0) { capPhase = 'out'; attractClock = 0; }
  } else if (capMix > 0) {
    capMix = Math.max(0, capMix - dt / CAP_OUT_S);
  }

  markOpened();
  draw(now / 1000, dt);
  /* After the draw, never before: the panel reports on the frame that just happened, and a
     paint scheduled ahead of the draw would be measuring itself. */
  if (LAB) labPaint(now);
  requestAnimationFrame(loop);
}

const noHeat = new Float32Array(10);

/* S18. The unseen mass (spec §5). Strength is a half-sine over the recorded window;
   the center slides across the frame. Backdrop-only by construction: the uniform is
   consumed in backdrop.js vertex shaders and nowhere else. Data never warps.
   Window measured fresh against the current baked pacing (S18 measurements log, Task
   8): the plan's literal 2012-2015 search range has no gap reaching the 0.03 minimum
   (sparse years are traversed QUICKLY in T, not slowly), and the spec's own T-hint
   overshoots the 2020 year-landing under this pacing. The 2016-2017 gap -- the widest
   gap adjacent to the plan's stated range, and literally the named boundary year
   (FIRST_JOB=2016 in buildAxis()) -- inset 20% each side, is what the log settled on. */
const LENS_T0 = 0.09801, LENS_T1 = 0.15519;
function lensAt(t) {
  if (REDUCED || t <= LENS_T0 || t >= LENS_T1) return null;
  const p = (t - LENS_T0) / (LENS_T1 - LENS_T0);
  return { x: 0.15 + 0.7 * p, y: 0.42, k: 0.55 * Math.sin(p * Math.PI) };
}
window.__lensAt = lensAt;   // debug probe, same licence as __nf/__probe/__you

/* ================================================================ the grade

   Everything the camera does to the light, in one function of T, keyed in YEAR space
   wherever a beat is what is meant. Year space matters: the recut moved every act boundary
   in t by up to 0.03, and a grade keyed in t would have quietly slid off its own events.

   The whole thing is governed by one rule. THE CAMERA ADMITS TO ONE EXPOSURE CHANGE. The
   detonations of 2016 and 2024 are not exposure, they are sources: the world got brighter,
   not the aperture. Auto-exposure grammar - the frame dimming as something ignites - would
   turn the two loudest facts in this person's record into facts about a lens. */
function grade(T, year) {
  const g = {};

  /* One arc. Down at the open because the piece begins before its own world exists, up to
     unity by the time there is something to look at, dead flat through the fall and the
     close cruise, and one third of a stop over the exhale. That last opening is the only
     moment the reader is allowed to feel the camera relax. */
  g.exposure = 0.90 + 0.28 * smooth01(T / 0.10)
             + 0.34 * smooth01((T - 0.88) / 0.105);

  /* Temperature, in mired: cold memory to warm present. It moves at most 2 mired per second
     and only under cover of event, which is why the ramps sit on the fall and the exhale
     rather than in the middle of a held shot where a drifting white point is all there is
     to look at. */
  /* Both ramps were too short. Measured off __probe().grade at 24 frames, the warm ramp
     alone peaked at 2.52 mired per second against a 2.0 budget, which is a temperature move
     the eye can follow as a move. Widened to 0.34 and 0.30 of t, which at 40 seconds is
     13.6 and 12.0 seconds for 17 and 14 mired: 1.87 and 1.75 at the peak of a smoothstep.
     The total stays at 31, which is the cap. */
  g.mired = -17 * (1 - smooth01((T - 0.16) / 0.34))
          + 14 * smooth01((T - 0.70) / 0.30);

  /* Floor lift, proportional to how deep the fall is. Faint stars drown inside a medium you
     are inside of, and at radius 560 the reader is well inside it. Zero at the reveal by
     construction, because the reveal is the shot that has to be legible to the last mote. */
  const R = camRadius(T);
  g.lift = 0.0035 + 0.0075 * Math.max(0, (1120 - R) / 560);

  /* Vignette closes as the camera descends and opens at the reveal: the frame tightens
     around the reader on the way down and lets go at the end. */
  const port = lastPortrait;
  g.vignette = (port ? 0.42 : 0.55)
             + (port ? 0.08 : 0.08) * Math.max(0, (1120 - R) / 560)
             - 0.05 * smooth01((T - 0.90) / 0.08);

  /* Grain: coarse past, fine present. Photochemical memory, and the one place this piece
     is allowed to be sentimental, because it is also true of the record it is made of. */
  g.grain = 0.032 - 0.013 * smooth01(T / 0.72);
  g.grainCell = 1.6 - 0.6 * smooth01(T / 0.72);

  /* DETONATION. 2016 and 2024, and nothing else, ever. Sources burn hotter and the bloom
     threshold eases so the burn spreads; the exposure does not move by a thousandth. These
     are the only two windows in which paper white may occur, and the audit asserts it. */
  /* 17.2 and 25.2 were 2017.2 and 2025.2 with the century dropped. detWindow's falling
     shoulder is 1 - smooth01((year - (b - 0.5)) / 0.5), so b=17.2 evaluated
     (2016 - 16.7) / 0.5 = 3999, clamped to 1, and multiplied the whole window by zero:
     det was identically 0.000000 at every year of the record, measured over 101 runtime
     samples and confirmed in closed form. The entire act was dead -- threshold never left
     0.78, bloom never left 1.0, halation never rose off 0, bookGain never left 1.75.
     tools/gates.json's paperwhite.windows carries the SAME typo and is NOT read by any
     tool in tools/, which is why the suite stayed green: it was green because the act
     never fired. That file is owner-only; this fix is the prototype half. */
  const det = Math.max(detWindow(year, 2016, 2017.2), detWindow(year, 2024, 2025.2));
  g.det = det;
  g.threshold = 0.78 - 0.16 * det;
  g.bloom = 1.0 + 0.10 * det;
  g.halation = 0.30 * det + 0.12 * smooth01((T - 0.88) / 0.10);

  /* Aerial extinction, ramped by the dive and identically zero from t = 0.76. The reveal
     has to be legible to the last mote, and a medium that eats the far side of the field is
     the exact opposite of what a reveal is for. */
  g.ext = 0.55 * Math.max(0, (1120 - R) / 560) * (1 - smooth01((T - 0.70) / 0.06));

  return g;
}
/* A smooth 0..1 window over a year range with soft shoulders, so a detonation arrives and
   leaves rather than switching. */
function detWindow(year, a, b) {
  return smooth01((year - a) / 0.35) * (1 - smooth01((year - (b - 0.5)) / 0.5));
}
/* The camera's distance from what it is looking at, read from the baked path rather than
   re-derived: the grade must not be able to disagree with the camera about how close it is. */
function camRadius(T) {
  const path = G.meta.campath;
  const f = Math.max(0, Math.min(1, T)) * (path.length - 1);
  const i = Math.min(path.length - 2, f | 0), u = f - i;
  const d = (w) => Math.hypot(w.pos[0] - w.look[0], w.pos[1] - w.look[1], w.pos[2] - w.look[2]);
  return d(path[i]) + (d(path[i + 1]) - d(path[i])) * u;
}

function draw(clock, dt, still = null) {
  const year = tToYear(T), yi = Math.floor(year);
  const aspect = cv.width / cv.height;
  /* ONE definition of portrait, and it is the camera's. app.js used to test W <= 820 in two
     places while camera.js tested aspect < 1, so a folded phone at 840x1000 got portrait
     chrome driven by a landscape camera: labels in a focus band the fov never made. */
  const portrait = aspect < 1;
  lastFov = 0; lastPortrait = portrait;

  cam.setLook(still ? 0 : lookNX, still ? 0 : lookNY, !!still);
  cam.setLean(still || REDUCED ? 0 : smooth01((T - 0.988) / 0.012));
  cam.update(dt, REDUCED || !!still);
  const f = cam.frame(T, aspect, REDUCED);
  lastFov = f.fov;
  lastViewProj = f.viewProj;

  post.begin();

  /* One clock for the whole frame, and in a still it is the caller's. The backdrop drifts on
     it, the field breathes on it and the grain is derived from it, so if any layer keeps
     reading the wall clock while the others are pinned, a "still" is still moving and every
     golden, deep link and og image is a different image each time it is taken. */
  const CLK = still ? still.clock : (REDUCED ? 0 : clock);
  /* Reduced motion means STILL, and still means still. The camera parked correctly and the
     page still measured 3.1 display units of change between frames 500ms apart, because the
     grain re-rolled at 12Hz off the wall clock and the field went on breathing. Somebody who
     has asked the operating system for no animation has asked for a photograph. */

  if (backdrop) {
    backdrop.draw({
      view: f.view, proj: f.proj, skyViewProj: f.skyViewProj,
      viewProj: f.viewProj, camPos: f.pos, time: CLK, reduced: REDUCED,
      // shed the diffuse gas first: it owns its own offscreen buffer and is the most
      // expensive layer, while being the least load-bearing thing on screen
      layers: quality >= 2 ? { sky: true, deep: false, medium: true, gas: false } : undefined,
      lens: lensAt(T),
    });
  }

  const sizeScale = cv.height / (2 * Math.tan(f.fov / 2));
  /* The breathing slows into the reveal instead of snapping. It used to switch 1 -> 0.35 on
     the frame `ended` flipped, which is a visible pop at the exact moment the piece is
     asking to be looked at calmly. A function of T rather than a slewed variable, so it
     survives scrubbing backwards without any state at all. */
  const settle = REDUCED ? 0.35 : 1 - 0.65 * smooth01((T - 0.982) / 0.018);
  /* ---- THE SECOND ARRIVAL. Line B is written by the dust across T 0.955 to 0.985 and
     then handed to the DOM, which keeps it. Driven by T rather than by a clock, so it is
     the same on a scrub as on a watch, and rebuilt exactly once at the crossing. */
  if (!REDUCED) {
    const wantB = T >= 0.950;
    if (wantB && capLine !== 'B') { capLine = 'B'; buildCaption(CAP_B, 0.62, 620); }
    else if (!wantB && capLine === 'B') { capLine = 'A'; buildCaption(); }
    if (capLine === 'B') {
      capMix = smooth01((T - 0.955) / 0.030) * (1 - smooth01((T - 0.984) / 0.008));
      capPhase = 'out';
    }
  }

  const gr = grade(T, year);
  lastGrade = { exposure: +gr.exposure.toFixed(4), mired: +gr.mired.toFixed(3),
                lift: +gr.lift.toFixed(5), det: +gr.det.toFixed(3),
                vignette: +gr.vignette.toFixed(3), ext: +gr.ext.toFixed(3) };
  /* S18 §5b growth: halo gain for climate+energy only, 0.35 max lift so nothing clips the
     paperwhite budget. RATE, not total.

     It rode two CUMULATIVE terms (frac and late, both galCum ratios), which made the halo
     a ramp that reached its 1.35 ceiling in 2026 -- two years AFTER the 2024 detonation it
     exists to render, and by then grade() has already lifted the whole frame anyway.
     Measured against data/graph.json the gain at 2024 was 1.1015 (climate) / 1.1211
     (energy): a 10% halo lift at the moment §5b calls the record's own detonation. And
     because field.js:185 is v_ignite = ((1-p)*veilAtt + heat*0.35) * galGain, and a settled
     mote has p=1, that 10% multiplied heat*0.35 alone -- about 4% of emission.

     Rate is more data-true than the ramp, not less: it is f(galYearNew), the same real
     per-year table the tape already testifies from, over the galaxy's own hottest year. So
     2024 pins the ceiling because 2024 IS the hottest year -- climate 242, energy 130.
     Interpolated across the year boundary for the reason growthLerp already states in its
     own comment: nothing in this record happened on the first of January. */
  galGainArr.fill(1);
  for (const gi of [giClimate, giEnergy]) {
    if (gi < 0) continue;
    /* decision 11 scopes the act to 2021 onward. A smooth ramp in year, not another mass
       term -- it opens once and never argues with the rate underneath it. */
    galGainArr[gi] = 1 + 0.35 * smooth01(year - 2020) * galRateAt(gi, year);
  }
  field.draw({
    viewProj: f.viewProj,
    year, capMix,
    sizeScale, time: CLK,
    settle,
    /* Heat grades a galaxy hue toward amber and then toward bone BEFORE it brightens,
       because a thing that gets brighter without getting hotter reads as a dimmer switch.
       Lerped between year boundaries or the temperature pops on New Year's Day. */
    heatArr: capMix > 0.5 ? noHeat : growthLerp(year),
    galGain: galGainArr,
    dpr: 1,                              // sizeScale is already in device pixels
    bookGain: 1.75 + 0.50 * gr.det,
    veil: still ? 0 : veil,
    ext: gr.ext,
    filBright: filZero ? filNone : (still ? null : filBright),
    heroIdx, heroP: heroPhase(),
    /* The Loom's two arguments. The viewport is in DEVICE pixels because the ribbon
       extrusion happens in pixel space and has to know what a pixel is.

       widthPx is resolved HERE rather than in the shader, and the reason is one line above:
       field.draw is passed dpr:1 on purpose, because sizeScale already carries the device
       scale for the mote path. A shader computing u_widthCss * u_dpr would therefore have
       drawn a 1.3 DEVICE pixel ribbon at every density -- 0.65 CSS px at DPR2, which is
       thinner than the GL_LINES it replaced and is precisely the defect S10 exists to
       remove. The CSS-to-device conversion belongs where DPR actually lives. */
    viewport: [gl.drawingBufferWidth, gl.drawingBufferHeight],
    widthPx: (window.__lab?.width ?? 1.3) * DPR,
    /* see below: the second person is drawn after the field, in the same pass */
    /* The runner-head kill switch, HANDOFF-4's first Loom gate. If the cruise's inter-frame
       change ever exceeds the stored envelope by 15% with the lottery already capped, the
       threads stop running out from their person and condense in place instead. It is one
       uniform and it ships inside the build: no rebuild, no second VBO, no branch anywhere
       else. ?runners=0 is how it gets measured; RUNNERS is what ships. */
    runners: RUNNERS,
    retrace: retraceGain,
  });

  /* After the field and inside the same pass, so it goes through the bright pass, the
     filmic curve and the grade exactly as every other point of light does. A second-person
     object composited on top afterwards would be a sticker. */
  youDraw(f.viewProj);

  post.end({
    bloom: gr.bloom, threshold: gr.threshold,
    grain: gr.grain, grainCell: gr.grainCell, time: CLK,
    grainPhase: still ? still.clock * 0.618034 : (REDUCED ? 0 : null),
    vignette: gr.vignette, wide: quality < 2,
    exposure: gr.exposure * coldExposure(),
    mired: gr.mired, lift: gr.lift * coldExposure(), halation: gr.halation,
  });

  /* The pull is alpha only from here: the column was laid out once, at the moment of
     trigger, and re-laying it out per frame would make it crawl under the lean-in. Only its
     ROOT is re-projected, because that has to stay welded to the light it came out of. */
  if (spine) {
    const k = spine.want ? dt / 0.22 : -dt / 0.25;
    spine.alpha = Math.max(0, Math.min(1, spine.alpha + (still ? (spine.want ? 1 : -1) : k)));
    if (!spine.want && spine.alpha <= 0) spine = null;
    else spine.root = m4project(f.viewProj, spine.mote.p);
  }

  updateTrace(dt, f.viewProj);
  if (!still) updateNight(CLK, dt);
  if (!still) updateYou(CLK, dt);

  /* Before labels, not after. The label layer asks updateDestination where the signature
     is, so deciding that afterwards means a single still - which is every og card, every
     golden and every deep link - lays its type out against the previous frame's answer. In
     a running page nobody sees the one-frame lag. In a still it is the whole image. */
  updateDestination(T, CLK);

  /* Hoisted so instruments.js's tape reads the exact same accretion curve the galaxy
     labels do -- one array, one truth, not two calls to nameOn() that could drift a
     frame apart under a future edit. */
  const nameArr = nameOn(year);
  labels.draw({
    viewProj: f.viewProj,
    galaxies: G.galaxies,
    nameOn: nameArr,
    heat: growth(yi),
    /* No canvas titles during the open. The inscription is already setting this book's
       name in the middle of the frame, and the same string arriving twice in two type
       styles reads as a rendering fault rather than as emphasis. */
    named: capPhase === 'cold' ? null : namedMotes,
    year, portrait, pointer: still ? null : pointer,
    capMix: capLine === 'B' ? 0 : capMix, sizeScale,
    reserve: signReserve(),
    spine: still ? null : spine,
    trace: still || traceGal < 0 ? null : traceLabels,
    idle: still || !nightTitle || nightTitle.a <= 0.01 ? null : nightTitle,
  });

  inst && inst.draw({
    T, year, f, galaxies: G.galaxies, nameArr,
    reduced: REDUCED, still: !!still,
    hidden: capPhase === 'cold' || (boot && boot.active()),
    ladder: INST_LADDER,
    shutdown: T >= 0.982,
    /* S18 §5. Marks pass through the same r' = r - k/r displacement as the sky, so the
       instruments disagreeing with the sky is what lensing is (spec §4.3). */
    lens: (() => { const L = lensAt(T); return L && {
      warp1d: (px, W) => { const cxp = L.x * W, dx = px - cxp, R = W * 0.21,
        r = Math.abs(dx) + 1e-4;
        return r < R ? cxp + dx * (1 - L.k * (1 - r / R) * (1 - r / R)) : px; } }; })(),
    /* S18 §5b: the tape testifies. Real per-year accretion rate, climate/energy only;
       every other galaxy's rate stays 0 (drawTape already floors the tick alpha term
       with `+ 0.28 * rate`, so 0 is silent, not a visible change from Task 6). */
    galRate: (() => { const r = new Float32Array(10);
      for (const gi of [giClimate, giEnergy]) {
        if (gi < 0) continue;
        const n = galYearNew[gi][Math.floor(year)] || 0;
        r[gi] = Math.min(1, n / 120);   // 120 ~ a hot year; 2024 climate pins it
      }
      return r; })(),
  });

  updateAxis(year);
  updateHud(year, yi);
  eventLine(year);
  updateFuse(year, CLK);
  drawVU(still);
  if (score && score.isRunning()) feedScore(year, yi, f.pos);
}

/* S18 §5b: the instrument voice testifies inside two authored T-windows. Numbers are
   read from the table, never typed as literals. Pure f(T): stills inside a window
   legitimately carry the line. */
function eventLine(year) {
  const e = el('eventline'); if (!e) return;
  let txt = '';
  if (year >= 2024 && year < 2025 && giClimate >= 0)
    txt = `climate +${galYearNew[giClimate][2024] || 0} · 2024`;
  else if (year >= 2025 && year < 2025.6 && giClimate >= 0 && giEnergy >= 0
           && galCum(giClimate, 2024) > galCum(giEnergy, 2024))
    txt = 'climate overtakes energy · 2024';
  if (e.textContent !== txt) e.textContent = txt;
  e.classList.toggle('on', !!txt);
}

/* ---------------------------------------------------------------- the destination

   Minute two. Everything past `ended` exists because the rest state IS the product: the
   flight is its introduction, and a reader who is still here after forty seconds is the
   only reader who was ever going to matter. */
/* keyOn starts EMPTY, not populated with false, and the difference is a keyboard trap.
   The markup carries real hrefs and no tabindex, so all three exits are in the static HTML
   and in the accessibility tree from the first byte, which is the whole point. But a bare
   <a href> is focusable by default, and the reveal block below only writes tabIndex when
   the want-state CHANGES. Seeded with false, the first frame's want-state is also false,
   no transition fires, and three invisible links sit in the tab order for the entire film.
   undefined cannot equal false, so the first frame always writes the closed state once. */
let signOn = false, endedAt = 0, keysOn = null;
const keyOn = Object.create(null);
/* The signature block's own rectangle, in CSS pixels, handed to the label layer so nothing
   is ever laid out on top of it. Read from the element rather than duplicated as constants,
   because the block is responsive and a duplicated number would be wrong on one breakpoint
   and right on the other, which is the worst of the three possible outcomes. */
function signReserve() {
  if (!signOn) return null;
  const e = el('sign');
  if (!e) return null;
  const r = e.getBoundingClientRect();
  const padY = 34;   // the scrim reaches past the text; keep names out of the wash too
  return { x: r.left + r.width * 0.22, y: r.top + padY,
           w: r.width * 0.56, h: Math.max(10, r.height - padY * 2) };
}
function updateDestination(t, clock) {
  /* The signature yields to the pull. It is DOM and the column is canvas, so it wins the
     stacking order by default and drew straight through twelve book titles. It should
     yield on merit too: somebody pulling a shelf apart is not reading the credits. */
  const e0 = el('sign');
  if (e0) e0.style.opacity = spine ? String(Math.max(0, 1 - spine.alpha * 1.4)) : '';

  /* Line B condenses out of borrowed dust across T 0.955 to 0.985 and then hands off to a
     DOM element at 0.985. Two beats, not one: the dust writes it, the page keeps it. */
  const on = t >= 0.984;
  if (on !== signOn) {
    signOn = on;
    el('sign')?.classList.toggle('on', on);
    if (on) endedAt = clock; 
  }
  /* THE CLOSING RHYME. The lobby used to have exactly one door, and the note here argued
     that two would be a nav bar. HANDOFF-4 s.5 (D8) amends that by design: three exits,
     born inside the piece, and nothing else.

     They condense the way the sentence did -- staggered in T at 0.990, 0.992, 0.994, after
     the signature at 0.984 and settled well before the 0.995 rest band, so the reader is
     never handed a link while a reveal is still happening.

     Keyed on T rather than on the eight-second clock the single link used. The clock was
     right for one afterthought arriving late; a rhyme has to be part of the same sentence
     as the signature, and T is what the signature is keyed to. Under reduced motion, where
     T is pinned at 1, all three are simply on. */
  const KEYS = [['key-about', 0.990], ['key-writing', 0.992], ['key-contact', 0.994]];
  let anyKey = false;
  for (const [id, thr] of KEYS) {
    const want = REDUCED || t >= thr;
    if (want) anyKey = true;
    if (keyOn[id] !== want) {
      keyOn[id] = want;
      const a = el(id);
      if (a) { a.classList.toggle('on', want); a.tabIndex = want ? 0 : -1; }
    }
  }
  if (anyKey !== keysOn) {
    keysOn = anyKey;
    el('keys')?.classList.toggle('on', anyKey);
  }
}

/* ================================================================ THE SECOND PERSON

   D6. One bone point at the 2026 tip of the record, and one line of readout: `and you. 2026.`
   Nothing stored, nothing sent, fresh every visit. It is the sibling of the Night Shift's
   nightTitle -- born of the rest clock, pinned to null in every still -- and the licence
   comment on __still has gained the one sentence that permits it.

   The claim it makes is small and exact. This page is a fifteen-year record of what one
   person paid attention to, and a reader who has arrived and stayed is, at that moment, the
   newest thing in it. Saying so costs one point and one sentence. Saying more would be a
   guestbook, and the guestbook eats the book.

   WHERE IT SITS, and the plan asked for something the data does not have. PLAN Task 17 step
   2 says to read the last chapter pin from meta.pins or meta.chapters, "the same anchor the
   Lit Fuse's final chapter uses". meta.pins is {2019: 0.294, 2020: 0.365} -- those are T
   values, not positions -- and meta.chapters carries year ranges and names and no geometry
   at all. The Lit Fuse is a DOM timeline; it never had a world position to share.

   So the anchor is derived from the record instead: the centroid of every mote born in the
   final year, pushed 9% further out along its own radius. That is the 2026 tip in the only
   sense the data supports, it moves if the record moves, and it needs no new baked field. */
const YOU_HOLD_S = 0.8, YOU_COOL_S = 2.0;
let youMote = null, youDone = false, youAnchor = null, youProg = null, youBuf = null;

function youAnchorFrom(G) {
  const yTip = G.meta.y1;
  let n = 0, cx = 0, cy = 0, cz = 0;
  const depth = G.meta.depth || (G.meta.extent || 470) * 1.25;
  for (const m of G.motes) {
    if (m.y !== yTip || m.t === 'dust') continue;
    const p = m.p || [m.x, m.yy, ((m.z ?? 0.5) - 0.5) * depth];
    cx += p[0]; cy += p[1]; cz += p[2]; n++;
  }
  if (!n) return null;
  const c = [cx / n, cy / n, cz / n];
  // just beyond the newest cluster, along its own radius: past the record, not inside it
  return v3.scale(c, 1.09);
}

const YOU_VS = `#version 300 es
precision highp float;
in vec3 a_pos;
uniform mat4 u_viewProj;
uniform float u_size;
uniform float u_alpha;
out float v_a;
void main() {
  gl_Position = u_viewProj * vec4(a_pos, 1.0);
  gl_PointSize = u_size;
  v_a = u_alpha;
}`;

const YOU_FS = `#version 300 es
precision highp float;
in float v_a;
out vec4 frag;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float a = 1.0 - smoothstep(0.0, 1.0, length(q));
  a *= a * v_a;
  if (a <= 0.003) discard;
  frag = vec4(vec3(0.937, 0.906, 0.855) * a, a);
}`;

/* One dynamic 1-vertex buffer and a four-uniform program, deliberately NOT part of field.js.
   The field's buffers are static and uploaded once, and that property is the whole reason
   this renderer has no frame-rate ceiling; a second-person object that arrives mid-session
   has no business anywhere near them. */
function youDraw(viewProj) {
  /* `ended`, not just existence. Once created the mote persists for the session, but it
     means NOW -- it sits at the 2026 tip of the record -- so a reader who scrubs back to
     2015 must not find a 2026 object waiting there. It belongs to the destination and it is
     drawn only at the destination. */
  if (!youMote || !ended || !gl) return;
  if (!youProg) {
    youProg = program(gl, YOU_VS, YOU_FS, 'you');
    youBuf = buffer(gl, new Float32Array(youAnchor));
  }
  const p = youMote;
  /* Arrival grammar, the same one every mote in this record gets: it strikes, it overshoots,
     and it cools into the ember it keeps. Law 7 to the letter -- settled emission is a third
     of arrival, so the newest point in the record does not sit permanently brighter than
     the fifteen years it joined. */
  const k = Math.min(1, p.age / YOU_COOL_S);
  const strike = (1 - k) * (1 - k);
  const alpha = 0.34 + 0.66 * strike;
  const size = (6.0 + 5.0 * strike) * DPR;

  gl.useProgram(youProg.p);
  const vao = youProg.vao || (youProg.vao = (() => {
    const v = gl.createVertexArray();
    gl.bindVertexArray(v);
    attrib(gl, gl.getAttribLocation(youProg.p, 'a_pos'), youBuf, 3, gl.FLOAT);
    gl.bindVertexArray(null);
    return v;
  })());
  gl.bindVertexArray(vao);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
  gl.depthMask(false);
  gl.uniformMatrix4fv(youProg.u.u_viewProj, false, viewProj);
  gl.uniform1f(youProg.u.u_size, size);
  gl.uniform1f(youProg.u.u_alpha, alpha);
  gl.drawArrays(gl.POINTS, 0, 1);
  gl.bindVertexArray(null);
  gl.depthMask(true);
}

/* Born of the rest clock, exactly as nightTitle is, and once per session. No storage: a
   returning-visitor fork was killed in HANDOFF-4 s.9 and this must not smuggle one in. */
function updateYou(clock, dt) {
  const live = ended && museum === 'rest' && !failed && !REDUCED;
  /* The readout line follows the mote off the glass for the same reason the mote leaves:
     a sentence in the present tense on a frame showing 2015 is a lie about where the reader
     is. The mote itself is kept, so it does not re-strike on every return. */
  if (!ended) el('youline')?.classList.remove('on');
  else if (youMote) el('youline')?.classList.add('on');
  if (!live) { youRest = 0; return; }
  youRest += dt;
  if (!youDone && youRest > YOU_HOLD_S && youAnchor) {
    youDone = true;
    youMote = { age: 0 };
    const e = el('youline');
    if (e) { e.textContent = 'and you. ' + G.meta.y1 + '.'; e.classList.add('on'); }
  }
  if (youMote) youMote.age += dt;
}
let youRest = 0;

/* ================================================================ THE NIGHT SHIFT

   For a reader who has arrived and stopped, this rota IS the piece. Somebody who leaves the
   tab open has not finished with it; they have started living beside it, and a page that
   goes completely inert under that is a page that has stopped talking mid-sentence.

   Three cadences, all opacity, all interruptible by any input:
     every 7s   one real title ignites and fades, somewhere in the field
     every 20s  one bridge breathes, weighted by log2 of its count so the 188-thread leads
     at 45s     ONCE per session, the instrument performs the Spine Pull on itself

   That last one is the whole reason this exists. The Spine Pull is the best thing on this
   page and it is invisible: there is no button, no cursor change, nothing that says press
   and hold. Every affordance considered was worse than the gesture it advertised. So the
   page demonstrates it instead, once, to somebody who has already shown they are staying.
   Teaching by doing, which is also what the attract loop does for scrolling. */
const NIGHT_START = 20, NIGHT_TITLE = 7, NIGHT_FIL = 20, NIGHT_DEMO = 45;
let restSince = 0, nightTitle = null, nightSeed = 0, demoDone = false, demoUntil = 0;

function updateNight(clock, dt) {
  const live = ended && museum === 'rest' && !failed;
  if (!live || (lastInputAt && (performance.now() - lastInputAt) < 1200)) {
    restSince = clock; nightTitle = null;
    return;
  }
  const idle = clock - restSince;
  if (idle < NIGHT_START) { nightTitle = null; return; }

  const cad = REDUCED ? 2 : 1;   // half cadence when somebody has asked for less motion

  /* One title at a time, chosen by a counter rather than at random, so the same session
     never shows the same book twice in a row and a screenshot is reproducible from a seed. */
  const slot = Math.floor((idle - NIGHT_START) / (NIGHT_TITLE * cad));
  if (slot !== nightSeed || !nightTitle) {
    nightSeed = slot;
    if (namedMotes.length) {
      const m = namedMotes[(slot * 7919) % namedMotes.length];
      nightTitle = { p: m.p, n: m.n, born: idle };
    }
  }
  if (nightTitle) {
    const age = (idle - NIGHT_START) % (NIGHT_TITLE * cad);
    nightTitle.a = smooth01(age / 1.1) * (1 - smooth01((age - (NIGHT_TITLE * cad - 1.6)) / 1.4));
  }

  /* One bridge breathes, log2-weighted so the trunk leads. Cross-modal with the score's
     weld weight: the same number decides how bright a strand gets and how heavy its
     partial is, so what you see and what you hear are one claim. */
  if (traceGal < 0 && (G.filaments || []).length) {
    const fl = G.filaments;
    const pick = Math.floor(idle / (NIGHT_FIL * cad)) % Math.min(12, fl.length);
    const w = Math.log2(1 + fl[pick].n) / Math.log2(257);
    const ph = ((idle % (NIGHT_FIL * cad)) / (NIGHT_FIL * cad));
    const b = Math.sin(ph * Math.PI) ** 2;
    for (let i = 0; i < 12; i++) filWant[i] = i === pick ? 1 + 0.9 * w * b : 1;
  }

  /* The demonstration. Once. */
  if (!demoDone && idle > NIGHT_DEMO && !spine && lastViewProj) {
    demoDone = true;
    const cand = spineBooksOnScreen();
    if (cand) { pullSpine(cand[0], cand[1]); demoUntil = clock + 6.5; }
  }
  if (demoUntil && clock > demoUntil) { demoUntil = 0; releaseSpine(); }
}

/* A book that is comfortably on screen and belongs to a cluster worth showing. The demo
   must not pick a two-book subtheme: it is an advertisement for the gesture and it has to
   show the gesture at its best. */
function spineBooksOnScreen() {
  if (!spineIndex) buildSpines();
  let best = null, bn = 0;
  for (const b of spineBooks) {
    if (b.m.y > tToYear(T)) continue;
    const n = spineIndex.get(b.key).length;
    if (n < 6 || n <= bn) continue;
    const q = m4project(lastViewProj, b.m.p);
    if (!q || q[0] < W * 0.15 || q[0] > W * 0.85 || q[1] < H * 0.15 || q[1] > H * 0.7) continue;
    best = q; bn = n;
  }
  return best;
}

/* ================================================================ CONSTELLATION TRACING

   Hover a cloud and the threads that touch it come up while the rest fall to a quarter.
   The readout at each thread's midpoint says how many people are in BOTH, which is the
   single most interesting number this dataset contains and the one nobody would ever guess:
   188 people sit in Climate tech and Private capital at once.

   Counts, never percentages. A count is a record and a percentage is a claim, and this
   whole page is an argument that the difference matters.

   Dimming rather than hiding, because the shape of the whole web has to stay legible or the
   answer has nothing to be an answer to. */
const filBright = new Float32Array(12).fill(1);
const filWant = new Float32Array(12).fill(1);
/* The extinguished web, for __filzero. A constant of zeros rather than a fill() on
   filBright, so the real trace state survives the measurement untouched. */
const filNone = new Float32Array(12);
let filZero = false;
/* Gain on the 2018 pioneer's re-trace at the landing. Ships at 1. ?retrace=<g> and
   __retrace(g) exist so the instrument can render the same frame with and without it: the
   inter-frame change at the bottom of the fall is dominated by the dive, so the only
   honest way to ask what the re-trace adds is to subtract it. */
let retraceGain = (() => {
  const q = new URLSearchParams(location.search).get('retrace');
  return q === null ? 1 : Math.max(0, Math.min(1, +q || 0));
})();
let traceGal = -1, traceHold = 0, traceLabels = [];

/* THE SIGN'S OWN RECTANGLE IS NOT THE FIELD.

   The exits live inside #sign, which sits over the picture, so a reader moving toward
   "contact" drags the pointer across the field on the way. Without this the approach raises
   a constellation and arms a Spine Pull underneath the very words they are reaching for --
   the piece answering a gesture that was meant for the DOM. Padded 8px, because a hit-test
   that ends exactly at the glyph edge fires on the last pixel before the click.

   Cheap: one getBoundingClientRect on a block that only exists at rest. */
function inSignBox(x, y) {
  const e = el('sign');
  if (!e || !signOn) return false;
  const r = e.getBoundingClientRect();
  const p = 8;
  return x >= r.left - p && x <= r.right + p && y >= r.top - p && y <= r.bottom + p;
}

function updateTrace(dt, vp) {
  /* Only at the destination. During the flight the reader is being flown somewhere and a
     hover that rearranges the field underneath them is an interruption, not an affordance. */
  const live = ended && !REDUCED && pointer && !spine
    && !inSignBox(pointer[0], pointer[1]);
  let want = -1;
  if (live && vp) {
    let bd = 1e9;
    for (const g of G.galaxies) {
      const q = m4project(vp, g.p);
      if (!q) continue;
      const d = Math.hypot(q[0] - pointer[0], q[1] - pointer[1]);
      if (d < bd) { bd = d; want = d < (lastPortrait ? 120 : 150) ? g.id : -1; }
    }
  }
  /* 2.5 seconds of hysteresis. Without it, crossing the gap between two clouds re-solves
     the whole web twice on the way past, which is a light show rather than an instrument. */
  if (want !== traceGal) {
    traceHold += dt;
    if (traceHold > (want === -1 ? 0.45 : 0.12)) { traceGal = want; traceHold = 0; rebuildTrace(); }
  } else traceHold = 0;

  const k = 1 - Math.pow(0.02, dt / 0.4);
  for (let i = 0; i < 12; i++) filBright[i] += (filWant[i] - filBright[i]) * k;
}

function rebuildTrace() {
  const fl = G.filaments || [];
  traceLabels = [];
  for (let i = 0; i < 12; i++) filWant[i] = 1;
  if (traceGal < 0) return;
  for (let i = 0; i < Math.min(12, fl.length); i++) {
    const f = fl[i];
    const on = f.a === traceGal || f.b === traceGal;
    filWant[i] = on ? 1 : 0.25;
    if (on) {
      const A = G.galaxies[f.a].p, B = G.galaxies[f.b].p;
      traceLabels.push({
        p: [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2, (A[2] + B[2]) / 2],
        n: f.n, born: f.born,
        text: `${f.n} ${f.n === 1 ? 'person' : 'people'} in both`,
      });
    }
  }
  // the heaviest bridges first, and never more than four strings on the glass at once
  traceLabels.sort((a, b) => b.n - a.n);
  traceLabels = traceLabels.slice(0, lastPortrait ? 2 : 4);
}

/* ================================================================ THE SPINE PULL

   The one gesture on this page that cannot be faked.

   Everything else here could, in principle, be a beautiful animation over invented numbers.
   Press and hold on a cluster of light and twelve real book titles fan out of it in the
   order he read them, with the count and the span of years, and the claim stops being a
   claim. It is also the thing that produces the screenshot somebody forwards, which is the
   only distribution mechanism this page has.

   Press and HOLD, not click, for three reasons. A click is how you scrub. A hold is a
   deliberate act, so nothing fans out by accident while a reader is dragging the timeline.
   And a hold is the same gesture on a phone and on a laptop, which means one implementation
   and one thing to learn.

   380ms, 8 pixels of slop. Under 300ms it fires during ordinary drags; over 450ms it feels
   broken. The slop is what lets a gesture that STARTS as a hold become a scrub: move more
   than eight pixels and the hold is cancelled rather than competing with the drag. */
const SPINE_HOLD_MS = 380, SPINE_SLOP = 8, SPINE_CAP = 12, SPINE_CAP_PORTRAIT = 8;
let spineIndex = null;         // (galaxy, subtheme) -> books, sorted by year
let spineBooks = null;         // every named book, for the nearest-in-screen-space search
let spine = null;              // the live pull: {alpha, root, header, items, overflow, side}
let holdAt = null, holdTimer = 0;

/* Built once. 515 books into 55 subtheme buckets is nothing, and doing it per gesture would
   put a sort inside a 380ms window that is meant to feel instant. */
function buildSpines() {
  spineIndex = new Map();
  spineBooks = [];
  for (const m of G.motes) {
    if (m.t !== 'book' || !m.n || !m.g || !m.g.length) continue;
    const key = m.g[0] + ':' + m.s;
    let a = spineIndex.get(key);
    if (!a) spineIndex.set(key, a = []);
    a.push(m);
    spineBooks.push({ m, key });
  }
  for (const a of spineIndex.values()) a.sort((x, y) => x.y - y.y || (x.n < y.n ? -1 : 1));
}

/* Nearest named book to a screen point, searched in SCREEN space rather than world space:
   what the reader is pointing at is what is under their finger, not what is nearest in
   three dimensions to a ray they cannot see. */
function pullSpine(px, py) {
  if (!spineIndex) buildSpines();
  const vp = lastViewProj;
  if (!vp) return;
  let best = null, bd = 1e9;
  for (const b of spineBooks) {
    if (b.m.y > tToYear(T)) continue;
    const q = m4project(vp, b.m.p);
    if (!q) continue;
    const d = Math.hypot(q[0] - px, q[1] - py);
    if (d < bd) { bd = d; best = b; }
  }
  if (!best || bd > (lastPortrait ? 150 : 190)) return;

  const all = spineIndex.get(best.key).filter(m => m.y <= tToYear(T));
  if (!all.length) return;
  const cap = lastPortrait ? SPINE_CAP_PORTRAIT : SPINE_CAP;
  const shown = all.slice(0, cap);
  const rest = all.length - shown.length;
  const sub = G.meta.subthemes[best.m.s] || 'unclassified';
  spine = {
    alpha: 0, want: 1, mote: best.m,
    header: `${sub} · ${all.length} book${all.length === 1 ? '' : 's'}`,
    items: shown.map(m => ({ y: m.y, n: m.n })),
    /* Counts are records. Percentages are claims. There is not one percentage anywhere in
       this interface and there never will be. */
    overflow: rest > 0 ? `+ ${rest} more, ${all[shown.length].y} to ${all[all.length - 1].y}` : '',
    portrait: lastPortrait,
  };
  if (score && score.isRunning && score.isRunning()) { /* the score is told by scoreState */ }
}

function releaseSpine() { if (spine) spine.want = 0; }

/* A tiny projection helper, so the gesture code does not need the matrix library's shape. */
function m4project(vp, p) {
  const x = vp[0] * p[0] + vp[4] * p[1] + vp[8] * p[2] + vp[12];
  const y = vp[1] * p[0] + vp[5] * p[1] + vp[9] * p[2] + vp[13];
  const w = vp[3] * p[0] + vp[7] * p[1] + vp[11] * p[2] + vp[15];
  if (w <= 1e-6) return null;
  return [(x / w * 0.5 + 0.5) * W, (0.5 - y / w * 0.5) * H, w];
}

/* ---------------------------------------------------------------- the Nearfield

   On screen a dolly is geometry. In the ear it is AIR. That is the whole reason the score
   has to know where the camera is: a piece that dives toward something and does not change
   what the room sounds like has told the eye it is moving and told the ear it is not, and
   the ear is the one that decides whether you believe it.

   prox is derived from the camera's ACTUAL position this frame against the real ellipsoid
   surfaces, not from a copy of the path or a schedule keyed to T. It cannot drift out of
   agreement with the picture, because it is computed from the picture.

   Exact ellipsoid distance, by the same bisection the bake uses. The radial approximation
   flatters elongated clouds by a wide margin at close range, and close range is the only
   range this number matters at. */
let ellCols = null;
function buildEllipsoids() {
  ellCols = G.galaxies.map(g => {
    const [ax, ay, az] = g.rot || [0, 0, 0];
    const cx = Math.cos(ax), sx = Math.sin(ax), cy = Math.cos(ay), sy = Math.sin(ay);
    const cz = Math.cos(az), sz = Math.sin(az);
    const r = [
      [cy * cz, -cy * sz, sy],
      [cx * sz + sx * sy * cz, cx * cz - sx * sy * sz, -sx * cy],
      [sx * sz - cx * sy * cz, sx * cz + cx * sy * sz, cx * cy],
    ];
    return { cols: [0, 1, 2].map(c => [r[0][c], r[1][c], r[2][c]]), r3: g.r3 || [g.r, g.r, g.r], p: g.p };
  });
}
const surfD = new Float32Array(10);
function nearfield(camPos) {
  if (!ellCols) buildEllipsoids();
  let dMin = Infinity, near = 0;
  for (let i = 0; i < ellCols.length; i++) {
    const e = ellCols[i], a = e.r3;
    const d = [camPos[0] - e.p[0], camPos[1] - e.p[1], camPos[2] - e.p[2]];
    const l = [
      e.cols[0][0] * d[0] + e.cols[0][1] * d[1] + e.cols[0][2] * d[2],
      e.cols[1][0] * d[0] + e.cols[1][1] * d[1] + e.cols[1][2] * d[2],
      e.cols[2][0] * d[0] + e.cols[2][1] * d[1] + e.cols[2][2] * d[2],
    ];
    const q = Math.hypot(l[0] / a[0], l[1] / a[1], l[2] / a[2]);
    let dist;
    if (q <= 1) dist = -(1 - q) * Math.min(a[0], a[1], a[2]);
    else {
      const f = lam => (a[0] * l[0]) ** 2 / (a[0] * a[0] + lam) ** 2
                     + (a[1] * l[1]) ** 2 / (a[1] * a[1] + lam) ** 2
                     + (a[2] * l[2]) ** 2 / (a[2] * a[2] + lam) ** 2 - 1;
      let lo = 0, hi = 1;
      while (f(hi) > 0 && hi < 1e14) hi *= 2;
      for (let k = 0; k < 40; k++) { const m = 0.5 * (lo + hi); if (f(m) > 0) lo = m; else hi = m; }
      const lam = 0.5 * (lo + hi);
      const ft = [0, 1, 2].map(k => a[k] * a[k] * l[k] / (a[k] * a[k] + lam));
      dist = Math.hypot(l[0] - ft[0], l[1] - ft[1], l[2] - ft[2]);
    }
    surfD[i] = dist;
    if (dist < dMin) { dMin = dist; near = i; }
  }
  /* Peaks around 0.58 on the old rim path and about 0.92 at the bottom of the fall. The
     1.8 exponent is what keeps the rim quiet: a linear ramp would have the piece leaning
     on the listener for its whole length instead of once. */
  const prox = Math.pow(Math.max(0, Math.min(1, (850 - dMin) / 670)), 1.8);
  return { prox, dSurf: dMin, near };
}

const scoreState = {
  T: 0, year: 2010, ended: false, galaxies: [], ignitions: [],
  prox: 0, dSurf: 1e9, near: 0, veil: 0,
};
function feedScore(year, yi, camPos) {
  const A = agg(yi), heat = growth(yi);
  const nf = nearfield(camPos);
  scoreState.T = T; scoreState.year = year; scoreState.ended = ended;
  scoreState.prox = nf.prox; scoreState.dSurf = nf.dSurf; scoreState.near = nf.near;
  scoreState.veil = veil;
  scoreState.galaxies.length = 0;
  for (const g of G.galaxies) {
    scoreState.galaxies.push({
      id: g.id, name: g.name, alive: A.gal[g.id],
      growth: heat[g.id], lit: A.gal[g.id] >= 34,
    });
  }
  scoreState.ignitions.length = 0;
  for (const fl of (G.filaments || [])) {
    if (year < fl.born) continue;
    const ig = (year - fl.born) / 1.1;
    /* The bridge count travels with the event, so a weld between two clouds that share 188
       people can be the largest thing in the score and one that shares four can be a tick.
       Cross-modal honesty: the strand's brightness and the partial's weight are the same
       number, so what you hear and what you see are the same claim. */
    if (ig < 1) scoreState.ignitions.push({ a: fl.a, b: fl.b, progress: ig, n: fl.n | 0 });
  }
  score.update(scoreState);
}
