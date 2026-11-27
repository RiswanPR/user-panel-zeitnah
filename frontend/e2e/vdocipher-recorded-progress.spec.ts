import { test, expect } from '@playwright/test';

/**
 * Browser verification for Phase 1 Recorded Class Progress Lifecycle Fix (F-01..F-04).
 *
 * Uses Playwright route interception (mocked backend APIs + mocked VdoCipher v2 SDK)
 * so real React ClassView + VideoStage components execute in Chromium without touching
 * backend code or database records.
 */

const COURSE_ID = '6a343b757304bdf59c0bbadd';
const CLASS_A_ID = '6a343b757304bdf59c0bba01';
const CLASS_B_ID = '6a343b757304bdf59c0bba02';
const CHAPTER_CODE = 'MOD-01';

function createFakeJwt() {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      userId: 'user-e2e-1',
      role: 'student',
      deviceId: 'e2e-device-1',
      exp: Math.floor(Date.now() / 1000) + 3600,
    })
  ).toString('base64url');
  return `${header}.${payload}.signature`;
}

const MOCK_VDOCIPHER_API_JS = `
(function() {
  window.__vdoTest = {
    getInstanceCalls: 0,
    instances: [],
    emit: function(eventName, timeSeconds, durationSeconds) {
      var inst = window.__vdoTest.instances[window.__vdoTest.instances.length - 1];
      if (!inst) throw new Error('No active VdoPlayer instance');
      if (typeof timeSeconds === 'number') inst.video.currentTime = timeSeconds;
      if (typeof durationSeconds === 'number') inst.video.duration = durationSeconds;
      if (eventName === 'loadedmetadata') inst.video.readyState = 1;
      var handlers = (inst._listeners[eventName] || []).slice();
      for (var i = 0; i < handlers.length; i++) {
        handlers[i]({ target: inst.video });
      }
    },
    getActiveListenerCount: function(idx, eventName) {
      var inst = window.__vdoTest.instances[idx];
      if (!inst) return 0;
      return (inst._listeners[eventName] || []).length;
    }
  };

  window.VdoPlayer = {
    getInstance: function(iframe) {
      window.__vdoTest.getInstanceCalls += 1;
      var listeners = {};
      var apiListeners = {};
      var video = {
        currentTime: 0,
        duration: 600,
        readyState: 0,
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
          addEventListener: function(ev, fn) {
            apiListeners[ev] = apiListeners[ev] || [];
            apiListeners[ev].push(fn);
          },
          removeEventListener: function(ev, fn) {
            if (!apiListeners[ev]) return;
            apiListeners[ev] = apiListeners[ev].filter(function(item) { return item !== fn; });
          }
        }
      };
      window.__vdoTest.instances.push(instance);
      return instance;
    }
  };
})();
`;

