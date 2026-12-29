/**
 * js/replay.js — Step-by-Step Game Replay Engine (v2.7)
 * Reconstructs full board state, Battle UI, and 抗曹判定 UI from any .jsonl log
 * (both uploaded files and the current live session's BIGLOG.entries).
 * Controls: Start / Prev / Play-Pause / Next / End / Speed (0.5x–4x) / Scrubber / Load JSONL / Exit.
 */

const RP_FACTION_ZH = {
  caocao: '曹操',
  liubei: '劉備',
  liubiao: '劉表',
  zhangxiu: '張繡',
  zhangyang: '張揚',
  yuanshu: '袁術',
  lvbu: '呂布'
};

const RP_PROV_ZH = {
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
  'region-pei': '沛',
  available: '待命區',
  external: '外部',
  recovering: '恢復中',
  eliminated: '已陣亡'
};

const RP_SLOT_ZH = {
  'content-liancao': '聯曹',
  'content-zhongli': '中立',
  'content-fancao': '反曹',
  eliminated: '已滅亡'
};

function _rpTroopName(id) {
  const tc = (typeof troopConfig !== 'undefined' && troopConfig) || (window.__gameRef && window.__gameRef.troopConfig) || {};
  const cfg = tc[id];
  if (cfg && Array.isArray(cfg.name)) return cfg.name.join('');
  return id || '';
}

function _rpClone(obj) {
  return obj === undefined ? undefined : JSON.parse(JSON.stringify(obj));
}

function _rpParseJSONL(text) {
  const out = [];
  const lines = String(text || '').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed);
      if (obj && typeof obj === 'object' && obj.type) out.push(obj);
    } catch (_) {
      // Skip malformed line silently
    }
  }
  return out;
}

function _rpApplySnapshotToWorking(w, snap) {
  if (!snap || typeof snap !== 'object') return;
  if (snap.score !== undefined) w.score = snap.score;
  if (snap.isCaoCaoTurn !== undefined) w.isCaoCaoTurn = !!snap.isCaoCaoTurn;
  if (snap.round !== undefined) w.currentRound = snap.round;
  if (snap.stateIndex !== undefined) w.stateIndex = Math.max(0, Math.min(5, snap.stateIndex));
  if (snap.emperorFlipped !== undefined) w.emperorFlipped = !!snap.emperorFlipped;
  if (Array.isArray(snap.fallen)) w.fallenFactions = [...snap.fallen];

  if (snap.troops && typeof snap.troops === 'object') {
    for (const [id, arr] of Object.entries(snap.troops)) {
      if (!Array.isArray(arr) || arr.length < 5) continue;
      w.troopState[id] = {
        hp: arr[1],
        maxHp: arr[2],
        combat: arr[3],
        location: arr[4]
      };
    }
  }
  if (snap.diplo && typeof snap.diplo === 'object') {
    for (const [fac, arr] of Object.entries(snap.diplo)) {
      if (!Array.isArray(arr) || arr.length < 2) continue;
      w.diploPieces[fac] = { area: arr[0], flipped: !!arr[1] };
    }
  }
  if (snap.strategists && typeof snap.strategists === 'object') {
    for (const [name, info] of Object.entries(snap.strategists)) {
      if (!info || typeof info !== 'object') continue;
      const isElim = w.fallenFactions.includes(info.faction);
      w.strategists[name] = {
        faction: info.faction,
        flipped: !!info.flipped,
        location: isElim ? 'eliminated' : 'row'
      };
    }
  }
}

function _rpBuildDefaultWorking() {
  const tc = (typeof troopConfig !== 'undefined' && troopConfig) || (window.__gameRef && window.__gameRef.troopConfig) || {};
  const troopState = {};
  for (const [id, cfg] of Object.entries(tc)) {
    troopState[id] = {
      hp: cfg.maxHp,
      maxHp: cfg.maxHp,
      combat: cfg.combat,
      location: cfg.startProvince
    };
  }
  return {
    score: 7,
    isCaoCaoTurn: true,
    currentRound: 1,
    stateIndex: 0,
    emperorFlipped: false,
    fallenFactions: [],
    troopState,
    recoveryBadges: {},
    diploPieces: {
      liubei: { area: 'content-zhongli', flipped: false },
      liubiao: { area: 'content-zhongli', flipped: false },
      zhangxiu: { area: 'content-zhongli', flipped: false },
      zhangyang: { area: 'content-zhongli', flipped: false },
      yuanshu: { area: 'content-fancao', flipped: true },
      lvbu: { area: 'content-fancao', flipped: true }
    },
    strategists: {
      '郭嘉': { faction: 'caocao', flipped: false, location: 'row' },
      '荀彧': { faction: 'caocao', flipped: false, location: 'row' },
      '荀攸': { faction: 'caocao', flipped: false, location: 'row' },
      '蒯越': { faction: 'liubiao', flipped: false, location: 'row' },
      '賈詡': { faction: 'zhangxiu', flipped: false, location: 'row' },
      '陳宮': { faction: 'lvbu', flipped: false, location: 'row' }
    },
    battleUIState: null,
    kangcaoUIState: null
  };
}

