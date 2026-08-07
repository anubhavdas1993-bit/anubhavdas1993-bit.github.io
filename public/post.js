/* Post chain: bright pass -> separable blur -> additive composite, plus vignette and grain.

   This replaces the per-book radial sprite from the Canvas version, which drew a gradient
   behind every diamond and read as a sticker rather than as light. Here the scene is rendered
   to a half-float target, everything above a threshold is extracted, blurred once at quarter
   resolution and once at sixteenth, and added back. Bright clusters bloom TOGETHER, which is
   what light actually does and what makes a dense galaxy read as luminous rather than as a
   hundred separate glows. */

import { program, makeFBO, FS_VS } from './glx.js';

const BRIGHT_FS = `#version 300 es
precision highp float;
in vec2 uv;
uniform sampler2D u_src;
uniform float u_threshold;
uniform float u_knee;
out vec4 frag;
void main(){
  vec3 c = texture(u_src, uv).rgb;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  // soft knee, so the bloom fades in around the threshold instead of switching on
  float k = clamp((l - u_threshold + u_knee) / (2.0 * u_knee), 0.0, 1.0);
  float w = max(l - u_threshold, 0.0);
  w = mix(k * k * u_knee, w, step(u_threshold + u_knee, l));
  frag = vec4(c * (l > 1e-5 ? w / l : 0.0), 1.0);
}`;

const BLUR_FS = `#version 300 es
precision highp float;
in vec2 uv;
uniform sampler2D u_src;
uniform vec2 u_dir;      // texel-sized step, one axis at a time
out vec4 frag;
void main(){
  // 9-tap gaussian collapsed to 5 samples using linear filtering between texel pairs
  vec3 c = texture(u_src, uv).rgb * 0.2270270270;
  c += texture(u_src, uv + u_dir * 1.3846153846).rgb * 0.3162162162;
  c += texture(u_src, uv - u_dir * 1.3846153846).rgb * 0.3162162162;
  c += texture(u_src, uv + u_dir * 3.2307692308).rgb * 0.0702702703;
  c += texture(u_src, uv - u_dir * 3.2307692308).rgb * 0.0702702703;
  frag = vec4(c, 1.0);
}`;