async function setupCommonRoutes(page, options = {}) {
  const {
    delayChaptersMs = 250,
    delayProgressMs = 0,
    delayFirstProgressOnly = false,
  } = options;

  const progressRequests = [];
  let classViewCallCount = 0;
  let progressCallCount = 0;

  await page.addInitScript((token) => {
    localStorage.setItem('token', token);
    localStorage.setItem('refreshToken', 'mock-refresh-token');
    localStorage.setItem('device_id', 'e2e-device-1');
    localStorage.setItem(
      'zeitnah_onboarding_v1',
      JSON.stringify({ version: 1, completed: true, skipped: false, currentStep: 0 })
    );
    localStorage.setItem(
      'user',
      JSON.stringify({
        userId: 'user-e2e-1',
        name: 'Test Learner',
        email: 'learner@example.com',
        username: 'testlearner',
        usernameClaimed: true,
        role: 'student',
        primaryRole: 'STUDENT',
      })
    );
  }, createFakeJwt());

  await page.route('https://player.vdocipher.com/v2/api.js', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/javascript',
      body: MOCK_VDOCIPHER_API_JS,
    });
  });

  await page.route('https://player.vdocipher.com/v2/?*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><html><body style="margin:0;background:#111;color:#fff;display:flex;align-items:center;justify-content:center;font-family:sans-serif">Mock VdoCipher Player</body></html>',
    });
  });

  await page.route('**/api/auth/me', async (route) => {
    await route.fulfill({
      status: 200,
      json: {
        user: {
          userId: 'user-e2e-1',
          id: 'user-e2e-1',
          name: 'Test Learner',
          email: 'learner@example.com',
          username: 'testlearner',
          usernameClaimed: true,
          role: 'student',
          primaryRole: 'STUDENT',
        },
      },
    });
  });

  await page.route('**/api/profile/me', async (route) => {
    await route.fulfill({ status: 200, json: { user: { name: 'Test Learner' } } });
  });

  await page.route('**/api/courses/start-stream', async (route) => {
    await route.fulfill({ status: 200, json: { success: true } });
  });

  await page.route('**/api/courses/heartbeat', async (route) => {
    await route.fulfill({ status: 200, json: { success: true } });
  });

  await page.route('**/api/courses/stop-stream', async (route) => {
    await route.fulfill({ status: 200, json: { success: true } });
  });

  await page.route(`**/api/courses/class/${CLASS_A_ID}`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    classViewCallCount += 1;
    await route.fulfill({
      status: 200,
      json: {
        purchased: true,
        course: { _id: COURSE_ID, name: 'Recorded Masterclass', type: 'recording' },
        chapter: { title: 'Module 1', uniqueCode: CHAPTER_CODE },
        class: {
          _id: CLASS_A_ID,
          title: 'Recorded Lesson 1',
          duration: '10:00',
          videoSource: 'vdocipher',
          videoId: 'vdo-1',
          vdoCipher: {
            otp: `otp-a-${classViewCallCount}`,
            playbackInfo: 'playback-a',
          },
          exercises: [],
        },
        progress: {
          classProgress: null,
          learningProgress: {
            totalClasses: 2,
            watchedClasses: 0,
            completedClasses: 0,
            completionPercent: 0,
          },
        },
      },
    });
  });

  await page.route(`**/api/courses/class/${CLASS_B_ID}`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    await route.fulfill({
      status: 200,
      json: {
        purchased: true,
        course: { _id: COURSE_ID, name: 'Recorded Masterclass', type: 'recording' },
        chapter: { title: 'Module 1', uniqueCode: CHAPTER_CODE },
        class: {
          _id: CLASS_B_ID,
          title: 'Recorded Lesson 2',
          duration: '10:00',
          videoSource: 'vdocipher',
          videoId: 'vdo-2',
          vdoCipher: {
            otp: 'otp-b-1',
            playbackInfo: 'playback-b',
          },
          exercises: [],
        },
        progress: {
          classProgress: null,
          learningProgress: {
            totalClasses: 2,
            watchedClasses: 0,
            completedClasses: 0,
            completionPercent: 0,
          },
        },
      },
    });
  });

  await page.route(`**/api/courses/${COURSE_ID}/chapters`, async (route) => {
    if (delayChaptersMs > 0) {
      await new Promise((r) => setTimeout(r, delayChaptersMs));
    }
    await route.fulfill({
      status: 200,
      json: {
        purchased: true,
        course: { _id: COURSE_ID, name: 'Recorded Masterclass', type: 'recording' },
        chapters: [
          {
            uniqueCode: CHAPTER_CODE,
            title: 'Module 1',
            order: 1,
            locked: false,
            classes: [
              { _id: CLASS_A_ID, title: 'Recorded Lesson 1', duration: '10:00', order: 1, locked: false },
              { _id: CLASS_B_ID, title: 'Recorded Lesson 2', duration: '10:00', order: 2, locked: false },
            ],
          },
        ],
      },
    });
  });

  await page.route(`**/api/courses/${COURSE_ID}/chapters/${CHAPTER_CODE}/classes`, async (route) => {
    await route.fulfill({
      status: 200,
      json: {
        purchased: true,
        classes: [
          { _id: CLASS_A_ID, title: 'Recorded Lesson 1', duration: '10:00', order: 1, locked: false },
          { _id: CLASS_B_ID, title: 'Recorded Lesson 2', duration: '10:00', order: 2, locked: false },
        ],
      },
    });
  });

  await page.route('**/api/courses/class/*/progress', async (route) => {
    progressCallCount += 1;
    const reqUrl = route.request().url();
    const match = reqUrl.match(/\/courses\/class\/([^/]+)\/progress/);
    const classId = match ? match[1] : 'unknown';
    const body = route.request().postDataJSON();
    progressRequests.push({ classId, body });

    if (delayProgressMs > 0 && (!delayFirstProgressOnly || progressCallCount === 1)) {
      await new Promise((r) => setTimeout(r, delayProgressMs));
    }

    const completed = Boolean(body?.completed);
    const pct = completed
      ? 100
      : body?.durationSeconds > 0
      ? Math.min(100, Math.round((body.totalCoveredSeconds / body.durationSeconds) * 100))
      : 0;

    await route.fulfill({
      status: 200,
      json: {
        classProgress: {
          classId,
          watchedSeconds: body?.totalPlayedSeconds || 0,
          coveredSeconds: body?.totalCoveredSeconds || 0,
          lastPositionSeconds: body?.currentTimeSeconds || 0,
          durationSeconds: body?.durationSeconds || 600,
          progressPercent: pct,
          completed,
        },
        learningProgress: {
          totalClasses: 2,
          watchedClasses: 1,
          completedClasses: completed ? 1 : 0,
          completionPercent: completed ? 50 : 0,
        },
      },
    });
  });

  return { progressRequests };
}

