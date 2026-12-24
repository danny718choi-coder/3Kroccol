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
}

export function submitChatInput() {
  const input = document.getElementById('sg-chat-input');
  if (!input) return;
  const val = input.value;
  input.value = '';
  sendChatText(val);
}

export function attachChatGlobals() {
  window.toggleChatDrawer = toggleChatDrawer;
  window.sendChatText = sendChatText;
  window.submitChatInput = submitChatInput;
  window.__receiveChatMessage = receiveChatMessage;
}
