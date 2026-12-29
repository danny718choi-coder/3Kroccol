import {
  CONFIG,
  MAX_STAT,
  stateSequence,
  DIPLO_LEVEL,
  FC,
  PROVINCE_RESOURCES,
  PROVINCE_POLYGONS,
  PROVINCE_BOUNDS,
  PROVINCE_ADJ,
  ALL_PROVINCE_IDS,
  VALID_PROVINCE_ID_SET,
  troopConfig,
  troopDefaults,
  FORBIDDEN_RECTS
} from './data.js';
import {
  getLayoutConstants,
  sortTroopIds,
  computeRegionLayout
} from './layout.js';
import {
  setManagedTimeout,
  clearManagedTimer,
  clearTimerPrefix
} from './timers.js';
import { validateGameState } from './state.js';


/* ══════════════════════════════════════════════════════════════════
   BIG LOG — structured event recorder for ML training
   Every entry is one JSON object per line (JSONL). Download from 保存.
   ══════════════════════════════════════════════════════════════════ */
const BIGLOG = {
  startTime: Date.now(),
  entries: [],
  seq: 0,
  _refreshTimer: null,
};

function bigLogEvent(type, data){
  if (window.__isReplaying) return;
  const now = Date.now();
  const entry = Object.assign({
    t: now - BIGLOG.startTime,
    ts: new Date(now).toISOString(),
    seq: BIGLOG.seq++,
    type: type
  }, data || {});
  BIGLOG.entries.push(entry);
  const modal = document.getElementById('save-modal');
  if(modal && modal.classList.contains('active')){
    if(!BIGLOG._refreshTimer){
      BIGLOG._refreshTimer = setTimeout(() => {
        BIGLOG._refreshTimer = null;
        if(typeof refreshBigLogView === 'function') refreshBigLogView();
      }, 300);
    }
  }
}
window.bigLogEvent = bigLogEvent;

/* Compact game-state snapshot embedded in major events */
function bigLogSnapshot(){
  const troops = {};
  for(const id in troopState){
    const st = troopState[id];
    troops[id] = [troopConfig[id].faction, st.hp, st.maxHp, st.combat, st.location];
  }
  const diplo = {};
  document.querySelectorAll('.chess-piece:not(.kc-chess-clone)').forEach(p => {
    const fac = getFactionFromPiece(p);
    if(!fac) return;
    const content = p.parentElement && p.parentElement.closest('.diplo-content');
    let area = 'unknown';
    if(content) area = content.id;
    else if(p.parentElement && p.parentElement.closest('#eliminated-content')) area = 'eliminated';
    diplo[fac] = [area, p.classList.contains('flipped') ? 1 : 0];
  });
  const strategists = {};
  document.querySelectorAll('.strategist-piece:not(.kc-strat-clone)').forEach(s => {
    if(s.id === 'emperor-piece') return;
    const name = Array.from(s.querySelectorAll('.strategist-inner span'))
                     .map(x => x.textContent).join('');
    if(!name) return;
    strategists[name] = {
      faction: s.dataset.faction,
      flipped: s.classList.contains('flipped') ? 1 : 0
    };
  });
  const emp = document.getElementById('emperor-piece');
  return {
    score, isCaoCaoTurn, round: currentRound, stateIndex,
    troops, diplo, strategists,
    fallen: Array.from(fallenFactions),
    emperorFlipped: emp ? (emp.classList.contains('flipped') ? 1 : 0) : 0
  };
}

