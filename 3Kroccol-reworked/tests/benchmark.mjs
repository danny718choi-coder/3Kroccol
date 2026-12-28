/**
 * tests/benchmark.mjs — Headless AI-vs-AI Benchmark Runner for 曹魏開國 (v1.39)
 *
 * Usage:
 *   node tests/benchmark.mjs [--games 30] [--depth 2] [--beam 6]
 *
 * Runs N full 6-round games using the real js/ai.js engine and js/data.js setup,
 * tracking win rate, final VP, diplomacy flips, pass count, and follow-up raids.
 */

import { troopConfig, PROVINCE_RESOURCES } from '../js/data.js';
import {
  computeCaoVP,
  generateLegalActions,
  searchBestAction,
  simulateBattleEV
} from '../js/ai.js';

function parseArg(flag, fallback) {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1] !== undefined) {
    const n = Number(process.argv[idx + 1]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return fallback;
}

const GAMES = Math.floor(parseArg('--games', 30));
const DEPTH = Math.floor(parseArg('--depth', 2));
const BEAM = Math.floor(parseArg('--beam', 6));

function createInitialState() {
  const troopState = {};
  for (const [id, cfg] of Object.entries(troopConfig)) {
    troopState[id] = {
      location: cfg.startProvince,
      hp: cfg.maxHp,
      maxHp: cfg.maxHp,
      combat: cfg.combat
    };
  }
  return {
    round: 1,
    caoTurn: true,
    troopState,
    diplo: {
      liubei: { col: 'zhongli', flipped: false },
      liubiao: { col: 'zhongli', flipped: false },
      zhangxiu: { col: 'zhongli', flipped: false },
      zhangyang: { col: 'zhongli', flipped: false },
      yuanshu: { col: 'fancao', flipped: true },
      lvbu: { col: 'fancao', flipped: true }
    },
    fallen: new Set(),
    strategists: {
      caocao: 3,
      liubiao: 1,
      zhangxiu: 1,
      lvbu: 1
    },
    emperorReady: true
  };
}

function resolveRealBattle(state, action, stats) {
  const defFactions = new Set(action.defIds.map((id) => troopConfig[id].faction));
  const atkStrats = state.strategists[action.faction] || 0;
  let defStrats = 0;
  for (const df of defFactions) defStrats += (state.strategists[df] || 0);

  // Use exact single-trial rules simulation via simulateBattleEV(trials=20)
  // and sample one concrete outcome using atkWinRate / defWinRate / expected losses.
  const ev = simulateBattleEV(action.troopIds, action.defIds, troopConfig, state.troopState, 40, { atkStrats, defStrats });
  if (action.followUpReady) stats.followUpRaids++;

  const roll = Math.random();
  if (roll < ev.atkWinRate) {
    // Attacker wins province
    for (const id of action.defIds) {
      state.troopState[id].hp = 0;
      state.troopState[id].location = 'recovering';
    }
    for (const id of action.troopIds) {
      state.troopState[id].location = action.to;
    }
    let atkLoss = Math.round(ev.expectedAtkHpLost);
    const sortedAtk = [...action.troopIds].sort((a, b) => state.troopState[b].hp - state.troopState[a].hp);
    for (const id of sortedAtk) {
      if (atkLoss <= 0) break;
      const d = Math.min(atkLoss, Math.max(0, state.troopState[id].hp - 1));
      state.troopState[id].hp -= d;
      atkLoss -= d;
    }
  } else {
    // Defender holds; both sides absorb expected HP loss
    let atkLoss = Math.round(ev.expectedAtkHpLost);
    const sortedAtk = [...action.troopIds].sort((a, b) => state.troopState[b].hp - state.troopState[a].hp);
    for (const id of sortedAtk) {
      if (atkLoss <= 0) break;
      const d = Math.min(atkLoss, state.troopState[id].hp);
      state.troopState[id].hp -= d;
      atkLoss -= d;
      if (state.troopState[id].hp <= 0) state.troopState[id].location = 'recovering';
    }
    let defLoss = Math.round(ev.expectedDefHpLost);
    const sortedDef = [...action.defIds].sort((a, b) => state.troopState[b].hp - state.troopState[a].hp);
    for (const id of sortedDef) {
      if (defLoss <= 0) break;
      const d = Math.min(defLoss, Math.max(0, state.troopState[id].hp - 1));
      state.troopState[id].hp -= d;
      defLoss -= d;
    }
  }
}

function runKangCao(state, stats) {
  const vp = computeCaoVP(state);
  if (vp < 6) return;
  const d1 = Math.floor(Math.random() * 6) + 1;
  const d2 = Math.floor(Math.random() * 6) + 1;
  const sum = d1 + d2;
  // Simple threshold-aware check: flip a neutral faction to fancao if sum >= 6 and slot open
  if (sum >= 6) {
    const antiCount = Object.values(state.diplo).filter((d) => d.col === 'fancao').length;
    if (antiCount < 4) {
      const cand = Object.entries(state.diplo).find(([, d]) => d.col === 'zhongli');
      if (cand) {
        state.diplo[cand[0]] = { col: 'fancao', flipped: true };
        stats.kangcaoFlips++;
      }
    }
  }
}

function recoverUnits(state) {
  for (const [id, s] of Object.entries(state.troopState)) {
    if (s.location === 'recovering') {
      s.location = 'available';
      s.hp = 1;
    }
  }
}

function runOneGame() {
  const state = createInitialState();
  const stats = { diploFlips: 0, passes: 0, attacks: 0, heals: 0, deploys: 0, moves: 0, kangcaoFlips: 0, followUpRaids: 0 };

  for (let round = 1; round <= 6; round++) {
    state.round = round;
    // Refresh diplomacy flips & recover units each new round
    for (const d of Object.values(state.diplo)) {
      if (d.col === 'liancao' || d.col === 'zhongli') d.flipped = false;
    }
    state.emperorReady = true;
    state.strategists = { caocao: 3, liubiao: 1, zhangxiu: 1, lvbu: 1 };
    if (round >= 2) recoverUnits(state);

    // 抗曹判定 if VP >= 6
    runKangCao(state, stats);

    // VP >= 7 -> Cao Cao first, else Anti-Cao first
    let side = computeCaoVP(state) >= 7 ? 'cao' : 'anti';
    for (let turn = 0; turn < 6; turn++) {
      state.caoTurn = (side === 'cao');
      const res = searchBestAction(state, side, { maxDepth: DEPTH, beamWidth: BEAM, timeBudgetMs: 120 });
      const act = res.bestAction;
      if (!act || act.type === 'pass') {
        stats.passes++;
      } else if (act.type === 'diplo') {
        state.diplo[act.faction] = { col: act.to, flipped: true };
        stats.diploFlips++;
      } else if (act.type === 'heal') {
        const s = state.troopState[act.troopId];
        if (s) s.hp = Math.min(s.maxHp, s.hp + 1);
        stats.heals++;
      } else if (act.type === 'deploy') {
        const s = state.troopState[act.troopId];
        if (s) s.location = act.target;
        stats.deploys++;
      } else if (act.type === 'move') {
        for (const id of act.troopIds) {
          if (state.troopState[id]) state.troopState[id].location = act.to;
        }
        stats.moves++;
      } else if (act.type === 'attack') {
        stats.attacks++;
        resolveRealBattle(state, act, stats);
      }
      side = side === 'cao' ? 'anti' : 'cao';
    }
  }

  const finalVP = computeCaoVP(state);
  return { caoWin: finalVP >= 7, finalVP, ...stats };
}

const t0 = Date.now();
let caoWins = 0, totVP = 0, totDiplo = 0, totPass = 0, totAtk = 0, totHeal = 0, totDeploy = 0, totMove = 0, totKC = 0, totFollow = 0;
for (let i = 0; i < GAMES; i++) {
  const g = runOneGame();
  if (g.caoWin) caoWins++;
  totVP += g.finalVP;
  totDiplo += g.diploFlips;
  totPass += g.passes;
  totAtk += g.attacks;
  totHeal += g.heals;
  totDeploy += g.deploys;
  totMove += g.moves;
  totKC += g.kangcaoFlips;
  totFollow += g.followUpRaids;
}
const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
console.log(`\n=== 3Kroccol AI Benchmark (${GAMES} games, depth=${DEPTH}, beam=${BEAM}, ${elapsed}s) ===`);
console.log(`Cao Cao wins : ${caoWins}/${GAMES} (${((caoWins / GAMES) * 100).toFixed(1)}%)`);
console.log(`Anti-Cao wins: ${GAMES - caoWins}/${GAMES} (${(((GAMES - caoWins) / GAMES) * 100).toFixed(1)}%)`);
console.log(`Avg final VP : ${(totVP / GAMES).toFixed(2)}`);
console.log(`Avg actions  : atk=${(totAtk / GAMES).toFixed(1)}, heal=${(totHeal / GAMES).toFixed(1)}, deploy=${(totDeploy / GAMES).toFixed(1)}, move=${(totMove / GAMES).toFixed(1)}, diplo=${(totDiplo / GAMES).toFixed(1)}, pass=${(totPass / GAMES).toFixed(1)}`);
console.log(`Avg KC flips : ${(totKC / GAMES).toFixed(2)} | Follow-up raids: ${(totFollow / GAMES).toFixed(2)}/game`);
