/**
 * Centralized timer registry so resets, state loads, disconnects, and rapid
 * consecutive troop moves cleanly cancel stale callbacks instead of letting
 * old setTimeout/setInterval handlers clobber newer UI state.
 */

const _timers = new Map();

export function setManagedTimeout(key, fn, delayMs) {
  clearManagedTimer(key);
  const id = setTimeout(() => {
    _timers.delete(key);
    fn();
  }, delayMs);
  _timers.set(key, { type: 'timeout', id });
  return id;
}

export function setManagedInterval(key, fn, intervalMs) {
  clearManagedTimer(key);
  const id = setInterval(fn, intervalMs);
  _timers.set(key, { type: 'interval', id });
  return id;
}

export function clearManagedTimer(key) {
  const entry = _timers.get(key);
  if (!entry) return false;
  if (entry.type === 'timeout') {
    clearTimeout(entry.id);
  } else {
    clearInterval(entry.id);
  }
  _timers.delete(key);
  return true;
}

export function clearTimerPrefix(prefix) {
  let cleared = 0;
  for (const key of Array.from(_timers.keys())) {
    if (key.startsWith(prefix)) {
      clearManagedTimer(key);
      cleared++;
    }
  }
  return cleared;
}

export function clearAllManagedTimers() {
  for (const key of Array.from(_timers.keys())) {
    clearManagedTimer(key);
  }
}

export function activeTimerCount() {
  return _timers.size;
}
