/* Layer 4: the data. Motes and filaments.

   The whole architecture rests on one fact: baked positions never change. So every mote lives
   in a static GPU buffer uploaded once, and the entire animation — which motes exist this
   year, how they ignite, how bright they burn, the caption assembling — is uniforms evaluated
   in the vertex shader. There is no per-frame CPU work proportional to mote count. That is
   what removes the frame-rate ceiling the Canvas 2D version had.

   Motes ignite IN PLACE rather than flying in from outside the frame. The old inbound
   animation read as a diagram assembling itself at a centre point, which is wrong for a
   camera that is travelling. A galaxy should condense where it is and you should arrive at it. */

import { program, buffer, attrib } from './glx.js';

const TYPE = { dust: 0, course: 1, person: 2, place: 3, book: 4 };

const VS = `#version 300 es
precision highp float;

in vec3  a_pos;
in vec3  a_col;
in vec4  a_meta;   // x: birth year, y: seed 0..1, z: type, w: size base
in vec2  a_cap;    // caption target in NDC
in float a_capOn;   // < 0 = not a caption point; 0..1 = this point's WORD, in reading order
in float a_gal;    // galaxy index 0..9, or -1 for unclassified dust

uniform mat4  u_viewProj;
uniform float u_year;
uniform float u_capMix;
uniform float u_sizeScale;   // viewportH / (2 tan(fov/2)), in device px
uniform float u_time;
uniform float u_settle;
uniform float u_heat[10];
/* S18 §5b. Per-galaxy gain, default 1.0 for every galaxy: the climate/energy act's
   growth term. No separate halo term exists in this shader to multiply -- heat already
   modulates ignite directly (below) -- so the gain rides the same site, on the whole
   ignite value rather than just the heat term, because "the pair visibly outgrows the
   field" (spec §5b) has to hold for a mote that arrived years ago and isn't currently
   hot, not only for one still igniting. */
uniform float u_galGain[10];
uniform float u_dpr;
uniform float u_veil;        // 0..1, attenuates TRANSIENTS only. Never positions.
uniform float u_ext;         // aerial extinction strength, 0 outside the dive
uniform float u_extFall;     // e-folding depth of the medium, world units
uniform float u_extNear;     // nothing nearer than this is attenuated at all
/* THE COLD OPEN. One mote is allowed to exist before the world does.

   Everything in this shader is gated on the age variable below, which is a function of
   the year, and at
   T=0 the year is 2010.0 and nothing has been born yet: the piece would open on a
   correctly empty frame. The cold open needs exactly one object burning against that
   black, so the hero is addressed by index and given its own phase, which overrides the
   birth gate for it and for nothing else. Six lines, and they buy the piece an opening
   instead of a wait. */
uniform float u_heroIdx;     // < 0 disables the whole mechanism
uniform float u_heroP;       // that mote's own ignition phase, 0..1

out vec3  v_col;
flat out int v_type;
out float v_alpha;
out float v_ignite;
out float v_resolve;
out float v_white;           // over-unity excess: how far past bone this arrival is
out float v_glint;           // books, bloom stage only: the four-point cross

const float TAU = 6.28318530718;

void main() {
  float birth = a_meta.x;
  float seed  = a_meta.y;
  int   type  = int(a_meta.z + 0.5);
  float sizeB = a_meta.w;

  bool isCap = a_capOn >= 0.0 && u_capMix > 0.002;
  bool isHero = u_heroIdx >= 0.0 && abs(float(gl_VertexID) - u_heroIdx) < 0.5;

  // stagger, so a year lands as a sequence of events rather than one synchronised shower
  float age = u_year - birth - seed * 0.40;
  // the hero's clock is its own during the cold open, and the record's ever after
  if (isHero && u_heroP > 0.0) age = max(age, u_heroP * 1.10);

  if (age < 0.0 && !isCap) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);   // off-clip, cheapest possible reject
    gl_PointSize = 0.0;
    return;
  }

  /* -------------------------------------------------- STRIKE, BLOOM, SETTLE

     One envelope, three acts, and the reason it is three rather than one curve is that a
     match does not fade in. It catches, it flares wider than it will ever be again, and
     then it settles to an ember that never quite holds still.

       strike  p < 0.10   a fifth of final size, six times the emission, and a two-beat
                          flicker that is a function of the seed, so it is deterministic:
                          scrub back and the same mote stutters the same way.
       bloom   p < 0.45   overshoots to 1.35x size at four times emission. This is the
                          stage the glint rides.
       settle             the ember. Scintillation at seed-spread irrational rates so no
                          two motes ever share a period and the field never pulses as one.

     Duration carries MASS. A book takes 1.1 years to settle and barely scintillates; a
     person takes 0.28 and shimmers. That is not decoration: it is the difference between
     a thing you read for a month and a person you met once, expressed as light. */
  float dur = type == 4 ? 1.10 : type == 3 ? 0.90 : type == 1 ? 0.32 : 0.28;
  float p   = clamp(age / dur, 0.0, 1.0);

  float strike = 1.0 - smoothstep(0.0, 0.10, p);
  float bloom  = smoothstep(0.02, 0.16, p) * (1.0 - smoothstep(0.16, 0.45, p));
  float flick  = 0.55 + 0.45 * sin((p / 0.10) * TAU * 2.0 + seed * TAU);

  float sizeMul = mix(1.0, 0.20, strike) * (1.0 + 0.35 * bloom);
  float emitMul = 1.0 + strike * (5.0 + 2.0 * seed) * flick + bloom * 3.0;

  /* During the cold open the hero is not one object among many, it is the only object and
     it is the exposure reference: the aperture is stopped down four stops around it, so it
     has to carry the frame on its own. Two and a half times the size and three times the
     emission is what makes a three pixel point at 1120 units read as a thing that has just
     caught fire. Applied only while u_heroP is live, which is only during the open. */
  if (isHero && u_heroP > 0.0) {
    sizeMul *= 2.5;
    emitMul *= 3.0;
  }

  /* Mass is stillness. A book's arrival wobble is a quarter of a person's, because a book
     that shook itself into place would read as weightless. */
  float wobAmp = type == 4 ? 1.5 : 6.0;
  float ease = 1.0 - pow(1.0 - p, 4.0);
  float wob  = (1.0 - ease) * wobAmp;
  vec3 pos = a_pos + vec3(
      sin(seed * TAU) * wob,
      cos(seed * TAU * 1.7) * wob,
      sin(seed * TAU * 2.3) * wob);

  vec4 clip = u_viewProj * vec4(pos, 1.0);

  /* The caption assembles in CLIP space, after projection, so the letters stay crisp no
     matter where the camera is. Blending in world space would smear them with perspective. */
  if (isCap) {
    /* Word by word, in reading order. u_capMix runs 0 to 1 over the whole line, and each
       word's own progress is that with its position subtracted, so the first word is fully
       home before the last has begun to move. Eased out, so each word SETTLES rather than
       arriving at constant speed and stopping dead. */
    vec2 ndc = clip.xy / max(clip.w, 1e-4);
    float w = clamp((u_capMix * 1.55 - a_capOn * 0.55), 0.0, 1.0);
    float m = 1.0 - pow(1.0 - w, 3.0);
    ndc = mix(ndc, a_cap, m);
    clip = vec4(ndc, 0.0, 1.0);
  }
  gl_Position = clip;

  float viewZ = max(clip.w, 1.0);
  // a galaxy adding a lot this year burns; a large settled one sits cool
  float heat = a_gal >= 0.0 ? u_heat[int(a_gal)] : 0.0;
  float galGain = a_gal >= 0.0 ? u_galGain[int(a_gal)] : 1.0;

  /* The ember never holds perfectly still, and it holds stiller the heavier it is. The
     rates are irrational multiples of each other so the field never beats as one object. */
  float scint = type == 4 ? 0.02 : type == 0 ? 0.045 : 0.03;
  float br = 1.0 + scint * sin(u_time * (0.61803 + seed * 1.7) * u_settle + seed * TAU);

  float px = sizeB * sizeMul * br * u_sizeScale / viewZ * u_dpr;
  /* The cap opens for a hot book and closes again. A 44px point is a Hubble diffraction
     spike waiting to happen; a 44px point at rest is a blob. */
  float cap = (type == 4) ? mix(30.0, 44.0, bloom) : 30.0;
  px = clamp(px, 0.0, cap);
  if (isCap) px = (1.4 + 1.1 * clamp(u_capMix * 1.55 - a_capOn * 0.55, 0.0, 1.0)) * u_dpr;
  gl_PointSize = px;

  // fade the very smallest points out instead of letting them alias into fizz
  float small = smoothstep(0.35, 1.4, px / u_dpr);

  /* THE BREATH OF THE MEDIUM. Additive blending has no depth ordering by construction:
     every mote adds, so the far side of the field and the near side stack into the same
     white. Attenuating with depth through an invented medium puts the ordering back, and
     it is the same physics that makes a distant ridge blue. Ramped by the dive and
     identically zero at the reveal, where the whole field has to be legible at once. */
  float ext = 1.0 - u_ext * (1.0 - exp(-max(0.0, viewZ - u_extNear) / u_extFall));

  v_type = type;
  /* The veil attenuates the FLASH and nothing else. Flicking through 2016 at four chapters
     a second must not strobe, and the answer is not to move anything or to skip anything:
     it is to turn the transient down and leave the world exactly where it is. */
  float veilAtt = 1.0 - 0.72 * u_veil;
  v_ignite = (((1.0 - p) * veilAtt) + heat * 0.35) * galGain;
  v_col = a_col;
  /* Emission falls off as a mote resolves. A point light that keeps its full intensity while
     growing to thirty pixels stops being a star and becomes a white blob: near books were
     clipping to pure white and swallowing their own shape. A resolved object is not a point
     source, so dim it as it gets big. */
  v_resolve = 1.0 / (1.0 + max(0.0, px / u_dpr - 6.0) * 0.16) * ext;
  v_white = clamp((emitMul - 1.0) * 0.42, 0.0, 1.0) * veilAtt;
  v_glint = (type == 4) ? bloom * veilAtt : 0.0;
  v_alpha = small * (isCap ? (0.25 + 0.75 * clamp(u_capMix * 1.55 - a_capOn * 0.55, 0.0, 1.0)) : 1.0);
}`;

