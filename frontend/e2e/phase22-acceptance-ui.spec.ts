import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const SCREENSHOT_DIR = path.resolve(process.cwd(), '../zeitnah-drm-recovery/screenshots');
const COURSE_ID = '6a343b757304bdf59c0bbadd';
const CLASS_A_ID = '6a343b757304bdf59c0bba01';
const CLASS_S3_ID = '6a343b757304bdf59c0bba03';
const CHAPTER_CODE = 'MOD-01';
const ATTEMPT_1 = '11111111-1111-1111-1111-111111111111';

function createFakeJwt() {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      userId: 'user-e2e-22',
      role: 'student',
      deviceId: 'e2e-device-22',
      exp: Math.floor(Date.now() / 1000) + 3600,
    }),
  ).toString('base64url');
  return `${header}.${payload}.signature`;
}

const MOCK_VDOCIPHER_API_JS = `
(function() {
  window.__vdoTest = {
    instances: [],
    emit: function(eventName, timeSeconds, durationSeconds, opts) {
      var inst = window.__vdoTest.instances[window.__vdoTest.instances.length - 1];
      if (!inst) throw new Error('No active VdoPlayer instance');
      if (typeof timeSeconds === 'number') inst.video.currentTime = timeSeconds;
      if (typeof durationSeconds === 'number') inst.video.duration = durationSeconds;
      if (opts && typeof opts.paused === 'boolean') inst.video.paused = opts.paused;
      if (opts && typeof opts.seeking === 'boolean') inst.video.seeking = opts.seeking;
      if (eventName === 'loadedmetadata') inst.video.readyState = 1;
      var handlers = (inst._listeners[eventName] || []).slice();
      for (var i = 0; i < handlers.length; i++) {
        handlers[i]({ target: inst.video });
      }
    }
  };
  window.VdoPlayer = {
    getInstance: function(iframe) {
      var listeners = {};
      var video = {
        currentTime: 0,
        duration: 600,
        readyState: 0,
        paused: true,
        seeking: false,
        addEventListener: function(ev, fn) {
          listeners[ev] = listeners[ev] || [];
          listeners[ev].push(fn);
        },
        removeEventListener: function(ev, fn) {
          if (!listeners[ev]) return;
          listeners[ev] = listeners[ev].filter(function(item) { return item !== fn; });
        }
      };
      var instance = {
        iframe: iframe,
        video: video,
        _listeners: listeners,
        api: {
          getTotalPlayed: function() { return Promise.resolve(Math.round(video.currentTime)); },
          getTotalCovered: function() { return Promise.resolve(Math.round(video.currentTime)); },
          addEventListener: function() {},
          removeEventListener: function() {}
        }
      };
      window.__vdoTest.instances.push(instance);
      return instance;
    }
  };
})();
`;

