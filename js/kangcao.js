/**
 * js/kangcao.js — Closable 抗曹判定 Pop-Out Panel (Rules 5.1, 9 & 11)
 * Faithful to the original board game UI:
 *  - Authentic square .chess-piece diplomacy pieces with 3x3 .dice-icon pips
 *  - Authentic scaled 110x110 .strategist-piece tiles (exact bottom-row proportions)
 *  - Authentic black/gold-dot 3x3 dice synced with the bottom row
 *
 * Sequential Rule 11 flow after every roll / reroll:
 *  1. ask_cao  — Ask Cao Cao side to reroll (with eligible strategists) or 放棄改判
 *  2. ask_anti — Ask Anti-Cao side to reroll (with eligible strategists) or 放棄改判
 *     (If either side clicks a strategist: flips it, rerolls BOTH dice, loops back to ask_cao!)
 *  3. resolve  — Unlock diplomacy pieces so Anti-Cao can move down or 徵召 (with direct deploy buttons!)
 */

const KC_FACTION_NAMES = {
  liubei: '劉備',
  liubiao: '劉表',
  zhangxiu: '張繡',
  zhangyang: '張揚',
  yuanshu: '袁術',
  lvbu: '呂布'
};

const KC_FACTION_DICE = {
  liubei: 1,
  liubiao: 2,
  zhangxiu: 3,
  zhangyang: 4,
  yuanshu: 5,
  lvbu: 6
};

const KC_PROVINCE_NAMES = {
  'region-henei': '河內',
  'region-yingchuan': '潁川',
  'region-chenliu': '陳留',
  'region-nanyang': '南陽',
  'region-runan': '汝南',
  'region-xiangyang': '襄陽',
  'region-anfeng': '安豐',
  'region-jiyin': '濟陰',
  'region-langya': '琅邪',
  'region-xiapi': '下邳',
  'region-huainan': '淮南',
  'region-qiao': '譙',
  'region-pei': '沛'
};

const KC_STRAT_COLORS = {
  caocao: { o: '#3385ff', i: '#99ddff', b: '#3385ff' },
  liubiao: { o: '#4d0099', i: '#b1aed0', b: '#4d0099' },
  zhangxiu: { o: '#ff471a', i: '#e4a89b', b: '#ff471a' },
  lvbu: { o: '#4d4d4d', i: '#e6e6e6', b: '#4d4d4d' },
  liubei: { o: '#008000', i: '#96b69e', b: '#008000' },
  yuanshu: { o: '#ffb84d', i: '#ffeb99', b: '#ffb84d' },
  zhangyang: { o: '#cea67e', i: '#e3ccb5', b: '#cea67e' }
};

let _kcState = null;
let _kcDragBound = false;
let _pendingKangCaoQueue = [];

function _kcBuildDotDieHTML(val) {
  const safeVal = Number.isFinite(val) && val >= 1 && val <= 6 ? val : 1;
  const dots = '<div class="dot"></div>'.repeat(9);
  return `<div class="battle-die-dots" data-value="${safeVal}">${dots}</div>`;
}

function _kcReadBottomDice() {
  const all = document.querySelectorAll('.dice');
  const d1 = parseInt(all[0]?.dataset?.value, 10);
  const d2 = parseInt(all[1]?.dataset?.value, 10);
  return [
    Number.isFinite(d1) && d1 >= 1 && d1 <= 6 ? d1 : 1,
    Number.isFinite(d2) && d2 >= 1 && d2 <= 6 ? d2 : 1
  ];
}

function _kcSyncToBottomDice(v1, v2) {
  const all = document.querySelectorAll('.dice');
  if (all[0]) {
    all[0].dataset.value = String(v1);
    all[0].dataset.rolling = 'false';
  }
  if (all[1]) {
    all[1].dataset.value = String(v2);
    all[1].dataset.rolling = 'false';
  }
}

function _kcGetFactionColumn(faction) {
  const piece = document.querySelector(`.chess-piece.piece-${faction}:not(.kc-chess-clone)`);
  if (!piece) return 'eliminated';
  const content = piece.parentElement && piece.parentElement.closest('.diplo-content');
  if (!content) return 'eliminated';
  if (content.id === 'content-liancao') return 'liancao';
  if (content.id === 'content-zhongli') return 'zhongli';
  if (content.id === 'content-fancao') return 'fancao';
  return 'eliminated';
}

function _kcGetFactionByDie(dieVal) {
  for (const [fac, num] of Object.entries(KC_FACTION_DICE)) {
    if (num === dieVal) return fac;
  }
  return null;
}