const FS = `#version 300 es
precision highp float;

in vec3  v_col;
flat in int v_type;
in float v_alpha;
in float v_ignite;
in float v_resolve;
in float v_white;
in float v_glint;

uniform float u_bookGain;

out vec4 frag;

const vec3 BONE = vec3(0.937, 0.906, 0.855);

void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float r = length(q);
  float a = 1.0;

  if (v_type == 4) {
    // book: a diamond. sharp, because books are the spine and must read as drawn objects
    float d = abs(q.x) + abs(q.y);
    a = 1.0 - smoothstep(0.72, 1.0, d);
    /* THE GLINT. A screen-axis four-point cross, on books, during the bloom stage only,
       for well under a second. This is Hubble's point-spread grammar rather than a lens
       flare: it is what a real instrument does to a source too bright for its aperture,
       and because it appears ONLY while a book is arriving it reads as an event and never
       as decoration. A permanent starburst on every diamond would be a sticker. */
    if (v_glint > 0.001) {
      float cross = max(0.0, 1.0 - abs(q.x) * 7.0) + max(0.0, 1.0 - abs(q.y) * 7.0);
      cross *= max(0.0, 1.0 - r * 0.85);
      a += cross * v_glint * 0.35;
    }
  } else if (v_type == 3) {
    // place: ring. filled versus hollow is carried in the colour alpha at bake time
    a = 1.0 - smoothstep(0.62, 1.0, r);
  } else if (v_type == 1) {
    /* course: an open square. THE FOURTH MARK, and it exists because the key has always
       promised four and this shader has always drawn three -- person, course and dust all
       fell through to the soft dot below, so two of the four rows in #hudRows described a
       shape that appeared nowhere on screen. A legend is a contract about what the reader
       is looking at, and half of this one was fiction.

       Square rather than a second ring: places already own hollow-and-round, and at
       SIZE.course 3.4 against place 5.0 a small ring beside a smaller ring is one shape
       twice. The two products give a band -- outside edge minus inside edge -- so it reads
       as an outline at the settled size instead of filling into a blob. */
    float d = max(abs(q.x), abs(q.y));
    a = (1.0 - smoothstep(0.60, 0.96, d)) * smoothstep(0.30, 0.52, d);
  } else {
    // everything else: soft round falloff, no hard edge
    a = 1.0 - smoothstep(0.0, 1.0, r);
    a *= a;
  }
  if (a <= 0.003) discard;

  /* Emission, not a stuck-on halo. Books are brighter and go above 1.0 so the bright pass
     picks them up and the bloom is ONE coherent glow over the scene. People emit too, at
     lower intensity: light is not a books-only property. */
  /* THE SETTLED FIELD IS DIM, and this is the correction that took the third act back.

     2024 holds 2,097 objects. Rendered at the old emission they stacked additively into a
     white mass with no hue and no texture: the densest year in the record read as a blown
     highlight, which is to say it read as nothing. The message of that year is DENSITY, and
     density has to arrive as more points, not as more white. So a settled object emits about
     a third of what it used to and the count does the talking.

     This is the register the spec asks for in one number. Instrumentation, not a music
     visualiser: a field of embers with a few things burning in it. */
  float emit = (v_type == 4) ? u_bookGain
             : (v_type == 3) ? 0.52
             : (v_type == 2) ? 0.21
             : (v_type == 1) ? 0.15 : 0.11;
  emit *= 1.0 + v_ignite * 2.2;   // flares as it arrives, then settles
  emit *= v_resolve;

  /* LIGHT THAT COOLS.

     Eight lines, and the highest-leverage eight in the renderer. Everything arriving is
     white-hot and cools into the hue it will keep, because that is what light does and
     because the committed palette is already a blackbody ramp from bone through amber to
     rust: nobody had lit it.

     What it buys, beyond being true: SHAPE RESOLVES FROM LIGHT. A diamond at the moment of
     strike is a formless white point. As it cools, its own edge condenses out of its glow.
     Nothing moves, nothing fades in, and an object appears.

     And it buys the third act back. The blowout was every settled cluster sitting at bone
     because bone was where the emission put it. Now bone is EARNED, briefly, by arrival,
     and 2,097 motes landing in 2024 are amber and slate and sage that happen to be
     bright, rather than a white smear where a year used to be. */
  vec3 col = mix(v_col, BONE, clamp(v_white, 0.0, 1.0) * 0.7);

  frag = vec4(col * emit * a * v_alpha, a * v_alpha);
}`;

