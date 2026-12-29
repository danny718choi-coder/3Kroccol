/**
 * js/ai.js — Multi-Ply Strategic Lookahead AI Engine (推演引擎) for 曹魏開國 (v2.4)
 *
 * Zero DOM dependency in core functions — safe to import & unit-test directly in Node.js.
 *
 * Design philosophy (high-level strategy game play):
 *  1. Predict opponent's strongest threats (拉攏 key factions, snatch 2-VP cities, eliminate weak factions).
 *  2. Evaluate battles via Monte Carlo simulation using EXACT Rules 10.2.3.1 & 10.2.3.2.
 *  3. Iterative-deepening Alpha-Beta Minimax with beam pruning within a configurable time budget.
 *  4. Score exact game thresholds: VP >= 6 (triggers 抗曹判定) and VP >= 7 (先手/後手 next round).
 */

import {
  PROVINCE_RESOURCES,
  PROVINCE_ADJ,
  troopConfig
} from './data.js';

const DIPLO_VALUE = {
  liancao: 1,
  zhongli: 0,
  fancao: -1,
  eliminated: 0
};

function _cloneTroopState(troopState) {
  const out = {};
  for (const id in troopState) {
    const s = troopState[id];
    out[id] = { location: s.location, hp: s.hp, maxHp: s.maxHp, combat: s.combat };
  }
  return out;
}

function _cloneSimState(st) {
  return {
    round: st.round,
    caoTurn: st.caoTurn,
    troopState: _cloneTroopState(st.troopState),
    diplo: { ...st.diplo }, // faction -> { col: 'liancao'|'zhongli'|'fancao'|'eliminated', flipped: bool }
    fallen: new Set(st.fallen),
    strategists: { ...(st.strategists || {}) }, // faction -> unused count
    emperorReady: !!st.emperorReady
  };
}

function _factionSide(faction, diplo) {
  if (faction === 'caocao') return 'cao';
  const d = diplo[faction];
  if (d && d.col === 'liancao') return 'cao';
  if (d && d.col === 'fancao') return 'anti';
  return 'neutral';
}

function _provinceController(provId, troopState, diplo) {
  const factions = new Set();
  for (const id in troopState) {
    const s = troopState[id];
    if (s.location === provId && s.hp > 0) {
      factions.add(troopConfig[id].faction);
    }
  }
  if (factions.size === 0) return null;
  let hasCao = false, hasAnti = false, hasNeutral = false;
  for (const f of factions) {
    const s = _factionSide(f, diplo);
    if (s === 'cao') hasCao = true;
    else if (s === 'anti') hasAnti = true;
    else hasNeutral = true;
  }
  if (hasCao && !hasAnti && !hasNeutral) return 'cao';
  if (hasAnti && !hasCao && !hasNeutral) return 'anti';
  if (hasNeutral && !hasCao && !hasAnti) return 'neutral';
  return 'contested';
}

export function computeCaoVP(simState) {
  let vp = 0;
  for (const [provId, val] of Object.entries(PROVINCE_RESOURCES)) {
    if (val <= 0) continue;
    let hasCao = false, hasNonCao = false;
    for (const id in simState.troopState) {
      const s = simState.troopState[id];
      if (!s || s.location !== provId || s.hp <= 0) continue;
      if (troopConfig[id].faction === 'caocao') hasCao = true;
      else hasNonCao = true;
    }
    if (hasCao && !hasNonCao) vp += val;
  }
  return vp;
}

/**
 * Fast exact Monte Carlo battle simulator following:
 *  - Rule 10.2.3.1: Cavalry phase completely before Infantry phase; defender first, then alternating.
 *  - Rule 10.2.3.2: Roll current HP dice; hits <= combat; damage mandatory to highest current HP unit.
 */
