/* ============================================================
 * fx.js — Offline Web Audio SFX, 《茉莉花》 BGM & visual FX
 * Zero external requests, zero AI audio, pure overlay animations.
 * ============================================================ */

const SFX_KEY = 'caowei_sfx_enabled';
let _audioCtx = null;
let _sfxEnabled = true;
let _bgmAudio = null;
let _bgmPlaying = false;
let _bgmMasterGain = null;
let _bgmVolume = 0.72;
let _currentTrackId = null;
let _trackTimer = null;
let _trackStep = 0;
let _trackClock = 0;
let _bgmPaused = false;
let _trackStepTimes = [];
let _trackTotalMs = 0;
let _progressTimer = null;
try {
  const sv = parseFloat(localStorage.getItem('caowei_bgm_vol'));
  if (!isNaN(sv) && sv >= 0 && sv <= 1) _bgmVolume = sv;
} catch (e) {}

try {
  const saved = localStorage.getItem(SFX_KEY);
  if (saved === '0') _sfxEnabled = false;
} catch (e) {}

function _ctx() {
  if (!_audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) _audioCtx = new AC();
  }
  if (_audioCtx && _audioCtx.state === 'suspended') {
    try { _audioCtx.resume(); } catch (e) {}
  }
  return _audioCtx;
}

function _noiseBurst(ctx, dur, freq, q, gainAmt, startTime = ctx.currentTime, filterType = 'bandpass') {
  const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) {
    data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.35));
  }
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const filt = ctx.createBiquadFilter();
  filt.type = filterType;
  filt.frequency.value = freq;
  filt.Q.value = q;
  const g = ctx.createGain();
  g.gain.setValueAtTime(gainAmt, startTime);
  g.gain.exponentialRampToValueAtTime(0.001, startTime + dur);
  src.connect(filt);
  filt.connect(g);
  g.connect(ctx.destination);
  src.start(startTime);
  src.stop(startTime + dur + 0.01);
}

/* Procedural stereo hall reverb (cached per AudioContext, zero external files) */
let _reverbNode = null;
function _getReverb(ctx) {
  if (_reverbNode && _reverbNode.context === ctx) return _reverbNode;
  try {
    const dur = 1.65;
    const len = Math.floor(ctx.sampleRate * dur);
    const ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        const env = Math.pow(1 - i / len, 2.3);
        d[i] = (Math.random() * 2 - 1) * env * 0.6;
      }
    }
    const conv = ctx.createConvolver();
    conv.buffer = ir;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 3800;
    const out = ctx.createGain();
    out.gain.value = 0.48;
    conv.connect(lp);
    lp.connect(out);
    out.connect(ctx.destination);
    _reverbNode = conv;
    return conv;
  } catch (e) {
    return null;
  }
}

/* Crisp, pure silvery steel sword ring ("清！") with airy glint & hall reverb */
function _swordClash(ctx, startTime, vol = 0.14, dur = 0.85, pitchScale = 1.0) {
  const rev = _getReverb(ctx);
  const master = ctx.createGain();
  master.gain.setValueAtTime(1.0, startTime);
  master.connect(ctx.destination);
  if (rev) {
    const send = ctx.createGain();
    send.gain.value = 0.50;
    master.connect(send);
    send.connect(rev);
  }

  // Pure sine crystalline steel overtones — clean "清！" ring
  const partials = [
    { f: 2140, a: 0.48, d: 1.00 },
    { f: 3180, a: 0.30, d: 0.84 },
    { f: 4670, a: 0.22, d: 0.64 },
    { f: 6120, a: 0.13, d: 0.45 }
  ];
  partials.forEach((pt) => {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(pt.f * pitchScale, startTime);
    o.frequency.exponentialRampToValueAtTime(pt.f * pitchScale * 0.994, startTime + dur * pt.d);
    g.gain.setValueAtTime(0.0001, startTime);
    g.gain.linearRampToValueAtTime(vol * pt.a, startTime + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0005, startTime + dur * pt.d);
    o.connect(g);
    g.connect(master);
    o.start(startTime);
    o.stop(startTime + dur * pt.d + 0.04);
  });

  // Airy high-pass steel glint (zero muddy mid-range)
  _noiseBurst(ctx, 0.045, 6400 * pitchScale, 1.1, vol * 0.72, startTime, 'highpass');
}

/* Deep ancient battlefield war drum (堂鼓/戰鼓) with booming tail & reverb */
function _warDrum(ctx, startTime, vol = 0.48, pitchScale = 1.0, dur = 1.05) {
  const rev = _getReverb(ctx);
  const master = ctx.createGain();
  master.gain.setValueAtTime(1.0, startTime);
  master.connect(ctx.destination);
  if (rev) {
    const send = ctx.createGain();
    send.gain.value = 0.62;
    master.connect(send);
    send.connect(rev);
  }

  // Big deep chest sub-body
  const sub = ctx.createOscillator();
  const subG = ctx.createGain();
  sub.type = 'sine';
  sub.frequency.setValueAtTime(92 * pitchScale, startTime);
  sub.frequency.exponentialRampToValueAtTime(38 * pitchScale, startTime + dur * 0.72);
  subG.gain.setValueAtTime(0.0001, startTime);
  subG.gain.linearRampToValueAtTime(vol, startTime + 0.009);
  subG.gain.exponentialRampToValueAtTime(0.0006, startTime + dur);
  sub.connect(subG); subG.connect(master);
  sub.start(startTime); sub.stop(startTime + dur + 0.06);

  // Taut drum-skin resonance overtone
  const body = ctx.createOscillator();
  const bodyG = ctx.createGain();
  body.type = 'triangle';
  body.frequency.setValueAtTime(144 * pitchScale, startTime);
  body.frequency.exponentialRampToValueAtTime(62 * pitchScale, startTime + dur * 0.45);
  bodyG.gain.setValueAtTime(0.0001, startTime);
  bodyG.gain.linearRampToValueAtTime(vol * 0.42, startTime + 0.007);
  bodyG.gain.exponentialRampToValueAtTime(0.0007, startTime + dur * 0.62);
  body.connect(bodyG); bodyG.connect(master);
  body.start(startTime); body.stop(startTime + dur * 0.65);

  // Warm low-passed leather strike (no woody knocking)
  const len = Math.max(1, Math.floor(ctx.sampleRate * 0.13));
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.32));
  const nsrc = ctx.createBufferSource();
  nsrc.buffer = buf;
  const nlp = ctx.createBiquadFilter();
  nlp.type = 'lowpass';
  nlp.frequency.value = 300 * pitchScale;
  const ng = ctx.createGain();
  ng.gain.setValueAtTime(vol * 0.55, startTime);
  ng.gain.exponentialRampToValueAtTime(0.001, startTime + 0.13);
  nsrc.connect(nlp); nlp.connect(ng); ng.connect(master);
  nsrc.start(startTime); nsrc.stop(startTime + 0.14);
}

/* Plucked guzheng-like note for 《茉莉花》 */
function _pluckNote(ctx, freq, startTime, dur = 0.55, vol = 0.09) {
  if (!freq || freq <= 0) return;
  const o1 = ctx.createOscillator();
  const o2 = ctx.createOscillator();
  const lp = ctx.createBiquadFilter();
  const g = ctx.createGain();
  o1.type = 'triangle';
  o2.type = 'sine';
  o1.frequency.setValueAtTime(freq, startTime);
  o2.frequency.setValueAtTime(freq * 2, startTime);
  lp.type = 'lowpass';
  lp.frequency.setValueAtTime(freq * 5.2, startTime);
  lp.frequency.exponentialRampToValueAtTime(freq * 1.6, startTime + dur * 0.8);

  const g2 = ctx.createGain();
  g2.gain.setValueAtTime(0.28, startTime);
  g2.gain.exponentialRampToValueAtTime(0.001, startTime + dur * 0.45);

  g.gain.setValueAtTime(0.0001, startTime);
  g.gain.linearRampToValueAtTime(vol, startTime + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0008, startTime + dur);

  o1.connect(lp);
  o2.connect(g2);
  g2.connect(lp);
  lp.connect(g);
  g.connect(ctx.destination);
  o1.start(startTime);
  o2.start(startTime);
  o1.stop(startTime + dur + 0.03);
  o2.stop(startTime + dur + 0.03);
}

/* ─────────── Concert-Hall Multi-Voice BGM Engine (v2.8.6 — Halidon-inspired Warmth) ─────────── */
const _N = {
  r: 0,
  F2: 87.31, G2: 98.00, Ab2: 103.83, A2: 110.00, Bb2: 116.54, B2: 123.47,
  C3: 130.81, Cs3: 138.59, D3: 146.83, Eb3: 155.56, E3: 164.81, F3: 174.61, Fs3: 185.00, G3: 196.00, Ab3: 207.65, A3: 220.00, Bb3: 233.08, B3: 246.94,
  C4: 261.63, Cs4: 277.18, D4: 293.66, Eb4: 311.13, E4: 329.63, F4: 349.23, Fs4: 369.99, G4: 392.00, Ab4: 415.30, A4: 440.00, Bb4: 466.16, B4: 493.88,
  C5: 523.25, Cs5: 554.37, D5: 587.33, Eb5: 622.25, E5: 659.25, F5: 698.46, Fs5: 739.99, G5: 783.99, A5: 880.00, B5: 987.77
};