function _kcGetRecruitTargets(faction) {
  const ref = window.__gameRef;
  if (!ref || !ref.troopConfig || !ref.troopState) return [];
  if (ref.fallenFactions && ref.fallenFactions.has(faction)) return [];
  const out = [];
  for (const id in ref.troopConfig) {
    if (ref.troopConfig[id].faction !== faction) continue;
    const st = ref.troopState[id];
    if (!st) continue;
    if (st.location === 'available') {
      out.push({ id, name: ref.troopConfig[id].name.join(''), kind: 'available', st });
    } else if (st.location && st.location.startsWith('region-') && st.hp < st.maxHp) {
      out.push({ id, name: ref.troopConfig[id].name.join(''), kind: 'wounded', location: st.location, st });
    }
  }
  return out;
}

function _kcGetFriendlyProvinces(faction) {
  const ref = window.__gameRef;
  if (!ref || !ref.troopConfig || !ref.troopState) return [];
  const set = new Set();
  for (const id in ref.troopConfig) {
    if (ref.troopConfig[id].faction !== faction) continue;
    const st = ref.troopState[id];
    if (st && st.location && st.location.startsWith('region-')) {
      set.add(st.location);
    }
  }
  return Array.from(set);
}

function _kcHasRecruitTarget(faction) {
  return _kcGetRecruitTargets(faction).length > 0;
}

function _kcCanMoveDown(faction) {
  const col = _kcGetFactionColumn(faction);
  if (col === 'eliminated' || col === 'fancao') return false;
  const destId = col === 'liancao' ? 'content-zhongli' : 'content-fancao';
  const destArea = document.getElementById(destId)?.querySelector('.piece-area');
  return !!destArea && destArea.children.length < 4;
}

function _kcGetEligibleStrategists(sideFilter = null) {
  const row = document.querySelector('.strategist-row');
  if (!row) return [];
  const out = [];
  row.querySelectorAll('.strategist-piece').forEach((el, idx) => {
    if (el.id === 'emperor-piece') return;
    if (el.classList.contains('flipped')) return;
    if (el.parentElement && el.parentElement.id === 'eliminated-content') return;
    const fac = el.dataset?.faction;
    if (!fac) return;
    let side = null;
    if (fac === 'caocao') side = 'cao';
    else if (_kcGetFactionColumn(fac) === 'fancao') side = 'anti';
    if (!side) return;
    if (sideFilter && side !== sideFilter) return;
    const nameSpan = el.querySelector('.strat-outer-front .strategist-inner');
    const chars = nameSpan ? Array.from(nameSpan.querySelectorAll('span')).map((s) => s.textContent) : [fac];
    out.push({ idx, faction: fac, side, chars, name: chars.join(''), el });
  });
  return out;
}

function _kcEnterAfterRollStep(isReroll = false) {
  if (!_kcState) return;
  const [v1, v2] = _kcState.dice;
  const f1 = _kcGetFactionByDie(v1);
  const f2 = _kcGetFactionByDie(v2);
  const rollLabel = f1 === f2
    ? `雙骰相同：${v1}（${KC_FACTION_NAMES[f1]}）`
    : `擲出 ${v1}（${KC_FACTION_NAMES[f1]}）、${v2}（${KC_FACTION_NAMES[f2]}）`;
  const prefix = isReroll ? '改判重擲！' : '';

  const caoStrats = _kcGetEligibleStrategists('cao');
  const antiStrats = _kcGetEligibleStrategists('anti');

  if (caoStrats.length > 0) {
    _kcState.step = 'ask_cao';
    _kcState.message = `${prefix}${rollLabel} — 曹操方：是否使用謀士改判（重擲雙骰）？`;
  } else if (antiStrats.length > 0) {
    _kcState.step = 'ask_anti';
    _kcState.message = `${prefix}${rollLabel} — 反曹方：是否使用謀士改判（重擲雙骰）？`;
  } else {
    _kcState.step = 'resolve';
    _kcState.message = `${prefix}${rollLabel} — 請反曹方點選立場棋結算`;
  }
}