export function simulateBattleEV(atkIds, defIds, cfgMap = troopConfig, stateMap = {}, trials = 160, stratOpts = {}) {
  const safeTrials = Math.max(20, Math.min(800, trials));
  const initAtkStrats = Math.max(0, stratOpts.atkStrats || 0);
  const initDefStrats = Math.max(0, stratOpts.defStrats || 0);
  const atkStartHp = atkIds.reduce((sum, id) => sum + (stateMap[id]?.hp || 0), 0);
  const defStartHp = defIds.reduce((sum, id) => sum + (stateMap[id]?.hp || 0), 0);
  if (atkStartHp <= 0) {
    return {
      atkWinRate: 0, defWinRate: 1, drawRate: 0,
      expectedAtkHpLost: 0, expectedDefHpLost: 0,
      expectedAtkWiped: 0, expectedDefWiped: 0,
      probDefDmg2Plus: 0, probDefCrippledNotKilled: 0,
      evScore: -100
    };
  }
  if (defStartHp <= 0) {
    return {
      atkWinRate: 1, defWinRate: 0, drawRate: 0,
      expectedAtkHpLost: 0, expectedDefHpLost: 0,
      expectedAtkWiped: 0, expectedDefWiped: 0,
      probDefDmg2Plus: 0, probDefCrippledNotKilled: 0,
      evScore: 100
    };
  }

  let atkWins = 0, defWins = 0, draws = 0;
  let defDmg2PlusCount = 0, defCrippledNotKilledCount = 0;
  let totAtkLost = 0, totDefLost = 0, totAtkWiped = 0, totDefWiped = 0;

  for (let t = 0; t < safeTrials; t++) {
    const hp = {};
    for (const id of atkIds) hp[id] = stateMap[id]?.hp || 0;
    for (const id of defIds) hp[id] = stateMap[id]?.hp || 0;
    const acted = new Set();
    let atkStrats = initAtkStrats;
    let defStrats = initDefStrats;

    const applyDamage = (targets, dmg) => {
      for (let d = 0; d < dmg; d++) {
        const living = targets.filter((id) => hp[id] > 0);
        if (living.length === 0) break;
        let maxHp = -1;
        for (const id of living) if (hp[id] > maxHp) maxHp = hp[id];
        const top = living.filter((id) => hp[id] === maxHp);
        // Prefer already-acted or lower-combat units among tied max HP
        top.sort((a, b) => {
          const actDiff = (acted.has(b) ? 1 : 0) - (acted.has(a) ? 1 : 0);
          if (actDiff !== 0) return actDiff;
          return (stateMap[a]?.combat || cfgMap[a].combat) - (stateMap[b]?.combat || cfgMap[b].combat);
        });
        hp[top[0]]--;
      }
    };

    const strike = (strikerId, enemyIds, strikerIsAtk) => {
      acted.add(strikerId);
      const dice = hp[strikerId];
      const combat = stateMap[strikerId]?.combat || cfgMap[strikerId].combat;
      const rolls = [];
      for (let i = 0; i < dice; i++) rolls.push(Math.floor(Math.random() * 6) + 1);

      // Rule 11 strategist rerolls:
      // - Defender spends strategist to reroll opponent hits (punishes low-combat 2-combat troops hard!)
      // - Attacker spends strategist to reroll own misses (amplifies high-combat 4-5 combat troops!)
      let oppStrats = strikerIsAtk ? defStrats : atkStrats;
      let ownStrats = strikerIsAtk ? atkStrats : defStrats;
      for (let i = 0; i < rolls.length; i++) {
        if (rolls[i] <= combat && oppStrats > 0 && combat <= 3) {
          rolls[i] = Math.floor(Math.random() * 6) + 1;
          oppStrats--;
        } else if (rolls[i] > combat && ownStrats > 0 && combat >= 4) {
          rolls[i] = Math.floor(Math.random() * 6) + 1;
          ownStrats--;
        }
      }
      if (strikerIsAtk) { atkStrats = ownStrats; defStrats = oppStrats; }
      else { defStrats = ownStrats; atkStrats = oppStrats; }

      const hits = rolls.filter((r) => r <= combat).length;
      if (hits > 0) applyDamage(enemyIds, hits);
    };

    for (const phase of ['cavalry', 'infantry']) {
      let lastRole = null;
      while (true) {
        const defAvail = defIds.filter((id) => hp[id] > 0 && !acted.has(id) && (!!cfgMap[id].cavalry === (phase === 'cavalry')));
        const atkAvail = atkIds.filter((id) => hp[id] > 0 && !acted.has(id) && (!!cfgMap[id].cavalry === (phase === 'cavalry')));
        if (defAvail.length === 0 && atkAvail.length === 0) break;

        let role = lastRole === 'defender' ? 'attacker' : 'defender';
        let pool = role === 'defender' ? defAvail : atkAvail;
        if (pool.length === 0) {
          role = role === 'defender' ? 'attacker' : 'defender';
          pool = role === 'defender' ? defAvail : atkAvail;
        }
        // Strongest striker attacks first so enemy takes damage before replying
        pool.sort((a, b) => (hp[b] * (stateMap[b]?.combat || cfgMap[b].combat)) - (hp[a] * (stateMap[a]?.combat || cfgMap[a].combat)));
        strike(pool[0], role === 'defender' ? atkIds : defIds, role === 'attacker');
        lastRole = role;
      }
    }

    const atkEnd = atkIds.reduce((s, id) => s + hp[id], 0);
    const defEnd = defIds.reduce((s, id) => s + hp[id], 0);
    const atkLost = atkStartHp - atkEnd;
    const defLost = defStartHp - defEnd;
    totAtkLost += atkLost;
    totDefLost += defLost;
    totAtkWiped += atkIds.filter((id) => hp[id] === 0).length;
    totDefWiped += defIds.filter((id) => hp[id] === 0).length;

    if (defLost >= 2) defDmg2PlusCount++;
    if (defEnd > 0 && defLost >= 2) defCrippledNotKilledCount++;

    if (defEnd === 0 && atkEnd > 0) atkWins++;
    else if (atkEnd === 0 && defEnd > 0) defWins++;
    else draws++;
  }

  const atkWinRate = atkWins / safeTrials;
  const defWinRate = defWins / safeTrials;
  const drawRate = draws / safeTrials;
  const expectedAtkHpLost = totAtkLost / safeTrials;
  const expectedDefHpLost = totDefLost / safeTrials;
  const expectedAtkWiped = totAtkWiped / safeTrials;
  const expectedDefWiped = totDefWiped / safeTrials;
  const probDefDmg2Plus = defDmg2PlusCount / safeTrials;
  const probDefCrippledNotKilled = defCrippledNotKilledCount / safeTrials;

  // Goal-aware EV: values attrition / tempo disruption (e.g. >= 2 dmg forcing heal!)
  // and safe crippling raids, NOT just binary wipeout wins.
  const evScore =
    (atkWinRate * 18) -
    (defWinRate * 24) +
    (expectedDefHpLost * 10) -
    (expectedAtkHpLost * 10.5) +
    (probDefDmg2Plus * 16) +
    (probDefCrippledNotKilled * 8) +
    (expectedDefWiped * 8) -
    (expectedAtkWiped * 11);

  return {
    atkWinRate,
    defWinRate,
    drawRate,
    expectedAtkHpLost,
    expectedDefHpLost,
    expectedAtkWiped,
    expectedDefWiped,
    probDefDmg2Plus,
    probDefCrippledNotKilled,
    evScore
  };
}

/**
 * Strategic board evaluation from Cao Cao's perspective (+ = better for Cao, - = better for Anti-Cao).
 */
function _caoControlsYingchuan(troopState) {
  let hasCao = false;
  let hasNonCao = false;
  for (const id in troopState) {
    const s = troopState[id];
    const cfg = troopConfig[id];
    if (!cfg || !s || s.hp <= 0 || s.location !== 'region-yingchuan') continue;
    if (cfg.faction === 'caocao') hasCao = true;
    else hasNonCao = true;
  }
  return hasCao && !hasNonCao;
}