const COMP_FS = `#version 300 es
precision highp float;
in vec2 uv;
uniform sampler2D u_scene;
uniform sampler2D u_bloomA;
uniform sampler2D u_bloomB;
uniform float u_bloom;
uniform float u_grain;
uniform float u_grainCell;
uniform float u_grainPhase;
uniform float u_vignette;
uniform float u_exposure;
uniform float u_mired;       // white balance, negative cold, positive warm
uniform float u_lift;        // pre-curve floor lift: faint stars drown inside the medium
uniform float u_halation;    // amber-normalised wide bloom, 0 when the tight bloom is bound
uniform vec2  u_texel;       // one device pixel, for grain cells that are device-honest
out vec4 frag;

float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

/* The shoulder.

   ACES-ish tonemaps are normalised so that some finite input maps to exactly 1.0. This one
   never was, and it crosses 1.0 at input 7.24 and then HARD CLIPS: everything from 7.24
   upward is the same flat white. Stacked ignition cores land well past that, so the two
   moments in the piece that must roll off like film — 2016 and 2024 — were the two that
   flattened into UI. The fix is one constant: divide by curve(11.0), which moves true white
   from 7.24 to 11.0. Nothing below the shoulder changes perceptibly (the factor is 0.989);
   what changes is that a detonation now has four stops of roll-off above it instead of a
   ceiling. Paper white becomes a thing the picture can EARN, and paperwhite audit asserts
   that only the two authored windows ever earn it. */
const float FILMIC_NORM = 0.98888;   // = 1.0 / curve(11.0)

void main(){
  vec3 c = texture(u_scene, uv).rgb;
  vec3 wide = texture(u_bloomB, uv).rgb;
  c += (texture(u_bloomA, uv).rgb * 0.62 + wide * 0.38) * u_bloom;

  /* HALATION. On film the halo around a highlight is warmer than the highlight, because the
     light scattered back off the base has been through the emulsion twice. Only the WIDE
     bloom carries it, and only after being normalised so the tint adds warmth without adding
     exposure. Forced to zero when the quality ladder binds the tight bloom into u_bloomB,
     because tinting the tight bloom amber is a coloured fringe on every star, not halation. */
  if (u_halation > 0.001) {
    float wl = dot(wide, vec3(0.2126, 0.7152, 0.0722));
    c += vec3(1.00, 0.72, 0.42) * wl * u_halation;
  }

  /* THE GRADE, in order, and the order is the grammar.

     Lift first, PRE-curve. Arrival's fog logic: a faint star seen through a medium does not
     get darker than the medium. Without it the floor is pure black and the field reads as
     points pasted onto nothing rather than points inside something. */
  c += u_lift;

  /* Exposure. ONE change across the whole piece: 0.78 at the cold open, opening to 1.0 by
     the time the world exists, dead flat through everything that matters, and +0.31 of a
     stop over the exhale. The camera is allowed to admit to exactly one exposure change,
     and the detonations are not it: they are SOURCES getting brighter, which is a fact
     about 2016 and 2024. An auto-exposure pump would make them a fact about the camera. */
  c *= u_exposure;

  /* White balance, in mired, moving only under cover of event and never more than 2 per
     second. Cold at the open because the early years are memory; neutral through the fall;
     warm at the reveal because that is now and now has a body in it. Applied as a channel
     ratio rather than a hue rotation so the committed palette cannot drift off itself. */
  c *= vec3(1.0 + u_mired * 0.0060, 1.0 + u_mired * 0.0008, 1.0 - u_mired * 0.0055);

  /* The tonemap, and the reason it is applied twice.

     Run per channel, this curve compresses the brightest channel hardest, so a bright sage
     cluster loses its green before it loses its brightness and every dense core in the piece
     converges on the same white. That is the standard failure of per-channel tonemapping and
     it is fatal HERE specifically, because the committed palette IS the information: sage is
     climate, rust is private capital, and a reader who cannot tell them apart in the densest
     year is reading a picture of nothing.

     So the curve is also applied to LUMINANCE alone and the result scaled back onto the
     original ratios, which preserves hue exactly, and the two are mixed. Two thirds toward
     hue preservation keeps the palette legible in the cores; the remaining third of
     per-channel keeps the very brightest highlights from staying stubbornly coloured, which
     is what real film does when it finally does clip. */
  vec3 perCh = FILMIC_NORM * (c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14);
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float lt = FILMIC_NORM * (l * (2.51 * l + 0.03)) / (l * (2.43 * l + 0.59) + 0.14);
  vec3 hueSafe = c * (lt / max(l, 1e-5));
  c = mix(perCh, hueSafe, 0.66);

  vec2 d = uv - 0.5;
  c *= 1.0 - u_vignette * dot(d, d) * 1.65;

  /* Grain, so the near-black holds together instead of banding.

     Device-honest cells: derived from gl_FragCoord over the device pixel ratio, so grain is
     the same PHYSICAL size on a retina screen and a projector rather than half the size on
     one of them. Coarse early and fine late, which is photochemical memory: the past is a
     grainier stock. Luminance-weighted so bright cores go glassy instead of sandy, and the
     phase is a uniform so a still can freeze it. */
  vec2 cell = gl_FragCoord.xy / max(u_grainCell, 0.5);
  float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c += (hash(cell + u_grainPhase) - 0.5) * u_grain * (1.0 - 0.75 * clamp(lum, 0.0, 1.0));

  frag = vec4(max(c, 0.0), 1.0);
}`;

