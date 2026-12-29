/**
 * Rulebook-faithful Battle UI engine (《曹魏開國》 Sections 10.2.3 & 11).
 *
 * Pure helpers (testable in Node):
 *   - sortBattleTroops(ids, troopConfig, troopState)
 *   - getEligibleStrikers(battle, side, phase)
 *   - getHighestHpTargets(ids, troopState)
 *   - getBattleSideLabel(faction, diploLevelFn)
 *
 * DOM controller:
 *   - openBattleUI(pendingBattle)
 *   - closeBattleUI()
 *   - handleBattleRetreat()
 *   - selectBattleStriker(troopId)
 *   - rollBattleDie(index) / rollAllBattleDice()
 *   - selectBattleDieForReroll(index) / useBattleStrategist(stratKey)
 *   - confirmBattleDice()
 *   - applyBattleDamageTo(troopId)
 */

export function sortBattleTroops(troopIds, troopConfig, troopState) {
  return [...troopIds]
    .filter((id) => troopConfig[id] && troopState[id] && troopState[id].hp > 0)
    .sort((a, b) => {
      const ca = troopConfig[a];
      const cb = troopConfig[b];
      const sa = troopState[a];
      const sb = troopState[b];
      // 1. Cavalry first, then Infantry
      const cavA = ca.cavalry ? 1 : 0;
      const cavB = cb.cavalry ? 1 : 0;
      if (cavA !== cavB) return cavB - cavA;
      // 2. Highest (combat * current HP) first
      const powA = (sa.combat || ca.combat || 0) * sa.hp;
      const powB = (sb.combat || cb.combat || 0) * sb.hp;
      if (powA !== powB) return powB - powA;
      // 3. Stable tie-breaker: higher combat, then id
      const cbA = sa.combat || ca.combat || 0;
      const cbB = sb.combat || cb.combat || 0;
      if (cbA !== cbB) return cbB - cbA;
      return String(a).localeCompare(String(b));
    });
}

export function getHighestHpTargets(troopIds, troopState) {
  const living = troopIds.filter((id) => troopState[id] && troopState[id].hp > 0);
  if (living.length === 0) return [];
  let maxHp = -1;
  for (const id of living) {
    if (troopState[id].hp > maxHp) maxHp = troopState[id].hp;
  }
  return living.filter((id) => troopState[id].hp === maxHp);
}

/**
 * Determine which troops may strike next under Rule 10.2.3.1:
 * - Cavalry phase runs completely before Infantry phase.
 * - Within each phase: Defender acts first, then Attacker, alternating.
 * - If one side has no remaining unacted units in the current phase, skip it.
 */
export function computeNextStrikeTurn(state, troopConfig, troopState) {
  const alive = (id) => troopState[id] && troopState[id].hp > 0;
  const unacted = (id, phase) => {
    if (!alive(id)) return false;
    if (state.acted.has(id)) return false;
    const isCav = !!troopConfig[id].cavalry;
    return phase === 'cavalry' ? isCav : !isCav;
  };

  for (const phase of ['cavalry', 'infantry']) {
    const defUnits = state.defenderIds.filter((id) => unacted(id, phase));
    const atkUnits = state.attackerIds.filter((id) => unacted(id, phase));
    if (defUnits.length === 0 && atkUnits.length === 0) continue;

    // Rule 10.2.3.1: defender first in each phase, then alternating
    const preferredRole = state.lastRoleInPhase[phase] === 'defender' ? 'attacker' : 'defender';
    let role = preferredRole;
    let eligible = role === 'defender' ? defUnits : atkUnits;
    if (eligible.length === 0) {
      role = role === 'defender' ? 'attacker' : 'defender';
      eligible = role === 'defender' ? defUnits : atkUnits;
    }
    return { phase, role, eligible };
  }
  return null; // All living units have acted
}

/* ─────────────────────────── DOM Controller ─────────────────────────── */

let _battle = null;

function _factionDisplayName(faction) {
  const map = {
    caocao: '曹操軍',
    liubei: '劉備軍',
    liubiao: '劉表軍',
    zhangxiu: '張繡軍',
    yuanshu: '袁術軍',
    zhangyang: '張揚軍',
    lvbu: '呂布軍'
  };
  return map[faction] || faction;
}

function _sideOwnerLabel(faction) {
  if (faction === 'caocao') return '曹操方';
  try {
    const el = document.querySelector('#content-liancao .chess-piece.piece-' + faction);
    if (el) return '曹操方';
  } catch (e) {
    console.warn('[battle] side lookup warning:', e);
  }
  return '反曹方';
}


function _buildDotDieHTML(val) {
  const dots = '<div class="dot"></div>'.repeat(9);
  const v = (typeof val === 'number' && val >= 1 && val <= 6) ? String(val) : '';
  return `<div class="battle-die-dots" ${v ? `data-value="${v}"` : ''}>${dots}</div>`;
}

function _coloredOwnerHTML(faction) {
  const { FC } = window.__gameRef;
  const label = _sideOwnerLabel(faction);
  if (label === '曹操方') {
    return `<span style="color:#6fb6ff;font-weight:900;">曹操方：</span>`;
  }
  const fc = (FC && FC[faction]) ? FC[faction] : { o: '#ff7b7b', i: '#ffaaaa' };
  // Use a bright readable color for dark-gray Lv Bu faction on dark background
  const color = (faction === 'lvbu') ? '#d0d7de' : (fc.o === '#4d0099' ? '#c28bff' : fc.o);
  return `<span style="color:${color};font-weight:900;">反曹方：</span>`;
}

function _troopName(id) {
  const cfg = window.__gameRef.troopConfig[id];
  return cfg ? cfg.name.join('') : id;
}

function _collectBattleSides(pending) {
  const targetEl = document.getElementById(pending.targetProvince);
  const { troopConfig, troopState } = window.__gameRef;
  if (!targetEl) return { attackerIds: [], defenderIds: [], defenderFaction: pending.defenderFaction };

  const allHere = Array.from(targetEl.children)
    .filter((c) => c.classList && c.classList.contains('troop-wrapper') && !c.classList.contains('in-pool') && c.style.display !== 'none')
    .map((c) => c.dataset.troop)
    .filter((id) => troopState[id] && troopState[id].hp > 0);

  const attackerIds = allHere.filter((id) => troopConfig[id] && troopConfig[id].faction === pending.invaderFaction);
  const defenderIds = allHere.filter((id) => troopConfig[id] && troopConfig[id].faction !== pending.invaderFaction);
  const defFac = defenderIds.length > 0 ? troopConfig[defenderIds[0]].faction : pending.defenderFaction;
  return { attackerIds, defenderIds, defenderFaction: defFac };
}

