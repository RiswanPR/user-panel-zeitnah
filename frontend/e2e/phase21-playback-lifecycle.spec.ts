import { test, expect } from '@playwright/test';

const COURSE_ID = '6a343b757304bdf59c0bbadd';
const CLASS_A_ID = '6a343b757304bdf59c0bba01';
const CLASS_B_ID = '6a343b757304bdf59c0bba02';
const CHAPTER_CODE = 'MOD-01';
const ATTEMPT_1 = '11111111-1111-1111-1111-111111111111';
const ATTEMPT_2 = '22222222-2222-2222-2222-222222222222';

function createFakeJwt() {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      userId: 'user-e2e-21',
      role: 'student',
      deviceId: 'e2e-device-21',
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

async function setupBaseRoutes(page, { classAResponder }) {
  const progressRequests = [];
  const fakeToken = createFakeJwt();
  const expiresAt = new Date(Date.now() + 3600 * 1000).toISOString();

  await page.addInitScript(({ expiry }) => {
    localStorage.setItem('sessionExpiresAt', expiry);
    localStorage.setItem('device_id', 'e2e-device-21');
    localStorage.setItem(
      'zeitnah_onboarding_v1',
      JSON.stringify({ version: 1, completed: true, skipped: false, currentStep: 0 }),
    );
    localStorage.setItem(
      'user',
      JSON.stringify({
        userId: 'user-e2e-21',
        name: 'Test Learner',
        email: 'learner@example.com',
        username: 'testlearner',
        usernameClaimed: true,
        role: 'student',
        primaryRole: 'STUDENT',
      }),
    );
  }, { expiry: expiresAt });

  // Catch-all for background shell/socket requests registered first (Playwright evaluates LIFO)
  await page.route('**/socket.io/**', (route) => route.abort());
  await page.route('**/api/**', (route) =>
    route.fulfill({ status: 200, json: {} }),
  );

  await page.route('https://player.vdocipher.com/v2/api.js', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: MOCK_VDOCIPHER_API_JS }),
  );
  await page.route('https://player.vdocipher.com/v2/?*', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><html><body>Mock Player</body></html>' }),
  );
  await page.route('**/api/auth/refresh-token', (route) =>
    route.fulfill({
      status: 200,
      json: {
        accessToken: fakeToken,
        sessionExpiresAt: expiresAt,
      },
    }),
  );
  await page.route('**/api/auth/me', (route) =>
    route.fulfill({
      status: 200,
      json: {
        user: {
          userId: 'user-e2e-21',
          id: 'user-e2e-21',
          name: 'Test Learner',
          email: 'learner@example.com',
          username: 'testlearner',
          usernameClaimed: true,
          role: 'student',
          primaryRole: 'STUDENT',
        },
      },
    }),
  );
  await page.route('**/api/profile/me', (route) =>
    route.fulfill({ status: 200, json: { user: { name: 'Test Learner' } } }),
  );
  await page.route('**/api/courses/start-stream', (route) =>
    route.fulfill({ status: 200, json: { success: true } }),
  );
  await page.route('**/api/courses/heartbeat', (route) =>
    route.fulfill({ status: 200, json: { success: true } }),
  );
  await page.route('**/api/courses/stop-stream', (route) =>
    route.fulfill({ status: 200, json: { success: true } }),
  );
  await page.route(`**/api/courses/class/${CLASS_A_ID}`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    await classAResponder(route);
  });
  await page.route(`**/api/courses/class/${CLASS_B_ID}`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    await route.fulfill({
      status: 200,
      json: {
        purchased: true,
        course: { _id: COURSE_ID, name: 'Quantity Survey', type: 'recording' },
        chapter: { title: 'Module 1', uniqueCode: CHAPTER_CODE },
        class: {
          _id: CLASS_B_ID,
          title: 'Lesson Two',
          duration: '10:00',
          videoSource: 'vdocipher',
          videoId: 'vdo-2',
          vdoCipher: { otp: 'otp-b-1', playbackInfo: 'pb-b-1' },
          playbackAvailability: { status: 'AVAILABLE', attemptId: ATTEMPT_2 },
          exercises: [],
        },
        progress: {
          classProgress: null,
          learningProgress: { totalClasses: 2, watchedClasses: 0, completedClasses: 0, completionPercent: 0 },
        },
      },
    });
  });
  await page.route(`**/api/courses/${COURSE_ID}/chapters`, (route) =>
    route.fulfill({
      status: 200,
      json: {
        purchased: true,
        course: { _id: COURSE_ID, name: 'Quantity Survey', type: 'recording' },
        chapters: [
          {
            uniqueCode: CHAPTER_CODE,
            title: 'Module 1',
            order: 1,
            locked: false,
            classes: [
              { _id: CLASS_A_ID, title: 'Lesson One', duration: '10:00', order: 1, locked: false },
              { _id: CLASS_B_ID, title: 'Lesson Two', duration: '10:00', order: 2, locked: false },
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
          { _id: CLASS_A_ID, title: 'Lesson One', duration: '10:00', order: 1, locked: false },
          { _id: CLASS_B_ID, title: 'Lesson Two', duration: '10:00', order: 2, locked: false },
        ],
      },
    }),
  );
  await page.route('**/api/courses/class/*/progress', (route) => {
    const reqUrl = route.request().url();
    const match = reqUrl.match(/\/courses\/class\/([^/]+)\/progress/);
    const classId = match ? match[1] : 'unknown';
    const body = route.request().postDataJSON();
    progressRequests.push({ classId, body });
    return route.fulfill({
      status: 200,
      json: {
        classProgress: {
          classId,
          watchedSeconds: body?.totalPlayedSeconds || 0,
          coveredSeconds: body?.totalCoveredSeconds || 0,
          lastPositionSeconds: body?.currentTimeSeconds || 0,
          durationSeconds: body?.durationSeconds || 600,
          progressPercent: body?.completed ? 100 : 10,
          completed: Boolean(body?.completed),
        },
        learningProgress: {
          totalClasses: 2,
          watchedClasses: 1,
          completedClasses: body?.completed ? 1 : 0,
          completionPercent: body?.completed ? 50 : 0,
        },
      },
    });
  });

  return { progressRequests };
}

test.describe('Phase 2.1 Web Playback Lifecycle & Responsive Verification', () => {
  test('1. Progress is gated until genuine unpaused advancement; sidebar shows Selected; synthetic ended is ignored', async ({ page }) => {
    const { progressRequests } = await setupBaseRoutes(page, {
      classAResponder: (route) =>
        route.fulfill({
          status: 200,
          json: {
            purchased: true,
            course: { _id: COURSE_ID, name: 'Quantity Survey', type: 'recording' },
            chapter: { title: 'Module 1', uniqueCode: CHAPTER_CODE },
            class: {
              _id: CLASS_A_ID,
              title: 'Lesson One',
              duration: '10:00',
              videoSource: 'vdocipher',
              videoId: 'vdo-1',
              vdoCipher: { otp: 'otp-a-1', playbackInfo: 'pb-a-1' },
              playbackAvailability: { status: 'AVAILABLE', attemptId: ATTEMPT_1 },
              exercises: [],
            },
            progress: {
              classProgress: null,
              learningProgress: { totalClasses: 2, watchedClasses: 0, completedClasses: 0, completionPercent: 0 },
            },
          },
        }),
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/courses/class/${CLASS_A_ID}`);

    await expect(page.locator('iframe[title="Lesson One"]')).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('Selected', { exact: true }).first()).toBeVisible();

    await page.waitForFunction(() => window.__vdoTest && window.__vdoTest.instances.length === 1);

    // Emit loadedmetadata, paused timeupdate, seeking jump, and synthetic ended before advancement
    await page.evaluate(() => {
      window.__vdoTest.emit('loadedmetadata', 0, 600, { paused: true, seeking: false });
      window.__vdoTest.emit('timeupdate', 0, 600, { paused: true, seeking: false });
      window.__vdoTest.emit('timeupdate', 40, 600, { paused: false, seeking: true });
      window.__vdoTest.emit('ended', 0, 600, { paused: true, seeking: false });
    });
    await page.waitForTimeout(150);
    expect(progressRequests).toHaveLength(0);

    // Emit real play + genuine advancing timeupdate tick (< 15s threshold so syncState stays watching)
    await page.evaluate(() => {
      window.__vdoTest.emit('play', 0, 600, { paused: false, seeking: false });
      window.__vdoTest.emit('timeupdate', 1.2, 600, { paused: false, seeking: false });
    });
    await expect(page.getByText('Playing', { exact: true }).first()).toBeVisible();

    // Advance past 15s threshold to trigger persisted progress save -> Progress saved
    await page.evaluate(() => {
      window.__vdoTest.emit('timeupdate', 3.5, 600, { paused: false, seeking: false });
      window.__vdoTest.emit('timeupdate', 20, 600, { paused: false, seeking: false });
    });
    await expect.poll(() => progressRequests.length).toBeGreaterThanOrEqual(1);
    await expect(page.getByText('Progress saved', { exact: true }).first()).toBeVisible();

    // Pause -> Progress saved / not stuck in Playing
    await page.evaluate(() => {
      window.__vdoTest.emit('pause', 20, 600, { paused: true, seeking: false });
    });
    await expect(page.getByText('Progress saved', { exact: true }).first()).toBeVisible();
  });

  test('2. Provider unavailable surfaces LMS error without empty iframe; Retry shows pending, cooldown, and recovers on valid credentials', async ({ page }) => {
    let callCount = 0;
    await setupBaseRoutes(page, {
      classAResponder: async (route) => {
        callCount += 1;
        if (callCount === 1) {
          return route.fulfill({
            status: 200,
            json: {
              purchased: true,
              course: { _id: COURSE_ID, name: 'Quantity Survey', type: 'recording' },
              chapter: { title: 'Module 1', uniqueCode: CHAPTER_CODE },
              class: {
                _id: CLASS_A_ID,
                title: 'Lesson One',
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
        }
        await new Promise((r) => setTimeout(r, 400));
        return route.fulfill({
          status: 200,
          json: {
            purchased: true,
            course: { _id: COURSE_ID, name: 'Quantity Survey', type: 'recording' },
            chapter: { title: 'Module 1', uniqueCode: CHAPTER_CODE },
            class: {
              _id: CLASS_A_ID,
              title: 'Lesson One',
              duration: '10:00',
              videoSource: 'vdocipher',
              videoId: 'vdo-1',
              vdoCipher: { otp: 'otp-recovered', playbackInfo: 'pb-recovered' },
              playbackAvailability: { status: 'AVAILABLE', attemptId: ATTEMPT_2 },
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

    await expect(page.getByText('Video temporarily unavailable')).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('Playback unavailable').first()).toBeVisible();
    await expect(page.locator('iframe[title="Lesson One"]')).toHaveCount(0);
    await expect(page.getByText('3 retries remaining')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Report Issue' })).toBeVisible();

    const retryBtn = page.getByRole('button', { name: /Retry Playback/i });
    await retryBtn.click();

    // Pending state during delayed retry
    await expect(page.getByRole('button', { name: /Reconnecting…/i })).toBeDisabled();

    // After recovery response, overlay disappears and iframe mounts
    await expect(page.locator('iframe[title="Lesson One"]')).toBeVisible();
    await expect(page.getByText('Video temporarily unavailable')).toHaveCount(0);
  });

  test('3. Mobile-web (390px) & Desktop (1440px) responsive layout: zero horizontal overflow and accessible retry UI', async ({ page }) => {
    await setupBaseRoutes(page, {
      classAResponder: (route) =>
        route.fulfill({
          status: 200,
          json: {
            purchased: true,
            course: { _id: COURSE_ID, name: 'Quantity Survey', type: 'recording' },
            chapter: { title: 'Module 1', uniqueCode: CHAPTER_CODE },
            class: {
              _id: CLASS_A_ID,
              title: 'Lesson One',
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
    });

    for (const viewport of [
      { width: 390, height: 844 },
      { width: 1440, height: 900 },
    ]) {
      await page.setViewportSize(viewport);
      await page.goto(`/courses/class/${CLASS_A_ID}`);
      await expect(page.getByText('Video temporarily unavailable')).toBeVisible({ timeout: 15000 });

      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth);

      const retryBox = await page.getByRole('button', { name: /Retry Playback/i }).boundingBox();
      expect(retryBox).not.toBeNull();
      expect(retryBox.height).toBeGreaterThanOrEqual(44);
      expect(retryBox.x + retryBox.width).toBeLessThanOrEqual(viewport.width + 1);
    }
  });

  test('4. Switching lessons during an in-flight retry aborts stale reload and preserves Lesson Two playback', async ({ page }) => {
    let callCount = 0;
    await setupBaseRoutes(page, {
      classAResponder: async (route) => {
        callCount += 1;
        if (callCount === 1) {
          return route.fulfill({
            status: 200,
            json: {
              purchased: true,
              course: { _id: COURSE_ID, name: 'Quantity Survey', type: 'recording' },
              chapter: { title: 'Module 1', uniqueCode: CHAPTER_CODE },
              class: {
                _id: CLASS_A_ID,
                title: 'Lesson One',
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
        }
        await new Promise((r) => setTimeout(r, 800));
        return route.fulfill({ status: 504, json: { message: 'Delayed stale failure' } });
      },
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/courses/class/${CLASS_A_ID}`);
    await expect(page.getByText('Video temporarily unavailable')).toBeVisible({ timeout: 15000 });

    await page.getByRole('button', { name: /Retry Playback/i }).click();
    await page.getByRole('button', { name: /Lesson Two/i }).first().click();

    await expect(page.locator('iframe[title="Lesson Two"]')).toBeVisible();
    await page.waitForTimeout(900);
    await expect(page.getByText('Video temporarily unavailable')).toHaveCount(0);
    await expect(page.getByText('Playback Reload Failed')).toHaveCount(0);
  });
});