/* ---------------------------------------------------------------- THE LOOM

   Filaments used to be GL_LINES, and GL_LINES is one DEVICE pixel wide on every
   implementation that bothers, which is HALF A CSS PIXEL at DPR2. The web did not read
   small because there were too few threads or because their alpha was too low; it read
   small because it was rasterised at half the size of the smallest thing a reader's eye is
   given to work with. That is a geometry problem and no alpha number fixes it.

   So each segment is now an instanced screen-space quad: four vertices from gl_VertexID,
   extruded perpendicular to the segment's direction IN PIXEL SPACE, at a width the owner
   picks on his own phone. Per instance {a_p0, a_p1, a_meta, a_ext} is 48 bytes, ~366
   strands x 2 = ~35KB uploaded once. Nothing here is per-frame CPU work; it is the same
   static-VBO-plus-uniforms architecture the motes use.

   THE NEAR-PLANE CLIP IS MANDATORY, not defensive. Hardware line clipping used to handle
   this for free and it no longer applies: the dive flies THROUGH the field, so segments
   routinely straddle the camera plane, and a vertex at w <= 0 projects to garbage that
   smears a bone streak across the whole frame. Both endpoints behind: reject. One behind:
   slide it forward along the segment to w = eps and keep the visible part.

   THE ALPHA LAW IS INVERTED FROM WHAT IT WAS, and the old one was backwards on purpose by
   accident. It read 0.10 + min(0.20, n/1500), so a bridge carrying more people gave every
   one of its strands MORE alpha -- density arriving as more white, which is law 7 with the
   sign flipped. Now settled alpha is C / max(live, 8): the cable's luminance saturates by
   about eight strands and everything after that arrives as width and as count. */