const _CHORDS = {
  Em:  ['E3', 'G3', 'B3'],
  E:   ['E3', 'Ab3', 'B3'],
  D:   ['D3', 'Fs3', 'A3'],
  Dm:  ['D3', 'F3', 'A3'],
  C:   ['C3', 'E3', 'G3'],
  Cm:  ['C3', 'Eb3', 'G3'],
  G:   ['G3', 'B3', 'D4'],
  G7:  ['G3', 'B3', 'F4'],
  Am:  ['A3', 'C4', 'E4'],
  F:   ['F3', 'A3', 'C4'],
  Fm:  ['F3', 'Ab3', 'C4'],
  B7:  ['B2', 'Eb3', 'Fs3'],
  Bm:  ['B2', 'D3', 'Fs3'],
  Ab:  ['Ab3', 'C4', 'Eb4'],
  Eb:  ['Eb3', 'G3', 'Bb3']
};

let _bgmWarmFilter = null;
function _bgmBus(ctx) {
  if (!_bgmMasterGain || _bgmMasterGain.context !== ctx) {
    _bgmMasterGain = ctx.createGain();
    _bgmMasterGain.gain.value = _bgmVolume;
    // Concert-hall warm tilt: tames harsh upper harmonics for a Halidon-like silky blend
    _bgmWarmFilter = ctx.createBiquadFilter();
    _bgmWarmFilter.type = 'lowpass';
    _bgmWarmFilter.frequency.value = 2850;
    _bgmWarmFilter.Q.value = 0.55;
    _bgmMasterGain.connect(_bgmWarmFilter);
    _bgmWarmFilter.connect(ctx.destination);
    const rev = _getReverb(ctx);
    if (rev) {
      const send = ctx.createGain();
      send.gain.value = 0.45;
      _bgmWarmFilter.connect(send);
      send.connect(rev);
    }
  }
  return _bgmMasterGain;
}

/* Lush concert-hall string section pad (smooth triangle + sine chorus, zero raw buzz) */
function _padChord(ctx, chordName, t0, dur, vol = 0.032) {
  const notes = _CHORDS[chordName];
  if (!notes) return;
  const bus = _bgmBus(ctx);
  notes.forEach((n) => {
    const f = _N[n];
    if (!f) return;
    const o1 = ctx.createOscillator();
    const o2 = ctx.createOscillator();
    const lp = ctx.createBiquadFilter();
    const g = ctx.createGain();
    o1.type = 'triangle';
    o2.type = 'sine';
    o1.frequency.setValueAtTime(f * 0.9985, t0);
    o2.frequency.setValueAtTime(f * 1.0015, t0);
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(Math.min(1080, f * 2.8), t0);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(vol, t0 + Math.min(0.22, dur * 0.30));
    g.gain.setValueAtTime(vol * 0.86, t0 + Math.max(0.24, dur * 0.72));
    g.gain.exponentialRampToValueAtTime(0.0005, t0 + dur + 0.16);
    o1.connect(lp); o2.connect(lp); lp.connect(g); g.connect(bus);
    o1.start(t0); o2.start(t0);
    o1.stop(t0 + dur + 0.2); o2.stop(t0 + dur + 0.2);
  });
}

/* Warm French horn / bowed violin-cello blend (silky, never harsh sawtooth buzz) */
function _hornStringVoice(ctx, freq, t0, dur, vol = 0.085) {
  if (!freq) return;
  const bus = _bgmBus(ctx);
  const o1 = ctx.createOscillator();
  const o2 = ctx.createOscillator();
  const vib = ctx.createOscillator();
  const vibG = ctx.createGain();
  const lp = ctx.createBiquadFilter();
  const g = ctx.createGain();
  o1.type = 'triangle';
  o2.type = 'sine';
  o1.frequency.setValueAtTime(freq, t0);
  o2.frequency.setValueAtTime(freq * 1.002, t0);
  vib.type = 'sine';
  vib.frequency.setValueAtTime(5.1, t0);
  vibG.gain.setValueAtTime(freq * 0.0032, t0);
  vib.connect(vibG);
  vibG.connect(o1.frequency);
  lp.type = 'lowpass';
  lp.frequency.setValueAtTime(Math.min(1550, freq * 2.9), t0);
  lp.frequency.linearRampToValueAtTime(Math.min(2000, freq * 3.6), t0 + Math.min(0.12, dur * 0.28));
  lp.frequency.exponentialRampToValueAtTime(Math.max(480, freq * 1.9), t0 + dur);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.linearRampToValueAtTime(vol, t0 + Math.min(0.065, dur * 0.2));
  g.gain.setValueAtTime(vol * 0.88, t0 + Math.max(0.08, dur * 0.68));
  g.gain.exponentialRampToValueAtTime(0.0006, t0 + dur + 0.08);
  o1.connect(lp); o2.connect(lp); lp.connect(g); g.connect(bus);
  o1.start(t0); o2.start(t0); vib.start(t0);
  o1.stop(t0 + dur + 0.12); o2.stop(t0 + dur + 0.12); vib.stop(t0 + dur + 0.12);
}

/* Concert grand piano voice: fundamental sine + warm 2nd/3rd harmonics + sustain pedal decay */
function _pianoVoice(ctx, freq, t0, dur = 0.9, vol = 0.095) {
  if (!freq) return;
  const bus = _bgmBus(ctx);
  const o1 = ctx.createOscillator();
  const o2 = ctx.createOscillator();
  const o3 = ctx.createOscillator();
  const g2 = ctx.createGain();
  const g3 = ctx.createGain();
  const lp = ctx.createBiquadFilter();
  const g = ctx.createGain();
  o1.type = 'sine';
  o2.type = 'triangle';
  o3.type = 'sine';
  o1.frequency.setValueAtTime(freq, t0);
  o2.frequency.setValueAtTime(freq * 2.0008, t0);
  o3.frequency.setValueAtTime(freq * 3.001, t0);
  g2.gain.setValueAtTime(0.32, t0);
  g2.gain.exponentialRampToValueAtTime(0.001, t0 + Math.min(0.65, dur * 0.72));
  g3.gain.setValueAtTime(0.11, t0);
  g3.gain.exponentialRampToValueAtTime(0.001, t0 + Math.min(0.32, dur * 0.45));
  lp.type = 'lowpass';
  lp.frequency.setValueAtTime(Math.min(2600, freq * 5.2), t0);
  lp.frequency.exponentialRampToValueAtTime(Math.max(420, freq * 1.45), t0 + dur * 0.95);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.linearRampToValueAtTime(vol, t0 + 0.011);
  g.gain.exponentialRampToValueAtTime(vol * 0.42, t0 + Math.min(0.28, dur * 0.35));
  g.gain.exponentialRampToValueAtTime(0.0005, t0 + dur + 0.35);
  o1.connect(lp); o2.connect(g2); g2.connect(lp); o3.connect(g3); g3.connect(lp);
  lp.connect(g); g.connect(bus);
  o1.start(t0); o2.start(t0); o3.start(t0);
  o1.stop(t0 + dur + 0.38); o2.stop(t0 + dur + 0.38); o3.stop(t0 + dur + 0.38);
}

/* Expressive English horn / bamboo flute lead */
function _windVoice(ctx, freq, t0, dur, vol = 0.08, bright = false) {
  if (!freq) return;
  const bus = _bgmBus(ctx);
  const o = ctx.createOscillator();
  const vib = ctx.createOscillator();
  const vibG = ctx.createGain();
  const lp = ctx.createBiquadFilter();
  const g = ctx.createGain();
  o.type = bright ? 'triangle' : 'sine';
  o.frequency.setValueAtTime(freq, t0);
  vib.type = 'sine';
  vib.frequency.setValueAtTime(5.2, t0);
  vibG.gain.setValueAtTime(freq * 0.0038, t0);
  vib.connect(vibG);
  vibG.connect(o.frequency);
  lp.type = 'lowpass';
  lp.frequency.setValueAtTime(bright ? Math.min(2400, freq * 3.8) : Math.min(1450, freq * 2.8), t0);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.linearRampToValueAtTime(vol, t0 + 0.055);
  g.gain.setValueAtTime(vol * 0.9, t0 + Math.max(0.08, dur * 0.72));
  g.gain.exponentialRampToValueAtTime(0.0006, t0 + dur + 0.06);
  o.connect(lp); lp.connect(g); g.connect(bus);
  o.start(t0); vib.start(t0);
  o.stop(t0 + dur + 0.1); vib.stop(t0 + dur + 0.1);
}

