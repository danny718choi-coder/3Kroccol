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

if (!process.exitCode) {
  console.log(`\nAll ${passed} tests passed.`);
}
