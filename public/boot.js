/* boot.js — S18. The sealed cabin, the checklist, the canopy.

   One rule from the page's own engine: this is chrome over an already-running frame,
   never a gate in front of it (app.js begin() — "No gate. The page starts itself").
   The boot clock `b` is a plain accumulated-seconds scalar advanced by update(dt) from
   the main loop, so __still can pin it and a paused tab does not fast-forward it.

   States: 'sealed' -> 'ready' -> 'opening' -> 'film'; or 'skipped' from anywhere.
   Deep links, reduced motion, stills and failure never see 'sealed' (spec §1 table). */

const LINES = [0.3, 1.2, 1.9, 2.4, 3.0, 3.4];   // seconds; #bl0..#bl5
const READY_AT = 3.8;                            // gate boot.ready.max = 4.0
const AUTO_ADVANCE = 3.0;                        // silent path for kiosk/no-input
const OPEN_S = 2.0;                              // canopy lift, matches the CSS 2s

export function createBoot({ kiosk, reduced, counts, onLaunch, initialSound = false }) {
  const el = id => document.getElementById(id);
  /* S18 task 9. A returning muter is never re-defaulted: the checklist's sound line
     seeds from the same 'ofd.sound' preference setSound() persists, so a reader who
     turned it on last time sees it already flipped this time. */
  let state = 'sealed', b = 0, readyFor = 0, soundOn = !!initialSound;

  /* The counts line is written from the data, not from HTML, so it cannot go stale. */
  const fmt = n => n.toLocaleString('en-US');
  el('blSources').textContent =
    ` ${fmt(counts.books)} books · ${fmt(counts.people)} people · ` +
    `${fmt(counts.courses)} courses · ${fmt(counts.places)} places`;
  el('bsv').textContent = soundOn ? 'on' : 'off';

  document.body.classList.add('boot');

  el('bl5').addEventListener('click', () => {
    soundOn = !soundOn;
    el('bsv').textContent = soundOn ? 'on' : 'off';
  });
  el('launch').addEventListener('click', () => launch(true));

  function launch(gesture) {
    if (state !== 'sealed' && state !== 'ready') return;
    state = 'opening';
    document.body.classList.remove('sealed');
    document.body.classList.add('opening');
    el('bootReady').classList.remove('on');
    for (const i of [0, 1, 2, 3, 4, 5]) el('bl' + i).classList.remove('on');
    onLaunch({ gesture: !!gesture, sound: soundOn && !!gesture });
    b = 0;
  }

  function finishOpen() {
    state = 'film';
    document.body.classList.remove('opening', 'boot');
  }

  return {
    update(dt) {
      if (state === 'skipped' || state === 'film') return;
      b += dt;
      if (state === 'sealed') {
        LINES.forEach((t, i) => { if (b >= t) el('bl' + i).classList.add('on'); });
        if (b >= READY_AT) { state = 'ready'; el('bootReady').classList.add('on'); }
      } else if (state === 'ready') {
        readyFor += dt;
        if (readyFor >= AUTO_ADVANCE) launch(false);
      } else if (state === 'opening') {
        if (b >= OPEN_S) finishOpen();
      }
    },
    /* Any non-boot path: deep link, reduced motion, still, failure. Removes every
       boot class so the glass is exactly the pre-S18 glass. */
    skip() {
      state = 'skipped';
      document.body.classList.remove('sealed', 'opening', 'boot');
    },
    pin() { this.skip(); },
    active() { return state === 'sealed' || state === 'ready' || state === 'opening'; },
    soundPref() { return soundOn; },
    probe() { return { state, b: +b.toFixed(2),
      sealed: document.body.classList.contains('sealed') }; },
  };
}