const RVS = `#version 300 es
precision highp float;
in vec3 a_p0;
in vec3 a_p1;
in vec4 a_meta;   // born, alpha, fil, seed
in vec4 a_ext;    // overshoot, ring, hero, half (0 = anchor at p0, 1 = anchor at p1)
uniform mat4  u_viewProj;
uniform vec2  u_viewport;   // DEVICE pixels
uniform float u_year;
uniform float u_widthPx;    // core width in DEVICE pixels: CSS width x DPR, resolved on the CPU
uniform float u_veil;
uniform float u_runners;    // 1 = runner heads; 0 = the condense-in-place fallback
/* Gain on the pioneer's re-trace. 1 ships. It is a GAIN rather than a flag because the kill
   path HANDOFF-4 specifies is graduated -- halve it, and only delete it if halving is not
   enough -- and because the only way to measure what the re-trace contributes to the frame
   is to render the same frame twice with this at 1 and at 0. The total delta at the bottom
   of the fall is dominated by the dive, so an absolute threshold there scores the camera. */
uniform float u_retrace;
uniform float u_filBright[12];
out float v_a;
out float v_edge;
out float v_anchor;
void main() {
  float y = a_meta.x;
  float ig = clamp((u_year - y) / 1.1, 0.0, 1.0);
  float master = step(2013.0, u_year);
  if (ig <= 0.0 || master <= 0.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0); v_a = 0.0; v_edge = 1.0; v_anchor = 1.0; return;
  }

  int vid = gl_VertexID;                 // 0..3 of a TRIANGLE_STRIP quad
  float t = float(vid >> 1);             // 0 -> p0 end, 1 -> p1 end
  float s = float(vid & 1) * 2.0 - 1.0;  // -1 / +1 side

  /* ---- THE ARRIVAL GRAMMAR.

     SUPPRESSION. The detonations belong to the motes. 2016 and 2024 are the two moments
     this piece permits paper white, and a web that flares through them is a second event
     competing with the one the film is about; strands born inside those windows arrive
     pre-settled instead. After 2025.8 the exhale owns the frame and nothing new may flash
     in it. Keyed on u_year, not on the born year: it is about where the CAMERA is.

     The argument order in step() reads backwards and is deliberate. step(edge, x) is
     1 when x >= edge, so step(abs(u_year - 2016.0), 0.4) is 1 exactly when the year sits
     within 0.4 of 2016 -- the window, expressed without a branch. */
  float sup = 1.0
    - step(abs(u_year - 2016.0), 0.4)
    - step(abs(u_year - 2024.0), 0.4)
    - step(2025.8, u_year);
  sup = clamp(sup, 0.0, 1.0);

  /* THE LOTTERY, spent here. a_ext.x is min(1, 30/strikesThatYear), baked. The strand is
     always drawn; this rations only the overshoot, so 2024's hundred arrivals read as a
     surge of individuals rather than as rain. */
  float strike = a_ext.x * sup * pow(1.0 - ig, 2.0) * 2.2;

  /* THE LANDING RE-TRACE. One strand in the whole record carries a_ext.z: filament 0's
     rank 0, the 2018 pioneer, the single member of a 188-person weld who was present when
     the camera reaches the bottom. It re-traces at arrival brightness in a window 0.15
     years wide around 2020 and is otherwise identically zero. It is the most intimate image
     in the film and it must never read as a third detonation -- the gate for that is
     measured in perceptual.py, not asserted here. */
  float retrace = u_retrace * a_ext.z * exp(-pow((u_year - 2020.0) / 0.15, 2.0));
  float flare = strike + retrace;

  vec4 cA = u_viewProj * vec4(a_p0, 1.0);
  vec4 cB = u_viewProj * vec4(a_p1, 1.0);

  /* RUNNER HEADS. The person's mote flares and the thread RUNS OUT from it in both
     directions, rather than the whole strand appearing at once. The person sits where the
     two instances meet, so each instance shortens toward it: at h = 0 the segment is a
     point on the mote, at h = 1 it has reached its anchor. delta 0.35 years, which at the
     film's pacing is a stroke rather than a crawl.

     Done in clip space before the near-plane clip, so a strand that is being drawn short
     is tested for the near plane at the length it is actually drawn at.

     u_runners == 0 forces h to 1 and the strand condenses whole. That is the shipped kill
     path for HANDOFF-4's first Loom gate: same VBO, one uniform, no rebuild. */
  float h = mix(1.0, clamp((u_year - y) / 0.35, 0.0, 1.0), step(0.5, u_runners));
  if (a_ext.w < 0.5) cA = mix(cA, cB, 1.0 - h);   // person at p1: pull the anchor end in
  else               cB = mix(cB, cA, 1.0 - h);   // person at p0: pull the anchor end in

  float eps = 1e-4;
  if (cA.w < eps && cB.w < eps) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0); v_a = 0.0; v_edge = 1.0; v_anchor = 1.0; return;
  }
  if (cA.w < eps) { float f = (eps - cA.w) / (cB.w - cA.w); cA = mix(cA, cB, f); }
  if (cB.w < eps) { float f = (eps - cB.w) / (cA.w - cB.w); cB = mix(cB, cA, f); }

  // centred device-pixel space: ndc * 0.5 * viewport, so one unit is one device pixel
  vec2 pA = cA.xy / cA.w * 0.5 * u_viewport;
  vec2 pB = cB.xy / cB.w * 0.5 * u_viewport;
  vec2 dir = normalize(pB - pA + vec2(1e-5));
  vec2 nrm = vec2(-dir.y, dir.x);

  /* The head is 1.6x the core and no more, per HANDOFF-4's width budget, so flare is
     clamped for the WIDTH term while emission gets to use all of it. Width past 2.0 CSS px
     is the named forbidden lever; brightness is the one that stays available. */
  float halfW = 0.5 * u_widthPx * (1.0 + 0.6 * clamp(flare, 0.0, 1.0));

  vec4 clip = mix(cA, cB, t);
  vec2 px = mix(pA, pB, t) + nrm * s * halfW;
  clip.xy = px / (0.5 * u_viewport) * clip.w;
  gl_Position = clip;

  /* The veil attenuates the TRANSIENT and nothing else, exactly as it does for motes:
     flicking through a year that ignites forty strands must not strobe, and the answer is
     never to move or delete anything. */
  float veilAtt = 1.0 - 0.85 * u_veil;
  /* CONSTELLATION TRACING. Every strand carries the id of the bridge it belongs to, so
     asking "which of these threads touch climate tech" is one uniform array rather than a
     rebuild. Selecting dims the rest rather than hiding them: the shape of the whole web
     has to stay legible or the answer has no context to be an answer to. */
  v_a = a_meta.y * (0.35 + 0.65 * ig) * (1.0 + 2.0 * flare * veilAtt)
        * u_filBright[int(a_meta.z + 0.5)];
  v_edge = s;
  /* 0 at the galaxy anchor, 1 at the person. The taper is applied in the fragment shader
     and it has to be: a quad has vertices at t = 0 and t = 1 and NOWHERE BETWEEN, so a
     smoothstep evaluated here returns the same value at both ends and interpolates to a
     flat multiplier across the whole segment -- a uniform dimming wearing a taper's name. */
  v_anchor = (a_ext.w < 0.5) ? t : 1.0 - t;
}`;