export function evaluateBoardState(simState) {
  const curRound = simState.round || 1;
  const roundWeight = curRound === 6 ? 3.2 : (1 + Math.max(0, curRound - 1) * 0.25);
  const vp = computeCaoVP(simState);
  let score = 0;

  // 1. VP / Resource control (heavily weighted toward round 6)
  score += vp * 18 * roundWeight;
  // Critical rule thresholds: >= 6 triggers 抗曹判定, >= 7 grants 先手 next round!
  const neutralRemaining = Object.values(simState.diplo || {}).filter((d) => d && d.col === 'zhongli').length;
  if (vp >= 7) score += curRound === 6 ? 85 : 34;
  else if (vp >= 6 && curRound < 6 && neutralRemaining > 0) score -= 12; // Triggers 抗曹判定 risk without gaining 先手!

  // 2. Troop power & faction survival (already reflects diplomacy side via _factionSide!)
  const facPower = {};
  const facHp = {};
  const facOnMap = {};
  const provPower = {}; // provId -> { cao: number, anti: number }
  for (const id in simState.troopState) {
    const s = simState.troopState[id];
    const cfg = troopConfig[id];
    if (!cfg || s.hp <= 0) continue;
    const f = cfg.faction;
    const side = _factionSide(f, simState.diplo);
    if (side === 'neutral') continue;
    const sign = side === 'cao' ? 1 : -1;
    const combat = s.combat || cfg.combat;
    const power = s.hp * combat;

    if (s.location && s.location.startsWith('region-')) {
      // Passive 聯曹 allies don't score VP and can't attack without the Emperor — value them lower than core caocao forces.
      const isLiancaoAlly = f !== 'caocao' && simState.diplo[f]?.col === 'liancao';
      const roleMult = isLiancaoAlly ? ((simState.emperorReady && _caoControlsYingchuan(simState.troopState)) ? 0.7 : 0.45) : 1.0;
      score += sign * roleMult * (power * 1.4 + s.hp * 2.5);
      // Wound / attrition penalty encourages healing damaged troops (especially high-combat stars & 1-HP units)
      const missingHp = Math.max(0, (s.maxHp || cfg.maxHp || s.hp) - s.hp);
      if (missingHp > 0) {
        const isCoreCao = f === 'caocao' && (id === 'caocao' || id === 'xiahoudun' || id === 'xiahouyuan' || id === 'caoren' || id === 'xuhuang');
        const starFactor = combat >= 4 ? 2.2 : (combat >= 3 ? 1.5 : 1.0);
        // Round 5 deaths wrap to Round 1 (permanently lost for the rest of the 6-round game)
        const r5CoreSave = (curRound === 5 && isCoreCao && s.hp <= 1) ? 10 : 0;
        const criticalBonus = (s.hp <= 1 ? 6 : (s.hp === 2 ? 3 : 0)) + r5CoreSave;
        const woundEndgameScale = curRound === 6 ? 0.45 : (curRound === 5 ? (isCoreCao && s.hp <= 1 ? 1.15 : 0.8) : 1.0);
        score -= sign * roleMult * woundEndgameScale * (missingHp * 3.8 * starFactor + criticalBonus);
      }
      facPower[f] = (facPower[f] || 0) + power;
      facHp[f] = (facHp[f] || 0) + s.hp;
      facOnMap[f] = (facOnMap[f] || 0) + 1;
      if (!provPower[s.location]) provPower[s.location] = { cao: 0, anti: 0 };
      provPower[s.location][side] += power;
    } else if (s.location === 'available') {
      // Reserve troops have latent value
      score += sign * (power * 0.45);
    }
  }

  // 3. Diplomacy positional value (NO double-counting army power!) + Anti-Cao 4-slot blocking
  let hasLiancaoAlly = false;
  let fancaoSlots = 0;
  const caoHoldsYingchuan = _provinceController('region-yingchuan', simState.troopState, simState.diplo) === 'cao';
  for (const [fac, info] of Object.entries(simState.diplo)) {
    if (!info || info.col === 'eliminated') continue;
    const lvl = DIPLO_VALUE[info.col] || 0;
    // Pure positional & stability bonus (army power is already flipped in section 2)
    score += lvl * 8;
    const fHp = facHp[fac] || 0;
    if (info.col === 'liancao') {
      hasLiancaoAlly = true;
      // Fix A: High-value early allies — 劉表 (7-HP buffer + 蒯越) & 張繡 (shields 潁川 southern flank)
      if (fac === 'liubiao' && curRound <= 4 && fHp >= 4) score += 6;
      if (fac === 'zhangxiu' && caoHoldsYingchuan) score += 5;
      if (fac === 'liubei' && curRound <= 4 && fHp >= 2) score += 4;
    }
    if (info.col === 'fancao') {
      fancaoSlots++;
      const pwr = facPower[fac] || 0;
      const hp = fHp;
      // Zhang Xiu turning 反曹 points directly at 潁川 (2 VP + Emperor)
      if (fac === 'zhangxiu' && caoHoldsYingchuan && hp > 0) score -= 8;
      // Anti-Cao slot blocking: weak or crippled faction occupying 1 of 4 slots blocks stronger warlords!
      if (hp > 0 && (hp <= 2 || pwr <= 10)) {
        score += 9;
      } else if (pwr >= 18) {
        score -= 6;
      }
    }
  }
  // Fix B: If all 4 Anti-Cao slots are full, Anti-Cao cannot add new threats via 抗曹判定
  if (fancaoSlots >= 4) score += 10;

  // 4. Rule 5.1 Elimination penalty vs. Crippled-but-alive pinning
  const elimPenaltyWeight = curRound < 6 ? 12 : 4;
  for (const [fac, info] of Object.entries(simState.diplo)) {
    const isElim = (simState.fallen && simState.fallen.has(fac)) || (info && info.col === 'eliminated');
    if (isElim) {
      // Eliminating a non-Cao faction triggers a free 抗曹判定!
      score -= elimPenaltyWeight;
      continue;
    }
    if ((facOnMap[fac] || 0) > 0 && (facHp[fac] || 0) <= 2) {
      const fSide = _factionSide(fac, simState.diplo);
      if (fSide === 'neutral') continue;
      const isCao = fSide === 'cao';
      // Cao wants to protect weak allies, and appreciates pinning crippled enemies alive instead of eliminating them
      score += isCao ? -6 : 5;
    }
  }

  // 5. Multi-direction province exposure check (VP=2 cities + VP=1 chokepoints like 汝南/濟陰 & VP=7 先手 threshold)
  for (const [provId, resVal] of Object.entries(PROVINCE_RESOURCES)) {
    if (resVal <= 0) continue;
    const ctrl = _provinceController(provId, simState.troopState, simState.diplo);
    if (!ctrl || ctrl === 'contested') continue;
    const defPwr = (provPower[provId] && provPower[provId][ctrl]) || 0;
    const enemySide = ctrl === 'cao' ? 'anti' : 'cao';
    let maxAdjEnemy = 0;
    let sumAdjEnemy = 0;
    let dirCount = 0;
    for (const adj of (PROVINCE_ADJ[provId] || [])) {
      const ep = (provPower[adj] && provPower[adj][enemySide]) || 0;
      if (ep > 0) {
        dirCount++;
        sumAdjEnemy += ep;
        if (ep > maxAdjEnemy) maxAdjEnemy = ep;
      }
    }
    const effectiveThreat = Math.max(maxAdjEnemy, sumAdjEnemy * 0.65);
    const losesFirstTurn = (ctrl === 'cao' && vp >= 7 && vp - resVal < 7);
    const isHighRisk = resVal >= 2 || dirCount >= 2 || losesFirstTurn;
    const threatThresh = (defPwr === 0 && resVal >= 2) ? 4 : 8;
    if (isHighRisk && effectiveThreat >= threatThresh && defPwr < effectiveThreat * 0.6) {
      const sign = ctrl === 'cao' ? -1 : 1;
      const roundScale = Math.min(1.5, 0.85 + curRound * 0.1);
      const cap = ((resVal >= 2 || losesFirstTurn) ? 44 : 16) * roundScale;
      const mult = (resVal >= 2 || losesFirstTurn) ? 1.15 : 0.5;
      const emptyBonus = (defPwr === 0 && resVal >= 2) ? 14 : 0;
      const gapPenalty = Math.min(cap, (effectiveThreat - defPwr) * mult + emptyBonus);
      score += sign * gapPenalty;
    }
    // Fix 1: Yingchuan (潁川) is worth 2 VP PLUS the Emperor Seat (挾天子以令諸侯).
    if (provId === 'region-yingchuan') {
      const empMatters = !!(simState.emperorReady || hasLiancaoAlly);
      if (ctrl === 'cao' && effectiveThreat >= 4) {
        if (defPwr === 0) {
          score -= empMatters ? 16 : 8;
        } else if (defPwr < effectiveThreat * 0.75) {
          score -= empMatters ? 9 : 4;
        }
      } else if (ctrl === 'anti' && curRound < 6) {
        const caoAdjMax = Math.max(0, ...(PROVINCE_ADJ[provId] || []).map((adj) => (provPower[adj] && provPower[adj].cao) || 0));
        if (caoAdjMax >= Math.max(8, defPwr * 0.9)) {
          score += empMatters ? 8 : 4;
        }
      }
    }
  }

  // 6. Emperor readiness (挾天子以令諸侯) & unused strategist reroll tempo
  const _empActive = !!(simState.emperorReady && _caoControlsYingchuan(simState.troopState));
  if (_empActive) {
    score += curRound === 6 ? (hasLiancaoAlly ? 2 : 0.5) : (hasLiancaoAlly ? 7 : 3);
  }
  for (const [fac, cnt] of Object.entries(simState.strategists || {})) {
    if (cnt <= 0) continue;
    const sSide = _factionSide(fac, simState.diplo);
    if (sSide === 'neutral') continue;
    const sign = sSide === 'cao' ? 1 : -1;
    score += sign * cnt * 5.5;
  }

  // 7. Coordinated 2-turn follow-up threat bonus (rewards softening ONLY when another stack can reach & finish)
  const provUnits = {};
  for (const id in simState.troopState) {
    const s = simState.troopState[id];
    const cfg = troopConfig[id];
    if (!cfg || !s || s.hp <= 0 || !s.location || !s.location.startsWith('region-')) continue;
    const uSide = _factionSide(cfg.faction, simState.diplo);
    if (uSide === 'neutral') continue;
    if (!provUnits[s.location]) provUnits[s.location] = { cao: [], anti: [] };
    provUnits[s.location][uSide].push({ id, faction: cfg.faction, hp: s.hp, maxHp: s.maxHp || cfg.maxHp || s.hp, combat: s.combat || cfg.combat });
  }
  for (const [provId, sides] of Object.entries(provUnits)) {
    const resVal = PROVINCE_RESOURCES[provId] || 1;
    for (const defSide of ['cao', 'anti']) {
      const defs = sides[defSide];
      if (!defs || defs.length === 0) continue;
      const oppSide = defSide === 'cao' ? 'anti' : 'cao';
      if (sides[oppSide] && sides[oppSide].length > 0) continue; // already contested
      const wounded = defs.some((u) => u.hp < u.maxHp);
      if (!wounded) continue;
      const defHp = defs.reduce((sum, u) => sum + u.hp, 0);
      const defPwr = defs.reduce((sum, u) => sum + u.hp * u.combat, 0);
      const followUp = _countFollowUpStacks(provId, oppSide, simState.troopState, simState.diplo, _empActive);
      if (followUp.count <= 0) continue;
      const killReady = (followUp.maxPower >= defPwr * 0.75 || followUp.maxHp >= defHp) && defHp <= 3;
      const bonus = killReady ? (7 + resVal * 3) : (followUp.maxPower >= defPwr * 0.55 ? (3 + resVal * 1.5) : 0);
      if (bonus > 0) {
        score += (oppSide === 'cao' ? bonus : -bonus);
      }
    }
  }

  // 8. Counter-kill vulnerability penalty: penalize leaving battered stacks (hp<=2 or wounded<=3) exposed to wipeout
  for (const [provId, sides] of Object.entries(provUnits)) {
    const resVal = PROVINCE_RESOURCES[provId] || 1;
    for (const defSide of ['cao', 'anti']) {
      const defs = sides[defSide];
      if (!defs || defs.length === 0) continue;
      const oppSide = defSide === 'cao' ? 'anti' : 'cao';
      if (sides[oppSide] && sides[oppSide].length > 0) continue;
      const defHp = defs.reduce((sum, u) => sum + u.hp, 0);
      const anyWounded = defs.some((u) => u.hp < u.maxHp);
      if (!(defHp <= 2 || (anyWounded && defHp <= 3))) continue;
      const defPwr = defs.reduce((sum, u) => sum + u.hp * u.combat, 0);
      let maxAdjOpp = 0;
      for (const adj of (PROVINCE_ADJ[provId] || [])) {
        const op = (provPower[adj] && provPower[adj][oppSide]) || 0;
        if (op > maxAdjOpp) maxAdjOpp = op;
      }
      if (maxAdjOpp >= Math.max(8, defPwr * 1.15)) {
        const vulnPenalty = (defHp <= 2 ? 10 : 6) + resVal * 2.5;
        score += (defSide === 'cao' ? -vulnPenalty : vulnPenalty);
      }
    }
  }

  return score;
}

