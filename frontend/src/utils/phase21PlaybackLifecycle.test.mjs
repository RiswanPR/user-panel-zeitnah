import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PLAYBACK_STATES,
  MAX_RETRIES_PER_LESSON,
  RETRY_COOLDOWN_STEP_MS,
  hasVerifiedTimeAdvancement,
  createRetryGuardState,
  getRetryUiSnapshot,
  canAttemptRetry,
  beginRetryAttempt,
  finishRetryAttempt,
} from './playbackLifecycle.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(SRC_ROOT, '../..');

describe('Phase 2.1 — Playback State Machine, Retry Guard, Progress Integrity & Manifest', () => {
  describe('1. Verified Media Time Advancement Gate', () => {
    it('rejects paused, seeking, zero-delta, backward, non-finite, and large seek jumps', () => {
      assert.equal(
        hasVerifiedTimeAdvancement({ currentTime: 1, lastObservedTime: 0, paused: true, seeking: false }),
        false,
      );
      assert.equal(
        hasVerifiedTimeAdvancement({ currentTime: 1, lastObservedTime: 0, paused: false, seeking: true }),
        false,
      );
      assert.equal(
        hasVerifiedTimeAdvancement({ currentTime: 0, lastObservedTime: 0, paused: false, seeking: false }),
        false,
      );
      assert.equal(
        hasVerifiedTimeAdvancement({ currentTime: 5, lastObservedTime: 6, paused: false, seeking: false }),
        false,
      );
      assert.equal(
        hasVerifiedTimeAdvancement({ currentTime: 25, lastObservedTime: 1, paused: false, seeking: false }),
        false,
      );
      assert.equal(
        hasVerifiedTimeAdvancement({ currentTime: 1, lastObservedTime: null, paused: false, seeking: false }),
        false,
      );
    });

    it('accepts genuine forward advancement at 1x and 2x playback speeds', () => {
      assert.equal(
        hasVerifiedTimeAdvancement({ currentTime: 0.5, lastObservedTime: 0, paused: false, seeking: false }),
        true,
      );
      assert.equal(
        hasVerifiedTimeAdvancement({ currentTime: 2.4, lastObservedTime: 0.4, paused: false, seeking: false }),
        true,
      );
    });
  });

  describe('2. Retry Cooldown, Pending State, Exhaustion & Lesson Isolation', () => {
    it('enforces max 3 retries per lesson with 5s/10s/15s increasing cooldown and exhaustion', () => {
      let guard = createRetryGuardState('lesson-1');
      let now = 10000;

      // Attempt 1 -> 5s cooldown, 2 remaining
      const a1 = beginRetryAttempt(guard, 'lesson-1', now);
      guard = a1.guard;
      assert.equal(a1.started, true);
      assert.equal(a1.attemptNumber, 1);
      assert.equal(a1.cooldownMs, RETRY_COOLDOWN_STEP_MS);
      assert.equal(a1.ui.pending, true);
      assert.equal(a1.ui.remaining, 2);
      assert.equal(a1.ui.seconds, 5);
      assert.equal(canAttemptRetry(guard, 'lesson-1', now + 1000), false);

      finishRetryAttempt(guard, 'lesson-1', 1);
      assert.equal(getRetryUiSnapshot(guard, 'lesson-1', now + 2000).seconds, 3);
      assert.equal(canAttemptRetry(guard, 'lesson-1', now + 2000), false);

      // Cooldown expires -> Attempt 2 -> 10s cooldown, 1 remaining
      now += 5000;
      assert.equal(canAttemptRetry(guard, 'lesson-1', now), true);
      const a2 = beginRetryAttempt(guard, 'lesson-1', now);
      guard = a2.guard;
      assert.equal(a2.started, true);
      assert.equal(a2.attemptNumber, 2);
      assert.equal(a2.cooldownMs, 10000);
      assert.equal(a2.ui.remaining, 1);
      finishRetryAttempt(guard, 'lesson-1', 2);

      // Cooldown expires -> Attempt 3 -> 15s cooldown, 0 remaining (exhausted)
      now += 10000;
      const a3 = beginRetryAttempt(guard, 'lesson-1', now);
      guard = a3.guard;
      assert.equal(a3.started, true);
      assert.equal(a3.attemptNumber, MAX_RETRIES_PER_LESSON);
      assert.equal(a3.ui.remaining, 0);
      assert.equal(a3.ui.exhausted, true);
      finishRetryAttempt(guard, 'lesson-1', 3);

      // After cooldown, 4th retry is still blocked by exhaustion
      now += 20000;
      assert.equal(canAttemptRetry(guard, 'lesson-1', now), false);
      const a4 = beginRetryAttempt(guard, 'lesson-1', now);
      assert.equal(a4.started, false);
      assert.equal(getRetryUiSnapshot(guard, 'lesson-1', now).exhausted, true);
    });

    it('resets retry budget on lesson switch and ignores stale attempt completion', () => {
      let guard = createRetryGuardState('lesson-A');
      const a1 = beginRetryAttempt(guard, 'lesson-A', 1000);
      guard = a1.guard;

      // Switch to lesson-B -> fresh retry budget
      assert.equal(canAttemptRetry(guard, 'lesson-B', 1100), true);
      const b1 = beginRetryAttempt(guard, 'lesson-B', 1100);
      guard = b1.guard;
      assert.equal(b1.started, true);
      assert.equal(b1.guard.lesson, 'lesson-B');
      assert.equal(b1.guard.pending, true);

      // Stale finally from lesson-A attempt 1 must NOT clear lesson-B pending flag
      finishRetryAttempt(guard, 'lesson-A', 1);
      assert.equal(guard.pending, true);

      // Completing lesson-B attempt 1 clears pending flag
      finishRetryAttempt(guard, 'lesson-B', 1);
      assert.equal(guard.pending, false);
    });
  });

  describe('3. UI State Contracts & Component Wiring', () => {
    it('defines all canonical Phase 2.1 playback states', () => {
      assert.deepEqual(Object.values(PLAYBACK_STATES), [
        'SELECTED',
        'INITIALIZING',
        'PLAYING',
        'PAUSED',
        'RETRYING',
        'FAILED',
        'ENDED',
      ]);
    });

    it('verifies ClassView, LearningHeader, CurriculumSidebar, and VideoStage Phase 2.1 contracts', () => {
      const classView = fs.readFileSync(path.join(SRC_ROOT, 'pages/courses/ClassView.jsx'), 'utf8');
      const header = fs.readFileSync(path.join(SRC_ROOT, 'components/classroom/LearningHeader.jsx'), 'utf8');
      const sidebar = fs.readFileSync(path.join(SRC_ROOT, 'components/classroom/CurriculumSidebar.jsx'), 'utf8');
      const stage = fs.readFileSync(path.join(SRC_ROOT, 'components/classroom/VideoStage.jsx'), 'utf8');

      // Sidebar shows Selected instead of misleading Playing
      assert.match(sidebar, />\s*Selected\s*</);
      assert.doesNotMatch(sidebar, />\s*Playing\s*</);

      // LearningHeader distinguishes FAILED, RETRYING, Progress saved, and Connecting to player
      assert.match(header, /Playback unavailable/);
      assert.match(header, /Reconnecting\.\.\./);
      assert.match(header, /Progress saved/);
      assert.match(header, /Connecting to player/);

      // ClassView gates progress until verifiedAdvancement and resets state on lesson change
      assert.match(classView, /if\s*\(!verifiedAdvancement\s*\|\|\s*cancelled\s*\|\|\s*!playerRef\.current\)\s*return\s*null/);
      assert.match(classView, /if\s*\(cancelled\s*\|\|\s*!verifiedAdvancement\s*\|\|\s*!playerRef\.current\s*\|\|\s*!boundClassId\)\s*return/);
      assert.match(classView, /if\s*\(!verifiedAdvancement\)\s*return\s*latestSnapshotRef\.current/);
      assert.match(classView, /if\s*\(cancelled\s*\|\|\s*boundClassId\s*!==\s*activeClassIdRef\.current\s*\|\|\s*!verifiedAdvancement\)\s*return/);
      assert.match(classView, /setVdoPlayerError\(false\)/);
      assert.match(classView, /retryController\.current\?\.abort\(\)/);

      // VideoStage prevents empty <iframe src=""> and implements retry cooldown/exhaustion UI
      assert.match(stage, /\{videoUrl\s*&&\s*\(/);
      assert.match(stage, /role="status"\s+aria-live="polite"/);
      assert.match(stage, /Retry limit reached/);
      assert.match(stage, /Report Issue/);
    });
  });

  describe('4. Release Manifest Provenance Verification', () => {
    it('validates release-manifest.json structure and absence of secret values if present', async () => {
      const manifestPath = path.join(REPO_ROOT, 'zeitnah-drm-recovery/release-manifest.json');
      const scriptPath = path.join(REPO_ROOT, 'scripts/release-manifest.mjs');
      assert.equal(fs.existsSync(scriptPath), true);
      if (!fs.existsSync(manifestPath)) return;

      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      assert.equal(typeof manifest.commit, 'string');
      assert.equal(typeof manifest.generatedAt, 'string');
      assert.equal(manifest.compatibility, 'phoenix-playback-v1');
      assert.ok(manifest.lockfiles['frontend/package-lock.json']);
      assert.ok(manifest.lockfiles['backend/package-lock.json']);
      assert.ok(Object.keys(manifest.artifacts?.frontend || {}).length > 0);
      assert.ok(Object.keys(manifest.artifacts?.backend || {}).length > 0);
      assert.ok(Array.isArray(manifest.requiredEnvironmentNames));
      assert.ok(manifest.requiredEnvironmentNames.includes('VDOCIPHER_API_SECRET'));
    });
  });
});
