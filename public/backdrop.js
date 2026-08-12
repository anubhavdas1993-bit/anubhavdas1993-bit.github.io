/* backdrop.js — depth layers 1, 2 and 3 of the flight.
 *
 *   1  sky      permanent starfield + galactic haze. infinite: rotates with the camera,
 *               never translates. the speedometer.
 *   2  deep     very distant, unresolvable nebulosity. slight parallax. gives a horizon.
 *   3  medium   interstellar dust through a large volume around the origin. full parallax.
 *               this is what fills the gaps between galaxies.
 *
 * Layer 4 (the ten galaxies, their motes, their filaments) belongs to the main renderer and
 * is drawn after this. This module never touches it.
 *
 * INTEGRITY CONSTRAINT (non-negotiable, see the design spec). Everything in this file is
 * invented atmosphere, not data. The page's credibility rests on everything shown being real,
 * so none of it may be mistakable for data:
 *   - no labels, ever
 *   - no resolvable shapes: every primitive is a smooth radial falloff with no edge and no core
 *   - nothing that reads as an eleventh galaxy: gas is broad and overlapping, never compact
 *   - nothing that clusters the way the ten do: dust and deep gas are Poisson-uniform, only
 *     smoothly modulated at scales far larger than a galaxy. There are no knots and no filaments.
 * Gas, dust and stars only.
 *
 * Procedural, deterministic, seeded. No network, no external assets. Everything is in static
 * GPU buffers; the whole per-frame animation is uniforms.
 *
 * API
 *   const backdrop = createBackdrop(gl, opts)
 *   backdrop.resize(w, h, dpr?)                      framebuffer pixels
 *   backdrop.draw({ view, proj, camPos, time, reduced,  // Float32Array(16), column-major
 *                   layers?, viewport?, resync? })
 *   backdrop.syncState()
 *   backdrop.dispose()
 *
 * Draw this FIRST, before the data. Depth test and depth write are off throughout, blending is
 * additive, and nothing is written to the depth buffer, so layer 4 is unaffected by it.
 * Every piece of GL state touched is restored; see the state contract further down for the one
 * place where that is a snapshot rather than a per-frame query, and why.
 *
 * Measured cost, Intel Iris Xe / ANGLE D3D11, all three layers, default counts:
 *   1280x800   0.67 ms      1920x1080   1.5 ms      2560x1440   2.7 ms
 * CPU submission is 0.10-0.16 ms of that. Method and caveats are in prototype/backdrop-test.html.
 */

/* ------------------------------------------------------------------ palette ------------- */
/* The committed palette. Do not re-derive. Linear-ish 0..1 from the shipped hex. */
const BONE  = [0.937, 0.906, 0.855]; // #EFE7DA
const AMBER = [0.753, 0.588, 0.376]; // #C09660
const SLATE = [0.494, 0.576, 0.678]; // #7E93AD
const RUST  = [0.706, 0.384, 0.235]; // #B4623C
const SAGE  = [0.400, 0.690, 0.541]; // #66B08A
const TEAL  = [0.369, 0.580, 0.565]; // #5E9490

