/**
 * js/chat.js — Sanguosha-style bottom-left expandable chat widget (v1.15)
 * Expands upward from the lower-left corner.
 * Supports full messages, quick emojis, and quick preset phrases.
 * Syncs live over PeerJS connection mode via window.__netSendChat (when connected).
 */

const CHAT_QUICK_EMOJIS = ['😂', '😱', '🤔', '👍', '🔥', '😭'];
const CHAT_QUICK_PHRASES = ['好棋！', '快點出牌', '承讓', '求饒'];

let _chatOpen = false;
let _chatUnread = 0;
let _chatMessages = [];
let _aiChatEnabled = true;
let _aiBubbleTimer = null;
let _advisorBusy = false;
const AI_CHAT_STORAGE_KEY = '3k_ai_chat_enabled';
try {
  const saved = localStorage.getItem(AI_CHAT_STORAGE_KEY);
  if (saved !== null) _aiChatEnabled = saved === '1';
} catch (e) {}

function _chatEscape(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function _chatMyIdentity() {
  const net = window.__net;
  if (net && net.conn) {
    if (net.isHost) return { sender: '房主（曹操方）', side: 'cao' };
    if (net.isGuest) return { sender: '訪客（反曹方）', side: 'anti' };
  }
  return { sender: '本機', side: 'local' };
}

function _chatRenderBadge() {
  const badge = document.getElementById('sg-chat-badge');
  if (!badge) return;
  if (_chatUnread > 0 && !_chatOpen) {
    badge.textContent = _chatUnread > 9 ? '9+' : String(_chatUnread);
    badge.style.display = 'inline-flex';
  } else {
    badge.style.display = 'none';
  }
}

function _chatRenderMessages() {
  const list = document.getElementById('sg-chat-messages');
  if (!list) return;
  if (_chatMessages.length === 0) {
    list.innerHTML = `<div class="sg-chat-empty">暫無訊息，點擊表情或輸入文字開始聊天！</div>`;
    return;
  }
  list.innerHTML = _chatMessages.map((m) => {
    const cls = m.side === 'cao' ? 'is-cao' : (m.side === 'anti' ? 'is-anti' : 'is-local');
    const isEmojiOnly = /^[\p{Extended_Pictographic}\s]{1,6}$/u.test(m.text);
    return `
      <div class="sg-chat-msg ${cls}">
        <span class="sg-chat-sender">${_chatEscape(m.sender)}</span>
        <span class="sg-chat-text ${isEmojiOnly ? 'is-emoji' : ''}">${_chatEscape(m.text)}</span>
      </div>
    `;
  }).join('');
  list.scrollTop = list.scrollHeight;
}

export function toggleChatDrawer() {
  const drawer = document.getElementById('sg-chat-drawer');
  if (!drawer) return;
  _chatOpen = !_chatOpen;
  drawer.style.display = _chatOpen ? 'flex' : 'none';
  if (_chatOpen) {
    _chatUnread = 0;
    _chatRenderBadge();
    _chatRenderMessages();
    const input = document.getElementById('sg-chat-input');
    if (input) setTimeout(() => input.focus(), 40);
  }
}

export function receiveChatMessage(msg) {
  if (!msg || typeof msg.text !== 'string') return;
  const text = msg.text.trim();
  if (!text) return;
  _chatMessages.push({
    sender: msg.sender || '對方',
    side: msg.side || 'local',
    text: text.slice(0, 200),
    ts: msg.ts || Date.now()
  });
  if (_chatMessages.length > 80) _chatMessages.shift();
  if (!_chatOpen) {
    _chatUnread++;
    _chatRenderBadge();
  }
  _chatRenderMessages();
}

export function sendChatText(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return;
  const me = _chatMyIdentity();
  const payload = {
    sender: me.sender,
    side: me.side,
    text: text.slice(0, 200),
    ts: Date.now()
  };
  receiveChatMessage(payload);
  if (typeof window.__netSendChat === 'function') {
    try { window.__netSendChat(payload); } catch (e) { console.warn('[chat] send failed:', e); }
  }
  const input = document.getElementById('sg-chat-input');
  if (input && rawText === undefined) input.value = '';
  // If local user asks 軍師 / 建議 in chat, automatically consult advisor AI!
  const onlineActive = !!(window.__net && window.__net.conn);
  if (!onlineActive && /軍師|建議|點打|點行/.test(text)) {
    setTimeout(() => askAdvisorAI(), 150);
  }
}

export function setAIChatEnabled(enabled) {
  _aiChatEnabled = !!enabled;
  try { localStorage.setItem(AI_CHAT_STORAGE_KEY, _aiChatEnabled ? '1' : '0'); } catch (e) {}
  if (!_aiChatEnabled) {
    const b = document.getElementById('sg-ai-bubble');
    if (b) b.style.display = 'none';
  }
}

export function showAIBubble(sender, text, side = 'advisor') {
  if (!_aiChatEnabled) return;
  const bubble = document.getElementById('sg-ai-bubble');
  if (!bubble) return;
  bubble.className = 'sg-ai-bubble is-' + side + ' is-visible';
  bubble.innerHTML = `<span class="sg-ai-bubble-sender">${_chatEscape(sender)}</span><span class="sg-ai-bubble-text">${_chatEscape(text)}</span>`;
  bubble.style.display = 'flex';
  if (_aiBubbleTimer) clearTimeout(_aiBubbleTimer);
  _aiBubbleTimer = setTimeout(() => {
    bubble.classList.remove('is-visible');
    setTimeout(() => {
      if (!bubble.classList.contains('is-visible')) bubble.style.display = 'none';
    }, 260);
  }, 4500);
}

export function aiChatSpeak(side, text) {
  if (!_aiChatEnabled) return;
  const onlineActive = !!(window.__net && window.__net.conn);
  if (onlineActive) return;
  const clean = String(text || '').trim();
  if (!clean) return;
  const sender = side === 'cao' ? '曹操 AI' : (side === 'anti' ? '反曹 AI' : '軍師');
  receiveChatMessage({ sender, side: side || 'local', text: clean, ts: Date.now() });
  showAIBubble(sender, clean, side || 'advisor');
}

export function askAdvisorAI() {
  if (_advisorBusy) return;
  const eng = window.__aiEngine;
  if (!eng || typeof eng.searchBestAction !== 'function' || typeof eng.buildSimStateFromDOM !== 'function') {
    receiveChatMessage({ sender: '軍師', side: 'local', text: '軍師暫時未就緒，請開始對局後再試。' });
    showAIBubble('軍師', '請先開始對局再問計。', 'advisor');
    return;
  }
  const sim = eng.buildSimStateFromDOM();
  if (!sim) {
    receiveChatMessage({ sender: '軍師', side: 'local', text: '暫時未能讀取棋盤局勢。' });
    return;
  }
  const side = typeof window.__sideOfPlayerTurn === 'function' ? window.__sideOfPlayerTurn() : 'cao';
  const sideZh = side === 'cao' ? '曹操方' : '反曹方';
  _advisorBusy = true;
  receiveChatMessage({ sender: '軍師', side, text: `正為${sideZh}推演局勢中…` });
  showAIBubble('軍師', `正為${sideZh}推演中…`, 'advisor');
  setTimeout(() => {
    try {
      const res = eng.searchBestAction(sim, side, { maxDepth: 3, beamWidth: 8, timeBudgetMs: 2500 });
      const zhFn = typeof window.__zhText === 'function' ? window.__zhText : (s) => s;
      const act = res && res.bestAction;
      let msg;
      if (!act || act.type === 'pass') {
        msg = `目前${sideZh}無明顯好棋，建議按兵不動或推進回合。`;
      } else {
        const label = zhFn(act.label || res.reasoning || act.type);
        const reason = res.reasoning ? zhFn(res.reasoning) : '';
        msg = `建議：${label}` + (reason && reason !== label ? `（${reason}）` : '');
      }
      msg = msg.slice(0, 195);
      receiveChatMessage({ sender: '軍師', side, text: msg });
      showAIBubble('軍師', msg, 'advisor');
    } catch (err) {
      receiveChatMessage({ sender: '軍師', side, text: '推演發生錯誤，請稍後再試。' });
    } finally {
      _advisorBusy = false;
    }
  }, 30);
}

export function submitChatInput() {
  const input = document.getElementById('sg-chat-input');
  if (!input) return;
  const val = input.value;
  input.value = '';
  sendChatText(val);
}

function _clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function _applyChatPos(widget, left, top) {
  const w = widget.offsetWidth || 84;
  const h = widget.offsetHeight || 40;
  const clampedL = _clamp(left, 6, Math.max(6, window.innerWidth - w - 6));
  const clampedT = _clamp(top, 6, Math.max(6, window.innerHeight - h - 6));
  widget.style.left = clampedL + 'px';
  widget.style.top = clampedT + 'px';
  widget.style.right = 'auto';
  widget.style.bottom = 'auto';
  return { left: clampedL, top: clampedT };
}

function _initDraggableChat() {
  const widget = document.getElementById('sg-chat-widget');
  const toggle = document.getElementById('sg-chat-toggle');
  if (!widget || !toggle || toggle.dataset.dragInit) return;
  toggle.dataset.dragInit = '1';

  const STORAGE_KEY = '3k_chat_pos';
  const restorePos = () => {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (saved && typeof saved.left === 'number' && typeof saved.top === 'number') {
        _applyChatPos(widget, saved.left, saved.top);
      }
    } catch (e) {}
  };
  restorePos();

  let holdTimer = null;
  let dragging = false;
  let moved = false;
  let suppressClick = false;
  let startX = 0, startY = 0, origLeft = 0, origTop = 0;

  const cancelHold = () => {
    if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
  };

  toggle.addEventListener('pointerdown', (ev) => {
    if (ev.button && ev.button !== 0) return;
    const rect = widget.getBoundingClientRect();
    startX = ev.clientX;
    startY = ev.clientY;
    origLeft = rect.left;
    origTop = rect.top;
    moved = false;
    dragging = false;
    cancelHold();
    holdTimer = setTimeout(() => {
      dragging = true;
      widget.classList.add('is-dragging');
      try { toggle.setPointerCapture(ev.pointerId); } catch (e) {}
    }, 220);
  });

  toggle.addEventListener('pointermove', (ev) => {
    const dx = ev.clientX - startX;
    const dy = ev.clientY - startY;
    if (!dragging) {
      if (Math.hypot(dx, dy) > 10) cancelHold();
      return;
    }
    moved = true;
    ev.preventDefault();
    _applyChatPos(widget, origLeft + dx, origTop + dy);
  });

  const endDrag = (ev) => {
    cancelHold();
    if (dragging) {
      widget.classList.remove('is-dragging');
      if (moved) {
        suppressClick = true;
        setTimeout(() => { suppressClick = false; }, 120);
        const rect = widget.getBoundingClientRect();
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ left: rect.left, top: rect.top })); } catch (e) {}
      }
      try { toggle.releasePointerCapture(ev.pointerId); } catch (e) {}
    }
    dragging = false;
  };
  toggle.addEventListener('pointerup', endDrag);
  toggle.addEventListener('pointercancel', endDrag);

  toggle.addEventListener('click', (ev) => {
    if (suppressClick) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      suppressClick = false;
    }
  }, true);

  window.addEventListener('resize', () => {
    if (widget.style.top && widget.style.left) {
      _applyChatPos(widget, parseFloat(widget.style.left) || 8, parseFloat(widget.style.top) || 8);
    }
  });
}

