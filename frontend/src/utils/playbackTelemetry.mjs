const events = new Set([
  'playback_requested',
  'authorization_completed',
  'credentials_received',
  'player_initializing',
  'sdk_ready',
  'playback_started',
  'startup_timeout',
  'playback_failed',
  'retry_requested',
  'retry_completed',
  'playback_recovered',
  'playback_ended',
]);

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const recentEvents = [];

export function readPlaybackDiagnostics() {
  return recentEvents.map((event) => ({ ...event }));
}

export function clearPlaybackDiagnostics() {
  recentEvents.length = 0;
}

function retainDiagnostic(event) {
  recentEvents.push(Object.freeze(event));
  if (recentEvents.length > 64) {
    recentEvents.shift();
  }
}

export function createPlaybackTelemetry(
  attemptId,
  emit = retainDiagnostic,
  clock = Date.now,
) {
  const normalizedId = typeof attemptId === 'string' ? attemptId.trim() : '';
  const valid = UUID_PATTERN.test(normalizedId);
  const seen = new Set();
  const started = clock();
  let cancelled = false;

  return {
    record(event, retryCount = 0) {
      if (!valid || cancelled || !events.has(event) || seen.has(event)) {
        return false;
      }
      seen.add(event);
      const boundedRetryCount = Math.max(
        0,
        Math.min(3, Math.trunc(Number(retryCount) || 0)),
      );
      emit({
        attemptId: normalizedId,
        event,
        provider: 'vdocipher',
        elapsedMs: Math.max(0, clock() - started),
        retryCount: boundedRetryCount,
      });
      return true;
    },
    cancel() {
      cancelled = true;
    },
  };
}
