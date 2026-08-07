/* The camera is a pure function of T, exactly like everything else on the page.
   It reads the baked path from graph.json and interpolates it. It is never simulated, never
   free, and never integrates velocity, which is what makes backward scrubbing exact and deep
   links reproducible.

   The reader gets a few degrees of look-around and nothing more. That is deliberate: the
   route is authored, and a free camera would mean no shot is guaranteed to land. */

import { m4, v3, catmull } from './glx.js';

const DEG = Math.PI / 180;
const smooth01 = x => { const t = x < 0 ? 0 : x > 1 ? 1 : x; return t * t * (3 - 2 * t); };
const reduced0 = x => (x < 0 ? 0 : x > 1 ? 1 : x);

/* Scalar uniform Catmull-Rom, identical in form to glx.js's vector one. */
const cr1 = (a, b, c, d, t) => {
  const t2 = t * t, t3 = t2 * t;
  return 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
};

/* Rotate a toward b along the great circle by fraction s. Falls back to a linear blend when
   the two are nearly parallel, where the sines underflow. */
function slerp(a, b, s) {
  const d = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
  const w = Math.acos(d);
  if (w < 1e-4) return a.slice();
  const sw = Math.sin(w), k0 = Math.sin((1 - s) * w) / sw, k1 = Math.sin(s * w) / sw;
  return [a[0] * k0 + b[0] * k1, a[1] * k0 + b[1] * k1, a[2] * k0 + b[2] * k1];
}