function _getAvailableStrategists() {
  if (!_battle) return [];
  const allowed = new Set([_battle.attackerFaction, _battle.defenderFaction].filter(Boolean));
  const row = document.getElementById('strategist-row');
  if (!row) return [];
  const out = [];
  row.querySelectorAll('.strategist-piece').forEach((el, idx) => {
    const fac = el.dataset.faction;
    if (!allowed.has(fac)) return;
    if (el.classList.contains('flipped')) return;
    if (el.parentElement && el.parentElement.id === 'eliminated-content') return;
    const nameSpan = el.querySelector('.strat-outer-front .strategist-inner');
    const name = nameSpan ? nameSpan.textContent.replace(/\s+/g, '') : fac;
    out.push({ idx, faction: fac, name, el });
  });
  return out;
}


function _setBanner(faction, text) {
  if (!_battle) return;
  const plainOwner = _sideOwnerLabel(faction);
  _battle.banner = `${plainOwner}：${text}`;
  _battle.bannerHtml = `${_coloredOwnerHTML(faction)}${text}`;
}

function _advanceBattleTurn() {
  if (!_battle) return;
  const { troopConfig, troopState } = window.__gameRef;

  const aliveHere = (id) => troopState[id] && troopState[id].hp > 0 && troopState[id].location === _battle.targetProvince;
  const aliveAtk = _battle.attackerIds.filter(aliveHere);
  const aliveDef = _battle.defenderIds.filter(aliveHere);

  if (aliveAtk.length === 0) {
    _battle.step = 'done';
    _setBanner(_battle.defenderFaction, '防守方全勝！進攻方部隊全滅');
    renderBattleUI();
    return;
  }
  if (aliveDef.length === 0) {
    _battle.step = 'done';
    _setBanner(_battle.attackerFaction, '進攻方獲勝！防守方全滅（進攻方進駐戰場）');
    renderBattleUI();
    return;
  }

  const next = computeNextStrikeTurn(_battle, troopConfig, troopState);
  if (!next) {
    _battle.step = 'done';
    _battle.needsAutoRetreat = true;
    _setBanner(_battle.attackerFaction, '雙方均未全滅，戰鬥結束，進攻方撤回出發地');
    renderBattleUI();
    return;
  }

  _battle.phase = next.phase;
  _battle.activeRole = next.role;
  _battle.eligibleIds = next.eligible;
  _battle.dice = [];
  _battle.selectedDieIdx = null;
  _battle.remainingDamage = 0;
  _battle.rolledHits = 0;
  _battle.damagedThisStrike = {};
  _battle._retreatArmed = false;

  const owner = _sideOwnerLabel(next.role === 'defender' ? _battle.defenderFaction : _battle.attackerFaction);
  if (next.eligible.length === 1) {
    const id = next.eligible[0];
    _battle.activeStrikerId = id;
    _battle.step = 'roll';
    const hp = troopState[id].hp;
    _battle.dice = Array.from({ length: hp }, () => null);
    _setBanner(troopConfig[id].faction, `輪到${_troopName(id)}攻擊（請擲 ${hp} 顆骰子）`);
  } else {
    _battle.activeStrikerId = null;
    _battle.step = 'pick_striker';
    _setBanner(next.role === 'defender' ? _battle.defenderFaction : _battle.attackerFaction, '請選取發動攻擊的部隊');
  }
  renderBattleUI();
}


let _dragBound = false;
function _bindBattlePanelDrag() {
  if (_dragBound) return;
  const banner = document.getElementById('battle-banner');
  const panel = banner ? banner.closest('.battle-panel') : null;
  if (!banner || !panel) return;
  _dragBound = true;
  let dragging = false, startX = 0, startY = 0, origLeft = 0, origTop = 0;

  banner.addEventListener('pointerdown', (e) => {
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
    banner.setPointerCapture && banner.setPointerCapture(e.pointerId);
    e.preventDefault();
  });

  banner.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const nx = Math.max(0, Math.min(window.innerWidth - 120, origLeft + (e.clientX - startX)));
    const ny = Math.max(0, Math.min(window.innerHeight - 60, origTop + (e.clientY - startY)));
    panel.style.left = nx + 'px';
    panel.style.top = ny + 'px';
  });

  const stop = () => { dragging = false; };
  banner.addEventListener('pointerup', stop);
  banner.addEventListener('pointercancel', stop);
}

export function openBattleUI(pending) {
  if (!pending) return;
  const { attackerIds, defenderIds, defenderFaction } = _collectBattleSides(pending);
  if (attackerIds.length === 0 || defenderIds.length === 0) return;

  _battle = {
    pending,
    targetProvince: pending.targetProvince,
    originProvince: pending.originProvince,
    attackerFaction: pending.invaderFaction,
    defenderFaction,
    attackerIds,
    defenderIds,
    attackerOrder: sortBattleTroops(attackerIds, window.__gameRef.troopConfig, window.__gameRef.troopState),
    defenderOrder: sortBattleTroops(defenderIds, window.__gameRef.troopConfig, window.__gameRef.troopState),
    acted: new Set(),
    lastRoleInPhase: { cavalry: null, infantry: null },
    hasRolledAnyDie: false,
    phase: 'cavalry',
    activeRole: 'defender',
    eligibleIds: [],
    activeStrikerId: null,
    dice: [],
    selectedDieIdx: null,
    remainingDamage: 0,
    rolledHits: 0,
    damagedThisStrike: {},
    needsAutoRetreat: false,
    step: 'pick_striker',
    banner: ''
  };

  _advanceBattleTurn();
  const modal = document.getElementById('battle-modal');
  if (modal) {
    modal.style.display = 'flex';
    const panel = modal.querySelector('.battle-panel');
    if (panel) {
      panel.style.position = '';
      panel.style.left = '';
      panel.style.top = '';
      panel.style.margin = '';
      panel.style.transform = '';
    }
    _bindBattlePanelDrag();
  }
  document.querySelectorAll('.retreat-btn').forEach((b) => { b.style.visibility = 'hidden'; });
  if (window.__fx) { window.__fx.playSfx('drum'); window.__fx.flash('rgba(239,68,68,0.22)'); window.__fx.shake(modal?.querySelector('.battle-panel')); }
  if (typeof window.scheduleAICheck === 'function') {
    setTimeout(() => window.scheduleAICheck(), 450);
  }
}