const mix3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/* ------------------------------------------------------------------ prng ---------------- */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gaussian(rnd) {
  // Box-Muller, no cache: called at init only.
  let u = 0, v = 0;
  while (u === 0) u = rnd();
  while (v === 0) v = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

/* ------------------------------------------------------------------ shaders ------------- */

/* S18 §5. The lens: screen-space radial displacement r' = r - k/r-shaped pull toward the
 * mass. Applied to invented atmosphere only -- these two snippets are shared by every
 * layer's vertex shader (VS_WORLD covers the gas/deep/medium world-space points, VS_SKY
 * covers haze+star), so "the same law everywhere" (Task 8) is one definition, not four
 * copies that could drift apart. Data (field.js) never receives this uniform at all. */
const LENS_UNIFORM = 'uniform vec3 uLens;   // x,y in 0..1 screen space, z = strength k (0 disables)';
const LENS_WARP = `
  if (uLens.z > 0.0) {
    vec2 ndc = gl_Position.xy / gl_Position.w;
    vec2 c = uLens.xy * 2.0 - 1.0;
    vec2 d = ndc - c;
    float r = length(d) + 1e-4;
    float R = 0.42;                       // lens radius in NDC
    if (r < R) {
      float s = 1.0 - uLens.z * (1.0 - r / R) * (1.0 - r / R);
      ndc = c + d * s;
      gl_Position.xy = ndc * gl_Position.w;
    }
  }`;

/* World-space soft primitive (layers 2 and 3). Full parallax; layer 2 gets very little of it
 * simply by being ten times further out than the field. */
const VS_WORLD = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aCol;
layout(location=2) in vec4 aParam;   // x world radius, y alpha, z drift phase, w drift amplitude
uniform mat4 uView, uProj;
uniform float uHalfH;                // half the height of the CURRENT render target, in px
uniform float uMinPx, uMaxPx, uSoftPx;
uniform float uTime, uDrift, uIntensity;
${LENS_UNIFORM}
out vec3 vCol;
out float vAlpha;
void main(){
  vec3 p = aPos;
  float ph = aParam.z;
  // Drift of the medium. Amplitude is a few world units over ~200s periods: alive at close
  // range, invisible far away. uDrift is zeroed under prefers-reduced-motion.
  p += uDrift * aParam.w * vec3(
        sin(uTime*0.0310 + ph),
        sin(uTime*0.0237 + ph*1.7 + 1.3),
        sin(uTime*0.0191 + ph*2.3 + 2.7));
  vec4 vp = uView * vec4(p, 1.0);
  float d = max(-vp.z, 1e-4);
  vec4 clip = uProj * vp;
  // Layer 2 sits far beyond any sane far plane. Depth is irrelevant here (test and write are
  // both off) so clamp z into the frustum rather than lose the layer. Points behind the camera
  // still have w<0 and are still clipped.
  clip.z = clamp(clip.z, -abs(clip.w)*0.99999, abs(clip.w)*0.99999);
  gl_Position = clip;
${LENS_WARP}
  float px = 2.0 * aParam.x * uProj[1][1] * uHalfH / d;
  gl_PointSize = clamp(px, uMinPx, uMaxPx);
  // Fade out anything the camera is inside, so gas never washes the frame.
  float nearFade = smoothstep(0.0, 1.0, d / (aParam.x*1.7 + 1e-3));
  // Below uMinPx a primitive is drawn at uMinPx and dimmed instead. Rendering a half-pixel
  // point as a half-pixel point is what makes a moving dust field scintillate; holding a floor
  // on the footprint and paying for it in alpha does not.
  float subPx = min(1.0, px / uMinPx);
  // A clump that grows past uSoftPx is dimmed in proportion. Anything large enough to show its
  // own boundary is by definition a resolvable shape, and a resolvable shape in an invented
  // layer is the one thing this module is not allowed to produce.
  float bigFade = min(1.0, uSoftPx / max(px, 1e-3));
  vAlpha = aParam.y * uIntensity * nearFade * subPx * bigFade;
  vCol = aCol;
}`;

/* Sky (layer 1). Direction only: w = 0 puts every vertex at infinity, so the projection sees
 * pure rotation and camera translation cannot move it. This is the translation invariance,
 * enforced by the geometry rather than by remembering to zero a matrix. */
const VS_SKY = `#version 300 es
precision highp float;
layout(location=0) in vec3 aDir;
layout(location=1) in vec4 aCol;     // rgb + twinkle phase
layout(location=2) in vec4 aParam;   // x size, y alpha, z twinkle amp, w twinkle rate
uniform mat4 uView, uProj;
uniform float uHalfH, uPixelScale, uMinPx, uMaxPx;
uniform float uTime, uTwinkle, uIntensity;
uniform float uAngular;              // 0: size is device px (stars). 1: size is radians (haze).
${LENS_UNIFORM}
out vec3 vCol;
out float vAlpha;
void main(){
  vec3 d = mat3(uView) * aDir;                 // rotation only. translation is structurally absent.
  vec4 clip = uProj * vec4(d, 0.0);
  gl_Position = vec4(clip.xy, clip.w*0.99999, clip.w);
${LENS_WARP}
  float px = mix(aParam.x * uPixelScale, 2.0 * aParam.x * uProj[1][1] * uHalfH, uAngular);
  gl_PointSize = clamp(px, uMinPx, uMaxPx);
  float tw = 1.0 + uTwinkle * aParam.z * sin(uTime * aParam.w + aCol.a);
  vAlpha = aParam.y * uIntensity * tw * min(1.0, px / uMinPx);
  vCol = aCol.rgb;
}`;

/* Smooth radial falloff, zero value AND zero slope at the edge, so gas has no boundary and
 * cannot resolve into a shape. */
const FS_SOFT = `#version 300 es
precision mediump float;
in vec3 vCol;
in float vAlpha;
out vec4 oCol;
void main(){
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(c, c);
  if (r2 >= 1.0) discard;
  float f = 1.0 - r2;
  f = f * f * f;
  float a = vAlpha * f;
  oCol = vec4(vCol * a, a);
}`;

/* Star PSF: tight core plus a faint halo. */
const FS_STAR = `#version 300 es
precision mediump float;
in vec3 vCol;
in float vAlpha;
out vec4 oCol;
void main(){
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(c, c);
  if (r2 >= 1.0) discard;
  float f = 1.0 - r2;
  float f2 = f * f;
  float a = vAlpha * (f2 * f2 * f + 0.07 * f2);
  oCol = vec4(vCol * a, a);
}`;

const VS_FULL = `#version 300 es
void main(){
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

/* Upsample the half-res gas buffer. Ordered dither: additive gas on near-black is exactly the
 * case where 8-bit banding shows, and a banded sky reads as a gradient mesh, not a photograph. */
const FS_COMPOSITE = `#version 300 es
precision mediump float;
uniform sampler2D uTex;
uniform vec2 uInvRes, uOrigin;
out vec4 oCol;
void main(){
  vec3 c = texture(uTex, (gl_FragCoord.xy - uOrigin) * uInvRes).rgb;
  float n = fract(sin(dot(floor(gl_FragCoord.xy), vec2(12.9898, 78.233))) * 43758.5453);
  c += (n - 0.5) * (1.0 / 255.0);
  oCol = vec4(max(c, vec3(0.0)), max(max(c.r, c.g), c.b));
}`;

/* ------------------------------------------------------------------ gl helpers ---------- */
function compile(gl, type, src, label) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(s);
    gl.deleteShader(s);
    throw new Error('backdrop: ' + label + ' compile failed\n' + log);
  }
  return s;
}
function link(gl, vs, fs, label) {
  const p = gl.createProgram();
  gl.attachShader(p, vs);
  gl.attachShader(p, fs);
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(p);
    gl.deleteProgram(p);
    throw new Error('backdrop: ' + label + ' link failed\n' + log);
  }
  return p;
}
function uniforms(gl, prog, names) {
  const u = {};
  for (const n of names) u[n] = gl.getUniformLocation(prog, n);
  return u;
}