export function passKangCaoReroll() {
  if (!_kcState || _kcState.rolling) return;
  const [v1, v2] = _kcState.dice;
  const f1 = _kcGetFactionByDie(v1);
  const f2 = _kcGetFactionByDie(v2);
  const rollLabel = f1 === f2
    ? `雙骰相同：${v1}（${KC_FACTION_NAMES[f1]}）`
    : `擲出 ${v1}（${KC_FACTION_NAMES[f1]}）、${v2}（${KC_FACTION_NAMES[f2]}）`;

  if (_kcState.step === 'ask_cao') {
    const antiStrats = _kcGetEligibleStrategists('anti');
    if (antiStrats.length > 0) {
      _kcState.step = 'ask_anti';
      _kcState.message = `${rollLabel} — 反曹方：是否使用謀士改判（重擲雙骰）？`;
    } else {
      _kcState.step = 'resolve';
      _kcState.message = `${rollLabel} — 請反曹方點選立場棋結算`;
    }
    renderKangCaoUI();
    if (typeof window.scheduleAutoSave === 'function') window.scheduleAutoSave();
    return;
  }

  if (_kcState.step === 'ask_anti') {
    _kcState.step = 'resolve';
    _kcState.message = `${rollLabel} — 請反曹方點選立場棋結算`;
    renderKangCaoUI();
    if (typeof window.scheduleAutoSave === 'function') window.scheduleAutoSave();
  }
}

function _bindKangCaoDrag() {
  if (_kcDragBound) return;
  const header = document.getElementById('kangcao-header');
  const panel = header ? header.closest('.kangcao-panel') : null;
  if (!header || !panel) return;
  _kcDragBound = true;
  let dragging = false, startX = 0, startY = 0, origLeft = 0, origTop = 0;

  header.addEventListener('pointerdown', (e) => {
    if (e.target && e.target.closest('.kangcao-close-btn')) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    dragging = true;
    const rect = panel.getBoundingClientRect();
    panel.style.position = 'fixed';
    panel.style.margin = '0';
    panel.style.left = rect.left + 'px';
    panel.style.top = rect.top + 'px';
    panel.style.transform = 'none';
    startX = e.clientX;
    startY = e.clientY;
    origLeft = rect.left;
    origTop = rect.top;
    header.setPointerCapture && header.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  header.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    const maxLeft = Math.max(0, window.innerWidth - panel.offsetWidth);
    const maxTop = Math.max(0, window.innerHeight - 60);
    panel.style.left = Math.min(maxLeft, Math.max(0, origLeft + dx)) + 'px';
    panel.style.top = Math.min(maxTop, Math.max(0, origTop + dy)) + 'px';
  });
  const stop = () => { dragging = false; };
  header.addEventListener('pointerup', stop);
  header.addEventListener('pointercancel', stop);
}

export function isKangCaoOpen() {
  const modal = document.getElementById('kangcao-modal');
  return !!modal && modal.style.display !== 'none';
}

export function hasPendingKangCao() {
  return _pendingKangCaoQueue.length > 0;
}

export function flushPendingKangCao() {
  if (_pendingKangCaoQueue.length === 0) return false;
  const bm = document.getElementById('battle-modal');
  if (bm && bm.style.display !== 'none') return false;
  if (isKangCaoOpen()) return true;
  const next = _pendingKangCaoQueue.shift();
  openKangCaoUI(next.reason, next.eliminatedFaction);
  return true;
}

export function openKangCaoUI(reason = 'round', eliminatedFaction = null) {
  // Never overlap 抗曹判定 modal on top of an active Battle modal — queue it for right after battle closes
  const bm = document.getElementById('battle-modal');
  if (bm && bm.style.display !== 'none') {
    const dup = _pendingKangCaoQueue.some((item) => item.reason === reason && item.eliminatedFaction === eliminatedFaction);
    if (!dup) _pendingKangCaoQueue.push({ reason, eliminatedFaction });
    if (typeof window.cancelAutoAdvance === 'function') window.cancelAutoAdvance();
    if (typeof window.showToast === 'function') window.showToast('請先完成目前戰鬥，結束後將立即進行抗曹判定');
    return;
  }
  const modal = document.getElementById('kangcao-modal');
  if (!modal) return;
  const [d1, d2] = _kcReadBottomDice();
  _kcState = {
    reason,
    eliminatedFaction,
    step: 'roll', // roll -> ask_cao -> ask_anti -> resolve -> recruit
    dice: [d1, d2],
    hasRolled: false,
    rolling: false,
    pendingRecruitFaction: null,
    message: reason === 'elimination' && eliminatedFaction
      ? `${KC_FACTION_NAMES[eliminatedFaction] || eliminatedFaction}已滅亡 — 立即進行抗曹判定`
      : '回合開始（曹方資源 ≥ 6）— 請擲雙骰進行抗曹判定'
  };
  const panel = modal.querySelector('.kangcao-panel');
  if (panel) {
    panel.style.position = '';
    panel.style.left = '';
    panel.style.top = '';
    panel.style.margin = '';
    panel.style.transform = '';
  }
  modal.style.display = 'flex';
  _bindKangCaoDrag();
  renderKangCaoUI();
  if (typeof window.scheduleAICheck === 'function') window.scheduleAICheck();
  if (typeof window.scheduleAutoSave === 'function') window.scheduleAutoSave();
}