/* Plucked guzheng / harp routed through BGM bus */
function _bgmPluck(ctx, freq, t0, dur = 0.65, vol = 0.072) {
  if (!freq) return;
  const bus = _bgmBus(ctx);
  const o1 = ctx.createOscillator();
  const o2 = ctx.createOscillator();
  const lp = ctx.createBiquadFilter();
  const g = ctx.createGain();
  o1.type = 'triangle';
  o2.type = 'sine';
  o1.frequency.setValueAtTime(freq, t0);
  o2.frequency.setValueAtTime(freq * 2, t0);
  lp.type = 'lowpass';
  lp.frequency.setValueAtTime(freq * 4.2, t0);
  lp.frequency.exponentialRampToValueAtTime(freq * 1.35, t0 + dur * 0.85);
  const g2 = ctx.createGain();
  g2.gain.setValueAtTime(0.22, t0);
  g2.gain.exponentialRampToValueAtTime(0.001, t0 + dur * 0.45);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.linearRampToValueAtTime(vol, t0 + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0006, t0 + dur + 0.08);
  o1.connect(lp); o2.connect(g2); g2.connect(lp); lp.connect(g); g.connect(bus);
  o1.start(t0); o2.start(t0);
  o1.stop(t0 + dur + 0.1); o2.stop(t0 + dur + 0.1);
}

/* Warm contrabass / cello pizzicato + soft timpani */
function _bgmBass(ctx, freq, t0, dur = 0.36, vol = 0.082, timpani = false) {
  if (!freq) return;
  const bus = _bgmBus(ctx);
  const o = ctx.createOscillator();
  const lp = ctx.createBiquadFilter();
  const g = ctx.createGain();
  o.type = 'triangle';
  o.frequency.setValueAtTime(freq, t0);
  lp.type = 'lowpass';
  lp.frequency.value = timpani ? 340 : 280;
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.linearRampToValueAtTime(vol, t0 + 0.018);
  g.gain.exponentialRampToValueAtTime(0.0006, t0 + dur + 0.08);
  o.connect(lp); lp.connect(g); g.connect(bus);
  o.start(t0); o.stop(t0 + dur + 0.1);
  if (timpani) {
    const k = ctx.createOscillator();
    const kg = ctx.createGain();
    k.type = 'sine';
    k.frequency.setValueAtTime(freq * 1.04, t0);
    k.frequency.exponentialRampToValueAtTime(Math.max(42, freq * 0.88), t0 + 0.28);
    kg.gain.setValueAtTime(vol * 1.05, t0);
    kg.gain.exponentialRampToValueAtTime(0.0008, t0 + 0.34);
    k.connect(kg); kg.connect(bus);
    k.start(t0); k.stop(t0 + 0.36);
  }
}