function _rpSnapshotWorking(w) {
  return {
    version: 2,
    score: w.score,
    isCaoCaoTurn: w.isCaoCaoTurn,
    currentRound: w.currentRound,
    stateIndex: w.stateIndex,
    emperorFlipped: w.emperorFlipped,
    fallenFactions: [...w.fallenFactions],
    troopState: _rpClone(w.troopState),
    recoveryBadges: _rpClone(w.recoveryBadges),
    diploPieces: _rpClone(w.diploPieces),
    strategists: _rpClone(w.strategists),
    battleUIState: _rpClone(w.battleUIState),
    kangcaoUIState: _rpClone(w.kangcaoUIState),
    autoVp: false,
    autoTurn: false
  };
}

function _rpRemoveBadgeEverywhere(w, troopId) {
  for (const r of Object.keys(w.recoveryBadges)) {
    w.recoveryBadges[r] = (w.recoveryBadges[r] || []).filter((id) => id !== troopId);
    if (w.recoveryBadges[r].length === 0) delete w.recoveryBadges[r];
  }
}

function _rpEnsureBattle(w, province, origin, invaderId, atkFactionHint = null, defFactionHint = null) {
  const tc = (typeof troopConfig !== 'undefined' && troopConfig) || (window.__gameRef && window.__gameRef.troopConfig) || {};
  const existing = w.battleUIState;
  const unitFac = invaderId && tc[invaderId] ? tc[invaderId].faction : null;
  const invFac = atkFactionHint || (existing && (existing.targetProvince === province || existing.province === province) ? existing.attackerFaction : null) || unitFac;
  if (existing && (existing.targetProvince === province || existing.province === province)) {
    existing.targetProvince = province;
    existing.province = province;
    if (origin && !existing.origin) existing.origin = origin;
    if (atkFactionHint && !existing.attackerFaction) existing.attackerFaction = atkFactionHint;
    if (defFactionHint && !existing.defenderFaction) existing.defenderFaction = defFactionHint;
    if (!existing.damagedThisStrike || typeof existing.damagedThisStrike !== 'object') existing.damagedThisStrike = {};
    if (invaderId) {
      const isDef = existing.defenderIds.includes(invaderId) || (existing.defenderFaction && unitFac === existing.defenderFaction);
      if (isDef) {
        if (!existing.defenderIds.includes(invaderId)) existing.defenderIds.push(invaderId);
      } else if (!existing.attackerIds.includes(invaderId)) {
        if (!existing.attackerFaction || !unitFac || unitFac === existing.attackerFaction) {
          existing.attackerIds.push(invaderId);
        }
      }
    }
    return existing;
  }
  const defenderIds = [];
  for (const [id, st] of Object.entries(w.troopState)) {
    if (st.location === province && st.hp > 0 && tc[id] && tc[id].faction !== invFac) {
      defenderIds.push(id);
    }
  }
  const defFac = defFactionHint || (defenderIds.length && tc[defenderIds[0]] ? tc[defenderIds[0]].faction : null);
  w.battleUIState = {
    targetProvince: province,
    province,
    origin: origin || null,
    attackerFaction: invFac || null,
    defenderFaction: defFac || null,
    attackerIds: invaderId ? [invaderId] : [],
    defenderIds,
    acted: [],
    eligibleIds: [],
    activeRole: 'attacker',
    activeStrikerId: invaderId || null,
    dice: [],
    selectedDieIdx: null,
    remainingDamage: 0,
    rolledHits: 0,
    damagedThisStrike: {},
    hasRolledAnyDie: false,
    needsAutoRetreat: false,
    step: 'roll',
    banner: `⚔ 回放戰鬥：${RP_PROV_ZH[province] || province}`
  };
  return w.battleUIState;
}