export function closeBattleUI(opts = {}) {
  const modal = document.getElementById('battle-modal');
  if (modal) modal.style.display = 'none';
  document.querySelectorAll('.retreat-btn').forEach((b) => { b.style.visibility = ''; });
  const ended = _battle;
  _battle = null;
  try {
    if (ended && ended.needsAutoRetreat && !opts.skipAutoRetreat) {
      if (typeof window.retreatInvaders === 'function') window.retreatInvaders();
    }
  } catch (err) {
    console.warn('[battle] retreatInvaders on close failed:', err);
  } finally {
    if (typeof window.clearPendingBattle === 'function') window.clearPendingBattle();
    else if (typeof window.hideRetreatButton === 'function') window.hideRetreatButton();
    if (typeof window.recalcVP === 'function') window.recalcVP();
    if (typeof window.updateIndicator === 'function') window.updateIndicator();
    if (typeof window.scheduleAutoSave === 'function') window.scheduleAutoSave();
    const _openedPendingKC = (typeof window.__flushPendingKangCao === 'function') ? window.__flushPendingKangCao() : false;
    const _advancedByAI = (typeof window.__onBattleClosedFromAI === 'function') ? window.__onBattleClosedFromAI() : false;
    if (!_openedPendingKC && !_advancedByAI && ended && ended.hasRolledAnyDie && !opts.skipAutoAdvance) {
      if (typeof window.scheduleAutoAdvance === 'function') window.scheduleAutoAdvance();
    }
    if (typeof window.scheduleAICheck === 'function') window.scheduleAICheck();
  }
}

export function handleBattleRetreat() {
  if (!_battle || _battle.step === 'done') return;
  if (!_battle._retreatArmed) {
    _battle._retreatArmed = true;
    renderBattleUI();
    return;
  }
  _battle._retreatArmed = false;
  const modal = document.getElementById('battle-modal');
  if (modal) modal.style.display = 'none';
  document.querySelectorAll('.retreat-btn').forEach((b) => { b.style.visibility = ''; });
  _battle = null;
  if (typeof window.retreatInvaders === 'function') {
    window.retreatInvaders();
  }
  if (typeof window.recalcVP === 'function') window.recalcVP();
  if (typeof window.updateIndicator === 'function') window.updateIndicator();
  if (typeof window.scheduleAutoSave === 'function') window.scheduleAutoSave();
  if (window.__net && window.__net.isHost && !window.__net.applyingRemote && typeof window.__net.scheduleBroadcast === 'function') {
    window.__net.scheduleBroadcast();
  }
}

export function selectBattleStriker(troopId) {
  if (!_battle || _battle.step !== 'pick_striker') return;
  if (!_battle.eligibleIds.includes(troopId)) return;
  const st = window.__gameRef.troopState[troopId];
  if (!st || st.hp <= 0) return;

  _battle.activeStrikerId = troopId;
  _battle.step = 'roll';
  _battle.dice = Array.from({ length: st.hp }, () => null);
  const owner = _sideOwnerLabel(window.__gameRef.troopConfig[troopId].faction);
  _setBanner(window.__gameRef.troopConfig[troopId].faction, `輪到${_troopName(troopId)}攻擊（請擲 ${st.hp} 顆骰子）`);
  renderBattleUI();
}


function _syncMiniDieToBottom(slotIdx, value) {
  const allDice = document.querySelectorAll('.dice');
  if (allDice[slotIdx]) {
    allDice[slotIdx].dataset.value = String(value);
    allDice[slotIdx].dataset.rolling = 'false';
  }
}


function _flickerBattleDice(indices, onDone) {
  if (!_battle || indices.length === 0) { if (onDone) onDone(); return; }
  const frames = 5;
  const delay = 40;
  let step = 0;
  const tick = () => {
    if (!_battle) return;
    if (step < frames) {
      for (const idx of indices) {
        const tmp = Math.floor(Math.random() * 6) + 1;
        _battle.dice[idx] = tmp;
        _syncMiniDieToBottom(idx, tmp);
      }
      step++;
      renderBattleUI();
      setTimeout(tick, delay);
    } else {
      for (const idx of indices) {
        const finalVal = Math.floor(Math.random() * 6) + 1;
        _battle.dice[idx] = finalVal;
        _syncMiniDieToBottom(idx, finalVal);
      }
      if (onDone) onDone();
    }
  };
  tick();
}

export function rollBattleDie(idx) {
  if (!_battle || _battle.step !== 'roll') return;
  if (idx < 0 || idx >= _battle.dice.length) return;
  if (_battle.dice[idx] !== null) return;

  _battle.hasRolledAnyDie = true;
  _flickerBattleDice([idx], () => {
    if (!_battle) return;
    if (_battle.dice.every((v) => v !== null)) {
      _afterAllDiceRolled();
    } else {
      renderBattleUI();
    }
  });
}

export function rollAllBattleDice() {
  if (!_battle || _battle.step !== 'roll') return;
  const indices = _battle.dice.map((v, i) => (v === null ? i : -1)).filter((i) => i >= 0);
  if (indices.length === 0) {
    _afterAllDiceRolled();
    return;
  }
  _battle.hasRolledAnyDie = true;
  _flickerBattleDice(indices, () => {
    if (_battle) _afterAllDiceRolled();
  });
}

function _afterAllDiceRolled() {
  const strikerId = _battle.activeStrikerId;
  const cfg = window.__gameRef.troopConfig[strikerId];
  const st = window.__gameRef.troopState[strikerId];
  const combat = st.combat || cfg.combat;
  const hits = _battle.dice.filter((v) => v <= combat).length;
  const strats = _getAvailableStrategists();
  const atkOwner = _sideOwnerLabel(cfg.faction);

  _battle.step = 'reroll_or_confirm';
  _battle.humanTouchedReroll = false;
  _battle.selectedDieIdx = null;
  _battle.lastRerollInfo = null;
  if (window.__fx) window.__fx.playSfx('dice');
  if (strats.length > 0) {
    _setBanner(cfg.faction, `擲出 [${_battle.dice.join(', ')}]（${hits} 點傷害）— 可點下方謀士／骰子重擲，或按「確認結果」`);
  } else {
    _setBanner(cfg.faction, `擲出 [${_battle.dice.join(', ')}]（共 ${hits} 點傷害）— 按「確認結果」繼續`);
  }
  renderBattleUI();
  // Let opposing AI side check if it wants to spend a Rule 11 strategist reroll on a human roll
  if (typeof window.scheduleAICheck === 'function') {
    setTimeout(() => window.scheduleAICheck(), 700);
  }
}

