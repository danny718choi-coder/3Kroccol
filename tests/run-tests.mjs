import assert from 'node:assert/strict';
import {
  ALL_PROVINCE_IDS,
  VALID_PROVINCE_ID_SET,
  PROVINCE_BOUNDS,
  FORBIDDEN_RECTS,
  troopConfig
} from '../js/data.js';
import {
  rectsOverlap,
  getLayoutConstants,
  sortTroopIds,
  computeRegionLayout
} from '../js/layout.js';
import { validateGameState, sanitizeTroopLocation } from '../js/state.js';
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
              rectsOverlap(p.x, p.y, TS, TS, q.x, q.y, TS, TS),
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

if (!process.exitCode) {
  console.log(`\nAll ${passed} tests passed.`);
}
