import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  ALL_PROVINCE_IDS,
  VALID_PROVINCE_ID_SET,
  PROVINCE_BOUNDS,
  FORBIDDEN_RECTS,
  troopConfig,
  FACTION_DICE_MAP
} from '../js/data.js';
import {
  rectsOverlap,
  getLayoutConstants,
  sortTroopIds,
  computeRegionLayout
} from '../js/layout.js';
import { validateGameState, sanitizeTroopLocation } from '../js/state.js';
import { simulateBattleEV, evaluateBoardState, searchBestAction, computeCaoVP, buildStrategicPlan, generateLegalActions, computeBattleRiskAdjustment
} from '../js/ai.js';
import { sortBattleTroops, computeNextStrikeTurn, getHighestHpTargets } from '../js/battle.js';
import {
  setManagedTimeout,
  clearManagedTimer,
  clearTimerPrefix,
  clearAllManagedTimers,
  activeTimerCount
} from '../js/timers.js';

let passed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`PASS: ${name}`);
    passed++;
  } catch (err) {
    console.error(`FAIL: ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

const sampleIds = ['zhangfei', 'caocao', 'guanyu', 'xiahoudun', 'liubei_troop'];

test('sortTroopIds is deterministic regardless of input order', () => {
  const a = sortTroopIds(sampleIds, troopConfig);
  const b = sortTroopIds([...sampleIds].reverse(), troopConfig);
  const c = sortTroopIds(['guanyu', 'xiahoudun', 'zhangfei', 'liubei_troop', 'caocao'], troopConfig);
  assert.deepEqual(a, b);
  assert.deepEqual(b, c);
});

test('computeRegionLayout returns identical positions regardless of move history', () => {
  for (const pid of ALL_PROVINCE_IDS) {
    const b = PROVINCE_BOUNDS[pid];
    const forbidden = FORBIDDEN_RECTS[pid] || [];
    const r1 = computeRegionLayout({ width: b.width, height: b.height, troopIds: sampleIds.slice(0, 3), troopConfig, forbidden });
    const r2 = computeRegionLayout({ width: b.width, height: b.height, troopIds: [...sampleIds.slice(0, 3)].reverse(), troopConfig, forbidden });
    assert.deepEqual(r1.positions, r2.positions, `Mismatch in ${pid}`);
  }
});

test('computeRegionLayout keeps troops within left/top edges and avoids body-body overlap', () => {
  const scales = [1.0, 0.9, 0.85, 0.7];
  for (const s of scales) {
    const constants = getLayoutConstants(s);
    const { TS, MARGIN } = constants;
    for (const pid of ALL_PROVINCE_IDS) {
      const b = PROVINCE_BOUNDS[pid];
      const forbidden = FORBIDDEN_RECTS[pid] || [];
      for (let count = 1; count <= 4; count++) {
        const ids = Object.keys(troopConfig).slice(0, count);
        const res = computeRegionLayout({
          width: b.width,
          height: b.height,
          troopIds: ids,
          troopConfig,
          forbidden,
          constants
        });
        assert.equal(res.positions.length, count);
        for (let i = 0; i < res.positions.length; i++) {
          const p = res.positions[i];
          assert.ok(p.x >= MARGIN, `${pid} count=${count} scale=${s}: left edge violated (x=${p.x})`);
          assert.ok(p.y >= MARGIN, `${pid} count=${count} scale=${s}: top edge violated (y=${p.y})`);
          assert.ok(Number.isFinite(p.offX) && Number.isFinite(p.offY), `${pid}: NaN offset`);
          for (let j = i + 1; j < res.positions.length; j++) {
            const q = res.positions[j];
            assert.equal(
              rectsOverlap(p.x, p.y, p.w || TS, p.h || TS, q.x, q.y, q.w || TS, q.h || TS),
              false,
              `${pid} count=${count} scale=${s}: troop body overlap between ${p.id} and ${q.id}`
            );
          }
        }
      }
    }
  }
});

test('computeRegionLayout handles empty province cleanly', () => {
  const res = computeRegionLayout({ width: 300, height: 400, troopIds: [], troopConfig });
  assert.deepEqual(res.positions, []);
});

test('validateGameState accepts valid snapshot and flags invalid ones', () => {
  const valid = {
    version: 1,
    stateIndex: 0,
    troopState: {
      caocao: { hp: 4, maxHp: 4, combat: 4, location: 'region-qiao' },
      xuhuang: { hp: 3, maxHp: 3, combat: 3, location: 'available' }
    }
  };
  assert.equal(validateGameState(valid, troopConfig, VALID_PROVINCE_ID_SET).ok, true);

  const badLoc = {
    troopState: {
      caocao: { hp: 4, maxHp: 4, combat: 4, location: 'region-nonexistent' }
    }
  };
  assert.equal(validateGameState(badLoc, troopConfig, VALID_PROVINCE_ID_SET).ok, false);
  assert.equal(sanitizeTroopLocation('region-nonexistent', 'available', VALID_PROVINCE_ID_SET), 'available');
});

test('timers registry cancels stale timers by key and prefix', () => {
  clearAllManagedTimers();
  let fired = 0;
  setManagedTimeout('troop-anim-caocao', () => { fired++; }, 5000);
  setManagedTimeout('troop-anim-guanyu', () => { fired++; }, 5000);
  setManagedTimeout('ui-toast', () => { fired++; }, 5000);
  assert.equal(activeTimerCount(), 3);
  assert.equal(clearManagedTimer('ui-toast'), true);
  assert.equal(clearTimerPrefix('troop-anim-'), 2);
  assert.equal(activeTimerCount(), 0);
  assert.equal(fired, 0);
});

test('huangzhu stats are 4 HP and 2 combat', () => {
  assert.equal(troopConfig.huangzhu.maxHp, 4);
  assert.equal(troopConfig.huangzhu.combat, 2);
});


test('5 troops in 譙 (region-qiao 300x400) fit strictly inside bounds with zero overlap', () => {
  const b = PROVINCE_BOUNDS['region-qiao'];
  const ids = ['caocao', 'caohong', 'dianwei', 'xiahoudun', 'yujin'];
  const res = computeRegionLayout({
    width: b.width,
    height: b.height,
    troopIds: ids,
    troopConfig,
    forbidden: FORBIDDEN_RECTS['region-qiao'] || []
  });
  assert.equal(res.positions.length, 5);
  for (let i = 0; i < res.positions.length; i++) {
    const p = res.positions[i];
    const w = p.w || 110;
    const h = p.h || 110;
    assert.ok(p.x >= 0, `left overflow: x=${p.x}`);
    assert.ok(p.y >= 0, `top overflow: y=${p.y}`);
    assert.ok(p.x + w <= b.width, `right overflow in 譙: ${p.id} x+w=${p.x + w} > ${b.width}`);
    assert.ok(p.y + h <= b.height, `bottom overflow in 譙: ${p.id} y+h=${p.y + h} > ${b.height}`);
    for (let j = i + 1; j < res.positions.length; j++) {
      const q = res.positions[j];
      assert.equal(rectsOverlap(p.x, p.y, w, h, q.x, q.y, q.w || 110, q.h || 110), false);
    }
  }
});

test('sortBattleTroops orders Cavalry first, then Infantry by combat*hp descending', () => {
  const st = {
    caocao: { hp: 4, maxHp: 4, combat: 4 },   // inf: 16
    xiahoudun: { hp: 4, maxHp: 4, combat: 2 },// inf: 8
    lvbu_troop: { hp: 2, maxHp: 2, combat: 4 }, // cav: 8
    zhangliao: { hp: 1, maxHp: 1, combat: 5 }   // cav: 5
  };
  const sorted = sortBattleTroops(['xiahoudun', 'zhangliao', 'caocao', 'lvbu_troop'], troopConfig, st);
  assert.deepEqual(sorted, ['lvbu_troop', 'zhangliao', 'caocao', 'xiahoudun']);
});

test('computeNextStrikeTurn follows Rule 10.2.3.1 (def cav -> atk cav -> def inf -> atk inf)', () => {
  const st = {
    caocao: { hp: 4, maxHp: 4, combat: 4 },       // atk inf
    xiahouyuan: { hp: 2, maxHp: 2, combat: 3 },   // atk cav
    lvbu_troop: { hp: 2, maxHp: 2, combat: 4 },   // def cav
    gaoshun: { hp: 1, maxHp: 1, combat: 5 }       // def inf
  };
  const b = {
    attackerIds: ['caocao', 'xiahouyuan'],
    defenderIds: ['lvbu_troop', 'gaoshun'],
    acted: new Set(),
    lastRoleInPhase: { cavalry: null, infantry: null }
  };
  const t1 = computeNextStrikeTurn(b, troopConfig, st);
  assert.equal(t1.phase, 'cavalry');
  assert.equal(t1.role, 'defender');
  assert.deepEqual(t1.eligible, ['lvbu_troop']);

  b.acted.add('lvbu_troop');
  b.lastRoleInPhase.cavalry = 'defender';
  const t2 = computeNextStrikeTurn(b, troopConfig, st);
  assert.equal(t2.phase, 'cavalry');
  assert.equal(t2.role, 'attacker');
  assert.deepEqual(t2.eligible, ['xiahouyuan']);

  b.acted.add('xiahouyuan');
  b.lastRoleInPhase.cavalry = 'attacker';
  const t3 = computeNextStrikeTurn(b, troopConfig, st);
  assert.equal(t3.phase, 'infantry');
  assert.equal(t3.role, 'defender');
  assert.deepEqual(t3.eligible, ['gaoshun']);

  b.acted.add('gaoshun');
  b.lastRoleInPhase.infantry = 'defender';
  const t4 = computeNextStrikeTurn(b, troopConfig, st);
  assert.equal(t4.phase, 'infantry');
  assert.equal(t4.role, 'attacker');
  assert.deepEqual(t4.eligible, ['caocao']);
});

test('getHighestHpTargets enforces Rule 10.2.3.2 mandatory highest-HP allocation', () => {
  const st = {
    caocao: { hp: 3, maxHp: 4 },
    xiahoudun: { hp: 3, maxHp: 4 },
    dianwei: { hp: 1, maxHp: 1 }
  };
  assert.deepEqual(getHighestHpTargets(['caocao', 'xiahoudun', 'dianwei'], st), ['caocao', 'xiahoudun']);
});

test('9 troops in 譙 (region-qiao 300x400) fit strictly inside bounds with zero overlap', () => {
  const b = PROVINCE_BOUNDS['region-qiao'];
  const ids = Object.keys(troopConfig).slice(0, 9);
  const res = computeRegionLayout({
    width: b.width,
    height: b.height,
    troopIds: ids,
    troopConfig,
    forbidden: FORBIDDEN_RECTS['region-qiao'] || []
  });
  assert.equal(res.positions.length, 9);
  for (let i = 0; i < res.positions.length; i++) {
    const p = res.positions[i];
    const w = p.w || 110;
    const h = p.h || 110;
    assert.ok(p.x >= 0 && p.y >= 0, `left/top overflow: ${p.id}`);
    assert.ok(p.x + w <= b.width, `right overflow: ${p.id} x+w=${p.x + w} > ${b.width}`);
    assert.ok(p.y + h <= b.height, `bottom overflow: ${p.id} y+h=${p.y + h} > ${b.height}`);
    for (let j = i + 1; j < res.positions.length; j++) {
      const q = res.positions[j];
      assert.equal(rectsOverlap(p.x, p.y, w, h, q.x, q.y, q.w || 110, q.h || 110), false);
    }
  }
});

test('faction dice numbers: zhangxiu=3 and zhangyang=4 in data and HTML', () => {
  assert.equal(FACTION_DICE_MAP.zhangxiu, 3);
  assert.equal(FACTION_DICE_MAP.zhangyang, 4);
  const html = fs.readFileSync(new URL('../index.module.html', import.meta.url), 'utf8');
  const xiLine = html.split('\n').find((l) => l.includes('piece-zhangxiu'));
  const yaLine = html.split('\n').find((l) => l.includes('piece-zhangyang'));
  assert.ok(xiLine && xiLine.includes('data-dice="3"') && !xiLine.includes('data-dice="4"'), 'piece-zhangxiu must use data-dice="3"');
  assert.ok(yaLine && yaLine.includes('data-dice="4"') && !yaLine.includes('data-dice="3"'), 'piece-zhangyang must use data-dice="4"');
});

test('AI simulateBattleEV favors overwhelming Cao Cao force over weak defender', () => {
  const st = {
    caocao: { hp: 4, maxHp: 4, combat: 4 },
    xiahoudun: { hp: 4, maxHp: 4, combat: 2 },
    dianwei: { hp: 1, maxHp: 1, combat: 5 },
    zhangyang_troop: { hp: 1, maxHp: 4, combat: 2 }
  };
  const ev = simulateBattleEV(['caocao', 'xiahoudun', 'dianwei'], ['zhangyang_troop'], troopConfig, st, 200);
  assert.ok(ev.atkWinRate > 0.9, `expected atkWinRate > 0.9, got ${ev.atkWinRate}`);
  assert.ok(ev.evScore > 0, `expected positive evScore, got ${ev.evScore}`);
});

test('AI evaluateBoardState rewards VP >= 7 threshold (先手) over VP = 6 (抗曹風險)', () => {
  const base = {
    round: 3,
    caoTurn: true,
    troopState: {
      caocao: { location: 'region-chenliu', hp: 4, maxHp: 4, combat: 4 },
      caoren: { location: 'region-huainan', hp: 4, maxHp: 4, combat: 3 },
      caohong: { location: 'region-xiapi', hp: 3, maxHp: 3, combat: 2 }
    },
    diplo: {
      liubei: { col: 'zhongli', flipped: false },
      liubiao: { col: 'zhongli', flipped: false },
      zhangxiu: { col: 'zhongli', flipped: false },
      zhangyang: { col: 'zhongli', flipped: false },
      yuanshu: { col: 'fancao', flipped: true },
      lvbu: { col: 'fancao', flipped: true }
    },
    fallen: new Set(),
    strategists: { caocao: 2 },
    emperorReady: true
  };
  assert.equal(computeCaoVP(base), 6);
  const s6 = evaluateBoardState(base);
  const with7 = {
    ...base,
    troopState: {
      ...base.troopState,
      xiahoudun: { location: 'region-yingchuan', hp: 2, maxHp: 4, combat: 2 }
    }
  };
  assert.equal(computeCaoVP(with7), 8);
  const s8 = evaluateBoardState(with7);
  assert.ok(s8 > s6 + 40, `expected VP 8 (${s8}) to strongly beat VP 6 (${s6})`);
});

test('AI searchBestAction returns a legal multi-ply lookahead decision with reasoning', () => {
  const st = {
    round: 2,
    caoTurn: true,
    troopState: {
      caocao: { location: 'region-qiao', hp: 4, maxHp: 4, combat: 4 },
      xiahoudun: { location: 'region-qiao', hp: 4, maxHp: 4, combat: 2 },
      jiling: { location: 'region-huainan', hp: 2, maxHp: 4, combat: 2 },
      yuanshu_troop: { location: 'region-huainan', hp: 2, maxHp: 4, combat: 2 }
    },
    diplo: {
      liubei: { col: 'zhongli', flipped: false },
      liubiao: { col: 'zhongli', flipped: false },
      zhangxiu: { col: 'zhongli', flipped: false },
      zhangyang: { col: 'zhongli', flipped: false },
      yuanshu: { col: 'fancao', flipped: true },
      lvbu: { col: 'fancao', flipped: true }
    },
    fallen: new Set(),
    strategists: { caocao: 2 },
    emperorReady: true
  };
  const res = searchBestAction(st, 'cao', { maxDepth: 2, beamWidth: 6, timeBudgetMs: 800 });
  assert.ok(res.bestAction && res.bestAction.type !== 'pass', 'AI should pick a proactive move');
  assert.ok(res.depthReached >= 1, 'AI should complete at least depth 1');
  assert.ok(typeof res.reasoning === 'string' && res.reasoning.includes('推演'), 'AI should return Chinese reasoning');
});

test('AI simulateBattleEV models Rule 11 strategist rerolls (weakens 2-combat attacker)', () => {
  const st = {
    jiling: { hp: 4, maxHp: 4, combat: 2 },
    caoren: { hp: 4, maxHp: 4, combat: 3 }
  };
  const noStrat = simulateBattleEV(['jiling'], ['caoren'], troopConfig, st, 400, { atkStrats: 0, defStrats: 0 });
  const withDefStrat = simulateBattleEV(['jiling'], ['caoren'], troopConfig, st, 400, { atkStrats: 0, defStrats: 3 });
  assert.ok(withDefStrat.expectedDefHpLost < noStrat.expectedDefHpLost,
    `defender strategists should reduce expected damage taken (${withDefStrat.expectedDefHpLost} vs ${noStrat.expectedDefHpLost})`);
});

test('AI simulateBattleEV tracks attrition/cripple metrics for pinning raids (呂布+高順 vs 曹仁)', () => {
  const st = {
    lvbu_troop: { hp: 2, maxHp: 2, combat: 4 },
    gaoshun: { hp: 1, maxHp: 1, combat: 5 },
    caoren: { hp: 4, maxHp: 4, combat: 3 }
  };
  const ev = simulateBattleEV(['lvbu_troop', 'gaoshun'], ['caoren'], troopConfig, st, 300, { atkStrats: 0, defStrats: 0 });
  assert.ok(typeof ev.probDefDmg2Plus === 'number' && ev.probDefDmg2Plus > 0.35,
    `expected meaningful >=2 dmg disruption rate, got ${ev.probDefDmg2Plus}`);
});


test('AI evaluateBoardState rewards pinning crippled enemy in 反曹 slot over Rule 5.1 elimination', () => {
  const baseDiplo = {
    liubei: { col: 'zhongli', flipped: false },
    liubiao: { col: 'zhongli', flipped: false },
    zhangxiu: { col: 'zhongli', flipped: false },
    zhangyang: { col: 'fancao', flipped: true },
    yuanshu: { col: 'fancao', flipped: true },
    lvbu: { col: 'fancao', flipped: true }
  };
  const pinnedState = {
    round: 2,
    caoTurn: true,
    troopState: {
      caocao: { location: 'region-qiao', hp: 4, maxHp: 4, combat: 4 },
      zhangyang_troop: { location: 'region-henei', hp: 1, maxHp: 4, combat: 2 }
    },
    diplo: baseDiplo,
    fallen: new Set(),
    strategists: { caocao: 2 },
    emperorReady: true
  };
  const elimState = {
    ...pinnedState,
    troopState: {
      caocao: { location: 'region-qiao', hp: 4, maxHp: 4, combat: 4 }
    },
    diplo: {
      ...baseDiplo,
      zhangyang: { col: 'eliminated', flipped: true }
    },
    fallen: new Set(['zhangyang'])
  };
  const sPinned = evaluateBoardState(pinnedState);
  const sElim = evaluateBoardState(elimState);
  assert.ok(sPinned > sElim, `pinning crippled zhangyang (${sPinned}) should score higher for Cao than triggering Rule 5.1 elimination (${sElim})`);
});

test('AI evaluateBoardState penalizes leaving 2-VP province exposed to adjacent enemy stack', () => {
  const guarded = {
    round: 2,
    caoTurn: true,
    troopState: {
      caocao: { location: 'region-chenliu', hp: 4, maxHp: 4, combat: 4 },
      xiahoudun: { location: 'region-chenliu', hp: 4, maxHp: 4, combat: 2 },
      lvbu_troop: { location: 'region-qiao', hp: 4, maxHp: 4, combat: 4 },
      gaoshun: { location: 'region-qiao', hp: 4, maxHp: 4, combat: 5 }
    },
    diplo: {
      liubei: { col: 'zhongli', flipped: false },
      liubiao: { col: 'zhongli', flipped: false },
      zhangxiu: { col: 'zhongli', flipped: false },
      zhangyang: { col: 'zhongli', flipped: false },
      yuanshu: { col: 'fancao', flipped: true },
      lvbu: { col: 'fancao', flipped: true }
    },
    fallen: new Set(),
    strategists: { caocao: 2 },
    emperorReady: true
  };
  const exposed = {
    ...guarded,
    troopState: {
      ...guarded.troopState,
      caocao: { location: 'region-chenliu', hp: 1, maxHp: 4, combat: 4 },
      xiahoudun: { location: 'region-chenliu', hp: 1, maxHp: 4, combat: 2 }
    }
  };
  const sGuarded = evaluateBoardState(guarded);
  const sExposed = evaluateBoardState(exposed);
  assert.ok(sGuarded - sExposed > 30, `guarded 陳留 (${sGuarded}) should strongly outscore exposed 陳留 (${sExposed})`);
});

test('AI buildStrategicPlan generates a 3-round plan for both Cao Cao and Anti-Cao', () => {
  const st = {
    round: 2,
    caoTurn: true,
    troopState: {
      caocao: { location: 'region-qiao', hp: 4, maxHp: 4, combat: 4 },
      xiahoudun: { location: 'region-qiao', hp: 4, maxHp: 4, combat: 2 },
      jiling: { location: 'region-huainan', hp: 2, maxHp: 4, combat: 2 },
      lvbu_troop: { location: 'region-xiapi', hp: 4, maxHp: 4, combat: 4 }
    },
    diplo: {
      liubei: { col: 'zhongli', flipped: false },
      liubiao: { col: 'zhongli', flipped: false },
      zhangxiu: { col: 'zhongli', flipped: false },
      zhangyang: { col: 'fancao', flipped: true },
      yuanshu: { col: 'fancao', flipped: true },
      lvbu: { col: 'fancao', flipped: true }
    },
    fallen: new Set(),
    strategists: { caocao: 2, lvbu: 1 },
    emperorReady: true
  };
  const caoPlan = buildStrategicPlan(st, 'cao');
  assert.equal(caoPlan.thisRound.length, 3);
  assert.equal(caoPlan.rounds.length, 3);
  assert.ok(caoPlan.thisRound.every(t => t.myAction && t.enemyCounter), 'Each turn should have myAction and enemyCounter');
  assert.ok(caoPlan.nextRound && caoPlan.nextRound.round === 3 && caoPlan.nextRound.suggestedOpening, 'Should include nextRound brief lookahead');
  assert.ok(caoPlan.summary.includes('三動推演') && caoPlan.summary.includes('下回合'), `Cao summary format check failed: ${caoPlan.summary}`);
  const antiPlan = buildStrategicPlan(st, 'anti');
  assert.equal(antiPlan.thisRound.length, 3);
  assert.ok(antiPlan.nextRound && antiPlan.nextRound.firstSide, 'Anti plan should project next-round turn order');
  assert.ok(antiPlan.summary.includes('反曹方') && antiPlan.summary.includes('防敵：'), `Anti summary format check failed: ${antiPlan.summary}`);
});


test('AI evaluateBoardState strongly rewards healing wounded high-combat generals (1->2 HP)', () => {
  const base = {
    round: 2,
    caoTurn: true,
    troopState: {
      caocao: { location: 'region-qiao', hp: 1, maxHp: 4, combat: 4 },
      caoren: { location: 'region-chenliu', hp: 4, maxHp: 4, combat: 3 }
    },
    diplo: {
      liubei: { col: 'zhongli', flipped: false },
      liubiao: { col: 'zhongli', flipped: false },
      zhangxiu: { col: 'zhongli', flipped: false },
      zhangyang: { col: 'zhongli', flipped: false },
      yuanshu: { col: 'fancao', flipped: true },
      lvbu: { col: 'fancao', flipped: true }
    },
    fallen: new Set(),
    strategists: { caocao: 2 },
    emperorReady: true
  };
  const healed = {
    ...base,
    troopState: {
      ...base.troopState,
      caocao: { location: 'region-qiao', hp: 2, maxHp: 4, combat: 4 }
    }
  };
  const delta = evaluateBoardState(healed) - evaluateBoardState(base);
  assert.ok(delta >= 15, `expected healing wounded caocao 1->2 HP to gain >= 15 eval, got ${delta.toFixed(1)}`);
});


test('AI generateLegalActions enforces max 2 troops per move/attack (e.g. 劉備+關羽+張飛)', () => {
  const st = {
    round: 2,
    caoTurn: true,
    troopState: {
      liubei_troop: { location: 'region-pei', hp: 3, maxHp: 3, combat: 2 },
      guanyu: { location: 'region-pei', hp: 2, maxHp: 2, combat: 4 },
      zhangfei: { location: 'region-pei', hp: 1, maxHp: 1, combat: 5 },
      caocao: { location: 'region-qiao', hp: 4, maxHp: 4, combat: 4 }
    },
    diplo: {
      liubei: { col: 'fancao', flipped: true },
      liubiao: { col: 'zhongli', flipped: false },
      zhangxiu: { col: 'zhongli', flipped: false },
      zhangyang: { col: 'zhongli', flipped: false },
      yuanshu: { col: 'fancao', flipped: true },
      lvbu: { col: 'fancao', flipped: true }
    },
    fallen: new Set(),
    strategists: {},
    emperorReady: false
  };
  const acts = generateLegalActions(st, 'anti').filter(a => a.type === 'move' || a.type === 'attack');
  assert.ok(acts.length > 0, 'Expected at least one move/attack action');
  for (const a of acts) {
    assert.ok(a.troopIds.length <= 2, `Action ${a.label} moved ${a.troopIds.length} troops (> 2): ${a.troopIds.join(',')}`);
  }
});


test('AI blocks 2-step pass-through through neutral (zhongli) province (袁術 cannot cross neutral 劉備)', () => {
  const st = {
    round: 1,
    caoTurn: false,
    troopState: {
      yuanshu_troop: { location: 'region-huainan', hp: 4, maxHp: 4, combat: 2 },
      jiling: { location: 'region-huainan', hp: 4, maxHp: 4, combat: 2 },
      liubei_troop: { location: 'region-pei', hp: 3, maxHp: 3, combat: 2 },
      caocao: { location: 'region-qiao', hp: 4, maxHp: 4, combat: 4 },
      caohong: { location: 'region-jiyin', hp: 3, maxHp: 3, combat: 2 },
      dianwei: { location: 'region-jiyin', hp: 1, maxHp: 1, combat: 5 }
    },
    diplo: {
      liubei: { col: 'zhongli', flipped: false },
      liubiao: { col: 'zhongli', flipped: false },
      zhangxiu: { col: 'fancao', flipped: true },
      zhangyang: { col: 'zhongli', flipped: false },
      yuanshu: { col: 'fancao', flipped: true },
      lvbu: { col: 'fancao', flipped: true }
    },
    fallen: new Set(),
    strategists: {},
    emperorReady: true
  };
  const acts = generateLegalActions(st, 'anti');
  const illegal = acts.find(a => a.faction === 'yuanshu' && a.to === 'region-jiyin');
  assert.equal(illegal, undefined, 'yuanshu must NOT reach region-jiyin through neutral liubei in region-pei');
});


test('AI Anti-Cao skips attacking face-up 0-VP 聯曹 ally (張繡 in 南陽) when flippable via 拉攏', () => {
  const st = {
    round: 2,
    caoTurn: false,
    troopState: {
      zhangxiu_troop: { location: 'region-nanyang', hp: 2, maxHp: 4, combat: 3 },
      hucheer: { location: 'region-nanyang', hp: 1, maxHp: 1, combat: 4 },
      caimao: { location: 'region-xiangyang', hp: 4, maxHp: 4, combat: 2 },
      caocao: { location: 'region-qiao', hp: 4, maxHp: 4, combat: 4 },
      yujin: { location: 'region-chenliu', hp: 2, maxHp: 2, combat: 3 }
    },
    diplo: {
      zhangxiu: { col: 'liancao', flipped: false },
      liubiao: { col: 'fancao', flipped: true },
      liubei: { col: 'zhongli', flipped: false },
      yuanshu: { col: 'fancao', flipped: true },
      lvbu: { col: 'fancao', flipped: true },
      zhangyang: { col: 'fancao', flipped: true }
    },
    fallen: new Set(),
    strategists: {},
    emperorReady: true
  };
  const acts = generateLegalActions(st, 'anti');
  const badAtk = acts.find(a => a.type === 'attack' && a.to === 'region-nanyang');
  assert.equal(badAtk, undefined, 'Anti-Cao should NOT waste attacks on face-up 0-VP 聯曹 ally zhangxiu');
  const diploFlip = acts.find(a => a.type === 'diplo' && a.faction === 'zhangxiu' && a.to === 'zhongli');
  assert.ok(diploFlip, 'Anti-Cao should still have 拉攏 zhangxiu 至中立 available');
});

test('AI excludes neutral (zhongli) factions from Anti-Cao actions and power evaluation', () => {
  const baseDiplo = {
    liubei: { col: 'zhongli', flipped: false },
    liubiao: { col: 'fancao', flipped: true },
    zhangxiu: { col: 'zhongli', flipped: false },
    zhangyang: { col: 'zhongli', flipped: false },
    yuanshu: { col: 'fancao', flipped: true },
    lvbu: { col: 'fancao', flipped: true }
  };
  const st = {
    round: 1,
    caoTurn: false,
    troopState: {
      caohong: { location: 'region-jiyin', hp: 3, maxHp: 3, combat: 2 },
      dianwei: { location: 'region-jiyin', hp: 1, maxHp: 1, combat: 5 },
      liubei_troop: { location: 'region-pei', hp: 3, maxHp: 3, combat: 2 },
      guanyu: { location: 'region-pei', hp: 2, maxHp: 2, combat: 4 },
      lvbu_troop: { location: 'region-xiapi', hp: 2, maxHp: 2, combat: 4 },
      gaoshun: { location: 'region-xiapi', hp: 1, maxHp: 1, combat: 5 }
    },
    diplo: baseDiplo,
    fallen: new Set(),
    strategists: { liubei: 1, lvbu: 1 },
    emperorReady: true
  };
  const antiActs = generateLegalActions(st, 'anti');
  assert.equal(antiActs.find(a => a.faction === 'liubei' && (a.type === 'attack' || a.type === 'move' || a.type === 'heal' || a.type === 'deploy')), undefined,
    'neutral liubei must NOT attack, move, heal, or deploy on Anti-Cao turn');
  assert.ok(antiActs.find(a => a.faction === 'liubei' && a.type === 'diplo' && a.to === 'fancao'),
    'Anti-Cao should still be able to 拉攏 neutral liubei');
  const caoActs = generateLegalActions(st, 'cao');
  assert.equal(caoActs.find(a => a.type === 'attack' && a.to === 'region-pei'), undefined,
    'Cao Cao must NOT attack neutral region-pei');
  const stNoLiubei = {
    ...st,
    troopState: {
      caohong: st.troopState.caohong,
      dianwei: st.troopState.dianwei,
      lvbu_troop: st.troopState.lvbu_troop,
      gaoshun: st.troopState.gaoshun
    }
  };
  assert.equal(evaluateBoardState(st), evaluateBoardState(stNoLiubei),
    'neutral liubei troops must NOT affect evaluateBoardState() power score');
});

test('AI evaluateBoardState rewards softening defender only when a follow-up stack can reach it', () => {
  const diplo = {
    liubei: { col: 'fancao', flipped: true },
    liubiao: { col: 'fancao', flipped: true },
    zhangxiu: { col: 'zhongli', flipped: false },
    zhangyang: { col: 'zhongli', flipped: false },
    yuanshu: { col: 'zhongli', flipped: false },
    lvbu: { col: 'zhongli', flipped: false }
  };
  const withFollowUp = {
    round: 2,
    caoTurn: false,
    troopState: {
      caoren: { location: 'region-runan', hp: 2, maxHp: 4, combat: 3 },
      ganning: { location: 'region-anfeng', hp: 3, maxHp: 3, combat: 3 },
      huangzhu: { location: 'region-anfeng', hp: 4, maxHp: 4, combat: 2 }
    },
    diplo,
    fallen: new Set(),
    strategists: {},
    emperorReady: true
  };
  // Put liubiao in region-henei blocked by neutral zhangyang in region-yingchuan (and not adjacent to runan)
  const noFollowUp = {
    ...withFollowUp,
    troopState: {
      caoren: { location: 'region-runan', hp: 2, maxHp: 4, combat: 3 },
      ganning: { location: 'region-henei', hp: 3, maxHp: 3, combat: 3 },
      huangzhu: { location: 'region-henei', hp: 4, maxHp: 4, combat: 2 },
      zhangyang_troop: { location: 'region-yingchuan', hp: 4, maxHp: 4, combat: 2 },
      zhangxiu_troop: { location: 'region-chenliu', hp: 4, maxHp: 4, combat: 3 }
    }
  };
  // Lower score is better for Anti-Cao; withFollowUp should be better (lower) for Anti-Cao
  const sWith = evaluateBoardState(withFollowUp);
  const sWithout = evaluateBoardState(noFollowUp);
  assert.ok(sWith < sWithout, `softened caoren with follow-up in range (${sWith}) should score better for Anti-Cao than without (${sWithout})`);
});

test('AI computeBattleRiskAdjustment penalizes coin flips when leading and rewards comeback shots when trailing', () => {
  const coinFlip = { atkWinRate: 0.5, defWinRate: 0.5 };
  const safeWin = { atkWinRate: 0.95, defWinRate: 0.05 };
  const leadFlip = computeBattleRiskAdjustment(coinFlip, true, false);
  const leadSafe = computeBattleRiskAdjustment(safeWin, true, false);
  const trailFlip = computeBattleRiskAdjustment(coinFlip, false, true);
  assert.ok(leadFlip < leadSafe, `Expected leading coin-flip (${leadFlip}) < safe win (${leadSafe})`);
  assert.ok(trailFlip > 0, `Expected trailing coin-flip (${trailFlip}) > 0`);
});

if (!process.exitCode) {
  console.log(`\nAll ${passed} tests passed.`);
}