function bigLogAsJSONL(){
  return BIGLOG.entries.map(e => JSON.stringify(e)).join('\n');
}
function refreshBigLogView(){
  const ta = document.getElementById('log-textarea');
  const cnt = document.getElementById('log-count');
  if(cnt) cnt.textContent = BIGLOG.entries.length + ' 筆事件';
  if(ta){
    const MAX_VIEW = 1000;
    const entries = BIGLOG.entries.length > MAX_VIEW
      ? BIGLOG.entries.slice(-MAX_VIEW)
      : BIGLOG.entries;
    ta.value = entries.map(e => JSON.stringify(e)).join('\n');
  }
}
function downloadBigLog(){
  try{
    const blob = new Blob([bigLogAsJSONL()], { type: 'application/x-jsonlines' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    a.href = url;
    a.download = 'caowei-log-' + ts + '.jsonl';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    const st = document.getElementById('save-status');
    if(st){ st.textContent = '✓ 日誌已下載（' + BIGLOG.entries.length + ' 筆）'; st.style.color = '#9fe8a0'; }
  }catch(err){ alert('下載失敗：' + err.message); }
}
function copyBigLog(){
  const text = bigLogAsJSONL();
  try{
    if(navigator.clipboard && navigator.clipboard.writeText){
      navigator.clipboard.writeText(text).then(() => {
        const st = document.getElementById('save-status');
        if(st){ st.textContent = '✓ 日誌已複製（' + BIGLOG.entries.length + ' 筆）'; st.style.color = '#9fe8a0'; }
      });
    } else {
      const ta = document.getElementById('log-textarea');
      if(ta){ ta.select(); document.execCommand('copy'); }
    }
  }catch(e){ console.warn('[game] ignored error:', e); }
}
function clearBigLog(){
  if(!confirm('清空所有日誌？此動作無法復原。')) return;
  BIGLOG.entries = [];
  BIGLOG.seq = 0;
  BIGLOG.startTime = Date.now();
  refreshBigLogView();
  const st = document.getElementById('save-status');
  if(st){ st.textContent = '日誌已清空'; st.style.color = '#9fe8a0'; }
}

/* ══════════════════════════════════════════════════════════════════
   Game mode — who plays each side: 'human' or 'ai'
   ══════════════════════════════════════════════════════════════════ */
const modeConfig = { cao: 'human', anti: 'human' };
window.__modeConfig = modeConfig;
let aiRunning = false;
let aiPaused = false;
let aiAwaitingAdvance = false;     // ★ ADD THIS
let aiLastActionText = '';
let _aiAttackPendingAdvance = false;

const _ZH_FACTION = { caocao:'曹操', liubei:'劉備', liubiao:'劉表', zhangxiu:'張繡', yuanshu:'袁術', zhangyang:'張揚', lvbu:'呂布' };
const _ZH_SLOT = { liancao:'聯曹', zhongli:'中立', fancao:'反曹' };
const _ZH_PROV = {
  'region-qiao':'譙','region-chenliu':'陳留','region-runan':'汝南','region-jiyin':'濟陰',
  'region-yingchuan':'潁川','region-pei':'沛','region-xiangyang':'襄陽','region-anfeng':'安豐',
  'region-nanyang':'南陽','region-huainan':'淮南','region-henei':'河內','region-xiapi':'下邳',
  'region-langya':'琅邪','region-dongjun':'東郡','region-shouchun':'壽春'
};
function _zhTroop(id){ return (typeof troopConfig !== 'undefined' && troopConfig[id] && troopConfig[id].name) ? troopConfig[id].name : id; }
function _zhProv(id){ return _ZH_PROV[id] || id; }
function _zhText(s){
  if(!s) return '';
  let out = String(s);
  Object.entries(_ZH_PROV).forEach(([k,v]) => { out = out.replaceAll(k, v); });
  Object.entries(_ZH_FACTION).forEach(([k,v]) => { out = out.replace(new RegExp('\\b'+k+'\\b','g'), v); });
  Object.entries(_ZH_SLOT).forEach(([k,v]) => { out = out.replace(new RegExp('\\b'+k+'\\b','g'), v); });
  if(typeof troopConfig !== 'undefined'){
    Object.keys(troopConfig).forEach(id => {
      const nm = troopConfig[id] && troopConfig[id].name;
      if(nm) out = out.replace(new RegExp('\\b'+id+'\\b','g'), nm);
    });
  }
  return out;
}
window.__zhText = _zhText;
function aiFormatActionSummary(action){
  if(!action) return '';
  if(action.label) return _zhText(action.label);
  if(action.type === 'diplo') return `拉攏 ${_ZH_FACTION[action.faction]||action.faction} 至 ${_ZH_SLOT[action.to]||action.to}`;
  if(action.type === 'heal') return `徵召 ${_zhTroop(action.troopId)}`;
  if(action.type === 'deploy') return `部署 ${_zhTroop(action.troopId)} 至 ${_zhProv(action.target)}`;
  if(action.type === 'move') return `調動 ${(action.troopIds||[]).map(_zhTroop).join('／')} 至 ${_zhProv(action.to)}`;
  if(action.type === 'attack') return `進攻 ${_zhProv(action.to)}（${(action.troopIds||[]).map(_zhTroop).join('／')}）`;
  return action.type;
}

function aiHighlightActionTargets(action, durationMs, cb){
  const els = [];
  if(action.type === 'diplo'){
    const piece = document.querySelector('.chess-piece.piece-' + action.faction + ':not(.kc-chess-clone)');
    if(piece) els.push(piece);
    const destId = action.to === 'liancao' ? 'content-liancao' : (action.to === 'zhongli' ? 'content-zhongli' : 'content-fancao');
    const destEl = document.getElementById(destId);
    if(destEl) els.push(destEl);
  } else if(action.type === 'heal'){
    const w = document.getElementById('tw-' + action.troopId);
    if(w) els.push(w);
  } else if(action.type === 'deploy'){
    const w = document.getElementById('tw-' + action.troopId);
    const p = document.getElementById(action.target);
    if(w) els.push(w);
    if(p) els.push(p);
  } else if(action.type === 'move' || action.type === 'attack'){
    for(const id of (action.troopIds || [])){
      const w = document.getElementById('tw-' + id);
      if(w) els.push(w);
    }
    const p = document.getElementById(action.to);
    if(p) els.push(p);
  }
  els.forEach(el => el.classList.add('ai-preselect-pulse'));
  setTimeout(() => {
    els.forEach(el => el.classList.remove('ai-preselect-pulse'));
    cb();
  }, durationMs);
}

window.__onBattleClosedFromAI = function(){
  if(_aiAttackPendingAdvance || aiAwaitingAdvance){
    _aiAttackPendingAdvance = false;
    aiAwaitingAdvance = false;
    if(typeof gameOver !== 'undefined' && gameOver) return true;
    if((typeof window.__isKangCaoOpen === 'function' && window.__isKangCaoOpen()) || (typeof window.__hasPendingKangCao === 'function' && window.__hasPendingKangCao())) return true;
    advanceRoundState(false);
    return true;
  }
  return false;
};


function hasAnyAI(){
  return modeConfig.cao === 'ai' || modeConfig.anti === 'ai';
}

function updateAIStatusBar(){
  const bar = document.getElementById('ai-status-bar');
  if(!bar) return;
  const anyAI = hasAnyAI();
  const onlineActive = !!(window.__net && (window.__net.isHost || window.__net.isGuest));
  if(!anyAI || onlineActive){
    bar.style.display = 'none';
    return;
  }
  bar.style.display = 'flex';
  const textEl = document.getElementById('ai-status-text');
  const sidesEl = document.getElementById('ai-status-sides');
  const pauseBtn = document.getElementById('ai-bar-pause-btn');
  const stepBtn = document.getElementById('ai-bar-step-btn');
  const advBtn = document.getElementById('ai-bar-advance-btn');

  const caoLabel = modeConfig.cao === 'ai' ? 'AI' : '玩家';
  const antiLabel = modeConfig.anti === 'ai' ? 'AI' : '玩家';
  if(sidesEl) sidesEl.textContent = `曹操：${caoLabel} ｜ 反曹：${antiLabel}`;

  bar.classList.remove('is-human-turn', 'is-ai-thinking', 'is-ai-paused');
  const currentSide = (typeof sideOfPlayerTurn === 'function') ? sideOfPlayerTurn() : 'cao';
  const sideLabel = currentSide === 'cao' ? '曹操方' : '反曹方';
  const isAITurn = modeConfig[currentSide] === 'ai';

  if(typeof gameOver !== 'undefined' && gameOver){
    if(textEl) textEl.textContent = '對局已結束';
  } else if(aiPaused){
    bar.classList.add('is-ai-paused');
    if(textEl) textEl.textContent = `AI 已暫停（目前：${sideLabel}）`;
  } else if(aiAwaitingAdvance && isAITurn){
    bar.classList.add('is-human-turn');
    if(textEl) textEl.textContent = `AI（${sideLabel}）本回已行動，請推進回合`;
  } else if(isAITurn){
    bar.classList.add('is-ai-thinking');
    if(textEl) textEl.textContent = (typeof gameStarted !== 'undefined' && !gameStarted)
      ? `準備就緒：${sideLabel} AI 先手`
      : `AI 思考中（${sideLabel}）…`;
  } else {
    bar.classList.add('is-human-turn');
    const lastSuffix = aiLastActionText ? ` · 上一步 AI：${aiLastActionText}` : '';
    if(textEl) textEl.textContent = `輪到你操作（${sideLabel}）${lastSuffix}`;
  }

  if(pauseBtn){
    pauseBtn.textContent = aiPaused ? '▶ 繼續 AI' : '⏸ 暫停 AI';
  }
  if(stepBtn){
    stepBtn.style.display = (isAITurn && !aiAwaitingAdvance && !(typeof gameOver !== 'undefined' && gameOver)) ? '' : 'none';
  }
  if(advBtn){
    advBtn.style.display = (aiAwaitingAdvance && !(typeof gameOver !== 'undefined' && gameOver)) ? '' : 'none';
  }
}

function updateAIPauseButton(){
  const btn = document.getElementById('ai-pause-btn');
  if(btn){
    const anyAI = hasAnyAI();
    btn.style.display = anyAI ? '' : 'none';
    if(aiPaused){
      btn.innerHTML = '▶<br>繼續';
      btn.style.background = 'linear-gradient(180deg,#2a5a2a,#1a3a1a)';
      btn.style.borderColor = '#44ff88';
    } else {
      btn.innerHTML = '⏸<br>暫停';
      btn.style.background = '';
      btn.style.borderColor = '';
    }
  }
  updateAIStatusBar();
}

function toggleAIPause(){
  aiPaused = !aiPaused;
  updateAIPauseButton();
  if(!aiPaused) scheduleAICheck();
}

function stepAIOnce(){
  if(typeof gameOver !== 'undefined' && gameOver) return;
  if(window.__net && (window.__net.isHost || window.__net.isGuest)) return;
  if(!gameStarted) markGameStarted();
  const side = sideOfPlayerTurn();
  if(modeConfig[side] !== 'ai'){
    if(typeof showToast === 'function') showToast('目前輪到玩家操作');
    return;
  }
  if(aiRunning) return;
  aiRunning = true;
  updateAIStatusBar();
  try {
    aiTakeTurn();
  } catch(e) {
    console.error('[AI] stepAIOnce failed:', e);
    if(typeof showToast === 'function') showToast('AI 執行失敗：' + (e && e.message ? e.message : e));
  } finally {
    aiRunning = false;
    updateAIStatusBar();
  }
}

function applyModePreset(preset){
  if(preset === 'single-cao'){ modeConfig.cao = 'human'; modeConfig.anti = 'ai'; }
  else if(preset === 'single-anti'){ modeConfig.cao = 'ai'; modeConfig.anti = 'human'; }
  else if(preset === 'local-pvp'){ modeConfig.cao = 'human'; modeConfig.anti = 'human'; }
  else if(preset === 'ai-vs-ai'){ modeConfig.cao = 'ai'; modeConfig.anti = 'ai'; }
  else return;
  aiPaused = false;
  updateAIPauseButton();
  if(typeof openModeMenu === 'function') openModeMenu();
}

function setMode(side, type){
  if(side !== 'cao' && side !== 'anti') return;
  if(type !== 'human' && type !== 'ai') return;
  modeConfig[side] = type;
  aiPaused = false;
  updateAIPauseButton();
  if (typeof openModeMenu === 'function') openModeMenu();
}

function startModeGame(){
  if (typeof hideOnlineModal === 'function') hideOnlineModal();
  aiPaused = false;
  aiAwaitingAdvance = false;
  updateAIPauseButton();
  if (!gameStarted) markGameStarted();
  updateAIStatusBar();
  scheduleAICheck();
}

function scheduleAICheck(){ if (window.__isReplaying) return; setTimeout(maybeRunAI, 60); }
window.scheduleAICheck = scheduleAICheck;
window.__sideOfPlayerTurn = sideOfPlayerTurn;

function sideOfPlayerTurn(){
  // stateSequence[idx].color is the "first-player" coloring for this index.
  // If Cao is NOT the round's first player, flip the color.
  const baseColor = stateSequence[stateIndex].color;      // 'cao' | 'anti-cao'
  const actualColor = isCaoCaoTurn
    ? baseColor
    : (baseColor === 'cao' ? 'anti-cao' : 'cao');
  return actualColor === 'cao' ? 'cao' : 'anti';
}

/* ══════════════════════════════════════════════════════════════════
   AI battle resolution — runs a full combat round-by-round.

   Rule study (10.2.3 戰鬥):
     • 騎兵先攻      — cavalry strikes before infantry
     • 兵力決定骰數  — current HP = number of dice rolled
     • 骰點 ≤ 戰力    — each die ≤ combat = 1 damage
   Target-picking (per user spec):
     • Score = currentHP × combat  (expected damage output)
     • Highest score attacks first
     • Tie → smaller current HP attacks first
     • Tie → random pick
   ══════════════════════════════════════════════════════════════════ */

function pickAttackerByEV(candidates){
  if(!candidates || candidates.length === 0) return null;
  const scored = candidates.map(w => {
    const id = w.dataset.troop;
    const hp = troopState[id].hp;
    const cb = troopConfig[id].combat;
    return { w, hp, cb, ev: hp * cb };
  });
  const maxEV = Math.max(...scored.map(s => s.ev));
  const top = scored.filter(s => s.ev === maxEV);
  if(top.length === 1) return top[0].w;
  const minHp = Math.min(...top.map(s => s.hp));
  const smallest = top.filter(s => s.hp === minHp);
  if(smallest.length === 1) return smallest[0].w;
  return smallest[Math.floor(Math.random() * smallest.length)].w;
}

function collectBattleTroops(targetEl, wantInvader, invaderFaction){
  return Array.from(targetEl.querySelectorAll('.troop-wrapper')).filter(w => {
    if(w.classList.contains('in-pool')) return false;
    if(w.style.display === 'none') return false;
    const st = troopState[w.dataset.troop];
    if(!st || st.hp <= 0) return false;
    if(st.location !== targetEl.id) return false;
    const f = troopConfig[w.dataset.troop].faction;
    const isInv = (f === invaderFaction);
    return isInv === wantInvader;
  });
}

/* Return living enemies of `striker` in this battle. */
function aiLivingEnemiesOf(striker){
  if(!pendingBattle) return [];
  const { targetProvince, invaderFaction } = pendingBattle;
  const targetEl = document.getElementById(targetProvince);
  if(!targetEl) return [];
  const strikerFac = troopConfig[striker.dataset.troop].faction;
  const strikerIsInv = (strikerFac === invaderFaction);
  return Array.from(targetEl.querySelectorAll('.troop-wrapper')).filter(w => {
    if(w.classList.contains('in-pool')) return false;
    if(w.style.display === 'none') return false;
    const st = troopState[w.dataset.troop];
    if(!st || st.hp <= 0) return false;
    if(st.location !== targetEl.id) return false;
    const f = troopConfig[w.dataset.troop].faction;
    const isInv = (f === invaderFaction);
    return isInv !== strikerIsInv;
  });
}

/* Pick the next pip target: highest current-HP enemy.
   Tie → smaller maxHp (expendable unit eats it). Tie → random. */
function aiPickPipTarget(striker){
  const enemies = aiLivingEnemiesOf(striker);
  if(enemies.length === 0) return null;
  let maxHp = -1;
  for(const e of enemies){
    const h = troopState[e.dataset.troop].hp;
    if(h > maxHp) maxHp = h;
  }
  const top = enemies.filter(e => troopState[e.dataset.troop].hp === maxHp);
  if(top.length === 1) return top[0];
  let minMax = Infinity;
  for(const t of top){
    const m = troopState[t.dataset.troop].maxHp;
    if(m < minMax) minMax = m;
  }
  const smallest = top.filter(t => troopState[t.dataset.troop].maxHp === minMax);
  return smallest[Math.floor(Math.random() * smallest.length)];
}

/* One strike: roll `hp` dice, hit on ≤combat, apply each hit as one
   damage pip to the current highest-HP enemy. Re-evaluates after each pip. */
function applyAIStrike(attacker){
  const atkId = attacker.dataset.troop;
  const st = troopState[atkId];
  const cfg = troopConfig[atkId];
  if(!st || st.hp <= 0) return { dice: [], hits: 0, casualties: [] };

  const dice = [];
  let hits = 0;
  for(let i = 0; i < st.hp; i++){
    const roll = Math.floor(Math.random() * 6) + 1;
    dice.push(roll);
    if(roll <= cfg.combat) hits++;
  }

  const casualties = [];
  const fakeEvent = { stopPropagation(){} };
  for(let i = 0; i < hits; i++){
    const target = aiPickPipTarget(attacker);
    if(!target) break;
    const tid = target.dataset.troop;
    const before = troopState[tid].hp;
    changeTroopHp(tid, -1, fakeEvent);
    casualties.push({ victimId: tid, before, after: troopState[tid].hp });
  }

  if(typeof bigLogEvent === 'function'){
    bigLogEvent('battle_strike', {
      attackerId: atkId,
      attackerFaction: cfg.faction,
      attackerHp: st.hp,
      attackerCombat: cfg.combat,
      dice, hits, casualties
    });
  }
  return { dice, hits, casualties };
}
function aiConsumeStrategistFor(troopEl){
  const side = aiFactionSide(troopConfig[troopEl.dataset.troop].faction);
  const pool = aiAvailableStrategistsFor(side);
  if(pool.length > 0) pool[0].classList.add('flipped');
}
/* Build the alternating strike queue for ONE round.
   Cavalry phase: Defender, Attacker, Defender, Attacker, ...
   Infantry phase: Defender, Attacker, Defender, Attacker, ...
   Within a side, sort by current EV descending so the strongest strikes first. */
function aiBuildStrikeQueue(invaders, defenders){
  const isCav = w => !!troopConfig[w.dataset.troop].cavalry;
  const sortByEV = arr => arr.slice().sort((a, b) => {
    const ea = troopState[a.dataset.troop].hp * troopConfig[a.dataset.troop].combat;
    const eb = troopState[b.dataset.troop].hp * troopConfig[b.dataset.troop].combat;
    return eb - ea;
  });

  const defCav = sortByEV(defenders.filter(isCav));
  const invCav = sortByEV(invaders.filter(isCav));
  const defInf = sortByEV(defenders.filter(w => !isCav(w)));
  const invInf = sortByEV(invaders.filter(w => !isCav(w)));

  const queue = [];
  let i = 0, j = 0;
  while(i < defCav.length || j < invCav.length){
    if(i < defCav.length) queue.push(defCav[i++]);
    if(j < invCav.length) queue.push(invCav[j++]);
  }
  i = 0; j = 0;
  while(i < defInf.length || j < invInf.length){
    if(i < defInf.length) queue.push(defInf[i++]);
    if(j < invInf.length) queue.push(invInf[j++]);
  }
  return queue;
}

/* Strategist reroll — same heuristic as before, but the function takes one
   strike result and may reroll the same unit once. */
function aiMaybeRerollStrike(unit){
  const myHp = troopState[unit.dataset.troop].hp;
  const myMax = troopState[unit.dataset.troop].maxHp;
  const mySide = aiFactionSide(troopConfig[unit.dataset.troop].faction);
  if(aiAvailableStrategistsFor(mySide).length === 0) return;
  // Enemy about to die? Kill shot.
  const enemies = aiLivingEnemiesOf(unit);
  const oneHpTarget = enemies.some(e => troopState[e.dataset.troop].hp <= 1);
  const expected = myHp * troopConfig[unit.dataset.troop].combat / 6;
  if(oneHpTarget || (myHp * 2 <= myMax) || expected >= 1.5){
    aiConsumeStrategistFor(unit);
    applyAIStrike(unit);   // reroll
  }
}

/* One-round battle. Attackers retreat if any defender survives. */
function resolveBattleAI(){
  if(typeof pendingBattle === 'undefined' || !pendingBattle) return false;
  const { targetProvince, originProvince, invaderFaction } = pendingBattle;
  const targetEl = document.getElementById(targetProvince);
  if(!targetEl){ pendingBattle = null; hideRetreatButton(); return false; }

  const startInvaders = collectBattleTroops(targetEl, true, invaderFaction);
  const startDefenders = collectBattleTroops(targetEl, false, invaderFaction);
  if(startInvaders.length === 0 || startDefenders.length === 0){
    pendingBattle = null;
    hideRetreatButton();
    return true;
  }

  const queue = aiBuildStrikeQueue(startInvaders, startDefenders);

  for(const unit of queue){
    const st = troopState[unit.dataset.troop];
    if(!st || st.hp <= 0) continue;                 // died before its turn
    const result = applyAIStrike(unit);
    if(result.hits === 0) aiMaybeRerollStrike(unit);
    // Early exit if one side is wiped
    if(collectBattleTroops(targetEl, true, invaderFaction).length === 0) break;
    if(collectBattleTroops(targetEl, false, invaderFaction).length === 0) break;
  }

  // ── Resolve ──
  const defendersLeft = collectBattleTroops(targetEl, false, invaderFaction);
  const invadersLeft  = collectBattleTroops(targetEl, true,  invaderFaction);

  if(defendersLeft.length === 0){
    // Attackers win — they keep the province
    pendingBattle = null;
    hideRetreatButton();
    return true;
  }

  // Attackers retreat (all-or-nothing)
  const originEl = document.getElementById(originProvince);
  if(originEl){
    invadersLeft.forEach(w => {
      w.classList.remove('in-pool','in-external');
      w.style.setProperty('--offset-x','0px');
      w.style.setProperty('--offset-y','0px');
      originEl.appendChild(w);
      troopState[w.dataset.troop].location = originProvince;
      updateTroopRotation(w.dataset.troop);
    });
    layoutRegion(originProvince);
  }
  layoutRegion(targetProvince);
  recalcVP();
  pendingBattle = null;
  hideRetreatButton();
  scheduleAutoSave();
  return true;
}

function maybeRunAI(){
  if(aiRunning){
    // An AI action is already queued. Don't drop this check — come back.
    setTimeout(maybeRunAI, 120);
    return;
  }
  updateAIStatusBar();
  if(aiPaused) return;
  if(!gameStarted || gameOver) return;
  if(window.__net && (window.__net.isHost || window.__net.isGuest)) return;
  const kcOpen = typeof window.__isKangCaoOpen === 'function' && window.__isKangCaoOpen();
  const bmEl = document.getElementById('battle-modal');
  const bmOpen = !!(bmEl && bmEl.style.display !== 'none');
  if(aiAwaitingAdvance && !kcOpen && !bmOpen) return;  // ★ Allow AI to drive open Battle/KangCao UI!
  const side = sideOfPlayerTurn();
  if(modeConfig[side] !== 'ai' && !(hasAnyAI() && (kcOpen || bmOpen))) return;
  aiRunning = true;
  updateAIStatusBar();
  setTimeout(() => {
    try { aiTakeTurn(); }
    catch(e){ console.error('[AI]', e); }
    finally {
      aiRunning = false;
      updateAIStatusBar();
      // Always come back for the next step
      setTimeout(maybeRunAI, 120);
    }
  }, 500);
}

/* Which factions belong to the current AI's side? */
function aiFactionSide(faction){
  if (faction === 'caocao') return 'cao';
  if (document.querySelector('#content-liancao .chess-piece.piece-'+faction)) return 'cao';
  if (document.querySelector('#content-fancao .chess-piece.piece-'+faction))  return 'anti';
  return 'neutral';
}

/* Unused strategists that belong to a side (cao = caocao's 3; anti = any
   strategist whose faction is currently in 反曹). */
function aiAvailableStrategistsFor(side){
  const arr = [];
  document.querySelectorAll('.strategist-piece:not(.kc-strat-clone)').forEach(s => {
    if(s.id === 'emperor-piece') return;
    if(s.classList.contains('flipped')) return;
    const fac = s.dataset && s.dataset.faction;
    if(!fac) return;
    if(side === 'cao' && fac === 'caocao') arr.push(s);
    else if(side === 'anti' && fac !== 'caocao'
            && document.querySelector('#content-fancao .chess-piece.piece-'+fac)){
      arr.push(s);
    }
  });
  return arr;
}

/* Expected hits per strike — hp dice, each hits on a roll ≤ combat.
   With `s` strategists available, a whiff gets rerolled up to s times.
   Small troops (low hp×combat) get a bigger relative boost, matching the
   user's intuition: a 1-HP combat-2 troop whiffs 2/3 of the time, so its
   reroll is worth far more than a 5-combat veteran's. */
function aiExpectedHits(hp, combat, stratCount){
  if(hp <= 0) return 0;
  const base = hp * combat / 6;
  if(stratCount <= 0) return base;
  const pMiss = Math.pow((6 - combat) / 6, hp);   // P(0 hits in one strike)
  if(pMiss <= 0 || pMiss >= 1) return base;
  // Geometric series: E × (1 + p + p² + … + p^s)
  const factor = (1 - Math.pow(pMiss, stratCount + 1)) / (1 - pMiss);
  return base * factor;
}

/* Deterministic expected-value duel.

   Rules from the codebase:
     • Cavalry strikes first (else attacker strikes first)
     • Each side rolls CURRENT HP dice, each ≤combat lands 1 damage
     • Strategists reroll whiffs
   Because each side's expected damage depends on its live HP, we iterate
   round by round until someone hits 0 (or 20 rounds to bail out).

   Returns: { attackerHP, defenderHP, winner, spentStratsA, spentStratsD }
*/
function aiSimulateDuel(atkHp, atkCb, atkCav, atkStrats,
                        defHp, defCb, defCav, defStrats){
  let a = atkHp, d = defHp;
  const atkFirst = atkCav || !defCav;
  let spentA = 0, spentD = 0;
  let guard = 0;
  while(a > 0 && d > 0 && guard++ < 20){
    if(atkFirst){
      // Attacker strikes
      const aStrats = atkStrats - spentA;
      const used = Math.min(1, aStrats);
      const pMiss = Math.pow((6 - atkCb) / 6, a);
      const dmg = aiExpectedHits(a, atkCb, used);
      if(used > 0 && pMiss > 0) spentA += pMiss;   // expected strategist use
      d = Math.max(0, d - dmg);
      if(d <= 0) break;
      // Defender strikes back
      const dStrats = defStrats - spentD;
      const usedD = Math.min(1, dStrats);
      const pMissD = Math.pow((6 - defCb) / 6, d);
      const dmgD = aiExpectedHits(d, defCb, usedD);
      if(usedD > 0 && pMissD > 0) spentD += pMissD;
      a = Math.max(0, a - dmgD);
    } else {
      // Defender strikes first
      const dStrats = defStrats - spentD;
      const usedD = Math.min(1, dStrats);
      const pMissD = Math.pow((6 - defCb) / 6, d);
      const dmgD = aiExpectedHits(d, defCb, usedD);
      if(usedD > 0 && pMissD > 0) spentD += pMissD;
      a = Math.max(0, a - dmgD);
      if(a <= 0) break;
      // Attacker strikes back
      const aStrats = atkStrats - spentA;
      const used = Math.min(1, aStrats);
      const pMiss = Math.pow((6 - atkCb) / 6, a);
      const dmg = aiExpectedHits(a, atkCb, used);
      if(used > 0 && pMiss > 0) spentA += pMiss;
      d = Math.max(0, d - dmg);
    }
  }
  return {
    attackerHP: a, defenderHP: d,
    winner: (a > 0 && d <= 0) ? 'attacker'
          : (d > 0 && a <= 0) ? 'defender'
          : 'stalemate',
    spentStratsA: spentA, spentStratsD: spentD
  };
}

/* ══════════════════════════════════════════════════════════════════
   AI decision-making (log-driven rework)

   Key improvements over the old first-valid-action picker:
     • Attack only when the EV favours us, avoiding suicidal dives.
     • Deploy to FRONTIER provinces (those bordering an enemy).
     • Consolidate — move a lone troop toward a friendly concentration.
     • Heal only when hp < half (don't waste actions on light damage).
     • 拉攏 priority is lower — diplomacy only when no military action.
   ══════════════════════════════════════════════════════════════════ */

/* Which provinces are controlled by this side? */
function aiOwnedProvinces(side){
  const owned = [];
  for(const pid of Object.keys(PROVINCE_ADJ)){
    const ctrl = getProvinceController(pid);
    if(ctrl === null) continue;
    if(aiFactionSide(ctrl) === side) owned.push(pid);
  }
  return owned;
}

/* Frontier = we own it AND a neighbour is enemy-controlled. */
function aiFrontierProvinces(side){
  return aiOwnedProvinces(side).filter(pid =>
    (PROVINCE_ADJ[pid] || []).some(n => {
      const nc = getProvinceController(n);
      if(nc === null) return false;
      const ns = aiFactionSide(nc);
      return ns !== side && ns !== 'neutral';
    })
  );
}

/* Is this province currently empty of enemy troops we'd have to fight? */
function aiProvinceIsSafe(targetId, myFaction){
  const el = document.getElementById(targetId);
  if(!el) return false;
  const troops = Array.from(el.querySelectorAll('.troop-wrapper'))
    .filter(w => !w.classList.contains('in-pool') && w.style.display !== 'none');
  if(troops.length === 0) return true;
  return troops.every(w => {
    const f = troopConfig[w.dataset.troop].faction;
    return f === myFaction || isAllyOf(myFaction, f);
  });
}

/* Would attacking `targetId` with `attackerId` likely win?
   Runs a deterministic EV duel including strategist rerolls and the
   defender's expected counter-damage. */
function aiWouldWinBattle(attackerId, targetId){
  const atkSt = troopState[attackerId];
  const atkCfg = troopConfig[attackerId];
  if(!atkSt || atkSt.hp <= 0) return { win:false, margin:-Infinity };
  const targetEl = document.getElementById(targetId);
  if(!targetEl) return { win:false, margin:-Infinity };

  const defenders = Array.from(targetEl.querySelectorAll('.troop-wrapper'))
    .filter(w => !w.classList.contains('in-pool') && w.style.display !== 'none');
  const myFac = atkCfg.faction;
  const enemies = defenders.filter(w => {
    const f = troopConfig[w.dataset.troop].faction;
    return f !== myFac && !isAllyOf(myFac, f);
  });

  // Empty or all-allied province → free win
  if(enemies.length === 0) return { win:true, margin:1000, free:true };

  // Pick the single strongest defender (matches resolveBattleAI's EV picker)
  const def = pickAttackerByEV(enemies);
  if(!def) return { win:false, margin:-Infinity };
  const defId = def.dataset.troop;
  const defSt = troopState[defId];
  const defCfg = troopConfig[defId];
  if(!defSt || defSt.hp <= 0) return { win:true, margin:1000 };

  const mySide  = aiFactionSide(myFac);
  const defSide = aiFactionSide(defCfg.faction);
  const myStrats  = aiAvailableStrategistsFor(mySide).length;
  const defStrats = aiAvailableStrategistsFor(defSide).length;

  // One-round EV: sum expected hits on each side, account for the
  // alternating queue so a unit killed before its turn deals 0 damage.
  // This is a deterministic approximation (no randomness).
  const isCavW = w => !!troopConfig[w.dataset.troop].cavalry;
  const attackers = [atkSt && { id: attackerId, hp: atkSt.hp, cb: atkCfg.combat, cav: atkCfg.cavalry }].filter(Boolean);
  const defenderList = enemies.map(e => {
    const eid = e.dataset.troop;
    return { id: eid, hp: troopState[eid].hp, cb: troopConfig[eid].combat, cav: troopConfig[eid].cavalry };
  });

  // Build the queue (unit ids only, sorted within side by EV desc)
  const sortEV = a => a.slice().sort((x, y) => (y.hp * y.cb) - (x.hp * x.cb));
  const dCav = sortEV(defenderList.filter(u => u.cav));
  const aCav = sortEV(attackers.filter(u => u.cav));
  const dInf = sortEV(defenderList.filter(u => !u.cav));
  const aInf = sortEV(attackers.filter(u => !u.cav));
  const queue = [];
  let ii = 0, jj = 0;
  while(ii < dCav.length || jj < aCav.length){
    if(ii < dCav.length) queue.push({ u: dCav[ii++], side: 'D' });
    if(jj < aCav.length) queue.push({ u: aCav[jj++], side: 'A' });
  }
  ii = 0; jj = 0;
  while(ii < dInf.length || jj < aInf.length){
    if(ii < dInf.length) queue.push({ u: dInf[ii++], side: 'D' });
    if(jj < aInf.length) queue.push({ u: aInf[jj++], side: 'A' });
  }

  // Mutable HP state for the sim
  const hp = {};
  [...attackers, ...defenderList].forEach(u => { hp[u.id] = u.hp; });

  const applyPips = (strikerSide, pips) => {
    for(let i = 0; i < pips; i++){
      // Highest-HP enemy of the striker's side
      const enemiesList = strikerSide === 'A' ? defenderList : attackers;
      let best = null, bestHp = -1;
      for(const e of enemiesList){
        if(hp[e.id] > bestHp){ bestHp = hp[e.id]; best = e; }
      }
      if(!best || bestHp <= 0) return;
      hp[best.id] = Math.max(0, hp[best.id] - 1);
    }
  };

  for(const entry of queue){
    if(hp[entry.u.id] <= 0) continue;
    const expected = hp[entry.u.id] * entry.u.cb / 6;
    applyPips(entry.side, Math.round(expected));
  }

  const atkAlive = attackers.some(u => hp[u.id] > 0);
  const defAlive = defenderList.some(u => hp[u.id] > 0);
  const win = atkAlive && !defAlive;
  const attackerSurvivors = attackers.filter(u => hp[u.id] > 0).length;
  const margin = win ? attackerSurvivors : -defenderList.filter(u => hp[u.id] > 0).length;
  const ourRemain = attackerSurvivors;

  return {
    win,
    margin,
    ourRemain,
    theirRemain: defenderList.filter(u => hp[u.id] > 0).length,
    extraEnemies: enemies.length - 1,
    free: false
  };
}


/* Group-attacker version of aiWouldWinBattle. Evaluates whether the combined
   strike queue of N friendly troops (all in `groupIds`, all able to reach
   `destId`) can clear the defenders standing in `destId`.

   Mirrors aiWouldWinBattle's EV approximation exactly:
     • Cavalry strikes before infantry
     • Within a side, units are ordered by current EV (hp × combat), highest first
     • Each unit contributes round(hp × combat / 6) damage pips in queue order
     • A unit killed before its turn contributes zero
   The only difference from aiWouldWinBattle is that attackers is a list
   instead of a single unit. */
function aiWouldWinBattleGroup(groupIds, destId){
  const targetEl = document.getElementById(destId);
  if(!targetEl) return null;

  const attackers = [];
  for(const tid of groupIds){
    const st = troopState[tid];
    const cfg = troopConfig[tid];
    if(!st || !cfg || st.hp <= 0) continue;
    attackers.push({ id:tid, hp:st.hp, cb:cfg.combat, cav:!!cfg.cavalry,
                     faction:cfg.faction });
  }
  if(attackers.length === 0) return null;

  const myFac = attackers[0].faction;
  const defenders = [];
  Array.from(targetEl.querySelectorAll('.troop-wrapper')).forEach(w => {
    if(w.classList.contains('in-pool')) return;
    if(w.style.display === 'none') return;
    const tid = w.dataset.troop;
    const st = troopState[tid];
    const cfg = troopConfig[tid];
    if(!st || !cfg || st.hp <= 0) return;
    if(st.location !== destId) return;
    if(cfg.faction === myFac || isAllyOf(myFac, cfg.faction)) return;
    defenders.push({ id:tid, hp:st.hp, cb:cfg.combat, cav:!!cfg.cavalry });
  });

  if(defenders.length === 0){
    return { win:true, margin:1000, ourRemain:attackers.length,
             theirRemain:0, free:true };
  }

  const sortEV = arr => arr.slice().sort((x, y) => (y.hp * y.cb) - (x.hp * x.cb));
  const dCav = sortEV(defenders.filter(u => u.cav));
  const aCav = sortEV(attackers.filter(u => u.cav));
  const dInf = sortEV(defenders.filter(u => !u.cav));
  const aInf = sortEV(attackers.filter(u => !u.cav));

  const queue = [];
  let ii = 0, jj = 0;
  while(ii < dCav.length || jj < aCav.length){
    if(ii < dCav.length) queue.push({ u:dCav[ii++], side:'D' });
    if(jj < aCav.length) queue.push({ u:aCav[jj++], side:'A' });
  }
  ii = 0; jj = 0;
  while(ii < dInf.length || jj < aInf.length){
    if(ii < dInf.length) queue.push({ u:dInf[ii++], side:'D' });
    if(jj < aInf.length) queue.push({ u:aInf[jj++], side:'A' });
  }

  const hp = {};
  attackers.forEach(u => { hp[u.id] = u.hp; });
  defenders.forEach(u => { hp[u.id] = u.hp; });

  for(const entry of queue){
    if(hp[entry.u.id] <= 0) continue;
    const list = (entry.side === 'A') ? defenders : attackers;
    let pips = Math.round(hp[entry.u.id] * entry.u.cb / 6);
    while(pips-- > 0){
      let best = null, bestHp = -1;
      for(const e of list){
        if(hp[e.id] > bestHp){ bestHp = hp[e.id]; best = e; }
      }
      if(!best || bestHp <= 0) break;
      hp[best.id] = Math.max(0, hp[best.id] - 1);
    }
  }

  const atkAlive = attackers.some(u => hp[u.id] > 0);
  const defAlive = defenders.some(u => hp[u.id] > 0);
  const win = atkAlive && !defAlive;
  const ourRemain   = attackers.filter(u => hp[u.id] > 0).length;
  const theirRemain = defenders.filter(u => hp[u.id] > 0).length;
  const margin = win ? ourRemain : -theirRemain;

  return { win, margin, ourRemain, theirRemain, free:false };
}

function pickAIActionForSide(side){
  const frontier = new Set(aiFrontierProvinces(side));

  // ── 0. Anti-Cao opportunity raid ─────────────────────────────────
  // When the opposing side has zero available strategists, they can't
  // reroll a whiff. That's the ideal window to grab a lightly defended
  // province — e.g. 張揚 stealing an emptied 陳留.
  const enemySide = side === 'cao' ? 'anti' : 'cao';
  const enemyStrats = aiAvailableStrategistsFor(enemySide).length;
  if(enemyStrats === 0){
    for(const id in troopState){
      const st = troopState[id];
      if(!st || !st.location || !st.location.startsWith('region-')) continue;
      if(st.hp <= 1) continue;
      if(aiFactionSide(troopConfig[id].faction) !== side) continue;
      const reach = computeReachableProvinces(st.location, troopConfig[id].faction);
      for(const dest of reach){
        if(dest === st.location) continue;
        const targetEl = document.getElementById(dest);
        if(!targetEl) continue;
        const defenders = Array.from(targetEl.querySelectorAll('.troop-wrapper')).filter(w =>
          !w.classList.contains('in-pool') && w.style.display !== 'none');
        // Empty or 1 weak defender → raid
        if(defenders.length === 0){
          return { type:'move', troopId:id, provinceId:dest, intent:'raid' };
        }
        if(defenders.length === 1){
          const dId = defenders[0].dataset.troop;
          const dSt = troopState[dId];
          const dCfg = troopConfig[dId];
          // Only raid if we out-EV the defender heavily (no reroll protection for them)
          const myEV = st.hp * troopConfig[id].combat;
          const defEV = dSt.hp * dCfg.combat;
          if(myEV >= defEV * 1.8){
            return { type:'move', troopId:id, provinceId:dest, intent:'raid' };
          }
        }
      }
    }
  }

  // ── 1. Favorable attacks (ranked by expected remaining HP, then margin)
  const attackOptions = [];
  const seenTargets = new Set();
  for(const id in troopState){
    const st = troopState[id];
    if(!st || !st.location || !st.location.startsWith('region-')) continue;
    if(st.hp <= 1) continue;
    if(aiFactionSide(troopConfig[id].faction) !== side) continue;
    const reachable = computeReachableProvinces(st.location, troopConfig[id].faction);
    for(const dest of reachable){
      if(dest === st.location) continue;
      if(seenTargets.has(dest)) continue;
      seenTargets.add(dest);

      const ctrl = getProvinceController(dest);
      if(ctrl !== null && aiFactionSide(ctrl) === side
         && aiProvinceIsSafe(dest, troopConfig[id].faction)) continue;

      // ★ Group ONLY by SAME faction + SAME origin province, max 2 troops per attack
      const byOriginFaction = new Map();
      for(const oid in troopState){
        const ost = troopState[oid];
        if(!ost || !ost.location || !ost.location.startsWith('region-')) continue;
        if(ost.hp <= 1) continue;
        const oFac = troopConfig[oid].faction;
        if(aiFactionSide(oFac) !== side) continue;
        const r = computeReachableProvinces(ost.location, oFac);
        if(!r.has(dest)) continue;
        const key = oFac + '|' + ost.location;
        if(!byOriginFaction.has(key)) byOriginFaction.set(key, []);
        byOriginFaction.get(key).push(oid);
      }
      for(const [, ids] of byOriginFaction){
        ids.sort((a, b) => ((troopState[b].hp * (troopConfig[b].combat || 2)) - (troopState[a].hp * (troopConfig[a].combat || 2))));
        const group = ids.slice(0, 2);
        if(group.length === 0) continue;
        const result = aiWouldWinBattleGroup(group, dest);
        if(!result || !result.win) continue;

        const frontierBonus = frontier.has(dest) ? 3 : 0;
        const vpBonus = (PROVINCE_RESOURCES[dest] || 0) * 2.5;
        const score = (result.ourRemain || 0)
                    + (result.margin || 0) * 0.5
                    + frontierBonus + vpBonus
                    + Math.random() * 0.5;
        attackOptions.push({
          troopIds: group, provinceId: dest,
          margin: result.margin || 0,
          ourRemain: result.ourRemain || 0,
          score
        });
      }
    }
  }  
if(attackOptions.length > 0){
  attackOptions.sort((a,b) => b.score - a.score);
  const best = attackOptions[0];
  return { type:'moveGroup', troopIds: best.troopIds,
           provinceId: best.provinceId, intent:'attack', plan: best };
}

  // ── 2. Deploy available troops to frontier provinces
  // 遊戲外部隊 is not recruitable → only the 'available' pool counts
  for(const id in troopState){
    const st = troopState[id];
    if(!st) continue;
    if(st.location !== 'available') continue;
    if(aiFactionSide(troopConfig[id].faction) !== side) continue;
    const reachable = computePoolReachableProvinces(troopConfig[id].faction);
    if(reachable.size === 0) continue;
    const picks = [...reachable];
    const front = picks.find(r => frontier.has(r));
    return { type:'deploy', troopId: id, provinceId: front || picks[0] };
  }

  // ── 3. Heal badly wounded troops (< half HP)
  let bestHeal = null, worstRatio = 1.0;
  for(const id in troopState){
    const st = troopState[id];
    if(!st || !st.location || !st.location.startsWith('region-')) continue;
    if(st.hp <= 0 || st.hp >= st.maxHp) continue;
    if(st.hp * 2 > st.maxHp) continue;                       // skip light damage
    if(aiFactionSide(troopConfig[id].faction) !== side) continue;
    const ratio = st.hp / st.maxHp;
    if(ratio < worstRatio){ worstRatio = ratio; bestHeal = id; }
  }
  if(bestHeal) return { type:'heal', troopId: bestHeal };

  // ── 3b. Cao only: pull a 中立 piece to 聯曹 when nothing else helps.
  // Rationale: getting allies first lets Cao use 獻帝 to trade HP
  // without losing Cao troops — an ally absorbs the counterattack.
  if(side === 'cao' && attackOptions.length === 0){
    const neutrals = document.querySelectorAll('#content-zhongli .chess-piece');
    for(const piece of neutrals){
      const fac = getFactionFromPiece(piece);
      if(!fac) continue;
      // Is this piece flagged as "should be Cao-aligned"?
      // (Rough proxy: if the piece's army is weak we'd rather have it neutral,
      // but for Cao's shield strategy, any 中立 → 聯曹 is fine.)
      const destArea = document.querySelector('#content-liancao .piece-area');
      if(destArea && destArea.children.length < 4){
        return { type:'laliang', piece, destId:'content-liancao' };
      }
    }
  }

// ── 4. Consolidate — only move toward a real target.
// Never shuffle randomly between two safe provinces (that caused A↔B oscillation).
for(const id in troopState){
  const st = troopState[id];
  if(!st || !st.location || !st.location.startsWith('region-')) continue;
  if(aiFactionSide(troopConfig[id].faction) !== side) continue;
  const reachable = computeReachableProvinces(st.location, troopConfig[id].faction);
  const options = [...reachable].filter(r => r !== st.location);

  for(const dest of options){
    const ctrl = getProvinceController(dest);
    // Only step into a province we already control or that is empty
    if(ctrl !== null && aiFactionSide(ctrl) !== side) continue;

    // Only worth moving if `dest` is adjacent to a province we don't control
    // (i.e., we're staging toward a future attack).
    const adj = PROVINCE_ADJ[dest] || [];
    const useful = adj.some(n => {
      if(n === st.location) return false;         // don't just undo
      const nc = getProvinceController(n);
      if(nc === null) return true;                // empty → future target
      const ns = aiFactionSide(nc);
      return ns !== side && ns !== 'neutral';     // enemy-held
    });
    if(useful){
      return { type:'move', troopId: id, provinceId: dest, intent:'consolidate' };
    }
  }
}
// No useful consolidation → fall through to 拉攏 / advance.

  // ── 5. 拉攏 — last resort
  for(const piece of document.querySelectorAll('.chess-piece:not(.kc-chess-clone)')){
    const srcContent = piece.parentElement && piece.parentElement.closest('.diplo-content');
    if(!srcContent || srcContent.id === 'eliminated-content') continue;
    const faction = getFactionFromPiece(piece);
    if(!faction) continue;
    const srcId = srcContent.id;
    let destId = null;
    if(side === 'anti'){
      if(srcId === 'content-liancao') destId = 'content-zhongli';
      else if(srcId === 'content-zhongli') destId = 'content-fancao';
    } else {
      if(srcId === 'content-fancao') destId = 'content-zhongli';
      else if(srcId === 'content-zhongli') destId = 'content-liancao';
    }
    if(!destId) continue;
    const destArea = document.getElementById(destId) &&
                     document.getElementById(destId).querySelector('.piece-area');
    if(destArea && destArea.children.length < 4){
      return { type:'laliang', piece, destId };
    }
  }

  return { type:'advance' };
}

/* AI uses a strategist to reroll the 抗曹 dice if the current roll
   helps the enemy more than the AI's own side. */
function aiTryRerollKangCao(){
  if(!aiShouldRerollKangCao()) return false;
  const side = sideOfPlayerTurn();
  // Pick the first unused strategist whose side matches
  const strats = Array.from(document.querySelectorAll('.strategist-piece:not(.kc-strat-clone)'))
    .filter(s => s.id !== 'emperor-piece' && !s.classList.contains('flipped'));
  const mine = strats.filter(s => {
    const fac = s.dataset && s.dataset.faction;
    if(side === 'cao') return fac === 'caocao';
    // anti — any faction currently in 反曹
    if(fac === 'caocao') return false;
    return !!document.querySelector('#content-fancao .chess-piece.piece-'+fac);
  });
  if(mine.length === 0) return false;
  const s = mine[0];
  s.click();                                    // flips + glows 抗曹 button
  setTimeout(()=>{
    const btn = document.getElementById('kangcao-btn');
    if(btn && (btn.classList.contains('reroll-cao') || btn.classList.contains('reroll-anti'))){
      rollKangCao();
    }
    setTimeout(()=>scheduleAICheck(), 700);
  }, 200);
  return true;
}
function aiShouldRerollKangCao(){
  const dice = document.querySelectorAll('.dice');
  if(dice.length < 2) return false;
  const v1 = parseInt(dice[0].dataset.value) || 1;
  const v2 = parseInt(dice[1].dataset.value) || 1;
  const side = sideOfPlayerTurn();
  let friendCount = 0, enemyCount = 0;
  document.querySelectorAll('.chess-piece:not(.kc-chess-clone)').forEach(piece => {
    const icon = piece.querySelector('.dice-icon');
    if(!icon) return;
    const v = parseInt(icon.dataset.dice);
    if(v !== v1 && v !== v2) return;
    const srcContent = piece.parentElement && piece.parentElement.closest('.diplo-content');
    if(!srcContent || srcContent.id === 'eliminated-content') return;
    const fac = getFactionFromPiece(piece);
    if(!fac) return;
    const isFriend = (aiFactionSide(fac) === side);
    if(srcContent.id === 'content-fancao'){
      // Already 反曹 — the roll forces a 徵召. Friend if it's our faction.
      if(isFriend) friendCount++; else enemyCount++;
    } else {
      // Movable — will move toward 反曹, hurting whoever is at 聯曹 / helping the opposite side
      if(isFriend) enemyCount++;   // our piece moving down = bad for us
      else friendCount++;          // enemy piece moving down = good for us
    }
  });
  return friendCount <= enemyCount;
}


/* ── Human-like AI UI click helper with strict single-flight lock (v1.23) ── */
let _aiClickInFlight = false;
function aiVisualClick(el, delayAfterMs = 680){
  if(!el || _aiClickInFlight) return false;
  _aiClickInFlight = true;
  el.classList.add('ai-click-pulse');
  setTimeout(()=>{
    try { el.classList.remove('ai-click-pulse'); } catch(e){}
    try { el.click(); } catch(e){ console.warn('[ai] click failed:', e); }
    setTimeout(()=>{
      _aiClickInFlight = false;
      scheduleAICheck();
    }, delayAfterMs);
  }, 320);
  return true;
}

function aiStepKangCaoModal(){
  const modal = document.getElementById('kangcao-modal');
  if(!modal || modal.style.display === 'none') return false;
  const kcStep = typeof window.__getKangCaoStep === 'function' ? window.__getKangCaoStep() : null;

  // 1. Roll button (belongs to Anti-Cao AI whenever modeConfig.anti === 'ai')
  const rollBtn = modal.querySelector('#kangcao-dice-area button.primary');
  if(rollBtn && !rollBtn.disabled){
    if(modeConfig.anti === 'ai') return aiVisualClick(rollBtn, 850);
    return false;
  }

  // 2. Reroll prompt: ONLY drive ask_cao when Cao is AI, and ask_anti when Anti is AI!
  const rerollPrompt = modal.querySelector('.kc-reroll-prompt');
  if(rerollPrompt){
    if(kcStep === 'ask_cao' && modeConfig.cao !== 'ai') return false;
    if(kcStep === 'ask_anti' && modeConfig.anti !== 'ai') return false;
    const strats = Array.from(rerollPrompt.querySelectorAll('.kc-strat-wrap'));
    const passBtn = rerollPrompt.querySelector('.kangcao-pass-btn');
    if(strats.length > 0 && Math.random() < 0.25){
      return aiVisualClick(strats[Math.floor(Math.random() * strats.length)], 900);
    }
    if(passBtn) return aiVisualClick(passBtn, 620);
    return false;
  }

  // 3. Resolution / Recruit choices belong to Anti-Cao
  if(modeConfig.anti !== 'ai') return false;

  const recruitBtn = modal.querySelector('.kc-recruit-actions button.primary');
  if(recruitBtn) return aiVisualClick(recruitBtn, 720);

  // 4. Pick an enabled diplomacy piece (Rule 9 priority already enforced by UI)
  const pieces = Array.from(modal.querySelectorAll('.kc-piece-wrap:not(.is-disabled):not(.is-locked)'));
  if(pieces.length > 0){
    const pick = pieces[Math.floor(Math.random() * pieces.length)];
    return aiVisualClick(pick, 720);
  }

  // 5. Fallback: pass / close
  const passAll = modal.querySelector('#kangcao-footer-actions .kangcao-pass-btn');
  if(passAll) return aiVisualClick(passAll, 620);
  const closeBtn = modal.querySelector('.kangcao-close-btn');
  if(closeBtn) return aiVisualClick(closeBtn, 500);
  return false;
}

function aiStepBattleModal(){
  const modal = document.getElementById('battle-modal');
  if(!modal || modal.style.display === 'none') return false;

  // 1. Battle done → click close / confirm retreat button
  const closeBtn = document.getElementById('battle-close-btn');
  if(closeBtn && closeBtn.style.display !== 'none') return aiVisualClick(closeBtn, 750);

  // 2. Pick striker (glowing eligible piece)
  const striker = modal.querySelector('.battle-piece-slot.is-ai-eligible .battle-piece-stage, .battle-piece-slot.is-eligible .battle-piece-stage');
  if(striker) return aiVisualClick(striker, 650);

  // 3a. Before clicking 確認結果, let AI smartly spend a Rule 11 strategist reroll if valuable
  const primaryBtn = modal.querySelector('#battle-dice-area button.battle-action-btn.primary');
  if(primaryBtn && !primaryBtn.disabled && primaryBtn.textContent.includes('確認')){
    if(typeof window.__battleTryAIReroll === 'function' && window.__battleTryAIReroll()){
      setTimeout(()=>scheduleAICheck(), 900);
      return true;
    }
  }

  // 3b. Before AI auto-confirms dice, pause if the opposing HUMAN side has an unflipped strategist & a hit to reroll!
  if(primaryBtn && !primaryBtn.disabled && primaryBtn.textContent.includes('確認')){
    if(typeof window.__shouldPauseForHumanBattleReroll === 'function' && window.__shouldPauseForHumanBattleReroll()){
      return false;
    }
  }
  if(primaryBtn && !primaryBtn.disabled) return aiVisualClick(primaryBtn, 850);

  // 4. Assign damage (click highlighted highest-HP enemy target)
  const dmgTarget = modal.querySelector('.battle-piece-slot.is-damage-target .battle-piece-stage');
  if(dmgTarget) return aiVisualClick(dmgTarget, 650);

  // 5. Fallback: click any minus button on a damage-target slot
  const minusBtn = modal.querySelector('.battle-piece-slot.is-damage-target .troop-buttons button:last-child');
  if(minusBtn) return aiVisualClick(minusBtn, 650);

  return false;
}

function aiTakeTurn(){
  if(!gameStarted || gameOver) return;
  if(aiPaused) return;
  // Never start another action while a visual click animation/delay is already pending!
  if(_aiClickInFlight) return;

  // ── 0a. Drive closable 抗曹判定 pop-out visibly like a human (always return while open!)
  if(typeof window.__isKangCaoOpen === 'function' && window.__isKangCaoOpen()
     && (modeConfig.cao === 'ai' || modeConfig.anti === 'ai')){
    aiStepKangCaoModal();
    return;
  }

  // ── 0b. Drive Battle UI visibly — in AI vs AI drive both sides; in Human vs AI drive only the AI's own side!
  {
    const bm = document.getElementById('battle-modal');
    if(bm && bm.style.display !== 'none'){
      const isBothAI = modeConfig.cao === 'ai' && modeConfig.anti === 'ai';
      const activeBattleSide = typeof window.__getBattleActiveSide === 'function' ? window.__getBattleActiveSide() : null;
      const shouldAIDriveBattle = isBothAI || (activeBattleSide && modeConfig[activeBattleSide] === 'ai');
      if(shouldAIDriveBattle){
        aiStepBattleModal();
      } else if(typeof window.__battleTryAIReroll === 'function'){
        // Human is active striker, but let opposing AI side spend its own Rule 11 strategist reroll!
        window.__battleTryAIReroll();
      }
      return; // ALWAYS pause outer turn loop while Battle UI is open
    }
  }

  if(modeConfig[sideOfPlayerTurn()] !== 'ai') return;

  // ── 0c. If pendingBattle exists in AI vs AI without modal open, OPEN the Battle UI visibly!
  if(typeof pendingBattle !== 'undefined' && pendingBattle
     && modeConfig.cao === 'ai' && modeConfig.anti === 'ai'){
    const bm = document.getElementById('battle-modal');
    if(bm && bm.style.display !== 'none'){
      if(aiStepBattleModal()) return;
    }
    if(typeof window.openBattleUI === 'function'){
      window.openBattleUI(pendingBattle);
      const bmAfter = document.getElementById('battle-modal');
      if(bmAfter && bmAfter.style.display !== 'none'){
        scheduleAICheck();
        return;
      }
    }
    // Only fall back to silent auto-resolve if Battle UI could not open
    resolveBattleAI();
    scheduleAICheck();
    return;
  }


/* ── Execute action chosen by multi-ply lookahead AI (js/ai.js, v1.18) ── */
function aiExecuteLookaheadAction(action){
  if(!action || action.type === 'pass') return false;
  cancelAutoAdvance();
  aiLastActionText = aiFormatActionSummary(action);
  if(typeof window.__aiChatSpeak === 'function'){
    const _side = sideOfPlayerTurn();
    const _quips = action.type === 'attack'
      ? [`🔥 出兵！${aiLastActionText}`, `⚔️ 趁虛而入：${aiLastActionText}`, `休走！${aiLastActionText}`]
      : (action.type === 'diplo'
        ? [`🤔 謀略拉攏：${aiLastActionText}`, `👍 合縱連橫：${aiLastActionText}`]
        : (action.type === 'heal'
          ? [`🛡️ 整軍備戰：${aiLastActionText}`, `👍 ${aiLastActionText}`]
          : [`${aiLastActionText}`]));
    const _msg = _quips[Math.floor(Math.random() * _quips.length)];
    window.__aiChatSpeak(_side, _msg);
  }
  if(action.type === 'diplo'){
    const piece = document.querySelector('.chess-piece.piece-' + action.faction + ':not(.kc-chess-clone)');
    const srcContent = piece?.parentElement?.closest('.diplo-content');
    const fromArea = srcContent ? srcContent.id : 'unknown';
    const destId = action.to === 'liancao' ? 'content-liancao' : (action.to === 'zhongli' ? 'content-zhongli' : 'content-fancao');
    const destArea = document.getElementById(destId)?.querySelector('.piece-area');
    if(!piece || !destArea || destArea.children.length >= 4) return false;
    const _dfr = piece.getBoundingClientRect();
    destArea.appendChild(piece);
    const _dlr = piece.getBoundingClientRect();
    piece.classList.add('flipped');
    if(typeof updateDiploHeights === 'function') updateDiploHeights();
    if(window.__fx){
      const _sCol = action.to === 'liancao' ? '#2563eb' : (action.to === 'fancao' ? '#dc2626' : '#d97706');
      const _sLbl = action.to === 'liancao' ? '聯' : (action.to === 'fancao' ? '反' : '中');
      window.__fx.playSfx('diplo');
      window.__fx.ripple(piece, _sCol);
      if(window.__fx.afterimage) window.__fx.afterimage(_dfr, _dlr, piece, _sCol);
      if(window.__fx.stampSeal) window.__fx.stampSeal(piece, _sLbl, _sCol);
    }
    if(typeof bigLogEvent === 'function'){
      bigLogEvent('diplo_move', { faction: action.faction, from: fromArea, to: destId, side: sideOfPlayerTurn() });
    }
    if(typeof scheduleAutoSave === 'function') scheduleAutoSave();
    cancelAutoAdvance();
    advanceRoundState();
    return true;
  }
  if(action.type === 'heal'){
    changeTroopHp(action.troopId, 1, { stopPropagation() {} });
    cancelAutoAdvance(); // prevent changeTroopHp's 800ms timer from double-advancing & skipping human turn
    advanceRoundState();
    return true;
  }
  if(action.type === 'deploy'){
    const w = document.getElementById('tw-' + action.troopId);
    const p = document.getElementById(action.target);
    if(!w || !p) return false;
    dropTroopOnProvince(w, p, true);
    if(window.__fx){ window.__fx.playSfx('drop'); window.__fx.ripple(p, '#fbbf24'); }
    cancelAutoAdvance(); // prevent dropTroopOnProvince's 800ms timer from double-advancing
    advanceRoundState();
    return true;
  }
  if(action.type === 'move' || action.type === 'attack'){
    const dst = document.getElementById(action.to);
    if(!dst || !Array.isArray(action.troopIds) || action.troopIds.length === 0) return false;
    const f0 = troopConfig[action.troopIds[0]];
    const s0 = troopState[action.troopIds[0]];
    const legalIds = (f0 && s0)
      ? action.troopIds.filter(id => troopConfig[id] && troopState[id]
          && troopConfig[id].faction === f0.faction
          && troopState[id].location === s0.location).slice(0, 2)
      : action.troopIds.slice(0, 1);
    for(const id of legalIds){
      const w = document.getElementById('tw-' + id);
      if(w) dropTroopOnProvince(w, dst, true);
    }
    cancelAutoAdvance(); // NEVER let auto-advance skip human turn or kill an open battle!
    if(action.type === 'move'){
      advanceRoundState();
    } else if(action.type === 'attack'){
      // CRITICAL: prevent AI from attacking multiple times on the same turn!
      aiAwaitingAdvance = true;
      _aiAttackPendingAdvance = true;
      if(pendingBattle && typeof window.openBattleUI === 'function'){
        const bm = document.getElementById('battle-modal');
        if(!bm || bm.style.display === 'none'){
          window.openBattleUI(pendingBattle);
        }
      } else {
        // No pending battle was created (e.g. unoccupied province capture) -> advance once cleanly
        _aiAttackPendingAdvance = false;
        aiAwaitingAdvance = false;
        advanceRoundState();
      }
    }
    return true;
  }
  return false;
}

  if(aiAwaitingAdvance) return;

  // ── 0d. Multi-ply Alpha-Beta Lookahead AI (js/ai.js, v2.3: 8s / depth 5 / beam 14 + risk-aware)
  if(window._aiSkipLookaheadOnce){
    window._aiSkipLookaheadOnce = false;
  } else if(window.__aiEngine && typeof window.__aiEngine.searchBestAction === 'function'){
    if(window._aiThinking) return;
    const sim = window.__aiEngine.buildSimStateFromDOM();
    if(sim){
      const side = sideOfPlayerTurn();
      const statusEl = document.getElementById('ai-status-text');
      if(statusEl) statusEl.textContent = (side === 'cao' ? '曹操 AI：' : '反曹 AI：') + '深度思考中…（最多 8 秒）';
      window._aiThinking = true;
      setTimeout(() => {
        try {
          if(!gameStarted || gameOver || aiPaused) return;
          if(modeConfig[sideOfPlayerTurn()] !== 'ai' || sideOfPlayerTurn() !== side) return;
          const res = window.__aiEngine.searchBestAction(sim, side, { maxDepth: 5, beamWidth: 14, timeBudgetMs: 8000 });
          console.log('[ai-lookahead]', side, res.reasoning);
          if(statusEl) statusEl.textContent = (side === 'cao' ? '曹操 AI：' : '反曹 AI：') + res.reasoning;
          if(res.bestAction && res.bestAction.type !== 'pass'){
            aiLastActionText = aiFormatActionSummary(res.bestAction);
            const _chosen = res.bestAction;
            _aiClickInFlight = true;
            aiHighlightActionTargets(_chosen, 950, () => {
              _aiClickInFlight = false;
              if(!gameStarted || gameOver || aiPaused) return;
              if(modeConfig[sideOfPlayerTurn()] !== 'ai' || sideOfPlayerTurn() !== side) return;
              if(aiExecuteLookaheadAction(_chosen)){
                scheduleAICheck();
              } else {
                window._aiSkipLookaheadOnce = true;
                setTimeout(() => { if(gameStarted && !gameOver && !aiPaused) aiTakeTurn(); }, 10);
              }
            });
            return;
          } else if(typeof bigLogEvent === 'function'){
            bigLogEvent('ai_pass', { side, reason: res.reasoning || 'no_better_action' });
          }
          // If lookahead returned pass or unexecutable action, fall through cleanly once
          window._aiSkipLookaheadOnce = true;
          setTimeout(() => { if(gameStarted && !gameOver && !aiPaused) aiTakeTurn(); }, 10);
        } finally {
          window._aiThinking = false;
        }
      }, 25);
      return;
    }
  }

  // ── 1. 抗曹 needs roll
  const kcBtn = document.getElementById('kangcao-btn');
  if(kcBtn && (kcBtn.classList.contains('needs-roll')
            || kcBtn.classList.contains('reroll-cao')
            || kcBtn.classList.contains('reroll-anti'))){
    // If a previous roll is on screen and looks bad, try a strategist reroll.
    if(kcBtn.classList.contains('reroll-cao') || kcBtn.classList.contains('reroll-anti')){
      // Strategist already flipped → reroll with the button
      rollKangCao();
    } else {
      // First roll of the round — roll first, then decide about a reroll
      rollKangCao();
      setTimeout(()=>{
        // After the roll settles, evaluate whether a strategist reroll is worth it
        if(aiShouldRerollKangCao()) aiTryRerollKangCao();
        scheduleAICheck();
      }, 900);
      return;
    }
    setTimeout(()=>scheduleAICheck(), 700);
    return;
  }

  // ── 2. 抗曹 active → pick a target
  if(typeof kangCaoSelectionActive !== 'undefined' && kangCaoSelectionActive){
    const allTargets = Array.from(document.querySelectorAll('.kangcao-target'));

    // Only keep targets whose destination actually has room.
    const viable = allTargets.filter(t => {
      if(t.classList.contains('troop-wrapper')) return true;   // 徵召 always valid
      const srcContent = t.parentElement && t.parentElement.closest('.diplo-content');
      if(!srcContent) return false;
      const srcId = srcContent.id;
      const destId = (srcId === 'content-liancao') ? 'content-zhongli'
                   : (srcId === 'content-zhongli') ? 'content-fancao'
                   : null;
      if(!destId) return false;
      const destArea = document.getElementById(destId) &&
                       document.getElementById(destId).querySelector('.piece-area');
      return destArea && destArea.children.length < 4;
    });

    if(viable.length === 0){
      // Nothing the AI can legally do — clear and advance.
      endKangCaoCheck();
      advanceRoundState();
      return;
    }

    const heal = viable.find(t => t.classList.contains('troop-wrapper')
                && troopState[t.dataset.troop]
                && troopState[t.dataset.troop].hp < troopState[t.dataset.troop].maxHp);
    const pick = heal || viable[0];

    if(pick.classList.contains('troop-wrapper')){
      pick.querySelector('.troop-piece').click();
      scheduleAICheck();
      return;
    }
    // 立場棋 — select then click its one-step-down column
    pick.click();
    setTimeout(()=>{
      const srcContent = pick.parentElement && pick.parentElement.closest('.diplo-content');
      if(!srcContent){ scheduleAICheck(); return; }
      const srcId = srcContent.id;
      const destId = (srcId === 'content-liancao') ? 'content-zhongli'
                   : (srcId === 'content-zhongli') ? 'content-fancao'
                   : null;
      if(destId){
        const dest = document.getElementById(destId);
        if(dest) dest.click();
      }
      // If the click didn't actually clear the state (e.g. race), force it.
      if(typeof kangCaoSelectionActive !== 'undefined' && kangCaoSelectionActive){
        endKangCaoCheck();
      }
      setTimeout(()=>scheduleAICheck(), 400);
    }, 350);
    return;
  }

  // ── 3. Action step
  const side = sideOfPlayerTurn();
  const act = pickAIActionForSide(side);
// ★ Stuck-detector: if the AI makes the same decision 6 times in a row
//   without the board changing, force an advance to break the loop.
if(!window._aiStuck){ window._aiStuck = { key:'', count:0 }; }
const decisionKey = JSON.stringify(act);
if(decisionKey === window._aiStuck.key){
  if(++window._aiStuck.count > 5){
    console.warn('[AI] stuck on', act.type, '— forcing advance');
    window._aiStuck.key = ''; window._aiStuck.count = 0;
    advanceRoundState();
    return;
  }
} else {
  window._aiStuck.key = decisionKey;
  window._aiStuck.count = 0;
}  

  if(act.type === 'advance'){
    advanceRoundState();
    return;
  }

  if(act.type === 'heal'){
    aiAwaitingAdvance = true;                // ★
    changeTroopHp(act.troopId, 1, { stopPropagation(){} });
    // changeTroopHp → scheduleAutoAdvance → advanceRoundState → scheduleAICheck
    return;
  }

if(act.type === 'deploy'){
    const w = document.getElementById('tw-' + act.troopId);
    const p = document.getElementById(act.provinceId);
    if(w && p){
      aiAwaitingAdvance = true;             // ★ ADD THIS
      dropTroopOnProvince(w, p, true);
      return;
    }
    advanceRoundState();
    return;
}
  
if(act.type === 'move'){
    const w = document.getElementById('tw-' + act.troopId);
    const p = document.getElementById(act.provinceId);

    if(w && p){
      // ★ Mark the action committed BEFORE moving — one action per turn.
      aiAwaitingAdvance = true;

      // ★ 1. Move the primary troop.
      dropTroopOnProvince(w, p, true);

      // ★ 2. Second-troop follow-up: only for AI-vs-AI attacks.
      if(act.intent === 'attack'
         && modeConfig.cao === 'ai' && modeConfig.anti === 'ai'){
        const myFaction = troopConfig[act.troopId].faction;
        const buddies = Object.keys(troopState).filter(oid => {
          if(oid === act.troopId) return false;
          const ost = troopState[oid];
          if(!ost || !ost.location || !ost.location.startsWith('region-')) return false;
          if(ost.hp <= 0) return false;
          if(troopConfig[oid].faction !== myFaction) return false;
          const r = computeReachableProvinces(ost.location, myFaction);
          return r.has(act.provinceId);
        });
        if(buddies.length > 0){
          const follower = buddies[0];
          const fw = document.getElementById('tw-' + follower);
          cancelAutoAdvance();
          pushUndoSnapshot('協同出征');
          dropTroopOnProvince(fw, p, true);
        }
      }

      // If a battle started, resolve it before the turn auto-advances.
      setTimeout(()=>{
        if(pendingBattle && modeConfig.cao === 'ai' && modeConfig.anti === 'ai'){
          resolveBattleAI();
        }
      }, 500);
      return;
    }
    advanceRoundState();
    return;
}
  if(act.type === 'moveGroup'){
    const p = document.getElementById(act.provinceId);
    if(!p || !Array.isArray(act.troopIds) || act.troopIds.length === 0){
      advanceRoundState();
      return;
    }
    // Enforce rule: max 2 troops, SAME faction, SAME origin province
    const firstId = act.troopIds[0];
    const firstCfg = troopConfig[firstId];
    const firstSt = troopState[firstId];
    const legalIds = (firstCfg && firstSt)
      ? act.troopIds.filter(tid => troopConfig[tid] && troopState[tid]
          && troopConfig[tid].faction === firstCfg.faction
          && troopState[tid].location === firstSt.location).slice(0, 2)
      : act.troopIds.slice(0, 1);
    cancelAutoAdvance();                        // collapse all moves into ONE turn-action
    pushUndoSnapshot('協同出征');
    aiAwaitingAdvance = true;
    for(const tid of legalIds){
      const w = document.getElementById('tw-' + tid);
      if(!w) continue;
      if(w.parentElement === p) continue;
      dropTroopOnProvince(w, p, true);
    }
    setTimeout(()=>{
      if(pendingBattle && modeConfig.cao === 'ai' && modeConfig.anti === 'ai'){
        resolveBattleAI();
      }
    }, 500);
    scheduleAutoAdvance();                      // re-arm for exactly one round-advance
    return;
  }
  if(act.type === 'laliang'){
    const piece = act.piece;
    const destId = act.destId;
    if(!piece || !destId) { advanceRoundState(); return; }
    aiAwaitingAdvance = true;                // ★
    piece.click();
    setTimeout(()=>{
      const dest = document.getElementById(destId);
      if(dest) dest.click();
      else advanceRoundState();
    }, 350);
    return;
  }

  advanceRoundState();
}
/* ==== NEW: base visual scale — internally we zoom 0.7, UI shows 100% ==== */
const BASE_SCALE = 0.7;
let displayScale = 1.0;                    // what the user sees (1.0 = 100%)
let currentScale = BASE_SCALE;             // actual zoom applied (used by drag math)
let scaleSupported=true;
const fallenFactions=new Set();
const SAVE_VERSION=1;

function _isMobileLandscape(){
  return window.innerHeight <= 520 && window.innerWidth > window.innerHeight;
}
function _effectiveBaseScale(){
  if(!_isMobileLandscape()) return BASE_SCALE;
  // Fit full 950px map + bottom bar inside phone landscape height (~390px)
  const targetMapH = Math.max(240, window.innerHeight - 62);
  const fitScale = targetMapH / 950;
  return Math.max(0.28, Math.min(BASE_SCALE * 0.56, fitScale));
}
function setScale(v){
  displayScale = v;
  currentScale = v * _effectiveBaseScale();
  const gb=document.getElementById('game-board');
  if(scaleSupported){try{gb.style.zoom=currentScale;}catch(e){scaleSupported=false;applyFallbackScale(gb,currentScale);}}
  else{applyFallbackScale(gb,currentScale);}
/* ★ The round-bar lives outside #game-board, so zoom it explicitly (except mobile landscape, sized in CSS) */
  const rb = document.getElementById('round-bar');
  if(rb){
    if(scaleSupported){ try{ rb.style.zoom = _isMobileLandscape() ? 1 : currentScale; }catch(e){ console.warn('[game] ignored error:', e); } }
  }
  const disp=document.getElementById('scale-display');
  if(disp) disp.textContent=Math.round(v*100)+'%';
  const slider = document.getElementById('scale-slider');
if(slider){
  const pct = Math.round(displayScale * 100);
  if(parseInt(slider.value) !== pct) slider.value = pct;
}
  updateLayoutConstants();
  setTimeout(()=>{
    updateIndicator();
    ['region-henei','region-yingchuan','region-chenliu','region-nanyang','region-runan','region-xiangyang','region-anfeng','region-jiyin','region-langya','region-xiapi','region-huainan','region-qiao','region-pei'].forEach(layoutRegion);
  },80);
}
function onScaleSliderInput(v){
  const pct = parseInt(v);
  if(isNaN(pct)) return;
  setScale(pct / 100);
}

function nudgeScale(delta){
  const slider = document.getElementById('scale-slider');
  const cur = slider ? parseInt(slider.value) : Math.round(displayScale * 100);
  const next = Math.max(25, Math.min(200, cur + delta));
  setScale(next / 100);
}
function applyFallbackScale(gb,v){
  gb.style.transformOrigin='top center';
  gb.style.transform='scale('+v+')';
  gb.style.marginBottom=((v-1)*gb.offsetHeight)+'px';
}

/* ══════════════════════════════════════════════════════════════════
   Semi-random dice system
   ──────────────────────────────────────────────────────────────────
   When enabled, each side keeps a "luck debt":
     • Rolled a 6 (lucky) → debt increases → future rolls biased LOW
     • Rolled a 1 (unlucky) → debt decreases → future rolls biased HIGH
   The `strength` slider (default 50) controls how strong the pull-back
   toward the target average is.
   ══════════════════════════════════════════════════════════════════ */
const LUCK_STATE = {
  cao:  { debt: 0, strength: 50, base: 3.5 },
  anti: { debt: 0, strength: 50, base: 3.5 },
  base: 3.5,          // legacy fallback (unused when per-side base is set)
  enabled: false,
  activeSide: 'cao'
};

/* Return a d6 value — either uniformly random or semi-random adjusted. */
function getDieRollValue(sideOverride){
  if(!LUCK_STATE.enabled){
    return Math.floor(Math.random() * 6) + 1;
  }
  const side = sideOverride || LUCK_STATE.activeSide || 'cao';
  return semiRandomDieRoll(side);
}

function semiRandomDieRoll(side){
  if(!LUCK_STATE[side]) LUCK_STATE[side] = { debt:0, strength:50, base:3.5 };
  const state = LUCK_STATE[side];
  const base = (state.base !== undefined) ? state.base : (LUCK_STATE.base || 3.5);
  const debt = state.debt || 0;
  const strength = Math.max(0, Math.min(100, state.strength || 50)) / 100;

  let p = Math.random();

  // Bias direction: positive debt (too lucky so far) → push p toward 0 (lower die)
  //                 negative debt (too unlucky)      → push p toward 1 (higher die)
  if(strength > 0 && Math.abs(debt) > 0.01){
    const bias = Math.tanh(debt / 6);              // (-1, 1)
    const exponent = 1 + Math.abs(bias) * strength * 2.5;   // 1 .. 3.5
    if(bias > 0){
      p = Math.pow(p, exponent);                   // compress toward 0
    } else {
      p = 1 - Math.pow(1 - p, exponent);           // compress toward 1
    }
  }

  let value = 1 + Math.floor(p * 6);
  if(value < 1) value = 1;
  if(value > 6) value = 6;

  // Update debt (leaky so it drifts back to zero over time)
  state.debt = (debt * 0.6) + (value - base);
  return value;
}
/* Numerical expectation of the next die roll for one side.
   Uses the same bias transform as semiRandomDieRoll, but does NOT
   mutate the debt. Used to display 預計下一骰 in the settings panel. */
function expectedDieValue(side){
  const state = LUCK_STATE[side];
  if(!state) return 3.5;
  const base = (state.base !== undefined) ? state.base : (LUCK_STATE.base || 3.5);
  if(!LUCK_STATE.enabled) return base;
  const debt = state.debt || 0;
  const strength = Math.max(0, Math.min(100, state.strength || 50)) / 100;
  const N = 600;
  let sum = 0;
  for(let i = 0; i < N; i++){
    const u = (i + 0.5) / N;
    let p = u;
    if(strength > 0 && Math.abs(debt) > 0.01){
      const bias = Math.tanh(debt / 6);
      const exponent = 1 + Math.abs(bias) * strength * 2.5;
      if(bias > 0) p = Math.pow(p, exponent);
      else         p = 1 - Math.pow(1 - p, exponent);
    }
    let v = 1 + Math.floor(p * 6);
    if(v < 1) v = 1;
    if(v > 6) v = 6;
    sum += v;
  }
  return sum / N;
}
/* Toggle helpers */
function cycleSemiRandomSide(){
  LUCK_STATE.activeSide = (LUCK_STATE.activeSide === 'cao') ? 'anti' : 'cao';
  updateSemiRandomUI();
}
function toggleSemiRandomEnabled(){
  LUCK_STATE.enabled = !LUCK_STATE.enabled;
  updateSemiRandomUI();
}
function updateSemiRandomUI(){
  const wrap = document.querySelector('.semirandom-widget');
  const btn  = document.getElementById('semirandom-btn');
  const lbl  = document.getElementById('semirandom-side-label');
  const enBtn = document.getElementById('semirandom-enable');
  const enLbl = document.getElementById('semirandom-enable-label');
  const isCao = LUCK_STATE.activeSide === 'cao';
  if(lbl) lbl.textContent = isCao ? '曹操' : '反曹';
  if(btn){
    btn.classList.toggle('side-cao',  isCao);
    btn.classList.toggle('side-anti', !isCao);
  }
  if(wrap){
    wrap.classList.toggle('active', LUCK_STATE.enabled);
    wrap.classList.toggle('side-cao',  isCao);
    wrap.classList.toggle('side-anti', !isCao);
  }
  if(enLbl) enLbl.textContent = LUCK_STATE.enabled ? '啟用中' : '啟用';
}
/* ★ Persistent toggle — stays ON across rolls until the user turns it off.
   Still returns the active side so per-roll code paths work unchanged. */
function consumeSemiRandom(){
  if(!LUCK_STATE.enabled) return null;
  return { side: LUCK_STATE.activeSide || 'cao' };
}
function resetLuckDebt(side){
  if(side === 'cao' || side === 'anti'){
    LUCK_STATE[side].debt = 0;
  } else {
    LUCK_STATE.cao.debt = 0;
    LUCK_STATE.anti.debt = 0;
  }
}
function setLuckStrength(side, val){
  if(!LUCK_STATE[side]) return;
  const v = Math.max(0, Math.min(100, parseInt(val) || 0));
  LUCK_STATE[side].strength = v;
  renderSettings();
}
function changeLuckStrength(side, delta){
  if(!LUCK_STATE[side]) return;
  LUCK_STATE[side].strength = Math.max(0, Math.min(100, LUCK_STATE[side].strength + delta));
  renderSettings();
}
function setLuckBase(side, val){
  const v = parseFloat(val);
  if(isNaN(v) || v < 1 || v > 6) return;
  if(!LUCK_STATE[side]) return;
  LUCK_STATE[side].base = v;
  renderSettings();
}

/* ★ rollDice — final value uses semi-random when enabled.
   One checkbox activation = ONE roll consumed.
   Batch rolls (擲4 / 抗曹) pre-tag dice with data-semi-side. */
function rollDice(el){
  if(el.dataset.rolling === 'true') return;
  el.dataset.rolling = 'true';

  // Decide which side's luck (if any) applies to this single die roll.
  let sideToUse = el.dataset.semiSide || null;
  delete el.dataset.semiSide;
  if(!sideToUse){
    const c = consumeSemiRandom();
    if(c) sideToUse = c.side;
  }

  let f = 0;
  const t = 5, d = 40;
  function fl(){
    if(f < t){
      el.dataset.value = Math.floor(Math.random() * 6) + 1;  // visual flicker
      f++;
      setTimeout(fl, d);
    } else {
      el.dataset.value = sideToUse
        ? semiRandomDieRoll(sideToUse)                       // ★ semi-random
        : Math.floor(Math.random() * 6) + 1;                 // ★ plain random
      el.dataset.rolling = 'false';
      if (typeof window.__onBottomDieRolled === 'function') {
        const allDice = Array.from(document.querySelectorAll('.dice'));
        const idx = allDice.indexOf(el);
        const val = parseInt(el.dataset.value, 10);
        if (idx >= 0 && Number.isFinite(val)) window.__onBottomDieRolled(idx, val);
      }
    }
  }
  fl();
}
function rollMultipleDice(c){
  // ★ Consume ONE activation for the whole batch
  const consumed = consumeSemiRandom();
  const d = document.querySelectorAll('.dice');
  for(let i = 0; i < c; i++){
    if(d[i]){
      if(consumed) d[i].dataset.semiSide = consumed.side;
      rollDice(d[i]);
    }
  }
}
/* ==== 抗曹判定: dice → highlight factions → resolve ==== */
let kangCaoSelectionActive = false;

function rollKangCao(){
  markGameStarted();
  { const _b = document.getElementById('kangcao-btn'); if (_b) _b.classList.remove('needs-roll','reroll-cao','reroll-anti'); }
  // Clear any prior 抗曹 selection so the re-roll starts fresh
  if(selectedPiece){ selectedPiece.classList.remove('highlighted'); selectedPiece = null; }
  clearKangCaoGlowState();
  // ★ Consume ONE semi-random activation for this 2-die roll
  const consumed = consumeSemiRandom();
  const d=document.querySelectorAll('.dice');
  const die1=d[0], die2=d[1];
  die1.dataset.rolling='false'; die2.dataset.rolling='false';
  if(consumed){
    die1.dataset.semiSide = consumed.side;
    die2.dataset.semiSide = consumed.side;
  }
  rollDice(die1); rollDice(die2);
  const btn=document.getElementById('kangcao-btn');
  if (btn) btn.innerHTML='抗曹<br>判定<br>…';
  const check=setInterval(()=>{
    if(die1.dataset.rolling!=='true' && die2.dataset.rolling!=='true'){
      clearInterval(check);
      const v1 = parseInt(die1.dataset.value);
      const v2 = parseInt(die2.dataset.value);
      if (btn) btn.innerHTML='抗曹<br>判定<br>'+v1+' · '+v2;
      // Highlight only factions whose dice-icon value matches either die
      highlightKangCaoTargets(v1, v2);
      scheduleAutoSave();
    }
  },50);
}

/* Helper: get faction key from a 立場棋 element */
function getFactionFromPiece(piece){
  for(const f of ['liubei','liubiao','zhangxiu','zhangyang','yuanshu','lvbu']){
    if(piece.classList.contains('piece-'+f)) return f;
  }
  return null;
}

/* ══════════════════════════════════════════════════════════════════
   抗曹 — pause / restore / end helpers
   While a 立場棋 is picked during 抗曹, strategist + button glows
   are hidden. Deselecting restores them. Committing ends the check.
   ══════════════════════════════════════════════════════════════════ */
let _kcPausedGlows = null;
function pauseKangCaoGlows(){
  if (_kcPausedGlows) return;
  const btn = document.getElementById('kangcao-btn');
  _kcPausedGlows = {
    stratCao: Array.from(document.querySelectorAll('.kangcao-strat-cao')),
    stratAnti: Array.from(document.querySelectorAll('.kangcao-strat-anti')),
    btnRerollCao: !!(btn && btn.classList.contains('reroll-cao')),
    btnRerollAnti: !!(btn && btn.classList.contains('reroll-anti'))
  };
  _kcPausedGlows.stratCao.forEach(el => el.classList.remove('kangcao-strat-cao'));
  _kcPausedGlows.stratAnti.forEach(el => el.classList.remove('kangcao-strat-anti'));
  if (btn) btn.classList.remove('reroll-cao','reroll-anti');
}
function restoreKangCaoGlows(){
  if (!_kcPausedGlows) return;
  _kcPausedGlows.stratCao.forEach(el => el.classList.add('kangcao-strat-cao'));
  _kcPausedGlows.stratAnti.forEach(el => el.classList.add('kangcao-strat-anti'));
  const btn = document.getElementById('kangcao-btn');
  if (btn){
    if (_kcPausedGlows.btnRerollCao)  btn.classList.add('reroll-cao');
    if (_kcPausedGlows.btnRerollAnti) btn.classList.add('reroll-anti');
  }
  _kcPausedGlows = null;
}
function clearKangCaoGlowState(){
  _kcPausedGlows = null;
}
/* Fully ends the 抗曹 step: clears all highlights, glows, selection. */
function endKangCaoCheck(){
  kangCaoSelectionActive = false;
  if (selectedPiece){
    selectedPiece.classList.remove('highlighted');
    selectedPiece = null;
  }
  selectedTroops = [];
  document.querySelectorAll('.kangcao-target').forEach(p => p.classList.remove('kangcao-target'));
  document.querySelectorAll('.kangcao-picked').forEach(p => p.classList.remove('kangcao-picked'));
  document.querySelectorAll('.kangcao-strat-cao, .kangcao-strat-anti').forEach(p => p.classList.remove('kangcao-strat-cao','kangcao-strat-anti'));
  document.querySelectorAll('.chess-piece.highlighted, .troop-piece.highlighted').forEach(p => p.classList.remove('highlighted'));
  const kcBtn = document.getElementById('kangcao-btn');
  if (kcBtn) kcBtn.classList.remove('reroll-cao','reroll-anti');
  clearKangCaoGlowState();
}
/* Glow all 徵召 targets for a given faction (used during 抗曹 徵召 mode) */
function glowZhengZhaoTargets(faction){
  Object.keys(troopConfig).forEach(id => {
    if(troopConfig[id].faction !== faction) return;
    const wrapper = document.getElementById('tw-'+id);
    if(!wrapper) return;
    const st = troopState[id];
    if(!st) return;
    const loc = st.location;
    if(loc === 'available'){                                       /* ★ external excluded */
      wrapper.classList.add('kangcao-target');
    } else if(loc && loc.startsWith('region-') && st.hp < st.maxHp){
      wrapper.classList.add('kangcao-target');
    }
  });
}

function highlightKangCaoTargets(d1, d2){
  // Legacy non-popup board/strategist glow disabled in v1.11 (handled by closable 抗曹判定 pop-out)
  document.querySelectorAll('.kangcao-target').forEach(el => el.classList.remove('kangcao-target'));
  document.querySelectorAll('.kangcao-picked').forEach(el => el.classList.remove('kangcao-picked'));
  document.querySelectorAll('.kangcao-strat-cao, .kangcao-strat-anti').forEach(el => el.classList.remove('kangcao-strat-cao','kangcao-strat-anti'));
  kangCaoPickedPiece = null;
  return;
  const kcBtnFresh = document.getElementById('kangcao-btn');
  if (kcBtnFresh) kcBtnFresh.classList.remove('reroll-cao','reroll-anti');

  // ── Step 1: collect every 立場棋 whose dice matches the roll, split by column ──
  const movableRolled = [];    // in 聯曹 or 中立 → can move down (拉攏)
  const fancaoRolled  = [];    // already in 反曹 → only 徵召 available
  document.querySelectorAll('.chess-piece:not(.kc-chess-clone)').forEach(piece => {
    const icon = piece.querySelector('.dice-icon');
    if(!icon) return;
    const v = parseInt(icon.dataset.dice);
    if(v !== d1 && v !== d2) return;
    const srcContent = piece.parentElement && piece.parentElement.closest('.diplo-content');
    if(!srcContent) return;
    if(srcContent.id === 'eliminated-content') return;
    const faction = getFactionFromPiece(piece);
    if(!faction) return;
    if(fallenFactions.has(faction)) return;

    if(srcContent.id === 'content-fancao'){
      fancaoRolled.push({ piece, faction });
    } else {
      movableRolled.push({ piece, faction });
    }
  });

  /* ── Helpers: check feasibility before choosing mode ── */

  /* Can this 立場棋 (in 聯曹 / 中立) legally step one column down? */
  const canMoveDown = (piece) => {
    const srcContent = piece.parentElement && piece.parentElement.closest('.diplo-content');
    if(!srcContent) return false;
    const srcId = srcContent.id;
    const destId = (srcId === 'content-liancao') ? 'content-zhongli'
                 : (srcId === 'content-zhongli')  ? 'content-fancao'
                 : null;
    if(!destId) return false;
    const destArea = document.getElementById(destId) &&
                     document.getElementById(destId).querySelector('.piece-area');
    return !!destArea && destArea.children.length < 4;
  };

  /* Does this faction have at least one 徵召-eligible troop? */
  const hasZZTarget = (faction) => {
    if(!faction) return false;
    if(fallenFactions.has(faction)) return false;
    for(const id in troopConfig){
      if(troopConfig[id].faction !== faction) continue;
      const st = troopState[id];
      if(!st) continue;
      const loc = st.location;
      if(loc === 'available') return true;                         /* ★ external excluded */
      if(loc && loc.startsWith('region-') && st.hp < st.maxHp) return true;
    }
    return false;
  };

  /* ── Step 2: dice-matched 拉攏 / 徵召 ── */
  let glowed = false;

  /* 1. 拉攏: dice-matched 聯曹 / 中立 piece whose destination has room */
  const movableUsable = movableRolled.filter(({piece}) => canMoveDown(piece));
  if(movableUsable.length > 0){
    movableUsable.forEach(({piece}) => piece.classList.add('kangcao-target'));
    glowed = true;
  }

  /* 2. 徵召: dice-matched 反曹 faction that has a 徵召 target */
  if(!glowed){
    const seen = new Set();
    let anyZZ = false;
    fancaoRolled.forEach(({faction}) => {
      if(seen.has(faction)) return;
      seen.add(faction);
      if(hasZZTarget(faction)){ glowZhengZhaoTargets(faction); anyZZ = true; }
    });
    if(anyZZ) glowed = true;
  }

  /* ── Fallback (任意拉攏 or 徵召): glow every legal action ── */
  if(!glowed){
    // 任意徵召: any non-caocao faction with at least one 徵召-eligible troop
    const seenFacs = new Set();
    ['#content-liancao', '#content-zhongli', '#content-fancao'].forEach(sel => {
      document.querySelectorAll(sel + ' .chess-piece').forEach(piece => {
        const fac = getFactionFromPiece(piece);
        if(!fac) return;
        if(fac === 'caocao') return;
        if(fallenFactions.has(fac)) return;
        if(seenFacs.has(fac)) return;
        seenFacs.add(fac);
        if(hasZZTarget(fac)){
          glowZhengZhaoTargets(fac);
          glowed = true;
        }
      });
    });

    // 任意拉攏: every movable 聯曹 / 中立 piece
    document.querySelectorAll('#content-liancao .chess-piece, #content-zhongli .chess-piece').forEach(piece => {
      const fac = getFactionFromPiece(piece);
      if(!fac) return;
      if(fallenFactions.has(fac)) return;
      if(canMoveDown(piece)){
        piece.classList.add('kangcao-target');
        glowed = true;
      }
    });
  }

  // ── Step 4: unused strategists (unchanged from before) ──
  document.querySelectorAll('.strategist-piece:not(.kc-strat-clone)').forEach(sp => {
    if (sp.id === 'emperor-piece') return;
    if (sp.classList.contains('flipped')) return;
    const fac = sp.dataset && sp.dataset.faction;
    if (!fac) return;
    if (fac === 'caocao') {
      sp.classList.add('kangcao-strat-cao');
      return;
    }
    const piece = document.querySelector('.chess-piece.piece-' + fac);
    if (!piece) return;
    const srcContent = piece.parentElement && piece.parentElement.closest('.diplo-content');
    if (srcContent && srcContent.id === 'content-fancao') {
      sp.classList.add('kangcao-strat-anti');
    }
  });

  // Turn OFF general green auras during 抗曹 targeting
  const board = document.getElementById('game-board');
  if(board) board.classList.remove('game-live');
}

window.__forceResolveKangCaoPiece = function(piece){
  kangCaoSelectionActive = true;
  return resolveKangCaoSelection(piece);
};
function resolveKangCaoSelection(el){
  if(!kangCaoSelectionActive) return false;
  kangCaoSelectionActive = false;
  document.querySelectorAll('.kangcao-target').forEach(p => p.classList.remove('kangcao-target'));
  document.querySelectorAll('.kangcao-picked').forEach(p => p.classList.remove('kangcao-picked'));
  document.querySelectorAll('.kangcao-strat-cao, .kangcao-strat-anti').forEach(p => p.classList.remove('kangcao-strat-cao','kangcao-strat-anti'));
  kangCaoPickedPiece = null;
  // ★ Clear the 抗曹 button glow when the check ends
  const kcBtnEnd = document.getElementById('kangcao-btn');
  if (kcBtnEnd) kcBtnEnd.classList.remove('reroll-cao','reroll-anti');

  // If a troop was clicked → this is a 反曹 faction 徵召 commit.
  if(el.classList && el.classList.contains('troop-wrapper')){
    // ★ No more activateActions() — green glow removed
    scheduleAutoSave();
    return true;
  }

  const piece = el;
  const srcContent = piece.parentElement && piece.parentElement.closest('.diplo-content');
  if(!srcContent) return false;
  const srcId = srcContent.id;

  if(srcId === 'content-fancao'){
    // ★ No more activateActions() — green glow removed
    return true;
  }
  // 聯曹 → 中立, or 中立 → 反曹
  const destId = (srcId === 'content-liancao') ? 'content-zhongli' : 'content-fancao';
  const destArea = document.getElementById(destId).querySelector('.piece-area');
  if(!destArea || destArea.children.length >= 4) return false;

  const fr = piece.getBoundingClientRect();
  destArea.appendChild(piece);
  const lr = piece.getBoundingClientRect();
  const dx = (fr.left - lr.left) / currentScale;
  const dy = (fr.top - lr.top) / currentScale;
  piece.style.transition = 'none';
  piece.style.transform = 'translate(' + dx + 'px, ' + dy + 'px)';
  void piece.offsetWidth;
  piece.style.transition = 'transform .3s ease';
  piece.style.transform = '';
  if(!piece.classList.contains('flipped')) piece.classList.add('flipped');
  setTimeout(()=>{ piece.style.transition=''; piece.style.transform=''; }, 320);
  updateDiploHeights();

  // ★ No more activateActions() — green glow removed
  scheduleAutoSave();
  return true;
}

let score=7;
function changeScore(a){
  if(document.getElementById('auto-vp').checked)return;
  score+=a;if(score<0)score=0;
  document.getElementById('score-display').innerText=score;
  // ★ NEW: refresh VP danger coloring
  if(typeof updateVPDangerClasses === 'function') updateVPDangerClasses();
}
let isCaoCaoTurn=true;

function applyTurnVisual(){
  const t=document.getElementById('turn-box');
  if(isCaoCaoTurn){t.classList.remove('anti-cao');t.classList.add('cao');}
  else{t.classList.remove('cao');t.classList.add('anti-cao');}
}
function toggleTurn(){
  if(document.getElementById('auto-turn').checked)return;
  isCaoCaoTurn=!isCaoCaoTurn;
  applyTurnVisual();
  stateIndex=0;
  updateIndicator();
}
function updateAutoStates(){
  const vpAuto=document.getElementById('auto-vp').checked;
  const turnAuto=document.getElementById('auto-turn').checked;
  document.getElementById('vp-minus').disabled=vpAuto;
  document.getElementById('vp-plus').disabled=vpAuto;
  const turnBox=document.getElementById('turn-box');
  if(turnAuto)turnBox.classList.add('auto-disabled');
  else turnBox.classList.remove('auto-disabled');
}

function updateDiploHeights(){
  document.querySelectorAll('.diplo-content').forEach(content=>{
    const area=content.querySelector('.piece-area');
    if(!area)return;
    const n=area.children.length;
    content.classList.remove('empty','has-1-2','has-3-4');
    if(n===0)content.classList.add('empty');
    else if(n<=2)content.classList.add('has-1-2');
    else content.classList.add('has-3-4');
  });
}

/* ==== NEW: pool toggle ==== */
function togglePool(name){
  const zone=document.getElementById(name+'-zone');
  if(!zone) return;
  zone.classList.toggle('collapsed');
  const t=zone.querySelector('.pool-toggle');
  if(t) t.textContent = zone.classList.contains('collapsed') ? '▶' : '▼';
}
/* ==== NEW: rule-text 簡/繁 toggle (default 簡) ==== */
let ruleLang = 'simple'; // 'simple' = 簡, 'full' = 繁
function toggleRuleLang(e){
  if(e){ e.stopPropagation(); }
  ruleLang = (ruleLang === 'simple') ? 'full' : 'simple';
  const btn = document.getElementById('rule-lang-btn');
  const bSimple = document.getElementById('rule-body-simple');
  const bFull = document.getElementById('rule-body-full');
  if(btn) btn.textContent = (ruleLang === 'simple') ? '簡' : '繁';
  if(bSimple) bSimple.style.display = (ruleLang === 'simple') ? '' : 'none';
  if(bFull)   bFull.style.display   = (ruleLang === 'full')   ? '' : 'none';
}
/* ==== NEW: collapsible rule-text ==== */
function toggleRuleText(){
  const el=document.getElementById('rule-text');
  if(!el) return;
  el.classList.toggle('collapsed');
  const t=document.getElementById('rule-toggle');
  if(t) t.textContent = el.classList.contains('collapsed') ? '▶' : '▼';
}
/* ==== NEW: Escape clears selection ==== */
document.addEventListener('keydown', function(e){
  if(e.key !== 'Escape') return;
  const openModal = document.querySelector('.modal-overlay.active');
  if(openModal) return;
  selectedPiece = null;
  document.querySelectorAll('.chess-piece.highlighted, .troop-piece.highlighted').forEach(p => p.classList.remove('highlighted'));
  selectedTroops = [];
  if(typeof selectedField !== 'undefined') selectedField = null;
  if(typeof cancelKangCaoPick === 'function') cancelKangCaoPick();
  if(typeof hideRetreatButton === 'function') hideRetreatButton();
});
/* ==== NEW: session autosave + resume ==== */
const AUTOSAVE_KEY = 'caowei_autosave';
let autoSaveTimer = null;

function scheduleAutoSave(){
  if(!gameStarted) return;
  if(autoSaveTimer) clearTimeout(autoSaveTimer);
  autoSaveTimer = setTimeout(function(){
    autoSaveTimer = null;
    try{
      const state = captureGameState();
      state._gameStarted = gameStarted;
      state._gameLive = document.getElementById('game-board').classList.contains('game-live');
      state._autosaveStamp = Date.now();
      sessionStorage.setItem(AUTOSAVE_KEY, JSON.stringify(state));
    }catch(e){ console.warn('autosave failed:', e); }
  }, 500);
}

function checkForAutosave(){
  try{
    const raw = sessionStorage.getItem(AUTOSAVE_KEY);
    if(!raw) return;
    const state = JSON.parse(raw);
    if(!state || !state._gameStarted) return;
    const btn = document.getElementById('continue-btn');
    if(btn) btn.style.display = '';
  }catch(e){ console.warn('[game] ignored error:', e); }
}

function continueSavedGame(){
  try{
    const raw = sessionStorage.getItem(AUTOSAVE_KEY);
    if(!raw) return;
    const state = JSON.parse(raw);
    applyGameState(state);
    // Reapply ephemeral state that isn't part of the standard save
    gameStarted = true;
    gameOver = false;
    const btnReset = document.getElementById('reset-btn');
    if(btnReset){ btnReset.textContent = '重置'; btnReset.classList.remove('start-btn','confirm'); }
    const board = document.getElementById('game-board');
    if(board){
      board.classList.toggle('game-live', !!state._gameLive);
      board.style.pointerEvents = '';
    }
    undoStack = [];
    updateUndoButton();
    const cbtn = document.getElementById('continue-btn');
    if(cbtn) cbtn.style.display = 'none';
  }catch(e){
    alert('載入失敗：' + e.message);
  }
}
function updatePoolToggles(){
  ['external','eliminated'].forEach(name=>{
    const zone=document.getElementById(name+'-zone');
    if(!zone) return;
    const t=zone.querySelector('.pool-toggle');
    if(t) t.textContent = zone.classList.contains('collapsed') ? '▶' : '▼';
  });
}

let currentRound=1;let stateIndex=0;

/* ==== NEW: auto-advance the round indicator when a real map action happens ====
   規則理解：
     - 拉攏 = 立場棋在三欄間移動
     - 出征 = 部隊在地圖上的省與省之間移動
     - 徵召 = 從待命/外部隊拖入地圖，或地圖上部隊 +1 兵力
   這些都會觸發一次「行動」，回合指示器應自動往前一格。
   用 debounce 讓「一次出征 = 拖兩隻部隊」只算 1 步。 */

let autoAdvanceTimer = null;
function scheduleAutoAdvance(){
  if(window.__isReplaying) return;
  if(window.__net && window.__net.isGuest) return;
  if(!gameStarted || gameOver) return;   // no auto-advance before game start / after game over
  if((typeof window.__isKangCaoOpen === 'function' && window.__isKangCaoOpen()) || (typeof window.__hasPendingKangCao === 'function' && window.__hasPendingKangCao())) return; // 抗曹判定 NEVER advances turn!
  if(autoAdvanceTimer) clearTimeout(autoAdvanceTimer);
  autoAdvanceTimer = setTimeout(()=>{
    autoAdvanceTimer = null;
    // Never auto-advance while a battle, 抗曹判定, or pending 抗曹 roll is active!
    if(gameOver) return;
    if(typeof window.__isBattleOpen === 'function' && window.__isBattleOpen()) return;
    if((typeof window.__isKangCaoOpen === 'function' && window.__isKangCaoOpen()) || (typeof window.__hasPendingKangCao === 'function' && window.__hasPendingKangCao())) return;
    advanceRoundState(true);
  }, 800);
}
function cancelAutoAdvance(){
  if(autoAdvanceTimer){ clearTimeout(autoAdvanceTimer); autoAdvanceTimer = null; }
}
window.cancelAutoAdvance = cancelAutoAdvance;
let gameOver = false;
/* ==== Debug coordinate readout ==== */
let coordDebugEnabled = false;
let lastCoord = null;

function toggleCoordDebug(on){
  coordDebugEnabled = (on !== undefined) ? !!on : !coordDebugEnabled;
  const el = document.getElementById('coord-display');
  if(el) el.style.display = coordDebugEnabled ? '' : 'none';
  if(typeof renderSettings === 'function') renderSettings();
}
document.addEventListener('keydown', function(e){
  if(e.key !== 'd' && e.key !== 'D') return;
  if(e.ctrlKey || e.metaKey || e.altKey) return;
  const tag = (e.target && e.target.tagName) || '';
  if(tag === 'INPUT' || tag === 'TEXTAREA' || (e.target && e.target.isContentEditable)) return;

  if(!lastCoord){
    // Nothing to record — mouse hasn't been over the map yet.
    try{ navigator.clipboard.writeText(''); }catch(err){ console.warn('[game] ignored error:', err); }
    return;
  }

  const text =
    'x: ' + lastCoord.x.toFixed(1) +
    '  y: ' + lastCoord.y.toFixed(1) +
    '  (' + (lastCoord.tw).toFixed(2) + ' tw, ' + (lastCoord.th).toFixed(2) + ' th)';

  try{
    if(navigator.clipboard && navigator.clipboard.writeText){
      navigator.clipboard.writeText(text).catch(function(){ fallbackClip(text); });
    } else {
      fallbackClip(text);
    }
  }catch(err){
    fallbackClip(text);
  }
});

function fallbackClip(text){
  try{
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.top = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
  }catch(e){ /* silent */ }
}
document.addEventListener('mousemove', function(e){
  if(!coordDebugEnabled) return;
  const el = document.getElementById('coord-display');
  if(!el) return;
  const mapBox = document.querySelector('.map-box');
  if(!mapBox){ el.style.display = 'none'; return; }
  const r = mapBox.getBoundingClientRect();
  const inside = e.clientX >= r.left && e.clientX <= r.right &&
                 e.clientY >= r.top  && e.clientY <= r.bottom;
  if(!inside){ el.style.display = 'none'; return; }

  // Convert screen px → SVG user units, using the SVG's own transform matrix.
  // Works correctly under game-board zoom, border, and preserveAspectRatio="none".
  const svg = mapBox.querySelector('svg');
  if(!svg){ el.style.display = 'none'; return; }
  const pt = svg.createSVGPoint();
  pt.x = e.clientX;
  pt.y = e.clientY;
  const sp = pt.matrixTransform(svg.getScreenCTM().inverse());
  lastCoord = { x: sp.x, y: sp.y, tw: sp.x / 110, th: sp.y / 110 };
  const tw = (sp.x / 110).toFixed(2);   // troop-widths from left edge
  const th = (sp.y / 110).toFixed(2);   // troop-heights from top edge

  el.style.display = '';
  el.style.left = (e.clientX + 18) + 'px';
  el.style.top  = (e.clientY + 18) + 'px';
  el.innerHTML =
    'x: ' + sp.x.toFixed(1) + '   y: ' + sp.y.toFixed(1) +
    '<br>' + tw + ' tw from left · ' + th + ' th from top';
});

function advanceRoundState(fromAuto){
  if(gameOver) return;
  if(fromAuto){
    if(typeof window.__isBattleOpen === 'function' && window.__isBattleOpen()) return;
    if(typeof window.__isKangCaoOpen === 'function' && window.__isKangCaoOpen()) return;

  }
  cancelAutoAdvance();                        // ensure no lingering timer double-advances!
  aiAwaitingAdvance = false;                  // ★ NEW — AI may fire again
  _aiAttackPendingAdvance = false;
  if(typeof kangCaoSelectionActive !== 'undefined' && kangCaoSelectionActive){
    endKangCaoCheck();   // clear stale highlight state before advancing
  }
  if(!fromAuto) pushUndoSnapshot('回合前進');
  let newRound=false;
  stateIndex++;
  if(stateIndex>=stateSequence.length){
    // Round 6 has just finished — game ends here
    if(currentRound >= 6){
      endGame();
      return;
    }
    stateIndex=0;
    currentRound++;
    newRound=true;
    processRecovery(currentRound);
    autoFlipPieces();
    autoFlipStrategists();
    autoFlipEmperor();
    if(document.getElementById('auto-turn').checked){
      isCaoCaoTurn = score > CONFIG.autoTurnThreshold - 1;
      applyTurnVisual();
    }
  }
  updateIndicator();
  if(newRound && score >= CONFIG.kangcaoThreshold){
    { const _b = document.getElementById('kangcao-btn'); if (_b) _b.classList.add('needs-roll'); }
    if (typeof window.__openKangCaoUI === 'function') window.__openKangCaoUI('round');
  }
  scheduleAutoSave();
  scheduleAICheck();
}

function endGame(){
  gameOver = true;
  const caoWins = score >= 8;
  const banner = document.getElementById('game-over-banner');
  const title = document.getElementById('game-over-title');
  const body = document.getElementById('game-over-body');
  if(title) title.textContent = caoWins ? '曹操方勝利！' : '反曹方勝利！';
  if(body) body.textContent = `最終資源點：${score} / 8 · 曹操方${caoWins ? '達成' : '未達成'}勝利條件`;
  if(banner){
    banner.classList.add('show');
    banner.classList.toggle('cao-wins', caoWins);
    banner.classList.toggle('anti-wins', !caoWins);
  }
  // Block all further interaction
  const board = document.getElementById('game-board');
  if(board) board.style.pointerEvents = 'none';
}

/* Hide the game-over banner WITHOUT resetting — lets the player review
   the final board. The board stays non-interactive; the 重置 button in
   the top bar can still be used to start a new game. */
function closeGameOverBanner(){
  const banner = document.getElementById('game-over-banner');
  if(banner) banner.classList.remove('show');
  const board = document.getElementById('game-board');
  if(board) board.style.pointerEvents = '';
  aiRunning = false;
  updateAIStatusBar();
}

function autoFlipPieces(){document.querySelectorAll('#content-liancao .chess-piece, #content-zhongli .chess-piece').forEach(p=>p.classList.remove('flipped'))}
function autoFlipStrategists(){document.querySelectorAll('.strategist-row .strategist-piece').forEach(p=>p.classList.remove('flipped'))}
function caoControlsYingchuan(){
  const prov = document.getElementById('region-yingchuan');
  if(!prov) return false;
  const troops = Array.from(prov.children).filter(c => c.classList && c.classList.contains('troop-wrapper') && !c.classList.contains('in-pool') && c.style.display !== 'none');
  if(troops.length === 0) return false;
  const hasCao = troops.some(w => troopConfig[w.dataset.troop] && troopConfig[w.dataset.troop].faction === 'caocao');
  const hasNonCao = troops.some(w => troopConfig[w.dataset.troop] && troopConfig[w.dataset.troop].faction !== 'caocao');
  return hasCao && !hasNonCao;
}
window.caoControlsYingchuan = caoControlsYingchuan;
function syncEmperorAvailability(){
  const emp = document.getElementById('emperor-piece');
  if(!emp) return;
  const owned = caoControlsYingchuan();
  emp.classList.toggle('emperor-locked', !owned);
  if(!owned){
    emp.classList.add('flipped');
    emp.title = '曹操未控制潁川（已鎖定，無法使用獻帝）';
  } else {
    emp.title = '漢獻帝（曹操控制潁川時每回合限用一次）';
  }
}
window.syncEmperorAvailability = syncEmperorAvailability;
function autoFlipEmperor(){
  const e = document.getElementById('emperor-piece');
  if(!e) return;
  if(caoControlsYingchuan()){
    e.classList.remove('flipped');
    e.classList.remove('emperor-locked');
  } else {
    e.classList.add('flipped');
    e.classList.add('emperor-locked');
  }
}

function updateIndicator(){
  if (typeof window.__isBattleOpen === 'function' && window.__isBattleOpen()) return;
  const ind=document.getElementById('round-indicator');

  ind.classList.remove('cao','anti-cao');
  const baseColor = stateSequence[stateIndex].color;
  const actualColor = isCaoCaoTurn ? baseColor : (baseColor === 'cao' ? 'anti-cao' : 'cao');
  ind.classList.add(actualColor);

  // ★ Rotate 0 → -90 → -180 as stateIndex goes 3 → 2 → 1 (per pair of turns)
  const rot = -Math.floor(stateIndex / 2) * 90;
  ind.style.setProperty('--ri-rot', rot + 'deg');

  // ★ Flip to back on even rounds; front on odd rounds
  ind.classList.toggle('flipped', (currentRound % 2 === 0));

  const t = document.getElementById('round-'+currentRound);
  const l  = t.offsetLeft + (t.offsetWidth  / 2) - (ind.offsetWidth  / 2);
  const tp = t.offsetTop  + (t.offsetHeight / 2) - (ind.offsetHeight / 2);
  ind.style.left = l + 'px';
  ind.style.top  = tp + 'px';
}

/* ★ New click handler: left half = step back, right half = step forward */
function handleRoundIndicatorClick(e){
  if (e) e.stopPropagation();
  const rect = e.currentTarget.getBoundingClientRect();
  const clickX = e.clientX - rect.left;
  if (clickX < rect.width / 2) {
    stepRoundState(-1);
  } else {
    stepRoundState(1);
  }
}

/* ★ Manual step -1 / +1 through the state sequence.
   Forward uses the existing advanceRoundState (which handles recovery,
   auto-flips, round transitions, and the 抗曹 prompt).
   Backward just steps indices — no recovery reversal. */
function stepRoundState(delta){
  if (gameOver) return;
  if (delta > 0) {
    advanceRoundState();
    return;
  }
  // Backward
  if (stateIndex === 0) {
    if (currentRound <= 1) return;          // already at the very start
    currentRound--;
    stateIndex = stateSequence.length - 1;
  } else {
    stateIndex--;
  }
  updateIndicator();
  scheduleAutoSave();
}
function flipStrategist(el){
  el.classList.toggle('flipped');
  // ★ NEW: while 抗曹 check is active, using a strategist prompts the 抗曹 button
  if (typeof kangCaoSelectionActive !== 'undefined' && kangCaoSelectionActive){
    const btn = document.getElementById('kangcao-btn');
    const fac = el.dataset && el.dataset.faction;
    if (el.classList.contains('flipped')){
      // Strategist just got used → stop its pulse, glow the 抗曹 button
      el.classList.remove('kangcao-strat-cao','kangcao-strat-anti');
      if (btn){
        btn.classList.remove('reroll-cao','reroll-anti');
        if (fac === 'caocao') btn.classList.add('reroll-cao');
        else if (fac)         btn.classList.add('reroll-anti');
      }
    } else {
      // Un-flipped (player toggled back) → restore the pulse
      if (fac === 'caocao')      el.classList.add('kangcao-strat-cao');
      else if (fac)              el.classList.add('kangcao-strat-anti');
    }
  }
}

function flipEmperor(e){
  if(e) e.stopPropagation();
  const emp = document.getElementById('emperor-piece');
  if(!emp) return;
  if(!caoControlsYingchuan()){
    syncEmperorAvailability();
    if(typeof showToast === 'function') showToast('曹操未控制潁川，無法使用獻帝！');
    return;
  }
  emp.classList.toggle('flipped');
}
function flipEmperorToBack(){const emp=document.getElementById('emperor-piece');if(emp&&!emp.classList.contains('flipped'))emp.classList.add('flipped');}
function isFactionAlliedToCao(faction){return !!document.querySelector('#content-liancao .chess-piece.piece-'+faction);}
function checkEmperorFlipOnTroopMove(faction){
  if(!caoControlsYingchuan()){ flipEmperorToBack(); return; }
  if(!isCaoCaoTurn)return;
  if(!faction||faction==='caocao')return;
  if(!isFactionAlliedToCao(faction))return;
  flipEmperorToBack();
}
function checkEmperorFlipOnDiploMove(srcId,destId,wasFlipped){
  if(!isCaoCaoTurn)return;
  if(!wasFlipped)return;
  const s=DIPLO_LEVEL[srcId]; const dReal=DIPLO_LEVEL[destId];
  if(s===undefined||dReal===undefined)return;
  if(dReal>s)flipEmperorToBack();
}

function autoDeclareWar(targetProvince){
  const fancaoArea=document.querySelector('#content-fancao .piece-area');
  if(!fancaoArea)return;
  const factionsHere=new Set();
  targetProvince.querySelectorAll('.troop-wrapper').forEach(w=>{
    const f=troopConfig[w.dataset.troop].faction;
    if(f && f!=='caocao') factionsHere.add(f);
  });
  factionsHere.forEach(faction=>{
    if(fallenFactions.has(faction)) return;
    if(fancaoArea.children.length>=CONFIG.maxAntiCao) return;
    const piece=document.querySelector('#content-liancao .chess-piece.piece-'+faction+', #content-zhongli .chess-piece.piece-'+faction);
    if(!piece) return;
    const fr=piece.getBoundingClientRect();
    fancaoArea.appendChild(piece);
    const lr=piece.getBoundingClientRect();
    const dx=(fr.left-lr.left)/currentScale, dy=(fr.top-lr.top)/currentScale;
    piece.style.transition='none';
    piece.style.transform='translate('+dx+'px, '+dy+'px)';
    void piece.offsetWidth;
    piece.style.transition='transform .3s ease';
    piece.style.transform='';
    piece.classList.add('flipped');
    setTimeout(()=>{piece.style.transition='';piece.style.transform='';},320);
    if(window.__fx){
      if(window.__fx.afterimage) window.__fx.afterimage(fr, lr, piece, '#dc2626');
      if(window.__fx.stampSeal) window.__fx.stampSeal(piece, '反', '#dc2626');
    }
  });
  updateDiploHeights();
}

function checkFactionFall(faction){
  if(!faction || faction==='caocao') return;
  if(fallenFactions.has(faction)) return;
  let hasOnMap=false;
  for(const id in troopState){
    if(troopConfig[id].faction !== faction) continue;
    const loc=troopState[id].location;
    if(loc && loc.startsWith('region-')){hasOnMap=true;break;}
  }
  if(!hasOnMap) eliminateFaction(faction);
}

function eliminateFaction(faction){
  if(fallenFactions.has(faction)) return;
  fallenFactions.add(faction);
  const elimContent=document.getElementById('eliminated-content');
  // Auto-expand the eliminated pool so the user can see newly eliminated pieces
  const elimZone=document.getElementById('eliminated-zone');
  if(elimZone && elimZone.classList.contains('collapsed')){
    elimZone.classList.remove('collapsed');
    updatePoolToggles();
  }
  for(const id in troopState){
    if(troopConfig[id].faction !== faction) continue;
    troopState[id].location='eliminated';
    troopState[id].hp=0;
    const wrapper=document.getElementById('tw-'+id);
    if(wrapper){
      wrapper.classList.add('in-pool');
      wrapper.classList.remove('in-external');
      wrapper.style.setProperty('--offset-x','0px');
      wrapper.style.setProperty('--offset-y','0px');
      wrapper.style.setProperty('--drag-x','0px');
      wrapper.style.setProperty('--drag-y','0px');
      wrapper.style.display='';
      elimContent.appendChild(wrapper);
    }
  }
  document.querySelectorAll('.troop-badge[data-troop]').forEach(badge=>{
    const id=badge.dataset.troop;
    if(troopConfig[id] && troopConfig[id].faction===faction) badge.remove();
  });
  const strat=document.querySelector('.strategist-row .strategist-piece[data-faction="'+faction+'"]');
  if(strat) elimContent.appendChild(strat);
  const diplo=document.querySelector('.chess-piece.piece-'+faction);
  if(diplo) elimContent.appendChild(diplo);
  { const _b = document.getElementById('kangcao-btn'); if (_b) _b.classList.add('needs-roll'); }
  updateDiploHeights();
  recalcVP();
  updateRecoveryBadgeSizes();
  if (typeof window.__openKangCaoUI === 'function') window.__openKangCaoUI('elimination', faction);
}

let selectedPiece=null;
let kangCaoPickedPiece = null;
function handlePieceClick(el,e){
  e.stopPropagation();
  if(el.parentElement && el.parentElement.closest('#eliminated-content')) return;

  // ── 抗曹 active ──
  if(kangCaoSelectionActive){
    if(el.classList.contains('kangcao-target')){
      if(selectedPiece === el){
        // Click same → deselect → restore strategist glows
        el.classList.remove('highlighted');
        selectedPiece = null;
        restoreKangCaoGlows();
      } else {
        if(selectedPiece) selectedPiece.classList.remove('highlighted');
        selectedPiece = el;
        el.classList.add('highlighted');
        // Pause strategist + button glows while a piece is selected
        pauseKangCaoGlows();
      }
      return;
    }
    // Non-target piece → deselect current selection
    if(selectedPiece){
      selectedPiece.classList.remove('highlighted');
      selectedPiece = null;
      restoreKangCaoGlows();
    }
    return;
  }

  // ── Normal mode ──
  if(selectedPiece===el){el.classList.toggle('flipped');el.classList.remove('highlighted');selectedPiece=null}
  else{if(selectedPiece)selectedPiece.classList.remove('highlighted');selectedPiece=el;el.classList.add('highlighted')}
}
function handleTargetClick(id){
  if(!selectedPiece)return;
  const tc=document.getElementById(id);
  if(!tc) return;
  const tpa=tc.querySelector('.piece-area');
  if(!tpa) return;

  // Click same area → deselect
  if(tpa===selectedPiece.parentElement){
    selectedPiece.classList.remove('highlighted');
    selectedPiece=null;
    if(kangCaoSelectionActive) restoreKangCaoGlows();
    return;
  }

  // ── 抗曹: only allow one-step-down moves ──
  if(kangCaoSelectionActive){
    const srcId = selectedPiece.parentElement.parentElement.id;
    const validDest =
      (srcId === 'content-liancao' && id === 'content-zhongli') ||
      (srcId === 'content-zhongli' && id === 'content-fancao');
    if(!validDest) return;   // ignore invalid column, keep selection
  }

  if(tpa.children.length>=4){selectedPiece.classList.remove('highlighted');selectedPiece=null;return}
  pushUndoSnapshot('拉攏');
  const wasKangCao = kangCaoSelectionActive;
  const movedPiece=selectedPiece;
  const srcContentId=movedPiece.parentElement.parentElement.id;
  const wasFlipped=movedPiece.classList.contains('flipped');
  const fr=movedPiece.getBoundingClientRect();
  movedPiece.classList.remove('highlighted');
  tpa.appendChild(movedPiece);
  const lr=movedPiece.getBoundingClientRect();
  const dx=(fr.left-lr.left)/currentScale,dy=(fr.top-lr.top)/currentScale;
  movedPiece.style.transition='none';
  movedPiece.style.transform='translate('+dx+'px, '+dy+'px)';
  void movedPiece.offsetWidth;
  movedPiece.style.transition='transform .3s ease';
  movedPiece.style.transform='';
  movedPiece.classList.add('flipped');
  setTimeout(()=>{movedPiece.style.transition='';movedPiece.style.transform='';},300);
  if(window.__fx){
    const _sCol = id === 'content-liancao' ? '#2563eb' : (id === 'content-fancao' ? '#dc2626' : '#d97706');
    const _sLbl = id === 'content-liancao' ? '聯' : (id === 'content-fancao' ? '反' : '中');
    window.__fx.playSfx('diplo');
    if(window.__fx.afterimage) window.__fx.afterimage(fr, lr, movedPiece, _sCol);
    if(window.__fx.stampSeal) window.__fx.stampSeal(movedPiece, _sLbl, _sCol);
  }
  selectedPiece=null;
  updateDiploHeights();
  checkEmperorFlipOnDiploMove(srcContentId,id,wasFlipped);

  if(wasKangCao){
    // 抗曹 resolve: clear everything, DON'T advance the round counter
    endKangCaoCheck();
  } else {
    scheduleAutoAdvance();
  }
  scheduleAutoSave();
}

let initialDiploHTML=[];
function captureDiploHTML(){
  initialDiploHTML=[];
  document.querySelectorAll('.piece-area').forEach(area=>{initialDiploHTML.push({el:area,html:area.innerHTML});});
}
function restoreDiploHTML(){
  initialDiploHTML.forEach(({el,html})=>{el.innerHTML=html;});
  selectedPiece=null;
  updateDiploHeights();
}

const troopState={};

const OVERFLOW_ALLOWED=30;
let TS=110, GAP_X=28, GAP_Y=12;
let BTN_OFFSET_X=2, BTN_W=24, BTN_OFFSET_Y=33, BTN_H=44;

/* Gaps shrink faster than the CSS zoom when the board is scaled down,
   so troops and their +/- buttons sit tighter together at 90% / 85%. */
function updateLayoutConstants(){
  const s = displayScale;
  const g = Math.pow(s, 1.5);   // 1.0 → 1.0 · 0.9 → 0.854 · 0.85 → 0.784
  GAP_X        = Math.round(28 * g);
  GAP_Y        = Math.round(12 * g);
  BTN_OFFSET_X = Math.round(2  * g);
  // TS, BTN_W, BTN_H, BTN_OFFSET_Y keep their base values —
  // they describe actual tile/button dimensions, not spacing.
}

function buildHpIndicators(maxHp){
  let html='';
  html+='<div class="hp-indicator hp-top">'+'<span></span>'.repeat(maxHp)+'</div>';
  if(maxHp-1>0)html+='<div class="hp-indicator hp-right">'+'<span></span>'.repeat(maxHp-1)+'</div>';
  if(maxHp-2>0)html+='<div class="hp-indicator hp-bottom">'+'<span></span>'.repeat(maxHp-2)+'</div>';
  if(maxHp-3>0)html+='<div class="hp-indicator hp-left">'+'<span></span>'.repeat(maxHp-3)+'</div>';
  return html;
}

function buildTroopHTML(id){
  const cfg=troopConfig[id];
  const fc=FC[cfg.faction];
  const classes=['troop-piece'];
  if(cfg.cavalry)classes.push('cavalry');
  const wStyle='--p-outer:'+fc.o+';--p-inner:'+fc.i+';--p-border:'+fc.b;
  const costHTML=(cfg.cost!==undefined)?'<div class="troop-cost">'+cfg.cost+'</div>':'';
  return '<div class="troop-wrapper" id="tw-'+id+'" data-troop="'+id+'" style="'+wStyle+'">'
+'<div class="'+classes.join(' ')+'" onclick="handleTroopClick(\''+id+'\', event)" onpointerdown="handleTroopPointerDown(\''+id+'\', event)">'
    +buildHpIndicators(cfg.maxHp)
    +'<div class="troop-inner">'
    +'<div class="troop-name-v">'+cfg.name.map(c=>'<span>'+c+'</span>').join('')+'</div>'
    +'<div class="troop-combat">'+cfg.combat+'</div>'
    +costHTML
    +'</div></div>'
    +'<div class="troop-buttons">'
    +'<button onclick="changeTroopHp(\''+id+'\', 1, event)">+</button>'
    +'<button onclick="changeTroopHp(\''+id+'\', -1, event)">−</button>'
    +'</div></div>';
}

function rectsOverlap(x1,y1,w1,h1,x2,y2,w2,h2){return x1<x2+w2&&x1+w1>x2&&y1<y2+h2&&y1+h1>y2;}

function getLabelRect(province){
  const labelMap={'region-chenliu':'label-chenliu','region-huainan':'label-huainan','region-qiao':'label-qiao','region-pei':'label-pei'};
  const labelId = labelMap[province.id];
  if(!labelId) return null;
  const container = document.getElementById(labelId);
  if(!container) return null;
  const nameEl=container.querySelector('.region-name');
  const circleEl=container.querySelector('.resource-circle');
  if(!nameEl) return null;
  const pRect=province.getBoundingClientRect();
  const effW = province.offsetWidth || 1;
  const effH = province.offsetHeight || 1;
  // Convert zoomed screen pixels back to unscaled province coordinates
  const scaleX = pRect.width > 0 ? pRect.width / effW : 1;
  const scaleY = pRect.height > 0 ? pRect.height / effH : 1;
  const nRect=nameEl.getBoundingClientRect();
  let minX=nRect.left,maxX=nRect.right,minY=nRect.top,maxY=nRect.bottom;
  if(circleEl){
    const cRect=circleEl.getBoundingClientRect();
    minX=Math.min(minX,cRect.left);maxX=Math.max(maxX,cRect.right);
    minY=Math.min(minY,cRect.top);maxY=Math.max(maxY,cRect.bottom);
  }
  return {
    x:(minX-pRect.left)/scaleX,
    y:(minY-pRect.top)/scaleY,
    w:(maxX-minX)/scaleX,
    h:(maxY-minY)/scaleY
  };
}

function layoutRegion(provinceId){
  const province = document.getElementById(provinceId);
  if(!province) return;
  const wrappers = Array.from(province.children).filter(
    c => c.classList && c.classList.contains('troop-wrapper') && !c.classList.contains('in-pool') && c.style.display !== 'none'
  );
  if(wrappers.length === 0) return;

  const byId = new Map();
  for(const w of wrappers){
    const id = w.dataset.troop;
    if(id) byId.set(id, w);
  }
  const orderedIds = sortTroopIds(Array.from(byId.keys()), troopConfig);
  const bounds = PROVINCE_BOUNDS[provinceId];
  const W = province.offsetWidth || (bounds ? bounds.width : 0);
  const H = province.offsetHeight || (bounds ? bounds.height : 0);
  const forbidden = FORBIDDEN_RECTS[provinceId] || [];
  const labelRect = getLabelRect(province);
  const constants = getLayoutConstants(typeof displayScale === 'number' ? displayScale : 1);

  const result = computeRegionLayout({
    width: W,
    height: H,
    troopIds: orderedIds,
    troopConfig,
    forbidden,
    labelRect,
    constants
  });

  // Apply deterministic auto-grid positions and clear any stale drag offsets
  for(const pos of result.positions){
    const w = byId.get(pos.id);
    if(!w) continue;
    w.style.setProperty('--drag-x', '0px');
    w.style.setProperty('--drag-y', '0px');
    w.style.setProperty('--offset-x', pos.offX + 'px');
    w.style.setProperty('--offset-y', pos.offY + 'px');
    w.style.setProperty('--piece-scale', String(result.pieceScale));
    const piece = w.querySelector('.troop-piece');
    if(piece) piece.style.removeProperty('--piece-scale');
  }
}

function relayoutAllRegions(){
  for(const pid of ALL_PROVINCE_IDS){
    layoutRegion(pid);
  }
}
function initTroops(){
  const provincesToLayout=new Set();
  for(const id in troopConfig){
    const cfg=troopConfig[id];
    troopState[id]={hp:cfg.maxHp,maxHp:cfg.maxHp,combat:cfg.combat,location:cfg.startProvince};
    if(cfg.startProvince==='available'){
      document.getElementById('pool-content').insertAdjacentHTML('beforeend',buildTroopHTML(id));
      const w=document.getElementById('tw-'+id);
      w.classList.add('in-pool');
      w.style.setProperty('--drag-x','0px');
      w.style.setProperty('--drag-y','0px');
    }else if(cfg.startProvince==='external'){
      document.getElementById('external-content').insertAdjacentHTML('beforeend',buildTroopHTML(id));
      const w=document.getElementById('tw-'+id);
      w.classList.add('in-pool','in-external');
      w.style.setProperty('--drag-x','0px');
      w.style.setProperty('--drag-y','0px');
    }else{
      const province=document.getElementById(cfg.startProvince);
      province.insertAdjacentHTML('beforeend',buildTroopHTML(id));
      provincesToLayout.add(cfg.startProvince);
    }
    updateTroopRotation(id);
  }
  provincesToLayout.forEach(layoutRegion);
}

function updateTroopRotation(id){
  const piece=document.querySelector('#tw-'+id+' .troop-piece');
  if(!piece)return;
  const st=troopState[id];
  if(!st)return;
  const steps=st.maxHp-st.hp;
  piece.style.setProperty('--rotation',(-steps*90)+'deg');
  // HP 5+ — each edge shows AT MOST `hp` lit boxes.
  // Grays are computed per edge from its own size, not from damage taken.
  if(st.maxHp>=5){
    const edges = [
      ['hp-top',    st.maxHp],       // N: 6 boxes
      ['hp-right',  st.maxHp - 1],   // E: 5
      ['hp-bottom', st.maxHp - 2],   // S: 4
      ['hp-left',   st.maxHp - 3]    // W: 3
    ];
    edges.forEach(([cls, size]) => {
      if(size <= 0) return;
      const bar = piece.querySelector('.hp-indicator.' + cls);
      if(!bar) return;
      const grays = Math.max(0, size - st.hp);
      const spans = bar.querySelectorAll('span');
      spans.forEach((s, i) => s.classList.toggle('lost', i < grays));
    });
  }
}

function changeTroopHp(id,amount,e){
  if (e && e.stopPropagation) e.stopPropagation();
  const st=troopState[id];
  if(st.location==='recovering'||st.location==='available'||st.location==='external'||st.location==='eliminated')return;
  const newHp=st.hp+amount;
  if(newHp<0||newHp>st.maxHp)return;
  pushUndoSnapshot(amount>0?'徵召 +1兵力':'戰損 -1兵力');
  st.hp=newHp;
  updateTroopRotation(id);
  if(window.__fx){
    const _w = document.getElementById('tw-' + id);
    if(amount > 0){
      window.__fx.playSfx('heal');
      window.__fx.floatText(_w, '+1 兵力', '#4ade80');
      if(window.__fx.healMotes) window.__fx.healMotes(_w, '#4ade80');
    } else if(newHp === 0){
      window.__fx.playSfx('slash');
      window.__fx.floatText(_w, '陣亡！', '#ef4444');
      if(window.__fx.slashSplit) window.__fx.slashSplit(_w);
      window.__fx.flash('rgba(239,68,68,0.28)');
      window.__fx.shake();
    } else {
      window.__fx.playSfx('hit');
      window.__fx.floatText(_w, '-1', '#f87171');
    }
  }
  if(newHp === 0){
    moveTroopToRecovery(id);
  } else if(amount > 0){
    /* ★ 抗曹 徵召 (heal a wounded troop) → end the check, no round advance.
          Normal 行動 heal → auto-advance. */
    if(kangCaoSelectionActive){
      endKangCaoCheck();
    } else {
      scheduleAutoAdvance();
    }
  }
  checkBattleResolution();
  scheduleAutoSave();
}

function getRecoveryRound(round){
  return ((round - 1 + 2) % 6) + 1;
}

function moveTroopToRecovery(id){
  const st=troopState[id];
  const faction=troopConfig[id].faction;
  const sourceProvince=st.location;
  const recoveryRound=getRecoveryRound(currentRound);
  st.location='recovering';
  const wrapper=document.getElementById('tw-'+id);
  if(wrapper) wrapper.style.display='none';
  if(sourceProvince&&sourceProvince.startsWith('region-'))layoutRegion(sourceProvince);
  const area=document.querySelector('#round-'+recoveryRound+' .recovery-area');
  const badge=document.createElement('div');
  badge.className='troop-badge';
  badge.dataset.troop=id;
  badge.textContent=troopConfig[id].name.join('');
  badge.style.backgroundColor=FC[faction].o;
  area.appendChild(badge);
  updateRecoveryBadgeSizes();
  recalcVP();
  checkFactionFall(faction);
  scheduleAutoSave();
}

function updateRecoveryBadgeSizes(){
  document.querySelectorAll('.recovery-area').forEach(area=>{
    const badges=area.querySelectorAll('.troop-badge');
    badges.forEach(b=>b.classList.remove('count-1','count-2'));
    const n=badges.length;
    if(n===1) badges.forEach(b=>b.classList.add('count-1'));
    else if(n===2) badges.forEach(b=>b.classList.add('count-2'));
  });
}

function processRecovery(round){
  const area=document.querySelector('#round-'+round+' .recovery-area');
  if(!area)return;
  const badges=area.querySelectorAll('.troop-badge');
  badges.forEach(badge=>{
    const id=badge.dataset.troop;
    const st=troopState[id];
    if(!st)return;
    st.location='available';
    const wrapper=document.getElementById('tw-'+id);
    if(!wrapper){badge.remove();return;}
    wrapper.style.display='';
    wrapper.classList.add('in-pool');
    wrapper.classList.remove('in-external');
    wrapper.style.setProperty('--drag-x','0px');
    wrapper.style.setProperty('--drag-y','0px');
    wrapper.style.setProperty('--offset-x','0px');
    wrapper.style.setProperty('--offset-y','0px');
    st.hp=st.maxHp;
    updateTroopRotation(id);
    document.getElementById('pool-content').appendChild(wrapper);
    badge.remove();
  });
  updateRecoveryBadgeSizes();
}

function recalcVP(){
  if (typeof window.__isBattleOpen === 'function' && window.__isBattleOpen()) return;
  if(!document.getElementById('auto-vp').checked)return;
  // ★ NEW: Freeze VP display while a battle is in progress
  if(typeof pendingBattle !== 'undefined' && pendingBattle){
    return;
  }
  let total=0;
  for(const provId in PROVINCE_RESOURCES){
    const prov=document.getElementById(provId);
    if(!prov)continue;
    const troops=Array.from(prov.children).filter(c=>c.classList&&c.classList.contains('troop-wrapper')&&!c.classList.contains('in-pool')&&c.style.display!=='none');
    if(troops.length===0)continue;
    const hasCao=troops.some(w=>troopConfig[w.dataset.troop].faction==='caocao');
    const hasNonCao=troops.some(w=>troopConfig[w.dataset.troop].faction!=='caocao');
    if(hasCao&&!hasNonCao)total+=PROVINCE_RESOURCES[provId];
  }
  score=total;
  document.getElementById('score-display').innerText=total;
  // Victory glow when Cao controls ≥ 8
  const box = document.querySelector('.score-box');
  if(box) box.classList.toggle('victory', total >= 8);
  // ★ NEW: update danger coloring
  updateVPDangerClasses();
  syncEmperorAvailability();
}

/* ★ NEW: VP danger color classes
   VP = 6  → vivid red (Cao goes second AND 抗曹 check triggers next round)
   VP 1–5  → muted red (Cao goes second but no 抗曹 check)
   other   → normal                                                    */
function updateVPDangerClasses(){
  const el = document.getElementById('score-display');
  if(!el) return;
  el.classList.remove('vp-danger-mild','vp-danger-extreme');
  if(score === 6){
    el.classList.add('vp-danger-extreme');
  } else if(score >= 1 && score <= 5){
    el.classList.add('vp-danger-mild');
  }
}

let selectedTroops=[];
let dragJustEnded=false;

function handleTroopClick(id,e){
  if(dragJustEnded)return;
  e.stopPropagation();
  const wrapper=document.getElementById('tw-'+id);
  if(!wrapper)return;

  /* ★ If a troop is already selected and this click lands on a DIFFERENT province,
        treat it as "drop here" — route to province click logic (attack / deploy). */
  if (selectedTroops.length >= 1
      && selectedTroops[0].parentElement !== wrapper.parentElement
      && !selectedTroops.includes(wrapper)){
    const provEl = wrapper.parentElement;
    if (provEl && provEl.classList && provEl.classList.contains('map-region')){
      handleProvinceClick(provEl.id, e);
      return;
    }
  }

  /* Clean up any ghost spawned by pointerdown */
  destroyGhost();

  if(kangCaoSelectionActive && wrapper.classList.contains('kangcao-target')){
    endKangCaoCheck();
    scheduleAutoSave();
    return;
  }
	const piece=wrapper.querySelector('.troop-piece');
  const idx=selectedTroops.indexOf(wrapper);
  if(idx>=0){
    piece.classList.remove('highlighted');
    selectedTroops.splice(idx,1);
    if(selectedTroops.length>0){
      createGhost(selectedTroops.map(w => w.dataset.troop));
    }
    refreshReachOverlayFromSelection();
    return;
  }
  if(selectedTroops.length>=2)return;
  if(selectedTroops.length===1&&selectedTroops[0].parentElement!==wrapper.parentElement)return;
  piece.classList.add('highlighted');
  selectedTroops.push(wrapper);
  createGhost(selectedTroops.map(w => w.dataset.troop));
  if(e && typeof e.clientX === 'number') moveGhostTo(e.clientX, e.clientY);
  refreshReachOverlayFromSelection();
}

/* 抗曹判定 — cancel the current pick (clears the yellow ring only) */
function cancelKangCaoPick(){
  if(kangCaoPickedPiece) kangCaoPickedPiece.classList.remove('kangcao-picked');
  kangCaoPickedPiece = null;
}
let dragState=null;
/* ★ Ghost preview state for manual troop placement */
let ghostState = null;
let ghostMoveListener = null;

function getGhostScale(){
  return (typeof currentScale === 'number' && currentScale > 0) ? currentScale : 1;
}

function createGhost(troopIdOrIds){
  destroyGhost();
  const ids = Array.isArray(troopIdOrIds) ? troopIdOrIds : [troopIdOrIds];
  const scale = getGhostScale();

  const ghostEls = [];
  const keptIds = [];
  const relOffsets = [];
  let baseOx = null, baseOy = null;

  ids.forEach(id => {
    const wrapper = document.getElementById('tw-' + id);
    if (!wrapper) return;
    const piece = wrapper.querySelector('.troop-piece');
    if (!piece) return;

    /* ★ Read this troop's board-local offset so we can preserve
          vertical / horizontal / diagonal arrangement. */
    const ox = parseFloat(wrapper.style.getPropertyValue('--offset-x')) || 0;
    const oy = parseFloat(wrapper.style.getPropertyValue('--offset-y')) || 0;
    if (baseOx === null){ baseOx = ox; baseOy = oy; }
    relOffsets.push({ x: (ox - baseOx) * scale, y: (oy - baseOy) * scale });

    const ghost = document.createElement('div');
    ghost.className = 'troop-ghost';

    const inner = document.createElement('div');
    inner.className = 'troop-ghost-inner';
    inner.style.zoom = scale;

    const clone = piece.cloneNode(true);
    clone.classList.remove('highlighted', 'dragging');
    clone.removeAttribute('onclick');
    clone.removeAttribute('onmousedown');
    clone.removeAttribute('onpointerdown');

    ['--p-outer', '--p-inner', '--p-border'].forEach(v => {
      const val = wrapper.style.getPropertyValue(v);
      if (val) clone.style.setProperty(v, val);
    });

    inner.appendChild(clone);
    ghost.appendChild(inner);
    document.body.appendChild(ghost);

    ghostEls.push(ghost);
    keptIds.push(id);
  });

  if (ghostEls.length === 0) return null;

  ghostState = {
      els: ghostEls,
      relOffsets: (function(){
        const arr = [];
        let bx = null, by = null;
        ids.forEach(id => {
          const w = document.getElementById('tw-' + id);
          if (!w) return;
          const ox = parseFloat(w.style.getPropertyValue('--offset-x')) || 0;
          const oy = parseFloat(w.style.getPropertyValue('--offset-y')) || 0;
          if (bx === null){ bx = ox; by = oy; }
          arr.push({ x: (ox - bx) * scale, y: (oy - by) * scale });
        });
        return arr;
      })(),
      troopIds: ids.slice(),
      scale: scale
    };
  ghostMoveListener = function(e){
    if (!ghostState) return;
    positionGhosts(e.clientX, e.clientY);
  };
  document.addEventListener('pointermove', ghostMoveListener);
  return ghostEls;
}

function positionGhosts(clientX, clientY){
  if (!ghostState) return;
  ghostState.els.forEach((el, i) => {
    const rel = (ghostState.relOffsets && ghostState.relOffsets[i]) || { x: 0, y: 0 };
    el.style.left = (clientX + rel.x) + 'px';
    el.style.top  = (clientY + rel.y) + 'px';
  });
}

function moveGhostTo(clientX, clientY){
  positionGhosts(clientX, clientY);
}

function destroyGhost(){
  if (ghostMoveListener){
    document.removeEventListener('pointermove', ghostMoveListener);
    ghostMoveListener = null;
  }
  if (ghostState && ghostState.els){
    ghostState.els.forEach(el => {
      if (el && el.parentNode) el.parentNode.removeChild(el);
    });
  }
  ghostState = null;
}

function computeDropOffset(provinceEl, clientX, clientY){
  const r = provinceEl.getBoundingClientRect();
  const cx = r.left + r.width  / 2;
  const cy = r.top  + r.height / 2;
  const s  = getGhostScale();
  return { x: (clientX - cx) / s, y: (clientY - cy) / s };
}

function handleTroopPointerDown(id, e){
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  if (e.target.tagName === 'BUTTON') return;
  const st = troopState[id];
  if (st && st.location === 'eliminated') return;
  e.preventDefault();
  const wrapper = document.getElementById('tw-' + id);
  if (!wrapper) return;
  if (dragState) return;
  const parentProv = wrapper.closest('.map-region');
  if (parentProv) parentProv.classList.add('has-dragging');
  dragState = { wrapper, startX: e.clientX, startY: e.clientY, dragging: false, troopId: id };

  /* ★ Preview the INTENDED final selection during the drag:
       • nothing selected   → preview [this]
       • 1 selected in same → preview [existing, this]
       • 2 selected         → preview that pair
       • 1 selected elsewhere → preview [this] */
  let previewIds = selectedTroops.map(w => w.dataset.troop);
  if (!previewIds.includes(id)){
    const sameProv = selectedTroops.length === 0
                  || (selectedTroops[0].parentElement === wrapper.parentElement);
    if (previewIds.length < 2 && sameProv) previewIds.push(id);
    else previewIds = [id];
  }
  if (previewIds.length === 0) previewIds = [id];

  createGhost(previewIds);
  moveGhostTo(e.clientX, e.clientY);
  {
    const faction = troopConfig[id].faction;
    const src = (wrapper.parentElement && wrapper.parentElement.classList.contains('map-region'))
        ? wrapper.parentElement.id : null;
    if (src){
      const reachable = computeReachableProvinces(src, faction);
      renderReachOverlay(src, reachable);
    } else if (wrapper.classList.contains('in-external')){
      renderReachOverlay(null, new Set());
    } else {
      const reachable = computePoolReachableProvinces(faction);
      renderReachOverlay(null, reachable);
    }
  }
  document.addEventListener('pointermove', handlePointerMove);
  document.addEventListener('pointerup', handlePointerUp);
  document.addEventListener('pointercancel', handlePointerUp);
}

function handlePointerMove(e){
  if (!dragState) return;
  const dx = e.clientX - dragState.startX;
  const dy = e.clientY - dragState.startY;
  if (!dragState.dragging && Math.hypot(dx, dy) > 5){
    dragState.dragging = true;
  }
  /* Ghost position is handled by ghostMoveListener in createGhost(). */
}

function handlePointerUp(e){
  const cancelled = (e.type === 'pointercancel');
  document.removeEventListener('pointermove', handlePointerMove);
  document.removeEventListener('pointerup', handlePointerUp);
  document.removeEventListener('pointercancel', handlePointerUp);
  document.body.style.cursor = '';
  if (!dragState) return;
  const { wrapper, dragging } = dragState;
  const parentProv = wrapper.closest('.map-region');
  if (parentProv) parentProv.classList.remove('has-dragging');
  if (cancelled){
    destroyGhost(); clearReachOverlay(); dragState = null; return;
  }
  if (dragging){
    dragJustEnded = true;
    setTimeout(() => { dragJustEnded = false; }, 50);
    const elem = document.elementFromPoint(e.clientX, e.clientY);
    let target = null, t = elem;
    while (t){
      if (t.classList && t.classList.contains('map-region')){ target = { type: 'province', el: t }; break; }
      if (t.id === 'external-zone'){ target = { type: 'external' }; break; }
      if (t.id === 'available-zone'){ target = { type: 'pool' }; break; }
      t = t.parentElement;
    }
    if (target && target.type === 'province'){
      const realId = resolveProvinceFromClick(target.el.id, e.clientX, e.clientY);
      if (realId === null) target = null;
      else {
        const realEl = document.getElementById(realId);
        if (realEl) target.el = realEl;
      }
    }
    if (target){
      if (target.type === 'province') dropTroopOnProvince(wrapper, target.el, false, e.clientX, e.clientY);
      else if (target.type === 'external') dropTroopOnExternal(wrapper);
      else if (target.type === 'pool') dropTroopOnPool(wrapper);
    }
    destroyGhost(); clearReachOverlay(); dragState = null; return;
  }
  /* Not dragging — keep ghost alive, the click event handles selection */
  dragState = null;
}

function dropTroopOnExternal(wrapper){
  const id=wrapper.dataset.troop;
  if(troopState[id].location==='eliminated')return;
  const ext=document.getElementById('external-content');
  if(!ext)return;
  if(wrapper.parentElement===ext)return;
  pushUndoSnapshot('移至外部隊');
  // auto-expand external pool if collapsed
  const extZone=document.getElementById('external-zone');
  if(extZone && extZone.classList.contains('collapsed')){
    extZone.classList.remove('collapsed');
    updatePoolToggles();
  }
  wrapper.classList.add('in-pool','in-external');
  wrapper.style.setProperty('--offset-x','0px');
  wrapper.style.setProperty('--offset-y','0px');
  wrapper.style.setProperty('--drag-x','0px');
  wrapper.style.setProperty('--drag-y','0px');
  ext.appendChild(wrapper);
  troopState[id].location='external';
  troopState[id].hp=troopState[id].maxHp;
  updateTroopRotation(id);
  recalcVP();
  checkBattleResolution();     // ★
}

function dropTroopOnPool(wrapper){
  const id=wrapper.dataset.troop;
  if(troopState[id].location==='eliminated')return;
  const pool=document.getElementById('pool-content');
  if(!pool)return;
  if(wrapper.parentElement===pool)return;
  pushUndoSnapshot('移至待命');
  wrapper.classList.add('in-pool');
  wrapper.classList.remove('in-external');
  wrapper.style.setProperty('--offset-x','0px');
  wrapper.style.setProperty('--offset-y','0px');
  wrapper.style.setProperty('--drag-x','0px');
  wrapper.style.setProperty('--drag-y','0px');
  pool.appendChild(wrapper);
  troopState[id].location='available';
  troopState[id].hp=troopState[id].maxHp;
  updateTroopRotation(id);
  recalcVP();
  checkBattleResolution();     // ★
}

function dropTroopOnProvince(wrapper, targetProvince, animate, dropClientX, dropClientY){
  const id = wrapper.dataset.troop;
  if (troopState[id].location === 'eliminated') return;
  if (wrapper.classList.contains('in-external')) return;
  const isInPool = wrapper.classList.contains('in-pool');
  const targetId = targetProvince.id;
  const sourceProvince = (!isInPool && wrapper.parentElement) ? wrapper.parentElement.id : null;
  if (!isInPool && sourceProvince === targetId) return;
  const hasCoords = (typeof dropClientX === 'number' && typeof dropClientY === 'number');

  /* ★ Capture defender BEFORE the invader lands */
  let defenderFactionHere = null;
  if (!isInPool && sourceProvince && sourceProvince.startsWith('region-')){
    const existing = Array.from(targetProvince.children).find(c =>
      c.classList && c.classList.contains('troop-wrapper') &&
      !c.classList.contains('in-pool') && c.style.display !== 'none');
    if (existing){
      const ef = troopConfig[existing.dataset.troop].faction;
      const mf = troopConfig[id].faction;
      if (ef !== mf){
        const eCao  = (ef === 'caocao') || !!document.querySelector('#content-liancao .chess-piece.piece-'+ef);
        const mCao  = (mf === 'caocao') || !!document.querySelector('#content-liancao .chess-piece.piece-'+mf);
        const eAnti = !!document.querySelector('#content-fancao .chess-piece.piece-'+ef);
        const mAnti = !!document.querySelector('#content-fancao .chess-piece.piece-'+mf);
        const eNeutral = !eCao && !eAnti;
        const mNeutral = !mCao && !mAnti;
        if (!(eCao && mCao) && !(eAnti && mAnti) && !(eNeutral && mNeutral)){
          defenderFactionHere = ef;
        }
      }
    }
  }

  pushUndoSnapshot('出征');
  const fr = animate ? wrapper.getBoundingClientRect() : null;
  wrapper.classList.remove('in-pool', 'in-external');

  /* Always clear stale drag/offset values so every move snaps neatly
     into the province's deterministic auto-grid. */
  clearManagedTimer('troop-anim-' + id);
  wrapper.style.setProperty('--drag-x', '0px');
  wrapper.style.setProperty('--drag-y', '0px');
  wrapper.style.setProperty('--offset-x', '0px');
  wrapper.style.setProperty('--offset-y', '0px');
  wrapper.style.transition = '';
  wrapper.style.transform = '';

  targetProvince.appendChild(wrapper);
  if (isInPool){ troopState[id].hp = 1; updateTroopRotation(id); }
  troopState[id].location = targetId;

  if (sourceProvince) layoutRegion(sourceProvince);
  layoutRegion(targetId);

  if (animate && fr){
    const lr = wrapper.getBoundingClientRect();
    const effScale = (typeof currentScale === 'number' && currentScale > 0) ? currentScale : 1;
    const dx = (fr.left - lr.left) / effScale;
    const dy = (fr.top - lr.top) / effScale;
    wrapper.style.transition = 'none';
    wrapper.style.transform = 'translate(calc(-50% + var(--offset-x, 0px) + ' + dx + 'px), calc(-50% + var(--offset-y, 0px) + ' + dy + 'px))';
    void wrapper.offsetWidth;
    wrapper.style.transition = 'transform 0.4s ease';
    wrapper.style.transform = '';
    if(window.__fx && window.__fx.afterimage){
      const _fac = troopConfig[id] && troopConfig[id].faction;
      const _col = (_fac && typeof FC !== 'undefined' && FC[_fac]) ? FC[_fac].b : '#fbbf24';
      window.__fx.afterimage(fr, lr, wrapper, _col);
    }
    setManagedTimeout('troop-anim-' + id, () => {
      wrapper.style.transition = '';
      wrapper.style.transform = '';
    }, 450);
  }

  checkEmperorFlipOnTroopMove(troopConfig[id].faction);
  if (troopConfig[id].faction === 'caocao'){ autoDeclareWar(targetProvince); }

  if (!isInPool && sourceProvince && sourceProvince.startsWith('region-')
      && (defenderFactionHere
          || (pendingBattle
              && pendingBattle.targetProvince === targetId
              && pendingBattle.originProvince === sourceProvince
              && pendingBattle.invaderFaction === troopConfig[id].faction))){
    registerPendingBattle(targetId, sourceProvince, troopConfig[id].faction, [id], defenderFactionHere);
  }

  checkBattleResolution();
  recalcVP();

  if (kangCaoSelectionActive){
    endKangCaoCheck();
  } else {
    scheduleAutoAdvance();
  }
  scheduleAutoSave();
}

/* ══════════════════════════════════════════════════════════════════
   Province polygon hit-testing
   The .map-region divs are rectangles; the visible provinces are
   polygons. We test click coordinates against the real polygon so
   clicks near the diagonal edges (河內/陳留, 譙/汝南) go to the
   correct region. Order matches DOM so later = on-top.
   ══════════════════════════════════════════════════════════════════ */

function pointInPolygon(x, y, poly){
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++){
        const xi = poly[i][0], yi = poly[i][1];
        const xj = poly[j][0], yj = poly[j][1];
        const intersect = ((yi > y) !== (yj > y)) &&
                          (x < (xj - xi) * (y - yi) / (yj - yi) + xi);
        if (intersect) inside = !inside;
    }
    return inside;
}

/* Screen (clientX/Y) → SVG map coords (0..1450, 0..950) */
function screenToMapXY(clientX, clientY){
    const mapBox = document.querySelector('.map-box');
    if (!mapBox) return null;
    const svg = mapBox.querySelector('.map-svg') || mapBox.querySelector('svg');
    if (!svg) return null;
    try {
        const pt = svg.createSVGPoint();
        pt.x = clientX; pt.y = clientY;
        const sp = pt.matrixTransform(svg.getScreenCTM().inverse());
        return { x: sp.x, y: sp.y };
    } catch(e){ return null; }
}

/* Returns the province ID whose polygon contains (x,y),
   or null. Iterates in DOM order so later (on-top) wins. */
function topMostProvinceAt(x, y){
    let result = null;
    for (const id of Object.keys(PROVINCE_POLYGONS)){
        if (pointInPolygon(x, y, PROVINCE_POLYGONS[id])) result = id;
    }
    return result;
}

/* Reroute a click that landed on the wrong rectangular div. */
function resolveProvinceFromClick(provinceId, clientX, clientY){
    const pt = screenToMapXY(clientX, clientY);
    if (!pt) return provinceId;
    const realId = topMostProvinceAt(pt.x, pt.y);
    if (!realId) return null;              // outside all provinces → drop
    return realId;
}

/* ══════════════════════════════════════════════════════════════════
   Battle detection + retreat
   When troops move into a province held by a different faction,
   a "撤退" button appears below the rightmost invader.
   ══════════════════════════════════════════════════════════════════ */
let pendingBattle = null;

function registerPendingBattle(targetId, originId, invaderFaction, newInvaderIds, defenderFaction){
  if (pendingBattle &&
      pendingBattle.targetProvince === targetId &&
      pendingBattle.originProvince === originId &&
      pendingBattle.invaderFaction === invaderFaction){
    newInvaderIds.forEach(id => {
      if (!pendingBattle.invaderIds.includes(id)) pendingBattle.invaderIds.push(id);
    });
    if (!pendingBattle.defenderFaction && defenderFaction){
      pendingBattle.defenderFaction = defenderFaction;
    }
  } else {
    pendingBattle = {
      targetProvince: targetId,
      originProvince: originId,
      invaderFaction,
      invaderIds: [...newInvaderIds],
      defenderFaction: defenderFaction || null
    };
  }
  showRetreatButton();
  scheduleAutoSave();
  // Auto-open Battle UI when human is participating (skip pure AI-vs-AI autoplay)
  const isPureAI = (typeof modeConfig !== 'undefined' && modeConfig.cao === 'ai' && modeConfig.anti === 'ai');
  if (!isPureAI && typeof window.openBattleUI === 'function'){
    setTimeout(() => { if (pendingBattle) window.openBattleUI(pendingBattle); }, 80);
  }
}

function showRetreatButton(){
  // Retreat button now lives solely inside the Battle UI panel.
  document.querySelectorAll('.retreat-btn').forEach(b => b.remove());
  return;
  if (!pendingBattle) return;
  document.querySelectorAll('.retreat-btn').forEach(b => b.remove());
  const targetEl = document.getElementById(pendingBattle.targetProvince);
  if (!targetEl) return;
  let rightmost = null, maxX = -Infinity;
  pendingBattle.invaderIds.forEach(id => {
    const w = document.getElementById('tw-' + id);
    if (!w || w.parentElement !== targetEl) return;
    if (w.style.display === 'none') return;           /* ★ dead / hidden */
    const st = troopState[id];
    if (!st || st.hp <= 0) return;                    /* ★ no HP */
    if (st.location !== targetEl.id) return;          /* ★ no longer here */
    const x = parseFloat(w.style.getPropertyValue('--offset-x')) || 0;
    if (x > maxX){ maxX = x; rightmost = w; }
  });
  if (!rightmost) return;
  const btn = document.createElement('button');
  btn.className = 'retreat-btn';
  btn.textContent = '撤退';
  btn.onclick = (e) => retreatInvaders(e);
  btn._anchor = rightmost;
  document.body.appendChild(btn);
  positionRetreatButton(btn, rightmost);
  startRetreatButtonTracking(btn, rightmost);
}

/* The troop may still be animating (click-to-move uses a 400ms transform).
   Keep re-anchoring the button every frame until the animation ends. */
let _retreatTrackRaf = null;
function startRetreatButtonTracking(btn, anchor){
  if (_retreatTrackRaf) cancelAnimationFrame(_retreatTrackRaf);
  const start = performance.now();
  const DURATION = 550;   // covers the 400ms transform + safety margin
  function tick(now){
    if (!btn.isConnected || !anchor.isConnected){
      _retreatTrackRaf = null;
      return;
    }
    positionRetreatButton(btn, anchor);
    if (now - start < DURATION){
      _retreatTrackRaf = requestAnimationFrame(tick);
    } else {
      _retreatTrackRaf = null;
    }
  }
  _retreatTrackRaf = requestAnimationFrame(tick);
}

function positionRetreatButton(btn, anchor){
  if (!btn || !anchor) return;
  const r = anchor.getBoundingClientRect();
  btn.style.left = (r.left + r.width/2) + 'px';
  btn.style.top  = (r.bottom + 6) + 'px';
}

function repositionRetreatButton(){
  const btn = document.querySelector('.retreat-btn');
  if (!btn) return;
  const anchor = btn._anchor && btn._anchor.isConnected ? btn._anchor : null;
  if (!anchor){ btn.remove(); return; }
  positionRetreatButton(btn, anchor);
}

function hideRetreatButton(){
  document.querySelectorAll('.retreat-btn').forEach(b => b.remove());
}
function clearPendingBattle(){
  pendingBattle = null;
  hideRetreatButton();
}
window.clearPendingBattle = clearPendingBattle;

function retreatInvaders(event){
  if (event) event.stopPropagation();
  if (!pendingBattle) return;
  const { targetProvince, originProvince, invaderIds } = pendingBattle;
  const originEl = document.getElementById(originProvince);
  const targetEl = document.getElementById(targetProvince);
  if (!originEl){ pendingBattle = null; hideRetreatButton(); return; }

  invaderIds.forEach(id => {
    const w = document.getElementById('tw-' + id);
    if (!w) return;
    if (targetEl && w.parentElement !== targetEl) return;
    w.classList.remove('in-pool','in-external');
    w.style.setProperty('--offset-x','0px');
    w.style.setProperty('--offset-y','0px');
    originEl.appendChild(w);
    troopState[id].location = originProvince;
    updateTroopRotation(id);
  });
  if (targetEl) layoutRegion(targetProvince);
  layoutRegion(originProvince);
  recalcVP();
  pendingBattle = null;
  hideRetreatButton();
  scheduleAutoSave();
}

function checkBattleResolution(){
  if (!pendingBattle) return;
  const { targetProvince, invaderFaction, invaderIds } = pendingBattle;
  const targetEl = document.getElementById(targetProvince);
  if (!targetEl){ pendingBattle = null; hideRetreatButton(); return; }

  const defendersLeft = Array.from(targetEl.querySelectorAll('.troop-wrapper')).filter(w => {
    if (w.classList.contains('in-pool')) return false;
    if (w.style.display === 'none') return false;
    const tid = w.dataset.troop;
    const st = troopState[tid];
    if (!st || st.location !== targetProvince || st.hp <= 0) return false;
    return troopConfig[tid].faction !== invaderFaction;
  });

  const invadersLeft = invaderIds.filter(id => {
    const st = troopState[id];
    const w  = document.getElementById('tw-' + id);
    return st && st.location === targetProvince && st.hp > 0
        && w && w.parentElement === targetEl;
  });

  if (defendersLeft.length === 0 || invadersLeft.length === 0){
    pendingBattle = null;
    hideRetreatButton();
    recalcVP();
  } else {
    /* ★ Drop dead invaders from the tracked list so the button always
       anchors to a living attacker. */
    pendingBattle.invaderIds = invadersLeft.slice();
    showRetreatButton();
  }
}

/* Reposition on scroll / resize */
window.addEventListener('scroll', repositionRetreatButton, { passive: true });
window.addEventListener('resize', () => {
  repositionRetreatButton();
  setTimeout(repositionRetreatButton, 80);
}, { passive: true });

function handleProvinceClick(provinceId,e){
  if (e && typeof e.clientX === 'number'){
      const realId = resolveProvinceFromClick(provinceId, e.clientX, e.clientY);
      if (realId === null) return;
      provinceId = realId;
  }
  if(selectedTroops.length===0)return;
  const province=document.getElementById(provinceId);
  if(!province) return;

  const allHere=selectedTroops.every(w=>!w.classList.contains('in-pool')&&w.parentElement===province);
  const troopsCopy=[...selectedTroops];
  selectedTroops=[];
  destroyGhost();

  const dropX = (e && typeof e.clientX === 'number') ? e.clientX : null;
  const dropY = (e && typeof e.clientY === 'number') ? e.clientY : null;

  const scale = getGhostScale();
  const rawOffsets = troopsCopy.map(w => ({
    ox: parseFloat(w.style.getPropertyValue('--offset-x')) || 0,
    oy: parseFloat(w.style.getPropertyValue('--offset-y')) || 0
  }));
  const baseX = rawOffsets[0] ? rawOffsets[0].ox : 0;
  const baseY = rawOffsets[0] ? rawOffsets[0].oy : 0;

  troopsCopy.forEach((w, i) => {
    w.querySelector('.troop-piece').classList.remove('highlighted');
    if (allHere) return;
    let staggerX, staggerY;
    if (dropX !== null && dropY !== null && rawOffsets[i]){
      staggerX = dropX + (rawOffsets[i].ox - baseX) * scale;
      staggerY = dropY + (rawOffsets[i].oy - baseY) * scale;
    }
    dropTroopOnProvince(w, province, true, staggerX, staggerY);
  });
  clearReachOverlay();
}
/* ══════════════════════════════════════════════════════════════════
   Troop movement reachability
   ── 1 step: always reachable (even enemy province)
   ── 2 steps: mid province must be empty / same faction / ally
   ══════════════════════════════════════════════════════════════════ */

/* Who controls a province? Returns faction id or null if empty. */
function getProvinceController(provinceId){
  const prov = document.getElementById(provinceId);
  if (!prov) return null;
  const wrappers = Array.from(prov.children).filter(c =>
    c.classList && c.classList.contains('troop-wrapper') &&
    !c.classList.contains('in-pool') && c.style.display !== 'none'
  );
  if (wrappers.length === 0) return null;
  return troopConfig[wrappers[0].dataset.troop].faction;
}

/* Which side is a faction on right now? 'cao' | 'anti' | 'neutral' */
function getFactionSide(faction){
  if (faction === 'caocao') return 'cao';
  const piece = document.querySelector('.chess-piece.piece-' + faction);
  if (!piece) return 'neutral';
  const col = piece.parentElement && piece.parentElement.closest('.diplo-content');
  if (!col) return 'neutral';
  if (col.id === 'content-liancao') return 'cao';
  if (col.id === 'content-fancao')  return 'anti';
  return 'neutral';
}

function isAllyOf(factionA, factionB){
  if (factionA === factionB) return true;
  const sA = getFactionSide(factionA);
  const sB = getFactionSide(factionB);
  if (sA === 'neutral' || sB === 'neutral') return false;
  return sA === sB;
}

/* All provinces reachable by a troop of `faction` starting from `srcId`. */
function computeReachableProvinces(srcId, faction){
  const reachable = new Set([srcId]);
  const neighbors = PROVINCE_ADJ[srcId] || [];
  neighbors.forEach(n => reachable.add(n));              // 1-step: always
  neighbors.forEach(mid => {                             // 2-step: via safe mid
    const controller = getProvinceController(mid);
    const midSafe = (controller === null) ||
                    (controller === faction) ||
                    isAllyOf(faction, controller);
    if (!midSafe) return;
    (PROVINCE_ADJ[mid] || []).forEach(dest => {
      if (dest === srcId) return;
      reachable.add(dest);
    });
  });
  return reachable;
}

/* Pool troops (待命/外部隊) can only be deployed into provinces already
   controlled by their own faction (徵召 into 本勢力控制區). */
function computePoolReachableProvinces(faction){
  const reachable = new Set();
  for (const provId of Object.keys(PROVINCE_ADJ)){
    if (getProvinceController(provId) === faction) reachable.add(provId);
  }
  return reachable;
}

/* ── SVG overlay to dim unreachable provinces ── */
let _reachOverlaySvg = null;
function ensureReachOverlay(){
  if (_reachOverlaySvg && _reachOverlaySvg.isConnected) return _reachOverlaySvg;
  const mapBox = document.querySelector('.map-box');
  if (!mapBox) return null;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'reach-overlay');
  svg.setAttribute('viewBox', '0 0 1450 950');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  mapBox.appendChild(svg);
  _reachOverlaySvg = svg;
  return svg;
}

