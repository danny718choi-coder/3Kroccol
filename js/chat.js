/**
 * js/chat.js — Sanguosha-style bottom-left expandable chat widget (v1.15)
 * Expands upward from the lower-left corner.
 * Supports full messages, quick emojis, and quick preset phrases.
 * Syncs live over PeerJS connection mode via window.__netSendChat (when connected).
 */

const CHAT_QUICK_EMOJIS = ['😂', '😱', '🤔', '👍', '🔥', '😭', '😤', '🤝', '🎉', '💀', '🫡', '🙏', '👀', '⚔️', '🛡️', '🎲'];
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
        <span class="sg-chat-text ${isEmojiOnly ? 'is-emoji' : ''}">${_chatEscape(m.text).replace(/\n/g, '<br>')}</span>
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
    // Show a prominent floating bubble for incoming messages from remote player / AI
    if (msg.side !== 'local' && !msg._skipBubble) {
      showAIBubble(msg.sender || '對方', text.slice(0, 120), msg.side || 'advisor', true);
    }
  }
  _chatRenderMessages();
  if (window.__fx && typeof window.__fx.playSfx === 'function' && msg.side !== 'local') {
    window.__fx.playSfx('chat');
  }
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
  } else if (!onlineActive && _aiChatEnabled) {
    const isEmoji = /^[\p{Extended_Pictographic}\s]{1,6}$/u.test(text);
    const replyMap = {
      '好棋！': ['👍', '承讓！', '多謝誇獎，且看下一著。'],
      '快點出牌': ['🤔', '莫急，軍師正在推演！', '穩紮穩打，勿操之過急。'],
      '承讓': ['🔥', '勝負未分，莫要大意！', '😊 且看下回分解。'],
      '求饒': ['😂', '兵不厭詐，豈可輕饒！', '哈哈，戰場無情！']
    };
    const pool = replyMap[text] || (isEmoji ? ['😂', '🔥', '🤔', '👍', '😱'] : null);
    if (pool) {
      const reply = pool[Math.floor(Math.random() * pool.length)];
      const aiSide = (window.__modeConfig && window.__modeConfig.anti === 'ai') ? 'anti' : 'cao';
      setTimeout(() => aiChatSpeak(aiSide, reply), 550);
    }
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

export function showAIBubble(sender, text, side = 'advisor', forceShow = false) {
  if (!forceShow && !_aiChatEnabled) return;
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
  }, 5500);
}

export function aiChatSpeak(side, text) {
  if (!_aiChatEnabled) return;
  const onlineActive = !!(window.__net && window.__net.conn);
  if (onlineActive) return;
  const clean = String(text || '').trim();
  if (!clean) return;
  const sender = side === 'cao' ? '曹操 AI' : (side === 'anti' ? '反曹 AI' : '軍師');
  receiveChatMessage({ sender, side: side || 'local', text: clean, ts: Date.now(), _skipBubble: true });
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
  const zhFn = typeof window.__zhText === 'function' ? window.__zhText : (s) => s;
  const fmt = (a) => a ? zhFn(a.label || a.type) : '按兵不動（推進回合）';
  const key = (a) => a ? JSON.stringify([a.type, a.faction, a.troopId, a.troopIds, a.to || a.target]) : 'pass';

  _advisorBusy = true;
  receiveChatMessage({ sender: '軍師', side, text: `📜 正為${sideZh}推演三策…` });
  showAIBubble('軍師', `正為${sideZh}推演上中下三策…`, 'advisor');
  setTimeout(() => {
    try {
      const res = eng.searchBestAction(sim, side, { maxDepth: 3, beamWidth: 8, timeBudgetMs: 2500 });
      const midAct = (res && res.bestAction) ? res.bestAction : { type: 'pass', label: '按兵不動' };
      const legal = (typeof eng.generateLegalActions === 'function') ? eng.generateLegalActions(sim, side) : [];

      // 上策（最激進）：優先揀選進攻（或大膽拉攏），並盡量避開同中策完全重複
      const aggrPool = legal.filter((a) => a.type === 'attack' || a.type === 'diplo');
      aggrPool.sort((a, b) => {
        const sA = (a.type === 'attack' ? 100 : 40) + ((a.troopIds ? a.troopIds.length : 1) * 15);
        const sB = (b.type === 'attack' ? 100 : 40) + ((b.troopIds ? b.troopIds.length : 1) * 15);
        return sB - sA;
      });
      const highAct = aggrPool.find((a) => key(a) !== key(midAct)) || aggrPool[0] || midAct;

      // 下策（最保守）：優先揀選徵召／部署／防守移動／按兵不動
      const safeRank = { heal: 100, deploy: 80, move: 60, diplo: 40, pass: 20, attack: 0 };
      const safePool = legal.slice().sort((a, b) => (safeRank[b.type] || 0) - (safeRank[a.type] || 0));
      const lowAct = safePool.find((a) => key(a) !== key(midAct) && key(a) !== key(highAct))
        || safePool.find((a) => key(a) !== key(midAct))
        || { type: 'pass', label: '按兵不動（穩守）' };

      const summary =
        `🔥 上策（最激進）：${fmt(highAct)}
` +
        `⭐ 中策（最好）：${fmt(midAct)}
` +
        `🛡️ 下策（最保守）：${fmt(lowAct)}`;

      receiveChatMessage({ sender: '軍師', side, text: summary.slice(0, 198) });
      showAIBubble('軍師（三策）', `上：${fmt(highAct)}｜中：${fmt(midAct)}｜下：${fmt(lowAct)}`, 'advisor');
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