/**
 * Counts distinct friendly stacks (province+faction) that can legally reach `provId` for a follow-up strike.
 */
function _countFollowUpStacks(provId, atkSide, troopState, diplo, emperorReady) {
  const stacks = {};
  for (const id in troopState) {
    const s = troopState[id];
    const cfg = troopConfig[id];
    if (!cfg || !s || s.hp <= 0 || !s.location || !s.location.startsWith('region-')) continue;
    if (s.location === provId) continue;
    if (_factionSide(cfg.faction, diplo) !== atkSide) continue;
    const isAllied = cfg.faction !== 'caocao' && diplo[cfg.faction]?.col === 'liancao';
    if (isAllied && !emperorReady) continue;
    const key = `${s.location}|${cfg.faction}`;
    if (!stacks[key]) stacks[key] = { prov: s.location, faction: cfg.faction, power: 0, hp: 0 };
    const c = s.combat || cfg.combat;
    stacks[key].power += s.hp * c;
    stacks[key].hp += s.hp;
  }
  let count = 0, maxPower = 0, maxHp = 0;
  for (const st of Object.values(stacks)) {
    const reach = _getReachableProvinces(st.prov, st.faction, troopState, diplo);
    if (reach.includes(provId)) {
      count++;
      if (st.power > maxPower) maxPower = st.power;
      if (st.hp > maxHp) maxHp = st.hp;
    }
  }
  return { count, maxPower, maxHp };
}

function _strictAlignment(faction, diplo) {
  if (faction === 'caocao') return 'cao';
  const d = diplo[faction];
  if (d && d.col === 'liancao') return 'cao';
  if (d && d.col === 'fancao') return 'fancao';
  return 'zhongli';
}

function _canPassThroughProvince(provId, moverFaction, troopState, diplo) {
  const moverAlign = _strictAlignment(moverFaction, diplo);
  let hasTroop = false;
  for (const id in troopState) {
    const s = troopState[id];
    if (!s || s.location !== provId || s.hp <= 0) continue;
    hasTroop = true;
    const occFac = troopConfig[id].faction;
    const occAlign = _strictAlignment(occFac, diplo);
    // Only empty or strictly same-alignment (cao<->cao/liancao, fancao<->fancao) provinces can be passed through!
    // NEUTRAL (zhongli) provinces block 2-step pass-through.
    if (moverAlign === 'zhongli') {
      if (occFac !== moverFaction) return false;
    } else if (occAlign !== moverAlign) {
      return false;
    }
  }
  return true; // empty or all occupants strictly match mover alignment
}