export function selectBattleDieForReroll(idx) {
  if (!_battle || _battle.step !== 'reroll_or_confirm') return;
  _battle.selectedDieIdx = _battle.selectedDieIdx === idx ? null : idx;
  renderBattleUI();
}

export function useBattleStrategist(stratIdx, isAI = false) {
  if (!_battle || _battle.step !== 'reroll_or_confirm') return;
  if (_battle.selectedDieIdx === null) {
    const strikerId = _battle.activeStrikerId;
    const cfg = strikerId && window.__gameRef && window.__gameRef.troopConfig ? window.__gameRef.troopConfig[strikerId] : null;
    const combat = (strikerId && window.__gameRef.troopState[strikerId] && window.__gameRef.troopState[strikerId].combat) || (cfg ? cfg.combat : 3);
    const missIdx = _battle.dice.findIndex((v) => v !== null && v > combat);
    _battle.selectedDieIdx = missIdx >= 0 ? missIdx : 0;
  }
  const strats = _getAvailableStrategists();
  const found = strats.find((s) => s.idx === stratIdx);
  if (!found) return;

  // Flip the strategist on the main board (Section 11)
  if (typeof window.flipStrategist === 'function') {
    window.flipStrategist(found.el);
  } else {
    found.el.classList.add('flipped');
  }

  const dieIdx = _battle.selectedDieIdx;
  const oldVal = _battle.dice[dieIdx];
  const finalizeReroll = () => {
    if (!_battle || _battle.step !== 'reroll_or_confirm') return;
    _battle.rerollingDieIdx = null;
    const newVal = (_battle.dice[dieIdx] !== null && _battle.dice[dieIdx] !== undefined)
      ? _battle.dice[dieIdx]
      : (Math.floor(Math.random() * 6) + 1);
    _battle.dice[dieIdx] = newVal;
    _battle.selectedDieIdx = null;

    const strikerId = _battle.activeStrikerId;
    const cfg = window.__gameRef.troopConfig[strikerId];
    const combat = window.__gameRef.troopState[strikerId].combat || cfg.combat;
    const hits = _battle.dice.filter((v) => v <= combat).length;
    const atkOwner = _sideOwnerLabel(cfg.faction);
    _battle.lastRerollInfo = { dieIdx, oldVal, newVal, strategist: found.name };
    _battle.banner = `${atkOwner}：${found.name}重擲（${oldVal}→${newVal}）→ 目前 [${_battle.dice.join(', ')}]（${hits} 點傷害）`;
    if (typeof window.showToast === 'function') {
      window.showToast(`${found.name}重擲：${oldVal} → ${newVal}（${hits} 點傷害）`);
    }
    if (typeof window.bigLogEvent === 'function') {
      window.bigLogEvent('battle_reroll', {
        strategist: found.name,
        strategistFaction: found.faction,
        strikerId,
        slotIdx: dieIdx,
        oldVal,
        newVal,
        combat,
        hits,
        all: _battle.dice.slice()
      });
    }
    renderBattleUI();
    if (isAI && typeof window.scheduleAICheck === 'function') {
      setTimeout(() => window.scheduleAICheck(), 150);
    }
  };

  if (window.__fx) {
    window.__fx.playSfx('reroll');
    const _dieBtns = document.querySelectorAll('#battle-dice-area .battle-die-big');
    const _srcBtn = document.querySelector(`#battle-strat-area .battle-strat-tile[data-faction="${found.faction}"]`) || found.el;
    if (window.__fx.lightArc && _dieBtns[dieIdx]) {
      window.__fx.lightArc(_srcBtn, _dieBtns[dieIdx], '#fbbf24');
    }
  }
  if (isAI) {
    _battle.rerollingDieIdx = dieIdx;
    _battle.banner = `${found.name}重擲骰子中…`;
    renderBattleUI();
    _flickerBattleDice([dieIdx], finalizeReroll);
  } else {
    _battle.rerollingDieIdx = dieIdx;
    renderBattleUI();
    _flickerBattleDice([dieIdx], finalizeReroll);
  }
}

export function confirmBattleDice() {
  if (!_battle || (_battle.step !== 'reroll_or_confirm' && _battle.step !== 'roll')) return;
  if (_battle.dice.some((v) => v === null)) {
    rollAllBattleDice();
    return;
  }

  const strikerId = _battle.activeStrikerId;
  const cfg = window.__gameRef.troopConfig[strikerId];
  const st = window.__gameRef.troopState[strikerId];
  const combat = st.combat || cfg.combat;
  const hits = _battle.dice.filter((v) => v <= combat).length;

  _battle.acted.add(strikerId);
  _battle.lastRoleInPhase[_battle.phase] = _battle.activeRole;

  if (hits === 0) {
    const atkOwner = _sideOwnerLabel(cfg.faction);
    _battle.step = 'no_damage';
    _setBanner(cfg.faction, `${_troopName(strikerId)}未造成傷害`);
    renderBattleUI();
    setTimeout(() => {
      if (_battle && _battle.step === 'no_damage') _advanceBattleTurn();
    }, 900);
    return;
  }

  _battle.remainingDamage = hits;
  _battle.rolledHits = hits;
  _battle.damagedThisStrike = {};
  _battle.step = 'assign_damage';
  const defSideFaction = _battle.activeRole === 'defender' ? _battle.attackerFaction : _battle.defenderFaction;
  const defOwner = _sideOwnerLabel(defSideFaction);
  _setBanner(defSideFaction, `請選取承傷的部隊（尚餘 ${hits} 點傷害）`);
  renderBattleUI();
}


