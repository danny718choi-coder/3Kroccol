/* ============================================================
 * fx.js — Offline Web Audio SFX, 《茉莉花》 BGM & visual FX
 * Zero external requests, zero AI audio, pure overlay animations.
 * ============================================================ */

const SFX_KEY = 'caowei_sfx_enabled';
let _audioCtx = null;
let _sfxEnabled = true;
let _bgmAudio = null;
let _bgmPlaying = false;
let _jasmineTimer = null;
let _jasmineStep = 0;
let _jasminePlaying = false;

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

/* Metallic sword clash using inharmonic partials + high-pass steel burst */
function _swordClash(ctx, startTime, vol = 0.11, dur = 0.36, pitchScale = 1.0) {
  // Clean steel ring partials (triangle/sine only, no buzzy square wave)
  const partials = [
    { f: 1480, t: 'sine',     a: 0.42 },
    { f: 2310, t: 'triangle', a: 0.26 },
    { f: 3560, t: 'sine',     a: 0.20 },
    { f: 4920, t: 'sine',     a: 0.11 }
  ];
  partials.forEach((p, idx) => {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 1200;
    o.type = p.t;
    o.frequency.setValueAtTime(p.f * pitchScale, startTime);
    o.frequency.exponentialRampToValueAtTime(p.f * pitchScale * 0.985, startTime + dur);
    const peak = vol * p.a;
    g.gain.setValueAtTime(0.0001, startTime);
    g.gain.linearRampToValueAtTime(peak, startTime + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0007, startTime + dur * (1 - idx * 0.1));
    o.connect(hp);
    hp.connect(g);
    g.connect(ctx.destination);
    o.start(startTime);
    o.stop(startTime + dur + 0.02);
  });
  _noiseBurst(ctx, 0.065, 3800 * pitchScale, 1.8, vol * 0.85, startTime, 'bandpass');
}