function _getReachableProvinces(fromId, faction, troopState, diplo) {
  const reached = new Set();
  const adj1 = PROVINCE_ADJ[fromId] || [];
  for (const p1 of adj1) {
    reached.add(p1);
    // 2-step move only allowed through empty or strictly same-alignment (NOT neutral/zhongli!) province
    if (_canPassThroughProvince(p1, faction, troopState, diplo)) {
      for (const p2 of (PROVINCE_ADJ[p1] || [])) {
        if (p2 !== fromId) reached.add(p2);
      }
    }
  }
  return Array.from(reached);
}

/**
 * Generates meaningful candidate actions for `side` ('cao' | 'anti').
 */
export function generateLegalActions(simState, side) {
  const actions = [];
  const { troopState, diplo } = simState;

  // 1. 拉攏 (Diplomacy) — move a face-up faction one step toward your side
  for (const [fac, info] of Object.entries(diplo)) {
    if (!info || info.flipped || info.col === 'eliminated') continue;
    if (side === 'cao' && info.col === 'zhongli') {
      actions.push({ type: 'diplo', faction: fac, to: 'liancao', label: `拉攏 ${fac} 至聯曹` });
    } else if (side === 'anti') {
      if (info.col === 'liancao') {
        actions.push({ type: 'diplo', faction: fac, to: 'zhongli', label: `拉攏 ${fac} 至中立` });
      } else if (info.col === 'zhongli') {
        actions.push({ type: 'diplo', faction: fac, to: 'fancao', label: `拉攏 ${fac} 至反曹` });
      }
    }
  }

  // 2. 徵召 (Recruit) — heal wounded on-map troop or deploy available troop to friendly province
  for (const id in troopState) {
    const s = troopState[id];
    const cfg = troopConfig[id];
    if (!cfg) continue;
    if (_factionSide(cfg.faction, diplo) !== side) continue;
    if (s.location && s.location.startsWith('region-') && s.hp > 0 && s.hp < s.maxHp) {
      actions.push({ type: 'heal', troopId: id, faction: cfg.faction, label: `徵召恢復 ${cfg.name.join('')}` });
    } else if (s.location === 'available') {
      const friendlyProvs = new Set();
      for (const oid in troopState) {
        if (troopConfig[oid].faction === cfg.faction && troopState[oid].location?.startsWith('region-') && troopState[oid].hp > 0) {
          friendlyProvs.add(troopState[oid].location);
        }
      }
      for (const pid of friendlyProvs) {
        actions.push({ type: 'deploy', troopId: id, faction: cfg.faction, target: pid, label: `部署 ${cfg.name.join('')} 至 ${pid}` });
      }
    }
  }

  // 3. 出征 / 移動 (Attack or advance to adjacent/2-step provinces)
  const stacksByProvFac = {};
  for (const id in troopState) {
    const s = troopState[id];
    const cfg = troopConfig[id];
    if (!cfg || s.hp <= 0 || !s.location || !s.location.startsWith('region-')) continue;
    if (_factionSide(cfg.faction, diplo) !== side) continue;
    const key = `${s.location}|${cfg.faction}`;
    if (!stacksByProvFac[key]) stacksByProvFac[key] = { prov: s.location, faction: cfg.faction, ids: [] };
    stacksByProvFac[key].ids.push(id);
  }

  const MAX_MOVE_TROOPS = 2;
  const pickMoveGroups = (ids) => {
    const sorted = [...ids].sort((a, b) => {
      const pa = (troopState[a]?.hp || 0) * (troopState[a]?.combat || troopConfig[a].combat);
      const pb = (troopState[b]?.hp || 0) * (troopState[b]?.combat || troopConfig[b].combat);
      return pb - pa;
    });
    if (sorted.length <= MAX_MOVE_TROOPS) return [sorted];
    // Rule: Max 2 troops may move/attack together per action.
    // Generate the strongest pairs (e.g. for 3 troops: [0,1] and [0,2] and [1,2]).
    const groups = [];
    for (let i = 0; i < sorted.length && groups.length < 3; i++) {
      for (let j = i + 1; j < sorted.length && groups.length < 3; j++) {
        groups.push([sorted[i], sorted[j]]);
      }
    }
    return groups;
  };

  for (const stack of Object.values(stacksByProvFac)) {
    // 聯曹 troops need Emperor ready for 出征 (attack)
    const isAllied = stack.faction !== 'caocao' && diplo[stack.faction]?.col === 'liancao';
    const targets = _getReachableProvinces(stack.prov, stack.faction, troopState, diplo);
    const moveGroups = pickMoveGroups(stack.ids);
    for (const dst of targets) {
      const dstCtrl = _provinceController(dst, troopState, diplo);
      const oppSide = side === 'cao' ? 'anti' : 'cao';
      const isEnemy = dstCtrl === oppSide;
      if (isEnemy && isAllied && !(simState.emperorReady && _caoControlsYingchuan(troopState))) continue;

      for (const groupIds of moveGroups) {
        if (isEnemy) {
          const defIds = Object.keys(troopState).filter((id) =>
            troopState[id].location === dst && troopState[id].hp > 0 && _factionSide(troopConfig[id].faction, diplo) === oppSide
          );
          const defFactions = new Set(defIds.map((id) => troopConfig[id].faction));
          // Anti-Cao should NOT waste turns grinding 0-VP 聯曹 allies (especially when face-up & flippable via 拉攏!).
          if (side === 'anti' && !defFactions.has('caocao')) {
            const anyFlippableAlly = Array.from(defFactions).some((df) => diplo[df] && diplo[df].col === 'liancao' && !diplo[df].flipped);
            const allAllies = Array.from(defFactions).every((df) => diplo[df] && diplo[df].col === 'liancao');
            if (allAllies && (anyFlippableAlly || !(simState.emperorReady && _caoControlsYingchuan(troopState)))) continue;
          }
          const atkStrats = simState.strategists?.[stack.faction] || 0;
          let defStrats = 0;
          for (const df of defFactions) defStrats += (simState.strategists?.[df] || 0);
          const ev = simulateBattleEV(groupIds, defIds, troopConfig, troopState, 100, { atkStrats, defStrats });
          // Keep meaningful attrition raids (e.g. >= 25% chance to deal >= 2 dmg forcing heal!)
          // Only prune hopeless attacks that neither win nor disrupt tempo
          // (EXCEPTION: Round 6 desperate VP attacks are NEVER pruned for either side!)
          const _vpNowG = computeCaoVP(simState);
          const _isR6DespG = (simState.round || 1) === 6 && (PROVINCE_RESOURCES[dst] || 0) > 0 && ((side === 'cao' && _vpNowG < 7) || (side === 'anti' && _vpNowG >= 7));
          if (!_isR6DespG && ((ev.atkWinRate < 0.06 && ev.probDefDmg2Plus < 0.25 && ev.expectedAtkHpLost >= ev.expectedDefHpLost * 1.1) || (ev.atkWinRate < 0.10 && ev.probDefDmg2Plus < 0.25 && ev.evScore < -16))) continue;
          const followUp = (ev.atkWinRate < ev.defWinRate && ev.probDefDmg2Plus >= 0.25)
            ? _countFollowUpStacks(dst, side, troopState, diplo, simState.emperorReady)
            : { count: 0 };
          // Only count follow-up if a DIFFERENT stack (not the raiding faction+province) can reach dst
          const hasOtherFollowUp = followUp.count >= 2;
          // Fix 3: Cao should not throw low-power/low-odds stacks into non-Yingchuan fights with no follow-up
          const curRForAtk = simState.round || 1;
          if (side === 'cao' && curRForAtk < 6 && dst !== 'region-yingchuan' && !hasOtherFollowUp) {
            const dstVp = PROVINCE_RESOURCES[dst] || 0;
            const lowOddsSideRaid = dstVp <= 1
              ? (ev.atkWinRate < 0.22 && (ev.expectedDefHpLost || 0) < 1.35)
              : (ev.atkWinRate < 0.08 && (ev.expectedDefHpLost || 0) < 0.9);
            if (lowOddsSideRaid) continue;
          }
          actions.push({
            type: 'attack',
            faction: stack.faction,
            from: stack.prov,
            to: dst,
            troopIds: [...groupIds],
            defIds,
            ev,
            followUpReady: hasOtherFollowUp,
            label: `出征 ${stack.prov} → ${dst}（勝率 ${Math.round(ev.atkWinRate * 100)}%／重創率 ${Math.round(ev.probDefDmg2Plus * 100)}%${hasOtherFollowUp ? '／可接應補刀' : ''}）`
          });
        } else if (PROVINCE_RESOURCES[dst] > 0 && dstCtrl === null) {
          // Capture truly empty VP province (do not enter neutral-held provinces)!
          // In Round 6 endgame, also allow splitting 1 troop from a 2+ stack to snatch an empty VP city while holding origin!
          const curR = simState.round || 1;
          if (curR === 6 && groupIds.length >= 2 && (PROVINCE_RESOURCES[stack.prov] || 0) > 0) {
            actions.push({
              type: 'move',
              faction: stack.faction,
              from: stack.prov,
              to: dst,
              troopIds: [groupIds[groupIds.length - 1]],
              label: `殘局分兵佔領 ${stack.prov} → ${dst}（+${PROVINCE_RESOURCES[dst]}資源）`
            });
          }
          actions.push({
            type: 'move',
            faction: stack.faction,
            from: stack.prov,
            to: dst,
            troopIds: [...groupIds],
            label: `佔領 ${stack.prov} → ${dst}（+${PROVINCE_RESOURCES[dst]}資源）`
          });
        }
      }
    }
  }

  if (actions.length === 0) actions.push({ type: 'pass', label: '跳過行動' });
  return actions;
}