export function battleAdjustHp(troopId, delta, e) {
  if (e && e.stopPropagation) e.stopPropagation();
  if (!_battle) return;
  const { troopState } = window.__gameRef;
  const st = troopState[troopId];
  if (!st) return;

  if (_battle.step === 'assign_damage' || _battle.step === 'damage_flash') {
    const enemyIds = _battle.activeRole === 'defender' ? _battle.attackerIds : _battle.defenderIds;
    const defSideFaction = _battle.activeRole === 'defender' ? _battle.attackerFaction : _battle.defenderFaction;
    if (enemyIds.includes(troopId)) {
      if (delta < 0 && _battle.remainingDamage > 0 && st.hp > 0) {
        if (typeof window.changeTroopHp === 'function') {
          window.changeTroopHp(troopId, -1, { stopPropagation: () => {} });
        } else {
          st.hp = Math.max(0, st.hp - 1);
        }
        _battle.damagedThisStrike[troopId] = (_battle.damagedThisStrike[troopId] || 0) + 1;
        _battle.damagedThisStrike[troopId] = (_battle.damagedThisStrike[troopId] || 0) + 1;
  _battle.remainingDamage = Math.max(0, _battle.remainingDamage - 1);
        const remEnemies = enemyIds.filter((id) => troopState[id] && troopState[id].hp > 0 && troopState[id].location === _battle.targetProvince);
        if (remEnemies.length === 0) {
          _advanceBattleTurn();
          return;
        }
        _setBanner(defSideFaction, `${_troopName(troopId)}受到傷害（尚餘 ${_battle.remainingDamage} 點傷害）`);
        if (_battle.remainingDamage === 0) {
          _battle.step = 'damage_flash';
          renderBattleUI();
          setTimeout(() => {
            if (_battle && _battle.step === 'damage_flash') _advanceBattleTurn();
          }, 550);
          return;
        }
        renderBattleUI();
        return;
      }
      if (delta > 0 && (_battle.damagedThisStrike[troopId] || 0) > 0 && _battle.remainingDamage < _battle.rolledHits) {
        // Restore HP and return 1 damage point to be reassigned!
        if (typeof window.changeTroopHp === 'function') {
          window.changeTroopHp(troopId, 1, { stopPropagation: () => {} });
        } else {
          st.hp = Math.min(st.maxHp, st.hp + 1);
        }
        _battle.damagedThisStrike[troopId] = Math.max(0, (_battle.damagedThisStrike[troopId] || 0) - 1);
        _battle.remainingDamage = Math.min(_battle.rolledHits, _battle.remainingDamage + 1);
        _battle.step = 'assign_damage';
        _setBanner(defSideFaction, `已還原${_troopName(troopId)}傷害 — 請選取承傷的部隊（尚餘 ${_battle.remainingDamage} 點傷害）`);
        renderBattleUI();
        return;
      }
    }
  }

  // Outside assign_damage (or friendly manual tweak): normal HP change
  if (typeof window.changeTroopHp === 'function') {
    window.changeTroopHp(troopId, delta, { stopPropagation: () => {} });
  }
  renderBattleUI();
}

export function applyBattleDamageTo(troopId) {
  if (!_battle || _battle.step !== 'assign_damage') return;
  const { troopState } = window.__gameRef;
  const enemyIds = _battle.activeRole === 'defender' ? _battle.attackerIds : _battle.defenderIds;
  const validTargets = getHighestHpTargets(enemyIds, troopState);
  if (!validTargets.includes(troopId)) return;

  // Play slash-split inside battle modal if this hit eliminates the troop
  if (troopState[troopId] && troopState[troopId].hp === 1 && window.__fx && window.__fx.slashSplit) {
    const _stage = document.querySelector(`.battle-piece-slot[data-troop-id="${troopId}"] .battle-piece-stage`)
      || document.querySelector(`.battle-piece-slot[data-troop="${troopId}"]`);
    if (_stage) window.__fx.slashSplit(_stage);
  }
  // Apply 1 damage using the game's existing HP mutator so map + recovery stay synced
  if (typeof window.changeTroopHp === 'function') {
    window.changeTroopHp(troopId, -1, { stopPropagation: () => {} });
  } else {
    troopState[troopId].hp = Math.max(0, troopState[troopId].hp - 1);
  }

  _battle.remainingDamage = Math.max(0, _battle.remainingDamage - 1);
  const defSideFaction = _battle.activeRole === 'defender' ? _battle.attackerFaction : _battle.defenderFaction;
  const defOwner = _sideOwnerLabel(defSideFaction);

  const remEnemies = getHighestHpTargets(enemyIds.filter((id) => troopState[id] && troopState[id].hp > 0 && troopState[id].location === _battle.targetProvince), troopState);
  if (remEnemies.length === 0) {
    _advanceBattleTurn();
    return;
  }
  if (_battle.remainingDamage === 0) {
    _setBanner(defSideFaction, `${_troopName(troopId)}受到傷害（尚餘 0 點傷害）`);
    _battle.step = 'damage_flash';
    renderBattleUI();
    setTimeout(() => {
      if (_battle && _battle.step === 'damage_flash') _advanceBattleTurn();
    }, 550);
  } else {
    _setBanner(defSideFaction, `${_troopName(troopId)}受到傷害（尚餘 ${_battle.remainingDamage} 點傷害）`);
    renderBattleUI();
  }
}

