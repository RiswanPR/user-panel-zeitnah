/**
 * Pure playback lifecycle, retry guard, and media advancement helpers for Phase 2.1.
 * Shared by ClassView and behavioural tests so state-machine invariants are tested directly.
 */

export const PLAYBACK_STATES = Object.freeze({
  SELECTED: 'SELECTED',
  INITIALIZING: 'INITIALIZING',
  PLAYING: 'PLAYING',
  PAUSED: 'PAUSED',
  RETRYING: 'RETRYING',
  FAILED: 'FAILED',
  ENDED: 'ENDED',
});

export const MAX_RETRIES_PER_LESSON = 3;
export const RETRY_COOLDOWN_STEP_MS = 5000;
export const DEFAULT_MAX_ADVANCEMENT_STEP_SECONDS = 5;

/**
 * Verifies genuine forward media playback advancement while unpaused and not seeking.
 */
export function hasVerifiedTimeAdvancement({
  currentTime,
  lastObservedTime,
  paused = false,
  seeking = false,
  maxStepSeconds = DEFAULT_MAX_ADVANCEMENT_STEP_SECONDS,
}) {
  if (paused || seeking) return false;
  if (
    currentTime === null ||
    currentTime === undefined ||
    currentTime === '' ||
    lastObservedTime === null ||
    lastObservedTime === undefined ||
    lastObservedTime === ''
  ) {
    return false;
  }
  const current = Number(currentTime);
  const previous = Number(lastObservedTime);
  if (!Number.isFinite(current) || !Number.isFinite(previous)) return false;
  const delta = current - previous;
  return delta > 0 && delta <= maxStepSeconds;
}

export function createRetryGuardState(lesson = null) {
  return {
    lesson: lesson ? String(lesson) : null,
    count: 0,
    pending: false,
    nextAt: 0,
  };
}

export function getRetryUiSnapshot(guard, activeClassId, now = Date.now()) {
  const activeId = activeClassId ? String(activeClassId) : null;
  if (!guard || !activeId || guard.lesson !== activeId) {
    return {
      pending: false,
      remaining: MAX_RETRIES_PER_LESSON,
      seconds: 0,
      exhausted: false,
    };
  }
  const remaining = Math.max(0, MAX_RETRIES_PER_LESSON - guard.count);
  return {
    pending: Boolean(guard.pending),
    remaining,
    seconds: Math.max(0, Math.ceil((guard.nextAt - now) / 1000)),
    exhausted: remaining === 0,
  };
}

export function canAttemptRetry(guard, activeClassId, now = Date.now()) {
  if (!activeClassId) return false;
  const activeId = String(activeClassId);
  if (!guard || guard.lesson !== activeId) return true;
  if (guard.pending || guard.count >= MAX_RETRIES_PER_LESSON || now < guard.nextAt) {
    return false;
  }
  return true;
}

export function beginRetryAttempt(guard, activeClassId, now = Date.now()) {
  if (!activeClassId) {
    return { started: false, attemptNumber: 0, cooldownMs: 0, guard };
  }
  const activeId = String(activeClassId);
  let targetGuard = guard;
  if (!targetGuard || targetGuard.lesson !== activeId) {
    targetGuard = createRetryGuardState(activeId);
  }
  if (!canAttemptRetry(targetGuard, activeId, now)) {
    return {
      started: false,
      attemptNumber: targetGuard.count,
      cooldownMs: 0,
      guard: targetGuard,
      ui: getRetryUiSnapshot(targetGuard, activeId, now),
    };
  }
  targetGuard.pending = true;
  targetGuard.count += 1;
  const cooldownMs = RETRY_COOLDOWN_STEP_MS * targetGuard.count;
  targetGuard.nextAt = now + cooldownMs;
  return {
    started: true,
    attemptNumber: targetGuard.count,
    cooldownMs,
    guard: targetGuard,
    ui: {
      pending: true,
      remaining: Math.max(0, MAX_RETRIES_PER_LESSON - targetGuard.count),
      seconds: Math.ceil(cooldownMs / 1000),
      exhausted: targetGuard.count >= MAX_RETRIES_PER_LESSON,
    },
  };
}

export function finishRetryAttempt(guard, activeClassId, attemptNumber) {
  if (!guard) return;
  const activeId = activeClassId ? String(activeClassId) : null;
  if (activeId && guard.lesson !== activeId) return;
  if (typeof attemptNumber === 'number' && guard.count !== attemptNumber) return;
  guard.pending = false;
}