export function createPost(gl) {
  const bright = program(gl, FS_VS, BRIGHT_FS, 'bright');
  const blur = program(gl, FS_VS, BLUR_FS, 'blur');
  const comp = program(gl, FS_VS, COMP_FS, 'composite');
  const vao = gl.createVertexArray();     // no attributes, but WebGL2 needs one bound

  let scene = null, a1 = null, a2 = null, b1 = null, b2 = null, W = 1, H = 1;

  function alloc(w, h) {
    for (const t of [scene, a1, a2, b1, b2]) if (t) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb); }
    W = w; H = h;
    scene = makeFBO(gl, w, h);
    const w4 = Math.max(1, w >> 2), h4 = Math.max(1, h >> 2);
    const w8 = Math.max(1, w >> 4), h8 = Math.max(1, h >> 4);
    a1 = makeFBO(gl, w4, h4); a2 = makeFBO(gl, w4, h4);
    b1 = makeFBO(gl, w8, h8); b2 = makeFBO(gl, w8, h8);
  }

  function pass(prog, target, binds, setup) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fb : null);
    gl.viewport(0, 0, target ? target.w : W, target ? target.h : H);
    gl.useProgram(prog.p);
    gl.bindVertexArray(vao);
    binds.forEach((t, i) => {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, t);
    });
    setup && setup(prog);
    gl.disable(gl.BLEND);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  return {
    resize(w, h) { alloc(w, h); },

    /* bind before drawing the scene */
    begin() {
      gl.bindFramebuffer(gl.FRAMEBUFFER, scene.fb);
      gl.viewport(0, 0, scene.w, scene.h);
      gl.clearColor(0.0235, 0.0235, 0.0235, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
    },

    /* run the chain and present */
    /* `wide` controls the second, sixteenth-resolution blur that gives the broad halo. It is
       four extra passes for a soft glow most viewers could not name, so it is the first thing
       to shed when frames are late. Without it the quarter-res bloom carries the composite
       alone and the picture is very slightly tighter, not obviously poorer. */
    end({ bloom = 1.0, grain = 0.028, grainCell = 1.3, time = 0, grainPhase = null,
          vignette = 0.55, threshold = 0.62, wide = true,
          exposure = 1.0, mired = 0.0, lift = 0.0, halation = 0.0 } = {}) {
      pass(bright, a1, [scene.tex], p => {
        gl.uniform1i(p.u.u_src, 0);
        gl.uniform1f(p.u.u_threshold, threshold);
        gl.uniform1f(p.u.u_knee, 0.35);
      });
      // quarter-res blur, two axes
      pass(blur, a2, [a1.tex], p => {
        gl.uniform1i(p.u.u_src, 0); gl.uniform2f(p.u.u_dir, 1 / a1.w, 0);
      });
      pass(blur, a1, [a2.tex], p => {
        gl.uniform1i(p.u.u_src, 0); gl.uniform2f(p.u.u_dir, 0, 1 / a1.h);
      });
      // sixteenth-res blur for the wide halo, fed from the quarter-res result
      if (wide) {
        pass(blur, b1, [a1.tex], p => {
          gl.uniform1i(p.u.u_src, 0); gl.uniform2f(p.u.u_dir, 1 / b1.w, 0);
        });
        pass(blur, b2, [b1.tex], p => {
          gl.uniform1i(p.u.u_src, 0); gl.uniform2f(p.u.u_dir, 0, 1 / b1.h);
        });
      }

      pass(comp, null, [scene.tex, a1.tex, wide ? b2.tex : a1.tex], p => {
        gl.uniform1i(p.u.u_scene, 0);
        gl.uniform1i(p.u.u_bloomA, 1);
        gl.uniform1i(p.u.u_bloomB, 2);
        gl.uniform1f(p.u.u_bloom, bloom);
        gl.uniform1f(p.u.u_grain, grain);
        /* 12 Hz, not per-frame. Grain that re-rolls every frame contributes its full
           amplitude to any inter-frame difference metric — measured, about 80% of what
           perceptual.py was reading as motion was the grain re-rolling. Photochemical grain
           does not update at 120Hz either; it updates per exposed frame. */
        gl.uniform1f(p.u.u_grainPhase, grainPhase != null ? grainPhase : Math.floor(time * 12) * 0.618034);
        gl.uniform1f(p.u.u_vignette, vignette);
        gl.uniform1f(p.u.u_grainCell, grainCell * Math.max(1, W / 1280));
        gl.uniform1f(p.u.u_exposure, exposure);
        gl.uniform1f(p.u.u_mired, mired);
        gl.uniform1f(p.u.u_lift, lift);
        /* Quality tier 2 sheds the wide blur and binds the TIGHT bloom as u_bloomB to keep
           the composite honest. Halation must force itself to zero there: tinting the tight
           bloom amber is not halation, it is a coloured fringe on every point in the frame. */
        gl.uniform1f(p.u.u_halation, wide ? halation : 0.0);
        gl.uniform2f(p.u.u_texel, 1 / W, 1 / H);
      });
      gl.bindVertexArray(null);
    },

    get sceneFBO() { return scene; },
  };
}