/**
 * Applies a simulated action to produce a new immutable simState for lookahead search.
 */
export function applySimAction(simState, action) {
  const next = _cloneSimState(simState);
  if (action.type === 'diplo') {
    if (next.diplo[action.faction]) {
      next.diplo[action.faction] = { col: action.to, flipped: true };
    }
  } else if (action.type === 'heal') {
    const s = next.troopState[action.troopId];
    if (s) s.hp = Math.min(s.maxHp, s.hp + 1);
  } else if (action.type === 'deploy') {
    const s = next.troopState[action.troopId];
    if (s) s.location = action.target;
  } else if (action.type === 'move') {
    for (const id of action.troopIds) {
      if (next.troopState[id]) next.troopState[id].location = action.to;
    }
  } else if (action.type === 'attack') {
    // Fix 1b: Attacking with a 聯曹 ally flips the Emperor (挾天子以令諸侯)
    if (action.faction && action.faction !== 'caocao' && next.diplo[action.faction]?.col === 'liancao') {
      next.emperorReady = false;
    }
    // Expected-outcome transition for fast multi-ply lookahead
    const ev = action.ev || simulateBattleEV(action.troopIds, action.defIds, troopConfig, next.troopState, 60);
    if (ev.atkWinRate >= ev.defWinRate) {
      for (const id of action.defIds) {
        next.troopState[id].hp = 0;
        next.troopState[id].location = 'recovering';
      }
      for (const id of action.troopIds) {
        next.troopState[id].location = action.to;
      }
      // Spread expected attacker loss proportionally
      let remLoss = Math.round(ev.expectedAtkHpLost);
      for (const id of action.troopIds) {
        if (remLoss <= 0) break;
        const drop = Math.min(remLoss, Math.max(0, next.troopState[id].hp - 1));
        next.troopState[id].hp -= drop;
        remLoss -= drop;
      }
    } else {
      // Defender holds; both sides absorb expected HP loss (softening enables follow-up attacks!)
      let remLoss = Math.round(ev.expectedAtkHpLost);
      for (const id of action.troopIds) {
        if (remLoss <= 0) break;
        const drop = Math.min(remLoss, next.troopState[id].hp);
        next.troopState[id].hp -= drop;
        remLoss -= drop;
        if (next.troopState[id].hp <= 0) next.troopState[id].location = 'recovering';
      }
      let remDefLoss = Math.round(ev.expectedDefHpLost || 0);
      const sortedDefs = [...action.defIds].sort((a, b) => (next.troopState[b]?.hp || 0) - (next.troopState[a]?.hp || 0));
      for (const id of sortedDefs) {
        if (remDefLoss <= 0) break;
        const s = next.troopState[id];
        if (!s || s.hp <= 0) continue;
        const drop = Math.min(remDefLoss, Math.max(0, s.hp - 1));
        s.hp -= drop;
        remDefLoss -= drop;
      }
    }
  }
  next.caoTurn = !next.caoTurn;
  return next;
}

/**
 * Iterative-deepening Alpha-Beta Minimax with beam pruning.
 * Always evaluates opponent's best counter-move at each ply!
 */
/**
 * Medium-effort tactical & strategic planner:
 *  - This Round: simulates 3 alternating turn pairs (My 3 actions vs Enemy's likely 3 counters).
 *  - Next Round: briefly projects turn order (先手/後手) and priority opening move.
 */