function clearReachOverlay(){
  if (_reachOverlaySvg) _reachOverlaySvg.innerHTML = '';
}

function renderReachOverlay(srcId, reachableSet){
  const svg = ensureReachOverlay();
  if (!svg) return;
  svg.innerHTML = '';
  const ns = 'http://www.w3.org/2000/svg';
  Object.keys(PROVINCE_POLYGONS).forEach(id => {
    if (id === srcId) return;                  // source itself: no dim
    if (reachableSet.has(id)) return;          // reachable: no dim
    const poly = document.createElementNS(ns, 'polygon');
    poly.setAttribute('points', PROVINCE_POLYGONS[id].map(p => p.join(',')).join(' '));
    poly.setAttribute('fill', 'rgba(0,0,0,.32)');
    poly.setAttribute('pointer-events', 'none');
    svg.appendChild(poly);
  });
}

/* Reads the current `selectedTroops` array and updates the overlay. */
function refreshReachOverlayFromSelection(){
  if (selectedTroops.length === 0){ clearReachOverlay(); return; }
  const first = selectedTroops[0];
  const faction = troopConfig[first.dataset.troop].faction;
  const src = (first.parentElement && first.parentElement.classList.contains('map-region'))
      ? first.parentElement.id : null;
  if (src){
    // Troop on map: normal 1-2 step reach
    const reachable = computeReachableProvinces(src, faction);
    renderReachOverlay(src, reachable);
  } else if (first.classList.contains('in-external')){
    // 遊戲外部隊 not recruitable → dim everything
    renderReachOverlay(null, new Set());
  } else {
    // Available pool troop: only own faction's provinces are valid
    const reachable = computePoolReachableProvinces(faction);
    renderReachOverlay(null, reachable);
  }
}