const RFS = `#version 300 es
precision highp float;
in float v_a;
in float v_edge;
in float v_anchor;
out vec4 frag;
void main() {
  float edge = 1.0 - smoothstep(0.55, 1.0, abs(v_edge));
  /* x0.55 over the final 15% into each galaxy. Every strand of a bridge converges on the
     same two anchors, so without this the convergence points stack dozens of ribbons into
     one spot and push it through the bright-pass knee -- a bloom blob where a cable is
     supposed to enter a cloud. */
  float taper = mix(0.55, 1.0, smoothstep(0.0, 0.15, v_anchor));
  float a = v_a * edge * taper;
  if (a <= 0.002) discard;
  /* Premultiplied and drawn under blendFunc(ONE, ONE), which is the other half of the alpha
     law. Under the SRC_ALPHA blend the motes use, this same line would contribute bone * a * a
     -- luminance QUADRATIC in alpha, which is what made a weld strand worth 0.047 and made
     every attempt to fix the web by raising alpha behave so strangely. Premultiplied
     additive is linear in a, so C / live saturates the cable the way it is supposed to. */
  frag = vec4(vec3(0.937, 0.906, 0.855) * a, a);
}`;

/* ---------------------------------------------------------------- build */

/* TEN DOMAINS THAT ARE TEN COLOURS.

   The defect was not low saturation, which is what it looks like. It was hue CROWDING:
   five of the ten sat inside the 41 degree arc from 48 to 90, while 138 degrees of the
   wheel went unused, and AI & deep tech landed FOUR DEGREES from Geopolitics & security.
   Four of the forty-five pairs were under 20 dE. On a black additive field under a bright
   pass, that is one colour wearing two names, and no amount of extra chroma fixes a
   spacing problem.

   Buying the separation out of the empty part of the wheel instead means the closest pair
   goes 10.1 -> 27.7 dE while the palette gets QUIETER doing it: max C* falls 46.8 -> 40.0
   and nothing is darker than what already shipped. The register is unchanged. Only the
   spacing is.

   The L* floor is a property of this renderer and not a taste. The field is additive on
   black and 96% of motes draw at emit 0.11-0.21 (see the emit ramp below), so Lab's
   cheapest way to buy separation -- go dark -- is exactly the one trade unavailable here.
   A dark domain is an invisible one.

   All three constraints live in tools/check_palette.py, and they are measured at SOURCE:
   on screen these are mixed toward BONE by up to 0.7 on arrival and then graded, so the
   rendered separation is lower than 26.1. The contact sheet is the real check.

   THREE DECIMALS, NOT TWO, and the reason is measured. The design was solved in LCh and
   first written here at 2dp like the palette it replaces; quantisation alone cost 1.6 dE
   and pushed one domain 0.3 over the chroma ceiling. Precision is free and the gate is
   not, so the shipped numbers are quantised FIRST and measured after. */
const GC = [
  [0.479, 0.782, 0.618],   // 0  Climate tech            #7AC79E
  [0.809, 0.674, 0.413],   // 1  Energy                  #CEAC69
  [0.470, 0.695, 0.870],   // 2  AI & deep tech          #78B1DE
  [0.680, 0.853, 0.869],   // 3  Capital markets         #ADDADE
  [0.280, 0.571, 0.542],   // 4  Private capital         #47928A
  [0.869, 0.508, 0.496],   // 5  Startups & founders     #DE827E
  [0.517, 0.493, 0.596],   // 6  Geopolitics & security  #847E98
  [0.627, 0.475, 0.365],   // 7  Empire & history        #A0795D
  [0.533, 0.592, 0.399],   // 8  Talent & organisation   #889766
  [0.894, 0.713, 0.732],   // 9  Media & culture         #E4B6BB
];
const DUSTC = [0.66, 0.64, 0.60];