export function renderBattleUI() {
  if (!_battle) return;
  const { troopConfig, troopState, FC } = window.__gameRef;
  const bannerEl = document.getElementById('battle-banner');
  const atkCol = document.getElementById('battle-attackers');
  const defCol = document.getElementById('battle-defenders');
  const diceArea = document.getElementById('battle-dice-area');
  const stratArea = document.getElementById('battle-strat-area');
  const retreatBtn = document.getElementById('battle-retreat-btn');
  const closeBtn = document.getElementById('battle-close-btn');

  if (bannerEl) bannerEl.innerHTML = _battle.bannerHtml || _battle.banner;

  const isHereAlive = (id) => troopConfig[id] && troopState[id] && troopState[id].hp > 0 && troopState[id].location === _battle.targetProvince;
  const atkSorted = (_battle.attackerOrder || _battle.attackerIds).filter(isHereAlive);
  const defSorted = (_battle.defenderOrder || _battle.defenderIds).filter(isHereAlive);
  const enemyIds = _battle.activeRole === 'defender' ? _battle.attackerIds : _battle.defenderIds;
  const dmgTargets = _battle.step === 'assign_damage' ? new Set(getHighestHpTargets(enemyIds.filter((id) => troopState[id] && troopState[id].hp > 0 && troopState[id].location === _battle.targetProvince), troopState)) : new Set();

  const buildHpBars = (hp, maxHp) => {
    const makeEdge = (cls, size) => {
      if (size <= 0) return '';
      const grays = maxHp >= 5 ? Math.max(0, size - hp) : 0;
      const spans = Array.from({ length: size }, (_, i) =>
        `<span class="${i < grays ? 'lost' : ''}"></span>`
      ).join('');
      return `<div class="hp-indicator ${cls}">${spans}</div>`;
    };
    return makeEdge('hp-top', maxHp)
      + makeEdge('hp-right', maxHp - 1)
      + makeEdge('hp-bottom', maxHp - 2)
      + makeEdge('hp-left', maxHp - 3);
  };

  const buildCard = (id) => {
    const cfg = troopConfig[id];
    const st = troopState[id];
    const fc = FC[cfg.faction] || { o: '#3385ff', i: '#99ddff', b: '#3385ff' };
    const combat = st.combat || cfg.combat;
    const isActed = _battle.acted.has(id);
    const isActive = _battle.activeStrikerId === id && (_battle.step === 'roll' || _battle.step === 'reroll_or_confirm');
    const _mc = window.__modeConfig || { cao: 'human', anti: 'human' };
    const _activeFac = _battle.activeRole === 'defender' ? _battle.defenderFaction : _battle.attackerFaction;
    const _activeSide = _sideOwnerLabel(_activeFac) === '曹操方' ? 'cao' : 'anti';
    const _isAIControlledPick = _mc[_activeSide] === 'ai';
    const _isAnyEligible = _battle.step === 'pick_striker' && _battle.eligibleIds.includes(id);
    const isEligible = _isAnyEligible && !_isAIControlledPick;
    const isAIEligible = _isAnyEligible && _isAIControlledPick;
    const isTarget = dmgTargets.has(id);

    const slotCls = ['battle-piece-slot'];
    if (isActive) slotCls.push('is-attacking');
    if (isEligible) slotCls.push('is-eligible');
    if (isAIEligible) slotCls.push('is-ai-eligible');
    if (isTarget) slotCls.push('is-damage-target');
    if (isActed) slotCls.push('is-acted');

    let onclick = '';
    if (isEligible || isAIEligible) onclick = `selectBattleStriker('${id}')`;
    else if (isTarget) onclick = `applyBattleDamageTo('${id}')`;

    const pieceCls = ['troop-piece'];
    if (cfg.cavalry) pieceCls.push('cavalry');
    const rot = -((st.maxHp - st.hp) * 90);
    const wStyle = `--p-outer:${fc.o};--p-inner:${fc.i};--p-border:${fc.b || fc.o};--rotation:${rot}deg;`;
    const typeLabel = cfg.cavalry ? '騎' : '步';
    const powerScore = combat * st.hp;
    const hpBtns = `
      <div class="troop-buttons">
        <button onclick="battleAdjustHp('${id}', 1, event)" title="兵力 +1 / 還原承傷">+</button>
        <button onclick="battleAdjustHp('${id}', -1, event)" title="兵力 −1 / 承受傷害">−</button>
      </div>`;

    return `
      <div class="${slotCls.join(' ')}" style="${wStyle}">
        <div class="battle-piece-stage" ${onclick ? `onclick="${onclick}"` : ''}>
          <div class="troop-wrapper in-battle">
            <div class="${pieceCls.join(' ')}">
              ${buildHpBars(st.hp, st.maxHp)}
              <div class="troop-inner">
                <div class="troop-name-v">${cfg.name.map((c) => `<span>${c}</span>`).join('')}</div>
                <div class="troop-combat">${combat}</div>
              </div>
            </div>
            ${hpBtns}
          </div>
        </div>
        ${isActed ? '<div class="battle-piece-acted-tag">已攻擊</div>' : ''}
      </div>
    `;
  };
  if (atkCol) {
    atkCol.innerHTML = `<div class="battle-col-title">進攻方（${_factionDisplayName(_battle.attackerFaction)}）</div>` +
      `<div class="battle-piece-grid">${atkSorted.length ? atkSorted.map(buildCard).join('') : '<div class="battle-empty">已全滅</div>'}</div>`;
  }
  if (defCol) {
    defCol.innerHTML = `<div class="battle-col-title">防守方（${_factionDisplayName(_battle.defenderFaction)}）</div>` +
      `<div class="battle-piece-grid">${defSorted.length ? defSorted.map(buildCard).join('') : '<div class="battle-empty">已全滅</div>'}</div>`;
  }

  // Bigger authentic black/yellow-dot dice inside Battle UI + 擲X button (X = HP dice count)
  if (diceArea) {
    if (_battle.step === 'roll') {
      const need = _battle.dice.length;
      const bottomDice = document.querySelectorAll('.dice');
      const diceHtml = _battle.dice.map((val, i) => {
        const previewVal = val !== null ? val : (parseInt(bottomDice[i]?.dataset?.value, 10) || 1);
        return `<button class="battle-die-big is-unrolled" onclick="rollBattleDie(${i})" title="點此擲骰">${_buildDotDieHTML(previewVal)}</button>`;
      }).join('');
      diceArea.innerHTML = `<div class="battle-dice-readout">${diceHtml}</div><button class="battle-action-btn primary" onclick="rollAllBattleDice()">擲${need}</button>`;
    } else if (_battle.step === 'reroll_or_confirm') {
      const cfg = troopConfig[_battle.activeStrikerId];
      const combat = troopState[_battle.activeStrikerId].combat || cfg.combat;
      const diceHtml = _battle.dice.map((val, i) => {
        const hit = val !== null && val <= combat;
        const rr = _battle.lastRerollInfo && _battle.lastRerollInfo.dieIdx === i ? _battle.lastRerollInfo : null;
        const rrStyle = rr ? ' style="box-shadow:0 0 0 3px #f59e0b,0 0 14px rgba(245,158,11,0.75);"' : '';
        const rrTitle = rr ? `已由${rr.strategist}重擲（${rr.oldVal}→${rr.newVal}）` : '點此重擲此骰（搭配謀士翻面）';
        const isRerolling = _battle.rerollingDieIdx === i ? ' is-rerolling' : '';
        return `<button class="battle-die-big ${hit ? 'is-hit' : 'is-miss'}${isRerolling}" onclick="rerollBattleMiniDie(${i})"${rrStyle} title="${rrTitle}">${_buildDotDieHTML(val)}</button>`;
      }).join('');
      diceArea.innerHTML = `<div class="battle-dice-readout">${diceHtml}</div><button class="battle-action-btn primary" onclick="confirmBattleDice()">確認結果</button>`;
    } else if ((_battle.step === 'assign_damage' || _battle.step === 'damage_flash') && _battle.dice.length > 0 && _battle.activeStrikerId) {
      const cfg = troopConfig[_battle.activeStrikerId];
      const combat = troopState[_battle.activeStrikerId].combat || cfg.combat;
      const diceHtml = _battle.dice.map((val) => {
        const hit = val !== null && val <= combat;
        return `<span class="battle-die-big ${hit ? 'is-hit' : 'is-miss'}" style="cursor:default;">${_buildDotDieHTML(val)}</span>`;
      }).join('');
      diceArea.innerHTML = `<div class="battle-dice-readout">${diceHtml}</div>`;
    } else {
      diceArea.innerHTML = '';
    }
  }

  // Render available strategists at the same size as battle dice, clickable directly inside Battle UI.
  if (stratArea) {
    const avail = _battle.step === 'reroll_or_confirm' ? _getAvailableStrategists() : [];
    if (avail.length > 0) {
      stratArea.innerHTML = avail.map((s) => {
        const outer = s.el && s.el.style ? (s.el.style.getPropertyValue('--s-outer') || '') : '';
        const inner = s.el && s.el.style ? (s.el.style.getPropertyValue('--s-inner') || '') : '';
        const border = s.el && s.el.style ? (s.el.style.getPropertyValue('--s-border') || '') : '';
        const inlineStyle = (outer || inner || border)
          ? ` style="--s-outer:${outer || '#334155'};--s-inner:${inner || '#475569'};--s-border:${border || '#94a3b8'}"`
          : '';
        const chars = Array.from(s.name).map((ch) => `<span>${ch}</span>`).join('');
        return `<button class="battle-strat-btn battle-strat-tile battle-strat-mini" data-faction="${s.faction}" onclick="useBattleStrategist(${s.idx}, false)"${inlineStyle} title="使用${s.name}重擲骰子"><span class="battle-strat-mini-inner">${chars}</span></button>`;
      }).join('');
    } else {
      stratArea.innerHTML = '';
    }
  }

  if (window.__net && window.__net.isHost && !window.__net.applyingRemote && typeof window.__net.scheduleBroadcast === 'function') {
    window.__net.scheduleBroadcast();
  }

  if (retreatBtn) {
    const canRetreat = _battle.step !== 'done';
    const armed = !!_battle._retreatArmed && canRetreat;
    retreatBtn.disabled = !canRetreat;
    retreatBtn.style.opacity = canRetreat ? '1' : '0.45';
    retreatBtn.classList.toggle('is-armed', armed);
    retreatBtn.textContent = armed ? '再按確認撤退' : 'Debug 強制撤退';
    retreatBtn.title = !canRetreat
      ? '戰鬥已結束'
      : (armed ? '再按一次立即強制撤退（不觸發回合流逝）' : '按一下武裝，再按一次強制撤退（不觸發回合流逝）');
  }
  if (closeBtn) {
    closeBtn.style.display = _battle.step === 'done' ? '' : 'none';
    closeBtn.textContent = _battle.needsAutoRetreat ? '確認撤退並關閉' : '結束戰鬥';
  }
}