function _rpFormatEventLabel(ev, w) {
  const f = (id) => RP_FACTION_ZH[id] || id || '';
  const p = (id) => RP_PROV_ZH[id] || id || '';
  const sl = (id) => RP_SLOT_ZH[id] || id || '';
  switch (ev.type) {
    case 'game_start': return '🎮 對局開始';
    case 'game_over': return `🏁 遊戲結束（曹操資源 ${ev.score ?? w.score}，${ev.caoWins ? '曹操勝' : '反曹勝'}）`;
    case 'round_advance': return `⏭ 回合推進：R${ev.fromRound} T${ev.fromIdx} → R${ev.toRound} T${ev.toIdx}${ev.auto ? '（自動）' : ''}`;
    case 'vp_change': return `📊 資源變化：${ev.from} → ${ev.to}`;
    case 'kangcao_roll': return `🎲 抗曹擲骰：${(ev.dice || []).join(' + ')} = ${ev.sum ?? ((ev.dice?.[0] || 0) + (ev.dice?.[1] || 0))}`;
    case 'kangcao_strategist_reroll': return `🔄 抗曹改判：${ev.name || ''} 重擲`;
    case 'kangcao_commit':
      if (ev.isTroop) {
        return ev.action === 'heal'
          ? `🛡 抗曹徵召（回血）：${_rpTroopName(ev.troopId)}`
          : `🛡 抗曹徵召（部署）：${_rpTroopName(ev.troopId)} → ${p(ev.provinceId)}`;
      }
      return `🛡 抗曹判定：${f(ev.faction)} ${sl(ev.srcContent)} 下移`;
    case 'diplo_move': return `🤝 外交調整：${f(ev.faction)} ${sl(ev.from)} → ${sl(ev.to)}`;
    case 'piece_move': return `♟ 棋子移動：${f(ev.faction)} ${sl(ev.srcContent)} → ${sl(ev.destContent)}`;
    case 'battle_start': return `⚔ 戰鬥開始：${f(ev.invaderFaction)}（${(ev.invaderIds || []).map(_rpTroopName).join('、')}）進攻 ${p(ev.province)}`;
    case 'battle_strike': return `💥 擲骰攻擊：${_rpTroopName(ev.strikerId)} [${(ev.dice || ev.all || []).join(',')}] 命中 ${ev.hits ?? 0}`;
    case 'battle_reroll': return `🔄 ${ev.strategist || '軍師'} 重擲 ${_rpTroopName(ev.strikerId)}：${ev.oldVal} → ${ev.newVal}（命中 ${ev.hits ?? 0}）`;
    case 'battle_retreat': return `🏃 撤退：${(ev.troopIds || []).map(_rpTroopName).join('、')} → ${p(ev.to)}`;
    case 'battle_end': return `✅ 戰鬥結束：${p(ev.province)}`;
    case 'troop_move': return `🚩 部隊移動：${_rpTroopName(ev.troopId)} ${p(ev.from)} → ${p(ev.to)}`;
    case 'troop_hp_change': return `${ev.delta > 0 ? '💚' : '💔'} ${_rpTroopName(ev.troopId)} 兵力 ${ev.hpBefore} → ${ev.hpAfter}（${p(ev.loc)}）`;
    case 'troop_recovery_start': return `⏳ ${_rpTroopName(ev.troopId)} 陣亡，排至第 ${ev.recoversRound} 回合恢復`;
    case 'troop_to_pool': return `↩ ${_rpTroopName(ev.troopId)} 返回待命區`;
    case 'strategist_flip': return `📜 軍師${ev.nowFlipped ? '翻面' : '翻回'}：${ev.name || ''}`;
    case 'emperor_flip': return `👑 獻帝${ev.nowFlipped ? '已使用' : '重置'}`;
    case 'faction_eliminated': return `☠ 勢力滅亡：${f(ev.faction)}（觸發即時抗曹判定）`;
    case 'ai_decision': return `🤖 AI 決策（${ev.side === 'cao' ? '曹操' : '反曹'}）：${ev.action || ''}`;
    case 'ai_pass': return `🤖 AI 跳過（${ev.side === 'cao' ? '曹操' : '反曹'}）`;
    case 'dice_roll': return `🎲 擲骰：${(ev.dice || []).join(' + ')}`;
    default: return `• ${ev.type}`;
  }
}