test.describe('Phase 1: VdoCipher Recorded Class Progress Lifecycle (Browser E2E)', () => {
  test('1-3 & 5-6: Async workspace load, iframe init, reload without duplicate listeners, navigation cleanup, and completion during in-flight save', async ({ page }) => {
    const { progressRequests } = await setupCommonRoutes(page, {
      delayChaptersMs: 300,
      delayProgressMs: 400,
      delayFirstProgressOnly: true,
    });

    await page.goto(`/courses/class/${CLASS_A_ID}`);

    // Wait for VdoCipher iframe to mount after async chapters request resolves
    const iframe = page.locator('iframe[title="Recorded Lesson 1"]');
    await expect(iframe).toBeVisible();

    // Verify player initialized exactly once after iframe mounted
    await page.waitForFunction(() => window.__vdoTest && window.__vdoTest.getInstanceCalls === 1);
    const initCalls = await page.evaluate(() => window.__vdoTest.getInstanceCalls);
    expect(initCalls).toBe(1);

    // Emit loadedmetadata (triggers initial save, which is delayed 400ms in flight)
    // and immediately emit ended WHILE first save is in flight!
    await page.evaluate(() => {
      window.__vdoTest.emit('loadedmetadata', 0, 600);
      window.__vdoTest.emit('play', 5, 600);
      window.__vdoTest.emit('timeupdate', 300, 600);
      window.__vdoTest.emit('ended', 600, 600);
    });

    // Wait for both the initial in-flight save and the queued completion save to arrive
    await expect.poll(() => progressRequests.filter((r) => r.classId === CLASS_A_ID && r.body.completed === true).length).toBe(1);

    const classACompletionSaves = progressRequests.filter((r) => r.classId === CLASS_A_ID && r.body.completed === true);
    expect(classACompletionSaves).toHaveLength(1);
    expect(classACompletionSaves[0].body.currentTimeSeconds).toBe(600);
    await expect(page.getByText('Completed', { exact: true }).first()).toBeVisible();

    // Emitting ended again must not trigger duplicate completion requests
    await page.evaluate(() => {
      window.__vdoTest.emit('ended', 600, 600);
    });
    await page.waitForTimeout(150);
    expect(progressRequests.filter((r) => r.classId === CLASS_A_ID && r.body.completed === true)).toHaveLength(1);

    // Navigate to Lesson 2 via LessonNavigation ("Next" / sidebar button)
    await page.getByRole('button', { name: /Next/i }).first().click();
    await expect(page.locator('iframe[title="Recorded Lesson 2"]')).toBeVisible();
    await page.waitForFunction(() => window.__vdoTest.instances.length === 2);

    // Verify old Lesson 1 instance had all its listeners removed
    const oldListeners = await page.evaluate(() => ({
      timeupdate: window.__vdoTest.getActiveListenerCount(0, 'timeupdate'),
      ended: window.__vdoTest.getActiveListenerCount(0, 'ended'),
      newTimeupdate: window.__vdoTest.getActiveListenerCount(1, 'timeupdate'),
    }));
    expect(oldListeners.timeupdate).toBe(0);
    expect(oldListeners.ended).toBe(0);
    expect(oldListeners.newTimeupdate).toBe(1);

    // Emit progress on Lesson 2 and verify it posts to Lesson 2's endpoint
    await page.evaluate(() => {
      window.__vdoTest.emit('loadedmetadata', 0, 600);
      window.__vdoTest.emit('timeupdate', 45, 600);
    });
    await expect.poll(() => progressRequests.filter((r) => r.classId === CLASS_B_ID).length).toBeGreaterThanOrEqual(1);

    // Trigger a player error / reload on Lesson 2 and verify clean rebind without duplicate listeners
    await page.evaluate(() => {
      window.postMessage(JSON.stringify({ event: 'error', error: { code: 1002, message: 'Network jitter' } }), 'https://player.vdocipher.com');
    });
    // Fallback: dispatch via player.video error if postMessage origin differs in mock
    const reloadBtn = page.getByRole('button', { name: /Reload Player/i });
    const hasReloadOverlay = await reloadBtn.isVisible().catch(() => false);
    if (!hasReloadOverlay) {
      await page.evaluate(() => {
        window.__vdoTest.emit('error');
      });
    }
    await expect(reloadBtn).toBeVisible();
    await reloadBtn.click();
    await page.waitForFunction(() => window.__vdoTest.instances.length === 3);
    const reloadListeners = await page.evaluate(() => ({
      prevTimeupdate: window.__vdoTest.getActiveListenerCount(1, 'timeupdate'),
      curTimeupdate: window.__vdoTest.getActiveListenerCount(2, 'timeupdate'),
      curEnded: window.__vdoTest.getActiveListenerCount(2, 'ended'),
    }));
    expect(reloadListeners.prevTimeupdate).toBe(0);
    expect(reloadListeners.curTimeupdate).toBe(1);
    expect(reloadListeners.curEnded).toBe(1);
  });

  test('4: Try In-App Player mounts iframe on iOS WebView and initializes VdoCipher progress tracking once', async ({ browser }) => {
    const context = await browser.newContext({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
    });
    const page = await context.newPage();
    const { progressRequests } = await setupCommonRoutes(page, { delayChaptersMs: 100 });

    await page.goto(`/courses/class/${CLASS_A_ID}`);

    // Safari fallback card renders first; iframe is not mounted yet
    await expect(page.getByText('Play in Safari Browser')).toBeVisible();
    await expect(page.locator('iframe[title="Recorded Lesson 1"]')).toHaveCount(0);

    // Click "Try In-App Player"
    await page.getByRole('button', { name: /Try In-App Player/i }).click();
    await expect(page.locator('iframe[title="Recorded Lesson 1"]')).toBeVisible();

    await page.waitForFunction(() => window.__vdoTest && window.__vdoTest.getInstanceCalls === 1);
    const initCalls = await page.evaluate(() => window.__vdoTest.getInstanceCalls);
    expect(initCalls).toBe(1);

    await page.evaluate(() => {
      window.__vdoTest.emit('loadedmetadata', 0, 600);
      window.__vdoTest.emit('timeupdate', 120, 600);
    });

    await expect.poll(() => progressRequests.some((r) => r.classId === CLASS_A_ID && r.body.currentTimeSeconds === 120)).toBe(true);
    await context.close();
  });
});