/* ==== NEW: Undo system ==== */
let undoStack = [];
const MAX_UNDO = 30;

function pushUndoSnapshot(label){
  try{
    const snap = captureGameState();
    undoStack.push({label:label||'', state:snap, ts:Date.now()});
    if(undoStack.length > MAX_UNDO) undoStack.shift();
    updateUndoButton();
  }catch(e){ console.error('pushUndoSnapshot failed:', e); }
}

function undoLastStep(){
  if(undoStack.length === 0) return;
  const entry = undoStack.pop();
  try{
    cancelAutoAdvance();
    applyGameState(entry.state);
    updateUndoButton();
  }catch(e){
    console.error('undo failed:', e);
    alert('撤銷失敗：' + e.message);
  }
}

function updateUndoButton(){
  const btn = document.getElementById('undo-btn');
  if(!btn) return;
  if(undoStack.length === 0){
    btn.disabled = true;
    btn.textContent = '撤銷';
  }else{
    btn.disabled = false;
    btn.textContent = '撤銷 (' + undoStack.length + ')';
  }
}

/* ==== Start / Reset button ==== */
let gameStarted = false;
let resetConfirm = false;
let resetTimer = null;

function markGameStarted(){
  if(gameStarted) return;
  gameStarted = true;
  const btn = document.getElementById('reset-btn');
  if(btn){
    btn.textContent = '重置';
    btn.classList.remove('start-btn','confirm');
  }
  // 抗曹判定 is the first step of a round. Prompt the roll if required.
  if(score >= CONFIG.kangcaoThreshold){
    const kc = document.getElementById('kangcao-btn');
    if(kc) kc.classList.add('needs-roll');
    if (typeof window.__openKangCaoUI === 'function') window.__openKangCaoUI('round');
    // Do NOT activate general auras — wait for the roll AND the faction pick.
  } else {
    // No roll needed → go straight into 行動步驟
    activateActions();
  }
  scheduleAutoSave();
  scheduleAICheck();
}