export function buildReplayFrames(events) {
  const w = _rpBuildDefaultWorking();
  const frames = [];
  let pendingElimKC = null;

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    const tp = ev.type;

    if (tp === 'game_start' && ev.snapshot) {
      _rpApplySnapshotToWorking(w, ev.snapshot);
      w.battleUIState = null;
      w.kangcaoUIState = null;
    } else if (tp === 'game_reset') {
      Object.assign(w, _rpBuildDefaultWorking());
      pendingElimKC = null;
    } else if (tp === 'game_over') {
      if (ev.snapshot) _rpApplySnapshotToWorking(w, ev.snapshot);
      else if (ev.score !== undefined) w.score = ev.score;
      w.battleUIState = null;
      w.kangcaoUIState = null;
    } else if (tp === 'vp_change') {
      if (ev.to !== undefined) w.score = ev.to;
    } else if (tp === 'round_advance') {
      // Close transient modals on turn advance unless a KangCao is actively queued
      w.battleUIState = null;
      if (ev.fromRound !== ev.toRound) {
        // New round: recover troops assigned to toRound, refresh strategists & non-fancao diplo flips
        const rStr = String(ev.toRound);
        const recIds = w.recoveryBadges[rStr] || [];
        for (const id of recIds) {
          if (w.troopState[id] && !w.fallenFactions.includes((typeof troopConfig !== 'undefined' && troopConfig[id]?.faction) || '')) {
            w.troopState[id].location = 'available';
            w.troopState[id].hp = 1;
          }
        }
        delete w.recoveryBadges[rStr];
        for (const name of Object.keys(w.strategists)) {
          if (w.strategists[name].location !== 'eliminated') w.strategists[name].flipped = false;
        }
        w.emperorFlipped = false;
        for (const fac of Object.keys(w.diploPieces)) {
          if (w.diploPieces[fac].area === 'content-zhongli' || w.diploPieces[fac].area === 'content-liancao') {
            w.diploPieces[fac].flipped = false;
          }
        }
      }
      w.currentRound = ev.toRound ?? w.currentRound;
      w.stateIndex = Math.max(0, Math.min(5, ev.toIdx ?? w.stateIndex));
      w.isCaoCaoTurn = w.score >= 7 ? (w.stateIndex % 2 === 0) : (w.stateIndex % 2 === 1);
      // Close KangCao modal after its turn settles
      if (w.kangcaoUIState && w.kangcaoUIState.step === 'resolve') w.kangcaoUIState = null;
    } else if (tp === 'kangcao_roll') {
      const dice = Array.isArray(ev.dice) ? ev.dice.slice(0, 2) : [1, 1];
      w.battleUIState = null;
      w.kangcaoUIState = {
        reason: pendingElimKC ? 'elimination' : 'round',
        eliminatedFaction: pendingElimKC || null,
        step: 'ask_cao',
        dice,
        hasRolled: true,
        rolling: false,
        pendingRecruitFaction: null,
        message: `🎲 抗曹擲骰：${dice[0]} + ${dice[1]} = ${dice[0] + dice[1]}`
      };
    } else if (tp === 'kangcao_strategist_reroll') {
      if (ev.name && w.strategists[ev.name]) w.strategists[ev.name].flipped = true;
      w.kangcaoUIState = {
        reason: pendingElimKC ? 'elimination' : 'round',
        eliminatedFaction: pendingElimKC || null,
        step: 'ask_cao',
        dice: Array.isArray(ev.prevDice) ? ev.prevDice.slice(0, 2) : (w.kangcaoUIState?.dice || [1, 1]),
        hasRolled: true,
        rolling: false,
        pendingRecruitFaction: null,
        message: `🔄 ${ev.name || '軍師'} 使用抗曹改判`
      };
    } else if (tp === 'kangcao_commit') {
      const reason = pendingElimKC ? 'elimination' : 'round';
      const elimFac = pendingElimKC;
      if (!ev.isTroop && ev.faction && w.diploPieces[ev.faction]) {
        const cur = ev.srcContent || w.diploPieces[ev.faction].area;
        const nextArea = cur === 'content-liancao' ? 'content-zhongli' : (cur === 'content-zhongli' ? 'content-fancao' : cur);
        w.diploPieces[ev.faction] = { area: nextArea, flipped: true };
      } else if (ev.isTroop && ev.troopId && w.troopState[ev.troopId]) {
        if (ev.action === 'deploy' && ev.provinceId) {
          w.troopState[ev.troopId].location = ev.provinceId;
        } else if (ev.action === 'heal') {
          w.troopState[ev.troopId].hp = Math.min(w.troopState[ev.troopId].maxHp, w.troopState[ev.troopId].hp + 1);
        }
      }
      w.battleUIState = null;
      w.kangcaoUIState = {
        reason,
        eliminatedFaction: elimFac,
        step: 'resolve',
        dice: w.kangcaoUIState?.dice || [1, 1],
        hasRolled: true,
        rolling: false,
        pendingRecruitFaction: ev.isTroop ? ev.faction : null,
        message: _rpFormatEventLabel(ev, w)
      };
      pendingElimKC = null;
    } else if (tp === 'diplo_move') {
      if (ev.faction && ev.to) {
        w.diploPieces[ev.faction] = { area: ev.to, flipped: true };
      }
      w.kangcaoUIState = null;
    } else if (tp === 'piece_move') {
      if (ev.faction && ev.destContent) {
        w.diploPieces[ev.faction] = { area: ev.destContent, flipped: true };
      }
      w.kangcaoUIState = null;
    } else if (tp === 'troop_move') {
      if (ev.troopId && w.troopState[ev.troopId]) {
        w.troopState[ev.troopId].location = ev.to;
        _rpRemoveBadgeEverywhere(w, ev.troopId);
      }
      if (!w.battleUIState) w.kangcaoUIState = null;
    } else if (tp === 'troop_to_pool') {
      if (ev.troopId && w.troopState[ev.troopId]) {
        w.troopState[ev.troopId].location = 'available';
        _rpRemoveBadgeEverywhere(w, ev.troopId);
      }
    } else if (tp === 'troop_hp_change') {
      if (ev.troopId && w.troopState[ev.troopId]) {
        if (ev.hpAfter !== undefined) w.troopState[ev.troopId].hp = ev.hpAfter;
        else if (ev.delta !== undefined) w.troopState[ev.troopId].hp = Math.max(0, w.troopState[ev.troopId].hp + ev.delta);
        if (ev.loc) w.troopState[ev.troopId].location = ev.loc;
      }
      if (w.battleUIState) {
        w.battleUIState.banner = _rpFormatEventLabel(ev, w);
        w.battleUIState.step = 'reroll_or_confirm';
      } else {
        w.kangcaoUIState = null;
      }
    } else if (tp === 'troop_recovery_start') {
      if (ev.troopId && w.troopState[ev.troopId]) {
        w.troopState[ev.troopId].hp = 0;
        w.troopState[ev.troopId].location = 'recovering';
        _rpRemoveBadgeEverywhere(w, ev.troopId);
        const rr = String(ev.recoversRound || ((w.currentRound - 1 + 2) % 6) + 1);
        if (!w.recoveryBadges[rr]) w.recoveryBadges[rr] = [];
        w.recoveryBadges[rr].push(ev.troopId);
      }
      if (w.battleUIState) {
        w.battleUIState.banner = _rpFormatEventLabel(ev, w);
      }
    } else if (tp === 'faction_eliminated') {
      const fac = ev.faction;
      if (fac && !w.fallenFactions.includes(fac)) w.fallenFactions.push(fac);
      if (fac) {
        w.diploPieces[fac] = { area: 'eliminated', flipped: true };
        for (const name of Object.keys(w.strategists)) {
          if (w.strategists[name].faction === fac) w.strategists[name].location = 'eliminated';
        }
        for (const [tid, st] of Object.entries(w.troopState)) {
          const tc = (typeof troopConfig !== 'undefined' && troopConfig) || {};
          if (tc[tid] && tc[tid].faction === fac) {
            st.hp = 0;
            st.location = 'eliminated';
            _rpRemoveBadgeEverywhere(w, tid);
          }
        }
        pendingElimKC = fac;
      }
    } else if (tp === 'strategist_flip') {
      if (ev.name && w.strategists[ev.name]) w.strategists[ev.name].flipped = !!ev.nowFlipped;
      if (w.battleUIState) {
        w.battleUIState.banner = `📜 ${ev.name || ''}${ev.nowFlipped ? ' 翻面準備改判' : ' 翻回'}`;
      }
    } else if (tp === 'emperor_flip') {
      w.emperorFlipped = !!ev.nowFlipped;
    } else if (tp === 'battle_start') {
      w.kangcaoUIState = null;
      const invIds = Array.isArray(ev.invaderIds) ? ev.invaderIds.filter(Boolean) : [];
      let bs = _rpEnsureBattle(w, ev.province, ev.origin, invIds[0] || null, ev.invaderFaction || null, ev.defenderFaction || null);
      for (const invId of invIds) {
        bs = _rpEnsureBattle(w, ev.province, ev.origin, invId, ev.invaderFaction || null, ev.defenderFaction || null);
        if (w.troopState[invId]) w.troopState[invId].location = ev.province;
      }
      bs.banner = _rpFormatEventLabel(ev, w);
      bs.step = 'roll';
    } else if (tp === 'battle_strike') {
      const bs = _rpEnsureBattle(w, w.battleUIState?.targetProvince || w.battleUIState?.province || ev.province || 'region-qiao', w.battleUIState?.origin, ev.strikerId);
      bs.activeStrikerId = ev.strikerId || bs.activeStrikerId;
      if (ev.strikerId && bs.defenderIds.includes(ev.strikerId)) bs.activeRole = 'defender';
      else if (ev.strikerId && bs.attackerIds.includes(ev.strikerId)) bs.activeRole = 'attacker';
      bs.dice = Array.isArray(ev.dice) ? [...ev.dice] : (Array.isArray(ev.all) ? [...ev.all] : []);
      bs.rolledHits = ev.hits ?? 0;
      bs.hasRolledAnyDie = true;
      bs.step = 'reroll_or_confirm';
      bs.banner = _rpFormatEventLabel(ev, w);
    } else if (tp === 'battle_reroll') {
      const bs = _rpEnsureBattle(w, w.battleUIState?.targetProvince || w.battleUIState?.province || 'region-qiao', w.battleUIState?.origin, ev.strikerId);
      bs.activeStrikerId = ev.strikerId || bs.activeStrikerId;
      if (ev.strikerId && bs.defenderIds.includes(ev.strikerId)) bs.activeRole = 'defender';
      else if (ev.strikerId && bs.attackerIds.includes(ev.strikerId)) bs.activeRole = 'attacker';
      bs.dice = Array.isArray(ev.all) ? [...ev.all] : bs.dice;
      bs.selectedDieIdx = typeof ev.slotIdx === 'number' ? ev.slotIdx : null;
      bs.rolledHits = ev.hits ?? bs.rolledHits;
      bs.hasRolledAnyDie = true;
      bs.step = 'reroll_or_confirm';
      bs.banner = _rpFormatEventLabel(ev, w);
    } else if (tp === 'battle_retreat') {
      if (Array.isArray(ev.troopIds) && ev.to) {
        for (const tid of ev.troopIds) {
          if (w.troopState[tid]) w.troopState[tid].location = ev.to;
        }
      }
      w.battleUIState = null;
      if (pendingElimKC) {
        w.kangcaoUIState = {
          reason: 'elimination',
          eliminatedFaction: pendingElimKC,
          step: 'roll',
          dice: [1, 1],
          hasRolled: false,
          rolling: false,
          pendingRecruitFaction: null,
          message: `${RP_FACTION_ZH[pendingElimKC] || pendingElimKC}已滅亡 — 立即進行抗曹判定`
        };
      }
    } else if (tp === 'battle_end') {
      w.battleUIState = null;
      if (pendingElimKC) {
        w.kangcaoUIState = {
          reason: 'elimination',
          eliminatedFaction: pendingElimKC,
          step: 'roll',
          dice: [1, 1],
          hasRolled: false,
          rolling: false,
          pendingRecruitFaction: null,
          message: `${RP_FACTION_ZH[pendingElimKC] || pendingElimKC}已滅亡 — 立即進行抗曹判定`
        };
      }
    }

    frames.push({
      index: i,
      type: tp,
      round: w.currentRound,
      turn: w.stateIndex,
      vp: w.score,
      label: _rpFormatEventLabel(ev, w),
      state: _rpSnapshotWorking(w)
    });
  }
  return frames;
}