export function closeKangCaoUI(skipSync = false) {
  const _closedReason = _kcState ? _kcState.reason : null;
  const modal = document.getElementById('kangcao-modal');
  if (modal) modal.style.display = 'none';
  _kcState = null;
  if (skipSync) {
    _pendingKangCaoQueue = [];
  } else if (_pendingKangCaoQueue.length > 0 && flushPendingKangCao()) {
    return;
  }
  if (!skipSync && typeof window.scheduleAutoSave === 'function') window.scheduleAutoSave();
  // When an elimination 抗曹判定 interrupts the end of a battle, closeBattleUI()
  // deferred auto-advance; resume it now once the final queued elimination check closes.
  if (!skipSync && !window.__isReplaying && _closedReason === 'elimination' && typeof window.scheduleAutoAdvance === 'function') {
    window.scheduleAutoAdvance();
  }
  if (typeof window.scheduleAICheck === 'function') window.scheduleAICheck();
}

export function rollKangCaoPopup(isReroll = false) {
  if (!_kcState || _kcState.rolling) return;
  if (typeof window.markGameStarted === 'function') window.markGameStarted();

  _kcState.rolling = true;
  _kcState.pendingRecruitFaction = null;
  const consumed = typeof window.consumeSemiRandom === 'function' ? window.consumeSemiRandom() : null;
  const frames = 5;
  const delay = 40;
  let step = 0;

  const tick = () => {
    if (!_kcState) return;
    if (step < frames) {
      _kcState.dice = [
        Math.floor(Math.random() * 6) + 1,
        Math.floor(Math.random() * 6) + 1
      ];
      _kcSyncToBottomDice(_kcState.dice[0], _kcState.dice[1]);
      step++;
      renderKangCaoUI();
      setTimeout(tick, delay);
    } else {
      const rollOne = () => (consumed && typeof window.semiRandomDieRoll === 'function')
        ? window.semiRandomDieRoll(consumed.side)
        : Math.floor(Math.random() * 6) + 1;
      const v1 = rollOne();
      const v2 = rollOne();
      _kcState.dice = [v1, v2];
      _kcState.hasRolled = true;
      _kcState.rolling = false;
      _kcSyncToBottomDice(v1, v2);
      // Old non-popup board indicator glow removed per user preference (v1.11)
      document.querySelectorAll('.kangcao-target, .kangcao-picked, .kangcao-strat-cao, .kangcao-strat-anti').forEach((el) => {
        el.classList.remove('kangcao-target', 'kangcao-picked', 'kangcao-strat-cao', 'kangcao-strat-anti');
      });
      _kcEnterAfterRollStep(isReroll);
      renderKangCaoUI();
      if (typeof window.scheduleAutoSave === 'function') window.scheduleAutoSave();
    }
  };
  tick();
}

export function useKangCaoStrategist(stratIdx) {
  if (!_kcState || _kcState.rolling) return;
  if (_kcState.step !== 'ask_cao' && _kcState.step !== 'ask_anti') return;
  const neededSide = _kcState.step === 'ask_cao' ? 'cao' : 'anti';
  const strats = _kcGetEligibleStrategists(neededSide);
  const s = strats.find((item) => item.idx === stratIdx);
  if (!s) return;
  s.el.classList.add('flipped');
  s.el.classList.remove('kangcao-strat-cao', 'kangcao-strat-anti');
  if (typeof window.bigLogEvent === 'function') {
    const name = Array.from(s.el.querySelectorAll('.strat-outer-front .strategist-inner span'))
      .map((sp) => sp.textContent).join('') || (s.chars || []).join('');
    window.bigLogEvent('kangcao_strategist_reroll', {
      name,
      faction: s.faction || s.el.dataset.faction || null,
      side: neededSide,
      prevDice: Array.isArray(_kcState.dice) ? [..._kcState.dice] : null
    });
  }
  // Reroll BOTH dice and automatically return to ask_cao -> ask_anti!
  rollKangCaoPopup(true);
}

