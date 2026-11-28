import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

const readSrc = (relPath) =>
  fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');

describe('Phase 4 Frontend Remediation Contracts', () => {
  it('TroubleshootReporter and ClassView send DTO-whitelisted SubmitReportDto fields via getApiBaseUrl', () => {
    const reporter = readSrc('src/components/common/TroubleshootReporter.jsx');
    assert.ok(reporter.includes('getApiBaseUrl()'));
    assert.ok(reporter.includes("credentials: 'include'"));
    assert.ok(reporter.includes('sanitizedNetworkErrors'));
    assert.ok(reporter.includes("part.replace(/-/g, '+')"));

    const classView = readSrc('src/pages/courses/ClassView.jsx');
    assert.ok(classView.includes('consoleErrors:'));
    assert.ok(classView.includes('networkErrors: sanitizedNetworkErrors'));
    assert.ok(!classView.includes('errors: getErrorBuffer()'));
  });

  it('VideoPlayer & VideoStage harden HLS credentials, replay start position, modal/input hotkeys, and OTP fallback', () => {
    const player = readSrc('src/components/player/VideoPlayer.jsx');
    assert.ok(player.includes('xhr.withCredentials = true'));
    assert.ok(player.includes("crossOrigin={src && src.includes('/courses/video/') ? 'use-credentials' : undefined}"));
    assert.ok(!player.includes('token=${encodeURIComponent(token)}'));
    assert.ok(player.includes("['input', 'textarea', 'select', 'button', 'a']"));
    assert.ok(player.includes("typeof navigator !== 'undefined'"));

    const stage = readSrc('src/components/classroom/VideoStage.jsx');
    assert.ok(stage.includes('initialTime={isClassCompleted ? 0 : Number(classProgress?.lastPositionSeconds || 0)}'));
    assert.ok(stage.includes('Retry Video'));

    const classView = readSrc('src/pages/courses/ClassView.jsx');
    assert.ok(classView.includes('resolvedSource === "bunny"'));
    assert.ok(classView.includes('dataRef.current?.purchased === false'));
    assert.ok(classView.includes('autoplayTimeoutRef'));
  });

  it('ResourcePreviewModal, LessonTabs, AuthContext, ProtectedRoute, and useApi harden UI & session edge cases', () => {
    const modal = readSrc('src/components/classroom/ResourcePreviewModal.jsx');
    assert.ok(modal.includes('setIframeLoading(true)'));
    assert.ok(modal.indexOf('<AnimatePresence>') < modal.indexOf('{resource &&'));

    const tabs = readSrc('src/components/classroom/LessonTabs.jsx');
    assert.ok(tabs.includes('Math.ceil(normalizeToSeconds(currentVideoTime || 0))'));

    const auth = readSrc('src/context/AuthContext.tsx');
    assert.ok(auth.includes('sessionUnavailable'));
    assert.ok(auth.includes('zeitnah:auth:login'));

    const protectedRoute = readSrc('src/components/common/ProtectedRoute/ProtectedRoute.jsx');
    assert.ok(protectedRoute.includes('sessionUnavailable'));
    assert.ok(protectedRoute.includes('Retry Connection'));

    const useApi = readSrc('src/hooks/useApi.js');
    assert.ok(useApi.includes('onSuccessRef'));
    assert.ok(useApi.includes('onErrorRef'));
  });

  it('Hardens VideoPlayer refresh race, S3 replay completion parity, notes cleanup, and telemetry credentials', () => {
    const player = readSrc('src/components/player/VideoPlayer.jsx');
    assert.ok(player.includes('pendingInternalSrcRef'));
    assert.ok(player.includes('recoveryGenerationRef.current += 1'));

    const classView = readSrc('src/pages/courses/ClassView.jsx');
    assert.ok(classView.includes('completedPersisted'));
    assert.ok(classView.includes('!wasCompletedBeforeSave'));
    assert.ok(!classView.match(/refreshPlaybackUrl[\s\S]{0,250}setVideoData\(videoRes\.data\)/));

    const tabs = readSrc('src/components/classroom/LessonTabs.jsx');
    assert.ok(tabs.includes('localStorage.removeItem(`zeitnah_notes_${classId}`)'));

    for (const rel of [
      'src/utils/errorCapture.ts',
      'src/utils/errorLogger.ts',
      'src/components/GlobalErrorBoundary.jsx',
      'src/components/common/FeatureErrorBoundary.jsx',
    ]) {
      const content = readSrc(rel);
      assert.ok(/credentials:\s*['"]include['"]/.test(content), `${rel} missing credentials: 'include'`);
    }
  });
});