/* ── 7 Audited Full-Length Tracks (2 Chinese-style FIRST, strict barlines & harmony) ── */
let _lastPadChord = null;
const _MUSIC_TRACKS = [
  {
    id: 'jasmine',
    title: '《茉莉花》Jasmine Flower',
    subtitle: '中國風・江南五聲（竹笛＋古箏撥弦＋溫潤弦墊）',
    beatMs: 530,
    style: 'chinese',
    score: [
      // 好一朵美麗的茉莉花
      ['E4', 1, 'C', 'C3', true], ['E4', 0.5, 'C', 'G2', false], ['G4', 0.5, 'C', 'C3', false], ['A4', 0.5, 'Am', 'A2', false], ['C5', 0.5, 'Am', 'E3', false], ['C5', 0.5, 'Am', 'A2', false], ['A4', 0.5, 'Am', 'E3', false],
      ['G4', 1, 'G', 'G2', true], ['G4', 0.5, 'G', 'D3', false], ['A4', 0.5, 'G', 'G2', false], ['G4', 2, 'C', 'C3', true],
      // 好一朵美麗的茉莉花
      ['E4', 1, 'C', 'C3', true], ['E4', 0.5, 'C', 'G2', false], ['G4', 0.5, 'C', 'C3', false], ['A4', 0.5, 'Am', 'A2', false], ['C5', 0.5, 'Am', 'E3', false], ['C5', 0.5, 'Am', 'A2', false], ['A4', 0.5, 'Am', 'E3', false],
      ['G4', 1, 'G', 'G2', true], ['G4', 0.5, 'G', 'D3', false], ['A4', 0.5, 'G', 'G2', false], ['G4', 2, 'C', 'C3', true],
      // 芬芳美麗滿枝椏
      ['G4', 1, 'C', 'C3', true], ['G4', 1, 'C', 'G2', false], ['G4', 1, 'C', 'C3', false], ['E4', 0.5, 'Am', 'A2', false], ['G4', 0.5, 'Am', 'E3', false],
      ['A4', 1, 'F', 'F2', true], ['A4', 1, 'F', 'C3', false], ['G4', 2, 'C', 'C3', true],
      // 又香又白人人誇
      ['E4', 1, 'C', 'C3', true], ['D4', 0.5, 'G', 'G2', false], ['E4', 0.5, 'C', 'C3', false], ['G4', 1, 'C', 'G2', false], ['E4', 0.5, 'Am', 'A2', false], ['D4', 0.5, 'G', 'G2', false],
      ['C4', 1, 'C', 'C3', true], ['C4', 0.5, 'C', 'G2', false], ['D4', 0.5, 'G', 'G2', false], ['C4', 2, 'C', 'C3', true],
      // 讓我來將你摘下
      ['D4', 0.5, 'G', 'G2', true], ['E4', 0.5, 'C', 'C3', false], ['C4', 1, 'C', 'C3', false], ['D4', 0.5, 'G', 'G2', false], ['E4', 0.5, 'C', 'C3', false], ['G4', 1, 'C', 'G2', false],
      ['A4', 0.5, 'F', 'F2', true], ['G4', 0.5, 'C', 'C3', false], ['C5', 1, 'C', 'C3', false], ['A4', 0.5, 'Am', 'A2', false], ['G4', 0.5, 'G', 'G2', false], ['E4', 1, 'C', 'C3', false],
      // 送給別人家
      ['D4', 1, 'G', 'G2', true], ['E4', 0.5, 'C', 'C3', false], ['D4', 0.5, 'G', 'G2', false], ['C4', 1, 'C', 'C3', false], ['A3', 0.5, 'Am', 'A2', false], ['G3', 0.5, 'G', 'G2', false],
      ['C4', 3, 'C', 'C3', true], ['r', 1, 'C', 'G2', false],
      // 茉莉花呀茉莉花
      ['E4', 1, 'C', 'C3', true], ['D4', 0.5, 'G', 'G2', false], ['C4', 0.5, 'C', 'C3', false], ['D4', 1.5, 'G', 'G2', false], ['E4', 0.5, 'C', 'C3', false],
      ['G4', 1, 'C', 'G2', true], ['E4', 0.5, 'Am', 'A2', false], ['D4', 0.5, 'G', 'G2', false], ['C4', 3, 'C', 'C3', true], ['r', 1, 'C', 'G2', false]
    ]
  },
  {
    id: 'jiangjunling',
    title: '《將軍令》行軍戰鼓曲',
    subtitle: '中國風・D小調五聲（嚴謹4/4戰鼓＋琵琶古箏＋竹笛）',
    beatMs: 420,
    style: 'war_chinese',
    score: [
      // Bar 1 (4 beats)
      ['D4', 0.5, 'Dm', 'D3', true],  ['D4', 0.5, 'Dm', null, false], ['F4', 1.0, 'Dm', null, false], ['G4', 1.0, 'Dm', 'A2', true],  ['A4', 1.0, 'Dm', null, false],
      // Bar 2 (4 beats)
      ['A4', 0.5, 'F',  'F2', true],  ['G4', 0.5, 'F',  null, false], ['F4', 1.0, 'Dm', 'D3', false], ['D4', 2.0, 'Dm', 'D3', true],
      // Bar 3 (4 beats)
      ['A4', 1.0, 'Dm', 'D3', true],  ['C5', 0.5, 'C',  null, false], ['D5', 0.5, 'Dm', null, false], ['C5', 1.0, 'C',  'C3', true],  ['A4', 1.0, 'Am', 'A2', false],
      // Bar 4 (4 beats — fixed from 5 beats!)
      ['G4', 0.5, 'Dm', 'D3', true],  ['A4', 0.5, 'Dm', null, false], ['F4', 1.0, 'F',  'F2', false], ['D4', 2.0, 'Dm', 'D3', true],
      // Bar 5: High banner call (4 beats)
      ['D5', 1.0, 'Dm', 'D3', true],  ['D5', 0.5, 'Dm', null, false], ['C5', 0.5, 'C',  null, false], ['A4', 1.0, 'Am', 'A2', true],  ['G4', 1.0, 'Dm', null, false],
      // Bar 6 (4 beats)
      ['A4', 0.5, 'F',  'F2', true],  ['C5', 0.5, 'C',  null, false], ['D5', 1.0, 'Dm', 'D3', false], ['E5', 1.0, 'Am', 'A2', true],  ['D5', 1.0, 'Dm', null, false],
      // Bar 7 (4 beats)
      ['C5', 0.5, 'C',  'C3', true],  ['A4', 0.5, 'Am', null, false], ['G4', 1.0, 'Dm', 'D3', false], ['F4', 0.5, 'F',  'F2', true],  ['G4', 0.5, 'C',  null, false], ['A4', 1.0, 'Am', 'A2', false],
      // Bar 8 (4 beats — reprise)
      ['D4', 0.5, 'Dm', 'D3', true],  ['F4', 0.5, 'Dm', null, false], ['G4', 1.0, 'Dm', null, false], ['A4', 1.0, 'Am', 'A2', true],  ['D5', 1.0, 'Dm', 'D3', false],
      // Bar 9: Final war-drum cadence (4 beats — fixed from 6 beats!)
      ['C5', 0.5, 'C',  'C3', true],  ['A4', 0.5, 'Am', null, false], ['G4', 1.0, 'Dm', 'D3', false], ['D4', 2.0, 'Dm', 'D3', true],
      ['D4', 3.0, 'Dm', 'D3', true],  ['r',  1.0, 'Dm', null, false]
    ]
  },
  {
    id: 'ode_to_joy',
    title: 'Beethoven《歡樂頌》Ode to Joy（全曲）',
    subtitle: 'C大調・音樂廳鋼琴＋弦樂團（完整 A–A′–B–A″–B–A″）',
    beatMs: 485,
    style: 'piano_hall',
    score: [
      // Section A
      ['E4', 1, 'C', 'C3', true], ['E4', 1, 'C', null, false], ['F4', 1, 'F', 'F2', true], ['G4', 1, 'G', 'G2', false],
      ['G4', 1, 'G', 'G2', true], ['F4', 1, 'F', null, false], ['E4', 1, 'C', 'C3', true], ['D4', 1, 'G', 'G2', false],
      ['C4', 1, 'C', 'C3', true], ['C4', 1, 'C', null, false], ['D4', 1, 'G', 'G2', true], ['E4', 1, 'C', 'C3', false],
      ['E4', 1.5, 'C', 'C3', true], ['D4', 0.5, 'G7', null, false], ['D4', 2, 'G7', 'G2', true],
      // Section A'
      ['E4', 1, 'C', 'C3', true], ['E4', 1, 'C', null, false], ['F4', 1, 'F', 'F2', true], ['G4', 1, 'G', 'G2', false],
      ['G4', 1, 'G', 'G2', true], ['F4', 1, 'F', null, false], ['E4', 1, 'C', 'C3', true], ['D4', 1, 'G', 'G2', false],
      ['C4', 1, 'C', 'C3', true], ['C4', 1, 'C', null, false], ['D4', 1, 'G', 'G2', true], ['E4', 1, 'C', 'C3', false],
      ['D4', 1.5, 'G7', 'G2', true], ['C4', 0.5, 'C', null, false], ['C4', 2, 'C', 'C3', true],
      // Section B (steady harmony, no flashing 8th-note chords!)
      ['D4', 1, 'G', 'G2', true], ['D4', 1, 'G', null, false], ['E4', 1, 'C', 'C3', true], ['C4', 1, 'C', null, false],
      ['D4', 1, 'G', 'G2', true], ['E4', 0.5, 'G', null, false], ['F4', 0.5, 'G', null, false], ['E4', 1, 'C', 'C3', true], ['C4', 1, 'C', null, false],
      ['D4', 1, 'G', 'G2', true], ['E4', 0.5, 'G', null, false], ['F4', 0.5, 'G', null, false], ['E4', 1, 'C', 'C3', true], ['D4', 1, 'G', 'G2', false],
      ['C4', 1, 'C', 'C3', true], ['D4', 1, 'G', 'G2', false], ['G3', 2, 'G7', 'G2', true],
      // Section A'' (octave warmth)
      ['E4', 1, 'C', 'C3', true, 'E5'], ['E4', 1, 'C', null, false, 'E5'], ['F4', 1, 'F', 'F2', true, 'F5'], ['G4', 1, 'G', 'G2', false, 'G5'],
      ['G4', 1, 'G', 'G2', true, 'G5'], ['F4', 1, 'F', null, false, 'F5'], ['E4', 1, 'C', 'C3', true, 'E5'], ['D4', 1, 'G', 'G2', false, 'D5'],
      ['C4', 1, 'C', 'C3', true, 'C5'], ['C4', 1, 'C', null, false, 'C5'], ['D4', 1, 'G', 'G2', true, 'D5'], ['E4', 1, 'C', 'C3', false, 'E5'],
      ['D4', 1.5, 'G7', 'G2', true, 'D5'], ['C4', 0.5, 'C', null, false, 'C5'], ['C4', 2, 'C', 'C3', true, 'C5'],
      // Repeat B (RESTORED missing bar 2!)
      ['D4', 1, 'G', 'G2', true], ['D4', 1, 'G', null, false], ['E4', 1, 'C', 'C3', true], ['C4', 1, 'C', null, false],
      ['D4', 1, 'G', 'G2', true], ['E4', 0.5, 'G', null, false], ['F4', 0.5, 'G', null, false], ['E4', 1, 'C', 'C3', true], ['C4', 1, 'C', null, false],
      ['D4', 1, 'G', 'G2', true], ['E4', 0.5, 'G', null, false], ['F4', 0.5, 'G', null, false], ['E4', 1, 'C', 'C3', true], ['D4', 1, 'G', 'G2', false],
      ['C4', 1, 'C', 'C3', true], ['D4', 1, 'G', 'G2', false], ['G3', 2, 'G7', 'G2', true],
      // Finale A'' coda
      ['E4', 1, 'C', 'C3', true, 'E5'], ['E4', 1, 'C', null, false, 'E5'], ['F4', 1, 'F', 'F2', true, 'F5'], ['G4', 1, 'G', 'G2', false, 'G5'],
      ['G4', 1, 'G', 'G2', true, 'G5'], ['F4', 1, 'F', null, false, 'F5'], ['E4', 1, 'C', 'C3', true, 'E5'], ['D4', 1, 'G', 'G2', false, 'D5'],
      ['C4', 1, 'C', 'C3', true, 'C5'], ['C4', 1, 'C', null, false, 'C5'], ['D4', 1, 'G', 'G2', true, 'D5'], ['E4', 1, 'C', 'C3', false, 'E5'],
      ['D4', 1.5, 'G7', 'G2', true, 'D5'], ['C4', 0.5, 'C', null, false, 'C5'], ['C4', 3.0, 'C', 'C3', true, 'C5'], ['r', 1.0, 'C', null, false]
    ]
  },
  {
    id: 'newworld_ii',
    title: 'Dvořák《新世界交響曲》II. Largo（念故鄉）',
    subtitle: 'C大調・英國管＋溫潤弦樂＋豎琴（穩健和聲 A–A′–B–A″）',
    beatMs: 680,
    style: 'largo',
    score: [
      // Section A
      ['E4', 1.5, 'C',  'C3', true], ['G4', 0.5, 'C',  null, false], ['G4', 2.0, 'C',  'G2', false],
      ['E4', 1.5, 'Am', 'A2', true], ['D4', 0.5, 'Am', null, false], ['C4', 2.0, 'C',  'C3', false],
      ['D4', 1.5, 'G',  'G2', true], ['E4', 0.5, 'G',  null, false], ['G4', 1.5, 'C',  'C3', false], ['E4', 0.5, 'C',  null, false],
      ['D4', 4.0, 'G7', 'G2', true],
      // Section A'
      ['E4', 1.5, 'C',  'C3', true], ['G4', 0.5, 'C',  null, false], ['G4', 2.0, 'C',  'G2', false],
      ['E4', 1.5, 'Am', 'A2', true], ['D4', 0.5, 'Am', null, false], ['C4', 2.0, 'C',  'C3', false],
      ['D4', 1.5, 'F',  'F2', true], ['E4', 0.5, 'F',  null, false], ['D4', 1.5, 'G7', 'G2', true],  ['C4', 0.5, 'G7', null, false],
      ['C4', 4.0, 'C',  'C3', true],
      // Section B (calm, 1–2 chords per bar)
      ['A4', 1.5, 'F',  'F2', true], ['C5', 0.5, 'F',  null, false], ['C5', 2.0, 'Am', 'A2', true],
      ['G4', 1.5, 'C',  'C3', true], ['A4', 0.5, 'C',  null, false], ['G4', 2.0, 'G',  'G2', true],
      ['A4', 1.5, 'F',  'F2', true], ['G4', 0.5, 'F',  null, false], ['E4', 1.5, 'Am', 'A2', true],  ['D4', 0.5, 'G',  null, false],
      ['E4', 4.0, 'C',  'C3', true],
      // Return A''
      ['E4', 1.5, 'C',  'C3', true], ['G4', 0.5, 'C',  null, false], ['G4', 2.0, 'C',  'G2', false],
      ['E4', 1.5, 'Am', 'A2', true], ['D4', 0.5, 'Am', null, false], ['C4', 2.0, 'C',  'C3', false],
      ['D4', 1.5, 'F',  'F2', true], ['E4', 0.5, 'F',  null, false], ['D4', 1.5, 'G7', 'G2', true],  ['C4', 0.5, 'G7', null, false],
      ['C4', 3.0, 'C',  'C3', true], ['r',  1.0, 'C',  null, false]
    ]
  },
  {
    id: 'newworld_iv',
    title: 'Dvořák《新世界交響曲》IV. Allegro con fuoco',
    subtitle: 'E小調・修正Fs4音階＋圓號＋弦樂＋定音鼓（嚴謹4/4）',
    beatMs: 410,
    style: 'orchestral',
    score: [
      // Bar 1–2: Iconic E-minor brass fanfare (fixed F4 -> Fs4!)
      ['E4', 1.0, 'Em', 'E3', true],  ['E4', 1.0, 'Em', null, false], ['Fs4', 0.5, 'Em', null, false], ['G4', 0.5, 'Em', null, false], ['Fs4', 1.0, 'Em', 'B2', false],
      ['E4', 1.0, 'Em', 'E3', true],  ['D4', 1.0, 'D',  'D3', false], ['B3', 2.0, 'Bm', 'B2', true],
      // Bar 3–4: Rising climb
      ['E4', 1.0, 'Em', 'E3', true],  ['Fs4', 1.0, 'Em', null, false], ['G4', 1.0, 'G',  'G2', true],  ['A4', 1.0, 'Am', 'A2', false],
      ['B4', 1.5, 'Em', 'E3', true],  ['A4', 0.5, 'Am', null, false], ['G4', 1.0, 'G',  'G2', true],  ['Fs4', 1.0, 'B7', 'B2', false],
      // Bar 5–6: Answer & pickup
      ['E4', 2.0, 'Em', 'E3', true],  ['r',  1.0, 'Em', null, false], ['E4', 0.5, 'Em', null, false], ['G4', 0.5, 'Em', null, false],
      // Bar 7–10: High orchestral descent
      ['E5', 1.5, 'Em', 'E3', true, 'B4'], ['D5', 0.5, 'D', 'D3', false, 'A4'], ['C5', 1.0, 'C', 'C3', true, 'G4'], ['B4', 1.0, 'Bm', 'B2', false, 'Fs4'],
      ['A4', 1.0, 'Am', 'A2', true, 'E4'], ['G4', 1.0, 'G', 'G2', false, 'D4'], ['Fs4', 1.0, 'B7', 'B2', true], ['E4', 1.0, 'Em', 'E3', false],
      ['E4', 3.0, 'Em', 'E3', true], ['r', 1.0, 'Em', null, false]
    ]
  },
  {
    id: 'beethoven_v',
    title: 'Beethoven《命運交響曲》I. Allegro con brio',
    subtitle: 'C小調・經典2/4動機休止分明（圓號＋弦樂＋定音鼓）',
    beatMs: 360,
    style: 'orchestral',
    score: [
      // Bar 1–2: da-da-da-DUM! (C minor)
      ['r', 0.5, 'Cm', null, false], ['G4', 0.5, 'Cm', 'C3', true], ['G4', 0.5, 'Cm', null, false], ['G4', 0.5, 'Cm', null, false],
      ['Eb4', 2.0, 'Cm', 'Eb3', true],
      // Bar 3–4: da-da-da-DUM! (G7)
      ['r', 0.5, 'G7', null, false], ['F4', 0.5, 'G7', 'G2', true], ['F4', 0.5, 'G7', null, false], ['F4', 0.5, 'G7', null, false],
      ['D4', 2.0, 'G7', 'G2', true],
      // Bar 5–6: Development echo (Cm -> Ab)
      ['r', 0.5, 'Cm', null, false], ['G4', 0.5, 'Cm', 'C3', true], ['G4', 0.5, 'Cm', null, false], ['G4', 0.5, 'Cm', null, false],
      ['Eb4', 1.0, 'Cm', 'Eb3', true], ['Ab4', 0.5, 'Ab', 'Ab2', false], ['Ab4', 0.5, 'Ab', null, false],
      // Bar 7–8
      ['Ab4', 0.5, 'Ab', null, false], ['G4', 1.0, 'Eb', 'Eb3', true], ['Eb5', 0.5, 'Cm', null, false],
      ['Eb5', 0.5, 'Cm', null, false], ['Eb5', 0.5, 'Cm', null, false], ['C5', 1.0, 'Cm', 'C3', true],
      // Bar 9–10: Dramatic cadence
      ['D5', 0.5, 'G7', 'G2', true], ['D5', 0.5, 'G7', null, false], ['D5', 0.5, 'G7', null, false], ['B4', 0.5, 'G7', null, false],
      ['C5', 2.0, 'Cm', 'C3', true],
      // Bar 11–12: Final fate knock
      ['r', 0.5, 'Cm', null, false], ['G4', 0.5, 'Cm', 'C3', true], ['G4', 0.5, 'Cm', null, false], ['G4', 0.5, 'Cm', null, false],
      ['C5', 2.0, 'Cm', 'C3', true], ['r', 2.0, 'Cm', null, false]
    ]
  },
  {
    id: 'this_land',
    title: 'This Land Is Your Land (Woody Guthrie)',
    subtitle: 'C大調・修正主旋律音準與節奏（F→C→G7→C 經典民謠和聲）',
    beatMs: 420,
    style: 'orchestral',
    score: [
      // Pickup: "This land is" (1.5 beats -> rest pad to align clean 4/4)
      ['r', 2.5, 'C', 'C3', true], ['C4', 0.5, 'C', null, false], ['D4', 0.5, 'C', null, false], ['E4', 0.5, 'C', null, false],
      // "YOUR land, this land is" (F)
      ['F4', 1.5, 'F', 'F2', true], ['F4', 0.5, 'F', null, false], ['F4', 0.5, 'F', null, false], ['E4', 0.5, 'F', null, false], ['D4', 0.5, 'F', null, false], ['E4', 0.5, 'F', null, false],
      // "MY land, from Cal-i-" (C)
      ['E4', 2.0, 'C', 'C3', true], ['C4', 0.5, 'C', null, false], ['G3', 0.5, 'C', null, false], ['A3', 0.5, 'C', null, false], ['B3', 0.5, 'C', null, false],
      // "FOR-nia to the New York" (G7)
      ['D4', 1.5, 'G7', 'G2', true], ['C4', 0.5, 'G7', null, false], ['B3', 0.5, 'G7', null, false], ['A3', 0.5, 'G7', null, false], ['G3', 0.5, 'G7', null, false], ['A3', 0.5, 'G7', null, false],
      // "IS-land, from the red-wood" (C)
      ['C4', 2.0, 'C', 'C3', true], ['C4', 0.5, 'C', null, false], ['D4', 0.5, 'C', null, false], ['E4', 0.5, 'C', null, false], ['F4', 0.5, 'C', null, false],
      // "FOR-est to the Gulf Stream" (F)
      ['A4', 1.5, 'F', 'F2', true], ['A4', 0.5, 'F', null, false], ['G4', 0.5, 'F', null, false], ['F4', 0.5, 'F', null, false], ['E4', 0.5, 'F', null, false], ['F4', 0.5, 'F', null, false],
      // "WA-ters, this land was" (C)
      ['G4', 2.0, 'C', 'C3', true], ['E4', 0.5, 'C', null, false], ['D4', 0.5, 'C', null, false], ['C4', 0.5, 'C', null, false], ['D4', 0.5, 'C', null, false],
      // "MADE for you and" (G7)
      ['D4', 1.5, 'G7', 'G2', true], ['B3', 0.5, 'G7', null, false], ['G3', 0.5, 'G7', null, false], ['B3', 0.5, 'G7', null, false], ['D4', 1.0, 'G7', null, false],
      // "ME!" (C)
      ['C4', 2.5, 'C', 'C3', true], ['C4', 0.5, 'C', null, false], ['D4', 0.5, 'C', null, false], ['E4', 0.5, 'C', null, false],

      // Chorus 2 (steady same key, warm strings octave harmony, NO sudden octave drop!)
      ['F4', 1.5, 'F', 'F2', true, 'F5'], ['F4', 0.5, 'F', null, false, 'F5'], ['F4', 0.5, 'F', null, false, 'F5'], ['E4', 0.5, 'F', null, false, 'E5'], ['D4', 0.5, 'F', null, false, 'D5'], ['E4', 0.5, 'F', null, false, 'E5'],
      ['E4', 2.0, 'C', 'C3', true, 'E5'], ['C4', 0.5, 'C', null, false, 'C5'], ['G3', 0.5, 'C', null, false, 'G4'], ['A3', 0.5, 'C', null, false, 'A4'], ['B3', 0.5, 'C', null, false, 'B4'],
      ['D4', 1.5, 'G7', 'G2', true, 'D5'], ['C4', 0.5, 'G7', null, false, 'C5'], ['B3', 0.5, 'G7', null, false, 'B4'], ['A3', 0.5, 'G7', null, false, 'A4'], ['G3', 0.5, 'G7', null, false, 'G4'], ['A3', 0.5, 'G7', null, false, 'A4'],
      ['C4', 2.0, 'C', 'C3', true, 'C5'], ['C4', 0.5, 'C', null, false, 'C5'], ['D4', 0.5, 'C', null, false, 'D5'], ['E4', 0.5, 'C', null, false, 'E5'], ['F4', 0.5, 'C', null, false, 'F5'],
      ['A4', 1.5, 'F', 'F2', true, 'A5'], ['A4', 0.5, 'F', null, false, 'A5'], ['G4', 0.5, 'F', null, false, 'G5'], ['F4', 0.5, 'F', null, false, 'F5'], ['E4', 0.5, 'F', null, false, 'E5'], ['F4', 0.5, 'F', null, false, 'F5'],
      ['G4', 2.0, 'C', 'C3', true, 'G5'], ['E4', 0.5, 'C', null, false, 'E5'], ['D4', 0.5, 'C', null, false, 'D5'], ['C4', 0.5, 'C', null, false, 'C5'], ['D4', 0.5, 'C', null, false, 'D5'],
      ['D4', 1.5, 'G7', 'G2', true, 'D5'], ['B3', 0.5, 'G7', null, false, 'B4'], ['G3', 0.5, 'G7', null, false, 'G4'], ['B3', 0.5, 'G7', null, false, 'B4'], ['D4', 1.0, 'G7', null, false, 'D5'],
      ['C4', 3.0, 'C', 'C3', true, 'C5'], ['r', 1.0, 'C', null, false]
    ]
  }
];