export function selectKangCaoFaction(faction) {
  if (!_kcState || _kcState.rolling) return;
  if (_kcState.step !== 'resolve') return; // Locked until both sides pass reroll!
  const col = _kcGetFactionColumn(faction);
  if (col === 'eliminated') return;

  if (col === 'liancao' || col === 'zhongli') {
    const piece = document.querySelector(`.chess-piece.piece-${faction}:not(.kc-chess-clone)`);
    if (!piece || !_kcCanMoveDown(faction)) return;
    if (typeof window.__forceResolveKangCaoPiece === 'function') {
      window.__forceResolveKangCaoPiece(piece);
    } else if (typeof window.resolveKangCaoSelection === 'function') {
      window.resolveKangCaoSelection(piece);
    }
    if (typeof window.scheduleAutoSave === 'function') window.scheduleAutoSave();
    closeKangCaoUI();
    return;
  }

  if (_kcHasRecruitTarget(faction)) {
    _kcState.pendingRecruitFaction = faction;
    _kcState.step = 'recruit';
    document.querySelectorAll('.kangcao-target').forEach((el) => el.classList.remove('kangcao-target'));
    // Direct recruit options are shown inside the pop-out; no old board glow needed.
    _kcState.message = `${KC_FACTION_NAMES[faction]}已為反曹 — 請直接選擇要部署／恢復的部隊`;
    renderKangCaoUI();
  }
}

export function deployKangCaoTroop(troopId, provinceId) {
  const wrapper = document.getElementById('tw-' + troopId);
  const province = document.getElementById(provinceId);
  if (!wrapper || !province) return;
  const faction = window.__gameRef?.troopConfig?.[troopId]?.faction || _kcState?.pendingRecruitFaction || null;
  if (typeof window.bigLogEvent === 'function') {
    window.bigLogEvent('kangcao_commit', {
      isTroop: true,
      action: 'deploy',
      troopId,
      faction,
      provinceId,
      srcContent: 'content-fancao'
    });
  }
  if (typeof window.dropTroopOnProvince === 'function') {
    window.dropTroopOnProvince(wrapper, province, true);
    if (typeof window.cancelAutoAdvance === 'function') window.cancelAutoAdvance();
  }
  if (typeof window.endKangCaoCheck === 'function') window.endKangCaoCheck();
  if (typeof window.scheduleAutoSave === 'function') window.scheduleAutoSave();
  closeKangCaoUI();
}

export function healKangCaoTroop(troopId) {
  const faction = window.__gameRef?.troopConfig?.[troopId]?.faction || _kcState?.pendingRecruitFaction || null;
  if (typeof window.bigLogEvent === 'function') {
    window.bigLogEvent('kangcao_commit', {
      isTroop: true,
      action: 'heal',
      troopId,
      faction,
      srcContent: 'content-fancao'
    });
  }
  if (typeof window.changeTroopHp === 'function') {
    window.changeTroopHp(troopId, 1, { stopPropagation() {} });
    if (typeof window.cancelAutoAdvance === 'function') window.cancelAutoAdvance();
  }
  if (typeof window.endKangCaoCheck === 'function') window.endKangCaoCheck();
  if (typeof window.scheduleAutoSave === 'function') window.scheduleAutoSave();
  closeKangCaoUI();
}

export function selectKangCaoTroopOnMap(troopId) {
  const wrapper = document.getElementById('tw-' + troopId);
  if (!wrapper) return;
  const pc = wrapper.querySelector('.troop-piece');
  document.querySelectorAll('.troop-piece.highlighted').forEach((p) => p.classList.remove('highlighted'));
  if (pc) pc.classList.add('highlighted');
  if (typeof window.selectedTroops !== 'undefined') {
    window.selectedTroops = [wrapper];
  }
  if (typeof window.refreshReachOverlayFromSelection === 'function') {
    try { window.refreshReachOverlayFromSelection(); } catch (e) { console.warn('[kangcao]', e); }
  }
  closeKangCaoUI();
}

export function passKangCao() {
  if (typeof window.endKangCaoCheck === 'function') window.endKangCaoCheck();
  if (typeof window.scheduleAutoSave === 'function') window.scheduleAutoSave();
  closeKangCaoUI();
}

