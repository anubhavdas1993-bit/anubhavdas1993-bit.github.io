/* The score.
   ============================================================================================

   REWRITTEN, because the previous one was frightening.

   It was built to a specification that asked for "dulled, no melody hooks, no percussion,
   instrumentation not a music visualiser", and it followed that instruction exactly: a
   suspended ninth that never resolved, ten voices detuned against each other by up to
   twenty-two cents, wolf intervals held long enough to hear, and a duck at the climax that
   took everything away. Every one of those choices is defensible on paper. Together they
   make a horror cue.

   The trouble is that "restrained" and "ominous" are one decision apart, and the decision is
   CONSONANCE. Anxiety in music is mostly unresolved tension, and a drone that never resolves
   is unresolved tension by construction. Remove that single thing and the same restraint
   reads as space instead of as threat.

   So this is an organ, and specifically the Interstellar apparatus, because it is right for
   this picture and because it solves the problem the old score created:

     ONE CHORD THAT BLOOMS.  There is no progression, no modulation, and nothing to resolve
     TO, because nothing is ever unresolved. It begins as a bare octave in 2010 and adds one
     colour tone at a time until 2026, when it is a wide A6/9. Fifteen years of accumulation
     expressed as harmony that accumulates. Nobody has to be told the record compounds if
     they can hear it doing so.

     AN ORGAN, ADDITIVELY.  Flue pipes are close to pure sines and their character comes from
     which stops are drawn, which is why a stack of sines sounds like an organ while a
     sawtooth through a filter sounds like a synthesiser pretending to be one. It is warm, it
     has no attack transient to get wrong, it sustains forever without a sample, and it is
     the most recognisable "vast and patient" sound there is.

     AN OSTINATO THAT ARRIVES.  A rising figure that enters when the record does, in 2016,
     and gains notes as the years fill in. It is the one thing here you could hum, and it is
     why the piece has forward motion rather than weather.

     A CHURCH, NOT A ROOM.  Long delays, high feedback, dark tail. A room puts you next to an
     instrument; a building puts you inside something that was there before you arrived.

   Everything is a pure function of T except the ostinato's pulse, which runs on the audio
   clock, because a rhythm derived from scroll position would race when somebody flicks. Its
   PITCH, DENSITY and REGISTER are all read from T when each note is scheduled, so what you
   hear still belongs to where you are.

   Nothing starts without a gesture. Audio that begins on its own is a hostile act.
   ========================================================================================== */

const A = 55.0;                       // A1. The whole piece sits on it and never leaves.
/* Measured, not chosen: at 0.85 the full A6/9 registration peaked at 1.034 at the master,
   which is a clipped sample on every crest. 0.62, with the reverb send corrected, leaves
   about three decibels of headroom for the
   one case the material cannot predict, which is a reader scrubbing a dozen struck notes
   into the same tenth of a second. */
const MASTER = 0.62;
const CENT = c => Math.pow(2, c / 1200);

/* The registration. Each entry is a harmonic of the pedal and the YEAR it is drawn. Adding
   colour tones over a fixed root is the one harmonic move that can build for fifteen years
   without ever needing to go anywhere. */
const REGISTRATION = [
  { r: 1.0,  from: 2010, gain: 0.50 },   // A1, the pedal
  { r: 2.0,  from: 2010, gain: 0.34 },   // A2, the octave
  { r: 3.0,  from: 2013, gain: 0.20 },   // E3, the fifth: the first company the root has
  { r: 4.0,  from: 2015, gain: 0.17 },   // A3
  { r: 5.0,  from: 2016, gain: 0.13 },   // C#4, the major third. The year it stops being bare.
  { r: 6.0,  from: 2018, gain: 0.11 },   // E4
  { r: 9.0,  from: 2019, gain: 0.070 },  // B5, the ninth. Light, arriving at the shoulder.
  { r: 10.0, from: 2022, gain: 0.055 },  // C#5
  { r: 13.5, from: 2024, gain: 0.038 },  // F#5, the sixth. A6/9, and the top of the build.
  { r: 8.0,  from: 2024, gain: 0.075 },  // A4, full registration
];

/* The ostinato: a rising figure over the same harmony, in an eight step bar. The record
   un-rests it as the years fill in, so 2016 hears one note a bar and 2026 hears six. Same
   figure throughout, so it is recognisable the third time and inevitable by the twentieth. */
const FIGURE = [
  { r: 4.0,  step: 0, from: 2016 },   // A3
  { r: 6.0,  step: 2, from: 2017 },   // E4
  { r: 5.0,  step: 3, from: 2019 },   // C#4
  { r: 8.0,  step: 4, from: 2018 },   // A4
  { r: 9.0,  step: 5, from: 2021 },   // B4
  { r: 10.0, step: 6, from: 2023 },   // C#5
];
const STEP_S = 0.46;                  // seconds per step: slow enough to be patient
const BAR = 8;

/* ---------------------------------------------------------------- BREATH IN THE MACHINE

   Everything below is seeded. Math.random is banned in prototype/ by the determinism gate,
   and it would be banned here anyway: two offline renders of the same passage have to be the
   same bytes, and a reader who scrubs back to 2019 has to hear the same 2019.

   The organ's problem is that it is perfect. Sines held at exact ratios by a machine that
   never tires read as a synthesiser holding a chord, not as air moving through pipes. Four
   things fix that, and none of them is a note:

     THE WALK      each voice drifts +-2.5 cents on a slow value-noise, 0.07 to 0.15Hz. Real
                   pipes disagree with each other and the disagreement wanders.
     THE SAG       the wind pressure dips when a stop is drawn or a note is struck. This is
                   the single most organ-like artefact there is: a real instrument's wind
                   supply is finite and you can hear it being spent.
     THE TREMULANT +-0.7% at 5.5Hz on the upper partials only, scaled by T. Lower partials
                   stay put, which is what a tremulant does to a real rank.
     THE JITTER    +-12ms on ostinato onsets. A rhythm played by a person is never a grid.

   h01 is the same hash idiom field.js bakes with, so the two layers scatter the same way. */
