/**
 * js/fx.js — Tactile Web Audio SFX, optional user-loaded BGM, & CSS VFX (v2.5)
 * Zero external network calls: works 100% offline in Canvas & standalone zip.
 * User can load their own CC-BY .mp3 BGM (e.g. Shenyang / Wuxia2) via the 🎵 button.
 */

let _audioCtx = null;
let _sfxEnabled = true;
let _bgmAudio = null;
let _bgmPlaying = false;
const SFX_KEY = '3k_sfx_enabled';

try {
  const s = localStorage.getItem(SFX_KEY);
  if (s !== null) _sfxEnabled = s === '1';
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

function _noiseBurst(ctx, dur, freq, q, gainVal, t0) {
  const size = Math.max(1, Math.floor(ctx.sampleRate * dur));
  const buf = ctx.createBuffer(1, size, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < size; i++) data[i] = Math.random() * 2 - 1;
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(freq, t0);
  filter.Q.setValueAtTime(q, t0);
  const g = ctx.createGain();
  g.gain.setValueAtTime(gainVal, t0);
  g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
  src.connect(filter);
  filter.connect(g);
  g.connect(ctx.destination);
  src.start(t0);
  src.stop(t0 + dur);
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
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = 'sine';
        o.frequency.setValueAtTime(freq, t + i * 0.06);
        g.gain.setValueAtTime(0.001, t + i * 0.06);
        g.gain.linearRampToValueAtTime(0.11, t + i * 0.06 + 0.015);
        g.gain.exponentialRampToValueAtTime(0.001, t + i * 0.06 + 0.28);
        o.connect(g); g.connect(ctx.destination);
        o.start(t + i * 0.06); o.stop(t + i * 0.06 + 0.3);
      });
    } else if (kind === 'diplo') {
      // Plucked guzheng-like string interval
      [392.0, 587.33].forEach((freq, i) => {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = 'triangle';
        o.frequency.setValueAtTime(freq, t + i * 0.07);
        g.gain.setValueAtTime(0.14, t + i * 0.07);
        g.gain.exponentialRampToValueAtTime(0.001, t + i * 0.07 + 0.32);
        o.connect(g); g.connect(ctx.destination);
        o.start(t + i * 0.07); o.stop(t + i * 0.07 + 0.34);
      });
    } else if (kind === 'drum') {
      // War drum / gong strike for battle start
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(118, t);
      o.frequency.exponentialRampToValueAtTime(42, t + 0.38);
      g.gain.setValueAtTime(0.36, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.42);
      o.connect(g); g.connect(ctx.destination);
      o.start(t); o.stop(t + 0.44);
      _noiseBurst(ctx, 0.09, 280, 1.2, 0.16, t);
    } else if (kind === 'dice') {
      // Short multi-clatter dice roll
      for (let i = 0; i < 4; i++) {
        _noiseBurst(ctx, 0.025, 1600 + Math.random() * 1400, 3.5, 0.12, t + i * 0.048);
      }
    } else if (kind === 'hit') {
      // Metallic clash + low punch
      _noiseBurst(ctx, 0.11, 2400, 2.2, 0.2, t);
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(190, t);
      o.frequency.exponentialRampToValueAtTime(62, t + 0.12);
      g.gain.setValueAtTime(0.14, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.13);
      o.connect(g); g.connect(ctx.destination);
      o.start(t); o.stop(t + 0.14);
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
  if (!_bgmAudio) {
    const inp = document.getElementById('fx-bgm-file-input');
    if (inp) inp.click();
    return;
  }
  if (_bgmPlaying) {
    _bgmAudio.pause();
    _bgmPlaying = false;
  } else {
    _bgmAudio.play().then(() => { _bgmPlaying = true; updateAudioButtons(); }).catch(() => {});
  }
  updateAudioButtons();
}

export function updateAudioButtons() {
  const sfxBtn = document.getElementById('fx-sfx-btn');
  if (sfxBtn) {
    sfxBtn.textContent = _sfxEnabled ? '🔊 音效' : '🔇 靜音';
    sfxBtn.classList.toggle('is-muted', !_sfxEnabled);
  }
  const bgmBtn = document.getElementById('fx-bgm-btn');
  if (bgmBtn) {
    bgmBtn.textContent = !_bgmAudio ? '🎵 載入音樂' : (_bgmPlaying ? '🎵 音樂開' : '🎵 音樂停');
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
    isSfxEnabled: () => _sfxEnabled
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