function _buildOriginalDiploPieceHTML(faction, isFallback = false, allowedOverride = null) {
  const name = KC_FACTION_NAMES[faction] || faction;
  const chars = Array.from(name);
  const dieNum = KC_FACTION_DICE[faction];
  const col = _kcGetFactionColumn(faction);
  const canMove = _kcCanMoveDown(faction);
  const canRecruit = _kcHasRecruitTarget(faction);
  const unlocked = _kcState && _kcState.step === 'resolve';

  let statusText = '';
  let actionText = '';
  let actionable = false;
  if (col === 'eliminated') {
    statusText = '已滅亡';
    actionText = '無法選取';
  } else if (col === 'liancao') {
    statusText = '聯曹';
    actionText = canMove ? '→ 中立（翻背）' : '中立已滿';
    actionable = canMove;
  } else if (col === 'zhongli') {
    statusText = '中立';
    actionText = canMove ? '→ 反曹（翻背）' : '反曹已滿';
    actionable = canMove;
  } else if (col === 'fancao') {
    statusText = '反曹';
    actionText = canRecruit ? '執行徵召' : '無可徵召';
    actionable = canRecruit;
  }
  if (allowedOverride === false && actionable) {
    actionable = false;
    actionText = '須先拉攏可移動勢力';
  }

  const enabled = unlocked && actionable;
  const wrapCls = ['kc-piece-wrap'];
  if (!actionable) wrapCls.push('is-disabled');
  else if (!unlocked) wrapCls.push('is-locked');
  if (isFallback) wrapCls.push('is-fallback');
  if (_kcState && _kcState.pendingRecruitFaction === faction) wrapCls.push('is-pending');

  const dots = '<div class="dot"></div>'.repeat(9);
  const pieceCls = `chess-piece piece-${faction} kc-chess-clone`;
  const clickAttr = enabled ? `onclick="selectKangCaoFaction('${faction}')"` : '';

  return `
    <div class="${wrapCls.join(' ')}" ${clickAttr} title="${name}：${statusText} ${actionText}">
      <div class="${pieceCls}">
        <div class="chess-inner">
          <div class="chess-front">
            ${chars.map((c) => `<span>${c}</span>`).join('')}
            <div class="dice-icon" data-dice="${dieNum}">${dots}</div>
          </div>
        </div>
      </div>
      <div class="kc-piece-meta">
        <span class="kc-meta-stance">${statusText}</span>
        <span class="kc-meta-action">${actionText}</span>
      </div>
    </div>
  `;
}

function _kcBuildHpBars(hp, maxHp) {
  const mk = (cls, n) => `<div class="hp-edge ${cls}">${'<span class="hp-pip"></span>'.repeat(n)}</div>`;
  const top = Math.min(3, Math.max(0, maxHp));
  const right = Math.min(3, Math.max(0, maxHp - 3));
  const bottom = Math.min(3, Math.max(0, maxHp - 6));
  const left = Math.min(3, Math.max(0, maxHp - 9));
  return (top ? mk('hp-top', top) : '') +
         (right ? mk('hp-right', right) : '') +
         (bottom ? mk('hp-bottom', bottom) : '') +
         (left ? mk('hp-left', left) : '');
}

function _buildOriginalTroopHTML(troopId) {
  const ref = window.__gameRef;
  if (!ref || !ref.troopConfig || !ref.troopState) return '';
  const cfg = ref.troopConfig[troopId];
  const st = ref.troopState[troopId];
  if (!cfg || !st) return '';
  const fc = (ref.FC && ref.FC[cfg.faction]) || { o: '#4d4d4d', i: '#e6e6e6', b: '#4d4d4d' };
  const combat = st.combat || cfg.combat;
  const rot = -((st.maxHp - st.hp) * 90);
  const pieceCls = ['troop-piece'];
  if (cfg.cavalry) pieceCls.push('cavalry');
  const style = `--p-outer:${fc.o};--p-inner:${fc.i};--p-border:${fc.b || fc.o};--rotation:${rot}deg;`;
  return `
    <div class="kc-troop-wrap" style="${style}">
      <div class="troop-wrapper kc-troop-clone">
        <div class="${pieceCls.join(' ')}">
          ${_kcBuildHpBars(st.hp, st.maxHp)}
          <div class="troop-inner">
            <div class="troop-name-v">${cfg.name.map((c) => `<span>${c}</span>`).join('')}</div>
            <div class="troop-combat">${combat}</div>
          </div>
        </div>
      </div>
    </div>
  `;
}

function _buildOriginalStratHTML(s) {
  const c = KC_STRAT_COLORS[s.faction] || { o: '#4d4d4d', i: '#e6e6e6', b: '#4d4d4d' };
  const sideCls = s.side === 'cao' ? 'is-cao' : 'is-anti';
  const sideLbl = s.side === 'cao' ? '曹' : '反';
  return `
    <div class="kc-strat-wrap ${sideCls}" onclick="useKangCaoStrategist(${s.idx})" title="${sideLbl}方謀士：點此翻面並重擲雙骰">
      <div class="strategist-piece kc-strat-clone" style="--s-outer:${c.o};--s-inner:${c.i};--s-border:${c.b}">
        <div class="strat-outer-flip">
          <div class="strat-outer-front">
            <div class="strategist-inner">${s.chars.map((ch) => `<span>${ch}</span>`).join('')}</div>
          </div>
        </div>
      </div>
    </div>
  `;
}