async function setupAcceptanceRoutes(page, options = {}) {
  const {
    classAResponder,
    startStreamResponder,
    progressResponder,
    s3VideoResponder,
    singleEntryHistory = false,
  } = options;

  const fakeToken = createFakeJwt();
  const expiresAt = new Date(Date.now() + 3600 * 1000).toISOString();

  await page.addInitScript(({ expiry, singleHistory }) => {
    if (singleHistory) {
      try {
        Object.defineProperty(window.history, 'length', { get: () => 1 });
      } catch {
        // Ignore if non-configurable
      }
    }
    localStorage.setItem('sessionExpiresAt', expiry);
    localStorage.setItem('device_id', 'e2e-device-22');
    localStorage.setItem(
      'zeitnah_onboarding_v1',
      JSON.stringify({ version: 1, completed: true, skipped: false, currentStep: 0 }),
    );
    localStorage.setItem(
      'user',
      JSON.stringify({
        userId: 'user-e2e-22',
        name: 'Simulated Learner',
        email: 'sim-learner@example.com',
        username: 'simlearner',
        usernameClaimed: true,
        role: 'student',
        primaryRole: 'STUDENT',
      }),
    );
  }, { expiry: expiresAt, singleHistory: singleEntryHistory });

  await page.route('**/socket.io/**', (route) => route.abort());
  await page.route('**/api/**', (route) => route.fulfill({ status: 200, json: {} }));

  await page.route('https://player.vdocipher.com/v2/api.js', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: MOCK_VDOCIPHER_API_JS }),
  );
  await page.route('https://player.vdocipher.com/v2/?*', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><html><body style="margin:0;background:#090d16;color:#cbd5e1;display:flex;align-items:center;justify-content:center;font-family:sans-serif">Simulated Player Frame (Mock Fixture)</body></html>',
    }),
  );
  await page.route('**/api/auth/refresh-token', (route) =>
    route.fulfill({ status: 200, json: { accessToken: fakeToken, sessionExpiresAt: expiresAt } }),
  );
  await page.route('**/api/auth/me', (route) =>
    route.fulfill({
      status: 200,
      json: {
        user: {
          userId: 'user-e2e-22',
          id: 'user-e2e-22',
          name: 'Simulated Learner',
          email: 'sim-learner@example.com',
          username: 'simlearner',
          usernameClaimed: true,
          role: 'student',
          primaryRole: 'STUDENT',
        },
      },
    }),
  );
  await page.route('**/api/profile/me', (route) =>
    route.fulfill({ status: 200, json: { user: { name: 'Simulated Learner' } } }),
  );
  await page.route('**/api/courses/start-stream', async (route) => {
    if (startStreamResponder) return startStreamResponder(route);
    return route.fulfill({ status: 201, json: { success: true } });
  });
  await page.route('**/api/courses/heartbeat', (route) =>
    route.fulfill({ status: 201, json: { success: true } }),
  );
  await page.route('**/api/courses/stop-stream', (route) =>
    route.fulfill({ status: 200, json: { success: true } }),
  );

  await page.route(`**/api/courses/class/${CLASS_A_ID}`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (classAResponder) return classAResponder(route);
    return route.fulfill({
      status: 200,
      json: {
        purchased: true,
        course: { _id: COURSE_ID, name: 'Quantity Survey (Simulated)', type: 'recording' },
        chapter: { title: 'Module 1', uniqueCode: CHAPTER_CODE },
        class: {
          _id: CLASS_A_ID,
          title: 'Simulated DRM Lesson',
          duration: '10:00',
          videoSource: 'vdocipher',
          videoId: 'vdo-1',
          vdoCipher: { otp: 'sim-otp-1', playbackInfo: 'sim-pb-1' },
          playbackAvailability: { status: 'AVAILABLE', attemptId: ATTEMPT_1 },
          exercises: [],
        },
        progress: {
          classProgress: { lastPositionSeconds: 45, progressPercent: 8, completed: false },
          learningProgress: { totalClasses: 2, watchedClasses: 1, completedClasses: 0, completionPercent: 0 },
        },
      },
    });
  });

  await page.route(`**/api/courses/class/${CLASS_S3_ID}`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    return route.fulfill({
      status: 200,
      json: {
        purchased: true,
        course: { _id: COURSE_ID, name: 'QS Online Batch (Simulated)', type: 'online' },
        chapter: { title: 'Module 1', uniqueCode: CHAPTER_CODE },
        class: {
          _id: CLASS_S3_ID,
          title: 'Simulated S3 Lesson',
          duration: '15:00',
          videoSource: 's3',
          exercises: [],
        },
        progress: {
          classProgress: null,
          learningProgress: { totalClasses: 2, watchedClasses: 0, completedClasses: 0, completionPercent: 0 },
        },
      },
    });
  });

  await page.route(`**/api/courses/video/${CLASS_S3_ID}`, async (route) => {
    if (s3VideoResponder) return s3VideoResponder(route);
    return route.fulfill({
      status: 200,
      json: {
        playbackUrl: 'https://zeitnah.local/mock-online-session.mp4',
        watermarkData: { name: 'Simulated Learner' },
      },
    });
  });

  await page.route('https://zeitnah.local/mock-online-session.mp4', (route) =>
    route.fulfill({ status: 200, contentType: 'video/mp4', body: Buffer.alloc(0) }),
  );

  await page.route(`**/api/courses/${COURSE_ID}/chapters`, (route) =>
    route.fulfill({
      status: 200,
      json: {
        purchased: true,
        course: { _id: COURSE_ID, name: 'Quantity Survey (Simulated)', type: 'recording' },
        chapters: [
          {
            uniqueCode: CHAPTER_CODE,
            title: 'Module 1',
            order: 1,
            locked: false,
            classes: [
              { _id: CLASS_A_ID, title: 'Simulated DRM Lesson', duration: '10:00', order: 1, locked: false },
              { _id: CLASS_S3_ID, title: 'Simulated S3 Lesson', duration: '15:00', order: 2, locked: false },
            ],
          },
        ],
      },
    }),
  );

  await page.route(`**/api/courses/${COURSE_ID}/chapters/${CHAPTER_CODE}/classes`, (route) =>
    route.fulfill({
      status: 200,
      json: {
        purchased: true,
        classes: [
          { _id: CLASS_A_ID, title: 'Simulated DRM Lesson', duration: '10:00', order: 1, locked: false },
          { _id: CLASS_S3_ID, title: 'Simulated S3 Lesson', duration: '15:00', order: 2, locked: false },
        ],
      },
    }),
  );

  await page.route('**/api/courses/class/*/progress', (route) => {
    if (progressResponder) return progressResponder(route);
    const body = route.request().postDataJSON();
    return route.fulfill({
      status: 200,
      json: {
        classProgress: {
          classId: CLASS_A_ID,
          watchedSeconds: body?.totalPlayedSeconds || 0,
          coveredSeconds: body?.totalCoveredSeconds || 0,
          lastPositionSeconds: body?.currentTimeSeconds || 0,
          durationSeconds: body?.durationSeconds || 600,
          progressPercent: 10,
          completed: Boolean(body?.completed),
        },
        learningProgress: { totalClasses: 2, watchedClasses: 1, completedClasses: 0, completionPercent: 0 },
      },
    });
  });
}