export function rerollBattleMiniDie(slotIdx) {
  if (!_battle || _battle.step !== 'reroll_or_confirm') return;
  if (slotIdx < 0 || slotIdx >= _battle.dice.length) return;
  const strikerId = _battle.activeStrikerId;
  const cfg = strikerId && window.__gameRef && window.__gameRef.troopConfig ? window.__gameRef.troopConfig[strikerId] : null;
  const strikerFaction = cfg ? cfg.faction : (_battle.activeRole === 'defender' ? _battle.defenderFaction : _battle.attackerFaction);
  const strats = _getAvailableStrategists();
  const isCao = (f) => f === 'caocao';
  // Left-to-right: prefer striker's exact faction first, then striker's side (Cao vs Anti)
  const chosen = strats.find((s) => s.faction === strikerFaction)
    || strats.find((s) => isCao(s.faction) === isCao(strikerFaction));
  if (!chosen) {
    if (typeof window.showToast === 'function') window.showToast('此勢力已無可用謀士可重擲！');
    return;
  }
  _battle._retreatArmed = false;
  _battle.selectedDieIdx = slotIdx;
  useBattleStrategist(chosen.idx, false);
}

export function onBottomDieRolled(dieIndex, value) {
  if (!_battle || !_battle.activeStrikerId) return;
  if (_battle.step !== 'roll' && _battle.step !== 'reroll_or_confirm') return;
  if (_battle.dice.length === 0) return;

  _battle.hasRolledAnyDie = true;
  let slotIdx = dieIndex;
  if (_battle.step === 'roll') {
    if (slotIdx < 0 || slotIdx >= _battle.dice.length || _battle.dice[slotIdx] !== null) {
      const nextEmpty = _battle.dice.findIndex((v) => v === null);
      slotIdx = nextEmpty >= 0 ? nextEmpty : (dieIndex % _battle.dice.length);
    }
    _battle.dice[slotIdx] = value;
    _syncMiniDieToBottom(slotIdx, value);
    if (_battle.dice.every((v) => v !== null)) {
      _afterAllDiceRolled();
    } else {
      renderBattleUI();
    }
  } else if (_battle.step === 'reroll_or_confirm') {
    if (slotIdx < 0 || slotIdx >= _battle.dice.length) {
      slotIdx = Math.max(0, dieIndex) % _battle.dice.length;
    }
    _battle.dice[slotIdx] = value;
    _syncMiniDieToBottom(slotIdx, value);
    const strikerId = _battle.activeStrikerId;
    const cfg = window.__gameRef.troopConfig[strikerId];
    const combat = window.__gameRef.troopState[strikerId].combat || cfg.combat;
    const hits = _battle.dice.filter((v) => v !== null && v <= combat).length;
    const atkOwner = _sideOwnerLabel(cfg.faction);
    _setBanner(cfg.faction, `重擲結果 [${_battle.dice.join(', ')}]（${hits} 點傷害）— 可繼續重擲或按「確認結果」`);
    renderBattleUI();
  }
}

export function getBattleSyncState() {
  if (!_battle) return null;
  return {
    ..._battle,
    acted: Array.from(_battle.acted || []),
    dice: Array.isArray(_battle.dice) ? [..._battle.dice] : []
  };
}

export function applyBattleSyncState(bs) {
  const modal = document.getElementById('battle-modal');
  if (!modal) return;
  if (!bs) {
    if (_battle) {
      _battle = null;
      modal.style.display = 'none';
    }
    return;
  }
  _battle = {
    ...bs,
    acted: new Set(Array.isArray(bs.acted) ? bs.acted : []),
    dice: Array.isArray(bs.dice) ? [...bs.dice] : []
  };
  modal.style.display = 'flex';
  renderBattleUI();
}

