import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PLAYBACK_STATES,
  hasVerifiedTimeAdvancement,
  createRetryGuardState,
  beginRetryAttempt,
  finishRetryAttempt,
  getRetryUiSnapshot,
} from './playbackLifecycle.mjs';
import { createPlaybackTelemetry } from './playbackTelemetry.mjs';
import {
  createProgressSnapshot,
  sanitizeProgressPayload,
  buildClassLoadError,
  formatVdoPlayerError,
} from './courseUi.js';
import { calculatePlaybackProgress } from './playerUnits.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_ROOT = path.resolve(__dirname, '..');

describe('Phase 2.2 — Playback Lifecycle, Security, Progress Integrity & Telemetry Acceptance', () => {
  it('1. Autoplay restriction (loadedmetadata without play/advancement) is never classified as a provider failure', () => {
    const classView = fs.readFileSync(path.join(SRC_ROOT, 'pages/courses/ClassView.jsx'), 'utf8');
    // Watchdog clears on loadedmetadata; advancementTimer is only armed inside onPlay
    assert.match(classView, /const onLoadedMetadata\s*=\s*\(\)\s*=>\s*\{\s*clearWatchdog\(\);/);
    const playIdx = classView.indexOf('const onPlay = () =>');
    const pauseIdx = classView.indexOf('const onPause = () =>');
    assert.ok(playIdx > -1 && pauseIdx > playIdx);
    assert.ok(classView.slice(playIdx, pauseIdx).includes('advancementTimer = window.setTimeout'));
    // loadedmetadata never arms advancementTimer
    const metaIdx = classView.indexOf('const onLoadedMetadata = () =>');
    assert.ok(!classView.slice(metaIdx, playIdx).includes('advancementTimer = window.setTimeout'));
  });

  it('2. Forward and backward seeking does not count skipped time as watched advancement or corrupt progress', () => {
    // Forward seek while seeking=true rejected
    assert.equal(
      hasVerifiedTimeAdvancement({ currentTime: 300, lastObservedTime: 10, paused: false, seeking: true }),
      false,
    );
    // Large jump even without seeking flag rejected
    assert.equal(
      hasVerifiedTimeAdvancement({ currentTime: 300, lastObservedTime: 10, paused: false, seeking: false }),
      false,
    );
    // Backward seek rejected
    assert.equal(
      hasVerifiedTimeAdvancement({ currentTime: 5, lastObservedTime: 60, paused: false, seeking: false }),
      false,
    );
    // S3 progress calculator filters seek jumps from covered/watched deltas
    const now = 1_700_000_000_000;
    const s3Metrics = calculatePlaybackProgress({
      currentTime: 300,
      previousCurrentTime: 10,
      durationSeconds: 600,
      sessionElapsed: 10,
      lastTickTime: now - 1000,
      now,
      maxCoveredSeconds: 10,
    });
    assert.equal(s3Metrics.isSeekJump, true);
    assert.equal(s3Metrics.maxCoveredSeconds, 10, 'Seek jump must not inflate covered seconds');
    assert.equal(s3Metrics.isLegitimateCompletion, false);
  });

  it('3. Failed initialization preserves existing saved progress snapshot without zeroing it', () => {
    const savedSnapshot = createProgressSnapshot({
      classId: 'lesson-1',
      completed: false,
      currentTimeSeconds: 185,
      durationSeconds: 600,
      totalCoveredSeconds: 185,
      totalPlayedSeconds: 185,
    });
    const { body } = sanitizeProgressPayload(savedSnapshot, 'lesson-1');
    assert.equal(body.currentTimeSeconds, 185);
    assert.equal(body.totalCoveredSeconds, 185);
    assert.equal(body.completed, false);
  });

  it('4. Cross-origin iframe failure uses LMS-owned safe wording (never raw provider HTTP 504 guess)', () => {
    const classView = fs.readFileSync(path.join(SRC_ROOT, 'pages/courses/ClassView.jsx'), 'utf8');
    assert.doesNotMatch(classView, /HTTP 504|504 Gateway/i);
    const formatted = formatVdoPlayerError({
      code: 'PLAYER_UNAVAILABLE',
      message: 'The secure video player is temporarily unavailable.',
    });
    assert.doesNotMatch(formatted.message, /504|otp|playbackInfo|secret/i);
  });

  it('5. Device restriction 403 surfaces non-takeover recovery state with distinct title', () => {
    const err = buildClassLoadError({
      response: {
        status: 403,
        data: { message: 'Another device is currently watching this course.' },
      },
    });
    assert.equal(err.isAccessDenied, true);
    assert.match(err.message, /device/i);
    const classView = fs.readFileSync(path.join(SRC_ROOT, 'pages/courses/ClassView.jsx'), 'utf8');
    assert.match(classView, /Playback Active on Another Device/);
  });

  it('6. Complete 12-event telemetry lifecycle sequence preserves privacy and deduplication', () => {
    const events = [];
    let t = 100;
    const telemetry = createPlaybackTelemetry(
      'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      (ev) => events.push(ev),
      () => t,
    );
    const ordered = [
      'playback_requested',
      'authorization_completed',
      'credentials_received',
      'player_initializing',
      'sdk_ready',
      'startup_timeout',
      'playback_failed',
      'retry_requested',
      'retry_completed',
      'playback_started',
      'playback_recovered',
      'playback_ended',
    ];
    for (const ev of ordered) {
      t += 10;
      assert.equal(telemetry.record(ev, 1), true);
    }
    assert.equal(events.length, 12);
    assert.deepEqual(events.map((e) => e.event), ordered);
    assert.equal(JSON.stringify(events).includes('otp'), false);
    assert.equal(JSON.stringify(events).includes('email'), false);
  });

  it('7. Rapid double-click on retry never dispatches duplicate retry attempts', () => {
    let guard = createRetryGuardState('lesson-rapid');
    const first = beginRetryAttempt(guard, 'lesson-rapid', 5000);
    guard = first.guard;
    const second = beginRetryAttempt(guard, 'lesson-rapid', 5010);
    assert.equal(first.started, true);
    assert.equal(second.started, false);
    assert.equal(guard.count, 1);
    finishRetryAttempt(guard, 'lesson-rapid', 1);
    assert.equal(getRetryUiSnapshot(guard, 'lesson-rapid', 5020).pending, false);
    assert.equal(getRetryUiSnapshot(guard, 'lesson-rapid', 5020).seconds, 5);
  });

  it('8. Playback state enum matches canonical state machine without competing state machines', () => {
    assert.deepEqual(Object.keys(PLAYBACK_STATES), [
      'SELECTED',
      'INITIALIZING',
      'PLAYING',
      'PAUSED',
      'RETRYING',
      'FAILED',
      'ENDED',
    ]);
  });
});
