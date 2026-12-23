/**
 * Shared snapshot schema validation used by Undo, autosave, JSON import/export,
 * and PeerJS multiplayer state sync.
 */

export const VALID_SPECIAL_LOCATIONS = new Set([
  'available',
  'external',
  'recovering',
  'eliminated'
]);

export function validateGameState(state, troopConfig, validProvinceIds = null) {
  const errors = [];
  if (!state || typeof state !== 'object' || Array.isArray(state)) {
    return { ok: false, errors: ['State must be a plain object.'] };
  }

  if (state.troopState !== undefined) {
    if (!state.troopState || typeof state.troopState !== 'object' || Array.isArray(state.troopState)) {
      errors.push('troopState must be an object.');
    } else {
      for (const [id, st] of Object.entries(state.troopState)) {
        if (!troopConfig || !troopConfig[id]) continue;
        if (!st || typeof st !== 'object') {
          errors.push(`troopState.${id} must be an object.`);
          continue;
        }
        const loc = st.location;
        if (typeof loc !== 'string') {
          errors.push(`troopState.${id}.location must be a string.`);
        } else if (!VALID_SPECIAL_LOCATIONS.has(loc) && validProvinceIds && !validProvinceIds.has(loc)) {
          errors.push(`troopState.${id}.location "${loc}" is not a known province.`);
        }
        if (typeof st.hp !== 'number' || !Number.isFinite(st.hp) || st.hp < 0) {
          errors.push(`troopState.${id}.hp must be a non-negative number.`);
        }
        if (typeof st.maxHp !== 'number' || !Number.isFinite(st.maxHp) || st.maxHp < 1) {
          errors.push(`troopState.${id}.maxHp must be a positive number.`);
        }
      }
    }
  }

  if (state.stateIndex !== undefined && (typeof state.stateIndex !== 'number' || !Number.isFinite(state.stateIndex))) {
    errors.push('stateIndex must be a finite number.');
  }

  if (state.version !== undefined && typeof state.version !== 'number') {
    errors.push('version must be a number.');
  }

  return { ok: errors.length === 0, errors };
}

export function sanitizeTroopLocation(location, fallbackLocation, validProvinceIds) {
  if (typeof location !== 'string') return fallbackLocation;
  if (VALID_SPECIAL_LOCATIONS.has(location)) return location;
  if (validProvinceIds && validProvinceIds.has(location)) return location;
  return fallbackLocation;
}