export function attachBattleGlobals() {
  window.openBattleUI = openBattleUI;
  window.closeBattleUI = closeBattleUI;
  window.handleBattleRetreat = handleBattleRetreat;
  window.selectBattleStriker = selectBattleStriker;
  window.rollBattleDie = rollBattleDie;
  window.rollAllBattleDice = rollAllBattleDice;
  window.selectBattleDieForReroll = selectBattleDieForReroll;
  window.useBattleStrategist = useBattleStrategist;
  window.confirmBattleDice = confirmBattleDice;
  window.applyBattleDamageTo = applyBattleDamageTo;
  window.renderBattleUI = renderBattleUI;
  window.__onBottomDieRolled = onBottomDieRolled;
  window.rerollBattleMiniDie = rerollBattleMiniDie;
  window.battleAdjustHp = battleAdjustHp;
  window.__isBattleOpen = () => !!(_battle && _battle.step !== 'done');
  window.__getBattleActiveSide = () => {
    if (!_battle || _battle.step === 'done') return null;
    if (_battle.step === 'assign_damage') {
      // The side taking damage chooses which tied max-HP unit takes it (or attacker picks if AI)
      const defFac = _battle.activeRole === 'defender' ? _battle.attackerFaction : _battle.defenderFaction;
      return _sideOwnerLabel(defFac) === '曹操方' ? 'cao' : 'anti';
    }
    const atkFac = _battle.activeRole === 'defender' ? _battle.defenderFaction : _battle.attackerFaction;
    return _sideOwnerLabel(atkFac) === '曹操方' ? 'cao' : 'anti';
  };
  window.__getBattleSyncState = getBattleSyncState;
  window.__applyBattleSyncState = applyBattleSyncState;
  window.__battleTryAIReroll = function () {
    if (!_battle || _battle.step !== 'reroll_or_confirm' || !_battle.activeStrikerId || _battle.rerollingDieIdx != null) return false;
    const _strikeKey = _battle.activeStrikerId + '|' + _battle.acted.size;
    if (!_battle._aiRerollCounts) _battle._aiRerollCounts = {};
    const _usedRerolls = _battle._aiRerollCounts[_strikeKey] || 0;
    if (_usedRerolls >= 3) return false;
    const strikerId = _battle.activeStrikerId;
    const { troopConfig, troopState } = window.__gameRef;
    const cfg = troopConfig[strikerId];
    if (!cfg) return false;
    const combat = (troopState[strikerId] && troopState[strikerId].combat) || cfg.combat;
    const strats = _getAvailableStrategists();
    if (!strats || strats.length === 0) return false;

    const mc = window.__modeConfig || { cao: 'human', anti: 'human' };
    const isSideAI = (isCao) => mc[isCao ? 'cao' : 'anti'] === 'ai';
    const strikerFaction = cfg.faction;
    const isCaoStriker = _sideOwnerLabel(strikerFaction) === '曹操方';
    const hitIdx = _battle.dice.findIndex((v) => v !== null && v <= combat);
    const missIdx = _battle.dice.findIndex((v) => v !== null && v > combat);

    // Check if the defending side (opposite of striker) still has unacted units waiting to strike
    const oppIds = _battle.activeRole === 'defender' ? _battle.attackerIds : _battle.defenderIds;
    const hasUnactedOpp = (oppIds || []).some((id) => troopState[id] && troopState[id].hp > 0 && !_battle.acted.has(id));
    const isLastTurnOfRound = (window.__gameRef && typeof window.__gameRef.stateIndex === 'number')
      ? window.__gameRef.stateIndex >= 5
      : false;

    let chosenStrat = null;
    let chosenDieIdx = -1;
    // Prefer enemy strategist (ONLY if enemy side is AI — never steal a human's strategist!):
    //  - Cancel hits before our unacted units swing (saves 1 HP + preserves extra attack die!)
    //  - On final action of the round, strategists reset anyway — spend it even on combat <= 4 hits
    if (hitIdx >= 0 && isSideAI(!isCaoStriker)) {
      const worthCancel = (combat <= 3) || (hasUnactedOpp && combat <= 4) || (isLastTurnOfRound && combat <= 4);
      if (worthCancel) {
        chosenStrat = strats.find((s) => (_sideOwnerLabel(s.faction) === '曹操方') !== isCaoStriker);
        chosenDieIdx = hitIdx;
      }
    }
    // Else own strategist ONLY if own side is AI:
    //  - Always reroll misses for combat >= 4 (66.7%+ hit chance)
    //  - On final action of the round, also reroll combat === 3 misses (50% free hit before reset!)
    if (!chosenStrat && missIdx >= 0 && isSideAI(isCaoStriker)) {
      const worthBoost = (combat >= 4) || (isLastTurnOfRound && combat >= 3);
      if (worthBoost) {
        chosenStrat = strats.find((s) => (_sideOwnerLabel(s.faction) === '曹操方') === isCaoStriker);
        chosenDieIdx = missIdx;
      }
    }
    if (!chosenStrat || chosenDieIdx < 0) return false;

    _battle._aiRerollCounts[_strikeKey] = _usedRerolls + 1;
    _battle.selectedDieIdx = chosenDieIdx;
    useBattleStrategist(chosenStrat.idx, true);
    return true;
  };
  window.__onStrategistFlippedInBattle = function (faction) {
    if (!_battle || _battle.step !== 'reroll_or_confirm') return;
    const mc = window.__modeConfig || { cao: 'human', anti: 'human' };
    const stratSide = _sideOwnerLabel(faction) === '曹操方' ? 'cao' : 'anti';
    if (mc[stratSide] === 'human') {
      _battle.humanTouchedReroll = true;
    }
  };
  window.__shouldPauseForHumanBattleReroll = function () {
    if (!_battle || _battle.step !== 'reroll_or_confirm' || !_battle.activeStrikerId) return false;
    // If the human already flipped a strategist on this roll (even their last one!),
    // NEVER auto-click 確認結果 — let the human finish clicking the dice & confirm manually.
    if (_battle.humanTouchedReroll) return true;
    const mc = window.__modeConfig || { cao: 'human', anti: 'human' };
    const strikerId = _battle.activeStrikerId;
    const { troopConfig, troopState } = window.__gameRef;
    const cfg = troopConfig[strikerId];
    if (!cfg) return false;
    const combat = (troopState[strikerId] && troopState[strikerId].combat) || cfg.combat;
    const isCaoStriker = _sideOwnerLabel(cfg.faction) === '曹操方';
    const oppSide = isCaoStriker ? 'anti' : 'cao';
    if (mc[oppSide] !== 'human') return false;
    const hasHit = _battle.dice.some((v) => v !== null && v <= combat);
    if (!hasHit) return false;
    const strats = _getAvailableStrategists();
    return strats.some((s) => (_sideOwnerLabel(s.faction) === '曹操方') !== isCaoStriker);
  };
}
