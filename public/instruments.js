/* instruments.js — S18. The heading tape, the velocity readout, and (bank permitting)
   the horizon ladder. Every needle is a pure function of the camera frame and T; there
   is no state in this module beyond the canvas handle. That is what makes a still a
   still (app.js __still) and a scrub exact.

   Laws (spec §3): hairlines and B612 Mono only; marks accrete — a domain is an
   unlabeled tick until nameArr crosses ~0.5; middle third belongs to the data, so the
   tape hugs the top edge and the ladder sits at 66% height and yields above T=0.955.

   Ladder decision (S18 measurements log): bank_pp_deg = 3.91 >= 2.0 -- IN. */

const DEG = 180 / Math.PI;
const TAPE_SPAN = 60;        // degrees visible each side of the caret
const TAPE_FRAC = 0.42;      // tape width as a fraction of canvas width
const TAPE_PAD = 5;          // css px of gutter each side of a tape label's ink
/* Overlap fraction at which a tape label is fully suppressed. labels.js normalises overlap
   by the shorter box's width, which is right for its 2D scatter -- a quarter-covered label
   out in the field is still three-quarters readable. It under-reports badly on the tape,
   where every name shares one baseline: two monospace strings whose boxes meet by a fifth
   are not a fifth unreadable, they are interleaved glyphs. So the tape reads the same
   geometric overlap through a steeper ramp. Still continuous, still no threshold. */
const TAPE_FUSE = 0.22;

/* How much two boxes overlap, 0 (clear) to 1 (coincident) -- the same definition and the
   same reason as labels.js's overlap(): continuous in both positions, so the output can be
   multiplied into an alpha and is never compared against a threshold that a drifting label
   can straddle. */
function overlap(a, b) {
  const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (ox <= 0 || oy <= 0) return 0;
  return Math.min(1, (ox / Math.min(a.w, b.w)) * (oy / Math.min(a.h, b.h)));
}