export function buildStrategicPlan(simState, side = 'cao', opts = {}) {
  const beamWidth = Math.max(3, Math.min(8, opts.beamWidth || 5));
  const curRound = simState.round || 1;
  const oppSide = side === 'cao' ? 'anti' : 'cao';
  const vpNow = computeCaoVP(simState);
  const stratTotal = Object.entries(simState.strategists || {})
    .filter(([f]) => _factionSide(f, simState.diplo) === side)
    .reduce((s, [, c]) => s + Math.max(0, c), 0);

  const pickBestCounter = (state, actorSide) => {
    const acts = generateLegalActions(state, actorSide);
    let chosen = acts[0] || { type: 'pass', label: '跳過行動' };
    let bestVal = actorSide === 'cao' ? -Infinity : Infinity;
    for (const a of acts.slice(0, beamWidth + 3)) {
      const nxt = applySimAction(state, a);
      const val = evaluateBoardState(nxt);
      if ((actorSide === 'cao' && val > bestVal) || (actorSide !== 'cao' && val < bestVal)) {
        bestVal = val;
        chosen = a;
      }
    }
    return { action: chosen, score: bestVal };
  };

  const pickBestWithReply = (state, actorSide, replySide) => {
    const acts = generateLegalActions(state, actorSide);
    if (acts.length === 0) return { action: { type: 'pass', label: '跳過行動' }, enemyCounter: { type: 'pass', label: '跳過行動' }, score: evaluateBoardState(state) };
    // Fast pre-order top candidates
    const scored = acts.map((a) => {
      const nxt = applySimAction(state, a);
      return { action: a, nxt, quickVal: evaluateBoardState(nxt) };
    });
    scored.sort((a, b) => (actorSide === 'cao' ? b.quickVal - a.quickVal : a.quickVal - b.quickVal));
    const top = scored.slice(0, beamWidth);

    let bestChoice = top[0].action;
    let bestCounter = { type: 'pass', label: '跳過行動' };
    let bestScore = actorSide === 'cao' ? -Infinity : Infinity;
    for (const cand of top) {
      const reply = pickBestCounter(cand.nxt, replySide);
      if ((actorSide === 'cao' && reply.score > bestScore) || (actorSide !== 'cao' && reply.score < bestScore)) {
        bestScore = reply.score;
        bestChoice = cand.action;
        bestCounter = reply.action;
      }
    }
    return { action: bestChoice, enemyCounter: bestCounter, score: bestScore };
  };

  // 1. This Round: 3 alternating turns (My Turn -> Enemy Counter)
  let sim = _cloneSimState(simState);
  const thisRound = [];
  const primaryLine = [];
  for (let t = 1; t <= 3; t++) {
    const step = pickBestWithReply(sim, side, oppSide);
    const rounded = Number(step.score.toFixed(1));
    thisRound.push({
      turn: t,
      myAction: step.action.label,
      enemyCounter: step.enemyCounter.label,
      projectedScore: rounded
    });
    primaryLine.push({ round: curRound, turn: t, action: step.action.label, enemyCounter: step.enemyCounter.label, evalScore: rounded });
    sim = applySimAction(sim, step.action);
    sim = applySimAction(sim, step.enemyCounter);
  }

  // 2. Brief Next Round lookahead (round + 1)
  const nextRoundNum = Math.min(6, curRound + 1);
  sim.round = nextRoundNum;
  const projectedVP = computeCaoVP(sim);
  const nextFirstSide = projectedVP >= 7 ? 'cao' : 'anti';
  const nextOpening = pickBestCounter(sim, side);
  const nextFocus = side === 'cao'
    ? (projectedVP >= 7
        ? `預計 VP=${projectedVP} 搶得下回合先手，優先「${nextOpening.action.label}」穩固領先`
        : `預計 VP=${projectedVP} 可能失先手，下回合須防反曹偷襲並優先「${nextOpening.action.label}」`)
    : (projectedVP < 7
        ? `預計曹方 VP=${projectedVP} 我方先手，下回合可搶「${nextOpening.action.label}」擴大壓力`
        : `預計曹方 VP=${projectedVP} 先手，下回合保留主力與謀士應對並爭取「${nextOpening.action.label}」`);
  const nextRound = {
    round: nextRoundNum,
    projectedCaoVP: projectedVP,
    firstSide: nextFirstSide,
    suggestedOpening: nextOpening.action.label,
    focus: nextFocus
  };

  // Back-compatible rounds array (3 steps in current round)
  const rounds = thisRound.map((t) => ({
    round: curRound,
    turn: t.turn,
    focus: `第 ${t.turn} 動：我方「${t.myAction}」；敵方可能應對「${t.enemyCounter}」`,
    suggestedAction: t.myAction,
    projectedScore: t.projectedScore
  }));

  const stratNote = stratTotal > 0 ? `目前可用謀士 ${stratTotal} 位` : '目前無可用謀士';
  const summary = `本回合（R${curRound}，${side === 'cao' ? '曹操方' : '反曹方'}，${stratNote}，當前 VP=${vpNow}）三動推演：` +
    thisRound.map((t) => `T${t.turn} ${t.myAction}（防敵：${t.enemyCounter}）`).join(' → ') +
    ` ｜ 下回合（R${nextRoundNum}）簡評：${nextFocus}`;

  return { side, round: curRound, thisRound, nextRound, rounds, primaryLine, summary };
}

/**
 * Risk-aware adjustment (Expectiminimax spirit) for dice battles:
 *  - When leading: penalize high-variance coin flips (avoid throwing away a winning position).
 *  - When trailing: modestly reward comeback upside on contested battles.
 */
export function computeBattleRiskAdjustment(ev, isLeading, isTrailing) {
  if (!ev) return 0;
  const pWin = Math.max(0, Math.min(1, ev.atkWinRate || 0));
  const pLose = Math.max(0, Math.min(1, ev.defWinRate || 0));
  const variance = pWin * pLose; // max 0.25 at 50/50 coin flip
  if (isLeading) return -variance * 10; // up to -2.5 penalty for a pure 50/50 gamble
  if (isTrailing && pWin >= 0.25 && pWin <= 0.70) return variance * 6; // up to +1.5 comeback incentive
  return 0;
}