test.beforeAll(() => {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
});

test.describe('Phase 2.2 Acceptance UI, Error States, Progress Failure & Multi-Viewport Evidence (Simulated)', () => {
  test('1. Captures loading, normal selected, successful playback, and progress-API failure separation', async ({ page }) => {
    let releaseClassFetch;
    const classGate = new Promise((resolve) => {
      releaseClassFetch = resolve;
    });
    let progressShouldFail = false;

    await setupAcceptanceRoutes(page, {
      classAResponder: async (route) => {
        await classGate;
        return route.fulfill({
          status: 200,
          json: {
            purchased: true,
            course: { _id: COURSE_ID, name: 'Quantity Survey (Simulated)', type: 'recording' },
            chapter: { title: 'Module 1', uniqueCode: CHAPTER_CODE },
            class: {
              _id: CLASS_A_ID,
              title: 'Simulated DRM Lesson',
              duration: '10:00',
              videoSource: 'vdocipher',
              videoId: 'vdo-1',
              vdoCipher: { otp: 'sim-otp-1', playbackInfo: 'sim-pb-1' },
              playbackAvailability: { status: 'AVAILABLE', attemptId: ATTEMPT_1 },
              exercises: [],
            },
            progress: {
              classProgress: null,
              learningProgress: { totalClasses: 2, watchedClasses: 0, completedClasses: 0, completionPercent: 0 },
            },
          },
        });
      },
      progressResponder: (route) => {
        if (progressShouldFail) {
          return route.fulfill({ status: 500, json: { message: 'Simulated progress DB error' } });
        }
        const body = route.request().postDataJSON();
        return route.fulfill({
          status: 200,
          json: {
            classProgress: {
              classId: CLASS_A_ID,
              watchedSeconds: body?.totalPlayedSeconds || 0,
              coveredSeconds: body?.totalCoveredSeconds || 0,
              lastPositionSeconds: body?.currentTimeSeconds || 0,
              durationSeconds: 600,
              progressPercent: 10,
              completed: false,
            },
            learningProgress: { totalClasses: 2, watchedClasses: 1, completedClasses: 0, completionPercent: 0 },
          },
        });
      },
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/courses/class/${CLASS_A_ID}`);

    // State 2: Loading player
    await expect(page.getByText('Preparing studio workspace...')).toBeVisible({ timeout: 15000 });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '02-loading-player-1440x900.png') });

    releaseClassFetch();

    // State 1: Normal selected lesson (Ready + Selected in sidebar, not Playing)
    await expect(page.locator('iframe[title="Simulated DRM Lesson"]')).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('Selected', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Ready', { exact: true }).first()).toBeVisible();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '01-normal-selected-1440x900.png') });

    // State 3: Successful playback (after genuine advancement)
    await page.waitForFunction(() => window.__vdoTest && window.__vdoTest.instances.length === 1);
    await page.evaluate(() => {
      window.__vdoTest.emit('loadedmetadata', 0, 600, { paused: false, seeking: false });
      window.__vdoTest.emit('play', 0, 600, { paused: false, seeking: false });
      window.__vdoTest.emit('timeupdate', 1.5, 600, { paused: false, seeking: false });
    });
    await expect(page.getByText('Playing', { exact: true }).first()).toBeVisible();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '03-successful-playback-1440x900.png') });

    // Progress API failure sets Sync Failed without falsely showing Playback unavailable
    progressShouldFail = true;
    await page.evaluate(() => {
      window.__vdoTest.emit('timeupdate', 4.0, 600, { paused: false, seeking: false });
      window.__vdoTest.emit('timeupdate', 25.0, 600, { paused: false, seeking: false });
    });
    await expect(page.getByText('Sync Failed', { exact: true }).first()).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('Playback unavailable')).toHaveCount(0);
    await expect(page.getByText('Video temporarily unavailable')).toHaveCount(0);
  });

  test('2. Verifies playback unavailable, retry in progress, retry cooldown, and retry exhaustion states', async ({ page }) => {
    let classCalls = 0;
    await setupAcceptanceRoutes(page, {
      classAResponder: async (route) => {
        classCalls += 1;
        if (classCalls > 1) {
          await new Promise((r) => setTimeout(r, 350));
        }
        return route.fulfill({
          status: 200,
          json: {
            purchased: true,
            course: { _id: COURSE_ID, name: 'Quantity Survey (Simulated)', type: 'recording' },
            chapter: { title: 'Module 1', uniqueCode: CHAPTER_CODE },
            class: {
              _id: CLASS_A_ID,
              title: 'Simulated DRM Lesson',
              duration: '10:00',
              videoSource: 'vdocipher',
              videoId: 'vdo-1',
              vdoCipher: null,
              playbackAvailability: { status: 'PROVIDER_UNAVAILABLE', attemptId: ATTEMPT_1 },
              exercises: [],
            },
            progress: {
              classProgress: null,
              learningProgress: { totalClasses: 2, watchedClasses: 0, completedClasses: 0, completionPercent: 0 },
            },
          },
        });
      },
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/courses/class/${CLASS_A_ID}`);

    // State 4: Playback unavailable
    await expect(page.getByText('Video temporarily unavailable')).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('3 retries remaining')).toBeVisible();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '04-playback-unavailable-1440x900.png') });

    // Attempt 1 -> State 6 (Retry in progress) then State 5 (Retry cooldown 5s)
    await page.getByRole('button', { name: /Retry Playback/i }).click();
    await expect(page.getByRole('button', { name: /Reconnecting…/i })).toBeDisabled();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '06-retry-in-progress-1440x900.png') });

    await expect(page.getByRole('button', { name: /Retry in \d+s/i })).toBeDisabled({ timeout: 5000 });
    await expect(page.getByText(/2 retries remaining/)).toBeVisible();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '05-retry-cooldown-1440x900.png') });

    // Wait out 5s cooldown -> Attempt 2 (10s cooldown) -> Wait out 10s cooldown -> Attempt 3 (Exhaustion)
    const retryBtn = page.getByRole('button', { name: /Retry Playback/i });
    await expect(retryBtn).toBeEnabled({ timeout: 7000 });
    await retryBtn.click();
    await expect(page.getByRole('button', { name: /Retry in \d+s/i })).toBeDisabled({ timeout: 5000 });

    await expect(retryBtn).toBeEnabled({ timeout: 12000 });
    await retryBtn.click();

    // State 7: Retry limit exhausted
    await expect(page.getByRole('button', { name: /Retry limit reached/i })).toBeDisabled({ timeout: 5000 });
    await expect(page.getByText('Please try again later or report the issue.')).toBeVisible();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '07-retry-exhausted-1440x900.png') });
  });

  test('3. Verifies device conflict (403), S3 playback UI, and 4 responsive viewports (1440, 1024, 768, 390)', async ({ browser }) => {
    // State 8: Device conflict in isolated single-entry context
    const conflictCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const conflictPage = await conflictCtx.newPage();
    await setupAcceptanceRoutes(conflictPage, {
      singleEntryHistory: true,
      startStreamResponder: (route) =>
        route.fulfill({
          status: 403,
          json: { message: 'Another device is currently watching a class. Please close the stream on the other device or wait 90 seconds.' },
        }),
    });
    await conflictPage.goto(`/courses/class/${CLASS_A_ID}`);
    await expect(conflictPage.getByText('Playback Active on Another Device')).toBeVisible({ timeout: 15000 });
    await conflictPage.screenshot({ path: path.join(SCREENSHOT_DIR, '08-device-conflict-1440x900.png') });
    await conflictCtx.close();

    // State 9 & State 10 in standard context
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    await setupAcceptanceRoutes(page);
    await page.goto(`/courses/class/${CLASS_S3_ID}`);
    await expect(page.locator('video')).toBeVisible({ timeout: 15000 });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '09-s3-playback-1440x900.png') });

    // State 10 + all 4 target viewports responsive verification on error-overlay state
    await page.unroute(`**/api/courses/class/${CLASS_A_ID}`);
    await page.route(`**/api/courses/class/${CLASS_A_ID}`, (route) =>
      route.fulfill({
        status: 200,
        json: {
          purchased: true,
          course: { _id: COURSE_ID, name: 'Quantity Survey (Simulated)', type: 'recording' },
          chapter: { title: 'Module 1', uniqueCode: CHAPTER_CODE },
          class: {
            _id: CLASS_A_ID,
            title: 'Simulated DRM Lesson',
            duration: '10:00',
            videoSource: 'vdocipher',
            videoId: 'vdo-1',
            vdoCipher: null,
            playbackAvailability: { status: 'UPSTREAM_TIMEOUT', attemptId: ATTEMPT_1 },
            exercises: [],
          },
          progress: {
            classProgress: null,
            learningProgress: { totalClasses: 2, watchedClasses: 0, completedClasses: 0, completionPercent: 0 },
          },
        },
      }),
    );

    for (const vp of [
      { width: 1440, height: 900 },
      { width: 1024, height: 768 },
      { width: 768, height: 1024 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(vp);
      await page.goto(`/courses/class/${CLASS_A_ID}`);
      await expect(page.getByText('Video temporarily unavailable')).toBeVisible({ timeout: 15000 });
      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth);

      const retryBtn = page.getByRole('button', { name: /Retry Playback/i });
      const box = await retryBtn.boundingBox();
      expect(box).not.toBeNull();
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x + box.width).toBeLessThanOrEqual(vp.width + 1);
      const stageBox = await page.locator('.aspect-video').first().boundingBox();
      expect(stageBox).not.toBeNull();
      expect(box.y).toBeGreaterThanOrEqual(stageBox.y - 1);
      expect(box.y + box.height).toBeLessThanOrEqual(stageBox.y + stageBox.height + 1);

      if (vp.width === 390) {
        await page.screenshot({ path: path.join(SCREENSHOT_DIR, '10-responsive-mobile-390x844.png') });
      } else if (vp.width === 768) {
        await page.screenshot({ path: path.join(SCREENSHOT_DIR, '10-responsive-tablet-768x1024.png') });
      }
    }
    await ctx.close();
  });
});