let _rpActive = false;
let _rpFrames = [];
let _rpIdx = 0;
let _rpPlaying = false;
let _rpSpeed = 1;
let _rpTimer = null;
let _rpSavedLiveState = null;

function _rpEnsureBarDOM() {
  let bar = document.getElementById('replay-bar');
  if (bar) return bar;
  bar = document.createElement('div');
  bar.id = 'replay-bar';
  bar.className = 'replay-bar';
  bar.style.display = 'none';
  bar.innerHTML = `
    <div class="rp-top-row">
      <span class="rp-badge">🎬 回放模式</span>
      <span class="rp-meta" id="rp-meta">R1 T0 ｜ 資源 7</span>
      <span class="rp-label" id="rp-label">準備就緒</span>
      <button class="rp-btn rp-exit" onclick="exitReplay()" title="離開回放並還原現場">✕ 離開</button>
    </div>
    <div class="rp-ctrl-row">
      <button class="rp-btn" onclick="replayFirst()" title="跳到開頭">⏮</button>
      <button class="rp-btn" onclick="replayPrev()" title="上一步">⏪</button>
      <button class="rp-btn rp-play" id="rp-play-btn" onclick="replayTogglePlay()" title="播放／暫停">▶ 播放</button>
      <button class="rp-btn" onclick="replayNext()" title="下一步">⏩</button>
      <button class="rp-btn" onclick="replayLast()" title="跳到結尾">⏭</button>
      <select class="rp-speed" id="rp-speed" onchange="replaySetSpeed(this.value)" title="播放速度">
        <option value="0.5">0.5x</option>
        <option value="1" selected>1x</option>
        <option value="2">2x</option>
        <option value="4">4x</option>
      </select>
      <input type="range" class="rp-scrubber" id="rp-scrubber" min="0" max="0" value="0" oninput="replayGoTo(Number(this.value))">
      <span class="rp-counter" id="rp-counter">0 / 0</span>
      <label class="rp-btn rp-upload" title="載入 .jsonl 回放檔">
        📂 載入
        <input type="file" id="rp-file-input" accept=".jsonl,.json,.txt" style="display:none" onchange="handleReplayFileInput(this)">
      </label>
    </div>
  `;
  document.body.appendChild(bar);
  return bar;
}