const SIZE = { dust: 2.2, course: 3.4, person: 2.8, place: 5.0, book: 8.2 };

/* How many strands the rope samples out of a bridge's members: cap = 6 + sqrt(n) * MULT.
   Measured against this record, the three candidates HANDOFF-4 puts on the owner's phone
   land at mults 2.18 / 3.18 / 4.37 for totals of 147 / 183 / 221 strands.

   The SHIPPED default stays 2.18. HANDOFF-4 names ~183 as the intended default, but it also
   names the choice as one the owner makes on his own phone, and that session has not
   happened. Picking it here would be answering a blocked question quietly. ?density= exists
   so the answer can be measured rather than guessed. */
const DENSITY = { 147: 2.18, 183: 3.18, 221: 4.37 };
const DENSITY_MULT = (() => {
  const q = +new URLSearchParams(location.search).get('density');
  return DENSITY[q] || 2.18;
})();

/* Tolerates both schemas: rev-2 emits p:[x,y,z]; rev-1 emitted x / yy / z-in-0..1. */
function posOf(m, depth) {
  if (m.p) return m.p;
  return [m.x, m.yy, ((m.z ?? 0.5) - 0.5) * depth];
}

export function createField(gl, G) {
  const depth = G.meta.depth || (G.meta.extent || 470) * 1.25;
  const motes = G.motes;
  const n = motes.length;

  const pos = new Float32Array(n * 3);
  const col = new Float32Array(n * 3);
  const meta = new Float32Array(n * 4);
  const gal = new Float32Array(n);
  const dustIdx = [];

  for (let i = 0; i < n; i++) {
    const m = motes[i];
    const p = posOf(m, depth);
    pos[i * 3] = p[0]; pos[i * 3 + 1] = p[1]; pos[i * 3 + 2] = p[2];
    const c = m.g && m.g.length ? GC[m.g[0]] : DUSTC;
    // hollow places are dimmer: read-about rather than been-there
    const k = (m.t === 'place' && !m.f) ? 0.55 : 1;
    col[i * 3] = c[0] * k; col[i * 3 + 1] = c[1] * k; col[i * 3 + 2] = c[2] * k;
    meta[i * 4] = m.y;
    meta[i * 4 + 1] = ((Math.sin(i * 127.1 + 311.7) * 43758.5453) % 1 + 1) % 1;
    meta[i * 4 + 2] = TYPE[m.t] ?? 0;
    meta[i * 4 + 3] = SIZE[m.t] ?? 2.5;
    gal[i] = (m.g && m.g.length) ? m.g[0] : -1;
    if (m.t === 'dust') dustIdx.push(i);
  }

  const cap = new Float32Array(n * 2);
  const capOn = new Float32Array(n).fill(-1);

  const prog = program(gl, VS, FS, 'field');
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const bPos = buffer(gl, pos), bCol = buffer(gl, col), bMeta = buffer(gl, meta);
  const bGal = buffer(gl, gal);
  const bCap = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, bCap);
  gl.bufferData(gl.ARRAY_BUFFER, cap, gl.DYNAMIC_DRAW);
  const bCapOn = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, bCapOn);
  gl.bufferData(gl.ARRAY_BUFFER, capOn, gl.DYNAMIC_DRAW);

  const A = k => gl.getAttribLocation(prog.p, k);
  attrib(gl, A('a_pos'), bPos, 3, gl.FLOAT);
  attrib(gl, A('a_col'), bCol, 3, gl.FLOAT);
  attrib(gl, A('a_meta'), bMeta, 4, gl.FLOAT);
  attrib(gl, A('a_cap'), bCap, 2, gl.FLOAT);
  attrib(gl, A('a_capOn'), bCapOn, 1, gl.FLOAT);
  attrib(gl, A('a_gal'), bGal, 1, gl.FLOAT);
  gl.bindVertexArray(null);

  /* ---- filaments: two INSTANCES per strand, positions baked from the members.
     The rope sampling, the cap, the step and the jittered endpoints are carried over from
     the GL_LINES build byte for byte. Only the alpha law and the primitive changed, so any
     difference the probe measures is attributable to one of those two and not to a quietly
     re-authored geometry. */
  /* PASS 1: choose the strands. Nothing is emitted yet, because the lottery in pass 2 needs
     to know how many strikes the whole record fires in a given year, and that is not knowable
     until every bridge has picked its members. */
  const picks = [];
  const strikesInYear = new Map();
  let fidx = -1;
  for (const f of (G.filaments || [])) {
    fidx++;
    const cap2 = Math.min(f.members.length,
                          Math.max(8, Math.round(6 + Math.sqrt(f.n) * DENSITY_MULT)));
    const step = f.members.length / cap2;
    for (let k = 0; k < cap2; k++) {
      const mi = f.members[Math.min(f.members.length - 1, (k * step) | 0)];
      const mm = motes[mi];
      if (!mm) continue;
      /* THE STRAND'S CLOCK IS ITS PERSON'S, and this is the whole of S11 in one line. It
         used to be f.born -- the year the bridge FIRST existed -- so the entire 36-strand
         weld rope lit at 2018 and the film's own destination showed a cable of 188 people
         that in 2020 contained exactly one of them. A 36x overstatement of the record, at
         the one moment the piece asks to be believed.

         members arrives year-sorted from build_graph.py, so an even step through it is a
         stratified sample and k is the strand's rank in arrival order. */
      picks.push({ f, fidx, mi, mm, rank: k, live: cap2 });
      const y = Math.round(mm.y);
      strikesInYear.set(y, (strikesInYear.get(y) || 0) + 1);
    }
  }

  /* PASS 2: emit. */
  const ip0 = [], ip1 = [], imeta = [], iext = [];
  let lit2020 = 0, weld2020 = 0, heroYear = 0;
  for (const pk of picks) {
    const { f, fidx: fi, mi, mm, rank, live } = pk;
    const A0 = G.galaxies[f.a], B0 = G.galaxies[f.b];
    const ap = A0.p || [A0.x, A0.y, ((A0.gz ?? 0.5) - 0.5) * depth];
    const bp = B0.p || [B0.x, B0.y, ((B0.gz ?? 0.5) - 0.5) * depth];
    /* Was 0.10 + min(0.20, f.n / 1500), which RAISED per-strand alpha with the bridge's
       size: a cable of 188 people made each of its threads brighter than a cable of four,
       so growth arrived as more white on every strand at once. Now the cable saturates by
       about eight strands and the rest of the record arrives as width and as count.
       The 0.30 ceiling never binds while cap2 has its own floor of 8; it is a rail, not a
       rule, and it is here so a future density mult below 3 cannot blow the frame out. */
    const alpha = Math.min(0.30, 0.85 / Math.max(live, 8));
    const fil = Math.min(11, fi);
    const born = mm.y;
    const mp = posOf(mm, depth);
    const h = i2 => ((Math.sin(mi * i2 + 11.3) * 43758.5453) % 1 + 1) % 1;

    /* ACCRETION RINGS. Early threads sit at the cable's core and later people wrap around
       it, so a cable that has been growing for eight years LOOKS like it: thin and tight in
       2018, thick and layered by 2026. sqrt because rank is a count and ring is a radius,
       and equal-area rings are what stop the outermost arrivals from bunching. */
    const ring = Math.sqrt(rank / Math.max(1, live));
    const jitter = s => (h(s) - 0.5) * (A0.r || 80) * 0.8 * (0.35 + 0.65 * ring);
    // a rope of offset strands, not a fan converging on two vertices
    const a = [ap[0] + jitter(3.1), ap[1] + jitter(5.7), ap[2] + jitter(9.1)];
    const b = [bp[0] + jitter(2.3), bp[1] + jitter(7.9), bp[2] + jitter(4.5)];
    const seed = h(13.7);

    /* THE LOTTERY. Every strand renders; only the OVERSHOOT is rationed. 2024 lands about a
       hundred arrivals on the weld alone, and a hundred simultaneous flares is rain, not a
       surge -- the eye reads a uniform shimmer and learns nothing. Capping concurrent
       overshoot at ~30 per year keeps the event legible as a burst of individuals.

       This is presentation triage and it must be labelled as such or it reads as a law-5
       edit: no strand is hidden, no count is changed, nothing is invented. The record is
       fully drawn; only the fireworks budget is shared out. */
    const overshoot = Math.min(1, 30 / Math.max(1, strikesInYear.get(Math.round(born)) || 1));

    /* THE PIONEER. Filament 0 is the weld -- filaments arrive sorted by -n, so index 0 is
       the 188-person climate/capital cable -- and its rank 0 is the earliest member of it,
       the 2018 thread that was the only one of the 188 present when the camera lands in
       2020. Task 8 gives this one strand its re-trace. */
    const hero = (fi === 0 && rank === 0) ? 1 : 0;
    if (hero) heroYear = born;

    if (born <= 2020) { lit2020++; if (fi === 0) weld2020++; }

    ip0.push(a[0], a[1], a[2]);    ip1.push(mp[0], mp[1], mp[2]);
    imeta.push(born, alpha, fil, seed);   iext.push(overshoot, ring, hero, 0);
    ip0.push(mp[0], mp[1], mp[2]); ip1.push(b[0], b[1], b[2]);
    imeta.push(born, alpha, fil, seed);   iext.push(overshoot, ring, hero, 1);
  }

  /* The numbers this session exists to make true, printed rather than asserted so a density
     change reports itself instead of throwing.

     BOTH counts are printed and they are different questions. The RECORD's count is over
     every member of every bridge; the DRAWN count is over the stratified sample the rope
     actually renders, which at the shipped density is 147 strands out of 365 members. The
     plan asked for "18 +- 2 lit at 2020" and the drawn figure is 13; 18 is the record's
     number, and the two only converge as density rises (13 / 14 / 17 at 147 / 183 / 221).
     Printing one of them alone is how a number gets quoted for fifteen years as though it
     meant the other thing.

     The weld's figure is 1 in BOTH columns at every density, which is the entire point of
     D1 and the one number that had to survive the sampling. */
  let rec2020 = 0, recWeld2020 = 0, ri = -1;
  for (const f of (G.filaments || [])) {
    ri++;
    for (const i of f.members) {
      if (motes[i] && motes[i].y <= 2020) { rec2020++; if (ri === 0) recWeld2020++; }
    }
  }
  console.info(`intake loom: ${picks.length} strands at density mult ${DENSITY_MULT} `
    + `(${ip0.length / 3} instances); at 2020 the record holds ${rec2020} members `
    + `(weld ${recWeld2020}) and the rope draws ${lit2020} (weld ${weld2020}); `
    + `pioneer born ${heroYear}; busiest year ${
      Math.max(...strikesInYear.values())} strikes`);
  const lineProg = program(gl, RVS, RFS, 'filament');
  const lvao = gl.createVertexArray();
  gl.bindVertexArray(lvao);
  const RA = k => gl.getAttribLocation(lineProg.p, k);
  const perInstance = (name, data, size) => {
    const loc = RA(name);
    attrib(gl, loc, buffer(gl, new Float32Array(data)), size, gl.FLOAT);
    // divisor 1: advance once per instance, not once per vertex. Without it every quad
    // reads the first strand's endpoints and the whole web collapses onto one segment.
    if (loc >= 0) gl.vertexAttribDivisor(loc, 1);
  };
  perInstance('a_p0', ip0, 3);
  perInstance('a_p1', ip1, 3);
  perInstance('a_meta', imeta, 4);
  perInstance('a_ext', iext, 4);
  gl.bindVertexArray(null);
  const instanceCount = imeta.length / 4;
  const lineCount = instanceCount;

  const heat = new Float32Array(10);
  const galGain = new Float32Array(10).fill(1);
  const filB = new Float32Array(12).fill(1);

  return {
    moteCount: n,
    lineCount,
    dustIdx,

    /* caption targets, in NDC, uploaded on resize only */
    setCaption(list) {
      cap.fill(0); capOn.fill(-1);
      for (const { i, x, y, phase } of list) {
        cap[i * 2] = x; cap[i * 2 + 1] = y; capOn[i] = phase ?? 0.5;
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, bCap); gl.bufferSubData(gl.ARRAY_BUFFER, 0, cap);
      gl.bindBuffer(gl.ARRAY_BUFFER, bCapOn); gl.bufferSubData(gl.ARRAY_BUFFER, 0, capOn);
    },

    draw({ viewProj, year, capMix, sizeScale, time, settle, heatArr, dpr, bookGain = 2.6,
           veil = 0, ext = 0, extFall = 1400, extNear = 260,
           heroIdx = -1, heroP = 0, filBright = null, galGain: galGainArr = null,
           viewport = null, widthPx = 2.6, runners = 1, retrace = 1 }) {
      gl.enable(gl.BLEND);
      gl.depthMask(false);
      gl.disable(gl.DEPTH_TEST);

      // filaments first, so motes sit in front of the threads that join them
      gl.useProgram(lineProg.p);
      gl.bindVertexArray(lvao);
      gl.uniformMatrix4fv(lineProg.u.u_viewProj, false, viewProj);
      gl.uniform1f(lineProg.u.u_year, year);
      if (lineProg.u.u_viewport) {
        gl.uniform2f(lineProg.u.u_viewport,
          viewport ? viewport[0] : gl.drawingBufferWidth,
          viewport ? viewport[1] : gl.drawingBufferHeight);
      }
      if (lineProg.u.u_widthPx) gl.uniform1f(lineProg.u.u_widthPx, widthPx);
      if (lineProg.u.u_veil) gl.uniform1f(lineProg.u.u_veil, veil);
      if (lineProg.u.u_runners) gl.uniform1f(lineProg.u.u_runners, runners);
      if (lineProg.u.u_retrace) gl.uniform1f(lineProg.u.u_retrace, retrace);
      if (filBright) filB.set(filBright.subarray ? filBright.subarray(0, 12) : filBright.slice(0, 12));
      else filB.fill(1);
      if (lineProg.u.u_filBright) gl.uniform1fv(lineProg.u.u_filBright, filB);
      /* PREMULTIPLIED additive for the ribbons, SRC_ALPHA additive for the motes. Two
         different blends because the two passes premultiply differently, and running the
         ribbons under SRC_ALPHA would square their alpha -- see the note in RFS. This is
         the half of the alpha-law fix that lives outside the shader. */
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, instanceCount);

      gl.blendFunc(gl.SRC_ALPHA, gl.ONE);          // additive: this is light
      gl.useProgram(prog.p);
      gl.bindVertexArray(vao);
      gl.uniformMatrix4fv(prog.u.u_viewProj, false, viewProj);
      gl.uniform1f(prog.u.u_year, year);
      gl.uniform1f(prog.u.u_capMix, capMix);
      gl.uniform1f(prog.u.u_sizeScale, sizeScale);
      gl.uniform1f(prog.u.u_time, time);
      gl.uniform1f(prog.u.u_settle, settle);
      gl.uniform1f(prog.u.u_dpr, dpr);
      gl.uniform1f(prog.u.u_bookGain, bookGain);
      gl.uniform1f(prog.u.u_veil, veil);
      gl.uniform1f(prog.u.u_ext, ext);
      gl.uniform1f(prog.u.u_extFall, extFall);
      gl.uniform1f(prog.u.u_extNear, extNear);
      gl.uniform1f(prog.u.u_heroIdx, heroIdx);
      gl.uniform1f(prog.u.u_heroP, heroP);
      heat.set(heatArr.subarray ? heatArr.subarray(0, 10) : heatArr.slice(0, 10));
      if (prog.u.u_heat) gl.uniform1fv(prog.u.u_heat, heat);
      if (galGainArr) galGain.set(galGainArr.subarray ? galGainArr.subarray(0, 10) : galGainArr.slice(0, 10));
      else galGain.fill(1);
      if (prog.u.u_galGain) gl.uniform1fv(prog.u.u_galGain, galGain);
      gl.drawArrays(gl.POINTS, 0, n);

      gl.bindVertexArray(null);
      gl.depthMask(true);
    },
  };
}