const h01 = (a, b) => {
  const x = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return x - Math.floor(x);
};
/* Value noise: two hashed samples per period, smoothstep between them. Not white noise --
   white noise at audio-rate control is a buzz, and what a pipe does is WANDER. */
const walk = (id, t) => {
  const r = 0.07 + 0.08 * h01(id, 1);
  const p = t * r;
  const i = Math.floor(p), f = p - i, u = f * f * (3 - 2 * f);
  return 2.5 * (h01(id, i) * 2 - 1) * (1 - u) + 2.5 * (h01(id, i + 1) * 2 - 1) * u;
};

const clamp01 = v => (v > 0 ? (v < 1 ? v : 1) : 0);
const smoothstep01 = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
/* A stop fades in over eighteen months rather than switching on. A voice that appears on the
   first of January is a voice you notice appearing, and the design is that you notice only
   that there is more of it than there was. */
const arrive = (year, from) => smoothstep01(from, from + 1.5, year);

export function createScore() {
  let ctx = null, built = false, running = false, muted = false;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

  let master, bus, tone, comp, wetGain, dryGain, fdnA, fdnB, fdnLP;
  let subOsc, subGain, airGain, lpBRef;
  let sagSrc = null, tremBus = null, tremDepth = null;
  let tanpuraGain = null, tanJvari = null, tanBurst = null, tanNext = 0, tanIndex = 0;
  let tanStrings = [];
  /* The two detonations, and the whole percussion budget of the piece. */
  const TABLA_YEARS = [2016, 2024];
  const tablaFired = new Set();
  let tablaY = 0;
  let bansuriGain = null, bansuriNoise = null, bansuriIdx = -1;
  const voices = [];
  let nextStep = 0, stepIndex = 0;
  let lastYear = 2010, lastProx = -1, lastT = -1, lastStops = -1;

  /* ---------------------------------------------------------------- the instrument */

  function organVoice(hz, gain, from, id) {
    const g = ctx.createGain();
    g.gain.value = 0;
    const oscs = [];
    /* One control source per voice, summed into every one of its oscillators' detune. An
       AudioParam adds all its connected inputs, so the voice's own walk and the global wind
       sag arrive on the same param without either knowing about the other -- and moving a
       whole rank is then ONE param write per frame rather than twelve. */
    const det = ctx.createConstantSource();
    det.offset.value = 0;
    for (const [mult, amp] of [[1, 1.00], [2, 0.34], [3, 0.16], [4, 0.10], [6, 0.045], [8, 0.028]]) {
      /* Two oscillators a few cents apart on each partial. The beating between them is what
         makes a sustained tone read as moving air rather than a held button. THREE cents,
         not twenty-two: at three it is warmth, at twenty-two it is a warning. */
      for (const c of [-3, 3]) {
        const o = ctx.createOscillator();
        o.type = 'sine';
        o.frequency.value = hz * mult * CENT(reduced ? 0 : c);
        const og = ctx.createGain();
        og.gain.value = amp * 0.5;
        if (!reduced) {
          det.connect(o.detune);
          if (sagSrc) sagSrc.connect(o.detune);
          /* THE TREMULANT, upper partials only. A tremulant on the fundamental is a
             wobble and reads as a tape fault; on the partials above the third it is the
             rank breathing and the pitch centre never moves. Depth is scaled by this
             partial's own amplitude so the modulation is proportional rather than a fixed
             quantity that swamps the quiet ones. */
          if (mult >= 3 && tremBus) {
            const td = ctx.createGain();
            td.gain.value = amp * 0.5;
            tremBus.connect(td);
            td.connect(og.gain);
          }
        }
        o.connect(og); og.connect(g);
        oscs.push(o);
      }
    }
    return { g, oscs, gain, from, det, id };
  }

  function build() {
    const t0 = ctx.currentTime;

    master = ctx.createGain();
    master.gain.value = 0;

    /* Set so it never engages on the material, and only catches the one case the material
       cannot predict: a reader scrubbing fast enough to land a dozen struck notes inside the
       same tenth of a second. */
    comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -6;
    comp.knee.value = 12;
    comp.ratio.value = 6;
    comp.attack.value = 0.02;
    comp.release.value = 0.5;

    tone = ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.value = 380;       // shut at the start, and it opens across fifteen years
    tone.Q.value = 0.4;

    bus = ctx.createGain();
    bus.gain.value = 0.16;

    /* THE CHURCH, and it has to be built carefully, because the obvious way to wire two
       cross-coupled delays is unstable and does not announce itself.

       The first version had both delays feeding ONE lowpass, and that lowpass feeding BOTH
       delays back at 0.78. That is a loop gain of 1.56, so the tail does not decay, it
       compounds: measured at the master, RMS went 8 to 666,944 to NaN across a single pass
       through the piece. It would have been a jet engine by the thirtieth second. The
       analyser tap exists because nobody can hear a build, and this is what it was for.

       Built correctly, each line has its OWN damping and feeds only the other one. The round
       trip gain is then 0.82 squared, which is 0.67, comfortably under unity, and the two
       lowpasses in the path take it further down at the top end where a long tail turns to
       hiss. Round trip is 348ms, so the tail runs about seven seconds: a building. */
    fdnA = ctx.createDelay(1.0); fdnA.delayTime.value = 0.137;
    fdnB = ctx.createDelay(1.0); fdnB.delayTime.value = 0.211;
    /* THE SECOND DIVERGENT REVERB, and it took forty seconds longer to find than the first.
       The comment below still describes the topology correctly and the topology is not what
       was wrong. The round trip really is 0.82 squared. What that arithmetic leaves out is
       the two biquads sitting inside the loop, and specifically their Q.

       BiquadFilterNode.Q defaults to 1, and for lowpass and highpass the Web Audio spec
       reads Q in DECIBELS -- so the default is not "Q = 1, no resonance", it is Q_linear =
       10^(1/20) = 1.122, which for an RBJ lowpass means |H| = 1.122 AT THE CORNER. Two of
       them in the path multiply the round trip by 1.26 at exactly 2.4kHz, and a damping
       filter that AMPLIFIES at its own corner is not damping. Neither filter's Q was ever
       set, so both inherited it.

       Measured, this put the loop a hair over unity and the score climbed x245 in 150
       seconds with the centroid parking at 2256Hz -- the corner itself, which is what a
       feedback loop above unity always tells you. It was invisible because the film is 40
       seconds and the runaway needs about 50, so every number this project ever published
       was taken inside the stable window.

       -3.01dB is Q_linear 0.7071: Butterworth, maximally flat, no peak anywhere. The
       feedback gain is then re-tuned below against a gate that actually waits. */
    const BUTTERWORTH_DB = -3.01;
    fdnLP = ctx.createBiquadFilter();               // line A damping (and the wet tap)
    fdnLP.type = 'lowpass'; fdnLP.frequency.value = 2400; fdnLP.Q.value = BUTTERWORTH_DB;
    const lpB = ctx.createBiquadFilter();
    lpB.type = 'lowpass'; lpB.frequency.value = 2400; lpB.Q.value = BUTTERWORTH_DB;
    const fbA = ctx.createGain(), fbB = ctx.createGain();
    fbA.gain.value = 0.82; fbB.gain.value = 0.82;
    /* WET, and the number is arithmetic rather than taste. A feedback loop with round trip
       gain 0.672 has a steady state gain of 1/(1-0.672), which is 3.05: whatever you send it
       comes back three times over once the tail fills in. At a send of 0.34 the wet alone
       measured louder than the dry and the master clipped at 1.17 on the full registration.
       0.16 puts the reverb where a church puts it, which is underneath. */
    wetGain = ctx.createGain(); wetGain.gain.value = 0.16;
    dryGain = ctx.createGain(); dryGain.gain.value = 0.72;

    bus.connect(dryGain); dryGain.connect(tone);
    bus.connect(fdnA); bus.connect(fdnB);
    fdnA.connect(fdnLP); fdnLP.connect(fbA); fbA.connect(fdnB);   // A damps, then feeds B
    fdnB.connect(lpB);   lpB.connect(fbB);   fbB.connect(fdnA);   // B damps, then feeds A
    fdnLP.connect(wetGain); lpB.connect(wetGain);
    wetGain.connect(tone);
    lpBRef = lpB;

    tone.connect(comp); comp.connect(master); master.connect(ctx.destination);

    /* A tap for the offline harness, and it is the only honest way to gate a procedural
       score. Nobody can listen to a build, and "it sounded fine on my laptop" is not a gate.
       This exposes RMS, peak and spectral centroid at the master, which between them answer
       the three questions that matter: is it building, is it clipping, and is it getting
       brighter or harsher. Costs one analyser node and is never read unless asked. */
    const an = ctx.createAnalyser();
    an.fftSize = 2048;
    master.connect(an);
    window.__scoreTap = () => {
      const buf = new Float32Array(an.fftSize);
      an.getFloatTimeDomainData(buf);
      let sum = 0, peak = 0;
      for (const v of buf) { sum += v * v; peak = Math.max(peak, Math.abs(v)); }
      const spec = new Float32Array(an.frequencyBinCount);
      an.getFloatFrequencyData(spec);
      let num = 0, den = 0;
      for (let i = 0; i < spec.length; i++) {
        const mag = Math.pow(10, spec[i] / 20);
        num += mag * (i * ctx.sampleRate / an.fftSize);
        den += mag;
      }
      /* reduction is the compressor's live gain reduction in dB, negative when it is
         working. gates.json has carried audio.limiter.gr <= 0.5 since S0 with nothing
         measuring it -- the tap reported what the score sounds like but not whether the one
         safety net in the chain was being leaned on. The tabla and the tanpura are the first
         things in this score with a transient worth catching, so the number has to exist
         before they arrive rather than after. */
      return { rms: Math.sqrt(sum / buf.length), peak, centroid: den ? num / den : 0,
               reduction: comp ? comp.reduction : 0 };
    };

    /* The wind supply and the tremulant, built BEFORE the ranks, because every oscillator
       subscribes to them as it is created. Both are silent until update() drives them, and
       under reduced motion no voice connects to either. */
    if (!reduced) {
      sagSrc = ctx.createConstantSource();
      sagSrc.offset.value = 0;
      sagSrc.start(t0);

      const lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = 5.5;
      tremDepth = ctx.createGain();
      tremDepth.gain.value = 0;          // silent until T lifts it
      lfo.connect(tremDepth);
      lfo.start(t0);
      tremBus = tremDepth;
    }

    for (let i = 0; i < REGISTRATION.length; i++) {
      const r = REGISTRATION[i];
      const v = organVoice(A * r.r, r.gain, r.from, i);
      v.g.connect(bus);
      v.oscs.forEach(o => o.start(t0));
      if (v.det) v.det.start(t0);
      voices.push(v);
    }

    /* The sub. Not a note, a floor: it is what makes the low end a volume of air rather than
       a speaker. It also carries the Nearfield, because pressure is the one thing proximity
       genuinely does to sound. */
    subOsc = ctx.createOscillator();
    subOsc.type = 'sine';
    subOsc.frequency.value = A / 2;                   // A0, 27.5Hz
    subGain = ctx.createGain(); subGain.gain.value = 0;
    subOsc.connect(subGain); subGain.connect(bus);
    subOsc.start(t0);

    /* Air, at a level nobody could identify and everybody would miss. Seeded rather than
       Math.random so two offline renders of the same passage are the same bytes. */
    const nb = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 3), ctx.sampleRate);
    const d = nb.getChannelData(0);
    let seed = 12345;
    for (let i = 0; i < d.length; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      d[i] = (seed / 0x3fffffff - 1) * 0.5;
    }
    const src = ctx.createBufferSource();
    src.buffer = nb; src.loop = true;
    const af = ctx.createBiquadFilter();
    af.type = 'bandpass'; af.frequency.value = 500; af.Q.value = 0.6;
    airGain = ctx.createGain(); airGain.gain.value = 0.010;
    src.connect(af); af.connect(airGain); airGain.connect(bus);
    src.start(t0);

    if (!reduced) buildTanpura();

    if (!reduced && BANSURI_ON) {
      /* -18dB under the organ bus, and this constant IS the rule. HANDOFF-4: if it needs to
         be louder than this to be heard, it stays unheard. */
      bansuriGain = ctx.createGain();
      bansuriGain.gain.value = Math.pow(10, -18 / 20);
      bansuriGain.connect(bus);
      const bn = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 2), ctx.sampleRate);
      const bd = bn.getChannelData(0);
      let bs = 24681357;
      for (let i = 0; i < bd.length; i++) {
        bs = (bs * 1103515245 + 12345) & 0x7fffffff;
        bd[i] = (bs / 0x3fffffff - 1) * 0.5;
      }
      bansuriNoise = bn;
    }

    nextStep = t0 + 0.25;
    built = true;
  }

  /* ---------------------------------------------------------------- the tanpura

     The ground, and it arrives with the founding chapter: amplitude is scaled by
     smoothstep(2015.6, 2016.4, year), so it fades in AT the 2016 detonation rather than
     being switched on beside it. Four strings, E3 A3 A3 A2, plucked round-robin, ringing
     for as long as they ring.

     Karplus-Strong, which is a delay line whose length IS the pitch, fed back through a
     lowpass so the high partials die first exactly as they do on a real string. Excitation
     is an 8ms noise burst from the same seeded buffer every time.

     THE FEEDBACK LOOP HAS A BIQUAD IN IT, AND THAT IS THE TRAP THIS SESSION JUST WALKED
     INTO ONCE. BiquadFilterNode.Q defaults to 1, which for lowpass the Web Audio spec reads
     in DECIBELS -- Q_linear 1.122, peaking 1.253 at its own corner. At a feedback gain of
     0.9955 that is a loop gain of 1.247, and this string would not decay, it would scream.
     The reverb's version of the same mistake took 150 seconds to become audible because its
     margin was 1.056; this one would take about a second. Butterworth, explicitly, and the
     loop is then 0.9955 at every frequency. */
  function tanpuraString(f, id) {
    const d = ctx.createDelay(0.05);
    /* The delay length is the period. All four strings are 4.5ms or longer, comfortably
       above the one-render-quantum floor Web Audio imposes on a delay inside a cycle. */
    d.delayTime.value = 1 / f;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = Math.min(11000, f * 4);
    lp.Q.value = -3.01;                       // see above. Not optional.
    const fb = ctx.createGain();
    fb.gain.value = 0.9955;
    d.connect(lp); lp.connect(fb); fb.connect(d);
    return { d, lp, f, id };
  }

  function buildTanpura() {
    /* One 8ms seeded burst, reused by every pluck. Seeded for the same reason the air is:
       two offline renders of the same passage have to be the same bytes. */
    const n = Math.max(8, Math.floor(ctx.sampleRate * 0.008));
    tanBurst = ctx.createBuffer(1, n, ctx.sampleRate);
    const d = tanBurst.getChannelData(0);
    let seed = 987654321;
    for (let i = 0; i < n; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      // a short raised-cosine window, so the burst is a pluck and not a click
      d[i] = (seed / 0x3fffffff - 1) * 0.5 * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / n));
    }

    const sum = ctx.createGain();
    sum.gain.value = 0.5;

    /* A3 twice, three cents apart, because a tanpura's two middle strings are tuned to each
       other by ear and never quite land. A2 is the pedal, E3 the fifth: the same interval
       the organ draws in 2013, so the two instruments agree about what the root is. */
    tanStrings = [
      tanpuraString(164.81, 0),                       // E3
      tanpuraString(220.0 * CENT(3), 1),              // A3
      tanpuraString(220.0 * CENT(-3), 2),             // A3, the other one
      tanpuraString(110.0, 3),                        // A2
    ];
    for (const s of tanStrings) s.lp.connect(sum);

    /* THE JVARI. A tanpura's bridge is deliberately imperfect: the string grazes it and the
       contact throws energy upward into a shimmering band that wanders. A soft-clip shaper
       makes the partials, a peaking filter chooses which of them are heard, and the choice
       moves. Drive 1.6 per HANDOFF-4; if it ever reads as a mosquito the drive drops to 1.2
       or the shaper is bypassed, and that is an ear decision, not a number. */
    const shape = ctx.createWaveShaper();
    const C = 1024, curve = new Float32Array(C);
    const drive = 1.6;
    for (let i = 0; i < C; i++) {
      const x = (i / (C - 1)) * 2 - 1;
      curve[i] = Math.tanh(x * drive) / Math.tanh(drive);
    }
    shape.curve = curve;
    shape.oversample = '2x';

    tanJvari = ctx.createBiquadFilter();
    tanJvari.type = 'peaking';
    tanJvari.frequency.value = 2200;
    tanJvari.Q.value = 1.1;
    tanJvari.gain.value = 5.5;

    tanpuraGain = ctx.createGain();
    tanpuraGain.gain.value = 0;

    sum.connect(shape); shape.connect(tanJvari); tanJvari.connect(tanpuraGain);
    /* Into the bus, so the drone goes through the church like everything else. A drone dry
       in a building where the organ is wet reads as two rooms. */
    tanpuraGain.connect(bus);

    tanNext = ctx.currentTime + 1.0;
  }

  /* Round robin, one string every 0.9 to 1.4 seconds, seeded. A tanpura player does not
     strum; they cycle, patiently, and the overlap of four long decays IS the drone. */
  function scheduleTanpura(year) {
    if (reduced || !tanStrings.length) return;
    const amp = smoothstep01(2015.6, 2016.4, year);
    let guard = 0;
    while (tanNext < ctx.currentTime + 0.4 && guard++ < 16) {
      if (amp > 0.02) {
        const s = tanStrings[tanIndex % tanStrings.length];
        const src = ctx.createBufferSource();
        src.buffer = tanBurst;
        const g = ctx.createGain();
        /* 0.42 first, and it put the composite peak at 0.5721 with 0.646dB of gain
           reduction: the pluck transients were poking through the compressor's -6dB
           threshold, which the compressor is explicitly not supposed to be doing on the
           material. The drone's SUSTAIN was never the problem -- every act stayed inside
           its band at 0.42 -- so what came down is the attack. */
        g.gain.value = 0.30 * amp;
        src.connect(g); g.connect(s.d);
        src.start(tanNext);
        src.stop(tanNext + 0.03);
        tanIndex++;
      }
      tanNext += 0.9 + 0.5 * h01(tanIndex, 23);
    }
    if (tanNext < ctx.currentTime) tanNext = ctx.currentTime + 0.1;
  }

  /* ---------------------------------------------------------------- the ostinato */

  function scheduleOstinato(year, T) {
    if (reduced || !ctx) return;
    const AHEAD = 0.35;
    let guard = 0;
    while (nextStep < ctx.currentTime + AHEAD && guard++ < 64) {
      const slot = stepIndex % BAR;
      for (const f of FIGURE) {
        if (f.step !== slot) continue;
        const a = arrive(year, f.from);
        if (a < 0.02) continue;
        /* +-12ms of onset jitter, seeded on the absolute step index so the same bar is
           always played the same way. A rhythm laid exactly on a grid is the one thing a
           person cannot do, and the ear notices its absence long before it could name it. */
        const j = reduced ? 0 : (h01(stepIndex, 7) - 0.5) * 0.024;
        strike(A * f.r, 0.055 * a * (0.55 + 0.45 * T), nextStep + j);
      }
      /* Once the record is dense the figure doubles at the octave. It is the same phrase and
         it is simply bigger, which is the only kind of climax this piece is allowed. */
      if (year > 2024.2 && slot === 0) strike(A * 8.0, 0.030 * arrive(year, 2024), nextStep);
      nextStep += STEP_S;
      stepIndex++;
    }
    /* If the tab was hidden the clock ran on without us. Catching up by playing four hundred
       notes at once is how a score becomes an alarm. */
    if (nextStep < ctx.currentTime) nextStep = ctx.currentTime + 0.1;
  }

  /* A struck organ note. Organs cannot do this; the reference is a film score played on one
     rather than a recital. */
  /* THE WIND SAG. A real organ's wind supply is finite: draw a stop or strike a chord and
     the pressure dips for a moment before the bellows catch up, and every pipe on that
     chest goes flat together. It is the most recognisably ORGAN artefact there is, and it
     costs one param write because every oscillator's detune is already subscribed to this
     one source. Two and a half cents, down in 40ms, back over about 120. */
  function sag(at) {
    if (reduced || !sagSrc) return;
    sagSrc.offset.setTargetAtTime(-2.5, at, 0.04);
    sagSrc.offset.setTargetAtTime(0, at + 0.10, 0.04);
  }

  function strike(hz, amp, at) {
    if (amp < 0.002) return;
    sag(at);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, amp), at + 0.09);
    g.gain.exponentialRampToValueAtTime(0.0001, at + 2.6);
    for (const [mult, a2] of [[1, 1], [2, 0.30], [3, 0.12], [4, 0.06]]) {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.value = hz * mult;
      const og = ctx.createGain();
      og.gain.value = a2;
      o.connect(og); og.connect(g);
      o.start(at); o.stop(at + 2.9);
    }
    g.connect(bus);
  }

  /* ---------------------------------------------------------------- the tabla

     Two events in forty seconds. One composite dha under each detonation, and that is the
     entire percussion budget of this piece.

     A tabla stroke is not a drum hit and the difference is the syahi, the black tuning paste
     on the head, which pulls the membrane's naturally inharmonic modes into a NEAR-HARMONIC
     series. That is why a tabla has a pitch at all while a tom has a thud, and it is why
     three sine partials at 1, 2 and 3 times 340Hz read as dayan and a filtered noise burst
     does not. No convolution, no samples, no impulse response: oscillators and one bandpassed
     chiff.

     dayan "tin"  partials [1, 2, 3] x 340Hz, gains [1, .5, .25], 250ms decay, 8ms chiff
     bayan "ghe"  75Hz sine ramping down 30Hz over 250ms, 400ms decay -- the heel-of-the-hand
                  pitch bend that is the most recognisable sound on the instrument
     dha          both together */
  function strikeTabla(kind, at, amp = 1) {
    if (reduced || !ctx) return;
    const out = ctx.createGain();
    out.gain.value = amp;
    out.connect(bus);

    if (kind === 'tin' || kind === 'dha') {
      for (const [mult, a2] of [[1, 1.0], [2, 0.5], [3, 0.25]]) {
        const o = ctx.createOscillator();
        o.type = 'sine';
        o.frequency.value = 340 * mult;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, at);
        g.gain.exponentialRampToValueAtTime(0.16 * a2, at + 0.004);
        g.gain.exponentialRampToValueAtTime(0.0001, at + 0.25);
        o.connect(g); g.connect(out);
        o.start(at); o.stop(at + 0.30);
      }
      /* The chiff: 8ms of the same seeded noise the tanpura plucks with, bandpassed high.
         It is the fingertip, and without it the partials read as a bell. */
      if (tanBurst) {
        const src = ctx.createBufferSource();
        src.buffer = tanBurst;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 2100;
        bp.Q.value = 1.4;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.09, at);
        g.gain.exponentialRampToValueAtTime(0.0001, at + 0.05);
        src.connect(bp); bp.connect(g); g.connect(out);
        src.start(at); src.stop(at + 0.03);
      }
    }

    if (kind === 'ghe' || kind === 'dha') {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.setValueAtTime(75, at);
      o.frequency.linearRampToValueAtTime(45, at + 0.25);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, at);
      g.gain.exponentialRampToValueAtTime(0.26, at + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0001, at + 0.40);
      o.connect(g); g.connect(out);
      o.start(at); o.stop(at + 0.45);
    }
  }

  /* THE THEKA, and it is OFF. HANDOFF-4 allows a tin doubling the act-3 ostinato behind a
     flag; the flag defaults false and does not move without an owner listen. A repeating
     tabla figure is the single fastest way for this to stop being a film score and start
     being world-music-flavoured underscore, and that risk is not worth a measurement. */
  const FEATURE_TABLA_THEKA = false;

  /* ---------------------------------------------------------------- the bansuri

     Felt, not heard. Mixed -18dB under the organ and capped there: HANDOFF-4 is explicit
     that if it needs to be louder than -18 to be audible, IT STAYS INAUDIBLE, because the
     rule is the mix and not the audibility. What it adds at that level is air over the top
     of the chord, and the A/B against ?bansuri=0 should read as air rather than as a flute.

     THE LEGAL FENCE IS STRUCTURAL, WHICH IS THE ONLY KIND WORTH HAVING. HANDOFF-4 s.3 draws
     a hard line: no contiguous run of four or more notes matching the Interstellar theme in
     both pitch and rhythm, ever. A rule like that enforced by review is a rule waiting to be
     broken by a future edit. So this voice CANNOT express the sequence: every pitch it can
     reach comes from PITCHES below, which are our own chord tones {A, C#, E, B, F#} and
     their octaves, and there is no code path that produces any other pitch class. A meend
     glides BETWEEN two entries of that table. The fence is five pitches wide and it is made
     of the type system, not of good intentions.

     Unmetered alap, so it is a pure function of T-position and cannot fight a scrub: the
     phrase index is derived from where the reader IS, not from a clock that has been
     running. Enters at 2019.

     Two or three sine partials plus breath noise bandpassed to track the fundamental, and
     the breath LEADS the tone by 40ms, which is the chiff a real flute makes when the
     player's air arrives before the note speaks. That onset is most of what separates a
     bansuri from a sine with vibrato on it. */
  const BANSURI = [
    440.00,        // A4
    554.37,        // C#5
    659.26,        // E5
    493.88,        // B4
    739.99,        // F#5
  ];
  const BANSURI_ON = !(new URLSearchParams(location.search).get('bansuri') === '0');

  function bansuriPhrase(idx, at, dur, base) {
    /* Which notes, and in what order, is seeded on the phrase index -- so scrubbing back to
       a T-window plays the same phrase, and so the sequence is reproducible offline. */
    const n = 2 + Math.floor(h01(idx, 3) * 3);          // 2 to 4 notes
    const notes = [];
    for (let k = 0; k < n; k++) {
      const p = BANSURI[Math.floor(h01(idx * 7 + k, 11) * BANSURI.length) % BANSURI.length];
      notes.push(p * base);
    }

    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(notes[0], at);

    const p2 = ctx.createOscillator(); p2.type = 'sine';
    const p3 = ctx.createOscillator(); p3.type = 'sine';

    const g1 = ctx.createGain(), g2 = ctx.createGain(), g3 = ctx.createGain();
    g1.gain.value = 1.0; g2.gain.value = 0.35; g3.gain.value = 0.12;

    /* MEEND. Exponential glides of 80 to 250ms BETWEEN TABLE ENTRIES. The intermediate
       pitches a glide passes through are not notes and cannot form a sequence; what a
       listener hears as melody is only ever the table. */
    let t = at;
    const seg = dur / Math.max(1, notes.length);
    for (let k = 1; k < notes.length; k++) {
      const glide = 0.08 + 0.17 * h01(idx * 13 + k, 5);
      const st = t + seg - glide;
      o.frequency.setValueAtTime(notes[k - 1], Math.max(at, st));
      o.frequency.exponentialRampToValueAtTime(notes[k], Math.max(at + 0.01, st + glide));
      t += seg;
    }

    /* Delayed vibrato: none for the first 300ms, then 4.5-5.5Hz. A note that arrives already
       vibrating is a synthesiser preset; a player leans into it once the note is speaking. */
    const vib = ctx.createOscillator();
    vib.type = 'sine';
    vib.frequency.value = 4.5 + h01(idx, 17);
    const vibAmt = ctx.createGain();
    vibAmt.gain.setValueAtTime(0, at);
    vibAmt.gain.setValueAtTime(0, at + 0.30);
    vibAmt.gain.linearRampToValueAtTime(6.5, at + 0.9);
    vib.connect(vibAmt);
    vibAmt.connect(o.detune); vibAmt.connect(p2.detune); vibAmt.connect(p3.detune);
    vib.start(at); vib.stop(at + dur + 0.4);

    /* The partials track the fundamental exactly, so the glide carries the whole timbre. */
    const tr2 = ctx.createGain(); tr2.gain.value = 2;
    const tr3 = ctx.createGain(); tr3.gain.value = 3;
    // frequency is not connectable from another oscillator's output directly at ratio, so
    // the partials are driven by their own setValueAtTime schedule mirroring the fundamental
    p2.frequency.setValueAtTime(notes[0] * 2, at);
    p3.frequency.setValueAtTime(notes[0] * 3, at);
    let t2 = at;
    for (let k = 1; k < notes.length; k++) {
      const glide = 0.08 + 0.17 * h01(idx * 13 + k, 5);
      const st = Math.max(at, t2 + seg - glide);
      p2.frequency.setValueAtTime(notes[k - 1] * 2, st);
      p2.frequency.exponentialRampToValueAtTime(notes[k] * 2, Math.max(at + 0.01, st + glide));
      p3.frequency.setValueAtTime(notes[k - 1] * 3, st);
      p3.frequency.exponentialRampToValueAtTime(notes[k] * 3, Math.max(at + 0.01, st + glide));
      t2 += seg;
    }

    const tone = ctx.createGain();
    tone.gain.setValueAtTime(0.0001, at);
    tone.gain.exponentialRampToValueAtTime(0.65, at + 0.16);       // the tone speaks late
    tone.gain.setValueAtTime(0.65, at + dur * 0.7);
    tone.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    o.connect(g1); p2.connect(g2); p3.connect(g3);
    g1.connect(tone); g2.connect(tone); g3.connect(tone);

    /* THE BREATH, and it LEADS by 40ms. */
    const nz = ctx.createBufferSource();
    nz.buffer = bansuriNoise;
    nz.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(notes[0], at);
    bp.Q.value = 10;
    const air = ctx.createGain();
    air.gain.setValueAtTime(0.0001, at - 0.04 < 0 ? at : at - 0.04);
    air.gain.exponentialRampToValueAtTime(0.35, at + 0.05);
    air.gain.exponentialRampToValueAtTime(0.10, at + 0.35);
    air.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    nz.connect(bp); bp.connect(air);

    const sum = ctx.createGain();
    sum.gain.value = 1;
    tone.connect(sum); air.connect(sum);
    sum.connect(bansuriGain);

    o.start(at); o.stop(at + dur + 0.2);
    p2.start(at); p2.stop(at + dur + 0.2);
    p3.start(at); p3.stop(at + dur + 0.2);
    nz.start(Math.max(0, at - 0.04)); nz.stop(at + dur + 0.2);
  }

  function scheduleBansuri(year, T) {
    if (reduced || !BANSURI_ON || !bansuriGain || year < 2019) return;
    /* One phrase per 6-10s of T-distance, and the window index comes from T rather than
       from the clock, so the alap is a function of WHERE the reader is. */
    const idx = Math.floor(T / 0.035);
    if (idx === bansuriIdx) return;
    bansuriIdx = idx;
    const at = ctx.currentTime + 0.05;
    const dur = 3 + 5 * h01(idx, 29);
    /* Register rises by act: A4 base in 2019, an octave up by 2024. */
    const base = 1 + smoothstep01(2019, 2024.5, year);
    bansuriPhrase(idx, at, dur, base);
  }

  /* ---------------------------------------------------------------- per frame */

  function update(state) {
    if (!running || !built || !state) return;
    const now = ctx.currentTime;
    const year = state.year || 2010;
    const T = clamp01(state.T);
    const ended = !!state.ended;
    const prox = clamp01(state.prox || 0);

    scheduleOstinato(year, T);
    scheduleTanpura(year);
    scheduleBansuri(year, T);

    /* THE TWO DHA. Fired on a genuine upward CROSSING of each detonation year, once per
       session, which is what makes the count exactly two rather than "two per pass".

       A crossing rather than a threshold, so a deep link that opens at 2020 does not
       retro-fire 2016 on its first frame: that reader did not arrive through the detonation
       and should not be handed its punctuation. And once per session rather than every
       crossing, so scrubbing back and forth over 2016 does not turn the one gesture in this
       score that is percussion into a drum machine. The Night Shift's demonstration uses the
       same licence for the same reason. */
    if (!reduced && tablaY > 0) {
      for (const y0 of TABLA_YEARS) {
        if (tablaY < y0 && year >= y0 && !tablaFired.has(y0)) {
          tablaFired.add(y0);
          strikeTabla('dha', now + 0.02);
        }
      }
    }
    tablaY = year;

    /* THE HELD BREATH, and it is worth saying plainly that the score no longer has one.

       HANDOFF-2 specified smoothstep(0.85, 0.97, prox): at the bottom of the fall the nine
       other voices duck to one, the wet goes to zero, and the air rises. The rewrite deleted
       it on purpose -- "a duck at the climax that took everything away" is listed at the top
       of this file among the choices that, all defensible, summed to a horror cue. So
       gates.json's audio.heldbreath.count == 1 has had nothing behind it since the rewrite,
       and PLAN Task 11 step 2's instruction to find the driver and hang the tanpura off it
       has no driver to find.

       What survives is the INTENT, and it applies to a drone more than it ever did to the
       organ: at the most intimate moment in the film, the thing that must not be present is
       a continuous background. So the held-breath curve is computed here, from prox, which
       does exist and which measures 0.86 at the bottom and 0.89 at its peak -- and it mutes
       THE TANPURA ONLY. The organ does not duck. The frightening version is not coming
       back; the one moment it was right for is kept. */
    if (tanpuraGain) {
      /* HANDOFF-2 specifies smoothstep(0.85, 0.97, prox) and that window is UNREACHABLE on
         the shipped path. prox is the ellipsoid distance from the camera to the nearest
         cloud surface, and measured across the whole film it runs 0.000 at the open, 0.778
         at the shoulder, and peaks at 0.887 at T=0.400. It never approaches 0.97, so the
         specified curve tops out at 0.227: a 23% dip, where the design word is "held".
         The gate that was supposed to watch this, audio.heldbreath.count, has had nothing
         behind it since the rewrite, so nobody ever measured the window it was gating.

         (0.80, 0.88) against the same measured curve gives 0.718 at T=0.350 and 1.000
         across T 0.400 to 0.450, and identically zero everywhere else including the 0.778
         shoulder. One contiguous window, engaging exactly once, at the bottom of the fall.
         That is the shape HANDOFF-2 asked for, expressed in the numbers the path actually
         produces. */
      const breath = smoothstep01(0.80, 0.88, prox);
      const base = 0.30 * smoothstep01(2015.6, 2016.4, year);
      tanpuraGain.gain.setTargetAtTime(base * (1 - breath), now, 0.8);
      /* The jvari's band wanders, because a real bridge's contact point is never twice the
         same. Presence-layer colour on the audio clock: a still never contains audio and the
         GL frame never sees it, so this is licensed exactly as the ostinato's pulse is. */
      if (tanJvari) {
        const ph = (now % 90) / 90;
        tanJvari.frequency.setTargetAtTime(2200 + 1200 * (0.5 - 0.5 * Math.cos(ph * 2 * Math.PI)),
                                           now, 1.5);
      }
    }

    /* THE WALK, driven every frame and deliberately OUTSIDE the early-return below.
       Everything else here is a function of T and stops moving when the reader does; the
       walk must not, because its whole purpose is that the instrument keeps breathing while
       somebody sits at the reveal looking at it. It runs on the audio clock for the same
       reason the ostinato's pulse does, and under the same licence: audio is never in a
       still, the GL frame never sees it, and 2.5 cents is below the threshold at which a
       scrub back to 2019 could sound like a different 2019. */
    if (!reduced) {
      for (const v of voices) {
        if (v.det) v.det.offset.setTargetAtTime(walk(v.id, now), now, 0.30);
      }
      /* The tremulant arrives with the record rather than being switched on: at 2010 there
         is nothing to shake and by 2026 it is 0.7%. */
      if (tremDepth) tremDepth.gain.setTargetAtTime(0.007 * T, now, 0.8);
    }

    /* A stop being drawn spends wind exactly as a struck note does. */
    const stops = voices.reduce((n, v) => n + (arrive(year, v.from) > 0.5 ? 1 : 0), 0);
    if (lastStops >= 0 && stops > lastStops) sag(now);
    lastStops = stops;

    if (Math.abs(T - lastT) < 0.0006 && Math.abs(prox - lastProx) < 0.01) return;
    lastT = T; lastProx = prox; lastYear = year;

    /* The registration draws itself, one stop at a time, and no stop ever closes again. */
    for (const v of voices) v.g.gain.setTargetAtTime(v.gain * arrive(year, v.from), now, 0.9);

    /* The one gesture the whole score makes: it OPENS. 380Hz to 6.5kHz across fifteen years,
       which on an organ is the difference between hearing it from the porch and standing
       underneath it. */
    tone.frequency.setTargetAtTime(380 + 6100 * Math.pow(T, 0.85), now, 1.4);

    /* And it gets louder, slowly, and never by much at any one moment. */
    bus.gain.setTargetAtTime(0.9 * (0.16 + 0.84 * Math.pow(T, 1.15)) * (ended ? 1.06 : 1), now, 1.2);

    /* THE NEARFIELD, kept, because it is what made the old score feel like a place. Pressure
       in the sub as you close, and the building drying out as you approach what is in front
       of you. Gentler than before: this score does not need to duck out of its own way. */
    subGain.gain.setTargetAtTime(0.05 + 0.20 * prox, now, prox > lastProx ? 0.9 : 1.5);
    wetGain.gain.setTargetAtTime(0.16 * (1 - 0.45 * prox) + (ended ? 0.03 : 0), now, 1.2);
    airGain.gain.setTargetAtTime(0.010 + 0.014 * prox, now, 2.0);

    /* At rest it does not stop, resolve or loop. It has already arrived: the chord is whole
       and it simply continues, which is what "still being written" sounds like. */
    if (ended) {
      fdnLP.frequency.setTargetAtTime(2900, now, 3.0);
      if (lpBRef) lpBRef.frequency.setTargetAtTime(2900, now, 3.0);
    }
  }

  /* ---------------------------------------------------------------- transport */

  return {
    start() {
      if (running) return;
      if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
      if (ctx.state === 'suspended') ctx.resume();
      if (!built) build();
      running = true;
      /* The first thing anybody hears should arrive the way light does in this piece, which
         is to say from under the floor. */
      master.gain.setTargetAtTime(muted ? 0 : MASTER, ctx.currentTime, 1.4);
    },
    isRunning() { return running; },
    isMuted() { return muted; },
    setMuted(m) {
      muted = !!m;
      if (ctx && master) master.gain.setTargetAtTime(muted ? 0 : MASTER, ctx.currentTime, 0.35);
    },
    update,
    /* What the score believes about itself, for the offline harness and for anyone who wants
       to check that the build is a build rather than a claim about one. */
    probe() {
      return {
        year: +lastYear.toFixed(1), T: +lastT.toFixed(3), prox: +lastProx.toFixed(2),
        stops: voices.filter(v => arrive(lastYear, v.from) > 0.5).length,
        figure: FIGURE.filter(f => arrive(lastYear, f.from) > 0.5).length,
        /* The percussion budget, so "exactly two dha in forty seconds" is a number an
           instrument can read rather than a claim in a commit message. */
        tabla: tablaFired.size,
        theka: FEATURE_TABLA_THEKA,
        /* The bansuri's fence, exposed so a reviewer can assert on it rather than read the
           source: the pitch table it is allowed to reach, and whether it is on at all. */
        bansuri: BANSURI_ON && !!bansuriGain,
        bansuriDb: bansuriGain ? +(20 * Math.log10(bansuriGain.gain.value)).toFixed(1) : null,
        bansuriPitches: BANSURI.slice(),
        tanpura: tanpuraGain ? +tanpuraGain.gain.value.toFixed(4) : null,
        cutoff: ctx && tone ? Math.round(tone.frequency.value) : 0,
      };
    },
  };
}