function _computeTrackTimings(track) {
  let acc = 0;
  const times = [];
  for (let i = 0; i < track.score.length; i++) {
    times.push(acc);
    acc += track.score[i][1] * track.beatMs;
  }
  return { times, totalMs: acc };
}

function _fmtTime(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function _updateProgressUI() {
  const slider = document.getElementById('music-progress-slider');
  const curEl = document.getElementById('music-time-cur');
  const totEl = document.getElementById('music-time-tot');
  if (_bgmAudio && (_bgmPlaying || _bgmPaused) && !_currentTrackId) {
    const dur = (_bgmAudio.duration && isFinite(_bgmAudio.duration)) ? _bgmAudio.duration * 1000 : 0;
    const cur = (_bgmAudio.currentTime || 0) * 1000;
    if (curEl) curEl.textContent = _fmtTime(cur);
    if (totEl) totEl.textContent = _fmtTime(dur);
    if (slider) slider.value = dur > 0 ? String(Math.round((cur / dur) * 1000)) : '0';
    return;
  }
  if (!_currentTrackId || _trackTotalMs <= 0) {
    if (curEl) curEl.textContent = '0:00';
    if (totEl) totEl.textContent = '0:00';
    if (slider) slider.value = '0';
    return;
  }
  const idx = Math.max(0, Math.min(_trackStepTimes.length - 1, _trackStep));
  const curMs = _trackStepTimes[idx] || 0;
  if (curEl) curEl.textContent = _fmtTime(curMs);
  if (totEl) totEl.textContent = _fmtTime(_trackTotalMs);
  if (slider) slider.value = String(Math.round((curMs / _trackTotalMs) * 1000));
}

function _startProgressTicker() {
  if (_progressTimer) clearInterval(_progressTimer);
  _progressTimer = setInterval(_updateProgressUI, 260);
}

function _stopProgressTicker() {
  if (_progressTimer) {
    clearInterval(_progressTimer);
    _progressTimer = null;
  }
}

function _scheduleTrackStep() {
  if (!_currentTrackId || _bgmPaused) return;
  const track = _MUSIC_TRACKS.find((t) => t.id === _currentTrackId);
  if (!track) return;
  const ctx = _ctx();
  if (!ctx) return;

  const entry = track.score[_trackStep % track.score.length];
  const [melName, beats, chordName, bassName, accent, hiName] = entry;
  const durSec = (beats * track.beatMs) / 1000;
  const t0 = ctx.currentTime + 0.02;

  const melFreq = _N[melName] || 0;
  const bassFreq = _N[bassName] || 0;
  const hiFreq = hiName ? (_N[hiName] || 0) : 0;

  // Voice 1: Sustained concert-hall string pad (ONLY on accent or real chord change — no pumping!)
  const chordChanged = chordName && chordName !== _lastPadChord;
  if (chordName && (accent || chordChanged)) {
    _padChord(ctx, chordName, t0, Math.max(0.85, durSec * 2.2), track.style === 'largo' || track.style === 'piano_hall' ? 0.030 : 0.024);
    if (chordChanged) _trackClock = 0; // Reset arpeggio phase cleanly on every chord change
    _lastPadChord = chordName;
  }

  // Voice 2: Warm contrabass / cello + soft timpani
  if (bassFreq > 0) {
    _bgmBass(ctx, bassFreq, t0, Math.max(0.28, durSec * 0.8), accent ? 0.088 : 0.056, !!accent && (track.style === 'orchestral' || track.style === 'war_chinese'));
  }

  // Voice 3: Lyrical arpeggio (gentle piano or harp/guzheng — zero choppy buzz)
  if ((track.style === 'chinese' || track.style === 'largo' || track.style === 'war_chinese') && chordName && _CHORDS[chordName]) {
    const pat = _CHORDS[chordName];
    const arpSteps = Math.max(1, Math.round(beats * 2));
    const stepSec = durSec / arpSteps;
    for (let i = 0; i < arpSteps; i++) {
      const n = pat[(_trackClock + i) % pat.length];
      if (_N[n]) _bgmPluck(ctx, _N[n], t0 + i * stepSec, stepSec * 1.9, i === 0 ? 0.04 : 0.024);
    }
    _trackClock += arpSteps;
  } else if (track.style === 'piano_hall' && chordName && _CHORDS[chordName] && accent) {
    const pat = _CHORDS[chordName];
    pat.forEach((n, idx) => {
      if (_N[n]) _pianoVoice(ctx, _N[n], t0 + idx * 0.06, Math.max(0.95, durSec * 1.45), 0.036);
    });
  }

  // Voice 4: Expressive lead melody
  if (melFreq > 0) {
    if (track.style === 'piano_hall') {
      _pianoVoice(ctx, melFreq, t0, Math.max(0.55, durSec * 1.35), accent ? 0.115 : 0.095);
      if (hiFreq > 0) _hornStringVoice(ctx, hiFreq, t0 + 0.015, Math.max(0.35, durSec * 1.0), 0.048);
    } else if (track.style === 'orchestral') {
      _hornStringVoice(ctx, melFreq, t0, Math.max(0.28, durSec * 0.98), accent ? 0.098 : 0.078);
      if (hiFreq > 0) _hornStringVoice(ctx, hiFreq, t0 + 0.01, Math.max(0.28, durSec * 0.95), 0.045);
    } else if (track.style === 'largo') {
      _windVoice(ctx, melFreq, t0, Math.max(0.45, durSec * 1.0), 0.088, false);
    } else if (track.style === 'chinese') {
      _bgmPluck(ctx, melFreq, t0, Math.max(0.5, durSec * 1.35), 0.086);
      _windVoice(ctx, melFreq, t0 + 0.018, Math.max(0.35, durSec * 0.98), 0.044, true);
    } else if (track.style === 'war_chinese') {
      _bgmPluck(ctx, melFreq, t0, Math.max(0.45, durSec * 1.2), 0.082);
      _hornStringVoice(ctx, melFreq, t0 + 0.01, Math.max(0.28, durSec * 0.95), accent ? 0.068 : 0.05);
    }
  }

  _updateProgressUI();
  _trackStep = (_trackStep + 1) % track.score.length;
  _trackTimer = setTimeout(_scheduleTrackStep, beats * track.beatMs);
}

export function stopAllBgm() {
  _currentTrackId = null;
  _bgmPaused = false;
  _trackStep = 0;
  _trackClock = 0;
  _lastPadChord = null;
  _trackStepTimes = [];
  _trackTotalMs = 0;
  if (_trackTimer) { clearTimeout(_trackTimer); _trackTimer = null; }
  _stopProgressTicker();
  if (_bgmAudio) { _bgmAudio.pause(); _bgmAudio.currentTime = 0; }
  _bgmPlaying = false;
  updateAudioButtons();
  renderMusicPlaylist();
  _updateProgressUI();
}

export function togglePauseBgm() {
  if (_bgmAudio && !_currentTrackId) {
    if (_bgmPlaying) {
      _bgmAudio.pause();
      _bgmPlaying = false;
      _bgmPaused = true;
    } else {
      _bgmAudio.play().then(() => { _bgmPlaying = true; _bgmPaused = false; updateAudioButtons(); renderMusicPlaylist(); }).catch(() => {});
    }
    updateAudioButtons();
    renderMusicPlaylist();
    return;
  }
  if (!_currentTrackId) return;
  if (_bgmPaused) {
    _bgmPaused = false;
    _bgmPlaying = true;
    _scheduleTrackStep();
    _startProgressTicker();
  } else {
    _bgmPaused = true;
    _bgmPlaying = false;
    if (_trackTimer) { clearTimeout(_trackTimer); _trackTimer = null; }
  }
  updateAudioButtons();
  renderMusicPlaylist();
}

export function seekMusicProgress(val) {
  const ratio = Math.max(0, Math.min(1, parseFloat(val) / 1000));
  if (_bgmAudio && !_currentTrackId) {
    if (_bgmAudio.duration && isFinite(_bgmAudio.duration)) {
      _bgmAudio.currentTime = ratio * _bgmAudio.duration;
      _updateProgressUI();
    }
    return;
  }
  if (!_currentTrackId || _trackTotalMs <= 0) return;
  const targetMs = ratio * _trackTotalMs;
  let bestIdx = 0;
  for (let i = 0; i < _trackStepTimes.length; i++) {
    if (_trackStepTimes[i] <= targetMs) bestIdx = i;
    else break;
  }
  _trackStep = bestIdx;
  if (_trackTimer) { clearTimeout(_trackTimer); _trackTimer = null; }
  _updateProgressUI();
  if (!_bgmPaused) _scheduleTrackStep();
}

export function playTrack(trackId) {
  if (!trackId) { stopAllBgm(); return; }
  const track = _MUSIC_TRACKS.find((t) => t.id === trackId);
  if (!track) return;
  if (_bgmAudio) { _bgmAudio.pause(); _bgmPlaying = false; }
  if (_trackTimer) { clearTimeout(_trackTimer); _trackTimer = null; }
  const tim = _computeTrackTimings(track);
  _currentTrackId = trackId;
  _trackStepTimes = tim.times;
  _trackTotalMs = tim.totalMs;
  _trackStep = 0;
  _trackClock = 0;
  _lastPadChord = null;
  _bgmPaused = false;
  _bgmPlaying = true;
  const ctx = _ctx();
  if (ctx) {
    _scheduleTrackStep();
    _startProgressTicker();
  }
  updateAudioButtons();
  renderMusicPlaylist();
  if (typeof window.showToast === 'function') window.showToast(`🎵 正在播放：${track.title}`);
}

export function setBgmVolume(val) {
  const v = Math.max(0, Math.min(1, parseFloat(val)));
  if (isNaN(v)) return;
  _bgmVolume = v;
  try { localStorage.setItem('caowei_bgm_vol', String(v)); } catch (e) {}
  if (_bgmMasterGain) _bgmMasterGain.gain.value = v;
  if (_bgmAudio) _bgmAudio.volume = Math.max(0, Math.min(1, v * 0.5));
}

export function getMusicTracks() {
  return _MUSIC_TRACKS.map(({ id, title, subtitle }) => ({ id, title, subtitle }));
}

export function renderMusicPlaylist() {
  const list = document.getElementById('music-playlist-list');
  if (!list) return;
  list.innerHTML = _MUSIC_TRACKS.map((t, idx) => {
    const isCur = _currentTrackId === t.id;
    const active = isCur && _bgmPlaying;
    const paused = isCur && _bgmPaused;
    return `<button class="music-track-row${isCur ? ' is-active' : ''}" onclick="playTrack('${t.id}')">`
      + `<span class="music-track-num">${active ? '▶' : (paused ? '⏸' : (idx + 1))}</span>`
      + `<span class="music-track-meta"><strong>${t.title}</strong><small>${t.subtitle}</small></span>`
      + `</button>`;
  }).join('');
  const vol = document.getElementById('music-vol-slider');
  if (vol) vol.value = String(_bgmVolume);
  const pauseBtn = document.getElementById('music-pause-btn');
  if (pauseBtn) {
    const hasActive = !!(_currentTrackId || _bgmAudio);
    pauseBtn.disabled = !hasActive;
    pauseBtn.textContent = _bgmPaused ? '▶ 繼續' : '⏸ 暫停';
  }
  const stopBtn = document.getElementById('music-stop-btn');
  if (stopBtn) stopBtn.disabled = !(_bgmPlaying || _bgmPaused || _currentTrackId);
  _updateProgressUI();
}

export function openMusicPlaylist() {
  const m = document.getElementById('music-modal');
  if (!m) { toggleBgm(); return; }
  renderMusicPlaylist();
  m.style.display = 'flex';
}

export function closeMusicPlaylist() {
  const m = document.getElementById('music-modal');
  if (m) m.style.display = 'none';
}

export function playSfx(kind) {
  if (!_sfxEnabled) return;
  const ctx = _ctx();
  if (!ctx) return;
  const t = ctx.currentTime;
  try {
    if (kind === 'click' || kind === 'chat') {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'triangle';
      o.frequency.setValueAtTime(kind === 'chat' ? 680 : 520, t);
      o.frequency.exponentialRampToValueAtTime(kind === 'chat' ? 920 : 340, t + 0.06);
      g.gain.setValueAtTime(0.09, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.07);
      o.connect(g); g.connect(ctx.destination);
      o.start(t); o.stop(t + 0.08);
    } else if (kind === 'drop') {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(165, t);
      o.frequency.exponentialRampToValueAtTime(58, t + 0.11);
      g.gain.setValueAtTime(0.24, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
      o.connect(g); g.connect(ctx.destination);
      o.start(t); o.stop(t + 0.13);
      _noiseBurst(ctx, 0.035, 900, 1.8, 0.08, t);
    } else if (kind === 'heal') {
      [523.25, 659.25, 783.99].forEach((freq, i) => {
        _pluckNote(ctx, freq, t + i * 0.06, 0.34, 0.09);
      });
    } else if (kind === 'diplo' || kind === 'seal') {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(140, t);
      o.frequency.exponentialRampToValueAtTime(52, t + 0.12);
      g.gain.setValueAtTime(0.2, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.13);
      o.connect(g); g.connect(ctx.destination);
      o.start(t); o.stop(t + 0.14);
      if (kind === 'diplo') {
        _pluckNote(ctx, 392.0, t + 0.04, 0.36, 0.11);
        _pluckNote(ctx, 587.33, t + 0.11, 0.4, 0.11);
      }
    } else if (kind === 'reroll') {
      _noiseBurst(ctx, 0.055, 1900, 2.5, 0.12, t);
      _pluckNote(ctx, 783.99, t + 0.025, 0.25, 0.075);
    } else if (kind === 'drum') {
      _swordClash(ctx, t, 0.15, 0.88, 1.0);
      _warDrum(ctx, t + 0.90, 0.48, 1.0, 1.0);
      _warDrum(ctx, t + 1.52, 0.54, 0.90, 1.22);
    } else if (kind === 'dice') {
      for (let i = 0; i < 4; i++) {
        _noiseBurst(ctx, 0.025, 1600 + Math.random() * 1400, 3.5, 0.12, t + i * 0.048);
      }
    } else if (kind === 'hit') {
      _swordClash(ctx, t, 0.12, 0.38, 1.06);
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'triangle';
      o.frequency.setValueAtTime(165, t);
      o.frequency.exponentialRampToValueAtTime(58, t + 0.09);
      g.gain.setValueAtTime(0.14, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
      o.connect(g); g.connect(ctx.destination);
      o.start(t); o.stop(t + 0.11);
    } else if (kind === 'slash') {
      _noiseBurst(ctx, 0.11, 5800, 1.1, 0.18, t, 'highpass');
      _swordClash(ctx, t + 0.015, 0.15, 0.82, 0.96);
    }
  } catch (e) {}
}

export function toggleSfx() {
  _sfxEnabled = !_sfxEnabled;
  try { localStorage.setItem(SFX_KEY, _sfxEnabled ? '1' : '0'); } catch (e) {}
  updateAudioButtons();
  if (_sfxEnabled) playSfx('click');
}

export function loadLocalBgmFile(file) {
  if (!file) return;
  if (_trackTimer) { clearTimeout(_trackTimer); _trackTimer = null; }
  _currentTrackId = null;
  _bgmPaused = false;
  if (_bgmAudio) {
    _bgmAudio.pause();
    if (_bgmAudio._blobUrl) URL.revokeObjectURL(_bgmAudio._blobUrl);
  }
  const url = URL.createObjectURL(file);
  _bgmAudio = new Audio(url);
  _bgmAudio._blobUrl = url;
  _bgmAudio.loop = true;
  _bgmAudio.volume = Math.max(0.05, Math.min(1, _bgmVolume * 0.5));
  _bgmAudio.play().then(() => { _bgmPlaying = true; _startProgressTicker(); updateAudioButtons(); renderMusicPlaylist(); }).catch(() => {});
  if (typeof window.showToast === 'function') {
    window.showToast(`已載入背景音樂：${file.name}`);
  }
}

export function toggleBgm() {
  openMusicPlaylist();
}

export function updateAudioButtons() {
  const sfxBtn = document.getElementById('fx-sfx-btn');
  if (sfxBtn) {
    sfxBtn.textContent = _sfxEnabled ? '🔊 音效' : '🔇 靜音';
    sfxBtn.classList.toggle('is-muted', !_sfxEnabled);
  }
  const cur = _currentTrackId ? _MUSIC_TRACKS.find((t) => t.id === _currentTrackId) : null;
  const playing = !!(_bgmPlaying && (_bgmAudio || cur));
  const bgmBtn = document.getElementById('fx-bgm-btn');
  if (bgmBtn) {
    bgmBtn.textContent = playing ? (cur ? `🎵 ${cur.title.slice(0, 6)}…` : '🎵 音樂開') : (_bgmPaused ? '⏸ 已暫停' : '🎵 歌單');
    bgmBtn.classList.toggle('is-playing', playing);
  }
  const topBtn = document.getElementById('top-music-btn');
  if (topBtn) {
    topBtn.classList.toggle('is-playing', playing);
    topBtn.innerHTML = playing ? '♫<br>播放中' : (_bgmPaused ? '⏸<br>暫停' : '🎵<br>音樂');
  }
}

/* ─────────────────────────── CSS Visual Effects ─────────────────────────── */

export function fxRipple(targetEl, color = '#fbbf24') {
  if (!targetEl || !targetEl.getBoundingClientRect) return;
  const r = targetEl.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return;
  const ring = document.createElement('div');
  ring.className = 'fx-ripple';
  ring.style.left = (r.left + r.width / 2) + 'px';
  ring.style.top = (r.top + r.height / 2) + 'px';
  ring.style.borderColor = color;
  document.body.appendChild(ring);
  setTimeout(() => ring.remove(), 650);
}

export function fxFloatText(targetEl, text, color = '#4ade80') {
  if (!targetEl || !targetEl.getBoundingClientRect) return;
  const r = targetEl.getBoundingClientRect();
  const el = document.createElement('div');
  el.className = 'fx-float-text';
  el.textContent = text;
  el.style.color = color;
  el.style.left = (r.left + r.width / 2) + 'px';
  el.style.top = Math.max(12, r.top) + 'px';
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 1100);
}

export function fxShake(targetEl) {
  const el = targetEl || document.querySelector('.battle-panel') || document.body;
  if (!el) return;
  el.classList.remove('fx-shake');
  void el.offsetWidth;
  el.classList.add('fx-shake');
  setTimeout(() => el.classList.remove('fx-shake'), 380);
}

export function fxFlash(color = 'rgba(239, 68, 68, 0.25)') {
  const flash = document.createElement('div');
  flash.className = 'fx-flash';
  flash.style.background = color;
  document.body.appendChild(flash);
  setTimeout(() => flash.remove(), 320);
}

/* Elimination diagonal slash-split overlay (leaves real DOM untouched) */
export function fxSlashSplit(targetEl) {
  if (!targetEl || !targetEl.getBoundingClientRect) return;
  const r = targetEl.getBoundingClientRect();
  if (r.width < 4 || r.height < 4) return;

  const wrap = document.createElement('div');
  wrap.className = 'fx-slash-wrap';
  wrap.style.left = r.left + 'px';
  wrap.style.top = r.top + 'px';
  wrap.style.width = r.width + 'px';
  wrap.style.height = r.height + 'px';

  const makeHalf = (cls) => {
    const half = document.createElement('div');
    half.className = 'fx-slash-half ' + cls;
    const c = targetEl.cloneNode(true);
    c.removeAttribute('id');
    c.style.position = 'absolute';
    c.style.left = '0';
    c.style.top = '0';
    c.style.width = '100%';
    c.style.height = '100%';
    c.style.margin = '0';
    c.style.transform = 'none';
    c.style.transition = 'none';
    c.style.display = '';
    c.style.visibility = 'visible';
    c.style.pointerEvents = 'none';
    half.appendChild(c);
    return half;
  };

  wrap.appendChild(makeHalf('is-top'));
  wrap.appendChild(makeHalf('is-bottom'));

  const blade = document.createElement('div');
  blade.className = 'fx-slash-line';
  wrap.appendChild(blade);

  document.body.appendChild(wrap);
  requestAnimationFrame(() => {
    setTimeout(() => wrap.classList.add('is-split'), 70);
  });
  setTimeout(() => wrap.remove(), 760);
}

/* Fast-fading afterimage ghosts + thin march trail line for troop & diplomacy moves */
export function fxAfterimage(fromRect, toRect, el, color = '#fbbf24') {
  if (!fromRect || !toRect || !el) return;
  if (fromRect.width < 4 || fromRect.height < 4) return;
  const dist = Math.hypot(toRect.left - fromRect.left, toRect.top - fromRect.top);
  if (dist < 18) return;

  // Thin fading trail line
  const x1 = fromRect.left + fromRect.width / 2;
  const y1 = fromRect.top + fromRect.height / 2;
  const x2 = toRect.left + toRect.width / 2;
  const y2 = toRect.top + toRect.height / 2;
  const angle = Math.atan2(y2 - y1, x2 - x1) * (180 / Math.PI);
  const trail = document.createElement('div');
  trail.className = 'fx-march-trail';
  trail.style.left = x1 + 'px';
  trail.style.top = y1 + 'px';
  trail.style.width = dist + 'px';
  trail.style.background = `linear-gradient(90deg, transparent, ${color}, transparent)`;
  trail.style.transform = `rotate(${angle}deg)`;
  document.body.appendChild(trail);
  setTimeout(() => trail.remove(), 420);

  // 3 stepped translucent silhouettes
  const steps = [0, 0.36, 0.72];
  steps.forEach((p, idx) => {
    const ghost = document.createElement('div');
    ghost.className = 'fx-afterimage';
    ghost.style.left = (fromRect.left + (toRect.left - fromRect.left) * p) + 'px';
    ghost.style.top = (fromRect.top + (toRect.top - fromRect.top) * p) + 'px';
    ghost.style.width = fromRect.width + 'px';
    ghost.style.height = fromRect.height + 'px';
    ghost.style.borderColor = color;
    ghost.style.background = color;
    ghost.style.animationDelay = (idx * 35) + 'ms';
    document.body.appendChild(ghost);
    setTimeout(() => ghost.remove(), 480 + idx * 40);
  });
}

/* Cinnabar stamp seal for diplomacy flips (聯 / 反 / 中) */
export function fxStampSeal(targetEl, label, color = '#dc2626') {
  if (!targetEl || !targetEl.getBoundingClientRect || !label) return;
  const r = targetEl.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return;
  const seal = document.createElement('div');
  seal.className = 'fx-stamp-seal';
  seal.textContent = label;
  seal.style.left = (r.left + r.width / 2) + 'px';
  seal.style.top = (r.top + r.height / 2) + 'px';
  seal.style.color = color;
  seal.style.borderColor = color;
  document.body.appendChild(seal);
  setTimeout(() => seal.remove(), 680);
}

/* Golden arc from strategist tile to rerolled die */
export function fxLightArc(fromEl, toEl, color = '#fbbf24') {
  if (!fromEl || !toEl || !fromEl.getBoundingClientRect || !toEl.getBoundingClientRect) return;
  const a = fromEl.getBoundingClientRect();
  const b = toEl.getBoundingClientRect();
  if ((a.width === 0 && a.height === 0) || (b.width === 0 && b.height === 0)) return;
  const x1 = a.left + a.width / 2;
  const y1 = a.top + a.height / 2;
  const x2 = b.left + b.width / 2;
  const y2 = b.top + b.height / 2;
  const len = Math.hypot(x2 - x1, y2 - y1);
  if (len < 6) return;
  const angle = Math.atan2(y2 - y1, x2 - x1) * (180 / Math.PI);
  const arc = document.createElement('div');
  arc.className = 'fx-light-arc';
  arc.style.left = x1 + 'px';
  arc.style.top = y1 + 'px';
  arc.style.width = len + 'px';
  arc.style.background = `linear-gradient(90deg, ${color}, #fff7ed, ${color})`;
  arc.style.transform = `rotate(${angle}deg)`;
  document.body.appendChild(arc);
  setTimeout(() => arc.remove(), 460);
}

/* Gentle rising emerald motes on heal / reinforce */
export function fxHealMotes(targetEl, color = '#4ade80') {
  if (!targetEl || !targetEl.getBoundingClientRect) return;
  const r = targetEl.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return;
  for (let i = 0; i < 6; i++) {
    const mote = document.createElement('div');
    mote.className = 'fx-heal-mote';
    mote.style.left = (r.left + r.width * (0.18 + Math.random() * 0.64)) + 'px';
    mote.style.top = (r.top + r.height * (0.35 + Math.random() * 0.45)) + 'px';
    mote.style.background = color;
    mote.style.animationDelay = (i * 55) + 'ms';
    document.body.appendChild(mote);
    setTimeout(() => mote.remove(), 820 + i * 60);
  }
}

export function attachFXGlobals() {
  window.__fx = {
    playSfx,
    toggleSfx,
    toggleBgm,
    playTrack,
    stopAllBgm,
    setBgmVolume,
    getMusicTracks,
    openMusicPlaylist,
    closeMusicPlaylist,
    loadLocalBgmFile,
    ripple: fxRipple,
    floatText: fxFloatText,
    shake: fxShake,
    flash: fxFlash,
    slashSplit: fxSlashSplit,
    afterimage: fxAfterimage,
    stampSeal: fxStampSeal,
    lightArc: fxLightArc,
    healMotes: fxHealMotes,
    isSfxEnabled: () => _sfxEnabled,
    isBgmPlaying: () => !!(_bgmPlaying && (_bgmAudio || _currentTrackId)),
    getBgmTrack: () => _currentTrackId
  };
  window.toggleSfx = toggleSfx;
  window.toggleBgm = toggleBgm;
  window.playTrack = playTrack;
  window.stopAllBgm = stopAllBgm;
  window.setBgmVolume = setBgmVolume;
  window.openMusicPlaylist = openMusicPlaylist;
  window.closeMusicPlaylist = closeMusicPlaylist;
  window.togglePauseBgm = togglePauseBgm;
  window.seekMusicProgress = seekMusicProgress;
  window.loadLocalBgmFile = loadLocalBgmFile;
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', updateAudioButtons, { once: true });
  } else {
    updateAudioButtons();
  }
}