/* Lights up possible actions (diplo columns, troops, pools) with green auras */
function activateActions(){
  const board = document.getElementById('game-board');
  if(board) board.classList.add('game-live');
}

function markGameStopped(){
  gameStarted = false;
  resetConfirm = false;
  if(resetTimer){ clearTimeout(resetTimer); resetTimer = null; }
  const btn = document.getElementById('reset-btn');
  if(btn){
    btn.textContent = '開始';
    btn.classList.add('start-btn');
    btn.classList.remove('confirm');
  }
  const board = document.getElementById('game-board');
  if(board) board.classList.remove('game-live');
}

function handleResetClick(e){
  e.stopPropagation();
  const btn = document.getElementById('reset-btn');
  if(!btn) return;

  // First click — start the game (round 1 begins)
  if(!gameStarted){
    markGameStarted();
    return;
  }

  // Second stage — 2-click confirm reset
  if(!resetConfirm){
    resetConfirm = true;
    btn.classList.add('confirm');
    btn.textContent = '確認重置';
    clearTimeout(resetTimer);
    resetTimer = setTimeout(()=>{
      resetConfirm = false;
      btn.classList.remove('confirm');
      btn.textContent = '重置';
    }, 4000);
  }else{
    resetConfirm = false;
    clearTimeout(resetTimer);
    btn.classList.remove('confirm');
    btn.textContent = '重置';
    performReset();
  }
}