export function searchBestAction(simState, side = 'cao', opts = {}) {
  const maxDepth = opts.maxDepth || 5;
  const beamWidth = opts.beamWidth || 14;
  const timeBudgetMs = opts.timeBudgetMs || 8000;
  const deadline = Date.now() + timeBudgetMs;
  const maximizing = side === 'cao';
  let nodes = 0;

  const orderActions = (state, actSide) => {
    const acts = generateLegalActions(state, actSide);
    const _vpO = computeCaoVP(state);
    const _despO = (state.round || 1) === 6 && (typeof state.stateIndex === 'number' ? state.stateIndex >= 4 : true) && ((actSide === 'cao' && _vpO < 7) || (actSide === 'anti' && _vpO >= 7));
    const scored = acts.map((a) => {
      const nxt = applySimAction(state, a);
      let val = evaluateBoardState(nxt);
      if (_despO && (a.type === 'attack' || a.type === 'move') && ((a.to && PROVINCE_RESOURCES[a.to]) || 0) > 0) {
        const dVp = PROVINCE_RESOURCES[a.to];
        const pW = a.type === 'move' ? 1 : Math.max(0.05, (a.ev && a.ev.atkWinRate) || 0.05);
        val += (actSide === 'cao' ? 1 : -1) * pW * dVp * 180;
      }
      return { action: a, quickVal: val };
    });
    scored.sort((a, b) => (actSide === 'cao' ? b.quickVal - a.quickVal : a.quickVal - b.quickVal));
    return scored.slice(0, beamWidth).map((x) => x.action);
  };

  function alphabeta(state, depth, alpha, beta, curSide) {
    nodes++;
    if (depth === 0 || Date.now() > deadline) {
      return evaluateBoardState(state);
    }
    const acts = orderActions(state, curSide);
    if (acts.length === 0) return evaluateBoardState(state);

    const nextSide = curSide === 'cao' ? 'anti' : 'cao';
    if (curSide === 'cao') {
      let best = -Infinity;
      for (const a of acts) {
        const val = alphabeta(applySimAction(state, a), depth - 1, alpha, beta, nextSide);
        if (val > best) best = val;
        if (val > alpha) alpha = val;
        if (beta <= alpha || Date.now() > deadline) break;
      }
      return best;
    } else {
      let best = Infinity;
      for (const a of acts) {
        const val = alphabeta(applySimAction(state, a), depth - 1, alpha, beta, nextSide);
        if (val < best) best = val;
        if (val < beta) beta = val;
        if (beta <= alpha || Date.now() > deadline) break;
      }
      return best;
    }
  }

  let bestAction = { type: 'pass', label: '跳過行動' };
  let bestScore = maximizing ? -Infinity : Infinity;
  let depthReached = 0;
  let topCandidates = [];

  const rootActions = orderActions(simState, side);
  if (rootActions.length === 0) {
    return { bestAction, score: evaluateBoardState(simState), depthReached: 0, nodes: 1, reasoning: '無可行行動', topCandidates: [] };
  }

  for (let d = 1; d <= maxDepth; d++) {
    if (Date.now() > deadline && d > 1) break;
    const nextSide = side === 'cao' ? 'anti' : 'cao';
    const baseBoardScore = evaluateBoardState(simState);
    const sideAdvantage = side === 'cao' ? baseBoardScore : -baseBoardScore;
    const isLeading = sideAdvantage > 3.5;
    const isTrailing = sideAdvantage < -3.5;

    const _vpNowR = computeCaoVP(simState);
    const _isR6 = (simState.round || 1) === 6;
    const _isFinalTurnR6 = _isR6 && (typeof simState.stateIndex === 'number' ? simState.stateIndex >= 4 : true);
    const _isDespR6 = _isR6 && ((side === 'cao' && _vpNowR < 7) || (side === 'anti' && _vpNowR >= 7));
    const evaluated = [];
    for (const a of rootActions) {
      let val = alphabeta(applySimAction(simState, a), d - 1, -Infinity, Infinity, nextSide);
      if (a.type === 'attack' && a.ev) {
        const adj = computeBattleRiskAdjustment(a.ev, isLeading, isTrailing);
        val += side === 'cao' ? adj : -adj;
      }
      // Symmetric Round 6 final-turn desperation: both Cao (VP < 7) and Anti (VP >= 7)
      // MUST fight for VP instead of passively deploying/healing on the last turn!
      if (_isFinalTurnR6 && _isDespR6) {
        const dstVp = (a.to && PROVINCE_RESOURCES[a.to]) || 0;
        let bonus = 0;
        if (a.type === 'move' && dstVp > 0) {
          const flips = side === 'cao' ? (_vpNowR + dstVp >= 7) : (_vpNowR - dstVp < 7);
          bonus = dstVp * 200 + (flips ? 400 : 0);
        } else if (a.type === 'attack' && dstVp > 0) {
          const pWin = Math.max(0.01, (a.ev && a.ev.atkWinRate) || 0.01);
          const flips = side === 'cao' ? (_vpNowR + dstVp >= 7) : (_vpNowR - dstVp < 7);
          bonus = pWin * (dstVp * 180 + (flips ? 400 : 0));
        } else if (a.type === 'deploy' || a.type === 'heal' || a.type === 'diplo' || a.type === 'pass') {
          bonus = -120;
        }
        val += side === 'cao' ? bonus : -bonus;
      }
      evaluated.push({ action: a, score: val });
      if (Date.now() > deadline && d > 1) break;
    }
    evaluated.sort((a, b) => (maximizing ? b.score - a.score : a.score - b.score));
    if (evaluated.length > 0) {
      bestAction = evaluated[0].action;
      bestScore = evaluated[0].score;
      topCandidates = evaluated.slice(0, 3);
      depthReached = d;
    }
  }

  const plan3Rounds = buildStrategicPlan(simState, side);
  const reasoning = `推演 ${depthReached} 步（${nodes} 節點）→ 推薦「${bestAction.label}」（評分 ${bestScore.toFixed(1)}）`;
  return { bestAction, score: bestScore, depthReached, nodes, reasoning, topCandidates, plan3Rounds };
}

/**
 * Browser helper: snapshot current live DOM state into a pure simState for lookahead AI.
 */
export function buildSimStateFromDOM() {
  const ref = window.__gameRef;
  if (!ref) return null;
  const diplo = {};
  ['liubei', 'liubiao', 'zhangxiu', 'zhangyang', 'yuanshu', 'lvbu'].forEach((f) => {
    const el = document.querySelector(`.chess-piece.piece-${f}:not(.kc-chess-clone)`);
    if (!el) { diplo[f] = { col: 'eliminated', flipped: false }; return; }
    const content = el.parentElement?.closest('.diplo-content');
    const col = content?.id === 'content-liancao' ? 'liancao'
              : content?.id === 'content-zhongli' ? 'zhongli'
              : content?.id === 'content-fancao' ? 'fancao' : 'eliminated';
    diplo[f] = { col, flipped: el.classList.contains('flipped') };
  });
  const strategists = {};
  document.querySelectorAll('.strategist-row .strategist-piece').forEach((el) => {
    if (el.id === 'emperor-piece' || el.classList.contains('flipped')) return;
    const f = el.dataset?.faction;
    if (f) strategists[f] = (strategists[f] || 0) + 1;
  });
  const emp = document.getElementById('emperor-piece');
  return {
    round: ref.currentRound || 1,
    stateIndex: typeof ref.stateIndex === 'number' ? ref.stateIndex : 0,
    caoTurn: !!ref.isCaoCaoTurn,
    troopState: _cloneTroopState(ref.troopState || {}),
    diplo,
    fallen: new Set(ref.fallenFactions || []),
    strategists,
    emperorReady: !!(emp && !emp.classList.contains('flipped') && _caoControlsYingchuan(ref.troopState || {}))
  };
}

export function attachAIGlobals() {
  window.__aiEngine = {
    computeCaoVP,
    simulateBattleEV,
    evaluateBoardState,
    generateLegalActions,
    searchBestAction,
    buildStrategicPlan,
    buildSimStateFromDOM
  };
}