function _warDrum(ctx, startTime, vol = 0.28) {
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = 'sine';
  o.frequency.setValueAtTime(106, startTime);
  o.frequency.exponentialRampToValueAtTime(48, startTime + 0.26);
  g.gain.setValueAtTime(vol, startTime);
  g.gain.exponentialRampToValueAtTime(0.0009, startTime + 0.34);
  o.connect(g);
  g.connect(ctx.destination);
  o.start(startTime);
  o.stop(startTime + 0.36);
  _noiseBurst(ctx, 0.065, 240, 1.1, vol * 0.45, startTime);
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

/* Traditional Chinese pentatonic 《茉莉花》 (Jasmine Flower) in D/F-like gentle register */
const _JASMINE_NOTES = {
  r: 0,
  G3: 196.00, A3: 220.00, C4: 261.63, D4: 293.66, E4: 329.63,
  G4: 392.00, A4: 440.00, C5: 523.25, D5: 587.33, E5: 659.25
};
// [noteName, beats] — classic Jiangnan 《茉莉花》 phrase
const _JASMINE_SCORE = [
  // 好一朵美麗的茉莉花
  ['E4', 1], ['E4', 0.5], ['G4', 0.5], ['A4', 0.5], ['C5', 0.5], ['C5', 0.5], ['A4', 0.5],
  ['G4', 1], ['G4', 0.5], ['A4', 0.5], ['G4', 2],
  // 好一朵美麗的茉莉花
  ['E4', 1], ['E4', 0.5], ['G4', 0.5], ['A4', 0.5], ['C5', 0.5], ['C5', 0.5], ['A4', 0.5],
  ['G4', 1], ['G4', 0.5], ['A4', 0.5], ['G4', 2],
  // 芬芳美麗滿枝椏
  ['G4', 1], ['G4', 1], ['G4', 1], ['E4', 0.5], ['G4', 0.5],
  ['A4', 1], ['A4', 1], ['G4', 2],
  // 又香又白人人誇
  ['E4', 1], ['D4', 0.5], ['E4', 0.5], ['G4', 1], ['E4', 0.5], ['D4', 0.5],
  ['C4', 1], ['C4', 0.5], ['D4', 0.5], ['C4', 2],
  // 讓我來將你摘下
  ['D4', 0.5], ['E4', 0.5], ['C4', 1], ['D4', 0.5], ['E4', 0.5], ['G4', 1],
  ['A4', 0.5], ['G4', 0.5], ['C5', 1], ['A4', 0.5], ['G4', 0.5], ['E4', 1],
  // 送給別人家
  ['D4', 1], ['E4', 0.5], ['D4', 0.5], ['C4', 1], ['A3', 0.5], ['G3', 0.5],
  ['C4', 3], ['r', 1],
  // 茉莉花呀茉莉花
  ['E4', 1], ['D4', 0.5], ['C4', 0.5], ['D4', 1.5], ['E4', 0.5],
  ['G4', 1], ['E4', 0.5], ['D4', 0.5], ['C4', 3], ['r', 1.5]
];
const _JASMINE_BEAT_MS = 600;
// Soft left-hand guzheng pentatonic arpeggio patterns cycled beneath melody phrases
const _JASMINE_ACCOMP = [
  [130.81, 196.00, 261.63, 196.00], // C pentatonic (C3-G3-C4-G3)
  [110.00, 164.81, 220.00, 164.81], // Am (A2-E3-A3-E3)
  [146.83, 220.00, 293.66, 220.00], // Dm/G feel (D3-A3-D4-A3)
  [130.81, 196.00, 246.94, 196.00]  // C gentle resolution
];
let _jasmineBarClock = 0;

function _scheduleJasmineNext() {
  if (!_jasminePlaying) return;
  const ctx = _ctx();
  if (!ctx) return;
  const now = ctx.currentTime + 0.02;
  const entry = _JASMINE_SCORE[_jasmineStep % _JASMINE_SCORE.length];
  const [name, beats] = entry;
  const freq = _JASMINE_NOTES[name] || 0;
  const durSec = (beats * _JASMINE_BEAT_MS) / 1000;

  if (freq > 0) {
    _pluckNote(ctx, freq, now, Math.max(0.65, durSec * 1.55), 0.09);
  }

  // Left-hand broken chord accompaniment (soft guzheng arpeggio every half-beat)
  const arpSteps = Math.max(1, Math.round(beats * 2));
  const halfSec = (_JASMINE_BEAT_MS * 0.5) / 1000;
  for (let i = 0; i < arpSteps; i++) {
    const barIdx = Math.floor((_jasmineBarClock + i) / 8) % _JASMINE_ACCOMP.length;
    const pat = _JASMINE_ACCOMP[barIdx];
    const arpFreq = pat[(_jasmineBarClock + i) % pat.length];
    const arpTime = now + i * halfSec;
    const isDownbeat = ((_jasmineBarClock + i) % 4 === 0);
    _pluckNote(ctx, arpFreq, arpTime, isDownbeat ? 1.15 : 0.72, isDownbeat ? 0.042 : 0.026);
  }
  _jasmineBarClock += arpSteps;

  _jasmineStep = (_jasmineStep + 1) % _JASMINE_SCORE.length;
  _jasmineTimer = setTimeout(_scheduleJasmineNext, beats * _JASMINE_BEAT_MS);
}

function _startJasmine() {
  if (_jasminePlaying) return;
  const ctx = _ctx();
  if (!ctx) return;
  _jasminePlaying = true;
  _bgmPlaying = true;
  _scheduleJasmineNext();
  updateAudioButtons();
}

function _stopJasmine() {
  _jasminePlaying = false;
  if (_jasmineTimer) {
    clearTimeout(_jasmineTimer);
    _jasmineTimer = null;
  }
  if (!_bgmAudio || _bgmAudio.paused) _bgmPlaying = false;
  updateAudioButtons();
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
      // Crisp wooden board-piece thud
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
      // Gentle pentatonic chime
      [523.25, 659.25, 783.99].forEach((freq, i) => {
        _pluckNote(ctx, freq, t + i * 0.06, 0.34, 0.09);
      });
    } else if (kind === 'diplo' || kind === 'seal') {
      // Wooden seal stamp thud + guzheng interval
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
      // Bamboo slip rustle + light bell
      _noiseBurst(ctx, 0.055, 1900, 2.5, 0.12, t);
      _pluckNote(ctx, 783.99, t + 0.025, 0.25, 0.075);
    } else if (kind === 'drum') {
      // Crisp sword clash -> dramatic ~0.8s pause -> two war drums (鏗—鏘! ... 咚—咚!)
      _swordClash(ctx, t, 0.12, 0.36, 0.95);
      _swordClash(ctx, t + 0.11, 0.10, 0.42, 1.10);
      _warDrum(ctx, t + 0.92, 0.30);
      _warDrum(ctx, t + 1.24, 0.26);
    } else if (kind === 'dice') {
      // Short multi-clatter dice roll
      for (let i = 0; i < 4; i++) {
        _noiseBurst(ctx, 0.025, 1600 + Math.random() * 1400, 3.5, 0.12, t + i * 0.048);
      }
    } else if (kind === 'hit') {
      // Crisp blade-on-blade metallic clash
      _swordClash(ctx, t, 0.11, 0.22, 1.05);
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
      // Heavy diagonal execution slice + ringing steel tail
      _noiseBurst(ctx, 0.14, 4200, 1.1, 0.22, t, 'highpass');
      _swordClash(ctx, t + 0.02, 0.15, 0.52, 0.88);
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
  _stopJasmine();
  if (_bgmAudio) {
    _bgmAudio.pause();
    if (_bgmAudio._blobUrl) URL.revokeObjectURL(_bgmAudio._blobUrl);
  }
  const url = URL.createObjectURL(file);
  _bgmAudio = new Audio(url);
  _bgmAudio._blobUrl = url;
  _bgmAudio.loop = true;
  _bgmAudio.volume = 0.35;
  _bgmAudio.play().then(() => { _bgmPlaying = true; updateAudioButtons(); }).catch(() => {});
  if (typeof window.showToast === 'function') {
    window.showToast(`已載入背景音樂：${file.name}`);
  }
}

export function toggleBgm() {
  if (_bgmAudio) {
    if (_bgmPlaying) {
      _bgmAudio.pause();
      _bgmPlaying = false;
    } else {
      _bgmAudio.play().then(() => { _bgmPlaying = true; updateAudioButtons(); }).catch(() => {});
    }
    updateAudioButtons();
    return;
  }
  if (_jasminePlaying) {
    _stopJasmine();
  } else {
    _startJasmine();
  }
}

export function updateAudioButtons() {
  const sfxBtn = document.getElementById('fx-sfx-btn');
  if (sfxBtn) {
    sfxBtn.textContent = _sfxEnabled ? '🔊 音效' : '🔇 靜音';
    sfxBtn.classList.toggle('is-muted', !_sfxEnabled);
  }
  const bgmBtn = document.getElementById('fx-bgm-btn');
  if (bgmBtn) {
    if (_bgmAudio) {
      bgmBtn.textContent = _bgmPlaying ? '🎵 音樂開' : '🎵 音樂停';
    } else {
      bgmBtn.textContent = _jasminePlaying ? '🎵 茉莉花 開' : '🎵 茉莉花';
    }
    bgmBtn.classList.toggle('is-playing', _bgmPlaying || _jasminePlaying);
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
    isBgmPlaying: () => _bgmPlaying || _jasminePlaying
  };
  window.toggleSfx = toggleSfx;
  window.toggleBgm = toggleBgm;
  window.loadLocalBgmFile = loadLocalBgmFile;
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', updateAudioButtons, { once: true });
  } else {
    updateAudioButtons();
  }
}