export function renderKangCaoUI() {
  if (!_kcState) return;
  const titleEl = document.getElementById('kangcao-title');
  const msgEl = document.getElementById('kangcao-message');
  const diceEl = document.getElementById('kangcao-dice-area');
  const choicesEl = document.getElementById('kangcao-choices');
  const stratsEl = document.getElementById('kangcao-strats');
  const footerEl = document.getElementById('kangcao-footer-actions');

  if (titleEl) {
    titleEl.textContent = _kcState.reason === 'elimination' ? '抗曹判定（勢力滅亡）' : '抗曹判定';
  }
  if (msgEl) msgEl.textContent = _kcState.message;

  if (diceEl) {
    const [d1, d2] = _kcState.dice;
    const rollCls = _kcState.hasRolled ? '' : 'is-unrolled';
    diceEl.innerHTML = `
      <div class="battle-dice-readout">
        <div class="battle-die-big ${rollCls}" style="cursor:default;">${_kcBuildDotDieHTML(d1)}</div>
        <div class="battle-die-big ${rollCls}" style="cursor:default;">${_kcBuildDotDieHTML(d2)}</div>
      </div>
      ${!_kcState.hasRolled ? `<button class="battle-action-btn primary" onclick="rollKangCaoPopup(false)" ${_kcState.rolling ? 'disabled' : ''}>擲雙骰</button>` : ''}
    `;
  }

  if (choicesEl) {
    if (!_kcState.hasRolled) {
      choicesEl.innerHTML = `<div class="kangcao-hint">按下「擲雙骰」後，會先詢問曹操方是否改判，再詢問反曹方是否改判。</div>`;
    } else if (_kcState.step === 'recruit' && _kcState.pendingRecruitFaction) {
      const fac = _kcState.pendingRecruitFaction;
      const targets = _kcGetRecruitTargets(fac);
      const provs = _kcGetFriendlyProvinces(fac);
      const rows = targets.map((t) => {
        const pieceHtml = _buildOriginalTroopHTML(t.id);
        if (t.kind === 'wounded') {
          const provName = KC_PROVINCE_NAMES[t.location] || t.location;
          return `<div class="kc-recruit-row">
            <div class="kc-recruit-left">
              ${pieceHtml}
              <div class="kc-recruit-meta">
                <span class="kc-recruit-name">${t.name}</span>
                <span class="kc-recruit-sub">${provName}（${t.st.hp}/${t.st.maxHp}）</span>
              </div>
            </div>
            <div class="kc-recruit-actions">
              <button class="battle-action-btn primary" onclick="healKangCaoTroop('${t.id}')">兵力 +1</button>
            </div>
          </div>`;
        }
        const deployBtns = provs.map((pid) =>
          `<button class="battle-action-btn primary" onclick="deployKangCaoTroop('${t.id}','${pid}')">部署至 ${KC_PROVINCE_NAMES[pid] || pid}</button>`
        ).join('');
        return `<div class="kc-recruit-row">
          <div class="kc-recruit-left">
            ${pieceHtml}
            <div class="kc-recruit-meta">
              <span class="kc-recruit-name">${t.name}</span>
              <span class="kc-recruit-sub">待命部隊</span>
            </div>
          </div>
          <div class="kc-recruit-actions">${deployBtns}<button class="battle-action-btn" onclick="selectKangCaoTroopOnMap('${t.id}')">關閉並選取</button></div>
        </div>`;
      }).join('');
      choicesEl.innerHTML = `<div class="kc-recruit-list">${rows}</div>`;
    } else {
      const [d1, d2] = _kcState.dice;
      const f1 = _kcGetFactionByDie(d1);
      const f2 = _kcGetFactionByDie(d2);
      const unique = f1 === f2 ? [f1] : [f1, f2];
      const movableSet = new Set(unique.filter((f) => _kcCanMoveDown(f)));
      const recruitableSet = new Set(unique.filter((f) => _kcGetFactionColumn(f) === 'fancao' && _kcHasRecruitTarget(f)));
      const priorityMode = movableSet.size > 0 ? 'move' : (recruitableSet.size > 0 ? 'recruit' : 'fallback');

      const renderCard = (f, isFallback) => {
        const allowed = priorityMode === 'move'
          ? movableSet.has(f)
          : priorityMode === 'recruit'
          ? recruitableSet.has(f)
          : (isFallback && (_kcCanMoveDown(f) || _kcHasRecruitTarget(f)));
        return _buildOriginalDiploPieceHTML(f, isFallback, allowed);
      };

      let html = `<div class="kc-piece-row">${unique.map((f) => renderCard(f, false)).join('')}</div>`;
      if (priorityMode === 'fallback') {
        const fallbackFacs = Object.keys(KC_FACTION_NAMES).filter((f) => {
          const col = _kcGetFactionColumn(f);
          if (col === 'eliminated') return false;
          if (col === 'fancao') return _kcHasRecruitTarget(f);
          return _kcCanMoveDown(f) || _kcHasRecruitTarget(f);
        });
        html += `<div class="kangcao-fallback-label">擲出勢力皆無法移動或徵召 — 改選任意立場棋（或放棄徵召）</div>`;
        html += `<div class="kc-piece-row fallback">${fallbackFacs.map((f) => renderCard(f, true)).join('')}</div>`;
      }
      choicesEl.innerHTML = html;
    }
  }

  if (stratsEl) {
    if (_kcState.step === 'ask_cao' || _kcState.step === 'ask_anti') {
      const isCao = _kcState.step === 'ask_cao';
      const side = isCao ? 'cao' : 'anti';
      const sideLabel = isCao ? '曹操方' : '反曹方';
      const strats = _kcGetEligibleStrategists(side);
      stratsEl.innerHTML = `
        <div class="kc-reroll-prompt ${isCao ? 'is-cao' : 'is-anti'}">
          <div class="kc-reroll-title">${sideLabel}改判：點選謀士重擲雙骰，或放棄改判</div>
          <div class="kc-strat-row">${strats.map(_buildOriginalStratHTML).join('')}</div>
          <button class="kangcao-pass-btn" onclick="passKangCaoReroll()">放棄改判</button>
        </div>
      `;
    } else {
      stratsEl.innerHTML = '';
    }
  }

  if (window.__net && window.__net.isHost && !window.__net.applyingRemote && typeof window.__net.scheduleBroadcast === 'function') {
    window.__net.scheduleBroadcast();
  }

  if (footerEl) {
    footerEl.innerHTML = `
      <button class="kangcao-pass-btn" onclick="passKangCao()">放棄徵召／結束判定</button>
      <button class="battle-action-btn" onclick="closeKangCaoUI()" title="Debug：強制關閉抗曹判定頁面">Debug 強制關閉頁面</button>
    `;
  }
}