export function createInstruments(canvas) {
  const ctx = canvas.getContext('2d');
  let W = 1, H = 1, dpr = 1;

  function resize(w, h, d) {
    W = Math.round(w * d); H = Math.round(h * d); dpr = d;
    canvas.width = W; canvas.height = H;
  }

  /* Signed bearing of world point p from the camera, degrees. Positive = right of
     forward, in the camera's own horizontal plane (right = fwd x up). */
  function bearing(f, p) {
    const dx = p[0] - f.pos[0], dy = p[1] - f.pos[1], dz = p[2] - f.pos[2];
    const len = Math.hypot(dx, dy, dz) || 1e-9;
    const d = [dx / len, dy / len, dz / len];
    const r = [f.fwd[1] * f.up[2] - f.fwd[2] * f.up[1],
               f.fwd[2] * f.up[0] - f.fwd[0] * f.up[2],
               f.fwd[0] * f.up[1] - f.fwd[1] * f.up[0]];
    const x = d[0] * r[0] + d[1] * r[1] + d[2] * r[2];
    const zf = d[0] * f.fwd[0] + d[1] * f.fwd[1] + d[2] * f.fwd[2];
    return Math.atan2(x, zf) * DEG;
  }

  /* Horizon roll: world up projected into the image plane vs camera up — the same
     definition gates.json's angular.roll.max carries. */
  function rollDeg(f) {
    const w = [0, 1, 0];
    const k = w[0] * f.fwd[0] + w[1] * f.fwd[1] + w[2] * f.fwd[2];
    const p = [w[0] - k * f.fwd[0], w[1] - k * f.fwd[1], w[2] - k * f.fwd[2]];
    const l = Math.hypot(...p) || 1e-9;
    const u = [p[0] / l, p[1] / l, p[2] / l];
    const c = Math.max(-1, Math.min(1,
      u[0] * f.up[0] + u[1] * f.up[1] + u[2] * f.up[2]));
    const cr = [f.up[1] * u[2] - f.up[2] * u[1], f.up[2] * u[0] - f.up[0] * u[2],
                f.up[0] * u[1] - f.up[1] * u[0]];
    const s = Math.sign(cr[0] * f.fwd[0] + cr[1] * f.fwd[1] + cr[2] * f.fwd[2]) || 1;
    return s * Math.acos(c) * DEG;
  }

  function drawTape(st) {
    const cx = W / 2, ty = Math.round(H * 0.055);
    const px = (W * TAPE_FRAC) / TAPE_SPAN;
    ctx.strokeStyle = 'rgba(239,231,218,.13)'; ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx - W * TAPE_FRAC / 2, ty); ctx.lineTo(cx + W * TAPE_FRAC / 2, ty);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(239,231,218,.52)';
    ctx.beginPath(); ctx.moveTo(cx, ty - 4 * dpr); ctx.lineTo(cx, ty + 4 * dpr); ctx.stroke();
    const fpx = 9.5 * dpr, base = ty + 14 * dpr;
    ctx.font = `${fpx}px "B612 Mono"`; ctx.textAlign = 'center';
    /* Fade-on-overlap, the tape's copy of labels.js's Commandment 10: a crowded name DIMS,
       it is never deleted and never nudged off its own bearing (the bearing IS the reading).
       Ten domains on a tape 42% of the width cluster hard once most of them are visible, and
       drawn raw they fused into one string -- "geopoltechprivatecapitalmarkets..." -- which
       is the defect. Two properties this has to keep:

         no per-frame memory -- `placed` is born and dies inside this one call and is walked
         in fixed galaxy-index order, so the tape stays a pure function of (frame, T): a
         still is a still and a scrub backward lands the type where it was;

         continuous in position -- the clash multiplies into alpha, it is never a threshold.
         The clash a neighbour exerts is scaled by that neighbour's OWN presence k = on*fade,
         which is what stops a name drifting in at the edge of the span (fade ramping up from
         0, so it is not yet visible) from popping the name beside it out at full strength.
         dim/shutdown is deliberately NOT in k: it scales every label together, so folding it
         in would only weaken crowding relief exactly where the tape is already dimmest. */
    const placed = [];
    st.galaxies.forEach((g, i) => {
      let rel = bearing(st.f, g.p);
      if (Math.abs(rel) > TAPE_SPAN) return;
      let mx = cx + rel * px;
      if (st.lens) mx = st.lens.warp1d(mx, W);           // Task 8
      const on = st.nameArr ? st.nameArr[i] : 1;         // 0..1 accretion
      const edge = Math.abs(rel) / TAPE_SPAN;
      const fade = edge < 0.72 ? 1 : Math.max(0, 1 - (edge - 0.72) / 0.28);
      /* Reverse boot order (spec §4.4): the tape dims from T=0.982, the ladder is
         already gone by its own T<0.955 law above, and the caret (velocity readout,
         app.js) dims last of all -- staggered rather than a single binary cut. */
      const shut = st.shutdown ? Math.min(1, (st.T - 0.982) / 0.014) : 0;
      const dim = 1 - 0.55 * shut;
      /* S18 §5b: the tape testifies. Real per-year accretion rate for climate/energy
         only (st.galRate is 0 for every other galaxy, so this is silent elsewhere). */
      const rate = st.galRate ? st.galRate[i] : 0;
      ctx.strokeStyle = `rgba(239,231,218,${Math.min(0.92,
        (0.18 + 0.14 * on + 0.28 * rate) * fade * dim)})`;
      ctx.beginPath(); ctx.moveTo(mx, ty - 3 * dpr); ctx.lineTo(mx, ty + 3 * dpr); ctx.stroke();
      if (on > 0.05) {
        const flare = on < 1 ? (1 - Math.abs(on - 0.5) * 2) * 0.4 : 0;   // birth flare
        const name = g.name.toLowerCase();
        const tw = ctx.measureText(name).width + 2 * TAPE_PAD * dpr;
        const box = { x: mx - tw / 2, y: base - fpx, w: tw, h: fpx + 4 * dpr };
        const k = on * fade;                              // this label's own presence, 0..1
        let clash = 0;
        for (const p of placed) {
          clash = Math.max(clash, Math.min(1, overlap(box, p) / TAPE_FUSE) * p.k);
        }
        placed.push({ ...box, k });
        ctx.fillStyle = `rgba(239,231,218,${Math.min(0.92,
          (0.52 * on + flare) * fade * dim) * (1 - clash)})`;
        ctx.fillText(name, mx, base);
      }
    });
  }

  function drawLadder(st) {
    if (st.T >= 0.955) return;                 // yields to Line B's band (law)
    const rl = -rollDeg(st.f) / DEG;           // radians, screen sense
    const cx = W / 2, cy = H * 0.66, len = W * 0.065, gap = W * 0.018;
    ctx.save(); ctx.translate(cx, cy); ctx.rotate(rl);
    ctx.strokeStyle = `rgba(239,231,218,${st.shutdown ? 0.18 : 0.30})`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(-len - gap, 0); ctx.lineTo(-gap, 0);
    ctx.moveTo(gap, 0); ctx.lineTo(len + gap, 0);
    ctx.moveTo(-len - gap, 0); ctx.lineTo(-len - gap, 4 * dpr);
    ctx.moveTo(len + gap, 0); ctx.lineTo(len + gap, 4 * dpr);
    ctx.stroke(); ctx.restore();
  }

  function draw(st) {
    ctx.clearRect(0, 0, W, H);
    if (st.hidden) return;
    drawTape(st);
    if (st.ladder) drawLadder(st);
  }

  return { resize, draw };
}