function _rpRenderBar() {
  const bar = _rpEnsureBarDOM();
  bar.style.display = _rpActive ? 'flex' : 'none';
  if (!_rpActive) return;
  const total = _rpFrames.length;
  const frame = _rpFrames[_rpIdx];
  const metaEl = document.getElementById('rp-meta');
  const labelEl = document.getElementById('rp-label');
  const scrubEl = document.getElementById('rp-scrubber');
  const cntEl = document.getElementById('rp-counter');
  const playEl = document.getElementById('rp-play-btn');
  if (metaEl && frame) metaEl.textContent = `R${frame.round} T${frame.turn} ｜ 資源 ${frame.vp}`;
  if (labelEl && frame) labelEl.textContent = frame.label;
  if (scrubEl) {
    scrubEl.max = String(Math.max(0, total - 1));
    scrubEl.value = String(_rpIdx);
  }
  if (cntEl) cntEl.textContent = `${total ? _rpIdx + 1 : 0} / ${total}`;
  if (playEl) playEl.textContent = _rpPlaying ? '⏸ 暫停' : '▶ 播放';
}

function _rpApplyFrame(idx) {
  if (!_rpFrames.length) return;
  _rpIdx = Math.max(0, Math.min(_rpFrames.length - 1, idx));
  const frame = _rpFrames[_rpIdx];
  if (typeof window.cancelAutoAdvance === 'function') window.cancelAutoAdvance();
  if (typeof applyGameState === 'function') {
    applyGameState(frame.state);
  }
  _rpRenderBar();
}