export function getKangCaoSyncState() {
  if (!_kcState) return null;
  return {
    reason: _kcState.reason,
    eliminatedFaction: _kcState.eliminatedFaction,
    step: _kcState.step,
    dice: Array.isArray(_kcState.dice) ? [..._kcState.dice] : [1, 1],
    hasRolled: !!_kcState.hasRolled,
    pendingRecruitFaction: _kcState.pendingRecruitFaction || null,
    message: _kcState.message || ''
  };
}

export function applyKangCaoSyncState(kc) {
  const modal = document.getElementById('kangcao-modal');
  if (!modal) return;
  if (!kc) {
    if (_kcState) closeKangCaoUI(true);
    return;
  }
  _kcState = {
    reason: kc.reason || 'round',
    eliminatedFaction: kc.eliminatedFaction || null,
    step: kc.step || 'roll',
    dice: Array.isArray(kc.dice) && kc.dice.length === 2 ? [kc.dice[0], kc.dice[1]] : [1, 1],
    hasRolled: !!kc.hasRolled,
    rolling: false,
    pendingRecruitFaction: kc.pendingRecruitFaction || null,
    message: kc.message || ''
  };
  modal.style.display = 'flex';
  _bindKangCaoDrag();
  renderKangCaoUI();
}

export function attachKangCaoGlobals() {
  window.openKangCaoUI = openKangCaoUI;
  window.closeKangCaoUI = closeKangCaoUI;
  window.rollKangCaoPopup = rollKangCaoPopup;
  window.passKangCaoReroll = passKangCaoReroll;
  window.selectKangCaoFaction = selectKangCaoFaction;
  window.deployKangCaoTroop = deployKangCaoTroop;
  window.healKangCaoTroop = healKangCaoTroop;
  window.selectKangCaoTroopOnMap = selectKangCaoTroopOnMap;
  window.useKangCaoStrategist = useKangCaoStrategist;
  window.passKangCao = passKangCao;
  window.__openKangCaoUI = openKangCaoUI;
  window.__closeKangCaoUI = closeKangCaoUI;
  window.__isKangCaoOpen = isKangCaoOpen;
  window.__hasPendingKangCao = hasPendingKangCao;
  window.__flushPendingKangCao = flushPendingKangCao;
  window.__getKangCaoStep = () => (_kcState ? _kcState.step : null);
  window.__getKangCaoSyncState = getKangCaoSyncState;
  window.__applyKangCaoSyncState = applyKangCaoSyncState;
}