function performReset(){
  gameOver = false;
  const banner = document.getElementById('game-over-banner');
  if(banner){ banner.classList.remove('show','cao-wins','anti-wins'); }
  const board = document.getElementById('game-board');
  if(board){ board.style.pointerEvents = ''; board.classList.remove('game-live'); }
  document.querySelectorAll('.chess-piece.kangcao-target, .troop-wrapper.kangcao-target').forEach(p => p.classList.remove('kangcao-target'));
  document.querySelectorAll('.kangcao-picked').forEach(p => p.classList.remove('kangcao-picked'));
  // ★ NEW: clear strategist prompt pulses and 抗曹 button glow
  document.querySelectorAll('.kangcao-strat-cao, .kangcao-strat-anti').forEach(p => p.classList.remove('kangcao-strat-cao','kangcao-strat-anti'));
  const kcBtnReset = document.getElementById('kangcao-btn');
  if (kcBtnReset) kcBtnReset.classList.remove('reroll-cao','reroll-anti');
  kangCaoPickedPiece = null;
  try{ sessionStorage.removeItem('caowei_autosave'); }catch(e){ console.warn('[game] ignored error:', e); }
  markGameStopped();
  kangCaoSelectionActive = false;
  document.querySelectorAll('.chess-piece.kangcao-target').forEach(p => p.classList.remove('kangcao-target'));
  undoStack = [];
  updateUndoButton();
  score=7;
  document.getElementById('score-display').innerText='7';
  isCaoCaoTurn=true;
  applyTurnVisual();
  currentRound=1;
  stateIndex=0;
  updateIndicator();
  document.querySelectorAll('.recovery-area').forEach(a=>a.innerHTML='');
  restoreDiploHTML();
  document.querySelectorAll('.troop-wrapper').forEach(w=>w.remove());
  document.getElementById('pool-content').innerHTML='';
  document.getElementById('external-content').innerHTML='';
  document.getElementById('eliminated-content').innerHTML='';
  const stratRow=document.getElementById('strategist-row');
  document.querySelectorAll('.strategist-piece:not(.kc-strat-clone)').forEach(p=>{
    // ★ FIX: don't touch the emperor — it lives inside region-yingchuan, not stratRow
    if(p.id==='emperor-piece') return;
    if(p.parentElement!==stratRow) stratRow.appendChild(p);
    p.classList.remove('flipped');
    p.style.display='';
  });
  { const _b = document.getElementById('kangcao-btn'); if (_b) { _b.classList.remove('needs-roll'); _b.innerHTML='抗曹<br>判定'; } }
  fallenFactions.clear();
  for(const id in troopState) delete troopState[id];
  selectedTroops=[];
  dragState=null;
  document.getElementById('auto-vp').checked=true;
  document.getElementById('auto-turn').checked=true;
  updateAutoStates();
  initTroops();
  recalcVP();
  updateDiploHeights();
  updateRecoveryBadgeSizes();
  // Reset pools collapsed state (both collapsed by default)
  document.getElementById('eliminated-zone').classList.add('collapsed');
  document.getElementById('external-zone').classList.add('collapsed');
  updatePoolToggles();
  cancelAutoAdvance();
  pendingBattle = null;
  hideRetreatButton();
  aiRunning = false;
  // ★ NEW: clear semi-random luck debt
  if(typeof resetLuckDebt === 'function') resetLuckDebt();
}

/* ===================== SAVE / LOAD (JSON) ===================== */

function getStrategistName(p){
  const spans=p.querySelectorAll('.strategist-inner span');
  return Array.from(spans).map(s=>s.textContent).join('');
}

function captureGameState(){
  const state={
    version:SAVE_VERSION,
    savedAt:new Date().toISOString(),
    score:score,
    isCaoCaoTurn:isCaoCaoTurn,
    currentRound:currentRound,
    stateIndex:stateIndex,
    CONFIG:{kangcaoThreshold:CONFIG.kangcaoThreshold,autoTurnThreshold:CONFIG.autoTurnThreshold,maxAntiCao:CONFIG.maxAntiCao},
    fallenFactions:Array.from(fallenFactions),
    troopState:{},
    troopConfigOverrides:{},
    diploPieces:{},
    strategists:{},
    emperorFlipped:false,
    recoveryBadges:{},
    kangcaoNeedsRoll:!!(document.getElementById('kangcao-btn') && document.getElementById('kangcao-btn').classList.contains('needs-roll')),
    kangcaoLabel:document.getElementById('kangcao-btn') ? document.getElementById('kangcao-btn').innerHTML : '抗曹<br>判定',
    kangcaoUIState:typeof window.__getKangCaoSyncState === 'function' ? window.__getKangCaoSyncState() : null,
    battleUIState:typeof window.__getBattleSyncState === 'function' ? window.__getBattleSyncState() : null,
    currentScale:displayScale,
    autoVp:document.getElementById('auto-vp').checked,
    autoTurn:document.getElementById('auto-turn').checked,
    poolCollapsed:{
      external:document.getElementById('external-zone').classList.contains('collapsed'),
      eliminated:document.getElementById('eliminated-zone').classList.contains('collapsed')
    }
  };
  state._dice = Array.from(document.querySelectorAll('.dice')).map(d => ({ value:d.dataset.value, rolling:d.dataset.rolling==='true' }));
  state._selPieceFaction = null;
  if (typeof selectedPiece !== 'undefined' && selectedPiece) {
      for (const f of ['liubei','liubiao','zhangxiu','zhangyang','yuanshu','lvbu']) {
          if (selectedPiece.classList.contains('piece-'+f)) { state._selPieceFaction = f; break; }
      }
  }
  state._selTroopIds = (typeof selectedTroops !== 'undefined' && selectedTroops)
      ? selectedTroops.map(w => w.dataset.troop).filter(Boolean) : [];
  state._kcPicked = null;
  if (typeof kangCaoPickedPiece !== 'undefined' && kangCaoPickedPiece) {
      if (kangCaoPickedPiece.dataset && kangCaoPickedPiece.dataset.troop) {
          state._kcPicked = 'troop:' + kangCaoPickedPiece.dataset.troop;
      } else {
          for (const f of ['liubei','liubiao','zhangxiu','zhangyang','yuanshu','lvbu']) {
              if (kangCaoPickedPiece.classList.contains('piece-'+f)) { state._kcPicked = 'piece:'+f; break; }
          }
      }
  }  
  state._kangcaoActive = kangCaoSelectionActive;
  state._gameStarted = gameStarted;
  state._gameOver = gameOver;
  state._pendingBattle = pendingBattle ? JSON.parse(JSON.stringify(pendingBattle)) : null;   // ★
  for(const id in troopState){
    const st=troopState[id];
    state.troopState[id]={hp:st.hp,maxHp:st.maxHp,combat:st.combat,location:st.location};
  }
  for(const id in troopConfig){
    const c=troopConfig[id];
    const d=troopDefaults[id];
    state.troopConfigOverrides[id]={
      maxHp:c.maxHp,
      combat:c.combat,
      cavalry:!!c.cavalry,
      changed:(c.maxHp!==d.maxHp||c.combat!==d.combat||(!!c.cavalry)!==d.cavalry)
    };
  }
  document.querySelectorAll('.chess-piece:not(.kc-chess-clone)').forEach(p=>{
    let faction='';
    ['liubei','liubiao','zhangxiu','zhangyang','yuanshu','lvbu'].forEach(f=>{
      if(p.classList.contains('piece-'+f)) faction=f;
    });
    if(!faction) return;
    let area='unknown';
    const parent=p.parentElement;
    if(parent){
      const content=parent.closest('.diplo-content');
      if(content) area=content.id;
      else if(parent.closest('#eliminated-content')) area='eliminated';
    }
    state.diploPieces[faction]={area:area, flipped:p.classList.contains('flipped')};
  });
  document.querySelectorAll('.strategist-piece:not(.kc-strat-clone)').forEach(p=>{
    if(p.id==='emperor-piece') return;
    const name=getStrategistName(p);
    if(!name) return;
    let location='strategist-row';
    if(p.parentElement && p.parentElement.closest('#eliminated-content')) location='eliminated';
    state.strategists[name]={location:location, flipped:p.classList.contains('flipped')};
  });
  const emp=document.getElementById('emperor-piece');
  if(emp) state.emperorFlipped=emp.classList.contains('flipped');
  document.querySelectorAll('.recovery-area').forEach(area=>{
    const round=area.dataset.round;
    const badges=area.querySelectorAll('.troop-badge');
    if(badges.length>0){
      state.recoveryBadges[round]=Array.from(badges).map(b=>b.dataset.troop);
    }
  });
  return state;
}

function applyGameState(state){
  const _check = validateGameState(state, troopConfig, VALID_PROVINCE_ID_SET);
  if(!_check.ok){
    console.warn('[state] Invalid snapshot passed to applyGameState:', _check.errors);
    if(typeof showToast === 'function') showToast('載入存檔時發現無效資料，已略過異常欄位');
  }
  clearTimerPrefix('troop-anim-');
  if(!state || typeof state!=='object') throw new Error('無效的 JSON 資料');
  if(state.version===undefined) throw new Error('缺少 version 欄位');

  document.querySelectorAll('.troop-wrapper').forEach(w=>w.remove());
  document.getElementById('pool-content').innerHTML='';
  document.getElementById('external-content').innerHTML='';
  document.getElementById('eliminated-content').innerHTML='';
  document.querySelectorAll('.recovery-area').forEach(a=>a.innerHTML='');

  if(state.CONFIG){
    if(state.CONFIG.kangcaoThreshold!==undefined) CONFIG.kangcaoThreshold=state.CONFIG.kangcaoThreshold;
    if(state.CONFIG.autoTurnThreshold!==undefined) CONFIG.autoTurnThreshold=state.CONFIG.autoTurnThreshold;
    if(state.CONFIG.maxAntiCao!==undefined) CONFIG.maxAntiCao=state.CONFIG.maxAntiCao;
  }

  if(state.troopConfigOverrides){
    for(const id in state.troopConfigOverrides){
      if(!troopConfig[id]) continue;
      const o=state.troopConfigOverrides[id];
      if(o.maxHp!==undefined) troopConfig[id].maxHp=Math.max(1,Math.min(MAX_STAT,o.maxHp));
      if(o.combat!==undefined) troopConfig[id].combat=Math.max(1,Math.min(MAX_STAT,o.combat));
      if(o.cavalry!==undefined) troopConfig[id].cavalry=!!o.cavalry;
    }
  } else {
    for(const id in troopDefaults){
      troopConfig[id].maxHp=troopDefaults[id].maxHp;
      troopConfig[id].combat=troopDefaults[id].combat;
      troopConfig[id].cavalry=troopDefaults[id].cavalry;
    }
  }

  fallenFactions.clear();
  if(state.fallenFactions) state.fallenFactions.forEach(f=>fallenFactions.add(f));

  if(state.score!==undefined){score=state.score;document.getElementById('score-display').innerText=score;}
  if(state.isCaoCaoTurn!==undefined){isCaoCaoTurn=!!state.isCaoCaoTurn;applyTurnVisual();}
  if(state.currentRound!==undefined) currentRound=state.currentRound;
  if(state.stateIndex!==undefined) stateIndex=state.stateIndex;

  if(state.autoVp!==undefined) document.getElementById('auto-vp').checked=!!state.autoVp;
  if(state.autoTurn!==undefined) document.getElementById('auto-turn').checked=!!state.autoTurn;
  updateAutoStates();

  const troopsToProcess = state.troopState || {};
  for(const id in troopConfig){
    const saved=troopsToProcess[id];
    if(!saved){
      const d=troopConfig[id];
      troopState[id]={hp:d.maxHp,maxHp:d.maxHp,combat:d.combat,location:d.startProvince};
    } else {
      troopState[id]={hp:saved.hp,maxHp:saved.maxHp,combat:saved.combat,location:saved.location};
    }
    const st=troopState[id];
    if(st.location==='recovering') continue;
    const wrapper=document.createElement('div');
    wrapper.innerHTML=buildTroopHTML(id);
    const newNode=wrapper.firstElementChild;
    if(st.location==='available'){
      document.getElementById('pool-content').appendChild(newNode);
      newNode.classList.add('in-pool');
    } else if(st.location==='external'){
      document.getElementById('external-content').appendChild(newNode);
      newNode.classList.add('in-pool','in-external');
    } else if(st.location==='eliminated'){
      document.getElementById('eliminated-content').appendChild(newNode);
      newNode.classList.add('in-pool');
    } else if(st.location.startsWith('region-')){
      const prov=document.getElementById(st.location);
      if(prov) prov.appendChild(newNode);
      else document.getElementById('pool-content').appendChild(newNode);
    } else {
      document.getElementById('pool-content').appendChild(newNode);
      newNode.classList.add('in-pool');
    }
    updateTroopRotation(id);
  }

  if(state.recoveryBadges){
    for(const round in state.recoveryBadges){
      const ids=state.recoveryBadges[round];
      const area=document.querySelector('#round-'+round+' .recovery-area');
      if(!area) continue;
      ids.forEach(id=>{
        if(!troopConfig[id]) return;
        const badge=document.createElement('div');
        badge.className='troop-badge';
        badge.dataset.troop=id;
        badge.textContent=troopConfig[id].name.join('');
        badge.style.backgroundColor=FC[troopConfig[id].faction].o;
        area.appendChild(badge);
      });
    }
  }
  updateRecoveryBadgeSizes();

  ['region-henei','region-yingchuan','region-chenliu','region-nanyang','region-runan','region-xiangyang','region-anfeng','region-jiyin','region-langya','region-xiapi','region-huainan','region-qiao','region-pei'].forEach(layoutRegion);

  restoreDiploHTML();
  if(state.diploPieces){
    for(const faction in state.diploPieces){
      const info=state.diploPieces[faction];
      const p=document.querySelector('.chess-piece.piece-'+faction);
      if(!p) continue;
      let targetArea=null;
      if(info.area==='eliminated'){
        targetArea=document.getElementById('eliminated-content');
      } else {
        const content=document.getElementById(info.area);
        if(content) targetArea=content.querySelector('.piece-area');
      }
      if(targetArea && p.parentElement!==targetArea) targetArea.appendChild(p);
      if(info.flipped) p.classList.add('flipped');
      else p.classList.remove('flipped');
    }
  }
  updateDiploHeights();

  const stratRow=document.getElementById('strategist-row');
  if(stratRow) stratRow.querySelectorAll('.kc-strat-clone').forEach(c=>c.remove());
  document.querySelectorAll('.strategist-piece:not(.kc-strat-clone)').forEach(p=>{
    if(p.id==='emperor-piece') return;
    if(p.parentElement!==stratRow) stratRow.appendChild(p);
    p.classList.remove('flipped');
  });
  if(state.strategists){
    for(const name in state.strategists){
      const info=state.strategists[name];
      let target=null;
      document.querySelectorAll('.strategist-piece:not(.kc-strat-clone)').forEach(sp=>{
        if(sp.id==='emperor-piece') return;
        if(getStrategistName(sp)===name) target=sp;
      });
      if(!target) continue;
      if(info.location==='eliminated'){
        document.getElementById('eliminated-content').appendChild(target);
      }
      if(info.flipped) target.classList.add('flipped');
      else target.classList.remove('flipped');
    }
  }

  const emp=document.getElementById('emperor-piece');
  if(emp){
    if(state.emperorFlipped) emp.classList.add('flipped');
    else emp.classList.remove('flipped');
    if(!window.__isReplaying) syncEmperorAvailability();
  }

  const kc=document.getElementById('kangcao-btn');
  if(kc){
    if(state.kangcaoNeedsRoll) kc.classList.add('needs-roll');
    else kc.classList.remove('needs-roll');
    if(state.kangcaoLabel) kc.innerHTML=state.kangcaoLabel;
    else kc.innerHTML='抗曹<br>判定';
  }
  if(typeof window.__applyKangCaoSyncState === 'function' && 'kangcaoUIState' in state){
    window.__applyKangCaoSyncState(state.kangcaoUIState || null);
  }
  if(typeof window.__applyBattleSyncState === 'function' && 'battleUIState' in state){
    window.__applyBattleSyncState(state.battleUIState || null);
  }

  // Restore pool collapse state
  if(state.poolCollapsed){
    const ext=document.getElementById('external-zone');
    const elim=document.getElementById('eliminated-zone');
    if(ext) ext.classList.toggle('collapsed', !!state.poolCollapsed.external);
    if(elim) elim.classList.toggle('collapsed', !!state.poolCollapsed.eliminated);
    updatePoolToggles();
  }

  if(state.currentScale!==undefined){
    setScale(state.currentScale);
  } else {
    updateIndicator();
  }
  updateDiploHeights();
  updateRecoveryBadgeSizes();
    if(state._dice && state._dice.length){
    const dice=document.querySelectorAll('.dice');
    state._dice.forEach((d,i)=>{
      if(!dice[i]) return;
      const die = dice[i];
      if (window.__net && window.__net.applyingRemote){
        /* ★ Remote update — play/extend a longer local flicker so the
              host's authoritative value has time to arrive, then settle
              on it instead of the intermediate random value. */
        if (d.rolling){
          if (typeof window.startRemoteDiceFlicker === 'function'){
            window.startRemoteDiceFlicker(die);
          } else {
            die.dataset.value = d.value;
            die.dataset.rolling = 'true';
          }
        } else if (die.dataset.remoteRolling === 'true'){
          if (d.value !== undefined) die.dataset.remoteFinal = String(d.value);
        } else if (die.dataset.value !== String(d.value)){
          if (typeof window.startRemoteDiceFlicker === 'function'){
            window.startRemoteDiceFlicker(die, d.value);
          } else {
            die.dataset.value = d.value;
            die.removeAttribute('data-rolling');
          }
        } else {
          die.removeAttribute('data-rolling');
        }
      } else {
        die.dataset.value = d.value;
        if (d.rolling) die.dataset.rolling = 'true';
        else die.removeAttribute('data-rolling');
      }
    });
  }
  if(state._kangcaoActive!==undefined) kangCaoSelectionActive = state._kangcaoActive;
  if(state._gameStarted!==undefined){ gameStarted = state._gameStarted; const rb=document.getElementById('reset-btn'); if(rb){ if(gameStarted){ rb.textContent='重置'; rb.classList.remove('start-btn','confirm'); } else { rb.textContent='開始'; rb.classList.add('start-btn'); rb.classList.remove('confirm'); } } }
  if(state._gameOver!==undefined) gameOver = state._gameOver;
  // Restore transient selection state
  document.querySelectorAll('.chess-piece.highlighted, .troop-piece.highlighted, .kangcao-picked')
      .forEach(p => p.classList.remove('highlighted','kangcao-picked'));
  if (state._selPieceFaction) {
      const el = document.querySelector('.chess-piece.piece-' + state._selPieceFaction);
      if (el) { selectedPiece = el; el.classList.add('highlighted'); }
  } else { selectedPiece = null; }
if (Array.isArray(state._selTroopIds)) {
      selectedTroops = state._selTroopIds
          .map(id => document.getElementById('tw-' + id))
          .filter(Boolean);
      selectedTroops.forEach(w => {
          const pc = w.querySelector('.troop-piece');
          if (pc) pc.classList.add('highlighted');
      });
      /* ★ Rebuild the dim reach overlay on the remote side.
            The host rendered it locally before broadcasting, but the guest
            receives only state — so without this, the guest sees the
            yellow selection ring but not which provinces are valid drops. */
      if (selectedTroops.length && typeof refreshReachOverlayFromSelection === 'function') {
          try { refreshReachOverlayFromSelection(); } catch(e){ console.warn('[game] ignored error:', e); }
      } else if (typeof clearReachOverlay === 'function') {
          try { clearReachOverlay(); } catch(e){ console.warn('[game] ignored error:', e); }
      }
  } else {
      selectedTroops = [];
      if (typeof clearReachOverlay === 'function') {
          try { clearReachOverlay(); } catch(e){ console.warn('[game] ignored error:', e); }
      }
  }
  if (state._kcPicked) {
      let el = null;
      if (state._kcPicked.startsWith('troop:')) el = document.getElementById('tw-' + state._kcPicked.slice(6));
      else if (state._kcPicked.startsWith('piece:')) el = document.querySelector('.chess-piece.piece-' + state._kcPicked.slice(6));
      if (el) { kangCaoPickedPiece = el; el.classList.add('kangcao-picked'); }
  }
  // ★ Restore pending battle (rebuilds the retreat button)
  if (state._pendingBattle){
    pendingBattle = JSON.parse(JSON.stringify(state._pendingBattle));
    showRetreatButton();
  } else {
    pendingBattle = null;
    hideRetreatButton();
  }
}

function renderSaveTextarea(){
  try{
    const state=captureGameState();
    const json=JSON.stringify(state,null,2);
    document.getElementById('save-textarea').value=json;
    document.getElementById('save-status').textContent='已產生 JSON（'+(json.length)+' 字元）';
  }catch(err){
    document.getElementById('save-status').textContent='錯誤：'+err.message;
    document.getElementById('save-status').style.color='#ff8080';
  }
}

function openSave(){
  openModal('save-modal');
  renderSaveTextarea();
  if(typeof refreshBigLogView === 'function') refreshBigLogView();
}

function openLoad(){
  document.getElementById('load-textarea').value='';
  document.getElementById('load-error').textContent='';
  document.getElementById('load-status').textContent='';
  document.getElementById('load-file-input').value='';
  openModal('load-modal');
}

function copySaveJSON(){
  const ta=document.getElementById('save-textarea');
  ta.select();
  ta.setSelectionRange(0,ta.value.length);
  let ok=false;
  try{
    if(navigator.clipboard && navigator.clipboard.writeText){
      navigator.clipboard.writeText(ta.value).then(()=>{
        document.getElementById('save-status').textContent='✓ 已複製到剪貼板';
        document.getElementById('save-status').style.color='#9fe8a0';
      }).catch(()=>{fallbackCopy(ta);});
      ok=true;
    }
  }catch(e){ console.warn('[game] ignored error:', e); }
  if(!ok) fallbackCopy(ta);
}
function fallbackCopy(ta){
  try{
    const ok=document.execCommand('copy');
    const st=document.getElementById('save-status');
    st.textContent=ok?'✓ 已複製到剪貼板':'✗ 複製失敗，請手動複製';
    st.style.color=ok?'#9fe8a0':'#ff8080';
  }catch(e){
    document.getElementById('save-status').textContent='✗ 複製失敗：'+e.message;
    document.getElementById('save-status').style.color='#ff8080';
  }
}

function downloadSaveJSON(){
  try{
    const state=captureGameState();
    const json=JSON.stringify(state,null,2);
    const blob=new Blob([json],{type:'application/json'});
    const url=URL.createObjectURL(blob);
    const a=document.createElement('a');
    const ts=new Date().toISOString().replace(/[:.]/g,'-').slice(0,19);
    a.href=url;
    a.download='caowei-save-'+ts+'.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(()=>URL.revokeObjectURL(url),1000);
    document.getElementById('save-status').textContent='✓ 已下載檔案';
    document.getElementById('save-status').style.color='#9fe8a0';
  }catch(err){
    document.getElementById('save-status').textContent='✗ 下載失敗：'+err.message;
    document.getElementById('save-status').style.color='#ff8080';
  }
}

function handleLoadFile(e){
  const file=e.target.files[0];
  if(!file) return;
  const reader=new FileReader();
  reader.onload=ev=>{
    document.getElementById('load-textarea').value=ev.target.result;
    document.getElementById('load-status').textContent='✓ 已讀取檔案「'+file.name+'」，點擊「載入」套用';
    document.getElementById('load-status').style.color='#9fe8a0';
  };
  reader.onerror=()=>{
    document.getElementById('load-error').textContent='✗ 讀取檔案失敗';
  };
  reader.readAsText(file);
}

function clearLoadTextarea(){
  document.getElementById('load-textarea').value='';
  document.getElementById('load-error').textContent='';
  document.getElementById('load-status').textContent='';
  document.getElementById('load-file-input').value='';
}

function applyLoadJSON(){
  const txt=document.getElementById('load-textarea').value.trim();
  const errEl=document.getElementById('load-error');
  const stEl=document.getElementById('load-status');
  errEl.textContent=''; stEl.textContent='';
  if(!txt){errEl.textContent='請先貼上 JSON 或選擇檔案';return;}
  let parsed;
  try{
    parsed=JSON.parse(txt);
  }catch(e){
    errEl.textContent='✗ JSON 解析失敗：'+e.message;
    return;
  }
  if(!confirm('載入後將覆蓋當前進度，確定繼續嗎？')) return;
  try{
    applyGameState(parsed);
    undoStack = [];
    updateUndoButton();
    stEl.textContent='✓ 遊戲進度已載入';
    stEl.style.color='#9fe8a0';
    setTimeout(()=>closeModal('load-modal'),700);
  }catch(err){
    errEl.textContent='✗ 載入失敗：'+err.message;
  }
}

/* ===================== MODAL / SETTINGS / RULES ===================== */

function openModal(id){
  document.getElementById(id).classList.add('active');
  if(id==='settings-modal') renderSettings();
  if(id==='rules-modal') renderGameRules();
}
function closeModal(id){document.getElementById(id).classList.remove('active');}
document.addEventListener('click',e=>{if(e.target.classList.contains('modal-overlay')) e.target.classList.remove('active');});
document.addEventListener('keydown',e=>{if(e.key==='Escape'){['settings-modal','rules-modal','save-modal','load-modal'].forEach(closeModal);}});
function openSettings(){openModal('settings-modal');}
function openGameRules(){openModal('rules-modal');}