function _rpStopTimer() {
  if (_rpTimer) {
    clearInterval(_rpTimer);
    _rpTimer = null;
  }
  _rpPlaying = false;
  _rpRenderBar();
}

function _rpStartTimer() {
  _rpStopTimer();
  _rpPlaying = true;
  const intervalMs = Math.max(150, Math.round(900 / _rpSpeed));
  _rpTimer = setInterval(() => {
    if (!_rpActive) { _rpStopTimer(); return; }
    if (_rpIdx >= _rpFrames.length - 1) {
      _rpStopTimer();
      return;
    }
    _rpApplyFrame(_rpIdx + 1);
  }, intervalMs);
  _rpRenderBar();
}

export function startReplayFromEvents(events, title = '') {
  const frames = buildReplayFrames(events || []);
  if (frames.length === 0) {
    if (typeof window.showToast === 'function') window.showToast('日誌內沒有可回放的事件');
    return false;
  }
  if (!_rpActive) {
    try {
      if (typeof collectGameState === 'function') _rpSavedLiveState = collectGameState();
    } catch (_) {
      _rpSavedLiveState = null;
    }
  }
  _rpStopTimer();
  if (typeof window.closeModal === 'function') {
    window.closeModal('save-modal');
    window.closeModal('load-modal');
  }
  _rpActive = true;
  window.__isReplaying = true;
  _rpFrames = frames;
  _rpIdx = 0;
  _rpEnsureBarDOM();
  _rpApplyFrame(0);
  if (typeof window.showToast === 'function') {
    window.showToast(`已載入回放${title ? '：' + title : ''}（共 ${frames.length} 步）`);
  }
  return true;
}