/* ------------------------------------------------------------------ generators ---------- */

/* An orthonormal basis around the galactic pole, so the band can be placed once and everything
 * else referred to it. */
function basisAround(axis) {
  const a = axis;
  let t = Math.abs(a[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  let e1 = [a[1] * t[2] - a[2] * t[1], a[2] * t[0] - a[0] * t[2], a[0] * t[1] - a[1] * t[0]];
  const l1 = Math.hypot(e1[0], e1[1], e1[2]);
  e1 = [e1[0] / l1, e1[1] / l1, e1[2] / l1];
  const e2 = [a[1] * e1[2] - a[2] * e1[1], a[2] * e1[0] - a[0] * e1[2], a[0] * e1[1] - a[1] * e1[0]];
  return [e1, e2];
}
function dirFrom(e1, e2, pole, sinb, lon) {
  const cb = Math.sqrt(Math.max(0, 1 - sinb * sinb));
  const c = Math.cos(lon) * cb, s = Math.sin(lon) * cb;
  return [
    e1[0] * c + e2[0] * s + pole[0] * sinb,
    e1[1] * c + e2[1] * s + pole[1] * sinb,
    e1[2] * c + e2[2] * s + pole[2] * sinb,
  ];
}

/* Layer 1a — stars.
 * Magnitude distribution is the real one: for a uniform slab of stars the number brighter than
 * flux F goes as F^-3/2, which is exactly what flux = u^(-2/3) gives for uniform u. So there
 * are thousands of near-invisible stars, a few hundred you notice, and about a dozen bright
 * ones. That asymmetry is the whole difference between a sky and a particle spray. */
function makeStars(rnd, n, pole) {
  const [e1, e2] = basisAround(pole);
  const STRIDE = 11;
  const buf = new Float32Array(n * STRIDE);
  const coreLon = rnd() * Math.PI * 2;
  for (let i = 0; i < n; i++) {
    // Direction. 52% belong to the disc population, concentrated on the band; the rest are halo.
    let sinb, lon;
    if (rnd() < 0.60) {
      sinb = clamp(gaussian(rnd) * 0.135, -0.999, 0.999);
      lon = rnd() < 0.30 ? coreLon + gaussian(rnd) * 0.55 : rnd() * Math.PI * 2;
    } else {
      sinb = rnd() * 2 - 1;
      lon = rnd() * Math.PI * 2;
    }
    const d = dirFrom(e1, e2, pole, sinb, lon);

    const u = Math.max(rnd(), 1e-7);
    const flux = Math.min(Math.pow(u, -0.66667), 46) / 46;

    // Colour: cool slate through bone to warm amber, then pulled hard back toward bone. Real
    // stars are nearly white to the eye; only the brightest show any tint at all.
    const ct = rnd();
    let col = ct < 0.5 ? mix3(SLATE, BONE, ct * 2) : mix3(BONE, AMBER, (ct - 0.5) * 2);
    col = mix3(col, BONE, 0.52 - 0.22 * flux);

    const o = i * STRIDE;
    buf[o] = d[0]; buf[o + 1] = d[1]; buf[o + 2] = d[2];
    buf[o + 3] = col[0]; buf[o + 4] = col[1]; buf[o + 5] = col[2];
    buf[o + 6] = rnd() * Math.PI * 2;                              // twinkle phase
    // Every star gets essentially the same footprint, because every star is a point source
    // through the same optics. Magnitude lives in alpha. Encoding it in the sprite size was
    // the first version and it undersamples the falloff, which threw away most of the light
    // in the faint stars and left the sky nearly empty.
    buf[o + 7] = 2.4 + 1.9 * Math.pow(flux, 0.55);                 // size, device px
    buf[o + 8] = 0.14 + 0.86 * Math.pow(flux, 0.80);               // alpha
    buf[o + 9] = 0.13 * Math.pow(flux, 0.40);                      // twinkle amp
    buf[o + 10] = 0.14 + rnd() * 0.72;                             // twinkle rate, rad/s
  }
  return buf;
}

/* Layer 1b — galactic haze.
 * Broad overlapping angular blobs concentrated on the band, with a dust lane cut through it by
 * withholding brightness near b = 0. This is what gives the sky structure to measure rotation
 * against; without it the starfield alone is too uniform to read as a reference. */
function makeHaze(rnd, n, pole) {
  const [e1, e2] = basisAround(pole);
  const STRIDE = 11;
  const buf = new Float32Array(n * STRIDE);
  const coreLon = rnd() * Math.PI * 2;
  const lanePh = rnd() * Math.PI * 2;
  for (let i = 0; i < n; i++) {
    const sinb = clamp(gaussian(rnd) * 0.16, -0.98, 0.98);
    const lon = rnd() < 0.34 ? coreLon + gaussian(rnd) * 0.6 : rnd() * Math.PI * 2;
    const d = dirFrom(e1, e2, pole, sinb, lon);

    const ang = 0.09 + Math.pow(rnd(), 1.4) * 0.26;                // angular radius, radians
    const nearCore = Math.exp(-Math.pow((lon - coreLon) / 0.9, 2)) * Math.exp(-Math.pow(sinb / 0.18, 2));
    let col = mix3(SLATE, mix3(AMBER, BONE, 0.45), clamp(nearCore * 1.15, 0, 1));
    col = mix3(col, TEAL, rnd() * 0.22);
    col = mix3(col, BONE, 0.10);

    // Dust lane: a sinuous band of suppressed brightness bisecting the plane. Subtractive light
    // is not available under additive blending, so it is made by withholding emission.
    const lane = 0.030 * Math.sin(lon * 1.7 + lanePh) + 0.004;
    const laneCut = 0.30 + 0.70 * clamp(Math.abs(sinb - lane) / 0.055, 0, 1);

    let a = (0.0075 + rnd() * 0.0245) * (0.35 + 0.85 * nearCore + 0.45 * Math.exp(-Math.pow(sinb / 0.30, 2)));
    a *= laneCut;

    const o = i * STRIDE;
    buf[o] = d[0]; buf[o + 1] = d[1]; buf[o + 2] = d[2];
    buf[o + 3] = col[0]; buf[o + 4] = col[1]; buf[o + 5] = col[2];
    buf[o + 6] = 0;
    buf[o + 7] = ang;
    buf[o + 8] = a;
    buf[o + 9] = 0;   // haze never twinkles
    buf[o + 10] = 0;
  }
  return buf;
}

/* Layer 2 — deep.
 * A shell eight to fourteen field-radii out. Far enough that a whole flight shifts it by a few
 * degrees, which is the "very slight parallax" the horizon needs; near enough that it is not
 * the sky. Directions are uniform, then modulated by a sum of three low-frequency lobes, so it
 * is lumpy at scales far larger than a galaxy and never compact at any scale.
 * Never visited, never labelled. */
function makeDeep(rnd, n, fieldR) {
  const STRIDE = 10;
  const buf = new Float32Array(n * STRIDE);
  const lobes = [];
  for (let k = 0; k < 3; k++) {
    let v = [gaussian(rnd), gaussian(rnd), gaussian(rnd)];
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    lobes.push({ v: [v[0] / l, v[1] / l, v[2] / l], w: 0.5 + rnd() * 0.9 });
  }
  for (let i = 0; i < n; i++) {
    let x = gaussian(rnd), y = gaussian(rnd), z = gaussian(rnd);
    const l = Math.hypot(x, y, z) || 1;
    x /= l; y /= l; z /= l;
    const R = fieldR * (8 + rnd() * 6);

    let m = 0;
    for (const lb of lobes) m += lb.w * Math.max(0, lb.v[0] * x + lb.v[1] * y + lb.v[2] * z);
    m = 0.30 + 0.70 * clamp(m / 1.6, 0, 1);

    const wr = R * (0.10 + rnd() * 0.055);
    let col = mix3(SLATE, TEAL, rnd());
    if (rnd() < 0.16) col = mix3(col, RUST, 0.35);
    if (rnd() < 0.14) col = mix3(col, SAGE, 0.28);
    col = mix3(col, BONE, 0.08);

    const o = i * STRIDE;
    buf[o] = x * R; buf[o + 1] = y * R; buf[o + 2] = z * R;
    buf[o + 3] = col[0]; buf[o + 4] = col[1]; buf[o + 5] = col[2];
    buf[o + 6] = wr;
    buf[o + 7] = (0.021 + rnd() * 0.046) * m;
    buf[o + 8] = rnd() * Math.PI * 2;
    buf[o + 9] = 0;    // the deep does not drift. it is a horizon.
  }
  return buf;
}

/* Layer 3a — the medium's gas.
 * Broad, faint clumps Poisson-uniform through the volume. They are wider than a galaxy and an
 * order of magnitude fainter, with no core, so they read as the space between things. */
function makeMediumGas(rnd, n, R) {
  const STRIDE = 10;
  const buf = new Float32Array(n * STRIDE);
  for (let i = 0; i < n; i++) {
    let x, y, z, l2;
    do { x = rnd() * 2 - 1; y = rnd() * 2 - 1; z = rnd() * 2 - 1; l2 = x * x + y * y + z * z; } while (l2 > 1 || l2 < 1e-6);
    const rr = Math.sqrt(l2);
    const edge = 1 - smooth01((rr - 0.72) / 0.28);

    let col = mix3(SLATE, TEAL, rnd());
    if (rnd() < 0.20) col = mix3(col, SAGE, 0.30);
    if (rnd() < 0.14) col = mix3(col, AMBER, 0.26);
    col = mix3(col, BONE, 0.12);

    const o = i * STRIDE;
    buf[o] = x * R; buf[o + 1] = y * R; buf[o + 2] = z * R;
    buf[o + 3] = col[0]; buf[o + 4] = col[1]; buf[o + 5] = col[2];
    buf[o + 6] = R * (0.018 + Math.pow(rnd(), 2.4) * 0.19);
    buf[o + 7] = (0.009 + rnd() * 0.020) * edge;
    buf[o + 8] = rnd() * Math.PI * 2;
    buf[o + 9] = R * (0.004 + rnd() * 0.009);
  }
  return buf;
}
const smooth01 = (t) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };

/* Layer 3b — the dust grains themselves.
 * Poisson-uniform in a sphere of radius R around the origin. At the densities used there are
 * roughly forty grains within 250 world units of any point on the route, so there is always
 * something close enough to stream past. Uniform means uncorrelated: no knots, no filaments,
 * nothing that could be misread as an object. */
function makeMediumDust(rnd, n, R) {
  const STRIDE = 10;
  const buf = new Float32Array(n * STRIDE);
  for (let i = 0; i < n; i++) {
    let x, y, z, l2;
    do { x = rnd() * 2 - 1; y = rnd() * 2 - 1; z = rnd() * 2 - 1; l2 = x * x + y * y + z * z; } while (l2 > 1 || l2 < 1e-6);
    const rr = Math.sqrt(l2);
    const edge = 1 - smooth01((rr - 0.78) / 0.22);

    const t = rnd();
    let col;
    if (t < 0.55) col = mix3(SLATE, BONE, rnd() * 0.7);
    else if (t < 0.78) col = mix3(BONE, AMBER, rnd() * 0.8);
    else if (t < 0.92) col = mix3(SLATE, TEAL, rnd());
    else col = mix3(mix3(RUST, AMBER, 0.5), BONE, 0.45);
    col = mix3(col, BONE, 0.18);

    const o = i * STRIDE;
    buf[o] = x * R; buf[o + 1] = y * R; buf[o + 2] = z * R;
    buf[o + 3] = col[0]; buf[o + 4] = col[1]; buf[o + 5] = col[2];
    buf[o + 6] = 0.55 + Math.pow(rnd(), 2.0) * 2.6;
    buf[o + 7] = (0.14 + Math.pow(rnd(), 1.6) * 0.52) * edge;
    buf[o + 8] = rnd() * Math.PI * 2;
    buf[o + 9] = 1.5 + rnd() * 5.0;
  }
  return buf;
}

/* ------------------------------------------------------------------ module -------------- */

/**
 * @param {WebGL2RenderingContext} gl  owned by the caller. Never reconfigured, never cleared.
 * @param {object} [opts]
 *   seed          integer, default 20260804 (matches graph.json)
 *   extent        world-space half-extent of the field, default 470 (meta.extent)
 *   dpr           device pixel ratio for star sizing, default devicePixelRatio
 *   intensity     global multiplier on everything, default 1
 *   nebulaScale   resolution fraction for the gas pass, default 0.5
 *   saveState     'cheap' (default) or 'exact'. See the state contract below.
 *   starCount / hazeCount / deepCount / gasCount / dustCount
 */
export function createBackdrop(gl, opts = {}) {
  const o = {
    seed: 20260804,
    extent: 470,
    dpr: (typeof devicePixelRatio === 'number' && devicePixelRatio > 0) ? devicePixelRatio : 1,
    intensity: 1,
    nebulaScale: 0.35,
    saveState: 'cheap',
    starCount: 38000,
    hazeCount: 190,
    deepCount: 150,
    gasCount: 420,
    dustCount: 14000,
    ...opts,
  };

  const fieldR = o.extent * 1.6;      // the field's own bounding radius, ~752 at extent 470
  // Large enough that the camera is still well inside it during the pull-back-and-up reveal,
  // which is the one moment the route leaves the field. Density is held constant, so the
  // grain count scales with the cube of this.
  const mediumR = o.extent * 3.6;     // ~1692

  const maxPointSize = Math.max(1, gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)[1] || 64);

  /* ---- programs ---- */
  const shWorld = compile(gl, gl.VERTEX_SHADER, VS_WORLD, 'VS_WORLD');
  const shSky = compile(gl, gl.VERTEX_SHADER, VS_SKY, 'VS_SKY');
  const shFull = compile(gl, gl.VERTEX_SHADER, VS_FULL, 'VS_FULL');
  const shSoft = compile(gl, gl.FRAGMENT_SHADER, FS_SOFT, 'FS_SOFT');
  const shStar = compile(gl, gl.FRAGMENT_SHADER, FS_STAR, 'FS_STAR');
  const shComp = compile(gl, gl.FRAGMENT_SHADER, FS_COMPOSITE, 'FS_COMPOSITE');

  const pGas = link(gl, shWorld, shSoft, 'gas');
  const pHaze = link(gl, shSky, shSoft, 'haze');
  const pStar = link(gl, shSky, shStar, 'star');
  const pComp = link(gl, shFull, shComp, 'composite');

  for (const s of [shWorld, shSky, shFull, shSoft, shStar, shComp]) gl.deleteShader(s);

  const uGas = uniforms(gl, pGas, ['uView', 'uProj', 'uHalfH', 'uMinPx', 'uMaxPx', 'uSoftPx', 'uTime', 'uDrift', 'uIntensity', 'uLens']);
  const uHaze = uniforms(gl, pHaze, ['uView', 'uProj', 'uHalfH', 'uPixelScale', 'uMinPx', 'uMaxPx', 'uTime', 'uTwinkle', 'uIntensity', 'uAngular', 'uLens']);
  const uStar = uniforms(gl, pStar, ['uView', 'uProj', 'uHalfH', 'uPixelScale', 'uMinPx', 'uMaxPx', 'uTime', 'uTwinkle', 'uIntensity', 'uAngular', 'uLens']);
  const uComp = uniforms(gl, pComp, ['uTex', 'uInvRes', 'uOrigin']);

  /* ---- geometry ---- */
  const rnd = mulberry32(o.seed);
  let pole = [gaussian(rnd), gaussian(rnd), gaussian(rnd)];
  const pl = Math.hypot(pole[0], pole[1], pole[2]) || 1;
  pole = [pole[0] / pl, pole[1] / pl, pole[2] / pl];

  const starData = makeStars(rnd, o.starCount, pole);
  const hazeData = makeHaze(rnd, o.hazeCount, pole);
  const deepData = makeDeep(rnd, o.deepCount, fieldR);
  const gasData = makeMediumGas(rnd, o.gasCount, mediumR);
  const dustData = makeMediumDust(rnd, o.dustCount, mediumR);

  // Layers 2 and 3 share a program and a vertex layout, so they share one buffer and are
  // addressed as ranges. That keeps them independently switchable for free.
  const worldData = new Float32Array(deepData.length + gasData.length + dustData.length);
  worldData.set(deepData, 0);
  worldData.set(gasData, deepData.length);
  worldData.set(dustData, deepData.length + gasData.length);
  const RANGE = {
    deep: [0, o.deepCount],
    gas: [o.deepCount, o.gasCount],
    dust: [o.deepCount + o.gasCount, o.dustCount],
  };

  function makePoints(data, stride, layout) {
    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    for (const [loc, size, off] of layout) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride * 4, off * 4);
    }
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    return { vao, vbo };
  }

  const SKY_LAYOUT = [[0, 3, 0], [1, 4, 3], [2, 4, 7]];    // dir3, col3+phase, size/alpha/amp/rate
  const WORLD_LAYOUT = [[0, 3, 0], [1, 3, 3], [2, 4, 6]];  // pos3, col3, radius/alpha/phase/drift

  const starGeo = makePoints(starData, 11, SKY_LAYOUT);
  const hazeGeo = makePoints(hazeData, 11, SKY_LAYOUT);
  const worldGeo = makePoints(worldData, 10, WORLD_LAYOUT);
  const emptyVao = gl.createVertexArray();

  /* ---- half-res gas target ---- */
  let fbo = gl.createFramebuffer();
  let fboTex = gl.createTexture();
  let W = 1, H = 1, fbW = 1, fbH = 1;
  let dpr = o.dpr;
  let halfFloat = false;

  // A float target is worth asking for: the gas is a stack of ~0.01 alpha additions and 8 bits
  // quantises that into visible steps before the composite dither can help.
  const extF = gl.getExtension('EXT_color_buffer_float');
  const extHF = gl.getExtension('EXT_color_buffer_half_float');
  const wantFloat = !!(extF || extHF);

  function allocTarget(w, h) {
    fbW = Math.max(1, Math.round(w * o.nebulaScale));
    fbH = Math.max(1, Math.round(h * o.nebulaScale));
    const prevTex = gl.getParameter(gl.TEXTURE_BINDING_2D);
    const prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    gl.bindTexture(gl.TEXTURE_2D, fboTex);
    let ok = false;
    if (wantFloat) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, fbW, fbH, 0, gl.RGBA, gl.HALF_FLOAT, null);
      ok = true;
    }
    if (!ok) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, fbW, fbH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, fboTex, 0);
    halfFloat = ok;
    if (ok && gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, fbW, fbH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, fboTex, 0);
      halfFloat = false;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
    gl.bindTexture(gl.TEXTURE_2D, prevTex);
  }

  function resize(w, h, newDpr) {
    W = Math.max(1, w | 0);
    H = Math.max(1, h | 0);
    if (typeof newDpr === 'number' && newDpr > 0) dpr = newDpr;
    allocTarget(W, H);
  }
  resize(gl.drawingBufferWidth || 1, gl.drawingBufferHeight || 1);

  /* ---- state save / restore ---------------------------------------------------------------
   * The caller owns this context and gets it back exactly as it was handed over.
   *
   * The wrinkle is that in Chrome most of gl.getParameter is a synchronous IPC round trip to
   * the GPU process. Measured on this machine (Iris Xe, ANGLE D3D11): object bindings and
   * gl.isEnabled are served from the client-side cache at ~0.3us each, but BLEND_SRC_RGB,
   * BLEND_EQUATION_*, DEPTH_WRITEMASK, VIEWPORT and COLOR_CLEAR_VALUE cost 170-620us EACH.
   * Querying all of them once per frame cost 3.0ms, which was the entire measured cost of this
   * module. So:
   *
   *   - object bindings (program, VAO, array buffer, element buffer, framebuffer, active
   *     texture unit, texture 0) and the four capability enables are queried every frame.
   *     They are free.
   *   - COLOR_CLEAR_VALUE is not saved because it is never touched: the gas target is cleared
   *     with gl.clearBufferfv, which does not read or write the clear-value state.
   *   - VIEWPORT is not queried. It comes from resize(), or from draw({ viewport }) if the
   *     caller renders into a sub-rectangle.
   *   - blend func, blend equation and the depth write mask are restored from a snapshot,
   *     taken on the first draw and refreshed by backdrop.syncState(). A caller that changes
   *     any of those three between frames must call syncState(), or pass
   *     opts.saveState = 'exact' to have them queried every frame. Those seven queries were
   *     measured at 3.16ms together, so 'exact' costs roughly twice the rest of this module.
   *     draw({ resync: true }) forces a one-off re-snapshot without paying for it every frame.
   */
  const EXACT = o.saveState === 'exact';
  const snap = {
    blendSrcRGB: gl.ONE, blendDstRGB: gl.ZERO, blendSrcA: gl.ONE, blendDstA: gl.ZERO,
    blendEqRGB: gl.FUNC_ADD, blendEqA: gl.FUNC_ADD, depthMask: true,
  };
  let snapped = false;
  function syncState() {
    snap.blendSrcRGB = gl.getParameter(gl.BLEND_SRC_RGB);
    snap.blendDstRGB = gl.getParameter(gl.BLEND_DST_RGB);
    snap.blendSrcA = gl.getParameter(gl.BLEND_SRC_ALPHA);
    snap.blendDstA = gl.getParameter(gl.BLEND_DST_ALPHA);
    snap.blendEqRGB = gl.getParameter(gl.BLEND_EQUATION_RGB);
    snap.blendEqA = gl.getParameter(gl.BLEND_EQUATION_ALPHA);
    snap.depthMask = gl.getParameter(gl.DEPTH_WRITEMASK);
    snapped = true;
  }

  const S = { viewport: [0, 0, 1, 1] };
  function save(vp) {
    S.viewport = vp;
    S.prog = gl.getParameter(gl.CURRENT_PROGRAM);
    S.vao = gl.getParameter(gl.VERTEX_ARRAY_BINDING);
    S.arrayBuf = gl.getParameter(gl.ARRAY_BUFFER_BINDING);
    S.elemBuf = gl.getParameter(gl.ELEMENT_ARRAY_BUFFER_BINDING);
    S.fbo = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    S.blend = gl.isEnabled(gl.BLEND);
    S.depthTest = gl.isEnabled(gl.DEPTH_TEST);
    S.cull = gl.isEnabled(gl.CULL_FACE);
    S.scissor = gl.isEnabled(gl.SCISSOR_TEST);
    S.activeTex = gl.getParameter(gl.ACTIVE_TEXTURE);
    gl.activeTexture(gl.TEXTURE0);
    S.tex0 = gl.getParameter(gl.TEXTURE_BINDING_2D);
    if (EXACT || !snapped) syncState();
  }
  function restore() {
    gl.bindTexture(gl.TEXTURE_2D, S.tex0);
    gl.activeTexture(S.activeTex);
    if (S.scissor) gl.enable(gl.SCISSOR_TEST); else gl.disable(gl.SCISSOR_TEST);
    if (S.cull) gl.enable(gl.CULL_FACE); else gl.disable(gl.CULL_FACE);
    gl.depthMask(snap.depthMask);
    if (S.depthTest) gl.enable(gl.DEPTH_TEST); else gl.disable(gl.DEPTH_TEST);
    gl.blendEquationSeparate(snap.blendEqRGB, snap.blendEqA);
    gl.blendFuncSeparate(snap.blendSrcRGB, snap.blendDstRGB, snap.blendSrcA, snap.blendDstA);
    if (S.blend) gl.enable(gl.BLEND); else gl.disable(gl.BLEND);
    gl.viewport(S.viewport[0], S.viewport[1], S.viewport[2], S.viewport[3]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, S.fbo);
    gl.bindVertexArray(S.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, S.arrayBuf);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, S.elemBuf);
    gl.useProgram(S.prog);
  }
  const ZERO4 = new Float32Array(4);

  /* ---- draw ---- */
  function draw(p) {
    const view = p.view, proj = p.proj;
    if (!view || !proj) return;
    const time = p.time || 0;
    const reduced = !!p.reduced;
    const L = p.layers || null;
    const wantSky = !L || L.sky !== false;
    const wantDeep = !L || L.deep !== false;
    const wantMedium = !L || L.medium !== false;
    if (!wantSky && !wantDeep && !wantMedium) return;

    const twinkle = reduced ? 0 : 1;
    const drift = reduced ? 0 : 1;
    const I = o.intensity;
    const vp = p.viewport || [0, 0, W, H];
    if (p.resync) snapped = false;
    /* S18 §5. lensAt(T) in app.js already zeroes this under reduced motion and outside
       its authored window; read once here and apply identically to every program. */
    const lens = p.lens || null;
    const setLens = u => gl.uniform3f(u.uLens, lens ? lens.x : 0, lens ? lens.y : 0, lens ? lens.k : 0);

    save(vp);

    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.SCISSOR_TEST);
    gl.enable(gl.BLEND);
    gl.blendEquationSeparate(gl.FUNC_ADD, gl.FUNC_ADD);
    gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ONE, gl.ONE);   // colour is premultiplied in the FS

    /* Pass A — all the diffuse gas, at nebulaScale. Smooth by construction, so the resolution
     * loss is invisible and it costs a quarter of the fill. */
    const gasPass = wantSky || wantDeep || wantMedium;
    if (gasPass) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.viewport(0, 0, fbW, fbH);
      gl.clearBufferfv(gl.COLOR, 0, ZERO4);   // does not touch COLOR_CLEAR_VALUE

      if (wantSky) {
        gl.useProgram(pHaze);
        gl.bindVertexArray(hazeGeo.vao);
        gl.uniformMatrix4fv(uHaze.uView, false, view);
        gl.uniformMatrix4fv(uHaze.uProj, false, proj);
        gl.uniform1f(uHaze.uHalfH, fbH * 0.5);
        gl.uniform1f(uHaze.uPixelScale, dpr * o.nebulaScale);
        gl.uniform1f(uHaze.uMinPx, 1.0);
        gl.uniform1f(uHaze.uMaxPx, maxPointSize);
        gl.uniform1f(uHaze.uTime, time);
        gl.uniform1f(uHaze.uTwinkle, 0);
        gl.uniform1f(uHaze.uIntensity, I);
        gl.uniform1f(uHaze.uAngular, 1);
        setLens(uHaze);
        gl.drawArrays(gl.POINTS, 0, o.hazeCount);
      }

      if (wantDeep || wantMedium) {
        gl.useProgram(pGas);
        gl.bindVertexArray(worldGeo.vao);
        gl.uniformMatrix4fv(uGas.uView, false, view);
        gl.uniformMatrix4fv(uGas.uProj, false, proj);
        gl.uniform1f(uGas.uHalfH, fbH * 0.5);
        gl.uniform1f(uGas.uMinPx, 1.0);
        gl.uniform1f(uGas.uMaxPx, maxPointSize);
        gl.uniform1f(uGas.uTime, time);
        gl.uniform1f(uGas.uIntensity, I);
        setLens(uGas);
        if (wantDeep) {
          gl.uniform1f(uGas.uDrift, 0);
          gl.uniform1f(uGas.uSoftPx, fbH * 1.2);       // the deep is already unresolvable
          gl.drawArrays(gl.POINTS, RANGE.deep[0], RANGE.deep[1]);
        }
        if (wantMedium) {
          gl.uniform1f(uGas.uDrift, drift);
          gl.uniform1f(uGas.uSoftPx, fbH * 0.40);      // no clump may own a third of the frame
          gl.drawArrays(gl.POINTS, RANGE.gas[0], RANGE.gas[1]);
        }
      }

      gl.bindFramebuffer(gl.FRAMEBUFFER, S.fbo);
      gl.viewport(vp[0], vp[1], vp[2], vp[3]);

      gl.useProgram(pComp);
      gl.bindVertexArray(emptyVao);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, fboTex);
      gl.uniform1i(uComp.uTex, 0);
      gl.uniform2f(uComp.uInvRes, 1 / Math.max(1, vp[2]), 1 / Math.max(1, vp[3]));
      gl.uniform2f(uComp.uOrigin, vp[0], vp[1]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    /* Pass B — the resolved points, at full resolution. Stars must stay sharp. */
    if (wantSky) {
      gl.useProgram(pStar);
      gl.bindVertexArray(starGeo.vao);
      gl.uniformMatrix4fv(uStar.uView, false, view);
      gl.uniformMatrix4fv(uStar.uProj, false, proj);
      gl.uniform1f(uStar.uHalfH, vp[3] * 0.5);
      gl.uniform1f(uStar.uPixelScale, dpr);
      gl.uniform1f(uStar.uMinPx, 1.0);
      gl.uniform1f(uStar.uMaxPx, Math.min(8 * dpr, maxPointSize));
      gl.uniform1f(uStar.uTime, time);
      gl.uniform1f(uStar.uTwinkle, twinkle);
      gl.uniform1f(uStar.uIntensity, I);
      gl.uniform1f(uStar.uAngular, 0);
      setLens(uStar);
      gl.drawArrays(gl.POINTS, 0, o.starCount);
    }

    if (wantMedium) {
      gl.useProgram(pGas);
      gl.bindVertexArray(worldGeo.vao);
      gl.uniformMatrix4fv(uGas.uView, false, view);
      gl.uniformMatrix4fv(uGas.uProj, false, proj);
      gl.uniform1f(uGas.uHalfH, vp[3] * 0.5);
      gl.uniform1f(uGas.uMinPx, 1.0);
      // Capped hard: a dust grain is a point. Letting it inflate into a disc as the camera
      // passes would give it a visible boundary, and a boundary is a shape.
      gl.uniform1f(uGas.uMaxPx, Math.min(16 * dpr, maxPointSize));
      gl.uniform1f(uGas.uSoftPx, 1e6);   // already capped by uMaxPx
      gl.uniform1f(uGas.uTime, time);
      gl.uniform1f(uGas.uDrift, drift);
      gl.uniform1f(uGas.uIntensity, I);
      setLens(uGas);
      gl.drawArrays(gl.POINTS, RANGE.dust[0], RANGE.dust[1]);
    }

    restore();
  }

  function dispose() {
    gl.deleteProgram(pGas); gl.deleteProgram(pHaze); gl.deleteProgram(pStar); gl.deleteProgram(pComp);
    gl.deleteVertexArray(starGeo.vao); gl.deleteBuffer(starGeo.vbo);
    gl.deleteVertexArray(hazeGeo.vao); gl.deleteBuffer(hazeGeo.vbo);
    gl.deleteVertexArray(worldGeo.vao); gl.deleteBuffer(worldGeo.vbo);
    gl.deleteVertexArray(emptyVao);
    gl.deleteFramebuffer(fbo); gl.deleteTexture(fboTex);
    fbo = null; fboTex = null;
  }

  return {
    resize,
    draw,
    dispose,
    /* Re-read the caller's blend func, blend equation and depth write mask. Call this after
     * changing any of them outside draw(); see the state contract above. */
    syncState,
    info: {
      get width() { return W; },
      get height() { return H; },
      get nebulaWidth() { return fbW; },
      get nebulaHeight() { return fbH; },
      get halfFloat() { return halfFloat; },
      maxPointSize,
      saveState: EXACT ? 'exact' : 'cheap',
      fieldRadius: fieldR,
      mediumRadius: mediumR,
      counts: {
        stars: o.starCount, haze: o.hazeCount,
        deep: o.deepCount, gas: o.gasCount, dust: o.dustCount,
      },
      // bytes of static GPU geometry
      bytes: (starData.length + hazeData.length + worldData.length) * 4,
    },
  };
}

export default createBackdrop;