export function createCamera(meta, focus) {
  const path = (meta.campath || []).slice().sort((a, b) => a.t - b.t);
  if (!path.length) throw new Error('graph.json has no meta.campath');

  /* Where the material is. Looking purely along the tangent is what makes the motion steady,
     but it also means that while the camera runs out of the field and swings through the loop
     it is pointed at empty space: measured, roughly t=0.45 to t=0.75 had almost nothing in
     frame. So the view leans back toward the field whenever the tangent points away from it.

     A lean is an ANGULAR OFFSET, and an offset that changes slowly adds essentially nothing to
     the turn rate, which is what jitter actually is. That is why this is safe to do here and
     why it does not undo the path work. */
  const C = focus || [0, 0, 0];
  /* Zero. The lean existed to drag the view back toward the field while the camera flew
     through it on a tangent-following path. The camera is now an exterior glide that always
     looks at a single drifting focus, so the field is in frame by construction and any
     correction here would only add motion the bake did not author. Kept, at zero, because
     the next person to consider re-enabling it should read why it was a bad idea: a lean
     derived from live geometry rotates fastest exactly where the camera passes closest,
     which is the same singularity it was meant to compensate for. */
  const LEAN = 0;

  /* The lean direction is precomputed per waypoint and heavily smoothed ALONG THE PATH, then
     interpolated — rather than recomputed from the instantaneous camera position.

     That distinction is the whole thing. Direction-to-a-point rotates fastest when you are
     closest to the point, which is exactly where the loop passes, so a per-sample lean carried
     the same near-target singularity that made the original path swing. Smoothed over the
     waypoint sequence its rate is bounded by construction and no longer depends on how close
     the camera happens to be. */
  const LEANDIR = (() => {
    const rawDir = path.map(w => v3.norm(v3.sub(C, w.pos)));
    const gate = path.map(w => smooth01((v3.len(v3.sub(C, w.pos)) - 190) / 160));
    const R = 26;                                   // +/- 26 of 301 waypoints, about 1.7s
    const out = [];
    for (let i = 0; i < rawDir.length; i++) {
      let x = 0, y = 0, z = 0, g = 0, wsum = 0;
      for (let k = -R; k <= R; k++) {
        const j = Math.max(0, Math.min(rawDir.length - 1, i + k));
        const w = Math.exp(-(k * k) / (2 * (R / 2) * (R / 2)));
        x += rawDir[j][0] * w; y += rawDir[j][1] * w; z += rawDir[j][2] * w;
        g += gate[j] * w; wsum += w;
      }
      out.push({ dir: v3.norm([x, y, z]), gate: g / wsum });
    }
    return out;
  })();

  function leanAt(t) {
    const f = Math.max(0, Math.min(1, t)) * (LEANDIR.length - 1);
    const i = Math.min(LEANDIR.length - 2, f | 0), u = f - i;
    const a = LEANDIR[i], b = LEANDIR[i + 1];
    return { dir: v3.norm(v3.lerp(a.dir, b.dir, u)), gate: a.gate + (b.gate - a.gate) * u };
  }

  const view = m4.create(), proj = m4.create(), viewProj = m4.create();
  const skyView = m4.create(), skyViewProj = m4.create();

  // look-around, smoothed. Raw pointer position applied directly reads as a twitch.
  let lookX = 0, lookY = 0, tgtX = 0, tgtY = 0, lean = 0;

  /* Landscape and portrait need different vertical fields of view or the close passes clip,
     and the final reveal has to frame all ten galaxies in both. The bake solves and verifies
     each; if it emitted only one fov we widen vertically for portrait ourselves. */
  function fovBase(wp, aspect) {
    return (aspect < 1 ? (wp.fovPortrait ?? wp.fov) : (wp.fovLandscape ?? wp.fov)) ?? 42;
  }
  function fovToRad(base, wp, aspect) {
    if (aspect >= 1 || wp.fovPortrait != null) return base * DEG;
    // no portrait value baked: widen so the same horizontal extent still fits
    return 2 * Math.atan(Math.tan(base * DEG / 2) / Math.max(0.45, aspect));
  }

  /* Commandment 4, enforced on this side of the contract.

     fov used to be sampled from the NEAREST waypoint. With a constant fov that is invisible,
     which is exactly why it survived four revisions: the bug was masked by the data. The
     moment the bake animates fov, nearest-waypoint sampling ships it as a staircase — 301
     waypoints over the flight is a step roughly every 150ms, and a 9-degree fov move becomes
     sixty visible 0.15-degree jumps. A zoom that ticks is worse than no zoom.

     So fov is interpolated, and a varying fov track is only honoured when the bake declares
     schema 5, which is the version that promises it was verified for rate and return. An
     older graph.json with an accidental fov wobble is pinned flat rather than trusted. */
  const SCHEMA = meta.schema || 0;
  const fovVaries = path.some(w => w.fov !== path[0].fov || w.fovPortrait !== path[0].fovPortrait);
  const honourFov = !fovVaries || SCHEMA >= 5;
  if (fovVaries && !honourFov) {
    console.warn(`camera: graph.json declares schema ${SCHEMA} but animates fov; pinning fov flat. Re-bake at schema 5.`);
  }

  function raw(t) {
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    let i = 0;
    while (i < path.length - 2 && path[i + 1].t < t) i++;
    const a = path[i], b = path[Math.min(i + 1, path.length - 1)];
    const span = (b.t - a.t) || 1;
    const f = Math.max(0, Math.min(1, (t - a.t) / span));

    const p0 = path[Math.max(0, i - 1)], p1 = a, p2 = b, p3 = path[Math.min(path.length - 1, i + 2)];
    const pos = catmull(p0.pos, p1.pos, p2.pos, p3.pos, f);
    const look = catmull(p0.look, p1.look, p2.look, p3.look, f);

    /* fov rides the same Catmull-Rom as position, not a linear blend. Linear would be
       continuous but its DERIVATIVE steps at every waypoint, and a zoom is judged entirely by
       the smoothness of its rate: a fov whose speed ticks 300 times reads as a mechanism. */
    const fovL = honourFov
      ? cr1(p0.fovLandscape ?? p0.fov, p1.fovLandscape ?? p1.fov, p2.fovLandscape ?? p2.fov, p3.fovLandscape ?? p3.fov, f)
      : (path[0].fovLandscape ?? path[0].fov);
    const fovP = honourFov
      ? cr1(p0.fovPortrait ?? p0.fov, p1.fovPortrait ?? p1.fov, p2.fovPortrait ?? p2.fov, p3.fovPortrait ?? p3.fov, f)
      : (path[0].fovPortrait ?? path[0].fov);

    /* Blend the authored (tangent) direction toward the field. The weight rises smoothly as
       the tangent turns away, so a frame already looking at the material is left alone and
       one looking into the void is pulled back. Renormalised, never a hard clamp. */
    const tan = v3.norm(v3.sub(look, pos));
    const L = leanAt(t);
    const cosA = tan[0] * L.dir[0] + tan[1] * L.dir[1] + tan[2] * L.dir[2];
    const sep = Math.acos(Math.max(-1, Math.min(1, cosA)));
    /* No angle gate. Keying the lean on the current angle made its strength a function of a
       quantity that is itself swinging, which put the abruptness straight back in. min(sep, ..)
       is already self-limiting: if the camera is nearly facing the field there is little to
       rotate through, so the lean quietly does nothing without needing to be switched off. */
    const want = Math.min(sep, LEAN * L.gate);
    const dir = want > 1e-4 ? slerp(tan, L.dir, want / sep) : tan;

    return {
      pos,
      look: v3.add(pos, v3.scale(dir, 2600)),
      // up is interpolated linearly and renormalised: Catmull-Rom on a unit vector can
      // overshoot past the sphere and produce a visible twist through a banked arc
      up: v3.norm(v3.lerp(p1.up, p2.up, f)),
      wp: f < 0.5 ? a : b,
      fovL, fovP,
    };
  }

  /* Orientation is averaged over a window IN T, not over time.

     Jitter is not how fast the view turns, it is how abruptly the turn rate changes. A box
     filter across a slice of the path removes those corners. Doing it in T rather than
     temporally is what keeps the camera a pure function of one scalar: backward scrubbing
     stays exact, a deep link reproduces its frame, and nothing depends on frame rate or on
     how the reader arrived at this value of T. Temporal smoothing would break all three.

     Position is deliberately NOT smoothed. The curve is already continuous, and averaging it
     would cut the corner on the pass through Private capital, which is the one shot that has
     to stay exactly where the bake put it. */
  /* Wide. The intended motion is a 6.6 deg/s pan, which at a 46s autoplay is a wavelength of
     many seconds, so a window of +/-1.6s removes everything faster than the intent without
     touching the intent itself. It has to be this wide because the lean toward the field is
     computed per sample and its own rate of change is what produced the residual spikes;
     smoothing the RESULT is indifferent to where the abruptness came from. */
  const SMOOTH = 0.035;
  const TAPS = [-1, -0.72, -0.44, -0.2, 0, 0.2, 0.44, 0.72, 1];
  const WEIGHT = [0.043, 0.075, 0.108, 0.132, 0.144, 0.132, 0.108, 0.075, 0.043];

  function sample(t) {
    const c = raw(t);
    let fx = 0, fy = 0, fz = 0, ux = 0, uy = 0, uz = 0;
    for (let k = 0; k < TAPS.length; k++) {
      const s = TAPS[k] === 0 ? c : raw(t + TAPS[k] * SMOOTH);
      const f = v3.norm(v3.sub(s.look, s.pos));
      const w = WEIGHT[k];
      fx += f[0] * w; fy += f[1] * w; fz += f[2] * w;
      ux += s.up[0] * w; uy += s.up[1] * w; uz += s.up[2] * w;
    }
    const fwd = v3.norm([fx, fy, fz]);
    return {
      pos: c.pos,
      look: v3.add(c.pos, fwd),
      up: v3.norm([ux, uy, uz]),
      wp: c.wp,
      fovL: c.fovL, fovP: c.fovP,
    };
  }

  return {
    /* pointer in [-1,1]. Kept tiny: this is presence, not control.

       `snap` collapses the smoothing immediately, and __still is the only caller that uses
       it. Without it a still inherits whatever the smoothed look-around happened to be
       carrying when the pointer last moved, and two calls to __still with identical
       arguments differ by about 0.22 display units: small, and a violation of the one
       promise the whole architecture rests on. */
    setLook(nx, ny, snap) { tgtX = nx; tgtY = ny; if (snap) { lookX = nx; lookY = ny; } },

    update(dt, reduced) {
      if (reduced) { lookX = lookY = 0; return; }
      /* Slow. The mouse is presence, not control, and at the previous follow rate a normal
         hand movement added its own motion on top of the flight, which is part of what read
         as jitter. Frame-rate independent, so it behaves the same at 30 and at 120. */
      const k = 1 - Math.pow(0.06, dt);
      lookX += (tgtX - lookX) * k;
      lookY += (tgtY - lookY) * k;
    },

    /* Returns matrices for this frame. `aspect` = w/h. */
    /* The Lean-In arms only at the destination, and it arms over half a second so it does
       not appear under a hand that is already moving. */
    setLean(v) { lean = reduced0(v); },

    frame(T, aspect, reduced) {
      const s = sample(reduced ? 1 : T);
      const fov = fovToRad(aspect < 1 ? s.fovP : s.fovL, s.wp, aspect);

      let fwd = v3.norm(v3.sub(s.look, s.pos));
      let eye = s.pos;
      if (!reduced && (lookX || lookY)) {
        /* Rotate the LOOK TARGET around the camera rather than rotating the whole basis, so
           the horizon stays level and the banked `up` from the path is preserved. */
        const right = v3.norm(v3.cross(fwd, s.up));
        const up = v3.cross(right, fwd);
        const ax = lookX * 3.2 * DEG, ay = lookY * 2.0 * DEG;
        fwd = v3.norm(v3.add(fwd, v3.add(v3.scale(right, Math.tan(ax)), v3.scale(up, -Math.tan(ay)))));

        /* THE LEAN-IN, and only at rest.

           During the flight the look-around is rotation and nothing else: presence, not
           control. At the destination it also gains a POSITIONAL component, 34 units right
           and 21 up, which is 2.4% of the reveal radius and about 1.4 degrees of true
           differential parallax between the near and far clouds.

           Rotation alone moves a picture. Translation moves the OBJECTS RELATIVE TO EACH
           OTHER, and that is the difference between looking at a photograph of a thing and
           being in a room with it. It costs under 1.2 deg/s of induced rate, and it is off
           entirely under reduced motion, where the whole point is that nothing moves. */
        if (lean > 0.001) {
          eye = v3.add(eye, v3.add(v3.scale(right, lookX * 34 * lean),
                                   v3.scale(up, -lookY * 21 * lean)));
        }
      }
      const at = v3.add(eye, fwd);

      // near/far sized from the field so precision stays sane at close passes
      const far = Math.max(4000, v3.len(eye) * 3 + 3000);
      m4.perspective(proj, fov, aspect, 1.2, far);
      m4.lookAt(view, eye, at, s.up);
      m4.mul(viewProj, proj, view);

      // sky is rotation-only, so translation never moves it
      m4.rotationOnly(skyView, view);
      m4.mul(skyViewProj, proj, skyView);

      return { view, proj, viewProj, skyView, skyViewProj, pos: eye, fwd, up: s.up, fov, far };
    },

    /* how fast the camera is moving at T, in world units per unit T. Used to drive the
       foreground streak layer and to sanity-check the bake's pacing. */
    speedAt(T) {
      const e = 0.004;
      const a = sample(Math.max(0, T - e)).pos, b = sample(Math.min(1, T + e)).pos;
      return v3.len(v3.sub(b, a)) / (2 * e);
    },

    pathLength: path.length,
  };
}