export function startReplayFromJSONL(text, title = '') {
  const events = _rpParseJSONL(text);
  return startReplayFromEvents(events, title);
}

export function startReplayCurrentGame() {
  const entries = (typeof BIGLOG !== 'undefined' && Array.isArray(BIGLOG.entries)) ? BIGLOG.entries : [];
  if (!entries.length) {
    if (typeof window.showToast === 'function') window.showToast('目前本局尚無日誌記錄，請先載入 .jsonl 檔案');
    return false;
  }
  return startReplayFromEvents(entries, '本局');
}

export function exitReplay() {
  _rpStopTimer();
  _rpActive = false;
  window.__isReplaying = false;
  const bar = document.getElementById('replay-bar');
  if (bar) bar.style.display = 'none';
  if (typeof window.closeBattleUI === 'function') window.closeBattleUI({ skipAutoAdvance: true, skipAutoRetreat: true });
  if (typeof window.__closeKangCaoUI === 'function') window.__closeKangCaoUI(true);
  if (_rpSavedLiveState && typeof applyGameState === 'function') {
    try { applyGameState(_rpSavedLiveState); } catch (e) { console.warn('[replay] restore failed:', e); }
    _rpSavedLiveState = null;
  }
  if (typeof window.showToast === 'function') window.showToast('已離開回放模式');
}

export function replayFirst() { _rpStopTimer(); _rpApplyFrame(0); }
export function replayPrev() { _rpStopTimer(); _rpApplyFrame(_rpIdx - 1); }
export function replayNext() { _rpStopTimer(); _rpApplyFrame(_rpIdx + 1); }
export function replayLast() { _rpStopTimer(); _rpApplyFrame(_rpFrames.length - 1); }
export function replayGoTo(idx) { _rpStopTimer(); _rpApplyFrame(idx); }
export function replayTogglePlay() {
  if (!_rpActive) return;
  if (_rpPlaying) {
    _rpStopTimer();
  } else {
    if (_rpIdx >= _rpFrames.length - 1) _rpApplyFrame(0);
    _rpStartTimer();
  }
}
export function replaySetSpeed(val) {
  const n = Number(val);
  _rpSpeed = Number.isFinite(n) && n > 0 ? n : 1;
  if (_rpPlaying) _rpStartTimer();
}

export function handleReplayFileInput(inputEl) {
  const file = inputEl && inputEl.files && inputEl.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    startReplayFromJSONL(String(reader.result || ''), file.name);
  };
  reader.readAsText(file, 'utf-8');
  inputEl.value = '';
}

export function attachReplayGlobals() {
  window.startReplayFromEvents = startReplayFromEvents;
  window.startReplayFromJSONL = startReplayFromJSONL;
  window.startReplayCurrentGame = startReplayCurrentGame;
  window.exitReplay = exitReplay;
  window.replayFirst = replayFirst;
  window.replayPrev = replayPrev;
  window.replayNext = replayNext;
  window.replayLast = replayLast;
  window.replayGoTo = replayGoTo;
  window.replayTogglePlay = replayTogglePlay;
  window.replaySetSpeed = replaySetSpeed;
  window.handleReplayFileInput = handleReplayFileInput;
  window.__buildReplayFrames = buildReplayFrames;
  window.__getReplayState = () => ({ active: _rpActive, index: _rpIdx, total: _rpFrames.length, playing: _rpPlaying, speed: _rpSpeed, label: _rpFrames[_rpIdx]?.label || '' });
}