function renderSettings(){
  const el=document.getElementById('settings-content');
  const turn=isCaoCaoTurn?'曹操方':'反曹方';
  const antiCount=document.querySelectorAll('#content-fancao .chess-piece').length;
  const lianCount=document.querySelectorAll('#content-liancao .chess-piece').length;
  const zhongCount=document.querySelectorAll('#content-zhongli .chess-piece').length;

  /* Current area + flipped state for each 立場棋 */
  const factionAreas = {};
  document.querySelectorAll('.chess-piece:not(.kc-chess-clone)').forEach(p=>{
    let faction='';
    ['liubei','liubiao','zhangxiu','zhangyang','yuanshu','lvbu'].forEach(f=>{
      if(p.classList.contains('piece-'+f)) faction=f;
    });
    if(!faction) return;
    let area='unknown';
    const parent=p.parentElement;
    if(parent){
      const content=parent.closest('.diplo-content');
      if(content) area=content.id;
      else if(parent.closest('#eliminated-content')) area='eliminated';
    }
    factionAreas[faction] = { area, flipped: p.classList.contains('flipped') };
  });

  const emp=document.getElementById('emperor-piece');
  const empFlipped = emp ? emp.classList.contains('flipped') : false;

  /* Strategist info */
  const strategistInfo = [];
  document.querySelectorAll('.strategist-piece:not(.kc-strat-clone)').forEach((p)=>{
    if(p.id==='emperor-piece')return;
    const name=getStrategistName(p)||'?';
    const flipped = p.classList.contains('flipped');
    const inElim = p.parentElement && p.parentElement.closest('#eliminated-content');
    strategistInfo.push({ name, flipped, location: inElim ? '淘汰' : '謀士區' });
  });

  let html='';

  /* ── 顯示比例 ── */
  html+='<h3>顯示比例</h3>';
  html+='<div style="display:flex;align-items:center;gap:12px;margin:12px 0 2px">';
  html+='<button class="scale-nudge-btn" onclick="nudgeScale(-5)" title="−5%">−</button>';
  html+='<input type="range" id="scale-slider" class="scale-slider" '
      +'min="25" max="200" step="5" value="'+Math.round(displayScale*100)+'" '
      +'oninput="onScaleSliderInput(this.value)">';
  html+='<button class="scale-nudge-btn" onclick="nudgeScale(5)" title="+5%">+</button>';
  html+='</div>';
  html+='<div style="display:flex;justify-content:space-between;font-size:11px;color:#888;padding:0 56px 0 56px">';
  html+='<span>25%</span><span>100%</span><span>200%</span>';
  html+='</div>';
  html+='<div class="scale-indicator" style="text-align:center;margin-top:8px">當前：<b id="scale-display">'+Math.round(displayScale*100)+'%</b></div>';

  /* ── 除錯顯示 ── */
  html+='<h3>除錯顯示</h3>';
  html+='<div class="btn-row">';
  html+='<label style="display:flex;align-items:center;gap:8px;color:#fff;font-size:13px;cursor:pointer;user-select:none">'
      + '<input type="checkbox" ' + (coordDebugEnabled ? 'checked' : '') + ' onchange="toggleCoordDebug(this.checked)" '
      + 'style="width:16px;height:16px;cursor:pointer;accent-color:var(--gold-color)">'
      + '<span>顯示滑鼠座標（SVG 座標 / 部隊單位）</span>'
      + '</label>';
  html+='</div>';

  /* ── 存檔 / 讀檔 ── */
  html+='<h3>存檔 / 讀檔</h3>';
  html+='<div class="btn-row">';
  html+='<button class="dbg-btn success" onclick="openSave()">💾 保存遊戲 (JSON)</button>';
  html+='<button class="dbg-btn" onclick="openLoad()">📂 載入遊戲 (JSON)</button>';
  html+='</div>';

  /* ── Section: 除錯：可調整參數 ── */
  {
    const key = 'debug-params';
    const collapsed = (_settingsSectionOpen[key] === false) ? ' collapsed' : '';
    html += '<div class="settings-section' + collapsed + '" data-section-key="' + key + '">';
    html +=   '<h3 class="settings-section-header" onclick="toggleSettingsSection(this)">';
    html +=     '<span class="settings-arrow">▼</span>';
    html +=     '<span>除錯：可調整參數</span>';
    html +=   '</h3>';
    html +=   '<div class="settings-section-body">';
  }
  html+='<table><thead><tr><th>參數</th><th>當前值</th><th>操作</th></tr></thead><tbody>';
  html+=`<tr><td>抗曹判定門檻</td><td>${CONFIG.kangcaoThreshold}</td><td>
    <button class="dbg-btn" onclick="changeConfig('kangcaoThreshold',-1)">−</button>
    <button class="dbg-btn" onclick="changeConfig('kangcaoThreshold',1)">+</button>
  </td></tr>`;
  html+=`<tr><td>自動天時門檻（曹操方 &ge; 此值）</td><td>${CONFIG.autoTurnThreshold}</td><td>
    <button class="dbg-btn" onclick="changeConfig('autoTurnThreshold',-1)">−</button>
    <button class="dbg-btn" onclick="changeConfig('autoTurnThreshold',1)">+</button>
  </td></tr>`;
  html+=`<tr><td>反曹區上限勢力數</td><td>${CONFIG.maxAntiCao}</td><td>
    <button class="dbg-btn" onclick="changeConfig('maxAntiCao',-1)">−</button>
    <button class="dbg-btn" onclick="changeConfig('maxAntiCao',1)">+</button>
  </td></tr>`;
  html+='</tbody></table>';
  html+='<div class="btn-row"><button class="dbg-btn" onclick="resetConfig()">回復預設值（6 / 7 / 4）</button></div>';
  html +=   '</div>';
  html += '</div>';

  /* ── Section: 部隊數值編輯 ── */
  {
    const key = 'troop-stats';
    const collapsed = (_settingsSectionOpen[key] === false) ? ' collapsed' : '';
    html += '<div class="settings-section' + collapsed + '" data-section-key="' + key + '">';
    html +=   '<h3 class="settings-section-header" onclick="toggleSettingsSection(this)">';
    html +=     '<span class="settings-arrow">▼</span>';
    html +=     '<span>部隊數值編輯（最大 HP / 戰力上限 = 7）</span>';
    html +=   '</h3>';
    html +=   '<div class="settings-section-body">';
  }
  html+='<table><thead><tr><th>名稱</th><th>當前 HP</th><th>最大 HP</th><th>兵種</th><th>戰力</th></tr></thead><tbody>';
  Object.keys(troopConfig).forEach(id=>{
    const cfg=troopConfig[id];
    const st=troopState[id]||{hp:cfg.maxHp,maxHp:cfg.maxHp,combat:cfg.combat};
    html+=`<tr>
      <td>${cfg.name.join('')}</td>
      <td><input type="number" min="0" max="${MAX_STAT}" value="${st.hp}" onchange="updateTroopStat('${id}','hp',this.value)" style="width:60px"></td>
      <td><input type="number" min="1" max="${MAX_STAT}" value="${st.maxHp}" onchange="updateTroopStat('${id}','maxHp',this.value)" style="width:60px"></td>
      <td><select onchange="updateTroopStat('${id}','cavalry',this.value)">
        <option value="infantry"${cfg.cavalry?'':' selected'}>步兵</option>
        <option value="cavalry"${cfg.cavalry?' selected':''}>騎兵</option>
      </select></td>
      <td><input type="number" min="1" max="${MAX_STAT}" value="${st.combat}" onchange="updateTroopStat('${id}','combat',this.value)" style="width:60px"></td>
    </tr>`;
  });
  html+='</tbody></table>';
  html+='<div class="btn-row"><button class="dbg-btn" onclick="reinitTroopStats()">重新初始化部隊數值</button></div>';
  html +=   '</div>';
  html += '</div>';

  /* ── Section: 半隨機骰子 ── */
  {
    const key = 'semirandom';
    const collapsed = (_settingsSectionOpen[key] === false) ? ' collapsed' : '';
    html += '<div class="settings-section' + collapsed + '" data-section-key="' + key + '">';
    html +=   '<h3 class="settings-section-header" onclick="toggleSettingsSection(this)">';
    html +=     '<span class="settings-arrow">▼</span>';
    html +=     '<span>半隨機骰子</span>';
    html +=   '</h3>';
    html +=   '<div class="settings-section-body">';
  }
  const expCao   = expectedDieValue('cao');
  const expAnti  = expectedDieValue('anti');
  const debtCao  = LUCK_STATE.cao.debt  || 0;
  const debtAnti = LUCK_STATE.anti.debt || 0;
  const biasLabel = d => d > 0.05 ? '偏低（修正之前偏幸運）'
                     : d < -0.05 ? '偏高（修正之前偏不幸）' : '中性';
  html+='<table><thead><tr><th>項目</th><th style="color:#6fb6ff;">曹操方</th><th style="color:#ff7b7b;">反曹方</th></tr></thead><tbody>';
  html+=`<tr>
    <td>啟用狀態</td>
    <td colspan="2"><b style="color:${LUCK_STATE.enabled?'#44ff88':'#888'};">${LUCK_STATE.enabled?'✅ 已啟用':'⭕ 未啟用'}</b>
      <span style="color:#888;font-size:11px;margin-left:8px;">（左側「啟用」按鈕控制）</span></td>
  </tr>`;
  html+=`<tr>
    <td>當前作用方</td>
    <td colspan="2"><b style="color:${LUCK_STATE.activeSide==='cao'?'#6fb6ff':'#ff7b7b'};">${LUCK_STATE.activeSide==='cao'?'🎲 曹操方':'🎲 反曹方'}</b>
      <span style="color:#888;font-size:11px;margin-left:8px;">（左側 🎲 按鈕切換）</span></td>
  </tr>`;
  html+=`<tr>
    <td>半隨機強度</td>
    <td><input type="number" min="0" max="100" value="${LUCK_STATE.cao.strength}" onchange="setLuckStrength('cao',this.value)" style="width:60px">
        <button class="dbg-btn" onclick="changeLuckStrength('cao',-10)">−10</button>
        <button class="dbg-btn" onclick="changeLuckStrength('cao',10)">+10</button></td>
    <td><input type="number" min="0" max="100" value="${LUCK_STATE.anti.strength}" onchange="setLuckStrength('anti',this.value)" style="width:60px">
        <button class="dbg-btn" onclick="changeLuckStrength('anti',-10)">−10</button>
        <button class="dbg-btn" onclick="changeLuckStrength('anti',10)">+10</button></td>
  </tr>`;
  html+=`<tr>
    <td>基準運氣（目標平均）</td>
    <td><input type="number" min="1" max="6" step="0.1" value="${LUCK_STATE.cao.base}" onchange="setLuckBase('cao',this.value)" style="width:70px"></td>
    <td><input type="number" min="1" max="6" step="0.1" value="${LUCK_STATE.anti.base}" onchange="setLuckBase('anti',this.value)" style="width:70px"></td>
  </tr>`;
  html+=`<tr>
    <td>累計運氣差</td>
    <td><b style="color:${debtCao>0?'#ff8080':'#7cff7c'};">${debtCao.toFixed(2)}</b>
        <button class="dbg-btn" onclick="resetLuckDebt('cao');renderSettings();" style="margin-left:6px;">重置</button></td>
    <td><b style="color:${debtAnti>0?'#ff8080':'#7cff7c'};">${debtAnti.toFixed(2)}</b>
        <button class="dbg-btn" onclick="resetLuckDebt('anti');renderSettings();" style="margin-left:6px;">重置</button></td>
  </tr>`;
  html+=`<tr>
    <td>預計下一骰期望值</td>
    <td><b style="color:#ffd54a;">${expCao.toFixed(2)}</b>
        <span style="color:#888;font-size:11px;margin-left:6px;">${biasLabel(debtCao)}</span></td>
    <td><b style="color:#ffd54a;">${expAnti.toFixed(2)}</b>
        <span style="color:#888;font-size:11px;margin-left:6px;">${biasLabel(debtAnti)}</span></td>
  </tr>`;
  html+='</tbody></table>';
  html+='<div class="btn-row"><button class="dbg-btn" onclick="resetLuckDebt();renderSettings();">重置雙方運氣</button></div>';
  html+='<p style="font-size:11px;color:#888;line-height:1.6;">💡 擲出 6 → 之後傾向擲低；擲出 1 → 之後傾向擲高。強度越高修正越明顯（0 = 關閉，100 = 最強）。<br>「預計下一骰」= 依目前累計運氣差計算出的期望值（中性 = 基準運氣）。</p>';
  html +=   '</div>';
  html += '</div>';

  /* ── 當前狀態（可調整） ── */
  html+='<h3>當前狀態（可調整）</h3>';
  html+='<table><thead><tr><th>項目</th><th>當前值</th><th>操作</th></tr></thead><tbody>';
  html+=`<tr>
    <td>回合</td><td>第 ${currentRound} 回合</td>
    <td><button class="dbg-btn" onclick="dbgSetRound(${currentRound-1})" ${currentRound<=1?'disabled':''}>◀</button>
        <button class="dbg-btn" onclick="dbgSetRound(${currentRound+1})" ${currentRound>=6?'disabled':''}>▶</button></td>
  </tr>`;
  html+=`<tr>
    <td>當前回合方</td><td>${turn}</td>
    <td><button class="dbg-btn ${isCaoCaoTurn?'active':''}" onclick="dbgSetTurn(true)">曹操方</button>
        <button class="dbg-btn ${!isCaoCaoTurn?'active':''}" onclick="dbgSetTurn(false)">反曹方</button></td>
  </tr>`;
  html+=`<tr>
    <td>漢獻帝</td><td>${empFlipped?'背面（已用）':'正面（可用）'}</td>
    <td><button class="dbg-btn ${!empFlipped?'active':''}" onclick="dbgSetEmperor(false)">正面</button>
        <button class="dbg-btn ${empFlipped?'active':''}" onclick="dbgSetEmperor(true)">背面</button></td>
  </tr>`;
  html+=`<tr>
    <td>狀態索引</td><td>${stateIndex} / ${stateSequence.length-1}（點數 ${stateSequence[stateIndex].num}）</td>
    <td><button class="dbg-btn" onclick="stepRoundState(-1)">◀</button>
        <button class="dbg-btn" onclick="stepRoundState(1)">▶</button></td>
  </tr>`;
  html+=`<tr><td>反曹棋子數</td><td colspan="2">${antiCount} / ${CONFIG.maxAntiCao}</td></tr>`;
  html+=`<tr><td>聯曹棋子數</td><td colspan="2">${lianCount}</td></tr>`;
  html+=`<tr><td>中立棋子數</td><td colspan="2">${zhongCount}</td></tr>`;
  html+=`<tr><td>已淘汰勢力</td><td colspan="2">${fallenFactions.size===0?'無':Array.from(fallenFactions).join('、')}</td></tr>`;
  html+='</tbody></table>';

  /* ── 立場棋位置（可編輯） ── */
  html+='<h3>立場棋位置（可調整）</h3>';
  html+='<table><thead><tr><th>勢力</th><th>位置</th><th>狀態</th></tr></thead><tbody>';
  const nameMap = {liubei:'劉備',liubiao:'劉表',zhangxiu:'張繡',zhangyang:'張揚',yuanshu:'袁術',lvbu:'呂布'};
  ['liubei','liubiao','zhangxiu','zhangyang','yuanshu','lvbu'].forEach(f=>{
    const info = factionAreas[f] || { area:'unknown', flipped:false };
    const opts = [
      { v:'content-liancao', label:'聯曹' },
      { v:'content-zhongli', label:'中立' },
      { v:'content-fancao',  label:'反曹' },
      { v:'eliminated',      label:'淘汰' }
    ].map(o => `<option value="${o.v}" ${info.area===o.v?'selected':''}>${o.label}</option>`).join('');
    html+=`<tr>
      <td>${nameMap[f]}</td>
      <td><select onchange="dbgMovePieceTo('${f}', this.value)">${opts}</select></td>
      <td><button class="dbg-btn ${info.flipped?'active':''}" onclick="dbgFlipPiece('${f}')">${info.flipped?'背面':'正面'}</button></td>
    </tr>`;
  });
  html+='</tbody></table>';
  html+='<p style="font-size:11px;color:#888;">💡 下拉選單可將立場棋移至對應欄位（自動檢查上限）；「正面／背面」按鈕切換立場棋狀態。</p>';

  /* ── 謀士狀態（可編輯） ── */
  html+='<h3>謀士狀態（可調整）</h3>';
  html+='<table><thead><tr><th>謀士</th><th>狀態</th><th>位置</th></tr></thead><tbody>';
  if(strategistInfo.length === 0){
    html+='<tr><td colspan="3" style="color:#888;">（無謀士資料）</td></tr>';
  } else {
    strategistInfo.forEach(s => {
      html+=`<tr>
        <td>${s.name}</td>
        <td><button class="dbg-btn ${s.flipped?'active':''}" onclick="dbgFlipStrategistByName('${s.name}')">${s.flipped?'背面（已用）':'正面（可用）'}</button></td>
        <td>${s.location}</td>
      </tr>`;
    });
  }
  html+='</tbody></table>';

  /* ── 待命部隊 / 部隊位置（read-only） ── */
  html+='<h3>待命部隊 / 部隊位置</h3><table><thead><tr><th>ID</th><th>名稱</th><th>勢力</th><th>HP</th><th>位置</th></tr></thead><tbody>';
  Object.keys(troopConfig).forEach(id=>{
    const st=troopState[id];
    if(!st)return;
    const loc=st.location==='available'?'待命區':st.location==='external'?'遊戲外部隊':st.location==='recovering'?'恢復中':st.location==='eliminated'?'淘汰':st.location.replace('region-','');
    html+=`<tr><td>${id}</td><td>${troopConfig[id].name.join('')}</td><td>${troopConfig[id].faction}</td><td>${st.hp}/${st.maxHp}</td><td>${loc}</td></tr>`;
  });
  html+='</tbody></table>';

  /* ── 除錯操作 ── */
  html+='<h3>除錯操作</h3><div class="btn-row">';
  html+='<button class="dbg-btn" onclick="dbgRecalcVP()">重新計算資源點</button>';
  html+='<button class="dbg-btn" onclick="dbgRelayout()">重新排版所有部隊</button>';
  html+='<button class="dbg-btn" onclick="dbgAdvanceRound()">強制前進回合</button>';
  html+='<button class="dbg-btn" onclick="dbgToggleTurn()">切換當前回合方</button>';
  html+='<button class="dbg-btn" onclick="renderSettings()">重新整理面板</button>';
  html+='<button class="dbg-btn danger" onclick="if(confirm(\'確定要重置遊戲嗎？\')){performReset();closeModal(\'settings-modal\');}">重置遊戲</button>';
  html+='</div>';

  el.innerHTML=html;
}
/* ── Debug setters used by the new settings panel ── */
function dbgSetRound(n){
  n = Math.max(1, Math.min(6, parseInt(n) || 1));
  if(n === currentRound) return;
  currentRound = n;
  updateIndicator();
  renderSettings();
  scheduleAutoSave();
}
function dbgSetTurn(isCao){
  isCaoCaoTurn = !!isCao;
  applyTurnVisual();
  updateIndicator();
  renderSettings();
  scheduleAutoSave();
}
function dbgSetEmperor(flipped){
  const emp = document.getElementById('emperor-piece');
  if(!emp) return;
  emp.classList.toggle('flipped', !!flipped);
  renderSettings();
  scheduleAutoSave();
}
function dbgMovePieceTo(faction, areaId){
  const p = document.querySelector('.chess-piece.piece-' + faction);
  if(!p) return;
  if(areaId === 'eliminated'){
    document.getElementById('eliminated-content').appendChild(p);
  } else {
    const content = document.getElementById(areaId);
    if(!content) return;
    const area = content.querySelector('.piece-area');
    if(!area) return;
    if(area !== p.parentElement && area.children.length >= 4){
      alert('該欄位已滿（上限 4）');
      renderSettings();
      return;
    }
    if(areaId === 'content-fancao' && area !== p.parentElement){
      const cur = document.querySelectorAll('#content-fancao .chess-piece').length;
      if(cur >= CONFIG.maxAntiCao){
        alert('反曹區已達上限（' + CONFIG.maxAntiCao + '）');
        renderSettings();
        return;
      }
    }
    area.appendChild(p);
  }
  updateDiploHeights();
  recalcVP();
  renderSettings();
  scheduleAutoSave();
}
function dbgFlipPiece(faction){
  const p = document.querySelector('.chess-piece.piece-' + faction);
  if(!p) return;
  p.classList.toggle('flipped');
  renderSettings();
  scheduleAutoSave();
}
function dbgFlipStrategistByName(name){
  let target = null;
  document.querySelectorAll('.strategist-piece:not(.kc-strat-clone)').forEach(sp => {
    if(sp.id === 'emperor-piece') return;
    if(getStrategistName(sp) === name) target = sp;
  });
  if(!target) return;
  target.classList.toggle('flipped');
  renderSettings();
  scheduleAutoSave();
}
function dbgRecalcVP(){recalcVP();renderSettings();}
function dbgRelayout(){['region-henei','region-yingchuan','region-chenliu','region-nanyang','region-runan','region-xiangyang','region-anfeng','region-jiyin','region-langya','region-xiapi','region-huainan','region-qiao','region-pei'].forEach(layoutRegion);renderSettings();}
function dbgAdvanceRound(){advanceRoundState();renderSettings();}
function dbgToggleTurn(){isCaoCaoTurn=!isCaoCaoTurn;applyTurnVisual();updateIndicator();renderSettings();}
function changeConfig(key,delta){CONFIG[key]=Math.max(0,CONFIG[key]+delta);renderSettings();}
function resetConfig(){CONFIG.kangcaoThreshold=6;CONFIG.autoTurnThreshold=7;CONFIG.maxAntiCao=4;renderSettings();}

function rebuildTroopPiece(id){
  const wrapper=document.getElementById('tw-'+id);
  if(!wrapper)return;
  const wasInPool=wrapper.classList.contains('in-pool');
  const wasInExternal=wrapper.classList.contains('in-external');
  const saved={};
  ['--offset-x','--offset-y','--drag-x','--drag-y','--piece-scale'].forEach(v=>{saved[v]=wrapper.style.getPropertyValue(v);});
  const tmp=document.createElement('div');
  tmp.innerHTML=buildTroopHTML(id);
  const newNode=tmp.firstElementChild;
  if(wasInPool)newNode.classList.add('in-pool');
  if(wasInExternal)newNode.classList.add('in-external');
  for(const k in saved){if(saved[k])newNode.style.setProperty(k,saved[k]);}
  wrapper.replaceWith(newNode);
  updateTroopRotation(id);
}

function updateTroopStat(id,field,value){
  const st=troopState[id];
  const cfg=troopConfig[id];
  if(!st||!cfg)return;
  if(field==='hp'){
    st.hp=Math.max(0,Math.min(st.maxHp,parseInt(value)||0));
  } else if(field==='maxHp'){
    const nm=Math.max(1,Math.min(MAX_STAT,parseInt(value)||1));
    cfg.maxHp=nm;
    st.maxHp=nm;
    if(st.hp>nm)st.hp=nm;
  } else if(field==='combat'){
    const nc=Math.max(1,Math.min(MAX_STAT,parseInt(value)||1));
    cfg.combat=nc;
    st.combat=nc;
  } else if(field==='cavalry'){
    cfg.cavalry=(value==='cavalry');
  }
  rebuildTroopPiece(id);
  if(st.location && st.location.startsWith('region-'))layoutRegion(st.location);
  renderSettings();
  if(field==='hp' && st.hp===0 && st.location && st.location.startsWith('region-')){
    moveTroopToRecovery(id);
  }
}

function reinitTroopStats(){
  for(const id in troopDefaults){
    const def=troopDefaults[id];
    troopConfig[id].maxHp=def.maxHp;
    troopConfig[id].combat=def.combat;
    troopConfig[id].cavalry=def.cavalry;
    if(troopState[id]){
      troopState[id].maxHp=def.maxHp;
      troopState[id].combat=def.combat;
      if(troopState[id].hp>def.maxHp)troopState[id].hp=def.maxHp;
    }
    rebuildTroopPiece(id);
    if(troopState[id]&&troopState[id].location&&troopState[id].location.startsWith('region-'))layoutRegion(troopState[id].location);
  }
  renderSettings();
}

/* ══════════════════════════════════════════════════════════════════
   Collapsible rule sections
   Each section is wrapped in .rule-section with a clickable header.
   State is remembered in sessionStorage so reopening keeps the layout.
   ══════════════════════════════════════════════════════════════════ */
const _ruleSectionOpen = (function(){
  try{
    const raw = sessionStorage.getItem('caowei_ruleSections');
    return raw ? JSON.parse(raw) : {};
  }catch(e){ return {}; }
})();
function _saveRuleSectionState(){
  try{ sessionStorage.setItem('caowei_ruleSections', JSON.stringify(_ruleSectionOpen)); }catch(e){ console.warn('[game] ignored error:', e); }
}
function toggleRuleSection(headerEl){
  const sec = headerEl.closest('.rule-section');
  if(!sec) return;
  const key = sec.dataset.sectionKey || sec.querySelector('.rule-section-header').textContent.trim();
  const collapsed = sec.classList.toggle('collapsed');
  _ruleSectionOpen[key] = !collapsed;
  _saveRuleSectionState();
}
function expandAllRuleSections(){
  document.querySelectorAll('#rules-content .rule-section').forEach(s => {
    s.classList.remove('collapsed');
    const key = s.dataset.sectionKey;
    if (key) _ruleSectionOpen[key] = true;
  });
  _saveRuleSectionState();
}
function collapseAllRuleSections(){
  document.querySelectorAll('#rules-content .rule-section').forEach(s => {
    s.classList.add('collapsed');
    const key = s.dataset.sectionKey;
    if (key) _ruleSectionOpen[key] = false;
  });
  _saveRuleSectionState();
}

/* ── Settings panel collapsible sections ── */
const _settingsSectionOpen = (function(){
  try{
    const raw = sessionStorage.getItem('caowei_settingsSections');
    return raw ? JSON.parse(raw) : {};
  }catch(e){ return {}; }
})();
function _saveSettingsSectionState(){
  try{ sessionStorage.setItem('caowei_settingsSections', JSON.stringify(_settingsSectionOpen)); }catch(e){ console.warn('[game] ignored error:', e); }
}
function toggleSettingsSection(headerEl){
  const sec = headerEl.closest('.settings-section');
  if(!sec) return;
  const key = sec.dataset.sectionKey || '';
  const collapsed = sec.classList.toggle('collapsed');
  if (key) _settingsSectionOpen[key] = !collapsed;
  _saveSettingsSectionState();
}

function renderGameRules(){
  const el=document.getElementById('rules-content');

  // Each section: { key, title, body }
  const sections = [
    { key:'s1',  title:'1. 遊戲簡介', body:
      '<p>西元196年，曹操將漢獻帝接到許都，開始「奉天子以令不臣」。此時曹操的領地兗州、豫州為四戰之地，周圍的勢力都對曹操的崛起產生了警惕，試圖聯合遏制曹操的擴張。曹操則需要在與勁敵袁紹、孫策正式翻臉之前迅速排除來自四周的威脅。本作參考正史設計，讓玩家能體驗到西元197年-198年間曹操與呂布、劉備、張繡、袁術、劉表、張楊等勢力在中原地區的角逐。</p>' +
      '<p><b>遊戲人數</b>：2人。曹操方玩家（簡稱曹操方）控制曹操軍及其聯曹勢力；反曹方玩家（簡稱反曹方）控制反曹勢力。<br><b>遊戲時間</b>：大約40分鐘，開局設置1分鐘。</p>' +
      '<h4>謀士重擲骰子規則</h4><p>抗曹判定裡，謀士重擲骰子必須<b>同時重擲兩顆</b>。曹操方<b>只能用曹操方的謀士</b>重擲骰子，<b>不能用聯曹謀士</b>。</p>'
    },

    { key:'s2',  title:'2. 配件介紹', body:
      '<p>遊戲地區、棋子40個，另外進行遊戲需要自備4個六面骰。</p>' +
      '<h4>2.1 版圖</h4><p>地區中的白色界線將地區分為若干個地區，地區名為白色的地區（比如穎川）有2個資源點，地區名為黑色的地區（比如汝南）只有1個資源點。</p>' +
      '<h4>2.2 棋子</h4>' +
      '<h4>2.2.1 部隊棋</h4><p>部隊棋表示將領帶領的作戰部隊，棋子顏色代表所屬的勢力。兵種分為步兵與騎兵二種。部隊棋的兵力上限反映了將領的統御能力。戰力表示部隊訓練度或強度。</p>' +
      '<h4>2.2.2 謀士棋</h4><p>遊戲中有6個謀士棋。正面表示可用，背面表示不可用。</p>' +
      '<h4>2.2.3 立場棋</h4><p>立場棋有正反2面。正面朝上代表「接見」狀態，背面朝上代表「不見來使」狀態。</p>' +
      '<h4>2.2.4 獻帝</h4><p>獻帝棋子正面表示可用，背面表示不可用。</p>' +
      '<h4>2.2.5 回合標記</h4><p>藍色面朝上表示本回合曹操方先行動，紅色面朝上表示反曹方先行動。</p>'
    },

    { key:'s3',  title:'3. 名詞解釋', body:
      '<ul><li><b>場上</b>：在地圖上</li><li><b>場下</b>：在地圖外</li><li><b>曹操方</b>：控制曹操軍及聯曹勢力的玩家</li><li><b>反曹方</b>：控制反曹勢力的玩家</li><li><b>主動玩家</b>：進行行動的玩家</li><li><b>戰場</b>：發生戰鬥的地區</li><li><b>攻方／守方</b>：行軍進入／本來就在戰場的部隊</li><li><b>友方勢力</b>：曹操軍＋聯曹勢力；反曹勢力之間亦互為友方</li></ul>'
    },

    { key:'s4',  title:'4. 遊戲準備', body:
      '<ol><li>回合標記放「一」，藍色面朝上。</li><li>劉備、劉表、張繡、張楊立場棋放中立，袁術、呂布放反曹（背面）。</li><li>謀士棋放場下。</li><li>獻帝放穎川。</li><li>徐晃、張遼、楊奉、甘寧為在野。</li><li>其餘部隊依提示放置。</li></ol>'
    },

    { key:'s5',  title:'5. 勢力', body:
      '<p>7個勢力：曹操、劉備、劉表、張繡、張楊、袁術、呂布。</p>' +
      '<h4>5.1 滅亡</h4><p>一個勢力的部隊全部不在場上時滅亡，將其所有棋子移出遊戲並立即抗曹判定一次。</p>'
    },

    { key:'s6',  title:'6. 地區控制', body:
      '<p>每地區只能存在一個勢力的部隊棋，此勢力控制該區。</p>'
    },

    { key:'s7',  title:'7. 勝敗判定', body:
      '<p>第六回合結束時，曹操軍控制區資源點 ≥ 8 曹操方勝，否則反曹方勝。</p>'
    },

    { key:'s8',  title:'8. 回合流程', body:
      '<div class="rule-step"><span class="num">1. 抗曹步驟</span></div>' +
      '<div class="rule-step"><span class="num">2. 行動步驟</span>雙方輪流行動三次</div>' +
      '<div class="rule-step"><span class="num">3. 結束步驟</span>曹操軍資源 ≥ 7 曹操方先手，否則反曹方先手</div>'
    },

    { key:'s9',  title:'9. 抗曹判定', body:
      '<p>擲2骰，反曹方選其中一個聯曹或中立勢力（無論正反）→往下移一步翻背面。<br>若沒有可拉攏的勢力，可為其中一個勢力徵召一次。<br>若再沒有可行行動，可任意拉攏一個勢力或徵召。<br><b>謀士重擲</b>：抗曹判定裡，謀士重擲骰子必須<b>同時重擲兩顆</b>。曹操方只能用<b>曹操方的謀士</b>重擲骰子，不能用聯曹謀士。</p>'
    },

    { key:'s10', title:'10. 行動', body:
      '<p>每次行動選一：拉攏、出征、徵召。</p>' +
      '<h4>10.1 拉攏</h4><p>接見狀態的立場棋上/下移一步並翻面。</p>' +
      '<h4>10.2 出征</h4><p>選1-2部隊行軍1-2步。</p>' +
      '<h4>10.2.1 行軍</h4><p>走2步時第1步必須是無人/本勢力/友方控制。</p>' +
      '<h4>10.2.2 宣戰</h4><p>曹操軍行軍進入有敵區時，敵立場棋移至反曹並背面。</p>' +
      '<h4>10.2.3 戰鬥</h4><p>騎兵先攻；兵力決定骰數；骰點 ≤ 戰力者造成1戰損。</p>' +
      '<h4>10.3 徵召</h4><p>場上部隊+1兵力，或將在野部隊放入本勢力控制區（1兵力）。</p>'
    },

    { key:'s11', title:'11. 謀士', body:
      '<p>可重擲骰子，使用後翻面。</p>'
    },

    { key:'s12', title:'12. 獻帝', body:
      '<p>位於穎川。每回合限用一次，效果二選一：<br>① 拉攏時可移動不見來使的立場棋；<br>② 曹操方出征時可指揮聯曹勢力。</p>'
    },

    { key:'s13', title:'13. 詳細戰報', body:
      '<p>（詳見原版規則書）</p>'
    },

    { key:'s14', title:'14. 策略提示', body:
      '<p>外交拉攏非常重要，體現「不戰而屈人之兵」。</p>' +
      '<p style="text-align:center;color:#ffd54a;margin:14px 0">不戰而屈人之兵，善之善者也。<br>故上兵伐謀，其次伐交，其次伐兵，其下攻城。<br>——《孫子兵法》</p>'
    },

    { key:'s15', title:'15. 遊戲規則的創新', body:
      '<p>抗曹判定機制及謀士機制。</p>'
    },

    { key:'s16', title:'16. 棋匠作品介紹', body:
      '<p>《縱橫戰國進階版》《鉅鹿之戰》《兵臨城下：莫斯科會戰1941》。</p>'
    },

    { key:'s17', title:'版權聲明', body:
      '<p style="font-size:12px;color:#aaa;margin:4px 0">原版桌遊設計：孫尉 · Copyright © 2018 SUN WEI</p>' +
      '<p style="font-size:12px;color:#aaa;margin:4px 0">電子版改編／程式製作：<b style="color:#ccc">丹尼哥</b> · Copyright © 2026</p>'
    }
  ];

  let html = '';
  html += '<div class="rule-controls">'
        + '<button onclick="expandAllRuleSections()">全部展開</button>'
        + '<button onclick="collapseAllRuleSections()">全部收起</button>'
        + '</div>';

  sections.forEach(s => {
    const remembered = _ruleSectionOpen[s.key];
    const collapsed = (remembered === false) ? ' collapsed' : '';
    html += '<div class="rule-section' + collapsed + '" data-section-key="' + s.key + '">'
          +   '<h3 class="rule-section-header" onclick="toggleRuleSection(this)">'
          +     '<span class="rule-arrow">▼</span>'
          +     '<span>' + s.title + '</span>'
          +   '</h3>'
          +   '<div class="rule-section-body">' + s.body + '</div>'
          + '</div>';
  });

  el.innerHTML = html;
}
/* 抗曹: clicking anywhere outside the diplo columns deselects the picked piece
   and restores the strategist / button glows. */