function _applyRoundBarTop(rb, top) {
  const h = rb.offsetHeight || 200;
  const maxTop = Math.max(4, window.innerHeight - Math.min(h, window.innerHeight - 8) - 4);
  const clamped = _clamp(top, 4, maxTop);
  rb.style.transform = 'none';
  rb.style.top = clamped + 'px';
  return clamped;
}

function _initDraggableRoundBar() {
  const rb = document.getElementById('round-bar');
  if (!rb || rb.dataset.dragInit) return;
  rb.dataset.dragInit = '1';

  const STORAGE_KEY = '3k_roundbar_top';
  try {
    const savedTop = parseFloat(localStorage.getItem(STORAGE_KEY));
    if (!isNaN(savedTop)) _applyRoundBarTop(rb, savedTop);
  } catch (e) {}

  let holdTimer = null;
  let dragging = false;
  let moved = false;
  let startY = 0, origTop = 0;

  const cancelHold = () => {
    if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
  };

  rb.addEventListener('pointerdown', (ev) => {
    if (ev.button && ev.button !== 0) return;
    const isInteractive = !!ev.target.closest('button, input, label, select, textarea');
    const rect = rb.getBoundingClientRect();
    startY = ev.clientY;
    origTop = rect.top;
    moved = false;
    dragging = false;
    cancelHold();
    // Long-press anywhere (220ms) OR quicker drag on empty background padding starts vertical drag
    holdTimer = setTimeout(() => {
      dragging = true;
      rb.classList.add('is-dragging');
      try { rb.setPointerCapture(ev.pointerId); } catch (e) {}
    }, isInteractive ? 280 : 120);
  });

  rb.addEventListener('pointermove', (ev) => {
    const dy = ev.clientY - startY;
    if (!dragging) {
      if (Math.abs(dy) > 10) cancelHold();
      return;
    }
    moved = true;
    ev.preventDefault();
    _applyRoundBarTop(rb, origTop + dy);
  });

  const endDrag = (ev) => {
    cancelHold();
    if (dragging) {
      rb.classList.remove('is-dragging');
      if (moved) {
        const rect = rb.getBoundingClientRect();
        try { localStorage.setItem(STORAGE_KEY, String(rect.top)); } catch (e) {}
      }
      try { rb.releasePointerCapture(ev.pointerId); } catch (e) {}
    }
    dragging = false;
  };
  rb.addEventListener('pointerup', endDrag);
  rb.addEventListener('pointercancel', endDrag);

  window.addEventListener('resize', () => {
    if (rb.style.top) {
      _applyRoundBarTop(rb, parseFloat(rb.style.top) || 4);
    }
  });
}

export function initDraggableUI() {
  _initDraggableChat();
  _initDraggableRoundBar();
  const cb = document.getElementById('sg-ai-chat-enabled');
  if (cb) cb.checked = _aiChatEnabled;
}

export function attachChatGlobals() {
  window.toggleChatDrawer = toggleChatDrawer;
  window.sendChatText = sendChatText;
  window.submitChatInput = submitChatInput;
  window.setAIChatEnabled = setAIChatEnabled;
  window.askAdvisorAI = askAdvisorAI;
  window.showAIBubble = showAIBubble;
  window.__aiChatSpeak = aiChatSpeak;
  window.__receiveChatMessage = receiveChatMessage;
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initDraggableUI, { once: true });
  } else {
    initDraggableUI();
  }
}
