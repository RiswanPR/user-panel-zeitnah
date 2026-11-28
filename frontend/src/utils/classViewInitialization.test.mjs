import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';
import { buildClassLoadError } from './courseUi.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_ROOT = path.resolve(__dirname, '../..');

const externalizeNodeModulesPlugin = {
  name: 'externalize-node-modules',
  enforce: 'pre',
  resolveId(id) {
    if (
      !id.startsWith('.') &&
      !id.startsWith('/') &&
      !id.startsWith('\0') &&
      !id.startsWith('virtual:')
    ) {
      return { id, external: true };
    }
    return null;
  },
};

function createTestJwt() {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      userId: 'student-1',
      email: 'student@example.com',
      role: 'student',
      primaryRole: 'student',
      deviceId: 'test-device-1',
      exp: Math.floor(Date.now() / 1000) + 3600,
    }),
  ).toString('base64url');
  return `${header}.${payload}.signature`;
}

describe('ClassView Initialization & Error Handling Regression', () => {
  it('renders SafeClassView without TDZ or initial-render ReferenceError', async () => {
    const server = await createServer({
      root: FRONTEND_ROOT,
      configFile: false,
      plugins: [externalizeNodeModulesPlugin, react()],
      server: { middlewareMode: true },
      optimizeDeps: { noDiscovery: true },
      appType: 'custom',
      logLevel: 'silent',
    });

    try {
      const [
        { default: SafeClassView },
        { AuthContext },
        { ToastProvider },
      ] = await Promise.all([
        server.ssrLoadModule('/src/pages/courses/ClassView.jsx'),
        server.ssrLoadModule('/src/context/AuthContext.tsx'),
        server.ssrLoadModule('/src/components/ui/Toast.jsx'),
      ]);

      const element = React.createElement(
        MemoryRouter,
        { initialEntries: ['/courses/class/6aaac7d919bf358f46d4d8c7'] },
        React.createElement(
          AuthContext.Provider,
          {
            value: {
              user: { id: 'user-1', userId: 'user-1', email: 'student@example.com', role: 'student', primaryRole: 'student' },
              loading: false,
            },
          },
          React.createElement(
            ToastProvider,
            null,
            React.createElement(
              Routes,
              null,
              React.createElement(Route, {
                path: '/courses/class/:classId',
                element: React.createElement(SafeClassView),
              }),
            ),
          ),
        ),
      );

      const html = renderToString(element);
      assert.match(html, /Preparing studio workspace\.\.\./);
      assert.doesNotMatch(html, /Something interrupted your lesson/);
      assert.doesNotMatch(html, /We couldn&#x27;t initialize this learning session/);
    } finally {
      await server.close();
    }
  });

  it('mounts SafeClassView in real Chromium DOM and executes hooks, effects, and lesson switching without TDZ errors', async () => {
    const server = await createServer({
      root: FRONTEND_ROOT,
      server: { host: '127.0.0.1', port: 0, strictPort: false },
      logLevel: 'silent',
    });

    let browser;
    try {
      await server.listen();
      const address = server.httpServer.address();
      const baseUrl = `http://127.0.0.1:${address.port}`;

      const lessons = {
        '6aaac7d919bf358f46d4d8c7': {
          _id: '6aaac7d919bf358f46d4d8c7',
          title: 'Lesson 1: Theodolite Setup',
          description: 'Intro lesson',
          duration: '10:00',
          videoSource: 's3',
          exercises: [],
        },
        '6aaac7d919bf358f46d4d8c8': {
          _id: '6aaac7d919bf358f46d4d8c8',
          title: 'Lesson 2: Traverse Survey',
          description: 'Second lesson',
          duration: '12:00',
          videoSource: 's3',
          exercises: [],
        },
      };

      const chapters = [
        {
          _id: 'ch-1',
          uniqueCode: 'CH-1',
          title: 'Module 1',
          order: 1,
          classes: Object.values(lessons),
        },
      ];

      browser = await chromium.launch({ headless: true });
      const context = await browser.newContext();
      const page = await context.newPage();

      const pageErrors = [];
      const boundaryErrors = [];
      page.on('pageerror', (err) => pageErrors.push(String(err)));
      page.on('console', (msg) => {
        if (msg.type() === 'error') {
          const text = msg.text();
          if (/ErrorBoundary|ReferenceError|Cannot access .* before initialization/i.test(text)) {
            boundaryErrors.push(text);
          }
        }
      });

      const jwt = createTestJwt();
      const sessionExpiresAt = new Date(Date.now() + 3600_000).toISOString();

      await page.addInitScript((expiresAt) => {
        window.localStorage.setItem('sessionExpiresAt', expiresAt);
        window.localStorage.setItem(
          'zeitnah_onboarding_v1',
          JSON.stringify({ version: 1, completed: true, skipped: false, currentStep: 0 }),
        );
      }, sessionExpiresAt);

      await page.route('**/api/**', async (route) => {
        const reqUrl = new URL(route.request().url());
        const p = reqUrl.pathname;

        const json = (body, status = 200) =>
          route.fulfill({
            status,
            contentType: 'application/json',
            body: JSON.stringify(body),
          });

        if (p.endsWith('/auth/refresh-token')) {
          return json({ accessToken: jwt, sessionExpiresAt });
        }
        if (p.endsWith('/auth/me')) {
          return json({
            user: {
              _id: 'student-1',
              userId: 'student-1',
              name: 'Test Student',
              username: 'teststudent',
              usernameClaimed: true,
              email: 'student@example.com',
              role: 'student',
              primaryRole: 'student',
            },
          });
        }
        if (p.endsWith('/profile/me')) {
          return json({ user: { _id: 'student-1', name: 'Test Student' } });
        }
        if (p.includes('/courses/class/') && !p.endsWith('/progress')) {
          const classId = p.split('/').pop();
          const cls = lessons[classId];
          if (!cls) return json({ message: 'Class not found' }, 404);
          return json({
            purchased: true,
            course: { _id: 'course-1', name: 'Site Surveying Masterclass', type: 'Recording' },
            chapter: { title: 'Module 1', uniqueCode: 'CH-1' },
            class: cls,
            progress: {
              classProgress: {
                progressPercent: 40,
                completed: false,
                lastPositionSeconds: 120,
                durationSeconds: 600,
                coveredSeconds: 240,
                watchedSeconds: 240,
              },
              learningProgress: {
                totalClasses: 2,
                completedClasses: 0,
                watchedClasses: 1,
                completionPercent: 0,
              },
            },
          });
        }
        if (p.endsWith('/courses/course-1/chapters')) {
          return json({ purchased: true, chapters });
        }
        if (p.endsWith('/courses/course-1/chapters/CH-1/classes')) {
          return json({ classes: Object.values(lessons) });
        }
        if (p.includes('/courses/video/')) {
          return json({ playbackUrl: 'https://example.com/video.mp4' });
        }
        if (p.endsWith('/courses/start-stream')) {
          return json({ success: true, stopToken: 'stop-tok' });
        }
        return json({ success: true });
      });

      await page.goto(`${baseUrl}/courses/class/6aaac7d919bf358f46d4d8c7`, {
        waitUntil: 'domcontentloaded',
      });

      await page.waitForSelector('h1:has-text("Lesson 1: Theodolite Setup")', {
        timeout: 15000,
      });

      const bodyText = await page.locator('body').innerText();
      assert.ok(!bodyText.includes('Something interrupted your lesson'));
      assert.ok(!bodyText.includes("We couldn't initialize this learning session"));

      // Exercise lesson switching hook flow in the mounted React tree
      await page.getByRole('button', { name: /Next lesson: Lesson 2: Traverse Survey/i }).click();
      await page.waitForSelector('h1:has-text("Lesson 2: Traverse Survey")', {
        timeout: 15000,
      });

      assert.deepEqual(pageErrors, []);
      assert.deepEqual(boundaryErrors, []);
    } finally {
      if (browser) await browser.close();
      await server.close();
    }
  });

  it('displays Course Access On Hold instead of calling start-stream or navigate(-1) on 403 fee hold', async () => {
    const server = await createServer({
      root: FRONTEND_ROOT,
      server: { host: '127.0.0.1', port: 0, strictPort: false },
      logLevel: 'silent',
    });

    let browser;
    try {
      await server.listen();
      const address = server.httpServer.address();
      const baseUrl = `http://127.0.0.1:${address.port}`;

      browser = await chromium.launch({ headless: true });
      const context = await browser.newContext();
      const page = await context.newPage();

      let startStreamCalled = false;
      const jwt = createTestJwt();
      const sessionExpiresAt = new Date(Date.now() + 3600_000).toISOString();

      await page.addInitScript((expiresAt) => {
        window.localStorage.setItem('sessionExpiresAt', expiresAt);
        window.localStorage.setItem(
          'zeitnah_onboarding_v1',
          JSON.stringify({ version: 1, completed: true, skipped: false, currentStep: 0 }),
        );
      }, sessionExpiresAt);

      await page.route('**/api/**', async (route) => {
        const reqUrl = new URL(route.request().url());
        const p = reqUrl.pathname;

        const json = (body, status = 200) =>
          route.fulfill({
            status,
            contentType: 'application/json',
            body: JSON.stringify(body),
          });

        if (p.endsWith('/auth/refresh-token')) {
          return json({ accessToken: jwt, sessionExpiresAt });
        }
        if (p.endsWith('/auth/me')) {
          return json({
            user: {
              _id: 'student-1',
              userId: 'student-1',
              name: 'Test Student',
              username: 'teststudent',
              usernameClaimed: true,
              email: 'student@example.com',
              role: 'student',
              primaryRole: 'student',
            },
          });
        }
        if (p.endsWith('/profile/me')) {
          return json({ user: { _id: 'student-1', name: 'Test Student' } });
        }
        if (p.includes('/courses/class/') && !p.endsWith('/progress')) {
          return json(
            {
              success: false,
              code: 'COURSE_FEE_BLOCKED',
              message: 'Installment #2 overdue',
              feeBlocked: true,
              accessReason: 'Installment #2 overdue',
              accessStatus: 'denied_fee',
              feeDeadline: '2026-12-10T00:00:00.000Z',
              isExpired: false,
              courseId: 'course-1',
            },
            403,
          );
        }
        if (p.endsWith('/courses/start-stream')) {
          startStreamCalled = true;
          return json({ message: 'Purchase course to access class' }, 403);
        }
        return json({ success: true });
      });

      await page.goto(`${baseUrl}/courses/courses-placeholder`);
      await page.goto(`${baseUrl}/courses/class/6aaac7d919bf358f46d4d8c7`, {
        waitUntil: 'domcontentloaded',
      });

      await page.waitForSelector('h2:has-text("Course Access On Hold")', {
        timeout: 15000,
      });

      const bodyText = await page.locator('body').innerText();
      assert.match(bodyText, /Installment #2 overdue/);
      assert.ok(page.url().includes('/courses/class/6aaac7d919bf358f46d4d8c7'));
      assert.equal(startStreamCalled, false);
    } finally {
      if (browser) await browser.close();
      await server.close();
    }
  });

  it('buildClassLoadError classifies 401, auth cancellations, and generic cancellations cleanly', () => {
    const unauthorized = buildClassLoadError({
      response: { status: 401, data: { message: 'Device session expired' } },
    });
    assert.equal(unauthorized.isAuthError, true);
    assert.equal(unauthorized.isCancelled, false);
    assert.equal(unauthorized.message, 'Device session expired');

    const authCancel = buildClassLoadError({
      __CANCEL__: true,
      message: 'Authentication session expired',
    });
    assert.equal(authCancel.isAuthError, true);
    assert.equal(authCancel.isCancelled, false);
    assert.match(authCancel.message, /login session has expired/i);

    const genericCancel = buildClassLoadError({
      isCancelled: true,
      friendlyMessage: 'Request cancelled to prevent duplicates.',
    });
    assert.equal(genericCancel.isAuthError, false);
    assert.equal(genericCancel.isCancelled, true);
    assert.match(genericCancel.message, /interrupted before it finished/i);
  });
});
