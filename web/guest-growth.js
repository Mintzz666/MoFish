import { catchUp, GROWTH } from './model.js';

// A save/edit timestamp is not a growth clock: decor edits and writeGuest()
// update savedAt before the next save. Keep one settlement anchor per guest
// session, and reset it only when an imported/restored guest aquarium replaces it.
export function createGuestGrowthClock(state) {
  let settledAt = state.savedAt;
  return {
    reset(next) { settledAt = next.savedAt; },
    settle(current, now = Date.now()) {
      const elapsed = Math.min(GROWTH.offlineCapHours, Math.max(0, (now - settledAt) / 3600000));
      for (const fish of current.fish) {
        // A fish added during this session must not inherit time before its birth.
        catchUp({ savedAt: Math.max(settledAt, fish.born), fish: [fish] }, now);
      }
      settledAt = now;
      current.savedAt = now;
      return elapsed;
    }
  };
}