document.addEventListener('click', function(e){
  if (!kangCaoSelectionActive || !selectedPiece) return;
  const t = e.target;
  if (!t || !t.closest) return;
  // Clicks inside the diplo area, or on a piece, are handled elsewhere
  if (t.closest('.chess-piece') ||
      t.closest('.diplo-header') ||
      t.closest('.diplo-content') ||
      t.closest('.piece-area') ||
      t.closest('.diplo-spacer-large')) return;
  // Otherwise deselect
  selectedPiece.classList.remove('highlighted');
  selectedPiece = null;
  restoreKangCaoGlows();
});

/* ══════════════════════════════════════════════════════════════════
   Log wrappers — hook every significant game function
   ══════════════════════════════════════════════════════════════════ */

/* rollDice — capture the final value */
(function(){
  const orig = window.rollDice;
  window.rollDice = function(el){
    const idx = Array.from(document.querySelectorAll('.dice')).indexOf(el);
    orig.apply(this, arguments);
    const startT = Date.now();
    const check = setInterval(() => {
      if(el.dataset.rolling !== 'true'){
        clearInterval(check);
        bigLogEvent('dice_roll', {
          die: idx,
          value: parseInt(el.dataset.value),
          all: Array.from(document.querySelectorAll('.dice')).map(d => parseInt(d.dataset.value))
        });
        /* ★ Broadcast the SETTLED value so remote peers show the same result.
              (Without this, the host only broadcasts at roll-start and the
              guest is stuck on the intermediate flicker value forever.) */
        if (window.__net && window.__net.isHost
            && typeof window.__net.scheduleBroadcast === 'function') {
          window.__net.scheduleBroadcast();
        }
      } else if(Date.now() - startT > 5000){ clearInterval(check); }
    }, 30);
  };
})();

/* rollKangCao — log the roll outcome + highlighted targets */
(function(){
  const orig = window.rollKangCao;
  window.rollKangCao = function(){
    orig.apply(this, arguments);
    setTimeout(() => {
      const d = document.querySelectorAll('.dice');
      const v1 = parseInt(d[0]?.dataset.value) || 1;
      const v2 = parseInt(d[1]?.dataset.value) || 1;
      const targets = Array.from(document.querySelectorAll('.kangcao-target')).map(t =>
        t.classList.contains('troop-wrapper')
          ? 'troop:' + t.dataset.troop
          : 'piece:' + getFactionFromPiece(t)
      );
      bigLogEvent('kangcao_roll', {
        dice: [v1, v2],
        mode: targets.some(t => t.startsWith('troop:')) ? 'zhengzhao'
            : (targets.length > 0) ? 'laliang' : 'arbitrary',
        targets
      });
    }, 500);
  };
})();

/* resolveKangCaoSelection — log the committed choice */
(function(){
  const orig = window.resolveKangCaoSelection;
  window.resolveKangCaoSelection = function(el){
    const isTroop = el.classList && el.classList.contains('troop-wrapper');
    const troopId = isTroop ? el.dataset.troop : null;
    const faction = isTroop ? troopConfig[troopId].faction : getFactionFromPiece(el);
    const srcContent = el.parentElement && el.parentElement.closest('.diplo-content');
    const srcId = srcContent ? srcContent.id : null;
    const r = orig.apply(this, arguments);
    bigLogEvent('kangcao_commit', { isTroop, troopId, faction, srcContent: srcId });
    return r;
  };
})();

/* handleTargetClick — log 拉攏 */
(function(){
  const orig = window.handleTargetClick;
  window.handleTargetClick = function(id){
    const piece = (typeof selectedPiece !== 'undefined') ? selectedPiece : null;
    if(!piece){ return orig.apply(this, arguments); }
    const faction = getFactionFromPiece(piece);
    const srcEl = piece.parentElement && piece.parentElement.parentElement;
    const srcId = srcEl ? srcEl.id : null;
    const wasKangCao = (typeof kangCaoSelectionActive !== 'undefined') && kangCaoSelectionActive;

    const destEl = document.getElementById(id);
    const destArea = destEl ? destEl.querySelector('.piece-area') : null;
    const alreadyThere = destArea && piece.parentElement === destArea;
    const destFull = destArea && destArea.children.length >= 4;

    const r = orig.apply(this, arguments);

    // Only log when the piece actually changed parent
    const nowHere = destArea && piece.parentElement === destArea;
    if(!alreadyThere && !destFull && nowHere){
      bigLogEvent('piece_move', { faction, srcContent: srcId, destContent: id, duringKangCao: wasKangCao });
    }
    return r;
  };
})();

/* flipStrategist */
(function(){
  const orig = window.flipStrategist;
  window.flipStrategist = function(el){
    const name = Array.from(el.querySelectorAll('.strategist-inner span'))
                     .map(s => s.textContent).join('');
    const faction = el.dataset.faction;
    orig.apply(this, arguments);
    const nowFlipped = el.classList.contains('flipped') ? 1 : 0;
    if (nowFlipped && typeof window.__onStrategistFlippedInBattle === 'function') {
      window.__onStrategistFlippedInBattle(faction);
    }
    bigLogEvent('strategist_flip', {
      name, faction,
      nowFlipped
    });
  };
})();

/* flipEmperor */
(function(){
  const orig = window.flipEmperor;
  window.flipEmperor = function(e){
    orig.apply(this, arguments);
    const emp = document.getElementById('emperor-piece');
    bigLogEvent('emperor_flip', {
      nowFlipped: emp ? (emp.classList.contains('flipped') ? 1 : 0) : null
    });
  };
})();

/* changeTroopHp */
(function(){
  const orig = window.changeTroopHp;
  window.changeTroopHp = function(id, amount, e){
    const st = troopState[id];
    const beforeHp = st ? st.hp : null;
    const r = orig.apply(this, arguments);
    const afterHp = st ? st.hp : null;
    bigLogEvent('troop_hp_change', {
      troopId: id, faction: troopConfig[id].faction,
      delta: amount, hpBefore: beforeHp, hpAfter: afterHp,
      loc: st ? st.location : null
    });
    return r;
  };
})();

/* dropTroopOnProvince */
(function(){
  const orig = window.dropTroopOnProvince;
  window.dropTroopOnProvince = function(wrapper, targetProvince, animate){
    const id = wrapper.dataset.troop;
    const srcLoc = troopState[id] ? troopState[id].location : null;
    const destLoc = targetProvince.id;
    const r = orig.apply(this, arguments);
    bigLogEvent('troop_move', {
      troopId: id, faction: troopConfig[id].faction,
      from: srcLoc, to: destLoc, animated: !!animate
    });
    return r;
  };
})();

/* pool returns */
['dropTroopOnExternal','dropTroopOnPool'].forEach(fn => {
  const orig = window[fn];
  if(typeof orig !== 'function') return;
  window[fn] = function(wrapper){
    const id = wrapper.dataset.troop;
    const r = orig.apply(this, arguments);
    bigLogEvent('troop_to_pool', {
      troopId: id, faction: troopConfig[id].faction,
      pool: (fn === 'dropTroopOnExternal') ? 'external' : 'available'
    });
    return r;
  };
});

/* moveTroopToRecovery */
(function(){
  const orig = window.moveTroopToRecovery;
  window.moveTroopToRecovery = function(id){
    const src = troopState[id] ? troopState[id].location : null;
    const r = orig.apply(this, arguments);
    bigLogEvent('troop_recovery_start', {
      troopId: id, faction: troopConfig[id].faction,
      from: src, recoversRound: getRecoveryRound(currentRound)
    });
    return r;
  };
})();

/* eliminateFaction */
(function(){
  const orig = window.eliminateFaction;
  window.eliminateFaction = function(faction){
    const r = orig.apply(this, arguments);
    bigLogEvent('faction_eliminated', { faction });
    return r;
  };
})();

/* advanceRoundState */
(function(){
  const orig = window.advanceRoundState;
  window.advanceRoundState = function(fromAuto){
    const prevRound = currentRound, prevIdx = stateIndex;
    const r = orig.apply(this, arguments);
    bigLogEvent('round_advance', {
      fromRound: prevRound, toRound: currentRound,
      fromIdx: prevIdx, toIdx: stateIndex, auto: !!fromAuto
    });
    return r;
  };
})();

/* recalcVP */
(function(){
  const orig = window.recalcVP;
  window.recalcVP = function(){
    const before = score;
    const r = orig.apply(this, arguments);
    if(before !== score) bigLogEvent('vp_change', { from: before, to: score });
    return r;
  };
})();

/* registerPendingBattle */
(function(){
  const orig = window.registerPendingBattle;
  window.registerPendingBattle = function(targetId, originId, invaderFaction, newIds, defender){
    const r = orig.apply(this, arguments);
    bigLogEvent('battle_start', {
      province: targetId, origin: originId,
      invaderFaction, invaderIds: newIds.slice(),
      defenderFaction: defender
    });
    return r;
  };
})();

/* retreatInvaders */
(function(){
  const orig = window.retreatInvaders;
  window.retreatInvaders = function(e){
    const ids = pendingBattle ? pendingBattle.invaderIds.slice() : [];
    const from = pendingBattle ? pendingBattle.targetProvince : null;
    const to = pendingBattle ? pendingBattle.originProvince : null;
    const r = orig.apply(this, arguments);
    bigLogEvent('battle_retreat', { troopIds: ids, from, to });
    return r;
  };
})();

/* resolveBattleAI */
(function(){
  const orig = window.resolveBattleAI;
  if(typeof orig !== 'function') return;
  window.resolveBattleAI = function(){
    const start = pendingBattle ? JSON.parse(JSON.stringify(pendingBattle)) : null;
    const r = orig.apply(this, arguments);
    bigLogEvent('battle_end', {
      province: start ? start.targetProvince : null,
      invaderFaction: start ? start.invaderFaction : null,
      invaderIds: start ? start.invaderIds : null
    });
    return r;
  };
})();

/* endGame */
(function(){
  const orig = window.endGame;
  window.endGame = function(){
    const r = orig.apply(this, arguments);
    bigLogEvent('game_over', {
      score, caoWins: score >= 8 ? 1 : 0,
      snapshot: bigLogSnapshot()
    });
    return r;
  };
})();

/* markGameStarted */
(function(){
  const orig = window.markGameStarted;
  window.markGameStarted = function(){
    const wasStarted = (typeof gameStarted === 'boolean') ? gameStarted : false;
    const r = orig.apply(this, arguments);
    const nowStarted = (typeof gameStarted === 'boolean') ? gameStarted : false;
    if(!wasStarted && nowStarted){
      bigLogEvent('game_start', { snapshot: bigLogSnapshot() });
    }
    return r;
  };
})();

/* performReset */
(function(){
  const orig = window.performReset;
  window.performReset = function(){
    bigLogEvent('game_reset', {});
    const r = orig.apply(this, arguments);
    bigLogEvent('game_start', { snapshot: bigLogSnapshot() });
    return r;
  };
})();

/* setMode */
(function(){
  const orig = window.setMode;
  window.setMode = function(side, type){
    const r = orig.apply(this, arguments);
    bigLogEvent('mode_set', { side, type,
      modeConfig: JSON.parse(JSON.stringify(modeConfig)) });
    return r;
  };
})();

/* toggleAIPause */
(function(){
  const orig = window.toggleAIPause;
  if(typeof orig !== 'function') return;
  window.toggleAIPause = function(){
    const r = orig.apply(this, arguments);
    bigLogEvent('ai_pause', { paused: aiPaused ? 1 : 0 });
    return r;
  };
})();

/* pickAIActionForSide */
(function(){
  const orig = window.pickAIActionForSide;
  if(typeof orig !== 'function') return;
  window.pickAIActionForSide = function(side){
    const r = orig.apply(this, arguments);
    bigLogEvent('ai_decision', {
      side, action: r.type,
      detail: r.type === 'move'    ? { troopId: r.troopId, to: r.provinceId }
            : r.type === 'deploy'  ? { troopId: r.troopId, to: r.provinceId }
            : r.type === 'heal'    ? { troopId: r.troopId }
            : r.type === 'laliang' ? { pieceFaction: getFactionFromPiece(r.piece), to: r.destId }
            : {}
    });
    return r;
  };
})();
/* ══════════════════════════════════════════════════════════════════
   ★ Right-side round bar — mirrors #rounds-group + #round-indicator
   into a vertical strip. Toggled by the button next to round 6.
   ══════════════════════════════════════════════════════════════════ */
let roundBarVisible = false;
let _roundBarEl = null;
let _roundBarObserver = null;
let _roundBarSyncTimer = null;

function ensureRoundBar(){
  if(_roundBarEl && _roundBarEl.isConnected) return _roundBarEl;

  _roundBarEl = document.createElement('div');
  _roundBarEl.id = 'round-bar';
  document.body.appendChild(_roundBarEl);

  /* ★ Match the current UI scale + size the bar to the map's height */
  if(scaleSupported && typeof currentScale === 'number' && currentScale > 0){
    try{ _roundBarEl.style.zoom = _isMobileLandscape() ? 1 : currentScale; }catch(e){ console.warn('[game] ignored error:', e); }
  }
  {
    const s = (typeof currentScale === 'number' && currentScale > 0) ? currentScale : 1;
    const cap = Math.max(200, Math.round((window.innerHeight - 20) / s));
    _roundBarEl.style.height = Math.min(950, cap) + 'px';
  }
  
  if(!_roundBarObserver){
    _roundBarObserver = new MutationObserver(() => {
      if(!roundBarVisible) return;
      if(_roundBarSyncTimer) clearTimeout(_roundBarSyncTimer);
      _roundBarSyncTimer = setTimeout(() => {
        _roundBarSyncTimer = null;
        syncRoundBar();
      }, 50);
    });
  }
  const rg = document.getElementById('rounds-group');
  const ri = document.getElementById('round-indicator');
  if(rg) _roundBarObserver.observe(rg, {
    childList:true, subtree:true, attributes:true, characterData:true
  });
  if(ri) _roundBarObserver.observe(ri, {
    attributes:true, attributeFilter:['class','style']
  });
  return _roundBarEl;
}

/* ══════════════════════════════════════════════════════════════════
   Round-bar — built ONCE when opened, then synced in place.
   ══════════════════════════════════════════════════════════════════ */

function toggleRoundBar(){
  ensureRoundBar();
  roundBarVisible = !roundBarVisible;
  _roundBarEl.classList.toggle('show', roundBarVisible);

  const btn = document.getElementById('round-bar-btn');
  if(btn){
    btn.classList.toggle('active', roundBarVisible);
    btn.textContent = roundBarVisible ? '手機模式 ◀' : '手機模式 ▶';
  }

  if(roundBarVisible){
    buildRoundBar();
    syncRoundBar();
  }
}

/* Build the bar's DOM once. Subsequent updates go through syncRoundBar. */
function buildRoundBar(){
  _roundBarEl.innerHTML = '';

  /* ── 1. Clone of the turn/VP/auto-check panel ── */
  const lsg = document.querySelector('.left-status-group');
  if(lsg){
    const clone = lsg.cloneNode(true);
    clone.querySelectorAll('[id]').forEach(el => el.removeAttribute('id'));

    /* Re-wire handlers on the clone (they point at the SAME functions
       the original uses, so behaviour is identical and both sides update). */
    const cloneTurn = clone.querySelector('.turn-box');
    if(cloneTurn) cloneTurn.onclick = () => toggleTurn();

    const b = clone.querySelectorAll('.score-box button');
    if(b[0]) b[0].onclick = () => changeScore(-1);
    if(b[1]) b[1].onclick = () => changeScore( 1);

    const c = clone.querySelectorAll('.auto-check input');
    if(c[0]) c[0].onchange = (e) => {
      const o = document.getElementById('auto-turn');
      if(o){ o.checked = e.target.checked; o.dispatchEvent(new Event('change')); }
    };
    if(c[1]) c[1].onchange = (e) => {
      const o = document.getElementById('auto-vp');
      if(o){ o.checked = e.target.checked; o.dispatchEvent(new Event('change')); }
    };

    _roundBarEl.appendChild(clone);
  }

  /* ── 2. Rounds grid: indicator (col 1) + round boxes (col 2) ── */
  const wrap = document.createElement('div');
  wrap.className = 'rb-rounds';

  const ind = document.createElement('div');
  ind.className = 'round-bar-indicator';
  ind.title = '點左半前進一格 / 點右半後退一格';
  ind.innerHTML =
    '<div class="ri-3d">'
    +  '<div class="ri-side ri-front"><div class="ri-rot-layer">'
    +    '<div class="ri-inner-square"></div>'
    +    '<div class="ri-hp ri-top"><span></span><span></span><span></span></div>'
    +    '<div class="ri-hp ri-right"><span></span><span></span></div>'
    +    '<div class="ri-hp ri-bottom"><span></span></div>'
    +    '<span class="indicator-label">回合</span>'
    +  '</div></div>'
    +  '<div class="ri-side ri-back"><div class="ri-rot-layer">'
    +    '<div class="ri-inner-square"></div>'
    +    '<div class="ri-hp ri-top"><span></span><span></span><span></span></div>'
    +    '<div class="ri-hp ri-right"><span></span><span></span></div>'
    +    '<div class="ri-hp ri-bottom"><span></span></div>'
    +    '<span class="indicator-label">回合</span>'
    +  '</div></div>'
    + '</div>';
  ind.onclick = (e) => {
    const rect = ind.getBoundingClientRect();
    const x = e.clientX - rect.left;
    if (x < rect.width / 2) stepRoundState(-1);
    else                    stepRoundState( 1);
  };
  wrap.appendChild(ind);

  let rowIdx = 1;
  document.querySelectorAll('#rounds-group .round-box').forEach(box => {
    const copy = document.createElement('div');
    copy.className = 'status-box round-box';
    copy.style.gridRow = String(rowIdx);        /* ★ lock to its own row */
    const numEl  = box.querySelector('.round-num');
    const yearEl = box.querySelector('.round-text');
    copy.innerHTML =
      '<span class="round-num">' + (numEl  ? numEl.textContent  : '') + '</span>'
      + '<span class="round-text">' + (yearEl ? yearEl.textContent : '') + '</span>'
      + '<div class="round-bar-recovery"></div>';
    wrap.appendChild(copy);
    rowIdx++;
  });

  _roundBarEl.appendChild(wrap);
}

/* Sync the bar's DOM with the current live state. Cheap in-place updates. */
function syncRoundBar(){
  if(!roundBarVisible || !_roundBarEl) return;
  if(!_roundBarEl.firstChild){ buildRoundBar(); }

  /* Indicator: copy class + --ri-rot from the live #round-indicator */
  const src = document.getElementById('round-indicator');
  const dst = _roundBarEl.querySelector('.round-bar-indicator');
  if(src && dst){
    dst.classList.toggle('cao',      src.classList.contains('cao'));
    dst.classList.toggle('anti-cao', src.classList.contains('anti-cao'));
    dst.classList.toggle('flipped',  src.classList.contains('flipped'));
    const rot = src.style.getPropertyValue('--ri-rot') || '0deg';
    dst.style.setProperty('--ri-rot', rot);

    /* ★ Snap the mini indicator to the row of the current round. */
    dst.style.gridRow = String(currentRound);
  }

  /* Recovery badges: rebuild the recovery area of each round box */
  const srcAreas = document.querySelectorAll('#rounds-group .round-box .recovery-area');
  const dstAreas = _roundBarEl.querySelectorAll('.round-bar-recovery');
  srcAreas.forEach((srcArea, i) => {
    const dstArea = dstAreas[i];
    if(!dstArea) return;
    dstArea.innerHTML = '';
    Array.from(srcArea.children).forEach(child => {
      const c = child.cloneNode(true);
      c.style.pointerEvents = 'none';
      dstArea.appendChild(c);
    });
  });

  /* Paint the clone's turn/VP/auto-check state */
  refreshRoundBarClone();
}

/* Copies live state (turn colour, score, checkbox ticks, victory glow)
   from the originals onto the bar's clone. */
function refreshRoundBarClone(){
  if(!roundBarVisible || !_roundBarEl) return;
  const clone = _roundBarEl.querySelector('.left-status-group');
  if(!clone) return;

  const origTurn  = document.getElementById('turn-box');
  const cloneTurn = clone.querySelector('.turn-box');
  if(origTurn && cloneTurn){
    cloneTurn.classList.toggle('cao',           origTurn.classList.contains('cao'));
    cloneTurn.classList.toggle('anti-cao',      origTurn.classList.contains('anti-cao'));
    cloneTurn.classList.toggle('auto-disabled', origTurn.classList.contains('auto-disabled'));
  }

  const origScore  = document.getElementById('score-display');
  const cloneScore = clone.querySelector('.vp-middle > span');
  if(origScore && cloneScore){
    cloneScore.textContent = origScore.textContent;
    cloneScore.className   = origScore.className;
  }

  const origAutoTurn = document.getElementById('auto-turn');
  const origAutoVp   = document.getElementById('auto-vp');
  const cloneChecks  = clone.querySelectorAll('.auto-check input');
  if(cloneChecks[0] && origAutoTurn) cloneChecks[0].checked = origAutoTurn.checked;
  if(cloneChecks[1] && origAutoVp)   cloneChecks[1].checked = origAutoVp.checked;

  const cloneButtons = clone.querySelectorAll('.score-box button');
  if(cloneButtons.length >= 2 && origAutoVp){
    cloneButtons[0].disabled = origAutoVp.checked;
    cloneButtons[1].disabled = origAutoVp.checked;
  }

  const origScoreBox  = document.querySelector('.score-box');
  const cloneScoreBox = clone.querySelector('.score-box');
  if(origScoreBox && cloneScoreBox){
    cloneScoreBox.classList.toggle('victory', origScoreBox.classList.contains('victory'));
  }
}

/* Auto-sync the clone whenever any of these state-changing functions run. */
(function(){
  ['toggleTurn','applyTurnVisual','updateAutoStates','recalcVP','changeScore',
   'stepRoundState','advanceRoundState','updateIndicator']
    .forEach(name => {
      const orig = window[name];
      if(typeof orig !== 'function') return;
      window[name] = function(){
        const r = orig.apply(this, arguments);
        try { syncRoundBar(); } catch(e){ console.warn('[game] ignored error:', e); }
        return r;
      };
    });
})();

let _gameBooted = false;
function bootGame(){
  if(_gameBooted) return;
  _gameBooted = true;
  try{
    // Apply default scale FIRST (100% = internal zoom 0.7)
    setScale(1.0);
    // ★ Auto-detect phone/tablet and set a compact scale ONCE per browser.
    (function autoDetectMobileScale(){
      try{
        const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
                      || (window.innerWidth <= 920 && 'ontouchstart' in window);
        if(_isMobileLandscape()){
          setScale(1.0);
        } else if(localStorage.getItem('caowei_autoScaleApplied') !== '1'){
          if(isMobile) setScale(0.55);
          localStorage.setItem('caowei_autoScaleApplied', '1');
        }
      }catch(e){ console.warn('[game] ignored error:', e); }
    })();
    if(typeof updateSemiRandomUI === 'function') updateSemiRandomUI();
    if(typeof updateAIPauseButton === 'function') updateAIPauseButton();
    captureDiploHTML();
    updatePoolToggles();
    setTimeout(updateIndicator, 120);
    initTroops();
    recalcVP();
    applyTurnVisual();
    updateAutoStates();
    updateDiploHeights();
    updateRecoveryBadgeSizes();
    updateUndoButton();
    checkForAutosave();
    const autoVp = document.getElementById('auto-vp');
    if(autoVp) autoVp.addEventListener('change', (e) => { updateAutoStates(); if(e.target.checked) recalcVP(); });
    const autoTurn = document.getElementById('auto-turn');
    if(autoTurn) autoTurn.addEventListener('change', updateAutoStates);
  }catch(e){
    console.error('[game] bootGame failed:', e);
    if(typeof showToast === 'function') showToast('初始化失敗：' + (e && e.message ? e.message : e));
  }
}
if(document.readyState === 'loading'){
  document.addEventListener('DOMContentLoaded', bootGame, { once: true });
} else {
  // Deferred/module script may execute after DOMContentLoaded/load already fired
  bootGame();
}
window.addEventListener('resize', () => {
  const rb = document.getElementById('round-bar');
  if(rb){
    const s = (typeof currentScale === 'number' && currentScale > 0) ? currentScale : 1;
    const cap = Math.max(200, Math.round((window.innerHeight - 20) / s));
    rb.style.height = Math.min(950, cap) + 'px';
  }
  if(typeof updateIndicator === 'function'){
    updateIndicator();
    requestAnimationFrame(() => updateIndicator());
    setTimeout(updateIndicator, 80);
  }
});

// Expose UI handlers & network-relayed actions for HTML event attributes and net.js
if (typeof applyGameState === 'function') window.applyGameState = applyGameState;
if (typeof applyLoadJSON === 'function') window.applyLoadJSON = applyLoadJSON;
if (typeof captureGameState === 'function') window.captureGameState = captureGameState;
if (typeof changeConfig === 'function') window.changeConfig = changeConfig;
if (typeof changeLuckStrength === 'function') window.changeLuckStrength = changeLuckStrength;
if (typeof changeScore === 'function') window.changeScore = changeScore;
if (typeof changeTroopHp === 'function') window.changeTroopHp = changeTroopHp;
if (typeof clearBigLog === 'function') window.clearBigLog = clearBigLog;
if (typeof clearLoadTextarea === 'function') window.clearLoadTextarea = clearLoadTextarea;
if (typeof closeGameOverBanner === 'function') window.closeGameOverBanner = closeGameOverBanner;
if (typeof closeModal === 'function') window.closeModal = closeModal;
if (typeof collapseAllRuleSections === 'function') window.collapseAllRuleSections = collapseAllRuleSections;
if (typeof continueSavedGame === 'function') window.continueSavedGame = continueSavedGame;
if (typeof copyBigLog === 'function') window.copyBigLog = copyBigLog;
if (typeof copySaveJSON === 'function') window.copySaveJSON = copySaveJSON;
if (typeof cycleSemiRandomSide === 'function') window.cycleSemiRandomSide = cycleSemiRandomSide;
if (typeof dbgAdvanceRound === 'function') window.dbgAdvanceRound = dbgAdvanceRound;
if (typeof dbgFlipPiece === 'function') window.dbgFlipPiece = dbgFlipPiece;
if (typeof dbgFlipStrategistByName === 'function') window.dbgFlipStrategistByName = dbgFlipStrategistByName;
if (typeof dbgMovePieceTo === 'function') window.dbgMovePieceTo = dbgMovePieceTo;
if (typeof dbgRecalcVP === 'function') window.dbgRecalcVP = dbgRecalcVP;
if (typeof dbgRelayout === 'function') window.dbgRelayout = dbgRelayout;
if (typeof dbgSetEmperor === 'function') window.dbgSetEmperor = dbgSetEmperor;
if (typeof dbgSetRound === 'function') window.dbgSetRound = dbgSetRound;
if (typeof dbgSetTurn === 'function') window.dbgSetTurn = dbgSetTurn;
if (typeof dbgToggleTurn === 'function') window.dbgToggleTurn = dbgToggleTurn;
if (typeof downloadBigLog === 'function') window.downloadBigLog = downloadBigLog;
if (typeof downloadSaveJSON === 'function') window.downloadSaveJSON = downloadSaveJSON;
if (typeof dropTroopOnExternal === 'function') window.dropTroopOnExternal = dropTroopOnExternal;
if (typeof dropTroopOnPool === 'function') window.dropTroopOnPool = dropTroopOnPool;
if (typeof dropTroopOnProvince === 'function') window.dropTroopOnProvince = dropTroopOnProvince;
if (typeof expandAllRuleSections === 'function') window.expandAllRuleSections = expandAllRuleSections;
if (typeof flipEmperor === 'function') window.flipEmperor = flipEmperor;
if (typeof flipStrategist === 'function') window.flipStrategist = flipStrategist;
if (typeof handleLoadFile === 'function') window.handleLoadFile = handleLoadFile;
if (typeof handlePieceClick === 'function') window.handlePieceClick = handlePieceClick;
if (typeof handleProvinceClick === 'function') window.handleProvinceClick = handleProvinceClick;
if (typeof handleResetClick === 'function') window.handleResetClick = handleResetClick;
if (typeof handleRoundIndicatorClick === 'function') window.handleRoundIndicatorClick = handleRoundIndicatorClick;
if (typeof handleTargetClick === 'function') window.handleTargetClick = handleTargetClick;
if (typeof handleTroopClick === 'function') window.handleTroopClick = handleTroopClick;
if (typeof handleTroopPointerDown === 'function') window.handleTroopPointerDown = handleTroopPointerDown;
if (typeof highlightKangCaoTargets === 'function') window.highlightKangCaoTargets = highlightKangCaoTargets;
if (typeof layoutRegion === 'function') window.layoutRegion = layoutRegion;
if (typeof nudgeScale === 'function') window.nudgeScale = nudgeScale;
if (typeof onScaleSliderInput === 'function') window.onScaleSliderInput = onScaleSliderInput;
if (typeof openGameRules === 'function') window.openGameRules = openGameRules;
if (typeof openLoad === 'function') window.openLoad = openLoad;
if (typeof openModeMenu === 'function') window.openModeMenu = openModeMenu;
if (typeof openOnlineMenu === 'function') window.openOnlineMenu = openOnlineMenu;
if (typeof openSave === 'function') window.openSave = openSave;
if (typeof openSettings === 'function') window.openSettings = openSettings;
if (typeof performReset === 'function') window.performReset = performReset;
if (typeof refreshBigLogView === 'function') window.refreshBigLogView = refreshBigLogView;
if (typeof reinitTroopStats === 'function') window.reinitTroopStats = reinitTroopStats;
if (typeof relayoutAllRegions === 'function') window.relayoutAllRegions = relayoutAllRegions;
if (typeof renderSaveTextarea === 'function') window.renderSaveTextarea = renderSaveTextarea;
if (typeof renderSettings === 'function') window.renderSettings = renderSettings;
if (typeof resetConfig === 'function') window.resetConfig = resetConfig;
if (typeof resetLuckDebt === 'function') window.resetLuckDebt = resetLuckDebt;
if (typeof resolveKangCaoSelection === 'function') window.resolveKangCaoSelection = resolveKangCaoSelection;
if (typeof retreatInvaders === 'function') window.retreatInvaders = retreatInvaders;
if (typeof rollDice === 'function') window.rollDice = rollDice;
if (typeof rollKangCao === 'function') window.rollKangCao = rollKangCao;
if (typeof rollMultipleDice === 'function') window.rollMultipleDice = rollMultipleDice;
if (typeof scheduleAutoSave === 'function') window.scheduleAutoSave = scheduleAutoSave;
if (typeof setLuckBase === 'function') window.setLuckBase = setLuckBase;
if (typeof setLuckStrength === 'function') window.setLuckStrength = setLuckStrength;
if (typeof stepRoundState === 'function') window.stepRoundState = stepRoundState;
if (typeof toggleAIPause === 'function') window.toggleAIPause = toggleAIPause;
if (typeof toggleCoordDebug === 'function') window.toggleCoordDebug = toggleCoordDebug;
if (typeof togglePool === 'function') window.togglePool = togglePool;
if (typeof toggleRoundBar === 'function') window.toggleRoundBar = toggleRoundBar;
if (typeof toggleRuleLang === 'function') window.toggleRuleLang = toggleRuleLang;
if (typeof toggleRuleSection === 'function') window.toggleRuleSection = toggleRuleSection;
if (typeof toggleRuleText === 'function') window.toggleRuleText = toggleRuleText;
if (typeof toggleSemiRandomEnabled === 'function') window.toggleSemiRandomEnabled = toggleSemiRandomEnabled;
if (typeof toggleSettingsSection === 'function') window.toggleSettingsSection = toggleSettingsSection;
if (typeof toggleTurn === 'function') window.toggleTurn = toggleTurn;
if (typeof undoLastStep === 'function') window.undoLastStep = undoLastStep;
if (typeof updateTroopStat === 'function') window.updateTroopStat = updateTroopStat;
if (typeof setMode === 'function') window.setMode = setMode;
if (typeof startModeGame === 'function') window.startModeGame = startModeGame;
if (typeof applyModePreset === 'function') window.applyModePreset = applyModePreset;
if (typeof stepAIOnce === 'function') window.stepAIOnce = stepAIOnce;
if (typeof updateAIStatusBar === 'function') window.updateAIStatusBar = updateAIStatusBar;
if (typeof advanceRoundState === 'function') window.advanceRoundState = advanceRoundState;
if (typeof scheduleAICheck === 'function') window.scheduleAICheck = scheduleAICheck;
window.__gameRef = { get troopConfig(){ return troopConfig; }, get troopState(){ return troopState; }, get modeConfig(){ return modeConfig; }, get FC(){ return FC; }, get VALID_PROVINCE_ID_SET(){ return VALID_PROVINCE_ID_SET; }, get stateIndex(){ return stateIndex; } };

let _lastMobLand = null;
window.addEventListener('resize', () => {
  const nowMobLand = _isMobileLandscape();
  if (_lastMobLand !== nowMobLand) {
    _lastMobLand = nowMobLand;
    if (typeof setScale === 'function') setScale(displayScale || 1.0);
  }
});
